import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm';
import { Config } from '../src/host.mjs';
import { inject, mount } from '../src/index.mjs';
import { minute } from '../src/time.mjs';

export const id = 'whale-test';
export const text = value => ({ text: value });
export const call = (tool, args = {}, body) => ({ tool, args, text: body });
export const rest = reason => call('whaletime_rest', reason ? { reason } : {});
export const user = value => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: value }] });

export function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'whaletime-'));
  const clock = { ms: Date.parse('2030-01-01T12:00:00Z') };
  let current;
  t.after(async () => {
    await current?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const read = () => {
    const state = JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8'));
    const file = join(dir, `${id}.jsonl`);
    const history = existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
    Object.defineProperty(state, 'history', { value: history });
    return state;
  };

  async function boot(options = {}, { cold = false, sessions = [], beforeLoop, random } = {}) {
    await current?.close();
    const ctx = new Context(), fibers = [], errors = [], script = [], calls = [], wire = [], pending = [];
    let timer, agent, handle;
    if (sessions.length) ctx.provide('sessionQuery', { async listSessions() { return sessions.map(header => ({ header })); } });
    const channel = { send: async value => { wire.push(value); return { status: 'sent' }; } };
    const config = Config({ sessionIds: [id], timezone: 'UTC', active: '00:00-00:00',
      minMinutes: 30, maxMinutes: 30, idleMinutes: 0, ...options });
    current = { async close() {
      await handle?.dispose();
      for (const fiber of fibers.reverse()) await fiber.dispose();
      assert.deepEqual(errors, []);
    } };
    ctx.on('internal/error', e => errors.push(String(e)));
    const plugin = async (p, cfg) => {
      const fiber = ctx.plugin(p.default ?? p, cfg);
      fibers.push(fiber);
      await fiber.await();
      return fiber;
    };
    for (const name of ['llm', 'session-store', 'session-persistence-jsonl', 'session-data-persisted',
      'session-projection', 'system-prompt', 'tools', 'tool-registry-native', 'agent', 'agent-loop']) {
      if (name === 'agent-loop') await beforeLoop?.(ctx, plugin);
      await plugin(await import(`@deepseek-ai/dsh-${name}`), name === 'session-persistence-jsonl' ? { root: join(dir, 'sessions') } : {});
    }
    class Offline extends LlmAdapter {
      async *stream(request) {
        calls.push(request);
        const item = script.shift();
        if (!item) throw new Error('离线模型脚本已用尽');
        const action = typeof item === 'function' ? await item() : item;
        let index = 0;
        if (action.reasoning) {
          yield { type: 'block-start', index, blockType: 'reasoning' };
          yield { type: 'reasoning-delta', index, text: action.reasoning };
          yield { type: 'block-end', index, block: { type: 'reasoning', text: action.reasoning } };
          index++;
        }
        if (action.text) {
          yield { type: 'block-start', index, blockType: 'text' };
          yield { type: 'text-delta', index, text: action.text };
          yield { type: 'block-end', index, block: { type: 'text', text: action.text } };
          index++;
        }
        if (action.tool) {
          const id = `call-${calls.length}`, name = action.tool, args = JSON.stringify(action.args);
          yield { type: 'block-start', index, blockType: 'tool-call' };
          yield { type: 'tool-call-delta', index, id, name, argumentsDelta: args };
          yield { type: 'block-end', index, block: { type: 'tool-call', id, name, arguments: args } };
        }
        if (action.usage) yield { type: 'usage', usage: action.usage };
        yield { type: 'finish', reason: { kind: action.tool ? 'tool-calls' : 'stop' } };
      }
    }
    ctx.llm.registerAdapter(['offline'], new Offline());
    const global = { global: true };
    ctx.on('agent/created', ({ agent: a }) => { if (a.id === id) agent = a; }, global);
    ctx.on('session/event', (session, { type, data }) => {
      if (session.header.id !== id || type !== 'assistant/message') return;
      for (const b of data.message.content.filter(b => b.type === 'text')) pending.push(channel.send(b.text));
    }, global);
    await plugin({ name: 'test-whaletime', inject, apply(c) {
      mount(c, config, { directory: dir, now: () => clock.ms, random,
        setTimer(fn, ms) { timer = { fn, at: clock.ms + ms }; return timer; },
        clearTimer(key) { if (key === timer) timer = null; },
      });
    } });
    if (!cold) handle = await ctx.agents.create({ sessionId: id, meta: { cwd: dir }, agentOptions: { provider: 'offline', model: 'offline' } });
    return Object.assign(current, {
      ctx, config, script, calls, channel, wire, agent: () => agent, timer: () => timer,
      async chat(value) { agent.followup(user(value)); await agent.whenIdle(); },
      async step(minutes) {
        clock.ms += minutes * minute;
        if (timer && timer.at <= clock.ms) await timer.fn();
        await Promise.all(pending);
      },
    });
  }
  return { boot, read, clock, dir };
}
