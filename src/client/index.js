window.__ModuleLoader__.load({
  id: 'dsh-whaletime',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useSyncExternalStore, useId } = React;
    const css = `
      .whale-settings { max-width:760px; color:var(--dsw-alias-label-primary); padding:8px 4px 24px; font-size:14px; line-height:1.6; }
      .whale-settings * { box-sizing:border-box; }
      .whale-settings h2 { margin:0 0 6px; font-size:21px; font-weight:600; }
      .whale-settings h3 { margin:0; font-size:15px; font-weight:600; }
      .whale-settings p { margin:6px 0 14px; }
      .whale-settings .muted { color:var(--dsw-alias-label-secondary); font-size:13px; }
      .whale-settings section { border-top:1px solid var(--dsw-alias-border-l1); padding:22px 0; }
      .whale-settings .heading { display:flex; align-items:center; justify-content:space-between; gap:16px; }
      .whale-settings fieldset { margin:0; padding:0; border:0; min-width:0; }
      .whale-settings .fields { display:grid; grid-template-columns:1fr 1fr; gap:20px; margin-top:18px; }
      .whale-settings label { display:block; font-size:13px; }
      .whale-settings .field-label { display:block; margin:7px 0; font-size:13px; }
      .whale-settings input[type=number], .whale-settings input[type=search], .whale-settings input[type=text], .whale-settings input[type=time] { display:block; width:100%; margin:7px 0; padding:9px 11px; border:1px solid var(--dsw-alias-border-l2); border-radius:6px; background:var(--dsw-alias-bg-base); color:inherit; font:inherit; }
      .whale-settings input[type=checkbox], .whale-settings input[type=radio] { width:18px; height:18px; accent-color:var(--dsw-alias-brand-primary); cursor:pointer; }
      .whale-settings .scope-modes { display:flex; flex-wrap:wrap; gap:8px 24px; margin:12px 0 8px; }
      .whale-settings .scope-modes label { display:flex; align-items:center; gap:8px; cursor:pointer; }
      .whale-settings .scope-modes input { margin:0; }
      .whale-settings small { display:block; color:var(--dsw-alias-label-secondary); font-size:12px; }
      .whale-settings .times { display:flex; align-items:flex-end; gap:8px; }
      .whale-settings .times label { flex:1; min-width:0; }
      .whale-settings .times input { margin:4px 0 0; }
      .whale-settings .times .dash { padding-bottom:10px; color:var(--dsw-alias-label-secondary); }
      .whale-settings .example { margin:18px 0 2px; padding:13px 15px; border-left:3px solid var(--dsw-alias-brand-primary); background:var(--dsw-alias-bg-layer-1); font-size:13px; }
      .whale-settings .actions { display:flex; align-items:center; gap:10px; flex-wrap:wrap; padding-top:18px; border-top:1px solid var(--dsw-alias-border-l1); }
      .whale-settings button { padding:8px 14px; border:1px solid var(--dsw-alias-border-l2); border-radius:6px; background:var(--dsw-alias-bg-base); color:inherit; font:inherit; cursor:pointer; }
      .whale-settings button.primary { background:var(--dsw-alias-brand-primary); color:var(--dsw-alias-brand-on-primary, #fff); border-color:transparent; }
      .whale-settings button:disabled { opacity:.5; cursor:default; }
      .whale-settings :focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:3px; }
      .whale-settings .error { color:var(--dsw-alias-state-error-primary); }
      .whale-settings .status { font-size:13px; }
      .whale-settings .session-list { max-height:250px; overflow:auto; border:1px solid var(--dsw-alias-border-l2); border-radius:6px; margin:12px 0 8px; }
      .whale-settings .session-option { display:flex; align-items:flex-start; gap:12px; padding:10px 12px; cursor:pointer; }
      .whale-settings .session-option + .session-option { border-top:1px solid var(--dsw-alias-border-l1); }
      .whale-settings .session-option input { flex-shrink:0; margin-top:3px; }
      .whale-settings .session-option span { min-width:0; overflow-wrap:anywhere; }
      .whale-settings .session-option strong { font-weight:500; }
      .whale-settings .recent { padding:14px 0; }
      .whale-settings .recent button { padding:4px 10px; font-size:13px; }
      .whale-settings .recent summary { cursor:pointer; color:var(--dsw-alias-brand-primary); font-size:13px; }
      .whale-settings .activity { padding:10px 0; overflow-wrap:anywhere; font-size:13px; }
      .whale-settings .activity + .activity { border-top:1px solid var(--dsw-alias-border-l1); }
      .whale-settings .activity .heading { flex-wrap:wrap; gap:2px 12px; }
      .whale-settings .activity time { font-variant-numeric:tabular-nums; }
      .whale-settings .timeline { border-inline-start:2px solid var(--dsw-alias-border-l1); padding-inline-start:12px; }
      .whale-settings .timeline time { font-variant-numeric:tabular-nums; margin-right:10px; }
      .whale-settings .recent .session-list { padding:0 12px; max-height:340px; }
      .whale-settings .filters { display:flex; flex-wrap:wrap; gap:8px; margin:10px 0; }
      .whale-settings .filters label { flex:1 1 130px; min-width:0; }
      .whale-settings .filters select, .whale-settings input[type=date] { display:block; width:100%; padding:6px; margin-top:4px; color:inherit; font:inherit; background:var(--dsw-alias-bg-base); border:1px solid var(--dsw-alias-border-l2); border-radius:6px; }
      .whale-settings .recent .heading { flex-wrap:wrap; gap:6px 12px; }
      .whale-settings .recent .heading strong { min-width:0; overflow-wrap:anywhere; }
      @media(max-width:540px) { .whale-settings .fields { grid-template-columns:1fr; gap:14px; } }
    `;
    const defaultActive = { start: '08:00', end: '23:00' };
    const defaultQuiet = { start: '22:00', end: '08:00' };
    const windowParts = (value, fallback) => {
      const match = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(value ?? '');
      return match ? { start: match[1], end: match[2] } : fallback;
    };
    const minutesOf = value => {
      const [hours, minutes] = value.split(':').map(Number);
      return hours * 60 + minutes;
    };
    const windowLength = (start, end) => {
      const from = minutesOf(start), to = minutesOf(end);
      return from === to ? 1440 : (to - from + 1440) % 1440;
    };
    const editable = value => {
      const active = windowParts(value.active, defaultActive);
      const quiet = windowParts(value.quiet, defaultQuiet);
      return {
        scopeMode: value.scopeMode ?? 'sessions',
        sessionIds: [...(value.sessionIds ?? [])],
        workspacePaths: [...(value.workspacePaths ?? [])],
        timezone: value.timezone ?? 'Asia/Shanghai',
        activeStart: active.start, activeEnd: active.end,
        minMinutes: String(value.minMinutes ?? 60),
        maxMinutes: String(value.maxMinutes ?? 180),
        adaptiveRest: value.adaptiveRest ?? false,
        rollEnabled: value.rollEnabled ?? false, wakeChance: String(value.wakeChance ?? 50), missBonus: String(value.missBonus ?? 10),
        idleMinutes: String(value.idleMinutes ?? 10),
        mergeMinutes: String(value.mergeMinutes ?? 5),
        quietStart: quiet.start, quietEnd: quiet.end,
        cooldownMinutes: String(value.cooldownMinutes ?? 120),
        dailyLimit: String(value.dailyLimit ?? 2),
        nearThresholdMinutes: String(value.nearThresholdMinutes ?? 20),
        nearFactor: String(value.nearFactor ?? 0.15),
        farThresholdMinutes: String(value.farThresholdMinutes ?? 360),
        farFactor: String(value.farFactor ?? 1.5),
      };
    };

    const activityLabels = {
      running: '进行中', empty: '安静休息', 'silent-work': '静默做事', text: '已生成正文',
      'user-joined': '用户加入', 'tool-error': '工具失败', 'restore-failed': '恢复失败', failed: '未完成',
      missed: '掷骰未中',
    };

    function sessionName(catalog, id) {
      return `${catalog.byId[id]?.displayTitle || '未命名会话'} · ${id.replace(/^session-/, '').slice(0, 8)}`;
    }

    function useRows(url, revision) {
      const [rows, setRows] = useState([]);
      const [loading, setLoading] = useState(true);
      const [failed, setFailed] = useState(false);
      const [refresh, setRefresh] = useState(0);
      useEffect(() => {
        let active = true;
        setLoading(true); setFailed(false);
        fetch(url, { headers: { Accept: 'application/json' } })
          .then(response => {
            if (!response.ok) throw new Error(String(response.status));
            return response.json();
          })
          .then(data => { if (active) setRows(data); })
          .catch(() => { if (active) setFailed(true); })
          .finally(() => { if (active) setLoading(false); });
        return () => { active = false; };
      }, [url, revision, refresh]);
      return { rows, loading, failed, reload: () => setRefresh(n => n + 1) };
    }

    function Today({ rows, timezone }) {
      const sum = key => rows.reduce((n, row) => n + (row.today?.[key] ?? 0), 0);
      const wakes = sum('wakes'), attempts = sum('attempts'), calls = sum('calls');
      if (!wakes) return null;
      return h('details', null,
        h('summary', { title: timezone }, `今日醒来 ${wakes} 次 · 静默做事 ${sum('work')} 次 · 生成正文 ${sum('texts')} 次`),
        h('small', null, `生效范围内已结束的唤醒，含自然醒 ${sum('natural')} 次${attempts ? ` · 静默折叠成功 ${sum('folded')}/${attempts}` : ''}`),
        h('small', null, calls ? `有调用记录的 ${sum('measured')} 轮共 ${calls} 次模型请求，${sum('reported')} 次上报用量。` : '这些唤醒没有模型调用统计。'),
        sum('reported') > 0 && h('small', null, `已上报 token：输入 ${sum('input').toLocaleString()}（含缓存读取 ${sum('cached').toLocaleString()}） · 输出 ${sum('output').toLocaleString()}`));
    }

    function Plans({ catalog, revision, workspace, writable, dice, timezone }) {
      const { rows, loading, failed, reload } = useRows('/whaletime/plans', revision);
      const [confirm, setConfirm] = useState(null);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const targets = rows.filter(row => row.natural);
      const plans = rows.flatMap(row => row.plans.map(plan => ({ ...plan, sessionId: row.sessionId })))
        .sort((a, b) => (a.nextDueAt ?? Infinity) - (b.nextDueAt ?? Infinity));
      async function cancel(key) {
        setBusy(true); setError('');
        try {
          const response = await fetch(`/whaletime/plans?${key}`, { method: 'DELETE' });
          if (response.status === 409) setError('计划已变化或正在执行，请核对最新列表。');
          else if (!response.ok) throw new Error();
          reload();
        } catch { setError('取消失败，请刷新计划后重试。'); }
        finally { setConfirm(null); setBusy(false); }
      }
      function item(plan) {
        const { sessionId, id, nextDueAt } = plan;
        const key = new URLSearchParams({ sessionId, id, nextDueAt }).toString();
        return h('div', { className: 'activity', key },
          h('div', { className: 'heading' }, h('strong', null, plan.intent),
            plan.running ? h('small', null, '执行中') : writable && (confirm === key
              ? h('div', { className: 'heading' },
                h('button', { type: 'button', disabled: busy, onClick: () => setConfirm(null) }, '保留'),
                h('button', { type: 'button', className: 'error', disabled: busy, onClick: () => cancel(key) }, '确认取消'))
              : h('button', { type: 'button', disabled: busy, onClick: () => setConfirm(key) }, '取消计划'))),
          h('small', null, `${plan.local} · ${sessionName(catalog, sessionId)} · ${plan.detail ?? (plan.everyMinutes ? `每 ${plan.everyMinutes} 分钟` : '单次')}`));
      }
      return h('section', { className: 'recent', 'aria-label': '唤醒与计划' },
        h('div', { className: 'heading' }, h('h3', null, '唤醒与计划'),
          h('button', { type: 'button', disabled: loading || busy, onClick: () => { setError(''); setConfirm(null); reload(); } }, loading ? '读取中…' : '刷新计划')),
        error && h('small', { role: 'alert', className: 'error' }, error),
        failed ? h('small', { className: 'error', role: 'alert' }, '读取计划失败，请刷新重试。')
          : !loading && h(React.Fragment, null,
            h(Today, { rows, timezone }),
            targets.map(row => h('div', { key: row.sessionId, className: 'activity' },
              h('div', { className: 'heading' }, h('strong', null, sessionName(catalog, row.sessionId)),
                h('time', { title: timezone }, `${row.sleepMinutes ? '自己定的自然醒' : dice ? '下次掷骰' : '下次自然醒'} · ${row.natural}`)),
              row.remaining != null && h('small', null, [
                `今日${workspace ? '工作区' : ''}搭话剩余 ${row.remaining}/${row.limit}`,
                row.cooldownUntil ? `冷却至 ${row.cooldownUntil}` : row.blocked,
                row.waiting && `连续生成 ${row.waiting} 次正文后暂无真人发言`,
                row.response && `上次搭话：${row.response}`,
                row.pace,
                row.factor > 1 && `连续休息，间隔 ×${row.factor}`,
                row.hasNote && '有一句留给自己的话',
              ].filter(Boolean).join(' · ')),
              row.check && row.check !== row.natural && h('small', null, [row.checkReason, `预计检查 ${row.check}`].filter(Boolean).join(' · ')))),
            !targets.length && h('small', null, workspace && rows.length ? '等待工作区内首次真人交谈。' : '当前没有自然醒安排。'),
            plans.length ? h('details', { open: true }, h('summary', null, `待执行计划（${plans.length}）`),
              h('div', { className: 'session-list' }, plans.map(item))) : h('small', null, '暂无待执行计划。')));
    }

    function RecentActivity({ catalog, revision, timezone, covered }) {
      const [sessionId, setSessionId] = useState('');
      const [activity, setActivity] = useState('');
      const [day, setDay] = useState('');
      const filtered = sessionId || activity || day;
      const query = filtered ? '?' + new URLSearchParams({ sessionId, activity, day }) : '';
      const { rows, loading, failed, reload } = useRows('/whaletime/history' + query, revision);
      function entry(row, index) {
        const result = [row.cause ?? row.trigger, activityLabels[row.activity] ?? row.activity, row.restriction,
          row.folded === true ? '已折叠' : row.folded === false ? '未折叠' : null].filter(Boolean);
        const timing = row.timing, roll = row.roll;
        const info = [row.natural && `自然醒原定 ${row.natural}`, row.due?.length && `计划原定 ${row.due.join('、')}`,
          timing && `${({ near: '刚聊过', normal: '平常', far: '冷久了' })[timing.kind]} ×${timing.factor}${timing.minutes == null ? '' : `（距交谈 ${Math.round(timing.minutes)} 分钟）`}`,
          roll && `掷出 ${roll.value.toFixed(1)} / 命中线 ${roll.threshold.toFixed(1)}（加成 ${roll.bonus}）`].filter(Boolean);
        const usage = row.usage;
        if (row.receivedNote) info.push('收到上次的留言');
        if (row.leftNote) info.push('给下次醒来的自己留了话');
        if (row.chosenAt) info.push(`自己定的下次自然醒 ${row.chosenAt}`);
        if (row.waiting) info.push(`此前连续生成 ${row.waiting} 次正文后暂无真人发言`);
        if (row.response) info.push(`上次搭话：${row.response}`);
        if (usage) info.push(`模型请求 ${usage.calls} 次` + (usage.reported ? `，${usage.reported} 次上报共 ${usage.input + usage.output} token` : '，用量未上报'));
        const title = row.title || row.notes?.join('、') || activityLabels[row.activity] || row.activity;
        const details = [...new Set([...result, ...(row.notes ?? []), row.reason].filter(s => s && s !== title))];
        return h('div', { className: 'activity', key: `${row.sessionId}-${row.time}-${index}` },
          h('div', null, h('time', { className: 'muted', title: timezone }, row.time), h('strong', null, title)),
          h('small', null, [sessionName(catalog, row.sessionId), ...details].join(' · ')),
          row.results?.map(p => h('small', { key: p.id, title: p.id }, `计划 ${p.id.slice(0, 8)} · ${p.outcome}${p.next ? ` · 下次 ${p.next}` : ''}`)),
          info.length > 0 && h('details', null, h('summary', null, '触发详情'), h('small', null, info.join(' · '))));
      }
      return h('section', { className: 'recent', 'aria-label': '最近触发' },
        h('div', { className: 'heading' }, h('h3', null, '最近触发'),
          h('button', { type: 'button', disabled: loading, onClick: reload }, loading ? '读取中…' : '刷新日志')),
        h('details', null, h('summary', null, filtered ? '已筛选 · 最近 20 条' : '筛选记录'),
          h('div', { className: 'filters' },
            h('label', null, '会话', h('select', { value: sessionId, onChange: e => setSessionId(e.target.value) },
              h('option', { value: '' }, '全部会话'), covered.map(row => h('option', { key: row.id, value: row.id }, sessionName(catalog, row.id))))),
            h('label', null, `日期（${timezone ?? 'Asia/Shanghai'}）`, h('input', { type: 'date', value: day, onChange: e => setDay(e.target.value) })),
            h('label', null, '活动', h('select', { value: activity, onChange: e => setActivity(e.target.value) },
              h('option', { value: '' }, '全部活动'), Object.entries(activityLabels).map(([key, label]) => h('option', { key, value: key }, label))))),
          filtered && h('button', { type: 'button', onClick: () => { setSessionId(''); setActivity(''); setDay(''); } }, '清除筛选')),
        failed ? h('small', { className: 'error', role: 'alert' }, '读取日志失败，请刷新重试。')
          : !loading && rows.length ? h('div', { className: 'timeline' }, rows.slice(0, 3).map(entry),
            rows.length > 3 && h('details', null,
              h('summary', null, `更早的记录（${rows.length - 3}）`),
              h('div', { className: 'session-list' }, rows.slice(3).map(entry))))
            : !loading && h('small', null, filtered ? '没有符合条件的记录。' : '当前生效范围内还没有触发记录。'));
    }

    function Settings({ form, sessions, workspaces }) {
      const snapshot = useSyncExternalStore(
        listener => form.subscribe(listener), () => form.getSnapshot(),
      );
      const [draft, setDraft] = useState(null);
      const [revision, setRevision] = useState();
      const [dirty, setDirty] = useState(false);
      const [busy, setBusy] = useState(false);
      const [notice, setNotice] = useState('');
      const [error, setError] = useState('');
      const [search, setSearch] = useState('');
      const [listError, setListError] = useState('');
      const [refreshing, setRefreshing] = useState(false);
      const catalog = useSyncExternalStore(
        listener => sessions.list.subscribe(listener), () => sessions.list.getSnapshot(),
      );
      const workspace = useSyncExternalStore(
        listener => workspaces.list.subscribe(listener), () => workspaces.list.getSnapshot(),
      );
      const id = useId();
      const reset = () => {
        if (!snapshot.value) return;
        setDraft(editable(snapshot.value)); setRevision(snapshot.revision);
        setDirty(false); setNotice(''); setError('');
      };
      useEffect(() => {
        if (!dirty && snapshot.status === 'ready' && snapshot.value) {
          setDraft(editable(snapshot.value)); setRevision(snapshot.revision);
        }
      }, [snapshot, dirty]);
      const change = (key, value) => {
        setDraft(current => ({ ...current, [key]: value }));
        setDirty(true); setNotice(''); setError('');
      };
      async function save(event) {
        event.preventDefault();
        if (busy || !draft || !snapshot.writable) return;
        const sessionIds = [...new Set(draft.sessionIds)];
        const workspacePaths = [...new Set(draft.workspacePaths)];
        const timezone = draft.timezone.trim();
        if (!timezone) { setError('请填写时区，例如 Asia/Shanghai。'); return; }
        try { Intl.DateTimeFormat('en-US', { timeZone: timezone }); }
        catch { setError('时区无效，请使用 IANA 时区名，例如 Asia/Shanghai。'); return; }
        const minMinutes = Number(draft.minMinutes), maxMinutes = Number(draft.maxMinutes);
        const wakeChance = Number(draft.wakeChance), missBonus = Number(draft.missBonus);
        const idleMinutes = Number(draft.idleMinutes), mergeMinutes = Number(draft.mergeMinutes);
        const cooldownMinutes = Number(draft.cooldownMinutes), dailyLimit = Number(draft.dailyLimit);
        const nearThresholdMinutes = Number(draft.nearThresholdMinutes), farThresholdMinutes = Number(draft.farThresholdMinutes);
        const nearFactor = Number(draft.nearFactor), farFactor = Number(draft.farFactor);
        const numbers = [minMinutes, maxMinutes, idleMinutes, mergeMinutes, cooldownMinutes, dailyLimit, nearThresholdMinutes, farThresholdMinutes, wakeChance, missBonus];
        if (!numbers.every(Number.isSafeInteger)) { setError('时间间隔和次数必须填写整数。'); return; }
        if (![nearFactor, farFactor].every(value => Number.isFinite(value) && value >= 0)) {
          setError('时机因子须为非负数。'); return;
        }
        const activeLength = windowLength(draft.activeStart, draft.activeEnd);
        if (minMinutes < 1 || maxMinutes < minMinutes) {
          setError('自然醒最短间隔至少为 1 分钟，且不能大于最长间隔。'); return;
        }
        if (wakeChance < 1 || wakeChance > 100 || missBonus < 0 || missBonus > 100) {
          setError('基础概率为 1–100%，未中加成为 0–100 个百分点。'); return;
        }
        if (activeLength < 1440 && minMinutes >= activeLength) {
          setError(`最短自然醒间隔应小于活跃时段长度（${activeLength} 分钟）。`); return;
        }
        if (idleMinutes < 0 || mergeMinutes < 0 || cooldownMinutes < 0 || dailyLimit < 0 || nearThresholdMinutes < 0) {
          setError('空闲、合并、冷却、时机阈值和每日上限不能为负数。'); return;
        }
        if (farThresholdMinutes < nearThresholdMinutes) {
          setError('冷久了阈值不能小于刚聊过阈值。'); return;
        }
        const active = `${draft.activeStart}-${draft.activeEnd}`;
        const quiet = `${draft.quietStart}-${draft.quietEnd}`;
        setBusy(true); setError(''); setNotice('');
        try {
          const accepted = await form.mutate(Object.entries({
            scopeMode: draft.scopeMode, sessionIds, workspacePaths, timezone, active, minMinutes, maxMinutes,
            adaptiveRest: draft.adaptiveRest, rollEnabled: draft.rollEnabled, wakeChance, missBonus,
            idleMinutes, mergeMinutes, quiet, cooldownMinutes, dailyLimit,
            nearThresholdMinutes, nearFactor, farThresholdMinutes, farFactor,
          }).map(([field, value]) => ({ op: 'set', path: [field], value })), revision);
          if (accepted) { setDirty(false); setNotice('已保存，立即生效。'); }
          else setError('设置已变化或保存被拒绝，请重新读取后再试。');
        } catch { setError('保存失败，请检查与 DSH 的连接后重试。'); }
        finally { setBusy(false); }
      }
      if (snapshot.status !== 'ready' || !draft) return h('div', { className: 'whale-settings', role: 'status' },
        snapshot.status === 'unavailable' ? '当前主机未提供鲸时设置，请检查插件是否已启用。' : '正在读取鲸时设置…');
      const byWorkspace = draft.scopeMode === 'workspaces';
      const saved = snapshot.value;
      const savedWorkspace = saved.scopeMode === 'workspaces';
      const inactive = (savedWorkspace ? saved.sessionIds : saved.workspacePaths)?.length ?? 0;
      const archived = new Set(workspace.archivedSessionIds);
      const rows = catalog.ids.map(key => catalog.byId[key]).filter(row => row && !archived.has(row.id)
        && row.origin !== 'side' && row.origin !== 'subagent');
      const covered = rows.filter(row => savedWorkspace
        ? saved.workspacePaths?.includes(row.cwd) : saved.sessionIds?.includes(row.id));
      const loaded = catalog.phase === 'ready' && workspace.phase === 'ready';
      const scopeLabel = byWorkspace ? '工作区' : '会话';
      const selectionKey = byWorkspace ? 'workspacePaths' : 'sessionIds';
      const selected = draft[selectionKey];
      const ids = [...new Set(byWorkspace
        ? [...rows.map(row => row.cwd).filter(Boolean), ...draft.workspacePaths]
        : [...rows.map(row => row.id), ...draft.sessionIds])];
      const options = ids.map(key => {
        if (byWorkspace) return { key, title: key.split(/[\\/]/).filter(Boolean).pop() || key, detail: key };
        const row = catalog.byId[key];
        return {
          key,
          title: row?.displayTitle ?? '列表中未找到的已选会话',
          detail: row?.cwd ? `${row.cwd} · ${key.replace(/^session-/, '').slice(0, 8)}` : key,
        };
      }).filter(row => `${row.title} ${row.detail} ${row.key}`.toLocaleLowerCase().includes(search.toLocaleLowerCase()));
      const refresh = async () => {
        setRefreshing(true); setListError('');
        try { await sessions.refresh(); }
        catch { setListError(`${scopeLabel}列表刷新失败，请重试。已有选择会保留。`); }
        finally { setRefreshing(false); }
      };
      const activeText = draft.activeStart === draft.activeEnd ? '全天' : `${draft.activeStart}–${draft.activeEnd}`;
      return h('div', { className: 'whale-settings' },
        h('h2', null, '鲸时'),
        h('p', { className: 'muted' }, '让原会话在合适的时候自然醒，也可以给自己安排计划。'),
        h(Plans, { catalog, revision: snapshot.revision, workspace: savedWorkspace, writable: snapshot.writable, dice: saved.rollEnabled, timezone: saved.timezone }),
        h(RecentActivity, { catalog, revision: snapshot.revision, timezone: saved.timezone, covered, key: snapshot.revision }),
        h('form', { onSubmit: save },
          h('fieldset', { disabled: busy || !snapshot.writable },
            h('section', null, h('h3', null, '生效范围'),
              h('div', { className: 'example', style: { margin: '10px 0 16px', overflowWrap: 'anywhere' } },
                h('strong', null, `当前按${savedWorkspace ? '工作区' : '会话'}生效`),
                savedWorkspace && h('div', null, saved.workspacePaths?.join('、') || '未选择工作区'),
                loaded ? h('details', null,
                  h('summary', null, `覆盖 ${covered.length} 个会话`),
                  covered.map(row => h('div', { key: row.id }, `${row.displayTitle} · ${row.id.replace(/^session-/, '').slice(0, 8)}`)))
                  : h('div', null, '正在核对会话列表…'),
                inactive > 0 && h('div', { className: 'muted' }, `已保留 ${inactive} 个${savedWorkspace ? '会话' : '工作区'}的选择，当前不参与匹配。`),
                dirty && h('div', null, '下方修改保存后生效。')),
              h('div', { className: 'scope-modes', role: 'group', 'aria-label': '生效范围方式' },
                [['workspaces', '按工作区'], ['sessions', '按会话']].map(([value, label]) => h('label', { key: value },
                  h('input', { type: 'radio', name: id + '-scope', value, checked: draft.scopeMode === value,
                    onChange: () => { change('scopeMode', value); setSearch(''); } }), label))),
              h('p', { className: 'muted' }, byWorkspace
                ? '每个工作区只在最近与真人交谈的会话自然醒，共用冷却和每日额度。计划仍回到原会话。不含子目录。'
                : '鲸时只唤醒下面勾选的原会话，沿用那里的人设、记忆和工具；不选则保持休眠。'),
              h('label', { htmlFor: id + '-search' }, `查找${scopeLabel}`,
                h('input', { id: id + '-search', type: 'search', value: search, placeholder: byWorkspace ? '搜索工作区名称或路径' : '搜索会话名称或路径',
                  onChange: event => setSearch(event.target.value) })),
              h('div', { className: 'session-list', role: 'group', 'aria-label': `选择生效${scopeLabel}` },
                options.map(row => h('label', { className: 'session-option', key: row.key },
                  h('input', { type: 'checkbox', checked: selected.includes(row.key),
                    onChange: event => change(selectionKey, event.target.checked
                      ? [...selected, row.key] : selected.filter(value => value !== row.key)) }),
                  h('span', null, h('strong', null, row.title), h('small', null, row.detail)))),
                !options.length && h('p', { className: 'muted', style: { padding: '0 12px' } },
                  search ? `没有匹配的${scopeLabel}。` : catalog.phase === 'ready'
                    ? byWorkspace ? '暂无工作区，请先创建带工作目录的会话再刷新。' : '暂无会话，请先创建会话再刷新。'
                    : `正在读取${scopeLabel}列表…`)),
              h('div', { className: 'heading' }, h('small', null, `已选择 ${selected.length} 个${scopeLabel}`),
                h('button', { type: 'button', onClick: refresh, disabled: refreshing }, refreshing ? '刷新中…' : '刷新列表')),
              listError && h('p', { className: 'error', role: 'alert' }, listError)),
            h('section', null,
              h('h3', null, '自然醒'),
              h('p', { className: 'muted' }, '只在活跃时段内自然醒；开始和结束相同表示全天。'),
              h('div', { className: 'fields' },
                h('label', { htmlFor: id + '-timezone' }, '时区',
                  h('input', { id: id + '-timezone', type: 'text', value: draft.timezone, placeholder: 'Asia/Shanghai', required: true,
                    onChange: event => change('timezone', event.target.value) })),
                h('div', null, h('span', { className: 'field-label' }, '活跃时段'),
                  h('div', { className: 'times' },
                    h('label', null, h('small', null, '开始'),
                      h('input', { type: 'time', value: draft.activeStart, required: true, 'aria-label': '活跃时段开始',
                        onChange: event => change('activeStart', event.target.value) })),
                    h('span', { className: 'dash', 'aria-hidden': 'true' }, '—'),
                    h('label', null, h('small', null, '结束'),
                      h('input', { type: 'time', value: draft.activeEnd, required: true, 'aria-label': '活跃时段结束',
                        onChange: event => change('activeEnd', event.target.value) })))),
                h('label', { htmlFor: id + '-min' }, '最短间隔（分钟）',
                  h('input', { id: id + '-min', type: 'number', min: 1, step: 1, required: true,
                    value: draft.minMinutes, onChange: event => change('minMinutes', event.target.value) })),
                h('label', { htmlFor: id + '-max' }, '最长间隔（分钟）',
                  h('input', { id: id + '-max', type: 'number', min: 1, step: 1, required: true,
                    value: draft.maxMinutes, onChange: event => change('maxMinutes', event.target.value) }))),
              h('div', { className: 'scope-modes' }, h('label', null,
                h('input', { type: 'checkbox', checked: draft.adaptiveRest, onChange: e => change('adaptiveRest', e.target.checked) }), '连续休息后延长间隔')),
              draft.adaptiveRest && h('small', null, '连续两次自然醒后直接休息，间隔延至 1.5 倍，三次起为 2 倍。聊天或做事后恢复。计划照常到期。'),
              h('div', { className: 'scope-modes' }, h('label', null,
                h('input', { type: 'checkbox', checked: draft.rollEnabled, onChange: e => change('rollEnabled', e.target.checked) }), '自然醒前掷骰')),
              draft.rollEnabled ? h(React.Fragment, null,
                h('small', null, '随机安排的自然醒先在本地掷一次。未中时不调用模型，命中后加成清零。到期计划和自己定的自然醒免掷骰。'),
                h('div', { className: 'fields' },
                  h('label', null, '基础概率（%）', h('input', { type: 'number', min: 1, max: 100, required: true, value: draft.wakeChance, onChange: e => change('wakeChance', e.target.value) })),
                  h('label', null, '每次未中加成（百分点）', h('input', { type: 'number', min: 0, max: 100, required: true, value: draft.missBonus, onChange: e => change('missBonus', e.target.value) }))),
                h('small', null, `首次命中率：${[['刚聊过', draft.nearFactor], ['平常', 1], ['冷久了', draft.farFactor]].map(([label, factor]) => `${label} ${+Math.min(100, draft.wakeChance * factor).toFixed(2)}%`).join(' · ')}`))
                : h('small', null, '在最短与最长间隔之间随机安排下一次自然醒。')),
            h('section', null,
              h('h3', null, '空闲与合并'),
              h('div', { className: 'fields' },
                h('label', { htmlFor: id + '-idle' }, '用户刚聊完后的等待（分钟）',
                  h('input', { id: id + '-idle', type: 'number', min: 0, step: 1, required: true,
                    value: draft.idleMinutes, onChange: event => change('idleMinutes', event.target.value) })),
                h('label', { htmlFor: id + '-merge' }, '临近计划合并窗口（分钟）',
                  h('input', { id: id + '-merge', type: 'number', min: 0, step: 1, required: true,
                    value: draft.mergeMinutes, onChange: event => change('mergeMinutes', event.target.value) }))),
              h('small', null, '刚聊完后至少静候这么久再唤醒；相距不超过合并窗口的唤醒时间会合到较晚的那次一起处理。')),
            h('section', null,
              h('h3', null, '主动联系限制'),
              h('p', { className: 'muted' }, '限制会写进唤醒提示，由小鲸鱼自行遵守；不会拦截 QQ 出站消息。'),
              h('div', { className: 'fields' },
                h('div', null, h('span', { className: 'field-label' }, '免打扰时段'),
                  h('div', { className: 'times' },
                    h('label', null, h('small', null, '开始'),
                      h('input', { type: 'time', value: draft.quietStart, required: true, 'aria-label': '免打扰时段开始',
                        onChange: event => change('quietStart', event.target.value) })),
                    h('span', { className: 'dash', 'aria-hidden': 'true' }, '—'),
                    h('label', null, h('small', null, '结束'),
                      h('input', { type: 'time', value: draft.quietEnd, required: true, 'aria-label': '免打扰时段结束',
                        onChange: event => change('quietEnd', event.target.value) })))),
                h('label', { htmlFor: id + '-cooldown' }, '搭话冷却（分钟）',
                  h('input', { id: id + '-cooldown', type: 'number', min: 0, step: 1, required: true,
                    value: draft.cooldownMinutes, onChange: event => change('cooldownMinutes', event.target.value) })),
                h('label', { htmlFor: id + '-daily' }, '每日主动联系上限（次）',
                  h('input', { id: id + '-daily', type: 'number', min: 0, step: 1, required: true,
                    value: draft.dailyLimit, onChange: event => change('dailyLimit', event.target.value) }))),
              h('small', null, '免打扰支持跨午夜，例如 22:00–08:00；每日上限按开始时区计算。'),
              h('div', { className: 'fields' },
                h('label', { htmlFor: id + '-near-threshold' }, '刚聊过阈值（分钟）',
                  h('input', { id: id + '-near-threshold', type: 'number', min: 0, step: 1, required: true,
                    value: draft.nearThresholdMinutes, onChange: event => change('nearThresholdMinutes', event.target.value) })),
                h('label', { htmlFor: id + '-near-factor' }, '刚聊过时机因子',
                  h('input', { id: id + '-near-factor', type: 'number', min: 0, step: 0.05, required: true,
                    value: draft.nearFactor, onChange: event => change('nearFactor', event.target.value) })),
                h('label', { htmlFor: id + '-far-threshold' }, '冷久了阈值（分钟）',
                  h('input', { id: id + '-far-threshold', type: 'number', min: 0, step: 1, required: true,
                    value: draft.farThresholdMinutes, onChange: event => change('farThresholdMinutes', event.target.value) })),
                h('label', { htmlFor: id + '-far-factor' }, '冷久了时机因子',
                  h('input', { id: id + '-far-factor', type: 'number', min: 0, step: 0.05, required: true,
                    value: draft.farFactor, onChange: event => change('farFactor', event.target.value) }))),
              h('small', null, '距上次交谈不足近阈值时提示少打扰，超过远阈值时鼓励主动分享。' + (draft.rollEnabled ? '掷骰命中率为基础概率乘时机因子，再加连续未中加成，最高 100%。' : '因子仅用于唤醒提示。')),
              Number(draft.nearThresholdMinutes) <= Number(draft.idleMinutes) && h('p', { role: 'status', className: 'error' },
                `至少空闲 ${draft.idleMinutes} 分钟才会醒来。「刚聊过」阈值需要大于 ${draft.idleMinutes} 分钟才能生效。`),
              h('div', { className: 'example' }, selected.length
                ? `${byWorkspace ? '生效' : '绑定'} ${selected.length} 个${scopeLabel} · ${activeText}内${draft.rollEnabled ? '掷骰' : '自然醒'}，基础间隔 ${draft.minMinutes || '…'}–${draft.maxMinutes || '…'} 分钟 · 刚聊完至少等 ${draft.idleMinutes || '…'} 分钟`
                : `尚未选择${scopeLabel}，鲸时保持休眠。`)),
            h('div', { className: 'actions' },
              h('button', { className: 'primary', type: 'submit', disabled: !dirty || busy }, busy ? '保存中…' : '保存设置'),
              h('button', { type: 'button', onClick: reset, disabled: busy }, '重新读取'),
              h('span', { role: error ? 'alert' : 'status', className: 'status' + (error ? ' error' : '') },
                error || notice || (dirty ? '有未保存的修改' : '当前设置已同步')))),
          !snapshot.writable && h('p', { className: 'error', role: 'alert' }, '当前主机配置只读，无法保存。')));
    }

    return {
      name: 'whaletime-settings',
      inject: ['slots', 'configForms', 'sessions', 'workspaces'],
      apply(ctx) {
        const form = ctx.configForms.get('whaletime');
        ctx.effect(() => {
          const style = document.createElement('style'); style.textContent = css;
          document.head.append(style); return () => style.remove();
        });
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'whaletime', order: 87,
          label: '鲸时', inject: () => ({ form, sessions: ctx.sessions, workspaces: ctx.workspaces }),
        }, Settings));
      },
    };
  },
});
