import { appendFileSync, closeSync, existsSync, fstatSync, openSync, readSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function toolActivity({ name, arguments: args }) {
  if (name === 'feiyu_recall') return '查阅日记';
  if (['read', 'edit', 'write'].includes(name)) {
    let path;
    try { path = JSON.parse(args)?.file_path; }
    catch { return; } // 宿主也会记录参数解析失败的调用。
    if (typeof path === 'string' && /(?:^|[\\/])手记\.md$/.test(path)) return name === 'read' ? '翻阅手记' : '写手记';
  }
}

export function recordUsage(wake, usage) {
  const cost = wake.usage ??= { calls: 0, reported: 0, input: 0, cached: 0, output: 0 };
  cost.calls++;
  if (usage) {
    cost.reported++;
    cost.input += usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
    cost.cached += usage.cacheReadTokens ?? 0;
    cost.output += usage.outputTokens;
  }
}

export function daySummary(directory, sessionId, time, day) {
  const totals = { wakes: 0, natural: 0, work: 0, texts: 0, attempts: 0, folded: 0,
    measured: 0, calls: 0, reported: 0, input: 0, cached: 0, output: 0 };
  const rows = activityLog(directory, sessionId).recent(Infinity,
    w => w.admitted && time.day(w.startedAt) === day,
    w => time.day(w.endedAt ?? w.checkedAt ?? w.startedAt) < day);
  for (const w of rows) {
    totals.wakes++;
    if (w.naturalAt) totals.natural++;
    if (w.activity === 'silent-work') totals.work++;
    if (w.generatedText) totals.texts++;
    if (w.folded != null) totals.attempts++;
    if (w.folded) totals.folded++;
    if (w.usage) {
      totals.measured++;
      for (const key of ['calls', 'reported', 'input', 'cached', 'output']) totals[key] += w.usage[key];
    }
  }
  return totals;
}

export function activitySummary(w, local) {
  const plans = w.plans ?? [];
  return {
    time: local(w.startedAt ?? w.checkedAt),
    trigger: w.naturalAt ? (plans.length ? '自然醒和计划' : '自然醒') : w.startedAt == null ? '恢复检查' : '计划',
    natural: w.naturalAt ? local(w.naturalAt) : undefined,
    due: plans.filter(p => p.nextDueAt != null).map(p => local(p.nextDueAt)),
    results: plans.filter(p => p.outcome).map(p => ({ id: p.id, outcome: p.outcome,
      next: p.followUpAt ? local(p.followUpAt) : undefined })),
    notes: [...new Set((w.tools ?? []).filter(t => t.label && t.failed === false).map(t => t.label))],
    usage: w.usage, waiting: w.waiting,
    leftNote: w.leftNote, receivedNote: w.receivedNote,
    chosenAt: w.chosenAt ? local(w.chosenAt) : undefined,
    timing: w.timing, roll: w.roll,
    activity: w.activity ?? w.end?.kind ?? 'running', title: w.activity === 'silent-work' ? w.title : undefined,
    restriction: w.blocked, generatedText: w.generatedText, folded: w.folded,
    reason: (w.rest?.reason || w.end?.reason)?.slice(0, 120),
  };
}

export function recentActivities(directory, states, local, filter = {}) {
  const limit = 20;
  const rows = [];
  const matches = w => (!filter.activity || (w.activity ?? w.end?.kind ?? 'running') === filter.activity)
    && (!filter.day || local(w.startedAt ?? w.checkedAt).startsWith(filter.day));
  for (const { sessionId, running } of states) {
    if (filter.sessionId && filter.sessionId !== sessionId) continue;
    const history = activityLog(directory, sessionId).recent(limit, matches);
    if (running && matches(running)) history.unshift(running);
    for (const wake of history) rows.push({ sessionId, wake });
  }
  const timestamp = row => row.wake.startedAt ?? row.wake.checkedAt;
  return rows.sort((a, b) => timestamp(b) - timestamp(a)).slice(0, limit)
    .map(({ sessionId, wake }) => ({ sessionId, ...activitySummary(wake, local) }));
}

export function activityLog(directory, sessionId) {
  const file = join(directory, `${encodeURIComponent(sessionId)}.jsonl`);
  return {
    migrate(history) {
      if (history?.length && !existsSync(file)) {
        writeFileSync(`${file}.tmp`, history.map(row => JSON.stringify(row) + '\n').join(''), { mode: 0o600 });
        renameSync(`${file}.tmp`, file);
      }
    },
    append(wake) {
      appendFileSync(file, JSON.stringify(wake) + '\n', { mode: 0o600 });
    },
    recent(limit, matches = () => true, stop = () => false) {
      if (!existsSync(file)) return [];
      const fd = openSync(file, 'r');
      try {
        let pos = fstatSync(fd).size, tail = Buffer.alloc(0);
        const rows = [];
        // 先匹配再截取，跨块的中文记录拼齐整行后再解码。
        while (pos && rows.length < limit) {
          const chunk = Buffer.alloc(Math.min(pos, 8192));
          pos -= chunk.length;
          readSync(fd, chunk, 0, chunk.length, pos);
          const block = Buffer.concat([chunk, tail]);
          const cut = pos ? block.indexOf(10) : -1;
          if (pos && cut < 0) { tail = block; continue; }
          tail = block.subarray(0, cut + 1);
          for (const line of block.toString('utf8', cut + 1).split('\n').reverse()) {
            if (!line) continue;
            const wake = JSON.parse(line);
            if (stop(wake)) return rows;
            if (matches(wake)) rows.push(wake);
            if (rows.length === limit) break;
          }
        }
        return rows;
      } finally { closeSync(fd); }
    },
  };
}
