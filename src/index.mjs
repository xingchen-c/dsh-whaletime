import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { advance, calendar, minute, nextCheck, restFactor } from './time.mjs';
import { restriction } from './delivery.mjs';
import { activityLog, daySummary, recentActivities, recordUsage, toolActivity } from './history.mjs';
import { planTools, restTool } from './tools.mjs';

export const name = 'whaletime';
export const inject = ['agents', 'tools'];
const sourceKind = 'schedule:whaletime';
const human = message => message.source?.kind === 'user';
const valueOf = value => value && typeof value.get === 'function' ? value.get() : value;

function settingsOf(config) {
  const read = key => valueOf(config[key]);
  return {
    scopeMode: read('scopeMode') === 'workspaces' ? 'workspaces' : 'sessions',
    sessionIds: [...new Set(read('sessionIds') ?? [])],
    workspacePaths: [...new Set(read('workspacePaths') ?? [])],
    timezone: read('timezone') ?? 'Asia/Shanghai',
    active: read('active') ?? '08:00-23:00',
    minMinutes: read('minMinutes') ?? 60,
    maxMinutes: read('maxMinutes') ?? 180,
    adaptiveRest: read('adaptiveRest') ?? false,
    rollEnabled: read('rollEnabled') ?? false,
    wakeChance: read('wakeChance') ?? 50,
    missBonus: read('missBonus') ?? 10,
    idleMinutes: read('idleMinutes') ?? 10,
    mergeMinutes: read('mergeMinutes') ?? 5,
    quiet: read('quiet') ?? '22:00-08:00',
    cooldownMinutes: read('cooldownMinutes') ?? 120,
    dailyLimit: read('dailyLimit') ?? 2,
    nearThresholdMinutes: read('nearThresholdMinutes') ?? 20,
    nearFactor: read('nearFactor') ?? 0.15,
    farThresholdMinutes: read('farThresholdMinutes') ?? 360,
    farFactor: read('farFactor') ?? 1.5,
  };
}

function timingOf(state, config, now) {
  if (!state.lastUserAt) return { factor: 1, minutes: null, kind: 'normal', label: '时机平常' };
  const minutes = (now - state.lastUserAt) / minute;
  if (minutes < config.nearThresholdMinutes) {
    return { factor: config.nearFactor, minutes, kind: 'near', label: '刚聊过，更难开口' };
  }
  if (minutes > config.farThresholdMinutes) {
    return { factor: config.farFactor, minutes, kind: 'far', label: '冷久了，更想找用户' };
  }
  return { factor: 1, minutes, kind: 'normal', label: '时机平常' };
}

export function apply(ctx, config) {
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber));
  });
  mount(ctx, config);
}

// 先验证整轮，再批量替换。宿主通知留在原来的位置，不能在 turn/end 后重放工具变更。
function foldRest(session, wake, local) {
  const nodes = session.surface.nodes;
  const start = nodes.lastIndexOf(wake.startSeq);
  if (start < 0) return false;
  const seqs = nodes.slice(start);
  const first = session.eventAt(seqs[0]);
  if (first?.data.id !== wake.messageId || first.data.source?.wakeId !== wake.wakeId) return false;
  const pending = new Map();
  const replacements = [];
  let segment = [wake.startSeq];
  function replace(source, content) {
    replacements.push(['user/message', createUserMessage({ source, content }), {
      surfaceOp: { op: 'replace', startSeq: segment[0], endSeq: segment.at(-1) }, sourceEventSeqs: segment,
    }]);
    segment = [];
  }
  let lastTool;
  for (const seq of seqs.slice(1)) {
    const event = session.eventAt(seq);
    if (event?.surfaceOp !== 'append') return false;
    const { type, data } = event;
    if (type === 'user/message') {
      const { kind, form } = data.source;
      const snapshot = (kind === 'runtime-context' || kind === 'time-context') && form === 'snapshot';
      if (kind === 'repeat-tool-reminder' && form === 'notice' && lastTool && !pending.size) {
        // 只针对本轮已完成的工具调用，提醒随调用一起收起。
        segment.push(seq);
        continue;
      }
      const instructions = kind === 'agent-instructions' && form === 'instructions';
      if (!(snapshot || instructions || (kind === 'skill-catalog' && form === 'catalog')) || pending.size) return false;
      if (segment.length) {
        // replace 需要留下一个节点。用紧邻的快照收掉前一段，避免给每一步都加一条摘要。
        // 时间投影按来源更新采样时钟，保留原文时不能伪造一次新的采样。
        segment.push(seq);
        replace(kind === 'time-context' ? { ...data.source, kind: 'whaletime:time' } : data.source, data.content);
      }
      continue;
    }
    if (data.turn !== wake.turn) return false;
    if (type === 'developer/message' && data.message.source.kind === 'tool-registry') {
      if (segment.length) {
        if (!data.message.content.every(block => block.toolName === 'whaletime_rest')) return false;
        segment.push(seq);
      }
      continue;
    }
    segment.push(seq);
    if (type === 'assistant/message') {
      for (const block of data.message.content) {
        if (block.type === 'tool-call') pending.set(block.id, block.name);
        else if (block.type !== 'reasoning' && !(block.type === 'text' && !block.text.trim())) return false;
      }
    } else if (type === 'tool/result') {
      const { callId } = data.message.source;
      lastTool = pending.get(callId);
      if (data.message.isError || !pending.delete(callId)) return false;
    } else return false;
  }
  if (lastTool !== 'whaletime_rest' || pending.size || !segment.length) return false;
  const text = `[鲸时 ${local(wake.startedAt)}] ${wake.title ?? '安静休息'}`;
  replace({ kind: 'whaletime:rest', form: 'notice', summary: text }, [{ type: 'text', text }]);
  session.append(replacements);
  return true;
}

export function mount(ctx, config, {
  now = Date.now, random = Math.random,
  directory = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'whaletime'),
  setTimer = setTimeout, clearTimer = clearTimeout,
} = {}) {
  let settings = settingsOf(config);
  let time = calendar(settings, random);
  const log = ctx.logger(name);
  const states = new Map(), agents = new Map(), owned = new Set(), checking = new Set();
  const known = new Map();
  const workspaces = new Map();
  let timer, closed = false, discovering = false;
  const eligible = header => header.origin !== 'subagent' && header.origin !== 'side';
  const file = (id, folder = directory) => join(folder, `${encodeURIComponent(id)}.json`);
  const workspaceDir = join(directory, 'workspaces');

  function persist(state) {
    const folder = state.workspacePath ? workspaceDir : directory;
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const path = file(state.workspacePath ?? state.sessionId, folder);
    writeFileSync(`${path}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  }

  function workspaceOf(state) {
    if (settings.scopeMode === 'workspaces') return workspaces.get(known.get(state.sessionId)?.cwd);
  }

  function clockOf(state) {
    return workspaceOf(state)?.clock ?? state;
  }

  function scheduleNatural(clock, from, sleepMinutes) {
    clock.sleepMinutes = sleepMinutes;
    clock.naturalAt = sleepMinutes ? time.nextActive(from + sleepMinutes * minute) : time.nextNatural(from, clock.restStreak);
  }

  function resumePace(clock) {
    if (!clock.sleepMinutes && clock.restStreak >= 2 && clock.naturalAt > now()) {
      clock.naturalAt = Math.min(clock.naturalAt, time.nextNatural(now()));
    }
    clock.restStreak = 0;
  }

  function humanContact(state, at) {
    for (const account of new Set([state, clockOf(state)])) {
      if (account.waiting && at >= account.lastSentAt) account.waiting = 0;
      if (account.restStreak && at >= account.lastRestAt) resumePace(account);
      if (account !== state) persist(account);
    }
  }

  function openWorkspace(workspacePath) {
    let clock;
    try {
      clock = JSON.parse(readFileSync(file(workspacePath, workspaceDir), 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      clock = { workspacePath, lastSentAt: 0, count: 0 };
    }
    if (!clock.naturalAt || clock.naturalAt < now() || !time.active(clock.naturalAt)) {
      scheduleNatural(clock, now());
    }
    return { clock };
  }

  // 旧会话各自计数。升级时合并当天额度，归档会话不能返还已经用掉的额度。
  function mergeUsage() {
    if (settings.scopeMode !== 'workspaces') return;
    const day = time.day(now());
    const counts = new Map();
    for (const state of states.values()) {
      const { clock } = workspaceOf(state);
      clock.lastSentAt = Math.max(clock.lastSentAt, state.lastSentAt);
      if (state.day === day) counts.set(clock, (counts.get(clock) ?? 0) + state.count);
    }
    for (const { clock } of workspaces.values()) {
      clock.count = Math.max(counts.get(clock) ?? 0, clock.day === day ? clock.count : 0);
      clock.day = day;
      persist(clock);
    }
  }

  // 切换交谈会话只改变目标，不重抽时间。排序按真人发言，空闲等待按回合结束。
  function selectTargets() {
    if (settings.scopeMode !== 'workspaces') return;
    for (const group of workspaces.values()) {
      group.target = null;
      group.lastUserAt = 0;
    }
    for (const state of states.values()) {
      const group = workspaceOf(state);
      const last = state.lastPromptAt ?? state.lastUserAt;
      const previous = group.target?.lastPromptAt ?? group.target?.lastUserAt ?? 0;
      if (last > previous) group.target = state;
      group.lastUserAt = Math.max(group.lastUserAt, state.lastUserAt);
    }
  }

  function scheduleOf(state) {
    const group = workspaceOf(state);
    const naturalAt = group && group.target !== state ? Infinity : clockOf(state).naturalAt;
    const lastUserAt = group?.lastUserAt ?? state.lastUserAt;
    return { naturalAt, lastUserAt, checkAt: nextCheck(state, settings, naturalAt, lastUserAt) };
  }

  function scheduleView(state) {
    const { naturalAt, checkAt, lastUserAt } = scheduleOf(state);
    const clock = clockOf(state), at = now();
    const used = clock.day === time.day(at) ? clock.count : 0;
    const blocked = restriction(clock, settings, time, at);
    const idleUntil = lastUserAt + settings.idleMinutes * minute;
    return { natural: Number.isFinite(naturalAt) ? time.local(naturalAt) : null,
      remaining: Math.max(0, settings.dailyLimit - used), limit: settings.dailyLimit, blocked,
      cooldownUntil: blocked === '搭话冷却' ? time.local(clock.lastSentAt + settings.cooldownMinutes * minute) : undefined,
      waiting: clock.waiting ?? 0, factor: restFactor(clock.restStreak),
      sleepMinutes: Number.isFinite(naturalAt) ? clock.sleepMinutes : undefined,
      hasNote: !!state.note,
      checkReason: checkAt === state.retryAt ? '恢复重试' : checkAt === idleUntil ? '等待交谈结束后空闲'
        : checkAt < naturalAt ? '计划先到期' : checkAt > naturalAt ? '合并临近计划' : undefined,
      check: Number.isFinite(checkAt) ? time.local(checkAt) : null };
  }

  function settlePlans(state, wake, end) {
    for (const due of wake.plans) {
      const index = state.plans.findIndex(p => p.id === due.id);
      const plan = state.plans[index];
      if (!plan) due.outcome = '已取消';
      else if (plan.nextDueAt !== due.nextDueAt) {
        due.outcome = '已改期';
        due.followUpAt = plan.nextDueAt;
      } else {
        // 一轮可能合并多件事，工具失败不能断定每一件都失败。
        due.outcome ??= wake.activity === 'failed' ? '回合中断' : wake.userJoined ? '用户加入'
          : wake.tools.some(t => t.failed) ? '本轮有工具失败' : '未标记';
        if (plan.everyMinutes) {
          advance(plan, end);
          due.followUpAt = plan.nextDueAt;
        } else state.plans.splice(index, 1);
      }
    }
  }

  function scheduleAfterWake(state, wake, sleepMinutes, didWork) {
    const clock = clockOf(state);
    if (sleepMinutes) {
      clock.restStreak = 0;
      scheduleNatural(clock, wake.endedAt, sleepMinutes);
      wake.chosenAt = clock.naturalAt;
    } else {
      // 提前到期的计划不能覆盖自己定好的自然醒时间。
      const reschedule = wake.naturalAt || (clock === state && !clock.sleepMinutes);
      if (settings.adaptiveRest) {
        if (wake.naturalAt && !wake.plans.length && wake.activity === 'empty' && wake.rest) {
          clock.restStreak = Math.min(3, (clock.restStreak ?? 0) + 1);
          clock.lastRestAt = wake.endedAt;
        } else if (wake.naturalAt || wake.generatedText || didWork || wake.userJoined) {
          if (reschedule) clock.restStreak = 0;
          else resumePace(clock);
        }
      }
      if (reschedule) scheduleNatural(clock, wake.endedAt);
    }
    if (clock !== state) persist(clock);
  }

  function finish(state, reason, session) {
    const wake = state.running;
    const end = now();
    const workTools = wake.tools.filter(t => t.name !== 'whaletime_rest');
    wake.endedAt = end;
    wake.end = reason;
    const rested = reason.kind === 'completed' && !wake.userJoined && wake.rest;
    if (rested?.note) {
      state.note = rested.note;
      wake.leftNote = true;
    }
    // 留言仅在原会话待取，活动日志不保留正文。
    if (wake.rest) delete wake.rest.note;
    if (reason.kind !== 'completed') wake.activity = 'failed';
    else if (wake.userJoined) wake.activity = 'user-joined';
    else if (wake.generatedText) wake.activity = 'text';
    else if (wake.tools.some(t => t.failed)) wake.activity = 'tool-error';
    else if (workTools.length) wake.activity = 'silent-work';
    else wake.activity = 'empty';
    if (wake.activity === 'silent-work') {
      const title = wake.rest?.title || wake.rest?.reason || workTools.map(t => t.label ?? t.name.replace(/^whaletime_/, '')).join('、');
      wake.title = title.replace(/\s+/g, ' ').slice(0, 80);
    } else if (wake.rest) delete wake.rest.title;
    if (session && wake.rest && ['silent-work', 'empty'].includes(wake.activity)) {
      wake.folded = false;
      try { wake.folded = foldRest(session, wake, time.local); }
      catch (error) { log.warn('静默折叠失败 session=%s %s', state.sessionId, error.message); }
    }
    if (wake.admitted) {
      settlePlans(state, wake, end);
      state.retryAt = 0;
      scheduleAfterWake(state, wake, rested?.sleepMinutes, workTools.length > 0);
    } else {
      state.retryAt = end + minute;
    }
    activityLog(directory, state.sessionId).append(wake);
    state.running = null;
    persist(state);
  }

  function load(sessionId) {
    let state;
    try {
      state = JSON.parse(readFileSync(file(sessionId), 'utf8'));
      if (state.version !== 1 || state.sessionId !== sessionId) throw new Error('鲸时状态版本或会话不匹配');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      state = { version: 1, sessionId, plans: [], count: 0, lastSentAt: 0, lastUserAt: 0, retryAt: 0 };
    }
    activityLog(directory, sessionId).migrate(state.history);
    delete state.history;
    if (state.running) finish(state, { kind: 'interrupted', reason: '宿主重启' });
    const start = now();
    if (settings.scopeMode === 'sessions' && (!state.naturalAt || state.naturalAt < start || !time.active(state.naturalAt))) {
      scheduleNatural(state, start);
    }
    for (const plan of state.plans) {
      if (plan.everyMinutes && plan.nextDueAt < start) advance(plan, start - 1);
    }
    states.set(sessionId, state);
    persist(state);
  }

  function add(sessionId) {
    if (states.has(sessionId)) return;
    load(sessionId);
    const agent = ctx.agents.get(sessionId);
    if (agent) attach(agent);
    else if (settings.scopeMode === 'workspaces') {
      const cache = ctx.get('sessionProjections')?.getProjectionsFromCache?.(known.get(sessionId), ['sessionListMetadata']);
      const last = cache?.values.sessionListMetadata?.lastPromptAt;
      const state = states.get(sessionId);
      if (last > (state.lastPromptAt ?? state.lastUserAt)) {
        state.lastPromptAt = last;
        state.lastUserAt = Math.max(last, state.lastUserAt);
        humanContact(state, last);
        persist(state);
      }
    }
  }

  function remove(sessionId) {
    const state = states.get(sessionId);
    if (!state) return;
    for (const agent of [...agents.keys()]) if (agent.id === sessionId) detach(agent);
    if (state.running) finish(state, { kind: 'interrupted', reason: '解除绑定' });
    states.delete(sessionId);
  }

  function inScope(header) {
    if (!header || !eligible(header)) return false;
    if (settings.scopeMode === 'workspaces') {
      return !!header.cwd && settings.workspacePaths.includes(header.cwd);
    }
    return settings.sessionIds.includes(header.id);
  }

  function archived(sessionId) {
    return ctx.get('workspaceRegistry')?.archivedSessionIds?.includes(sessionId) ?? false;
  }

  function syncScope(modeChanged = false) {
    const targets = new Set();
    if (settings.scopeMode === 'workspaces') {
      for (const cwd of settings.workspacePaths) {
        if (!workspaces.has(cwd)) workspaces.set(cwd, openWorkspace(cwd));
      }
      for (const [sessionId, header] of known) {
        if (inScope(header) && !archived(sessionId)) targets.add(sessionId);
      }
    } else {
      for (const sessionId of settings.sessionIds) {
        const header = known.get(sessionId);
        if ((!header || eligible(header)) && !archived(sessionId)) targets.add(sessionId);
      }
    }
    for (const sessionId of [...states.keys()]) if (!targets.has(sessionId)) remove(sessionId);
    for (const cwd of workspaces.keys()) {
      if (settings.scopeMode !== 'workspaces' || !settings.workspacePaths.includes(cwd)) workspaces.delete(cwd);
    }
    for (const sessionId of targets) add(sessionId);
    const start = now();
    const clocks = settings.scopeMode === 'workspaces' ? [...workspaces.values()].map(group => group.clock) : states.values();
    for (const state of clocks) {
      if (!settings.adaptiveRest && state.restStreak) {
        resumePace(state);
        persist(state);
      }
      if (!state.naturalAt || !time.active(state.naturalAt) || (modeChanged && state.naturalAt < start)) {
        scheduleNatural(state, start);
        persist(state);
      }
    }
    mergeUsage();
  }

  async function discover() {
    const query = ctx.get('sessionQuery');
    if (!query || typeof query.listSessions !== 'function' || discovering) return;
    discovering = true;
    try {
      const records = await query.listSessions();
      if (closed) return;
      for (const record of records) {
        const header = record?.header;
        if (header?.id) known.set(header.id, header);
      }
      syncScope();
      arm();
    } catch (error) {
      log.warn('读取会话列表失败：%s', error.message);
    } finally {
      discovering = false;
    }
  }

  function refresh() {
    const next = settingsOf(config);
    if (JSON.stringify(next) === JSON.stringify(settings)) return;
    let nextTime;
    try {
      nextTime = calendar(next, random);
    } catch (error) {
      log.warn('配置无效，保留原设置：%s', error.message);
      return;
    }
    const modeChanged = settings.scopeMode !== next.scopeMode;
    settings = next;
    time = nextTime;
    for (const agent of ctx.agents.list()) known.set(agent.id, agent.session.header);
    syncScope(modeChanged);
    arm();
    if (settings.scopeMode === 'workspaces') void discover();
  }

  function arm() {
    clearTimer(timer);
    if (closed) return;
    selectTargets();
    let next = Infinity;
    for (const state of states.values()) {
      if (!checking.has(clockOf(state)) && !state.running) next = Math.min(next, scheduleOf(state).checkAt);
    }
    if (Number.isFinite(next)) timer = setTimer(tick, Math.min(2_147_483_647, Math.max(0, next - now())));
  }

  function tick() {
    const jobs = [];
    for (const state of states.values()) {
      const clock = clockOf(state);
      if (!checking.has(clock) && !state.running && scheduleOf(state).checkAt <= now()) {
        checking.add(clock);
        jobs.push(check(state).catch(error => {
          log.warn('唤醒失败 session=%s %s', state.sessionId, error.message);
          state.retryAt = now() + minute;
        }).finally(() => { checking.delete(clock); arm(); }));
      }
    }
    arm();
    return Promise.all(jobs);
  }

  async function resolve(id) {
    const live = ctx.agents.get(id);
    if (live) return live;
    const controller = ctx.get('sessionController');
    if (controller) {
      const result = await controller.resolveAgent(id);
      if (result.error) throw result.error;
      return result.agent;
    }
    const handle = await ctx.agents.resume({
      resumeSessionId: id,
      async setup(agentCtx, agent) {
        const { agentPreset } = agent.session.header;
        if (!eligible(agent.session.header)) throw new Error('不唤醒子会话或侧会话');
        if (agentPreset) {
          const presets = ctx.get('agentPresets');
          if (!presets) throw new Error(`缺少原会话预设服务：${agentPreset}`);
          await presets.mount(agentCtx, agentPreset);
        }
      },
    });
    if (closed) await handle.dispose();
    else owned.add(handle);
    return handle.agent;
  }

  async function check(state) {
    const { sessionId } = state;
    const current = () => !closed && states.get(sessionId) === state && !archived(sessionId);
    if (archived(sessionId)) { remove(sessionId); return; }
    const activity = await ctx.waterfall('workspace/session-activity', { sessionId }, async () => []);
    if (!current() || scheduleOf(state).checkAt > now()) return;
    // schedule 表示仍启用的任务定义，即使下次运行在明天；不能因此永久推迟。
    if (activity.some(item => item.kind !== 'schedule')) {
      state.retryAt = now() + 15_000;
      return;
    }
    let agent;
    try {
      agent = await resolve(sessionId);
      if (!current()) return;
      if (agent.id !== sessionId || !inScope(agent.session.header)) throw new Error('目标不是指定的普通会话');
    } catch (error) {
      if (!current()) return;
      state.restoreFailures = (state.restoreFailures ?? 0) + 1;
      state.retryAt = now() + Math.min(60, 2 ** (state.restoreFailures - 1)) * minute;
      if (state.restoreFailures === 1) {
        activityLog(directory, sessionId).append({ checkedAt: now(), end: { kind: 'restore-failed', reason: error.message } });
      }
      persist(state);
      return;
    }
    delete state.restoreFailures;
    if (agent.status === 'running') { state.retryAt = now() + 15_000; return; }
    // maintenance 也可能显示 idle，等它释放后再读队列、用户冷却和最新计划。
    await agent.whenIdle();
    if (!current() || !inScope(agent.session.header) || scheduleOf(state).checkAt > now()) return;
    if (ctx.agents.get(sessionId) !== agent || agent.status !== 'idle' || agent.inbox.nextTurn.length || agent.inbox.nextStep.some(human)) {
      state.retryAt = now() + 15_000;
      return;
    }
    const start = now();
    const clock = clockOf(state);
    const { naturalAt, lastUserAt } = scheduleOf(state);
    if (naturalAt <= start && !time.active(start)) {
      if (clock.sleepMinutes) clock.naturalAt = time.nextActive(start);
      else scheduleNatural(clock, start);
      persist(clock);
    }
    const plans = state.plans.filter(p => p.nextDueAt <= start).map(p => ({ ...p })).sort((a, b) => a.nextDueAt - b.nextDueAt);
    const natural = naturalAt <= start && time.active(start);
    if (!natural && !plans.length) return;
    const blocked = restriction(clock, settings, time, start);
    const timing = timingOf({ lastUserAt }, settings, start);
    let roll;
    if (settings.rollEnabled && !plans.length && !clock.sleepMinutes) {
      const bonus = (clock.misses ?? 0) * settings.missBonus;
      const threshold = Math.min(100, settings.wakeChance * timing.factor + bonus);
      roll = { value: random() * 100, threshold, bonus };
      if (roll.value >= threshold) {
        clock.misses = (clock.misses ?? 0) + 1;
        scheduleNatural(clock, start);
        persist(clock);
        activityLog(directory, sessionId).append({ checkedAt: start, naturalAt, timing, roll, activity: 'missed' });
        return;
      }
      clock.misses = 0;
      if (clock !== state) persist(clock);
    }
    const waiting = clock.waiting ?? 0;
    const timingText = waiting
      ? `自上次真人发言后已主动生成 ${waiting} 次正文，最近一次距今 ${Math.floor((start - clock.lastSentAt) / minute)} 分钟，尚未见新发言，送达未知`
      : `${timing.label}（因子 ${timing.factor}${timing.minutes == null ? '' : `，距用户上次说话约 ${Math.floor(timing.minutes)} 分钟`}）`;
    let timingAdvice = '';
    if (waiting > 1) timingAdvice = '已经连续主动搭话，优先留些空间，除非有重要新情况。';
    else if (waiting) timingAdvice = '不必追问或重复分享，可以继续做自己的事。';
    else if (timing.kind === 'near') timingAdvice = '刚聊过，更难开口：除非确有想主动分享的，否则优先安静结束。';
    else if (timing.kind === 'far') timingAdvice = '冷久了，更想找用户：可以更主动分享。';
    const wakeId = randomUUID();
    const text = [
      `鲸时唤醒（${natural ? plans.length ? '自然醒和计划' : '自然醒' : '计划'}），现在是 ${time.local(start)} ${settings.timezone}。本轮已提供 whaletime_rest，普通定时任务和真人聊天不提供。请以当前工具列表为准，其他回合的报错不影响本轮。`,
      ...(state.note ? [`上次休息前你给自己留了一句话（仅供参考）：${JSON.stringify(state.note)}`] : []),
      ...plans.map(p => `原计划 ${time.local(p.nextDueAt)} [${p.id}]：${p.intent}`),
      ...(plans.length ? ['需要继续跟进时先用 whaletime_update 改期。静默收尾可用 results 逐条标记完成、放弃或受阻；一次性计划不会自动重试。'] : []),
      `主动搭话时机：${timingText}。`,
      blocked
        ? `${blocked}，当前不可主动联系。不要输出给用户的正文；可照常做事，无需继续处理时调用 whaletime_rest 安静结束。`
        : `当前可以主动联系。${timingAdvice}想分享就输出正文；无需汇报时不要输出正文，直接调用 whaletime_rest 安静结束。`,
      '仅做过事且未发言时用 title 留一句简短名头，供后续自己查看；直接休息不填。',
      '休息时想给下次醒来的自己留句话，可以填 note；想自己定睡多久，可以填 sleepMinutes。都可以不填。',
      '如果有具体的事值得稍后再看（等结果、继续没做完的事），可用 whaletime_set 给自己留个时间和意图。已有计划可用 whaletime_list 查看、whaletime_update 改期。没有牵挂就休息，不必安排任务。',
    ].join('\n');
    const message = createUserMessage({
      source: { kind: sourceKind, wakeId, form: 'notice', summary: '鲸时 · 系统唤醒' },
      content: [{ type: 'text', text }],
    });
    state.running = {
      wakeId, messageId: message.id, startedAt: start, naturalAt: natural ? naturalAt : null, roll,
      plans, blocked, timing: { factor: timing.factor, kind: timing.kind, minutes: timing.minutes == null ? null : Math.round(timing.minutes * 10) / 10 },
      tools: [], generatedText: false, sentAt: null, waiting,
    };
    persist(state);
    try {
      agent.followup(message);
      await agent.whenIdle();
      if (state.running) finish(state, { kind: 'interrupted', reason: '未观察到对应回合结束' });
    } catch (error) {
      if (state.running) finish(state, { kind: 'error', reason: error.message });
    } finally {
      agents.get(agent)?.removeRest?.();
      // DSH 会把未被接纳的失败输入放回收件箱；只撤回本次尚未执行的唤醒。
      if (agent.inbox.nextTurn.some(m => m.id === message.id)) agent.inbox.remove(message.id);
    }
  }

  function attach(agent) {
    const state = states.get(agent.id);
    if (!state || agents.has(agent) || !inScope(agent.session.header) || archived(agent.id)) return;
    const history = activityLog(directory, agent.id);
    const tools = planTools(agent, state, {
      get config() { return settings; }, get time() { return time; }, now,
      history, scheduleView: () => scheduleView(state),
      save() { persist(state); arm(); },
    });
    agents.set(agent, { dispose: tools.map(t => agent.ctx.tools.register(t)) });
    for (const message of agent.inbox.nextTurn) {
      if (message.source.kind === sourceKind && message.id !== state.running?.messageId) agent.inbox.remove(message.id);
    }
    // 冷恢复时只读历史补足插件离线期间发生的交谈，不用会话文件更新时间。
    let end;
    for (const event of agent.session.snapshotEvents().toReversed()) {
      if (event.type === 'turn/end') end = event.time;
      if (event.type === 'user/message' && human(event.data)) {
        if (event.time > (state.lastPromptAt ?? state.lastUserAt)) humanContact(state, event.time);
        state.lastPromptAt = Math.max(state.lastPromptAt ?? state.lastUserAt, event.time);
        state.lastUserAt = Math.max(state.lastUserAt, end ?? event.time);
        persist(state);
        break;
      }
    }
  }

  function detach(agent) {
    const binding = agents.get(agent);
    if (!binding) return;
    binding.removeRest?.();
    for (const dispose of binding.dispose) dispose();
    agents.delete(agent);
  }

  const global = { global: true };
  ctx.on('domain/changed', change => {
    if (change.domain === 'workspace' && change.table === '' && change.operation === 'put') {
      queueMicrotask(() => { if (!closed) { syncScope(); arm(); } });
    }
  }, global);
  ctx.on('loader/volatile-update', refresh, global);
  ctx.on('settings/document-updated', ns => { if (ns === name) refresh(); }, global);
  ctx.on('agent/created', ({ agent }) => {
    known.set(agent.id, agent.session.header);
    if (!inScope(agent.session.header) || archived(agent.id)) return;
    if (!states.has(agent.id)) add(agent.id);
    const state = states.get(agent.id);
    if (state.restoreFailures) {
      delete state.restoreFailures;
      state.retryAt = 0;
      persist(state);
      arm();
    }
    attach(agent);
    arm();
  }, global);
  ctx.on('agent/disposed', ({ agent }) => detach(agent), global);
  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    const state = states.get(agent.id);
    if (state && human(message)) {
      state.lastPromptAt = state.lastUserAt = now();
      humanContact(state, state.lastPromptAt);
      persist(state);
      arm();
    }
  }, global);
  // claimed 在 ToolStep.capture 之前；等 user/message 才注册，第一步将看不到 rest。
  ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
    const state = states.get(agent.id), binding = agents.get(agent);
    if (!binding) return;
    if (human(message)) {
      binding.userTurn = turn;
      binding.removeRest?.();
      binding.removeRest = null;
    }
    const wake = state.running;
    if (wake && message.id === wake.messageId && message.source.wakeId === wake.wakeId) {
      wake.turn = turn;
      binding.removeRest = agent.ctx.tools.register(restTool(agent, wake, () => state.running));
    }
  }, global);
  ctx.on('session/event', (session, { type, data, seq }) => {
    const state = states.get(session.header.id);
    if (!state) return;
    const binding = agents.get(ctx.agents.get(state.sessionId));
    if (!binding) return;
    if (type === 'turn/start') binding.turn = data.turn;
    if (type === 'user/message' && human(data)) binding.userTurn = binding.turn;
    if (type === 'turn/end' && binding.userTurn === data.turn) {
      state.lastUserAt = now();
      persist(state);
      arm();
    }
    const wake = state.running;
    if (!wake || wake.turn == null || wake.turn !== binding.turn) return;
    if (type === 'turn/end') {
      binding.removeRest?.();
      binding.removeRest = null;
      const reason = data.reason;
      if (!wake.admitted && reason.kind === 'completed') finish(state, { kind: 'interrupted', reason: '未接纳唤醒' });
      else {
        // DSH 发布 turn/end 时禁止重入 append；离开发布栈再写替换事件。
        queueMicrotask(() => {
          if (state.running === wake) finish(state, { kind: reason.kind, reason: reason.error?.message ?? reason.reason?.kind }, session);
        });
      }
      return;
    }
    if (type === 'user/message' && data.id === wake.messageId) {
      wake.admitted = true;
      wake.startSeq = seq;
      if (state.note) {
        wake.receivedNote = true;
        delete state.note;
      }
    }
    else if (type === 'user/message' && human(data)) {
      wake.userJoined = true;
      binding.removeRest?.();
      binding.removeRest = null;
    } else if (!wake.admitted || wake.userJoined || data?.turn !== wake.turn) return;
    else if (type === 'assistant/message' || type === 'assistant/attempt') {
      recordUsage(wake, data.usage);
      if (type === 'assistant/attempt' || !data.message.content.some(b => b.type === 'text' && b.text.trim())) {
        persist(state);
        return;
      }
      wake.generatedText = true;
      if (wake.sentAt != null) { persist(state); return; }
      wake.sentAt = now();
      const day = time.day(wake.sentAt);
      for (const account of new Set([state, clockOf(state)])) {
        account.lastSentAt = wake.sentAt;
        account.waiting = (account.waiting ?? 0) + 1;
        account.count = account.day === day ? account.count + 1 : 1;
        account.day = day;
        if (account !== state) persist(account);
      }
    }
    else if (type === 'tool/call') wake.tools.push({ name: data.name, callId: data.callId, label: toolActivity(data) });
    else if (type === 'tool/result') {
      const tool = wake.tools.find(t => t.callId === data.message.source.callId);
      if (tool) tool.failed = !!data.message.isError;
    } else return;
    persist(state);
  }, global);
  for (const agent of ctx.agents.list()) known.set(agent.id, agent.session.header);
  syncScope();
  arm();
  ctx.inject(['sessionQuery'], child => {
    child.effect(() => { void discover(); });
  });
  ctx.inject(['webServer'], child => {
    child.effect(() => child.webServer.register({
      kind: 'exact', path: '/whaletime/history', auth: 'required',
      handler(req, res) {
        res.setHeader('Cache-Control', 'no-store');
        if (req.method !== 'GET') {
          res.statusCode = 405;
          res.setHeader('Allow', 'GET');
          return res.end();
        }
        const params = new URL(req.url, 'http://localhost').searchParams;
        const rows = recentActivities(directory, states.values(), time.local, {
          sessionId: params.get('sessionId'), day: params.get('day'), activity: params.get('activity'),
        });
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(rows));
      },
    }));
    child.effect(() => child.webServer.register({
      kind: 'exact', path: '/whaletime/plans', auth: 'required',
      handler(req, res) {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        if (req.method === 'GET') {
          const day = time.day(now());
          const rows = [...states.values()].map(state => ({
            sessionId: state.sessionId, ...scheduleView(state),
            today: daySummary(directory, state.sessionId, time, day),
            plans: state.plans.map(({ id, intent, nextDueAt, everyMinutes }) => ({
              id, intent, nextDueAt, everyMinutes, local: time.local(nextDueAt),
              running: !!state.running?.plans.some(p => p.id === id && p.nextDueAt === nextDueAt),
            })),
          }));
          return res.end(JSON.stringify(rows));
        }
        if (req.method !== 'DELETE') {
          res.statusCode = 405;
          res.setHeader('Allow', 'GET, DELETE');
          return res.end();
        }
        const params = new URL(req.url, 'http://localhost').searchParams;
        const state = states.get(params.get('sessionId'));
        const same = p => p.id === params.get('id') && p.nextDueAt === Number(params.get('nextDueAt'));
        const plan = state?.plans.find(same);
        if (!plan || archived(state.sessionId) || state.running?.plans.some(same)) {
          res.statusCode = 409;
          return res.end();
        }
        state.plans.splice(state.plans.indexOf(plan), 1);
        persist(state);
        arm();
        res.statusCode = 204;
        res.end();
      },
    }));
  });

  ctx.effect(() => async () => {
    closed = true;
    clearTimer(timer);
    for (const agent of agents.keys()) detach(agent);
    for (const state of states.values()) {
      if (state.running) finish(state, { kind: 'interrupted', reason: '插件卸载' });
    }
    await Promise.all([...owned].map(handle => handle.dispose()));
  });
}
