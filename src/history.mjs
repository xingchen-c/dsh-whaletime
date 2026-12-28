import { appendFileSync, closeSync, existsSync, fstatSync, openSync, readSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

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
    recent(limit) {
      if (!existsSync(file)) return [];
      const fd = openSync(file, 'r');
      try {
        let pos = fstatSync(fd).size, lines = 0;
        const chunks = [];
        // 按字节倒读，拼齐整行后再解码，避免截断中文或读取整本历史。
        while (pos && lines <= limit) {
          const chunk = Buffer.alloc(Math.min(pos, 8192));
          pos -= chunk.length;
          readSync(fd, chunk, 0, chunk.length, pos);
          chunks.push(chunk);
          for (const byte of chunk) if (byte === 10) lines++;
        }
        return Buffer.concat(chunks.reverse()).toString('utf8').split('\n').filter(Boolean)
          .slice(-limit).reverse().map(line => JSON.parse(line));
      } finally { closeSync(fd); }
    },
  };
}
