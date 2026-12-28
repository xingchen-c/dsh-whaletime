import { minute } from './time.mjs';

export function restriction(state, config, time, now) {
  if (time.quiet(now)) return '免打扰';
  if (state.lastSentAt != null && now - state.lastSentAt < config.cooldownMinutes * minute) return '搭话冷却';
  const count = state.day === time.day(now) ? state.count : 0;
  if (count >= config.dailyLimit) return '当日上限';
}
