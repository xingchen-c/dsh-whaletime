export const minute = 60_000;

function windowOf(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) throw new Error(`时段应为 HH:mm-HH:mm：${value}`);
  const [h, m, h2, m2] = match.slice(1).map(Number);
  const start = h * 60 + m;
  const end = h2 * 60 + m2;
  return { start, length: (end - start + 1440) % 1440 || 1440 };
}

export function calendar(config, random = Math.random) {
  const { timezone, minMinutes, maxMinutes } = config;
  const active = windowOf(config.active);
  const quiet = windowOf(config.quiet);
  const fmt = new Intl.DateTimeFormat('sv-SE', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  if (minMinutes > maxMinutes || (active.length < 1440 && minMinutes >= active.length)) {
    throw new Error('自然醒最短间隔须小于活跃窗口，且不大于最长间隔');
  }
  const local = ms => fmt.format(ms);
  function inside(ms, window) {
    const [h, m] = local(ms).slice(11, 16).split(':').map(Number);
    return (h * 60 + m - window.start + 1440) % 1440 < window.length;
  }
  function nextNatural(now, streak = 0, pace) {
    const max = active.length === 1440 ? maxMinutes : Math.min(active.length - 1, maxMinutes);
    const base = minMinutes + Math.floor(random() * (max - minMinutes + 1));
    const delay = Math.ceil(base * (pace === 'frequent' ? 0.5 : pace === 'slow' ? 2 : restFactor(streak)));
    const interval = (active.length === 1440 ? delay : Math.min(active.length - 1, delay)) * minute;
    return inWindow(now, interval);
  }
  function inWindow(now, interval) {
    if (active.length === 1440) return now + interval;
    // 只在排下一次自然醒时沿真实时间寻找窗口，跨午夜及夏令时不假设一天固定 24 小时。
    let start = now;
    for (let t = now; t <= now + 4 * 1440 * minute; t = (Math.floor(t / minute) + 1) * minute) {
      if (!inside(t, active)) start = null;
      else {
        start ??= t;
        if (t + minute > start + interval && inside(start + interval, active)) return start + interval;
      }
    }
    throw new Error('无法计算自然醒时间');
  }
  return {
    local, nextNatural, nextActive: ms => inWindow(ms, 0),
    active: ms => inside(ms, active),
    quiet: ms => inside(ms, quiet),
    day: ms => local(ms).slice(0, 10),
  };
}

export function restFactor(streak) {
  return streak >= 3 ? 2 : streak === 2 ? 1.5 : 1;
}

export function advance(plan, now) {
  const period = plan.everyMinutes * minute;
  plan.nextDueAt += (Math.floor((now - plan.nextDueAt) / period) + 1) * period;
}

export function nextCheck(state, config, naturalAt = state.naturalAt, lastUserAt = state.lastUserAt, shareAt = Infinity) {
  const times = [naturalAt, shareAt, ...state.plans.filter(p => p.nextDueAt != null && !pendingProbe(p)).map(p => p.nextDueAt)];
  const limit = Math.min(...times) + config.mergeMinutes * minute;
  const merged = Math.max(...times.filter(t => t <= limit));
  const wake = Math.max(merged, lastUserAt + config.idleMinutes * minute, state.retryAt);
  return Math.min(wake, ...state.plans.filter(pendingProbe).map(p => p.nextDueAt),
    ...(state.shares ?? []).map(s => s.expiresAt));
}

export const pendingProbe = plan => plan.intervalMinutes && !plan.change;

export function schedule(args, now, timezone) {
  const fields = ['at', 'afterMinutes', 'everyMinutes'].filter(key => args[key] !== undefined);
  if (fields.length !== 1) throw new Error('请指定且仅指定一种时间规则');
  const key = fields[0], value = args[key];
  let nextDueAt;
  if (key === 'at') {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
        || new Date(`${value.slice(0, 10)}T00:00:00Z`).toJSON()?.slice(0, 10) !== value.slice(0, 10)) {
      throw new Error('at 须为含时区偏移的 ISO 8601 时间');
    }
    nextDueAt = Date.parse(value);
  } else {
    if (!Number.isSafeInteger(value) || value < 1) throw new Error('间隔须为正整数分钟');
    nextDueAt = now + value * minute;
  }
  if (!(nextDueAt > now && nextDueAt <= 8.64e15)) throw new Error('请指定有效的未来时间');
  return { [key]: value, nextDueAt, timezone };
}
