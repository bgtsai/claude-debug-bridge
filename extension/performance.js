// 效能：錄一段時間，回傳最花時間的函式、卡頓與版面計算次數
// 用 Tracing 而不是 Profiler：Chrome 的文件列了 Profiler，實測擴充功能呼叫會回「wasn't found」（Chrome 158）
const TRACE_CATEGORIES = ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-v8.cpu_profiler']; // RunTask 在 disabled-by-default-devtools.timeline
const TRACE_EVENTS = new Set(['ProfileChunk', 'RunTask']);
const TRACE_WAIT_MS = 20000; // 停止後等資料送完的上限 (ms)，要比 page.js 的 REPLY_TIMEOUT 短
const LONG_TASK_MS = 50; // 超過這個時間使用者會感覺卡 (ms)
const TIME_METRICS = ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration'];
const COUNT_METRICS = ['LayoutCount', 'RecalcStyleCount', 'Nodes', 'JSEventListeners'];

async function readMetrics(tabId) {
  const { metrics } = await cdp(tabId, 'Performance.getMetrics');
  return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
}

function trackTracing(session, method, params) {
  if (!session.perf) return;
  if (method === 'Tracing.dataCollected') {
    session.perf.trace.push(...params.value.filter((e) => TRACE_EVENTS.has(e.name)));
  } else if (method === 'Tracing.tracingComplete') {
    session.perf.onComplete?.(true);
  }
}

function topFunctions(events, limit) {
  const profiles = new Map(); // 主執行緒與 worker 各有一份，節點編號各自獨立
  for (const e of events) {
    if (e.name !== 'ProfileChunk') continue;
    if (!profiles.has(e.id)) profiles.set(e.id, { nodes: new Map(), samples: [], deltas: [] });
    const p = profiles.get(e.id);
    for (const n of e.args.data.cpuProfile?.nodes || []) p.nodes.set(n.id, n.callFrame);
    for (const id of e.args.data.cpuProfile?.samples || []) p.samples.push(id);
    for (const d of e.args.data.timeDeltas || []) p.deltas.push(d);
  }
  const byFn = new Map(); // 函式 → 自己花的時間 (μs)
  for (const p of profiles.values()) {
    p.samples.forEach((id, i) => {
      const f = p.nodes.get(id);
      if (!f || ['(root)', '(idle)', '(program)'].includes(f.functionName)) return;
      const key = `${f.functionName || '(anonymous)'} ${f.url ? `${safeUrl(f.url, 80)}:${f.lineNumber + 1}` : ''}`.trim();
      // 第 i 次取樣到下一次取樣之間，都算在這個函式上
      byFn.set(key, (byFn.get(key) || 0) + Math.max(0, p.deltas[i + 1] ?? 0));
    });
  }
  return [...byFn].sort((a, b) => b[1] - a[1]).slice(0, limit)
    .filter(([, us]) => us > 0).map(([fn, us]) => ({ fn, selfMs: Math.round(us / 100) / 10 }));
}

const PERFORMANCE_OPS = {
  perfStart: async ({ tabId }) => {
    const s = requireSession(tabId);
    if (s.perf) throw new Error('Already recording');
    await cdp(tabId, 'Performance.enable');
    s.perf = { metrics: await readMetrics(tabId), at: Date.now(), trace: [] };
    try {
      await cdp(tabId, 'Tracing.start', {
        transferMode: 'ReportEvents',
        traceConfig: { includedCategories: TRACE_CATEGORIES, excludedCategories: ['*'] },
      });
    } catch (e) { s.perf = null; throw e; }
    return { recording: true };
  },
  perfStop: async ({ tabId, limit = 10 }) => {
    const s = requireSession(tabId);
    if (!s.perf) throw new Error('Not recording yet');
    const perf = s.perf;
    const after = await readMetrics(tabId);
    const seconds = Math.round((Date.now() - perf.at) / 100) / 10;
    const complete = new Promise((done) => { perf.onComplete = done; setTimeout(() => done(false), TRACE_WAIT_MS); });
    await cdp(tabId, 'Tracing.end');
    const finished = await complete;
    s.perf = null;
    if (!finished) throw new Error('The recording is too large to finish in time. Record for a shorter time');
    const events = perf.trace; // 擴充功能錄到的只有目標分頁的程序，不必再篩（tests 有驗）
    const longTasks = events.filter((e) => e.name === 'RunTask' && e.dur >= LONG_TASK_MS * 1000).map((e) => Math.round(e.dur / 1000));
    const diff = (k) => after[k] - perf.metrics[k];
    return {
      seconds,
      ms: Object.fromEntries(TIME_METRICS.map((k) => [k, Math.round(diff(k) * 1000)])),
      counts: Object.fromEntries(COUNT_METRICS.map((k) => [k, diff(k)])),
      longTasks: { count: longTasks.length, maxMs: Math.max(0, ...longTasks) },
      heapMB: Math.round(after.JSHeapUsedSize / 1048576),
      top: topFunctions(events, limit),
    };
  },
};
