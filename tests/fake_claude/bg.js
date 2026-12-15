// 替身：Claude in Chrome（同樣用 chrome.debugger，在控制頁執行 JS）
const FAKE = 'claude';
const find = async (m) => (await chrome.tabs.query({})).find((t) => t.url.includes(m)).id;
const att = async (m) => chrome.debugger.attach({ tabId: await find(m) }, '1.3');
const cmd = async (m, method, params) => chrome.debugger.sendCommand({ tabId: await find(m) }, method, params || {});
const ev = async (m, code) => {
  const r = await cmd(m, 'Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true, replMode: true });
  return r.exceptionDetails ? { err: r.exceptionDetails.exception?.description || r.exceptionDetails.text } : r.result.value;
};
