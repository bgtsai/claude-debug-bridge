// 中斷點：找程式、下中斷點、看變數、逐步執行。對外的行號、欄號一律從 1 起算（CDP 從 0 起算）
const PAUSE_LIMIT_MS = 120000; // 停住超過這個時間自動放行，避免使用者的網頁一直卡著 (ms)
const STEP_WAIT_MS = 1500; // 逐步執行後等下一次停住的時間 (ms)
const VALUE_CLIP = 120; // 每個變數值最多顯示的字數
const MAX_VARS = 60; // 每一層作用域最多列出的變數數

function isScriptAllowed(session, script) {
  if (!script) return false;
  if (script.url.startsWith('chrome-extension://') && !script.url.startsWith(`${TAMPERMONKEY_ORIGIN}/`)) return false;
  return isContextAllowed(session.contexts.get(script.executionContextId));
}

function requireScript(session, scriptId) {
  const script = session.scripts.get(String(scriptId));
  if (!isScriptAllowed(session, script)) throw new Error('No such script, or it belongs to another extension');
  return script;
}

function formatValue(v) {
  if (!v) return undefined;
  if (v.type === 'string') return JSON.stringify(clip(v.value, VALUE_CLIP));
  if (v.preview?.properties) {
    const body = v.preview.properties.map((p) => (v.preview.subtype === 'array' ? p.value : `${p.name}: ${p.value ?? p.type}`)).join(', ');
    return clip(`${v.description} {${body}${v.preview.overflow ? ', …' : ''}}`, VALUE_CLIP);
  }
  return clip(String(v.description ?? v.unserializableValue ?? v.value ?? v.type), VALUE_CLIP);
}

function describePause(session) {
  const p = session.paused;
  if (!p) return { paused: false };
  return {
    paused: true,
    reason: p.reason,
    frames: p.callFrames.slice(0, 10).map((f, i) => {
      const script = session.scripts.get(f.location.scriptId);
      if (!isScriptAllowed(session, script)) return { i, hidden: 'another extension' };
      return { i, fn: f.functionName || '(anonymous)', line: f.location.lineNumber + 1, scriptId: f.location.scriptId, url: safeUrl(script.url, 60) };
    }),
  };
}

function requireFrame(session, frame) {
  if (!session.paused) throw new Error('Not paused right now');
  const f = session.paused.callFrames[frame];
  if (!f) throw new Error('No such call frame');
  requireScript(session, f.location.scriptId);
  return f;
}

function trackDebugger(tabId, session, method, p) {
  if (method === 'Debugger.scriptParsed') {
    session.scripts.set(p.scriptId, { scriptId: p.scriptId, url: p.url, executionContextId: p.executionContextId, length: p.length, endLine: p.endLine });
  } else if (method === 'Debugger.paused') {
    clearTimeout(session.pauseTimer);
    // 停在別的擴充功能裡就直接放行，不看它的內容
    if (!isScriptAllowed(session, session.scripts.get(p.callFrames[0]?.location.scriptId))) {
      resume(tabId);
      return;
    }
    session.paused = p;
    session.pauseTimer = setTimeout(() => resume(tabId), PAUSE_LIMIT_MS);
    session.onPaused?.();
  } else if (method === 'Debugger.resumed') {
    clearTimeout(session.pauseTimer);
    session.paused = null;
  }
}

function resume(tabId) {
  return cdp(tabId, 'Debugger.resume').catch((e) => console.warn('Resume failed (may already be running)', tabId, e));
}

const STEP_METHODS = { over: 'Debugger.stepOver', into: 'Debugger.stepInto', out: 'Debugger.stepOut' };

const DEBUGGER_OPS = {
  debug: async ({ tabId }) => {
    requireSession(tabId);
    await cdp(tabId, 'Debugger.enable');
    return { enabled: true };
  },
  scripts: async ({ tabId, match = '', limit = 15 }) => {
    const s = requireSession(tabId);
    const hits = [...s.scripts.values()].filter((x) => isScriptAllowed(s, x) && x.url.includes(match));
    return { total: hits.length, items: hits.slice(0, limit).map((x) => ({ scriptId: x.scriptId, url: safeUrl(x.url), chars: x.length })) };
  },
  // 在程式原文裡找關鍵字，或讀指定行附近
  source: async ({ tabId, scriptId, find, line, around = 3, limit = 8 }) => {
    requireScript(requireSession(tabId), scriptId);
    const { scriptSource } = await cdp(tabId, 'Debugger.getScriptSource', { scriptId: String(scriptId) });
    const lines = scriptSource.split('\n');
    if (find) {
      const hits = lines.flatMap((t, i) => (t.includes(find) ? [{ line: i + 1, column: t.indexOf(find) + 1, text: clip(t.trim(), 120) }] : []));
      return { lines: lines.length, total: hits.length, hits: hits.slice(0, limit) };
    }
    const from = Math.max(1, (line || 1) - around);
    return { lines: lines.length, from, text: lines.slice(from - 1, (line || 1) + around).map((t) => clip(t, 200)).join('\n') };
  },
  // reload: true 時用網址比對，重新整理後仍有效（要抓初始化時用）
  breakpoint: async ({ tabId, scriptId, line, column, condition, reload = false }) => {
    const script = requireScript(requireSession(tabId), scriptId);
    if (!Number.isInteger(line) || line < 1) throw new Error('line starts at 1');
    const at = { lineNumber: line - 1, columnNumber: column ? column - 1 : undefined };
    if (reload) {
      if (!script.url) throw new Error('This script has no URL, so reload cannot be used');
      const r = await cdp(tabId, 'Debugger.setBreakpointByUrl', { url: script.url, condition, ...at });
      return { breakpointId: r.breakpointId, line: r.locations[0] ? r.locations[0].lineNumber + 1 : null };
    }
    const r = await cdp(tabId, 'Debugger.setBreakpoint', { location: { scriptId: String(scriptId), ...at }, condition });
    return { breakpointId: r.breakpointId, line: r.actualLocation.lineNumber + 1 };
  },
  unbreak: async ({ tabId, breakpointId }) => {
    requireSession(tabId);
    await cdp(tabId, 'Debugger.removeBreakpoint', { breakpointId });
    return { removed: true };
  },
  paused: async ({ tabId }) => describePause(requireSession(tabId)),
  vars: async ({ tabId, frame = 0, match = '' }) => {
    const f = requireFrame(requireSession(tabId), frame);
    const result = [];
    for (const scope of f.scopeChain) {
      if (scope.type === 'global') continue; // 全域太大，要看時用 evalFrame
      const { result: props } = await cdp(tabId, 'Runtime.getProperties', { objectId: scope.object.objectId, ownProperties: true, generatePreview: true });
      const hits = props.filter((p) => p.name.includes(match) && p.value && p.value.type !== 'function');
      result.push({
        scope: scope.type, name: scope.name, total: hits.length,
        vars: Object.fromEntries(hits.slice(0, MAX_VARS).map((p) => [p.name, formatValue(p.value)])),
      });
    }
    return result;
  },
  evalFrame: async ({ tabId, frame = 0, expression }) => {
    const f = requireFrame(requireSession(tabId), frame);
    const r = await cdp(tabId, 'Debugger.evaluateOnCallFrame', { callFrameId: f.callFrameId, expression, generatePreview: true });
    if (r.exceptionDetails) throw new Error(clip(r.exceptionDetails.exception?.description || r.exceptionDetails.text, 300));
    return r.result.type === 'string' ? r.result.value : formatValue(r.result);
  },
  step: async ({ tabId, kind = 'over' }) => {
    const s = requireSession(tabId);
    if (!s.paused) throw new Error('Not paused right now');
    if (!Object.hasOwn(STEP_METHODS, kind)) throw new Error('kind must be over, into or out');
    const next = new Promise((done) => { s.onPaused = done; setTimeout(done, STEP_WAIT_MS); });
    await cdp(tabId, STEP_METHODS[kind]);
    await next;
    s.onPaused = null;
    return describePause(s);
  },
  resume: async ({ tabId }) => {
    if (!requireSession(tabId).paused) return { already: true };
    await cdp(tabId, 'Debugger.resume');
    return { resumed: true };
  },
};
