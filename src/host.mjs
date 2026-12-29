import z from '@deepseek-ai/schemastery';
export { name, inject, apply } from './index.mjs';

export const Config = z.object({
  scopeMode: z.union([z.const('sessions'), z.const('workspaces')]).default('sessions').volatile(),
  sessionIds: z.array(z.string().min(1)).default([]).volatile(),
  workspacePaths: z.array(z.string().min(1)).default([]).volatile(),
  timezone: z.string().min(1).default('Asia/Shanghai').volatile(),
  active: z.string().min(1).default('08:00-23:00').volatile(),
  minMinutes: z.natural().min(1).default(60).volatile(),
  maxMinutes: z.natural().min(1).default(180).volatile(),
  adaptiveRest: z.boolean().default(false).volatile(),
  rollEnabled: z.boolean().default(false).volatile(),
  wakeChance: z.natural().min(1).max(100).default(50).volatile(),
  missBonus: z.natural().max(100).default(10).volatile(),
  idleMinutes: z.natural().default(10).volatile(),
  mergeMinutes: z.natural().default(5).volatile(),
  quiet: z.string().min(1).default('22:00-08:00').volatile(),
  cooldownMinutes: z.natural().default(120).volatile(),
  dailyLimit: z.natural().default(2).volatile(),
  nearThresholdMinutes: z.natural().default(20).volatile(),
  nearFactor: z.number().min(0).default(0.15).volatile(),
  farThresholdMinutes: z.natural().default(360).volatile(),
  farFactor: z.number().min(0).default(1.5).volatile(),
});
