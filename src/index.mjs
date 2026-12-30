import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { advance, calendar, minute, nextCheck, pendingProbe, restFactor } from './time.mjs';
import { probe } from './watch.mjs';
import { restriction } from './delivery.mjs';
import { activityLog, daySummary, recentActivities, recordUsage, toolActivity } from './history.mjs';
import { planTools, restTool } from './tools.mjs';

export const name = 'whaletime';
export const inject = ['agents', 'tools'];
const sourceKind = 'schedule:whaletime';
const human = message => message.source?.kind === 'user';
const paceLabel = mode => mode === 'frequent' ? '多醒几次' : '少醒几次';
const shareHint = shares => `之前想留到合适时再分享的事（仅供参考，可放弃，不必复述）：${JSON.stringify(shares.map(s => s.intent))}`;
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
  const controller = new AbortController();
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
    if (clock.pace?.until <= from) delete clock.pace;
    clock.sleepMinutes = sleepMinutes;
    if (sleepMinutes) clock.naturalAt = time.nextActive(from + sleepMinutes * minute);
    else {
      clock.naturalAt = time.nextNatural(from, clock.restStreak, clock.pace?.mode);
      if (clock.pace && clock.naturalAt > clock.pace.until) {
        clock.naturalAt = time.nextActive(Math.max(clock.pace.until, time.nextNatural(from)));
      }
    }
  }

  function resumePace(clock) {
    if (!clock.sleepMinutes && clock.restStreak >= 2 && clock.naturalAt > now()) {
      clock.naturalAt = Math.min(clock.naturalAt, time.nextNatural(now()));
    }
    clock.restStreak = 0;
  }

  function humanContact(state, at) {
    if (state.waiting && at >= state.lastSentAt) {
      state.beforeContact = state.waiting;
      state.response = '未判断';
    }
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
    const shareAt = Math.min(...state.shares.map(s => s.nextDueAt ?? Infinity));
    return { naturalAt, lastUserAt, checkAt: nextCheck(state, settings, naturalAt, lastUserAt, shareAt) };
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
      waiting: clock.waiting ?? 0, response: state.response, factor: clock.pace?.until > at ? 1 : restFactor(clock.restStreak),
      pace: clock.pace?.until > at ? `${paceLabel(clock.pace.mode)}，至 ${time.local(clock.pace.until)}` : undefined,
      sleepMinutes: Number.isFinite(naturalAt) ? clock.sleepMinutes : undefined,
      hasNote: !!state.note,
      checkReason: state.plans.some(p => pendingProbe(p) && p.nextDueAt === checkAt) ? '检查关注的变化'
        : state.shares.some(s => s.expiresAt === checkAt) ? '清理过期待分享内容'
        : state.shares.some(s => s.nextDueAt === checkAt) ? '考虑分享'
        : checkAt === state.retryAt ? '恢复重试' : checkAt === idleUntil ? '等待交谈结束后空闲'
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
    const pace = wake.end.kind === 'completed' && !wake.userJoined && wake.rest?.pace;
    if (pace) {
      clock.restStreak = 0;
      clock.pace = pace.mode === 'normal' ? undefined : { mode: pace.mode, until: wake.endedAt + pace.minutes * minute };
    }
    if (sleepMinutes) {
      clock.restStreak = 0;
      scheduleNatural(clock, wake.endedAt, sleepMinutes);
      wake.chosenAt = clock.naturalAt;
    } else {
      // 提前到期的计划不能覆盖自己定好的自然醒时间。
      const reschedule = wake.naturalAt || ((clock === state || pace) && !clock.sleepMinutes);
      if (settings.adaptiveRest && !(clock.pace?.until > wake.endedAt)) {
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
      if (rested?.response && state.response === '未判断') state.response = wake.response = rested.response;
      settlePlans(state, wake, end);
      state.retryAt = 0;
      scheduleAfterWake(state, wake, rested?.sleepMinutes, workTools.length > 0);
      if (rested) state.lastSleep = { at: end, reason: wake.title ?? wake.blocked ?? '选择了安静休息',
        minutes: rested.sleepMinutes, due: clockOf(state).naturalAt };
      else delete state.lastSleep;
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
    state.shares ??= [];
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

  function prepareShares(state) {
    const at = now(), clock = clockOf(state);
    const pending = state.shares.filter(s => s.expiresAt > at);
    let changed = pending.length !== state.shares.length;
    state.shares = pending;
    for (const share of pending) {
      if (share.nextDueAt == null || share.nextDueAt > at) continue;
      // 定时分享只在活跃且允许搭话时再考虑。被挡住就留到下一个窗口，不空唤醒。
      if (time.active(at) && !restriction(clock, settings, time, at)) continue;
      let next = Math.max((Math.floor(at / minute) + 1) * minute, clock.lastSentAt + settings.cooldownMinutes * minute);
      const limit = Math.min(share.expiresAt, next + 2 * 1440 * minute);
      while (next < limit && (!time.active(next) || restriction(clock, settings, time, next))) next += minute;
      share.nextDueAt = Math.min(next, share.expiresAt);
      changed = true;
    }
    if (changed) persist(state);
  }

  function settleJob(state, data) {
    if (data.owner !== state.sessionId) return;
    for (const plan of state.plans) {
      if (plan.jobId === data.jobId && plan.nextDueAt == null) {
        plan.change = `后台任务结束（${data.status}）`;
        plan.nextDueAt = now();
        persist(state);
        arm();
      }
    }
  }

  async function check(state) {
    const { sessionId } = state;
    const current = () => !closed && states.get(sessionId) === state && !archived(sessionId);
    if (archived(sessionId)) { remove(sessionId); return; }
    for (const plan of state.plans.filter(p => pendingProbe(p) && p.nextDueAt <= now())) {
      await probe(ctx.get('web'), plan, now, controller.signal);
      if (!current()) return;
      persist(state);
    }
    prepareShares(state);
    if (scheduleOf(state).checkAt > now()) return;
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
    const due = state.plans.filter(p => p.nextDueAt != null && p.nextDueAt <= start && !pendingProbe(p));
    const plans = due
      .map(({ id, intent, nextDueAt, everyMinutes, change }) => ({ id, intent, nextDueAt, everyMinutes, change }))
      .sort((a, b) => a.nextDueAt - b.nextDueAt);
    const natural = naturalAt <= start && time.active(start);
    const blocked = restriction(clock, settings, time, start);
    const shares = !blocked && time.active(start) ? state.shares.filter(s => s.nextDueAt != null && s.nextDueAt <= start && s.expiresAt > start) : [];
    if (!natural && !plans.length && !shares.length) return;
    const timing = timingOf({ lastUserAt }, settings, start);
    let roll;
    if (settings.rollEnabled && !plans.length && !shares.length && !clock.sleepMinutes) {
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
    else if (state.response === '另聊别的') timingAdvice = '尊重新话题，不必追着原话题问。';
    else if (timing.kind === 'near') timingAdvice = '刚聊过，更难开口：除非确有想主动分享的，否则优先安静结束。';
    else if (timing.kind === 'far') timingAdvice = '冷久了，更想找用户：可以更主动分享。';
    const wakeId = randomUUID();
    const sleep = state.lastSleep;
    const cause = [natural && (clock.sleepMinutes ? '自己定的时间到了' : '自然醒'),
      plans.some(p => !p.change) && (!natural && clock.sleepMinutes ? '计划提前叫醒' : '计划到期'),
      ...new Set(plans.map(p => p.change).filter(Boolean)), shares.length && '到了考虑分享的时候'].filter(Boolean).join('、');
    const text = [
      `鲸时唤醒（${cause}），现在是 ${time.local(start)} ${settings.timezone}。本轮已提供 whaletime_rest，普通定时任务和真人聊天不提供。请以当前工具列表为准，其他回合的报错不影响本轮。`,
      ...(sleep ? [`上次 ${time.local(sleep.at)} 休息（${JSON.stringify(sleep.reason)}）${sleep.minutes ? `，想睡 ${sleep.minutes} 分钟` : ''}，当时预计 ${time.local(sleep.due)} 自然醒。期间${state.lastPromptAt >= sleep.at ? '用户回来聊过' : '没见用户发言'}。`] : []),
      ...(clock.pace?.until > start ? [`目前想${paceLabel(clock.pace.mode)}，到 ${time.local(clock.pace.until)} 恢复平常节奏。`] : []),
      ...(state.response ? [`此前连续主动生成 ${state.beforeContact} 次正文后用户回来过。${state.response === '未判断'
        ? '结合原对话判断是否接上话题，安静结束时可填 response；拿不准就留空。' : `上次判断：${state.response}。`}`] : []),
      ...due.filter(p => p.change).map(p => `关注目标 [${p.id}]：${JSON.stringify(p.repo ?? p.url ?? p.jobId)}`),
      ...(shares.length ? [shareHint(shares)] : []),
      ...(state.note ? [`上次休息前你给自己留了一句话（仅供参考）：${JSON.stringify(state.note)}`] : []),
      ...plans.map(p => `原计划 ${time.local(p.nextDueAt)} [${p.id}]${p.change ? ` ${p.change}` : ''}：${p.intent}`),
      ...(plans.length ? ['需要继续跟进时先用 whaletime_update 改期。静默收尾可用 results 逐条标记完成、放弃或受阻；一次性计划不会自动重试。'] : []),
      `主动搭话时机：${timingText}。`,
      blocked
        ? `${blocked}，当前不可主动联系。不要输出给用户的正文；可照常做事，无需继续处理时调用 whaletime_rest 安静结束。`
        : `当前可以主动联系。${timingAdvice}想分享就输出正文；无需汇报时不要输出正文，直接调用 whaletime_rest 安静结束。`,
      '仅做过事且未发言时用 title 留一句简短名头，供后续自己查看；直接休息不填。',
      '休息时可用 note 给自己留言，sleepMinutes 定下次睡多久，pace 临时调节作息。',
      '想以后再分享可用 whaletime_share，等变化用 whaletime_watch，定时间用 whaletime_set。没有牵挂就休息，不必安排任务。',
    ].join('\n');
    const message = createUserMessage({
      source: { kind: sourceKind, wakeId, form: 'notice', summary: '鲸时 · 系统唤醒' },
      content: [{ type: 'text', text }],
    });
    state.running = {
      wakeId, messageId: message.id, startedAt: start, naturalAt: natural ? naturalAt : null, roll,
      plans, blocked, timing: { factor: timing.factor, kind: timing.kind, minutes: timing.minutes == null ? null : Math.round(timing.minutes * 10) / 10 },
      tools: [], generatedText: false, sentAt: null, waiting, cause, response: state.response, shareIds: shares.map(s => s.id),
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
    const events = agent.session.snapshotEvents().toReversed();
    if (state.plans.some(p => p.jobId && p.nextDueAt == null)) {
      for (const event of events) if (event.type === 'job/settled') settleJob(state, event.data);
    }
    let end;
    for (const event of events) {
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
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const decision = await next();
    const state = states.get(agent.id);
    if (!state || decision.kind !== 'enter' || !decision.messages.some(human)) return decision;
    const shares = state.shares.filter(s => s.nextDueAt == null && s.expiresAt > now());
    if (!shares.length) return decision;
    const hint = createUserMessage({
      source: { kind: 'whaletime:share', form: 'notice', summary: '鲸时 · 之前想分享的事', ids: shares.map(s => s.id) },
      content: [{ type: 'text', text: `${shareHint(shares)}。先回应用户当前的话。` }],
    });
    return { ...decision, messages: [...decision.messages, hint] };
  }, global);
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
    if (type === 'job/settled') settleJob(state, data);
    const binding = agents.get(ctx.agents.get(state.sessionId));
    if (!binding) return;
    if (type === 'turn/start') binding.turn = data.turn;
    if (type === 'user/message' && human(data)) binding.userTurn = binding.turn;
    if (type === 'user/message' && data.source.kind === 'whaletime:share') {
      state.shares = state.shares.filter(s => !data.source.ids.includes(s.id));
      persist(state);
      arm();
    }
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
      state.shares = state.shares.filter(s => !wake.shareIds.includes(s.id));
      if (state.note) {
        wake.receivedNote = true;
        delete state.note;
      }
      persist(state);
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
      delete state.beforeContact;
      delete state.response;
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
            plans: [...state.plans, ...state.shares].map(p => ({
              id: p.id, intent: p.expiresAt ? '待分享的事' : p.intent, nextDueAt: p.nextDueAt, everyMinutes: p.everyMinutes,
              local: p.nextDueAt != null ? time.local(p.nextDueAt) : p.jobId ? '等待任务结束' : '下次真人来聊时',
              detail: p.expiresAt ? `保留至 ${time.local(p.expiresAt)}` : p.change ?? (pendingProbe(p)
                ? `${p.repo ? '检查正式版本' : '检查网页'}${p.unavailable ? '（上次读取失败）' : ''}` : undefined),
              running: !!state.running?.plans.some(d => d.id === p.id && d.nextDueAt === p.nextDueAt),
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
        const same = p => p.id === params.get('id') && String(p.nextDueAt) === params.get('nextDueAt');
        const items = state?.shares.some(same) ? state.shares : state?.plans;
        const plan = items?.find(same);
        if (!plan || archived(state.sessionId) || state.running?.plans.some(same)) {
          res.statusCode = 409;
          return res.end();
        }
        items.splice(items.indexOf(plan), 1);
        persist(state);
        arm();
        res.statusCode = 204;
        res.end();
      },
    }));
  });

  ctx.effect(() => async () => {
    closed = true;
    controller.abort();
    clearTimer(timer);
    for (const agent of agents.keys()) detach(agent);
    for (const state of states.values()) {
      if (state.running) finish(state, { kind: 'interrupted', reason: '插件卸载' });
    }
    await Promise.all([...owned].map(handle => handle.dispose()));
  });
}
