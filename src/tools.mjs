import { randomUUID } from 'node:crypto';
import { schedule } from './time.mjs';
import { activitySummary } from './history.mjs';

const text = { type: 'string' };
const minutes = { type: 'integer', minimum: 1 };
const fields = {
  intent: { ...text, description: '给将来自己的简短意图，不是发送授权' },
  at: { ...text, description: '指定时间，含时区偏移，例如 2026-12-31T21:00:00+08:00' },
  afterMinutes: { ...minutes, description: '多少分钟后一次' },
  everyMinutes: { ...minutes, description: '每隔多少分钟重复' },
};

function tool(name, description, properties, required, agent, run) {
  return {
    name: `whaletime_${name}`, description,
    parameters: { type: 'object', properties, required, additionalProperties: false },
    output: { schema: text, render: (_, value) => [{ type: 'text', text: value }] },
    async execute(args, exec) {
      exec.signal.throwIfAborted();
      if (exec.agent !== agent) throw new Error('工具仅限绑定的原会话');
      if (!args || typeof args !== 'object' || Array.isArray(args) ||
          Object.keys(args).some(key => !Object.hasOwn(properties, key))) throw new Error('无效参数');
      for (const key of ['id', 'intent', 'reason', 'title', 'note']) {
        if (required.includes(key) || args[key] !== undefined) {
          if (typeof args[key] !== 'string' || !args[key].trim()) throw new Error(`${key} 不能为空`);
        }
      }
      return JSON.stringify(run(args, exec));
    },
  };
}

export function planTools(agent, state, options) {
  const { now, save } = options;
  const view = plan => ({ ...plan, local: options.time.local(plan.nextDueAt) });
  function change(args, update) {
    const index = state.plans.findIndex(p => p.id === args.id);
    if (update && index < 0) throw new Error('当前会话无此计划');
    const old = state.plans[index];
    const reschedule = ['at', 'afterMinutes', 'everyMinutes'].some(k => args[k] !== undefined);
    if (!reschedule && update && args.intent === undefined) throw new Error('请指定新意图或新时间');
    const plan = {
      ...(!update || reschedule ? schedule(args, now(), options.config.timezone) : old),
      id: old?.id ?? randomUUID(), intent: args.intent?.trim() ?? old.intent,
    };
    if (update) state.plans[index] = plan;
    else state.plans.push(plan);
    save();
    return view(plan);
  }
  return [
    tool('set', '有具体的事想稍后跟进时，给未来的自己留一个安排，例如等更新或继续未完成的事。到点回到本会话再决定怎么做，不会自动发消息。at、afterMinutes、everyMinutes 三选一；已有安排用 update 改期。', fields, ['intent'], agent, args => change(args, false)),
    tool('update', '修改计划意图或重设时间（三种时间规则选一种）。', { id: text, ...fields }, ['id'], agent, args => change(args, true)),
    tool('list', '查看本会话计划、下次自然醒和预计检查时间。', {}, [], agent, () => ({
      timezone: options.config.timezone, ...options.scheduleView(),
      plans: state.plans.map(view),
    })),
    tool('history', '查看本会话最近的唤醒记录，最新在前。搭话限制不妨碍做事；生成正文不代表通道已送达。', {
      limit: { ...minutes, maximum: 20, description: '最近几条，默认 5，最多 20' },
    }, [], agent, ({ limit = 5 }) => {
      if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('条数须为 1 到 20 的整数');
      return options.history.recent(limit).map(w => activitySummary(w, options.time.local));
    }),
    tool('cancel', '取消本会话指定计划。', { id: text }, ['id'], agent, ({ id }) => {
      const index = state.plans.findIndex(p => p.id === id);
      if (index < 0) throw new Error('当前会话无此计划');
      state.plans.splice(index, 1);
      save();
      return { cancelled: id };
    }),
  ];
}

export function restTool(agent, wake, current) {
  return tool('rest', '无事可报、被限制主动联系或无需打扰用户时，作为唯一动作调用，安静结束这次自主活动；调用时不要输出任何正文。', {
    title: { ...text, description: '仅做事后静默时填写，作为日志与上下文的一行记录，不发给用户。直接休息不填。' },
    reason: { ...text, description: '简短说明为什么安静结束（可选）' },
    note: { ...text, maxLength: 120, description: '有没说完的想法时，给本会话下次醒来的自己留一句话。可省略，不用汇报。' },
    sleepMinutes: { ...minutes, maximum: 1440, description: '想自己决定下一次自然醒时填休息分钟数，最多一天。活跃时段外顺延，已有计划照常。省略按平常节奏。' },
    results: {
      type: 'array', description: '可选，逐条标记本轮到期计划：完成、放弃或受阻。要再看请先用 update 改期，标记不会重试。',
      items: { type: 'object', additionalProperties: false, required: ['id', 'status'],
        properties: { id: text, status: { type: 'string', enum: ['完成', '放弃', '受阻'] } } },
    },
  }, [], agent, ({ title, reason, note, sleepMinutes, results = [] }, exec) => {
    if (current() !== wake || !wake.admitted || wake.userJoined) throw new Error('仅限当前自主回合');
    if (note && [...note].length > 120) throw new Error('给自己的留言最多 120 字');
    if (sleepMinutes !== undefined && (!Number.isInteger(sleepMinutes) || sleepMinutes < 1 || sleepMinutes > 1440)) {
      throw new Error('休息时长须为 1 到 1440 的整数分钟');
    }
    const statuses = new Map();
    if (!Array.isArray(results)) throw new Error('计划结果须为数组');
    for (const item of results) {
      if (!wake.plans.some(plan => plan.id === item?.id) || statuses.has(item.id)
          || !['完成', '放弃', '受阻'].includes(item.status)) throw new Error('请为本轮到期计划各填写一个有效结果');
      statuses.set(item.id, item.status);
    }
    exec.concludeTurn();
    for (const plan of wake.plans) plan.outcome = statuses.get(plan.id);
    wake.rest = {};
    if (note) wake.rest.note = note.trim().replace(/\s+/g, ' ');
    if (sleepMinutes) wake.rest.sleepMinutes = sleepMinutes;
    if (title?.trim()) wake.rest.title = title.trim();
    if (reason?.trim()) wake.rest.reason = reason.trim();
    return null;
  });
}
