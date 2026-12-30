import test from 'node:test';
import assert from 'node:assert/strict';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { fixture, rest, text, call, id, user } from './harness.mjs';
import { calendar, minute } from '../src/time.mjs';
import { activityLog, daySummary, recentActivities } from '../src/history.mjs';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const plan = (intent, afterMinutes) => call('whaletime_set', { intent, afterMinutes });
const wakeMessages = app => app.agent().session.snapshotEvents()
  .filter(e => e.type === 'user/message' && e.data.source.kind === 'schedule:whaletime').map(e => e.data);

test('待分享只提醒下一次真人交谈，跨重启，独立于留言，过期不唤醒', async t => {
  const { boot, read } = fixture(t);
  const first = await boot();
  first.script.push(call('whaletime_share', { intent: '下次聊潮汐' }), call('whaletime_rest', { note: '去散步' }));
  await first.step(30);
  assert.doesNotMatch(JSON.stringify(read().history), /下次聊潮汐/);
  const app = await boot({}, { cold: true });
  app.script.push(rest(), text('你好'), call('whaletime_share', { intent: '过期', ttlMinutes: 5 }), text('好'));
  await app.step(30);
  assert.match(JSON.stringify(app.calls[0].messages), /去散步/);
  assert.doesNotMatch(JSON.stringify(app.calls[0].messages), /下次聊潮汐/);
  await app.chat('在吗');
  assert.match(app.calls[1].messages.find(m => m.source?.kind === 'whaletime:share').content[0].text, /下次聊潮汐/);
  assert.equal(read().shares.length, 0);
  await app.chat('嗯');
  assert.equal(read().shares.length, 1);
  await app.step(5);
  assert.equal(read().shares.length, 0);
  assert.equal(app.calls.length, 4);
  assert.equal(read().count, 0);
});

test('分享碰到免打扰延后；可提前放弃，提醒本身不计作搭话', async t => {
  const { boot, read } = fixture(t);
  const app = await boot({ quiet: '12:00-12:20', mergeMinutes: 0 });
  app.script.push(call('whaletime_share', { intent: '海豚', afterMinutes: 5 }),
    call('whaletime_share', { intent: '海星' }), text('好'), rest());
  await app.chat('安排');
  await app.step(5);
  assert.equal(read().history.length, 0);
  const share = read().shares[1];
  await app.step(15);
  assert.match(wakeMessages(app)[0].content[0].text, /海豚/);
  assert.doesNotMatch(wakeMessages(app)[0].content[0].text, /海星/);
  assert.equal(read().count, 0);
  app.script.push(call('whaletime_cancel', { id: share.id }), rest());
  await app.step(30);
  assert.deepEqual(read().shares, []);
  assert.equal(read().history.at(-1).activity, 'silent-work');
});

test('临时节奏可跨重启和多次自然醒，到期恢复，计划先到且解释休息和真人来访', async t => {
  const { boot, read, clock } = fixture(t);
  const first = await boot({ mergeMinutes: 0 });
  first.script.push(plan('检查结果', 5), call('whaletime_rest', { sleepMinutes: 20, pace: 'frequent', paceMinutes: 50 }), text('在'));
  await first.step(30);
  await first.step(1);
  await first.chat('在吗');
  const app = await boot({ mergeMinutes: 0 }, { cold: true });
  app.script.push(rest(), rest(), rest(), rest());
  await app.step(4);
  assert.match(wakeMessages(app).at(-1).content[0].text, /计划提前叫醒[\s\S]*想睡 20 分钟.*用户回来聊过/);
  await app.step(15);
  assert.match(wakeMessages(app).at(-1).content[0].text, /自己定的时间到了/);
  assert.equal(read().naturalAt, clock.ms + 15 * minute);
  await app.step(15);
  assert.equal(read().naturalAt, clock.ms + 15 * minute);
  await app.step(15);
  assert.equal(read().naturalAt, clock.ms + 30 * minute);
  assert.equal(read().pace, undefined);
});

test('真人回来先记未判断，原会话静默确认接话或转移话题，新一次主动搭话重置', async t => {
  const { boot, read } = fixture(t);
  const app = await boot({ cooldownMinutes: 0 });
  for (const response of ['另聊别的', '接上话题']) {
    app.script.push(text('月亮'), text('嗯'), call('whaletime_rest', { response }), rest());
    await app.step(30);
    assert.equal(read().response, undefined);
    await app.chat(response === '接上话题' ? '月亮真圆' : '说点别的');
    assert.equal(read().response, '未判断');
    await app.step(30);
    assert.equal(read().response, response);
    assert.match(wakeMessages(app).at(-1).content[0].text, /此前连续主动生成 1 次正文后用户回来过/);
    await app.step(30);
    assert.ok(wakeMessages(app).at(-1).content[0].text.includes(response));
  }
});

test('临时放慢节奏后可提前恢复，不影响已有计划和免打扰', async t => {
  const { boot, read, clock } = fixture(t);
  const app = await boot({ quiet: '12:00-14:00' });
  app.script.push(plan('回来看', 10), call('whaletime_rest', { pace: 'slow' }), call('whaletime_rest', { pace: 'normal' }));
  await app.step(30);
  assert.equal(read().naturalAt, clock.ms + 60 * minute);
  await app.step(10);
  assert.match(wakeMessages(app).at(-1).content[0].text, /少醒几次[\s\S]*回来看[\s\S]*免打扰，当前不可主动联系/);
  assert.equal(read().naturalAt, clock.ms + 30 * minute);
  assert.equal(read().pace, undefined);
});

test('只接受本会话的后台任务结束事件，触发一次', async t => {
  const { boot, clock, read } = fixture(t);
  const app = await boot({ mergeMinutes: 0 });
  const job = { owner: id, jobId: 'test-job', startedAt: clock.ms, kind: 'shell', label: '测试' };
  const session = app.agent().session;
  session.append('job/registered', job);
  app.script.push(call('whaletime_watch', { intent: '等任务', jobId: job.jobId }), text('好'), rest());
  await app.chat('关注任务');
  assert.equal(read().plans[0].nextDueAt, null);
  await app.step(5);
  session.append('job/settled', { ...job, owner: 'other', status: 'completed', finishedAt: clock.ms });
  assert.equal(read().plans[0].nextDueAt, null);
  session.append('job/settled', { ...job, status: 'completed', finishedAt: clock.ms });
  await app.step(0);
  assert.match(wakeMessages(app)[0].content[0].text, /后台任务结束（completed）/);
  assert.deepEqual(read().plans, []);
});

test('网页和版本变化才唤醒，读取出错保留基线，离线检查不启动会话', async t => {
  const { boot, read } = fixture(t);
  let tag = 'v1', article = '第一段', statusCode = 200;
  const beforeLoop = ctx => ctx.provide('web', { async fetch({ url }) {
    const release = url.startsWith('https://api.github.com/repos/');
    return { statusCode, body: release ? { kind: 'text', content: JSON.stringify({ tag_name: tag }) }
      : { kind: 'html', content: `<article>${article}</article>` } };
  } });
  const options = { minMinutes: 120, maxMinutes: 120, mergeMinutes: 0 };
  const first = await boot(options, { beforeLoop });
  first.agent().ctx.tools.register({ name: 'web_fetch', description: '测试读取', parameters: { type: 'object', properties: { url: { type: 'string' } } },
    output: { schema: { type: 'string' }, render: (_, value) => [{ type: 'text', text: value }] }, async execute() { return '第一段'; } });
  const url = 'https://example.org/news';
  first.script.push(call('web_fetch', { url }), call('whaletime_watch', { intent: '看文章', url, intervalMinutes: 15 }),
    call('whaletime_watch', { intent: '看版本', repo: 'test/proj', intervalMinutes: 15 }), text('好'));
  await first.chat('关注');
  assert.equal(read().plans.length, 2, JSON.stringify(first.calls.at(-1).messages.slice(-2)));
  const app = await boot(options, { beforeLoop, cold: true });
  await app.step(15);
  assert.equal(app.agent(), undefined);
  tag = 'v2'; statusCode = 503;
  await app.step(15);
  assert.equal(app.calls.length, 0);
  assert.equal(read().plans[1].baseline, 'v1');
  assert.equal(read().plans[1].unavailable, true);
  statusCode = 200;
  app.script.push(rest(), rest());
  await app.step(15);
  assert.match(wakeMessages(app)[0].content[0].text, /正式版本更新/);
  assert.equal(read().plans.length, 1);
  article = '第二段';
  await app.step(15);
  assert.match(wakeMessages(app)[1].content[0].text, /网页内容变化/);
  assert.deepEqual(read().plans, []);
  assert.doesNotMatch(JSON.stringify(read().history), /第二段|example.org|baseline/);
});

test('1 连续自然醒直接休息，原生静默收尾，不发工具提示或扣额度', async t => {
  const { boot, read } = fixture(t);
  const app = await boot();
  app.script.push(rest('没事'), rest(), rest());
  for (let i = 0; i < 3; i++) await app.step(30);
  const { history, count } = read();
  assert.equal(history.length, 3, JSON.stringify(history));
  assert.equal(count, 0);
  assert.deepEqual(app.wire, []);
  assert.equal(app.calls.length, 3);
  assert.equal(app.calls[2].messages.filter(m => m.source?.kind === 'whaletime:rest').length, 2);
  for (const w of history) {
    assert.equal(w.end.kind, 'completed', JSON.stringify(w));
    assert.ok(w.rest);
    assert.equal(w.generatedText, false);
    assert.equal(w.activity, 'empty');
    assert.equal(w.title, undefined);
    assert.equal(w.timing.factor, 1);
    assert.deepEqual(w.tools.map(t => t.name), ['whaletime_rest']);
  }
});

test('2 正常回合创建计划，关闭整套宿主后同 ID 从 JSONL 冷恢复，改期、查看及取消', async t => {
  const { boot, read, clock } = fixture(t);
  const first = await boot();
  first.script.push(plan('看看动画', 30), text('好'));
  await first.chat('半小时后看看');
  assert.ok(first.calls.every(r => !r.tools.some(t => t.name === 'whaletime_rest')));
  const saved = read().plans[0];
  assert.equal(saved.nextDueAt, clock.ms + 30 * minute);
  assert.equal(first.agent().ctx.tools.get('whaletime_rest'), undefined);
  const app = await boot({}, { cold: true });
  assert.equal(app.agent(), undefined);
  assert.equal(read().naturalAt, saved.nextDueAt);
  app.script.push(call('whaletime_update', { id: saved.id, afterMinutes: 45 }), rest());
  await app.step(30);
  assert.equal(app.agent()?.id, id, JSON.stringify(read().history));
  assert.match(wakeMessages(app)[0].content[0].text, /看看动画/);
  assert.match(JSON.stringify(app.calls[0].messages), /半小时后看看/);
  assert.equal(read().plans[0].nextDueAt, clock.ms + 45 * minute);
  app.script.push(call('whaletime_list'), call('whaletime_cancel', { id: saved.id }), text('已取消'));
  await app.chat('不用了');
  assert.deepEqual(read().plans, []);
  assert.equal(read().history.length, 1);
});

test('3 聊天中两计划和自然醒顺延，交谈结束后空闲十分钟只醒一次', async t => {
  const { boot, read } = fixture(t);
  const app = await boot({ idleMinutes: 10 });
  const started = Promise.withResolvers(), done = Promise.withResolvers();
  app.script.push(plan('第一件', 28), plan('第二件', 32), async () => {
    started.resolve(); await done.promise; return text('继续聊天');
  }, rest());
  const chat = app.chat('聊聊天');
  await started.promise;
  await app.step(35);
  assert.deepEqual(read().history, []);
  done.resolve();
  await chat;
  await app.step(9);
  assert.equal(wakeMessages(app).length, 0);
  await app.step(1);
  const [wake] = read().history;
  assert.equal(wakeMessages(app).length, 1);
  assert.deepEqual(wake.plans.map(p => p.intent), ['第一件', '第二件']);
  assert.ok(wake.naturalAt);
  assert.equal(wake.startedAt - wake.naturalAt, 15 * minute);
  assert.deepEqual(read().plans, []);
});

test('4 静默做事后只留一行，保留实际日记、计划和原始事件', async t => {
  const { boot, read, dir } = fixture(t);
  const app = await boot();
  const file = join(dir, 'diary.txt');
  app.agent().ctx.tools.register({
    name: 'offline_diary', description: '本地隔离日记', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
    async execute() { writeFileSync(file, '小鲸鱼看见了月亮'); return '已写入月亮日记'; },
  });
  app.script.push(call('offline_diary'), plan('看看月亮', 10), rest('写完了'), rest());
  await app.step(30);
  assert.equal(readFileSync(file, 'utf8'), '小鲸鱼看见了月亮');
  assert.equal(read().history[0].activity, 'silent-work');
  assert.equal(read().history[0].rest.reason, '写完了');
  assert.equal(read().history[0].title, '写完了');
  assert.equal(read().plans[0].intent, '看看月亮');
  assert.equal(app.calls.length, 3);
  await app.step(10);
  const messages = app.calls[3].messages;
  assert.equal(read().history[0].folded, true);
  assert.doesNotMatch(JSON.stringify(messages), /已写入月亮日记|offline_diary/);
  assert.match(JSON.stringify(app.agent().session.snapshotEvents()), /已写入月亮日记/);
  assert.match(messages.find(m => m.source?.kind === 'whaletime:rest').content[0].text, /^\[鲸时 .*\] 写完了$/);
  assert.deepEqual(app.wire, []);
  assert.equal(read().count, 0);
});

test('5 免打扰、冷却及当日上限写入唤醒提示；只有自主回合的可见正文计额度', async t => {
  const { boot, read } = fixture(t);
  const app = await boot({ quiet: '12:20-12:50', dailyLimit: 1, cooldownMinutes: 45 });

  app.script.push(rest('免打扰'));
  await app.step(30);
  assert.match(wakeMessages(app).at(-1).content[0].text, /免打扰，当前不可主动联系.*whaletime_rest/);
  assert.equal(read().history.at(-1).activity, 'empty');
  assert.equal(read().count, 0);

  app.script.push(text('第一次'));
  await app.step(30);
  let state = read();
  assert.equal(state.history.at(-1).blocked, undefined);
  assert.equal(state.count, 1);
  assert.ok(state.history.at(-1).sentAt);
  assert.equal(state.lastSentAt, state.history.at(-1).sentAt);

  app.script.push(rest('冷却'));
  await app.step(30);
  assert.match(wakeMessages(app).at(-1).content[0].text, /搭话冷却/);
  assert.equal(read().count, 1);

  app.script.push(rest('满了'));
  await app.step(30);
  assert.match(wakeMessages(app).at(-1).content[0].text, /当日上限/);
  assert.equal(read().count, 1);

  app.script.push(text('用户回复'));
  await app.chat('在吗');
  assert.deepEqual(app.wire, ['第一次', '用户回复']);
  assert.equal(read().count, 1);
  assert.equal(read().history.length, 4);
});

test('6 同轮多段正文只计一次搭话，后续受限回合提示休息', async t => {
  const { boot, read } = fixture(t);
  const app = await boot({ dailyLimit: 1, cooldownMinutes: 0 });
  app.script.push(call('whaletime_list', {}, '甲'), text('乙'));
  await app.step(30);
  assert.deepEqual(app.wire, ['甲', '乙']);
  let state = read();
  assert.equal(state.count, 1);
  assert.equal(state.history.length, 1);
  const [wake] = state.history;
  assert.equal(wake.activity, 'text');
  assert.ok(wake.sentAt);
  assert.equal(wake.rest, undefined);
  app.script.push(rest('满了'));
  await app.step(30);
  assert.match(wakeMessages(app).at(-1).content[0].text, /当日上限/);
  assert.equal(read().count, 1);
});

test('无额外通道服务也可管理计划并自动唤醒；模型按提示用 rest 安静结束', async t => {
  const { boot, read } = fixture(t);
  const app = await boot();
  app.script.push(plan('以后看', 15), text('好'), rest());
  await app.chat('安排');
  assert.ok(app.timer());
  await app.step(15);
  assert.equal(read().plans.length, 0);
  assert.equal(read().history.length, 1);
  assert.equal(read().history[0].activity, 'empty');
  assert.equal(read().count, 0);
  assert.deepEqual(app.wire, ['好']);
});

test('到期间隔落在合并窗口，不提前执行下一件；取消后重新安排定时器', async t => {
  const { boot, read } = fixture(t);
  const app = await boot();
  app.script.push(plan('甲', 27), plan('乙', 31), plan('丙', 32), text('好'));
  await app.chat('安排三件事');
  await app.step(30);
  assert.deepEqual(read().history, []);
  app.script.push(call('whaletime_cancel', { id: read().plans[2].id }), text('好'), rest());
  await app.chat('取消丙');
  await app.step(1);
  assert.deepEqual(read().history[0].plans.map(p => p.intent), ['甲', '乙']);
});

test('重启跳过已错过的自然醒和积压周期，过期单次带原时间，周期保留历史快照', async t => {
  const { boot, read, clock } = fixture(t);
  const first = await boot();
  const start = clock.ms;
  first.script.push(plan('过期单次', 10), call('whaletime_set', { intent: '周期', everyMinutes: 20 }), text('好'));
  await first.chat('记录');
  clock.ms += 75 * minute;
  const app = await boot({}, { cold: true });
  app.script.push(rest(), rest());
  await app.step(0);
  const [wake] = read().history;
  assert.equal(wake.naturalAt, null);
  assert.equal(wake.plans[0].nextDueAt, start + 10 * minute);
  assert.equal(wake.startedAt, start + 75 * minute);
  assert.match(wakeMessages(app)[0].content[0].text, /13:15:00.*\n原计划 2030-01-01 12:10:00/);
  assert.equal(read().plans[0].nextDueAt, start + 80 * minute);
  await app.step(5);
  assert.equal(read().history[1].plans[0].nextDueAt, start + 80 * minute);
  assert.equal(read().plans[0].nextDueAt, start + 100 * minute);
});

test('冷恢复不存在的会话记录原因、保留计划，不创建替代会话', async t => {
  const { boot, read, dir, clock } = fixture(t);
  const app = await boot({}, { cold: true });
  const state = read();
  state.plans.push({ id: 'old', nextDueAt: clock.ms, intent: '待恢复' });
  writeFileSync(join(dir, `${id}.json`), JSON.stringify(state));
  const next = await boot({}, { cold: true });
  await next.step(0);
  assert.equal(read().history[0].end.kind, 'restore-failed');
  assert.ok(read().history[0].end.reason);
  assert.equal(read().plans[0].intent, '待恢复');
  assert.equal(next.ctx.agents.list().length, 0);
  assert.equal(app.calls.length, 0);
  await next.step(1);
  assert.equal(next.timer().at - clock.ms, 2 * minute);
  await next.step(2);
  assert.equal(next.timer().at - clock.ms, 4 * minute);
  assert.equal(read().history.length, 1);
});

test('静默折叠跨 JSONL 冷恢复，真人前文保留，旧唤醒与工具细节不再进入请求', async t => {
  const { boot, read } = fixture(t);
  const first = await boot();
  first.script.push(text('好的'), { ...call('whaletime_rest', { title: '不用留下的空唤醒标题', reason: '不会带进下轮的理由' }),
    reasoning: '离线思考标识' });
  await first.chat('真人前文');
  await first.step(30);
  assert.equal(read().history[0].folded, true);
  assert.match(JSON.stringify(first.agent().session.snapshotEvents()), /离线思考标识/);
  assert.equal(read().history[0].title, undefined);
  assert.equal(read().history[0].rest.title, undefined);
  const second = await boot({}, { cold: true });
  second.script.push(rest());
  await second.step(30);
  const messages = second.calls[0].messages;
  assert.equal(messages.filter(m => m.source?.kind === 'schedule:whaletime').length, 1);
  assert.equal(messages.filter(m => m.source?.kind === 'whaletime:rest').length, 1);
  assert.match(JSON.stringify(messages), /真人前文/);
  assert.doesNotMatch(JSON.stringify(messages), /不会带进下轮的理由|空唤醒标题|离线思考标识|call-2/);
});

test('技能、时间和工具变更穿插静默活动，冷恢复后保留宿主通知和一条活动记录', async t => {
  const { boot, read } = fixture(t);
  const app = await boot();
  app.script.push(text('好'));
  await app.chat('真人消息');
  app.agent().ctx.tools.register({
    name: 'offline_work', description: '离线任务', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_, value) => [{ type: 'text', text: value }] },
    async execute() { return '工作明细'; },
  });
  app.ctx.on('agent/pre-step', async ({ step }, next) => {
    const decision = await next();
    const snapshot = (kind, body, form = 'snapshot') => createUserMessage({
      source: { kind, form }, content: [{ type: 'text', text: body }],
    });
    return { ...decision, messages: [...decision.messages,
      ...(step === 1 ? [snapshot('skill-catalog', '技能清单', 'catalog')] : []),
      snapshot('time-context', `采样时间${step}`)] };
  }, { global: true });
  app.script.push({ ...call('offline_work'), reasoning: '思考明细' }, call('whaletime_rest', { title: '完成工作' }));
  await app.step(30);
  assert.equal(read().history[0].folded, true);
  const session = app.agent().session;
  const events = session.snapshotEvents();
  const changes = events.find(e => e.type === 'developer/message' && e.data.message.content.some(b => b.toolName === 'offline_work'));
  assert.ok(session.surface.nodes.includes(changes.seq));
  assert.equal(events.filter(e => e.data?.source?.kind === 'time-context').length, 2);
  const next = await boot({}, { cold: true });
  next.script.push(rest());
  await next.step(30);
  const messages = next.calls[0].messages;
  assert.equal(messages.filter(m => m.source?.kind === 'whaletime:rest').length, 1);
  assert.equal(messages.filter(m => m.source?.kind === 'schedule:whaletime').length, 1);
  const body = JSON.stringify(messages);
  assert.match(body, /真人消息.*技能清单.*采样时间1.*采样时间2.*完成工作/);
  assert.deepEqual(next.agent().session.deriveMessages().find(m => m.id === changes.data.message.id), changes.data.message);
  assert.doesNotMatch(body, /思考明细|工作明细/);
});

test('静默折叠保留工作区指令，收起本轮重复工具提醒，下一次请求只含一个活动名头', async t => {
  const { boot, read } = fixture(t);
  const app = await boot();
  app.script.push(text('收到'));
  await app.chat('真人消息');
  const remove = app.ctx.on('agent/pre-step', async ({ step }, next) => {
    const decision = await next();
    const source = step === 1 ? { kind: 'agent-instructions', form: 'instructions', changes: [] }
      : { kind: 'repeat-tool-reminder', form: 'notice' };
    const message = createUserMessage({ source, content: [{ type: 'text', text: step === 1 ? '工作区指令' : '本轮重复提醒' }] });
    return { ...decision, messages: [...decision.messages, message] };
  }, { global: true });
  app.script.push(call('whaletime_list'), call('whaletime_rest', { title: '核对过计划' }));
  await app.step(30);
  remove();
  assert.equal(read().history[0].folded, true);
  const cold = await boot({}, { cold: true });
  cold.script.push(rest());
  await cold.step(30);
  const messages = cold.calls[0].messages;
  assert.equal(messages.filter(m => m.source?.kind === 'whaletime:rest').length, 1);
  assert.match(JSON.stringify(messages), /真人消息.*工作区指令.*核对过计划/);
  assert.doesNotMatch(JSON.stringify(messages), /本轮重复提醒/);
});

test('连续两次 rest 间的宿主重复提醒随本轮折叠', async t => {
  const { boot, read } = fixture(t);
  const app = await boot();
  let first = true;
  app.ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    if (first && exec.name === 'whaletime_rest') {
      first = false;
      const reminder = createUserMessage({ source: { kind: 'repeat-tool-reminder', form: 'notice', summary: 'whaletime_rest × 3' },
        content: [{ type: 'text', text: '工具重复提醒' }] });
      return { ...decision, additionalContexts: [reminder] };
    }
    return decision;
  }, { global: true });
  app.script.push(rest(), rest());
  await app.step(30);
  assert.equal(app.calls.length, 2);
  assert.equal(read().history[0].folded, true);
  const messages = app.agent().session.deriveMessages();
  assert.equal(messages.filter(m => m.source?.kind === 'whaletime:rest').length, 1);
  assert.doesNotMatch(JSON.stringify(messages), /工具重复提醒/);
});

test('宿主快照后出现未知通知时整轮不改写', async t => {
  const { boot, read } = fixture(t);
  const app = await boot();
  app.ctx.on('agent/pre-step', async (_, next) => {
    const decision = await next();
    const extra = ['time-context', 'other'].map(kind => createUserMessage({
      source: { kind, form: 'snapshot' }, content: [{ type: 'text', text: kind }],
    }));
    return { ...decision, messages: [...decision.messages, ...extra] };
  }, { global: true });
  app.script.push(rest());
  await app.step(30);
  assert.equal(read().history[0].folded, false);
  const messages = app.agent().session.deriveMessages();
  assert.ok(messages.some(m => m.source?.kind === 'schedule:whaletime'));
  assert.ok(messages.some(m => m.source?.kind === 'other'));
  assert.ok(!messages.some(m => m.source?.kind === 'whaletime:rest'));
});

test('发过正文或工具失败后 rest 保留现场，不为这两类回合写名头', async t => {
  const { boot, read } = fixture(t);
  const app = await boot();
  app.script.push(call('whaletime_rest', { title: '说话后' }, '真人能看到这句'),
    call('whaletime_cancel', { id: 'missing-plan' }), call('whaletime_rest', { title: '失败后' }), text('在'));
  await app.step(30);
  await app.step(30);
  await app.chat('在吗');
  assert.deepEqual(read().history.map(w => w.activity), ['text', 'tool-error']);
  assert.ok(read().history.every(w => !w.title && !w.folded));
  const raw = JSON.stringify(app.calls.at(-1).messages);
  assert.match(raw, /真人能看到这句/);
  assert.match(raw, /missing-plan/);
});

test('旧历史迁移一次，按条数倒读，展示搭话限制和正文状态并隐藏原始内容', async t => {
  const { boot, read, dir, clock } = fixture(t);
  await boot({}, { cold: true });
  const file = join(dir, `${id}.json`);
  const old = { ...read(), history: [{ startedAt: clock.ms, plans: [], activity: 'text', generatedText: true,
    tools: [{ name: '不应回传'.repeat(3000) }], end: { kind: 'completed' } }] };
  writeFileSync(file, JSON.stringify(old));
  await boot({}, { cold: true });
  const app = await boot({ dailyLimit: 0 });
  assert.equal('history' in JSON.parse(readFileSync(file, 'utf8')), false);
  app.script.push(rest(), call('whaletime_history', { limit: 2 }), text('看完了'));
  await app.step(30);
  await app.chat('查历史');
  assert.equal(read().history.length, 2);
  const result = JSON.parse(app.calls.at(-1).messages.at(-1).content[0].text);
  assert.equal(result[0].restriction, '当日上限');
  assert.equal(result[0].generatedText, false);
  assert.equal(result[1].generatedText, true);
  assert.equal(result[1].tools, undefined);
});

test('最近触发只汇总生效会话，按时间取前 20 条，保留执行中与恢复失败，不返回计划正文', t => {
  const { dir } = fixture(t);
  const log = activityLog(dir, id);
  for (let i = 1; i <= 25; i++) log.append({ startedAt: i, plans: [{ intent: '私有计划' }], activity: 'empty' });
  activityLog(dir, 'other').append({ checkedAt: 26, end: { kind: 'restore-failed', reason: '恢复失败原因' } });
  activityLog(dir, 'disabled').append({ checkedAt: 28, end: { kind: 'restore-failed' } });
  const states = [{ sessionId: id, running: { startedAt: 27, naturalAt: 27, plans: [] } }, { sessionId: 'other' }];
  const rows = recentActivities(dir, states, String);
  assert.equal(rows.length, 20);
  assert.equal(rows[0].activity, 'running');
  assert.equal(rows[0].trigger, '自然醒');
  assert.equal(rows[1].sessionId, 'other');
  assert.equal(rows[1].reason, '恢复失败原因');
  assert.equal(rows.at(-1).time, '8');
  assert.doesNotMatch(JSON.stringify(rows), /私有计划|disabled/);
  assert.deepEqual(recentActivities(dir, states, String, { sessionId: id, activity: 'empty', day: '4' }).map(r => r.time), ['4']);
});

test('等待宿主活动检查时取消绑定，本次唤醒也停止', async t => {
  const { boot, read } = fixture(t);
  const app = await boot();
  app.ctx.on('workspace/session-activity', async () => {
    app.config.sessionIds = [];
    app.ctx.emit('settings/document-updated', 'whaletime');
    return [];
  });
  await app.step(30);
  assert.equal(app.timer(), null);
  assert.equal(app.calls.length, 0);
  assert.deepEqual(read().history, []);
});

test('受限回合仍可改期并安静结束；提示写明原因且不输出正文', async t => {
  const { boot, read } = fixture(t);
  const app = await boot({ quiet: '12:20-08:00' });
  app.script.push(call('whaletime_set', { intent: '安静看完', afterMinutes: 20 }), rest('看完了'));
  await app.step(30);
  const [wake] = read().history;
  assert.match(wakeMessages(app)[0].content[0].text, /免打扰，当前不可主动联系/);
  assert.deepEqual(wake.tools.map(t => t.name), ['whaletime_set', 'whaletime_rest']);
  assert.equal(wake.activity, 'silent-work');
  assert.equal(read().plans[0].intent, '安静看完');
  assert.deepEqual(app.wire, []);
  assert.equal(read().count, 0);
});

test('出站不拦截：模型违背受限提示时正文仍会发出并如实计为搭话', async t => {
  const { boot, read } = fixture(t);
  const app = await boot({ quiet: '12:20-12:50', dailyLimit: 0 });
  app.script.push(text('违规'));
  await app.step(30);
  const [wake] = read().history;
  assert.equal(wake.blocked, '免打扰');
  assert.match(wakeMessages(app)[0].content[0].text, /不要输出给用户的正文/);
  assert.deepEqual(app.wire, ['违规']);
  assert.equal(read().count, 1);
  assert.ok(wake.sentAt);
});

test('普通定时任务误调 rest 后，下次鲸时第一步仍明确提供并能静默收尾', async t => {
  const { boot, read } = fixture(t);
  const app = await boot();
  app.script.push(rest(), text('任务结束'), rest());
  app.agent().followup(createUserMessage({ source: { kind: 'schedule' }, content: [{ type: 'text', text: '普通定时任务' }] }));
  await app.agent().whenIdle();
  const offersRest = request => request.tools.some(tool => tool.name === 'whaletime_rest');
  assert.equal(offersRest(app.calls[0]), false);
  const result = app.agent().session.snapshotEvents().find(e => e.type === 'tool/result').data.message;
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /unknown tool.*whaletime_rest/i);
  await app.step(30);
  assert.ok(offersRest(app.calls[2]));
  const wake = app.calls[2].messages.find(m => m.source?.kind === 'schedule:whaletime');
  assert.match(wake.content[0].text, /本轮已提供 whaletime_rest.*当前工具列表/);
  assert.equal(read().history[0].folded, true);
  assert.deepEqual(app.wire, ['任务结束']);
});

test('用户中途插入 next-step，立即回到正常对话，不能再用 rest', async t => {
  const { boot, read } = fixture(t);
  const app = await boot({ dailyLimit: 0 });
  app.script.push(() => {
    app.agent().steer(user('插一句'));
    return call('whaletime_list');
  }, () => {
    assert.equal(app.agent().ctx.tools.get('whaletime_rest'), undefined);
    return text('收到插话');
  });
  await app.step(30);
  assert.deepEqual(app.wire, ['收到插话']);
  assert.equal(read().history[0].activity, 'user-joined');
  assert.equal(read().count, 0);
});

test('模型出错保留原因，不将失败当作空唤醒', async t => {
  const { boot, read } = fixture(t);
  const app = await boot();
  app.script.push(() => { throw new Error('offline model error'); });
  await app.step(30);
  const [wake] = read().history;
  assert.equal(wake.activity, 'failed');
  assert.match(wake.end.reason, /offline model error/);
  assert.equal(wake.sentAt, null);
  assert.equal(read().count, 0);
});

test('宿主 job 运行时等待，只有未来 schedule 时可以醒来', async t => {
  const { boot, read } = fixture(t);
  const app = await boot();
  let kind = 'job';
  app.ctx.on('workspace/session-activity', async ({ sessionId }, next) => {
    assert.equal(sessionId, id);
    return [{ kind }, ...await next()];
  });
  app.script.push(rest());
  await app.step(30);
  assert.deepEqual(read().history, []);
  kind = 'schedule';
  await app.step(1);
  assert.equal(read().history.length, 1);
});

test('用运行中实际落盘的检查点模拟崩溃：保留已发记录和意图，不自动重放', async t => {
  const { boot, read, dir } = fixture(t);
  const first = await boot();
  let checkpoint;
  first.script.push(plan('本次跟进', 30), text('好'), call('whaletime_list', {}, '已经发出'), () => {
    checkpoint = read();
    return rest();
  });
  await first.chat('安排');
  await first.step(30);
  assert.ok(checkpoint.running.sentAt);
  assert.equal(checkpoint.count, 1);
  renameSync(join(dir, `${id}.jsonl`), join(dir, 'after-checkpoint.jsonl'));
  writeFileSync(join(dir, `${id}.json`), JSON.stringify(checkpoint));
  const app = await boot({}, { cold: true });
  await app.step(1);
  const state = read();
  assert.equal(state.history[0].end.kind, 'interrupted');
  assert.equal(state.history[0].plans[0].intent, '本次跟进');
  assert.equal(state.history[0].sentAt, checkpoint.running.sentAt);
  assert.equal(state.count, 1);
  assert.deepEqual(state.plans, []);
  assert.deepEqual(app.calls, []);
});

test('按工作区生效：发现冷会话并按目录唤醒，新建会话自动纳入，目录外不生效', async t => {
  const { boot, read, dir } = fixture(t);
  const first = await boot();
  first.script.push(text('在'));
  await first.chat('在吗');
  const header = first.agent().session.header;
  const outside = { ...header, id: 'outside-ws', cwd: `${dir}-outside` };
  const app = await boot({ scopeMode: 'workspaces', workspacePaths: [dir] }, { cold: true, sessions: [header, outside] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.agent(), undefined);
  assert.ok(existsSync(join(dir, `${id}.json`)));
  assert.equal(existsSync(join(dir, 'outside-ws.json')), false);
  app.script.push(rest());
  await app.step(30);
  assert.equal(app.agent()?.id, id);
  assert.equal(read().history.length, 1);
  const inside = await app.ctx.agents.create({ sessionId: 'inside-ws', meta: { cwd: dir }, agentOptions: { provider: 'offline', model: 'offline' } });
  const nested = await app.ctx.agents.create({ sessionId: 'nested-ws', meta: { cwd: join(dir, 'nested') }, agentOptions: { provider: 'offline', model: 'offline' } });
  try {
    assert.ok(existsSync(join(dir, 'inside-ws.json')));
    assert.equal(existsSync(join(dir, 'nested-ws.json')), false);
    app.script.push(text('好'));
    inside.agent.followup(user('在吗'));
    await inside.agent.whenIdle();
    assert.ok(app.calls.at(-1).tools?.some(t => t.name === 'whaletime_set'));
  } finally { await inside.dispose(); await nested.dispose(); }
});

test('六份旧调度合为一个工作区时钟，重启沿用时间、每日次数和未中加成', async t => {
  const { boot, dir, read, clock } = fixture(t);
  const first = await boot();
  first.script.push(text('在'));
  await first.chat('真人交谈');
  const header = first.agent().session.header;
  const sessions = [header];
  for (let i = 1; i < 6; i++) {
    const sessionId = `old-${i}`;
    sessions.push({ ...header, id: sessionId });
    writeFileSync(join(dir, `${sessionId}.json`), JSON.stringify({ ...read(), sessionId,
      naturalAt: clock.ms + i * minute, lastUserAt: i <= 3 ? clock.ms - i * minute : 0,
      lastPromptAt: undefined, count: 1, day: '2030-01-01', lastSentAt: clock.ms - 2 * minute }));
  }
  const config = { scopeMode: 'workspaces', workspacePaths: [dir], dailyLimit: 5, cooldownMinutes: 0, rollEnabled: true };
  const options = { cold: true, sessions, random: () => 0.55 };
  const app = await boot(config, options);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.timer().at, clock.ms + 30 * minute);
  await app.step(30);
  assert.equal(app.calls.length, 0);
  assert.equal(read().history[0].activity, 'missed');
  const due = app.timer().at;
  await app.step(12);
  const after = await boot(config, options);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(after.timer().at, due);
  after.script.push(rest());
  await after.step(18);
  assert.equal(after.calls.length, 1);
  assert.equal(read().history[1].roll.bonus, 10);
  assert.equal(read().history[1].blocked, '当日上限');
  assert.equal(after.timer().at, clock.ms + 30 * minute);
  for (const { id } of sessions.slice(1)) assert.equal(existsSync(join(dir, `${id}.jsonl`)), false);
});

test('工作区只醒最近真人会话，切换继承时间、冷却和额度，旧计划仍回原会话', async t => {
  const { boot, dir, read } = fixture(t);
  const app = await boot({ scopeMode: 'workspaces', workspacePaths: [dir], dailyLimit: 1, cooldownMinutes: 15, mergeMinutes: 0 });
  const other = await app.ctx.agents.create({ sessionId: 'second', meta: { cwd: dir }, agentOptions: { provider: 'offline', model: 'offline' } });
  try {
    assert.equal(app.timer(), null);
    app.script.push(plan('旧安排', 35), text('好'));
    await app.chat('稍后看');
    const due = app.timer().at;
    await app.step(10);
    app.script.push(text('好'));
    other.agent.followup(user('换这里聊'));
    await other.agent.whenIdle();
    assert.equal(app.timer().at, due);
    app.script.push(text('想起来了'));
    await app.step(20);
    assert.equal(read().history.length, 0);
    assert.equal(app.calls.length, 4);
    app.script.push(rest());
    await app.step(5);
    assert.equal(read().history[0].blocked, '搭话冷却');
    assert.equal(read().history[0].waiting, 1);
    assert.equal(read().history[0].plans[0].intent, '旧安排');
    assert.equal(read().history[0].naturalAt, null);
    app.script.push(text('好'), rest());
    await app.chat('又回来了');
    await app.step(25);
    assert.equal(read().history[1].blocked, '当日上限');
    assert.equal(read().history[1].waiting, 0);
    assert.equal(app.calls.length, 7);
  } finally { await other.dispose(); }
});

test('掷骰未中不调用模型，重启保留加成，命中后清零，到期计划不掷骰', async t => {
  const { boot, read } = fixture(t);
  const config = { rollEnabled: true, wakeChance: 50, missBonus: 10 };
  const first = await boot(config, { random: () => 0.55 });
  first.script.push(text('好'));
  await first.chat('在吗');
  await first.step(30);
  assert.equal(first.calls.length, 1);
  assert.equal(read().history[0].activity, 'missed');
  const app = await boot(config, { cold: true, random: () => 0.55 });
  app.script.push(rest());
  await app.step(30);
  assert.equal(read().history[1].roll.threshold, 60);
  assert.equal(read().misses, 0);
  app.script.push(plan('等更新', 30), text('好'), rest());
  await app.chat('看一下');
  await app.step(30);
  assert.equal(read().history[2].roll, undefined);
  assert.equal(read().history[2].plans[0].intent, '等更新');
});

test('不同会话不注册工具，下一本地日重置额度，发送状态跨重启保留', async t => {
  const { boot, read, clock } = fixture(t);
  const config = { quiet: '01:00-02:00', dailyLimit: 1, cooldownMinutes: 0 };
  const first = await boot(config);
  const handle = await first.ctx.agents.create({ sessionId: 'other', agentOptions: { provider: 'offline', model: 'offline' } });
  try {
    handle.agent.followup(user('你好'));
    first.script.push(text('好'));
    await handle.agent.whenIdle();
    assert.ok(first.calls[0].tools?.every(t => !t.name.startsWith('whaletime_')) ?? true);
  } finally { await handle.dispose(); }
  first.script.push(text('第一次'));
  await first.step(30);
  const app = await boot(config, { cold: true });
  app.script.push(rest('满了'), text('新的一天'));
  await app.step(30);
  assert.equal(read().history.at(-1).blocked, '当日上限');
  assert.match(wakeMessages(app).at(-1).content[0].text, /当日上限/);
  assert.deepEqual(app.wire, []);
  clock.ms = Date.parse('2030-01-02T00:05:00Z');
  await app.step(0);
  assert.deepEqual(app.wire, ['新的一天']);
  assert.equal(read().count, 1);
});

test('主动搭话时机因子：刚聊过更难开口，冷久了更想找用户', async t => {
  {
    const { boot, read } = fixture(t);
    const app = await boot({ minMinutes: 10, maxMinutes: 10, nearThresholdMinutes: 20, nearFactor: 0.15 });
    app.script.push(text('在'), rest('刚聊完'));
    await app.chat('在吗');
    await app.step(10);
    const wake = read();
    assert.equal(wake.history[0].timing.kind, 'near');
    assert.equal(wake.history[0].timing.factor, 0.15);
    assert.equal(wake.history[0].timing.minutes, 10);
    const prompt = wakeMessages(app)[0].content[0].text;
    assert.match(prompt, /主动搭话时机：刚聊过，更难开口（因子 0\.15，距用户上次说话约 10 分钟）。/);
    assert.match(prompt, /刚聊过，更难开口：除非确有想主动分享的，否则优先安静结束。/);
  }
  {
    const { boot, read } = fixture(t);
    const app = await boot({ minMinutes: 120, maxMinutes: 120, farThresholdMinutes: 60, farFactor: 1.5 });
    app.script.push(text('在'), rest('冷久了'));
    await app.chat('在吗');
    await app.step(120);
    const wake = read();
    assert.equal(wake.history[0].timing.kind, 'far');
    assert.equal(wake.history[0].timing.factor, 1.5);
    assert.equal(wake.history[0].timing.minutes, 120);
    const prompt = wakeMessages(app)[0].content[0].text;
    assert.match(prompt, /主动搭话时机：冷久了，更想找用户（因子 1\.5，距用户上次说话约 120 分钟）。/);
    assert.match(prompt, /冷久了，更想找用户：可以更主动分享。/);
  }
});

test('无人回应时只降低搭话意愿，跨重启保留，真人发言恢复；多段正文只计一次', async t => {
  const { boot, read } = fixture(t);
  const settings = { cooldownMinutes: 0, dailyLimit: 4, farThresholdMinutes: 25 };
  const first = await boot(settings);
  first.script.push(text('好'), call('whaletime_list', {}, '一'), text('二'));
  await first.chat('在吗');
  await first.step(30);
  assert.equal(read().waiting, 1);
  const app = await boot(settings, { cold: true });
  app.script.push(text('新情况'), rest(), text('在'), rest());
  await app.step(30);
  await app.step(30);
  const prompts = wakeMessages(app).map(m => m.content[0].text);
  assert.match(prompts.at(-2), /主动生成 1 次正文.*送达未知/);
  assert.match(prompts.at(-1), /主动生成 2 次正文/);
  assert.match(prompts.at(-1), /优先留些空间/);
  assert.doesNotMatch(prompts.at(-1), /更主动分享/);
  await app.chat('我回来啦');
  await app.step(30);
  assert.equal(read().waiting, 0);
  assert.match(wakeMessages(app).at(-1).content[0].text, /更主动分享/);
});

test('自适应间隔跨重启保留，计划不延后，做事与聊天恢复正常节奏', async t => {
  const { boot, read, clock } = fixture(t);
  const settings = { adaptiveRest: true, mergeMinutes: 0 };
  const first = await boot(settings);
  first.script.push(plan('晚点看看', 115), text('好'), rest(), rest());
  await first.chat('安排');
  await first.step(30); await first.step(30);
  assert.equal(read().naturalAt, clock.ms + 45 * minute);
  const app = await boot(settings, { cold: true });
  app.script.push(rest(), call('whaletime_list'), rest(), rest(), rest(), text('好'));
  await app.step(45);
  assert.equal(read().naturalAt, clock.ms + 60 * minute);
  assert.equal(app.timer().at, clock.ms + 10 * minute);
  await app.step(10);
  assert.equal(read().history.at(-1).plans[0].intent, '晚点看看');
  assert.equal(app.timer().at, clock.ms + 30 * minute);
  await app.step(30); await app.step(30);
  assert.equal(app.timer().at, clock.ms + 45 * minute);
  await app.chat('在吗');
  assert.equal(app.timer().at, clock.ms + 30 * minute);
});

test('给自己的留言跨重启和掷骰未中保留，只在下一次接纳时带入，静默后不再出现', async t => {
  const { boot, read } = fixture(t);
  const first = await boot();
  first.script.push(call('whaletime_rest', { note: '下次想问问\n月亮的颜色' }), text('在呢'));
  await first.step(30);
  await first.chat('在吗');
  assert.doesNotMatch(JSON.stringify(first.calls[1].messages), /月亮的颜色/);
  assert.equal(read().history[0].leftNote, true);
  const app = await boot({ rollEnabled: true }, { cold: true, random: () => 0.55 });
  await app.step(30);
  assert.equal(read().history.at(-1).activity, 'missed');
  assert.equal(read().note, '下次想问问 月亮的颜色');
  app.script.push(rest(), text('好'));
  await app.step(30);
  assert.match(JSON.stringify(app.calls[0].messages), /下次想问问 月亮的颜色/);
  assert.equal(read().history.at(-1).receivedNote, true);
  assert.equal(read().note, undefined);
  assert.doesNotMatch(JSON.stringify(read().history), /月亮的颜色/);
  await app.chat('回来了');
  assert.doesNotMatch(JSON.stringify(app.calls[1].messages), /月亮的颜色/);
  assert.deepEqual(app.wire, ['好']);
});

test('自定睡眠跨重启保留，计划可以提前叫醒并接收留言，不改原时间，到点免掷骰一次', async t => {
  const { boot, read, clock } = fixture(t);
  const first = await boot({ adaptiveRest: true });
  first.script.push(rest(), plan('看更新', 15), call('whaletime_rest', { note: '看到第三集', sleepMinutes: 120 }));
  await first.step(30);
  await first.step(30);
  const due = clock.ms + 120 * minute;
  assert.equal(read().history.at(-1).chosenAt, due);
  const app = await boot({ rollEnabled: true, adaptiveRest: true }, { cold: true, random: () => 0.95 });
  app.script.push(rest(), rest());
  await app.step(15);
  assert.match(wakeMessages(app).at(-1).content[0].text, /看到第三集.*\n.*看更新/);
  assert.equal(app.timer().at, due);
  await app.step(105);
  assert.equal(read().history.at(-1).naturalAt, due);
  assert.equal(read().history.at(-1).roll, undefined);
  assert.doesNotMatch(JSON.stringify(app.calls[1].messages), /看到第三集/);
  assert.equal(read().sleepMinutes, undefined);
  await app.step(30);
  assert.equal(read().history.at(-1).activity, 'missed');
});

test('工作区换会话沿用自己选的短间隔，留言只交给原会话', async t => {
  const { boot, dir, read } = fixture(t);
  const app = await boot({ scopeMode: 'workspaces', workspacePaths: [dir], mergeMinutes: 0 });
  const other = await app.ctx.agents.create({ sessionId: 'second', meta: { cwd: dir }, agentOptions: { provider: 'offline', model: 'offline' } });
  try {
    app.script.push(text('好'), plan('再看看', 20), call('whaletime_rest', { note: '还差一页', sleepMinutes: 8 }));
    await app.chat('在吗');
    await app.step(30);
    app.script.push(text('在'), rest(), rest());
    other.agent.followup(user('换个地方聊'));
    await other.agent.whenIdle();
    await app.step(8);
    assert.equal(app.calls.length, 5);
    assert.doesNotMatch(JSON.stringify(app.calls[4].messages), /还差一页/);
    assert.equal(read().note, '还差一页');
    await app.step(12);
    assert.match(JSON.stringify(app.calls[5].messages), /还差一页/);
    assert.equal(read().note, undefined);
  } finally { await other.dispose(); }
});

test('自己选的时间跨出活跃窗口，顺延到下一次窗口开始', async t => {
  const { boot, read } = fixture(t);
  const app = await boot({ active: '08:00-13:00' });
  app.script.push(call('whaletime_rest', { sleepMinutes: 30 }));
  await app.step(30);
  assert.equal(read().naturalAt, Date.parse('2030-01-02T08:00:00Z'));
});

test('聊天把自定自然醒推到窗口外时保留免掷骰，下一次开放再醒', async t => {
  const { boot, read } = fixture(t);
  const app = await boot({ active: '08:00-13:00', idleMinutes: 15, rollEnabled: true, wakeChance: 100 }, { random: () => 0.9 });
  app.script.push(call('whaletime_rest', { sleepMinutes: 25 }), text('好'), rest());
  await app.step(30);
  await app.step(20);
  await app.chat('等一下');
  await app.step(15);
  assert.equal(app.timer().at, Date.parse('2030-01-02T08:00:00Z'));
  await app.step(18 * 60 + 55);
  assert.equal(read().history.length, 2);
  assert.equal(read().history[1].roll, undefined);
});

test('留言和时长越界时不提前结束，改正后才生效', async t => {
  const { boot, read } = fixture(t);
  const app = await boot();
  app.script.push(call('whaletime_rest', { note: '鱼'.repeat(121) }),
    call('whaletime_rest', { note: '无效留言', sleepMinutes: 1441 }),
    call('whaletime_rest', { note: '明天再看', sleepMinutes: 1440 }));
  await app.step(30);
  assert.deepEqual(read().history[0].tools.map(tool => tool.failed), [true, true, false]);
  assert.equal(read().note, '明天再看');
  assert.equal(read().sleepMinutes, 1440);
});

test('合并计划分别记录结果，改期优先，失败不自动重试，历史隐藏原意图', async t => {
  const { boot, read, dir } = fixture(t);
  const app = await boot();
  app.script.push(plan('私有甲', 10), plan('私有乙', 10), plan('私有丙', 10), text('好'));
  await app.chat('安排');
  const [a, b, c] = read().plans;
  app.script.push(call('whaletime_update', { id: b.id, afterMinutes: 10 }),
    call('whaletime_rest', { results: [{ id: a.id, status: '完成' }, { id: c.id, status: '放弃' }] }));
  await app.step(10);
  const [row] = recentActivities(dir, [read()], String);
  assert.deepEqual(row.results.map(p => p.outcome), ['完成', '已改期', '放弃']);
  assert.equal(row.results[1].next, String(read().plans[0].nextDueAt));
  assert.doesNotMatch(JSON.stringify(row), /私有/);
  app.script.push(call('whaletime_rest', { results: [{ id: a.id, status: '完成' }] }), rest());
  await app.step(10);
  assert.equal(read().history.at(-1).plans[0].outcome, '本轮有工具失败');
  assert.deepEqual(read().plans, []);
});

test('周期安排本次受阻保留下次时间，未标记的计划不推断已完成', async t => {
  const { boot, read, clock } = fixture(t);
  const app = await boot();
  app.script.push(call('whaletime_set', { intent: '再看看', everyMinutes: 10 }), plan('另一个', 10), text('好'));
  await app.chat('先安排');
  const [repeat] = read().plans;
  app.script.push(call('whaletime_rest', { results: [{ id: repeat.id, status: '受阻' }] }));
  await app.step(10);
  const { plans, history } = read();
  assert.equal(plans.length, 1);
  assert.equal(plans[0].nextDueAt, clock.ms + 10 * minute);
  assert.equal(history[0].plans[0].followUpAt, plans[0].nextDueAt);
  assert.deepEqual(history[0].plans.map(p => p.outcome), ['受阻', '未标记']);
});

test('文件动作只记类别，统计完整本地日和上报用量，折叠不带路径及原文', async t => {
  const { boot, read, dir, clock } = fixture(t);
  const app = await boot();
  app.agent().ctx.tools.register({
    name: 'edit', description: '隔离文件', parameters: { type: 'object', properties: { file_path: { type: 'string' } } },
    output: { schema: { type: 'string' }, render: (_, value) => [{ type: 'text', text: value }] },
    async execute() { return '私有文件内容'; },
  });
  const time = calendar({ timezone: 'UTC', active: '00:00-00:00', quiet: '22:00-08:00', minMinutes: 30, maxMinutes: 30 });
  const log = activityLog(dir, id);
  log.append({ startedAt: clock.ms - 1440 * minute, admitted: true, generatedText: true });
  for (let i = 0; i < 21; i++) log.append({ startedAt: clock.ms, admitted: true, activity: 'empty' });
  app.script.push({ ...call('edit', { file_path: '/私有目录/草稿.md' }), usage: {
    inputTokens: 13, cacheReadTokens: 52, cacheWriteTokens: 5, outputTokens: 7, reasoningTokens: 3,
  } }, rest(), rest());
  await app.step(30); await app.step(30);
  const work = read().history.at(-2);
  assert.equal(work.title, '编辑文件');
  assert.deepEqual(recentActivities(dir, [read()], time.local)[1].notes, ['编辑文件']);
  assert.doesNotMatch(JSON.stringify([work, app.calls.at(-1).messages]), /私有目录|私有文件内容/);
  assert.deepEqual(daySummary(dir, id, time, time.day(clock.ms)), {
    wakes: 23, natural: 2, work: 1, texts: 0, attempts: 2, folded: 2,
    measured: 2, calls: 3, reported: 1, input: 70, cached: 52, output: 7,
  });
});

test('静默做事轮次用 rest.title 留名头，未提供时用 reason 或工具名兜底', async t => {
  const { boot, read } = fixture(t);
  const app = await boot();
  app.agent().ctx.tools.register({
    name: 'offline_diary', description: '本地隔离日记', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
    async execute() { return '已写入'; },
  });
  app.script.push(call('offline_diary'), call('whaletime_rest', { title: '写完月亮日记', reason: '写完了' }),
    call('offline_diary'), rest('安静看完'),
    call('offline_diary'), rest());
  await app.step(30);
  let wake = read().history[0];
  assert.equal(wake.activity, 'silent-work');
  assert.equal(wake.title, '写完月亮日记');
  assert.match(wakeMessages(app)[0].content[0].text, /title.*名头/);
  await app.step(30);
  wake = read().history[1];
  assert.equal(wake.activity, 'silent-work');
  assert.equal(wake.title, '安静看完');
  await app.step(30);
  wake = read().history[2];
  assert.equal(wake.activity, 'silent-work');
  assert.equal(wake.title, 'offline_diary');
});
