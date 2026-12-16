// Claude 除錯橋接：background（唯一碰得到 chrome.debugger 的地方）
// 使用者看得到的字放 _locales/（Chrome 依介面語言自動選）；指令的錯誤訊息是給 Claude 讀的，一律英文
importScripts('network.js', 'breakpoints.js', 'performance.js');

const PROTOCOL_VERSION = '1.3';
const AUTO_OFF_MINUTES = 12 * 60; // 分鐘。一次開發常拖五、六個小時，60 分鐘會讓使用者一直回來重開
const MAX_EVENTS = 2000; // 每個分頁最多保留的事件則數，超過丟最舊的
const ALARM_AUTO_OFF = 'auto-off';

// 入口只留在這一頁。這裡必須跟 manifest 的 matches 一致。
// 不能放寬成整個 example.com：HTML 預覽腳本會借用那個網域顯示別的內容，那些內容就碰得到入口
const CONTROL_ORIGIN = 'https://example.com';
const CONTROL_PATH = '/claude-debug-bridge';

// Claude 自己的網站一律不碰：那裡有給使用者把關用的授權卡，不能從除錯介面繞過去
const BLOCKED_DOMAINS = ['claude.ai', 'claude.com', 'anthropic.com', 'claudeusercontent.com'];

// 別的擴充功能的隔離環境一律不進去，只有 Tampermonkey 例外（除錯 userscript 要用）
const TAMPERMONKEY_ORIGIN = 'chrome-extension://dhdgffkkebhmkfjojejmpbldmpobfkfo';

const ALLOWED_METHODS = new Set([
  'Runtime.evaluate',
  'Network.enable', 'Network.disable', 'Network.getResponseBody',
]);

// tabId → { events, dropped, contexts, requests, scripts, paused, pauseTimer, onPaused, perf }
const sessions = new Map();

const cdp = (tabId, method, params = {}) => chrome.debugger.sendCommand({ tabId }, method, params);
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

// 對外的網址只留路徑與參數名稱，不帶參數值：值可能含憑證，而且 javascript_tool 看到會把整份結果擋掉。
// Tampermonkey 腳本的網址不處理，要靠它的 name 參數認出是哪一支
function safeUrl(url, max = 100) {
  if (!/^https?:/.test(url)) return clip(url, max);
  try {
    const u = new URL(url);
    const names = [...new Set(u.searchParams.keys())];
    return clip(u.origin + u.pathname + (names.length ? `?${names.join('&')}` : ''), max);
  } catch { return '(unreadable URL)'; }
}

function isControlPage(url) {
  try {
    const u = new URL(url);
    return u.origin === CONTROL_ORIGIN && u.pathname === CONTROL_PATH;
  } catch { return false; }
}

function isDebuggable(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol) || isControlPage(url)) return false;
    const host = u.hostname.replace(/\.$/, '');
    return !BLOCKED_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch { return false; }
}

// ── 開關 ──
// 存在 storage.session：service worker 被回收也記得，瀏覽器重開就回到關閉
async function getOnUntil() {
  const { onUntil = 0 } = await chrome.storage.session.get('onUntil');
  return onUntil > Date.now() ? onUntil : 0;
}

async function showState(on) {
  await chrome.action.setBadgeText({ text: on ? 'ON' : '' });
  await chrome.action.setBadgeBackgroundColor({ color: '#c62828' });
  await chrome.action.setTitle({
    title: on
      ? chrome.i18n.getMessage('titleOn', String(AUTO_OFF_MINUTES / 60))
      : chrome.i18n.getMessage('titleOff'),
  });
}

async function turnOn() {
  const onUntil = Date.now() + AUTO_OFF_MINUTES * 60 * 1000;
  await chrome.storage.session.set({ onUntil });
  await chrome.alarms.create(ALARM_AUTO_OFF, { when: onUntil });
  await showState(true);
}

async function turnOff() {
  await chrome.storage.session.remove('onUntil');
  await chrome.alarms.clear(ALARM_AUTO_OFF);
  for (const tabId of [...sessions.keys()]) await detach(tabId);
  await showState(false);
}

async function toggle() {
  if (await getOnUntil()) await turnOff(); else await turnOn();
}

function onAlarm(alarm) {
  if (alarm.name === ALARM_AUTO_OFF) return turnOff();
  return undefined;
}

// ── 除錯連線 ──
async function detach(tabId) {
  clearTimeout(sessions.get(tabId)?.pauseTimer);
  sessions.delete(tabId);
  try {
    await chrome.debugger.detach({ tabId });
  } catch (e) {
    console.warn('detach failed (the tab may be closed)', tabId, e);
  }
}

async function requireDebuggable(tabId) {
  if (!Number.isInteger(tabId)) throw new Error('tabId is required');
  const tab = await chrome.tabs.get(tabId);
  // 正在換頁時 url 還是舊的，pendingUrl 是要去的地方，兩個都要合格
  if (!isDebuggable(tab.url) || (tab.pendingUrl && !isDebuggable(tab.pendingUrl))) {
    if (sessions.has(tabId)) await detach(tabId);
    throw new Error('Debugging is not allowed on this tab');
  }
}

function requireSession(tabId) {
  const s = sessions.get(tabId);
  if (!s) throw new Error('Not attached yet');
  return s;
}

function isContextAllowed(ctx) {
  return !!ctx && (!ctx.origin.startsWith('chrome-extension://') || ctx.origin === TAMPERMONKEY_ORIGIN);
}

function requireAllowedContext(session, params) {
  if (params.uniqueContextId !== undefined) throw new Error('Use contextId instead');
  if (params.contextId === undefined) return; // 沒指定就是頁面本身
  const ctx = session.contexts.get(params.contextId);
  if (!ctx) throw new Error('No such execution context');
  if (!isContextAllowed(ctx)) throw new Error('Contexts of other extensions are off limits');
}

const OPS = {
  // 一定要給關鍵字，只回傳符合的分頁，不把使用者開著的分頁整份列出來
  tabs: async ({ match }) => {
    if (typeof match !== 'string' || match.length < 3) throw new Error('match needs at least 3 characters');
    const all = await chrome.tabs.query({});
    return all
      .filter((t) => isDebuggable(t.url) && (t.url.includes(match) || t.title.includes(match)))
      .map((t) => ({ tabId: t.id, title: t.title, url: safeUrl(t.url), attached: sessions.has(t.id) }));
  },
  attach: async ({ tabId }) => {
    if (sessions.has(tabId)) return { already: true };
    await chrome.debugger.attach({ tabId }, PROTOCOL_VERSION);
    sessions.set(tabId, { events: [], dropped: 0, contexts: new Map(), requests: new Map(), scripts: new Map(), paused: null });
    await cdp(tabId, 'Page.enable'); // 要靠它發現分頁換網址
    await cdp(tabId, 'Runtime.enable'); // 要靠它知道有哪些執行環境
    return { attached: true };
  },
  detach: async ({ tabId }) => {
    requireSession(tabId);
    await detach(tabId);
    return { detached: true };
  },
  contexts: async ({ tabId }) => [...requireSession(tabId).contexts.values()]
    .map((c) => ({ id: c.id, name: c.name, origin: c.origin, type: c.auxData?.type })),
  send: async ({ tabId, method, params = {} }) => {
    if (!ALLOWED_METHODS.has(method)) throw new Error(`Method is not on the allowed list: ${method}`);
    const s = requireSession(tabId);
    if (method === 'Runtime.evaluate') requireAllowedContext(s, params);
    return cdp(tabId, method, params);
  },
  events: async ({ tabId, prefix = '', clear = false }) => {
    const s = requireSession(tabId);
    const result = { dropped: s.dropped, events: s.events.filter((e) => e.method.startsWith(prefix)) };
    if (clear) { s.events = []; s.dropped = 0; }
    return result;
  },
  ...NETWORK_OPS,
  ...DEBUGGER_OPS,
  ...PERFORMANCE_OPS,
};

async function handle(msg, sender) {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !isControlPage(sender.url)) {
    throw new Error('This page may not send commands');
  }
  const onUntil = await getOnUntil();
  if (msg.op === 'ping') {
    return {
      version: chrome.runtime.getManifest().version,
      on: onUntil > 0,
      minutesLeft: onUntil ? Math.ceil((onUntil - Date.now()) / 60000) : 0,
    };
  }
  if (!onUntil) throw new Error('The bridge is off. Ask the user to click its toolbar icon to turn it on');
  if (!Object.hasOwn(OPS, msg.op)) throw new Error(`No such operation: ${msg.op}`);
  const args = msg.args || {};
  // 每個操作都重新確認分頁目前的網址，不只在 attach 時
  if (msg.op !== 'tabs' && msg.op !== 'detach') await requireDebuggable(args.tabId);
  return OPS[msg.op](args);
}

chrome.action.onClicked.addListener(toggle);
chrome.alarms.onAlarm.addListener(onAlarm);

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  handle(msg, sender).then(
    (result) => reply({ ok: true, result }),
    (e) => reply({ ok: false, error: String(e?.message || e) }),
  );
  return true; // 非同步回覆，通道要留著
});

chrome.debugger.onEvent.addListener((source, method, params) => {
  const s = sessions.get(source.tabId);
  if (!s) return;
  if (method === 'Page.frameNavigated' && !params.frame.parentId && !isDebuggable(params.frame.url)) {
    detach(source.tabId); // 換到不開放的網站就放掉，不然會繼續收那邊的資料
    return;
  }
  if (method === 'Runtime.executionContextCreated') s.contexts.set(params.context.id, params.context);
  if (method === 'Runtime.executionContextDestroyed') s.contexts.delete(params.executionContextId);
  if (method === 'Runtime.executionContextsCleared') { s.contexts.clear(); s.scripts.clear(); }
  if (method.startsWith('Debugger.')) { trackDebugger(source.tabId, s, method, params); return; }
  if (method.startsWith('Tracing.')) { trackTracing(s, method, params); return; }
  if (method.startsWith('Network.')) { redactNetworkEvent(params); trackRequest(s, method, params); }
  s.events.push({ method, params });
  if (s.events.length > MAX_EVENTS) { s.events.shift(); s.dropped += 1; }
});

chrome.debugger.onDetach.addListener((source, reason) => {
  clearTimeout(sessions.get(source.tabId)?.pauseTimer);
  sessions.delete(source.tabId);
  console.info('Debugging session ended', source.tabId, reason);
});
