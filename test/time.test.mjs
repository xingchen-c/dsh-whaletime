import test from 'node:test';
import assert from 'node:assert/strict';
import { calendar, minute, schedule } from '../src/time.mjs';

test('跨午夜活跃时段、随机区间端点、独立免打扰与本地日界线', () => {
  const config = {
    timezone: 'Asia/Shanghai', active: '22:00-02:00', minMinutes: 30, maxMinutes: 60, quiet: '23:00-08:00',
  };
  const time = calendar(config, () => 0);
  const at = Date.parse('2030-01-01T23:50:00+08:00');
  assert.equal(time.local(time.nextNatural(at)), '2030-01-02 00:20:00');
  assert.equal(calendar(config, () => 0.999).nextNatural(at), at + 60 * minute);
  assert.equal(time.day(at), '2030-01-01');
  assert.ok(time.quiet(at) && time.active(at));
  assert.equal(time.local(time.nextNatural(at + 110 * minute)), '2030-01-02 22:30:00');
  assert.equal(time.quiet(Date.parse('2030-01-02T08:00:00+08:00')), false);
  assert.throws(() => calendar({ ...config, active: '12:00-12:15' }));
});

test('绝对时间带偏移且严格有效，拒绝过去时间、多个规则及无效周期', () => {
  const now = Date.parse('2030-01-01T00:00:00Z');
  const plan = args => schedule(args, now, 'Asia/Shanghai');
  assert.equal(plan({ at: '2030-01-01T09:00:00+08:00' }).nextDueAt, now + 60 * minute);
  for (const args of [{}, { at: '2030-02-30T01:00Z' }, { at: '2030-01-01T09:00' },
    { at: '2029-01-01T09:00Z' }, { everyMinutes: 0 }, { afterMinutes: 1, everyMinutes: 20 }]) {
    assert.throws(() => plan(args));
  }
});
