import { createHash } from 'node:crypto';
import { minute } from './time.mjs';

// 网页只允许复查本会话已成功读取过的地址，不能通过关注工具增加任意请求目标。
function visited(agent, url) {
  const completed = new Set();
  for (const { type, data } of agent.session.snapshotEvents().toReversed()) {
    if (type === 'tool/result' && !data.message.isError) completed.add(data.message.source.callId);
    if (type === 'tool/call' && data.name === 'web_fetch' && completed.has(data.callId)) {
      try { if (JSON.parse(data.arguments).url === url) return true; }
      catch { /* 忽略宿主记录的无效调用 */ }
    }
  }
  return false;
}

async function fingerprint(web, watch, signal) {
  const url = watch.repo ? `https://api.github.com/repos/${watch.repo}/releases/latest` : watch.url;
  const result = await web.fetch({ url }, signal);
  if (result.statusCode !== 200 || result.truncated) throw new Error('关注目标未返回完整的成功响应');
  if (watch.repo) {
    const tag = JSON.parse(result.body.content).tag_name;
    if (!tag) throw new Error('没有找到最新正式版本');
    return tag;
  }
  const body = result.body.kind === 'html' ? result.body.content
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, ' ') : result.body.content;
  return createHash('sha256').update(body.replace(/\s+/g, ' ').trim()).digest('hex');
}

export async function createWatch(agent, args, now, signal) {
  const { jobId, repo, url, intervalMinutes = 60 } = args;
  const targets = [jobId, repo, url].filter(v => v !== undefined);
  if (targets.length !== 1 || typeof targets[0] !== 'string' || !targets[0].trim()) throw new Error('请选择一个关注目标');
  if (jobId) {
    const event = agent.session.snapshotEvents().findLast(e => ['job/registered', 'job/settled'].includes(e.type)
      && e.data.owner === agent.id && e.data.jobId === jobId);
    if (event?.type !== 'job/registered') throw new Error('未找到本会话仍在运行的任务');
    return { jobId, nextDueAt: null };
  }
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < 15 || intervalMinutes > 1440) throw new Error('检查间隔须为 15–1440 分钟');
  if (repo && !/^[\w-]+\/[\w.-]+$/.test(repo)) throw new Error('仓库格式应为 owner/repo');
  if (url) {
    const address = new URL(url);
    if (address.protocol !== 'https:' || address.username || address.password || !visited(agent, url)) {
      throw new Error('请先用 web_fetch 成功读取同一个 HTTPS 网页');
    }
  }
  const web = agent.ctx.get('web');
  if (!web || !agent.ctx.tools.get('web_fetch', agent)) throw new Error('本会话未启用网页读取');
  const baseline = await fingerprint(web, args, signal);
  return { repo, url, intervalMinutes, baseline, nextDueAt: now() + intervalMinutes * minute };
}

export async function probe(web, plan, now, signal) {
  try {
    const value = await fingerprint(web, plan, signal);
    delete plan.unavailable;
    if (value !== plan.baseline) {
      plan.change = plan.repo ? '正式版本更新' : '网页内容变化';
      plan.nextDueAt = now();
      return;
    }
  } catch {
    plan.unavailable = true;
  }
  plan.nextDueAt = now() + plan.intervalMinutes * minute;
}
