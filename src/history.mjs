import { appendFileSync, closeSync, existsSync, fstatSync, openSync, readSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function activitySummary(w, local) {
  const plans = w.plans ?? [];
  return {
    time: local(w.startedAt ?? w.checkedAt),
    trigger: w.naturalAt ? (plans.length ? '自然醒和计划' : '自然醒') : w.startedAt == null ? '恢复检查' : '计划',
    natural: w.naturalAt ? local(w.naturalAt) : undefined,
    due: plans.filter(p => p.nextDueAt != null).map(p => local(p.nextDueAt)),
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
    recent(limit, matches = () => true) {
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
            if (matches(wake)) rows.push(wake);
            if (rows.length === limit) break;
          }
        }
        return rows;
      } finally { closeSync(fd); }
    },
  };
}
