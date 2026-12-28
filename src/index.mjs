import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { advance, calendar, minute, nextCheck } from './time.mjs';
import { restriction } from './delivery.mjs';
import { activityLog } from './history.mjs';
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

// 只覆盖这次唤醒仍在模型上下文中的连续消息。原始日志由 DSH 保留。
function foldRest(session, wake, local) {
  const nodes = session.surface.nodes;
  const start = nodes.lastIndexOf(wake.startSeq);
  if (start < 0) return false;
  const seqs = nodes.slice(start);
  const first = session.eventAt(seqs[0]);
  if (first?.data.id !== wake.messageId || first.data.source?.wakeId !== wake.wakeId) return false;
  const pending = new Map();
  let lastTool;
  for (const seq of seqs.slice(1)) {
    const event = session.eventAt(seq);
    if (event?.surfaceOp !== 'append') return false;
    const { type, data } = event;
    // DSH 会在快照被替换后自动重新注入最新的运行时上下文。
    if (type === 'user/message' && data.source.kind === 'runtime-context') continue;
    if (data.turn !== wake.turn) return false;
    // 普通对话切到自主回合时，宿主会为临时注册的 rest 追加工具变更通知。
    if (type === 'developer/message' && data.message.source.kind === 'tool-registry'
        && data.message.content.every(block => block.toolName === 'whaletime_rest')) continue;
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
  if (lastTool !== 'whaletime_rest' || pending.size) return false;
  const text = `[鲸时 ${local(wake.startedAt)}] ${wake.title ?? '安静休息'}`;
  session.append('user/message', createUserMessage({
    source: { kind: 'whaletime:rest', form: 'notice', summary: text },
    content: [{ type: 'text', text }],
  }), { surfaceOp: { op: 'replace', startSeq: wake.startSeq, endSeq: seqs.at(-1) }, sourceEventSeqs: seqs });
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
  let timer, closed = false, discovering = false;
  const eligible = header => header.origin !== 'subagent' && header.origin !== 'side';
  const file = id => join(directory, `${encodeURIComponent(id)}.json`);

  function persist(state) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const path = file(state.sessionId);
    writeFileSync(`${path}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  }

  function finish(state, reason, session) {
    const wake = state.running;
    const end = now();
    const workTools = wake.tools.filter(t => t.name !== 'whaletime_rest');
    wake.endedAt = end;
    wake.end = reason;
    if (reason.kind !== 'completed') wake.activity = 'failed';
    else if (wake.userJoined) wake.activity = 'user-joined';
    else if (wake.generatedText) wake.activity = 'text';
    else if (wake.tools.some(t => t.failed)) wake.activity = 'tool-error';
    else if (workTools.length) wake.activity = 'silent-work';
    else wake.activity = 'empty';
    if (wake.activity === 'silent-work') {
      const title = wake.rest?.title || wake.rest?.reason || workTools.map(t => t.name.replace(/^whaletime_/, '')).join('、');
      wake.title = title.replace(/\s+/g, ' ').slice(0, 80);
    } else if (wake.rest) delete wake.rest.title;
    if (session && wake.rest && ['silent-work', 'empty'].includes(wake.activity)) {
      wake.folded = false;
      try { wake.folded = foldRest(session, wake, time.local); }
      catch (error) { log.warn('静默折叠失败 session=%s %s', state.sessionId, error.message); }
    }
    if (wake.admitted) {
      state.plans = state.plans.filter(plan => {
        const due = wake.plans.find(p => p.id === plan.id && p.nextDueAt === plan.nextDueAt);
        if (!due) return true;
        if (plan.everyMinutes) advance(plan, end);
        return !!plan.everyMinutes;
      });
      state.retryAt = 0;
      state.naturalAt = time.nextNatural(end);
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
    if (!state.naturalAt || state.naturalAt < start || !time.active(state.naturalAt)) state.naturalAt = time.nextNatural(start);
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

  function syncScope() {
    const targets = new Set();
    if (settings.scopeMode === 'workspaces') {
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
    for (const sessionId of targets) add(sessionId);
    const start = now();
    for (const state of states.values()) {
      if (!state.naturalAt || !time.active(state.naturalAt)) {
        state.naturalAt = time.nextNatural(start);
        persist(state);
      }
    }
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
    settings = next;
    time = nextTime;
    for (const agent of ctx.agents.list()) known.set(agent.id, agent.session.header);
    syncScope();
    arm();
    if (settings.scopeMode === 'workspaces') void discover();
  }

  function arm() {
    clearTimer(timer);
    if (closed) return;
    let next = Infinity;
    for (const state of states.values()) {
      if (!checking.has(state)) next = Math.min(next, nextCheck(state, settings));
    }
    if (Number.isFinite(next)) timer = setTimer(tick, Math.min(2_147_483_647, Math.max(0, next - now())));
  }

  function tick() {
    const jobs = [];
    for (const state of states.values()) {
      if (!checking.has(state) && nextCheck(state, settings) <= now()) {
        checking.add(state);
        jobs.push(check(state).catch(error => {
          log.warn('唤醒失败 session=%s %s', state.sessionId, error.message);
          state.retryAt = now() + minute;
        }).finally(() => { checking.delete(state); arm(); }));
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
    if (!current() || nextCheck(state, settings) > now()) return;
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
    if (!current() || !inScope(agent.session.header) || nextCheck(state, settings) > now()) return;
    if (ctx.agents.get(sessionId) !== agent || agent.status !== 'idle' || agent.inbox.nextTurn.length || agent.inbox.nextStep.some(human)) {
      state.retryAt = now() + 15_000;
      return;
    }
    const start = now();
    if (state.naturalAt <= start && !time.active(start)) {
      state.naturalAt = time.nextNatural(start);
      persist(state);
    }
    const plans = state.plans.filter(p => p.nextDueAt <= start).map(p => ({ ...p })).sort((a, b) => a.nextDueAt - b.nextDueAt);
    const natural = state.naturalAt <= start;
    if (!natural && !plans.length) return;
    const blocked = restriction(state, settings, time, start);
    const timing = timingOf(state, settings, start);
    const timingText = `${timing.label}（因子 ${timing.factor}${timing.minutes == null ? '' : `，距用户上次说话约 ${Math.floor(timing.minutes)} 分钟`}）`;
    const timingAdvice = timing.kind === 'near'
      ? '刚聊过，更难开口：除非确有想主动分享的，否则优先安静结束。'
      : timing.kind === 'far' ? '冷久了，更想找用户：可以更主动分享。' : '';
    const wakeId = randomUUID();
    const text = [
      `系统唤醒（${natural ? plans.length ? '自然醒和计划' : '自然醒' : '计划'}），现在是 ${time.local(start)} ${settings.timezone}。`,
      ...plans.map(p => `原计划 ${time.local(p.nextDueAt)} [${p.id}]：${p.intent}`),
      `主动搭话时机：${timingText}。`,
      blocked
        ? `${blocked}，当前不可主动联系。不要输出给用户的正文；可照常做事，无需继续处理时调用 whaletime_rest 安静结束。`
        : `当前可以主动联系。${timingAdvice}想分享就输出正文；无需汇报时不要输出正文，直接调用 whaletime_rest 安静结束。`,
      '仅做过事且未发言时用 title 留一句简短名头，供后续自己查看；直接休息不填。',
      '可按现状继续、改期或放弃。',
    ].join('\n');
    const message = createUserMessage({
      source: { kind: sourceKind, wakeId, form: 'notice', summary: '鲸时 · 系统唤醒' },
      content: [{ type: 'text', text }],
    });
    state.running = {
      wakeId, messageId: message.id, startedAt: start, naturalAt: natural ? state.naturalAt : null,
      plans, blocked, timing: { factor: timing.factor, kind: timing.kind, minutes: timing.minutes == null ? null : Math.round(timing.minutes * 10) / 10 },
      tools: [], generatedText: false, sentAt: null,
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
      history,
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
        state.lastUserAt = Math.max(state.lastUserAt, end ?? event.time);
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
    if (!states.has(agent.id)) { add(agent.id); arm(); }
    const state = states.get(agent.id);
    if (state.restoreFailures) {
      delete state.restoreFailures;
      state.retryAt = 0;
      persist(state);
      arm();
    }
    attach(agent);
  }, global);
  ctx.on('agent/disposed', ({ agent }) => detach(agent), global);
  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    const state = states.get(agent.id);
    if (state && human(message)) { state.lastUserAt = now(); arm(); }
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
    }
    else if (type === 'user/message' && human(data)) {
      wake.userJoined = true;
      binding.removeRest?.();
      binding.removeRest = null;
    } else if (!wake.admitted || wake.userJoined || data?.turn !== wake.turn) return;
    else if (type === 'assistant/message') {
      if (!data.message.content.some(b => b.type === 'text' && b.text.trim())) return;
      wake.generatedText = true;
      if (wake.sentAt != null) { persist(state); return; }
      wake.sentAt = now();
      state.lastSentAt = wake.sentAt;
      const day = time.day(wake.sentAt);
      state.count = state.day === day ? state.count + 1 : 1;
      state.day = day;
    }
    else if (type === 'tool/call') wake.tools.push({ name: data.name, callId: data.callId });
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
