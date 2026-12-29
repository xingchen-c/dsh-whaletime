// 真实宿主设置服务、独立 profile 和磁盘往返；不连接 QQ 或模型。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import * as whaletime from '../src/host.mjs';

if (!process.env.DSH_RUNTIME_PACKAGE) throw new Error('请指定 DSH_RUNTIME_PACKAGE');
const require = createRequire(process.env.DSH_RUNTIME_PACKAGE);
const load = async name => import(pathToFileURL(require.resolve(name)).href);
const { boot, initProfile, readProfilePatches } = await load('@deepseek-ai/dsh-app-boot');
const { default: Editor } = await load('@deepseek-ai/dsh-config-editor');
const { default: Settings } = await load('@deepseek-ai/dsh-settings');
const { default: z } = await load('@deepseek-ai/schemastery');
const home = mkdtempSync(join(tmpdir(), 'whaletime-settings-profile-'));
const dir = join(home, 'profiles', 'test');
const previousHome = process.env.DSH_HOME;
process.env.DSH_HOME = join(home, '.dsh');
const contexts = [];
try {
  initProfile(dir, ['whale-test-bundle']);
  const bundle = join(dir, 'node_modules', 'whale-test-bundle');
  mkdirSync(bundle, { recursive: true });
  writeFileSync(join(home, 'package.json'), '{"name":"whaletime-settings-probe"}');
  writeFileSync(join(bundle, 'package.json'), JSON.stringify({ name: 'whale-test-bundle', version: '1.0.0',
    dsh: { bundle: { patch: 'cordis.patch.yml' } } }));
  writeFileSync(join(bundle, 'cordis.patch.yml'), JSON.stringify([{ insert: [
    { id: 'config-editor', name: 'cordis:editor' }, { id: 'settings', name: 'cordis:settings' },
    { id: 'whaletime', name: 'cordis:whaletime', config: { scopeMode: 'sessions', sessionIds: ['private-test'],
      workspacePaths: [], timezone: 'UTC', active: '08:00-20:00', minMinutes: 30, maxMinutes: 90,
      idleMinutes: 10, mergeMinutes: 5, quiet: '22:00-08:00', cooldownMinutes: 120, dailyLimit: 2 } },
  ] }]));
  writeFileSync(join(dir, 'cordis.yml'), '[]\n');
  const profile = { name: 'test', startedBundles: ['whale-test-bundle'], dir, patchPath: join(dir, 'cordis.patch.yml'),
    installAnchor: join(home, 'package.json'), cwd: home, home, overlays: [], overlayPaths: [], telemetryDisabledEnv: undefined };
  const start = async () => {
    const ctx = await boot('test', join(dir, 'cordis.yml'), readProfilePatches('test', profile), ctx => {
      ctx.provide('profileContext', profile);
      ctx.provide('agents', { list() { return []; }, get() { return undefined; } });
      ctx.provide('tools', { register() { return () => {}; } });
      ctx.provide('appReady', { onReady(fn) { fn(); return () => {}; } });
      Object.assign(ctx.loader.builtins, { editor: Editor, settings: Settings, whaletime });
    });
    contexts.push(ctx); return ctx;
  };
  const ctx = await start();
  const view = () => ctx.settings.describe().find(row => row.ns === 'whaletime');
  const before = view();
  assert.ok(before); assert.equal(before.autoGenerate, false);
  assert.deepEqual(before.value.sessionIds, ['private-test']);
  assert.equal(before.value.timezone, 'UTC');
  assert.equal(before.value.dailyLimit, 2);
  assert.deepEqual(Object.keys(new z(before.schema).dict).sort(),
    ['active', 'adaptiveRest', 'cooldownMinutes', 'dailyLimit', 'farFactor', 'farThresholdMinutes', 'idleMinutes', 'maxMinutes', 'mergeMinutes', 'minMinutes', 'missBonus', 'nearFactor', 'nearThresholdMinutes', 'quiet', 'rollEnabled', 'scopeMode', 'sessionIds', 'timezone', 'wakeChance', 'workspacePaths']);
  assert.equal(before.value.adaptiveRest, false);
  assert.equal(before.value.rollEnabled, false);
  assert.equal(before.value.nearThresholdMinutes, 20);
  assert.equal(before.value.nearFactor, 0.15);
  assert.equal(before.value.farThresholdMinutes, 360);
  assert.equal(before.value.farFactor, 1.5);
  const entry = ctx.configEditor.entries().find(row => row.options.id === 'whaletime');
  const uid = entry.fiber.uid;
  await ctx.settings.mutate('whaletime', [
    { op: 'set', path: ['sessionIds'], value: ['private-test', 'second-test'] },
    { op: 'set', path: ['timezone'], value: 'Asia/Tokyo' },
    { op: 'set', path: ['active'], value: '09:00-18:00' },
    { op: 'set', path: ['minMinutes'], value: 20 },
    { op: 'set', path: ['maxMinutes'], value: 80 },
    { op: 'set', path: ['adaptiveRest'], value: true },
    { op: 'set', path: ['rollEnabled'], value: true },
    { op: 'set', path: ['wakeChance'], value: 40 },
    { op: 'set', path: ['missBonus'], value: 15 },
    { op: 'set', path: ['idleMinutes'], value: 15 },
    { op: 'set', path: ['mergeMinutes'], value: 6 },
    { op: 'set', path: ['quiet'], value: '23:00-07:00' },
    { op: 'set', path: ['cooldownMinutes'], value: 90 },
    { op: 'set', path: ['dailyLimit'], value: 3 },
    { op: 'set', path: ['nearThresholdMinutes'], value: 15 },
    { op: 'set', path: ['nearFactor'], value: 0.25 },
    { op: 'set', path: ['farThresholdMinutes'], value: 300 },
    { op: 'set', path: ['farFactor'], value: 1.75 },
  ], before.revision);
  assert.equal(entry.fiber.uid, uid);
  assert.equal(view().value.scopeMode, 'sessions');
  assert.deepEqual(view().value.sessionIds, ['private-test', 'second-test']);
  assert.equal(view().value.timezone, 'Asia/Tokyo');
  assert.equal(view().value.dailyLimit, 3);
  assert.equal(view().value.cooldownMinutes, 90);
  assert.equal(view().value.nearThresholdMinutes, 15);
  assert.equal(view().value.nearFactor, 0.25);
  assert.equal(view().value.farThresholdMinutes, 300);
  assert.equal(view().value.farFactor, 1.75);
  assert.match(readFileSync(profile.patchPath, 'utf8'), /dailyLimit: 3/);
  const state = JSON.parse(readFileSync(join(process.env.DSH_HOME, 'whaletime', 'second-test.json'), 'utf8'));
  assert.equal(state.sessionId, 'second-test');
  assert.ok(existsSync(join(process.env.DSH_HOME, 'whaletime', 'private-test.json')));
  await ctx.settings.mutate('whaletime', [
    { op: 'set', path: ['scopeMode'], value: 'workspaces' },
    { op: 'set', path: ['workspacePaths'], value: ['/opt/dsh/bot'] },
  ], view().revision);
  assert.equal(view().value.scopeMode, 'workspaces');
  assert.deepEqual(view().value.workspacePaths, ['/opt/dsh/bot']);
  await assert.rejects(ctx.settings.mutate('whaletime', [{ op: 'set', path: ['minMinutes'], value: 0 }]));
  await assert.rejects(ctx.settings.mutate('whaletime', [
    { op: 'set', path: ['dailyLimit'], value: 4 },
  ], before.revision));
  await ctx.fiber.dispose();
  const reopened = await start();
  const restored = reopened.settings.describe().find(row => row.ns === 'whaletime');
  assert.equal(restored.value.scopeMode, 'workspaces');
  assert.deepEqual(restored.value.sessionIds, ['private-test', 'second-test']);
  assert.deepEqual(restored.value.workspacePaths, ['/opt/dsh/bot']);
  assert.equal(restored.value.timezone, 'Asia/Tokyo');
  assert.equal(restored.value.active, '09:00-18:00');
  assert.equal(restored.value.minMinutes, 20);
  assert.equal(restored.value.maxMinutes, 80);
  assert.equal(restored.value.rollEnabled, true);
  assert.equal(restored.value.adaptiveRest, true);
  assert.equal(restored.value.wakeChance, 40);
  assert.equal(restored.value.missBonus, 15);
  assert.equal(restored.value.idleMinutes, 15);
  assert.equal(restored.value.mergeMinutes, 6);
  assert.equal(restored.value.quiet, '23:00-07:00');
  assert.equal(restored.value.cooldownMinutes, 90);
  assert.equal(restored.value.dailyLimit, 3);
  assert.equal(restored.value.nearThresholdMinutes, 15);
  assert.equal(restored.value.nearFactor, 0.25);
  assert.equal(restored.value.farThresholdMinutes, 300);
  assert.equal(restored.value.farFactor, 1.75);
  console.log(JSON.stringify({ nativeSettingsRegistered: true, customPagePolicy: true,
    atomicWritePersisted: true, liveUpdateWithoutReload: true, newSessionStateCreated: true,
    restartRestoresSettings: true, staleWriteRejected: true, realModelCalls: 0, qqNetworkCalls: 0 }, null, 2));
} finally {
  for (const ctx of contexts.toReversed()) await ctx.fiber.dispose();
  if (previousHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previousHome;
  rmSync(home, { recursive: true, force: true });
}
