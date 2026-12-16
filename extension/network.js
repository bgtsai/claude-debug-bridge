// 網路：請求摘要、搜尋、分段讀內容
const MAX_REQUESTS = 1000; // 每個分頁最多保留的請求筆數
const BODY_CHUNK = 1200; // 一次回傳的字數，配合 javascript_tool 約 1500 字的截斷
const REDACTED = '[hidden]';
// 登入憑證一律不進紀錄：除錯不需要看值，只需要知道有沒有帶
const SECRET_HEADER = /^(cookie|set-cookie|authorization|proxy-authorization|x-csrf-token|x-xsrf-token|x-api-key)$/i;

function redactHeaders(headers) {
  for (const name of Object.keys(headers || {})) if (SECRET_HEADER.test(name)) headers[name] = REDACTED;
}

// 標頭裡的網址同樣不帶參數值
function safeUrlHeaders(headers) {
  return Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [k, /^(referer|location)$/i.test(k) ? safeUrl(v, 300) : v]));
}

function redactNetworkEvent(params) {
  redactHeaders(params.headers);
  redactHeaders(params.request?.headers);
  redactHeaders(params.response?.headers);
  redactHeaders(params.response?.requestHeaders);
  redactHeaders(params.redirectResponse?.headers);
  redactHeaders(params.redirectResponse?.requestHeaders);
  // 整段原始標頭與 cookie 明細也含憑證，直接拿掉
  for (const o of [params, params.response, params.redirectResponse]) {
    if (o) { delete o.headersText; delete o.requestHeadersText; }
  }
  delete params.associatedCookies;
  delete params.blockedCookies;
  delete params.exemptedCookies;
}

function trackRequest(session, method, p) {
  const list = session.requests;
  if (method === 'Network.requestWillBeSent') {
    list.delete(p.requestId); // 轉址會沿用同一個 id，重新放到最後
    list.set(p.requestId, {
      requestId: p.requestId, method: p.request.method, url: p.request.url, type: p.type,
      start: p.timestamp, requestHeaders: p.request.headers, postData: p.request.postData,
    });
    if (list.size > MAX_REQUESTS) list.delete(list.keys().next().value);
    return;
  }
  const r = list.get(p.requestId);
  if (!r) return;
  if (method === 'Network.responseReceived') {
    Object.assign(r, { status: p.response.status, mime: p.response.mimeType, responseHeaders: p.response.headers });
  } else if (method === 'Network.loadingFinished') {
    Object.assign(r, { ms: Math.round((p.timestamp - r.start) * 1000), bytes: p.encodedDataLength });
  } else if (method === 'Network.loadingFailed') {
    Object.assign(r, { ms: Math.round((p.timestamp - r.start) * 1000), error: p.errorText, blocked: p.blockedReason });
  }
}

function requireRequest(tabId, requestId) {
  const r = requireSession(tabId).requests.get(requestId);
  if (!r) throw new Error('No such request');
  return r;
}

const NETWORK_OPS = {
  network: async ({ tabId }) => {
    requireSession(tabId);
    await cdp(tabId, 'Network.enable', { maxPostDataSize: 65536 });
    return { recording: true };
  },
  requests: async ({ tabId, match = '', failed = false, limit = 12 }) => {
    const hits = [...requireSession(tabId).requests.values()]
      .filter((r) => r.url.includes(match) && (!failed || r.error || r.status >= 400));
    return {
      total: hits.length,
      items: hits.slice(-limit).map((r) => ({
        id: r.requestId, method: r.method, url: safeUrl(r.url), status: r.status, type: r.type, ms: r.ms, bytes: r.bytes, error: r.error,
      })),
    };
  },
  request: async ({ tabId, requestId }) => {
    const r = requireRequest(tabId, requestId);
    return { ...r, url: safeUrl(r.url, 300), requestHeaders: safeUrlHeaders(r.requestHeaders), responseHeaders: safeUrlHeaders(r.responseHeaders) };
  },
  body: async ({ tabId, requestId, find, offset = 0, length = BODY_CHUNK }) => {
    requireRequest(tabId, requestId);
    const { body, base64Encoded } = await cdp(tabId, 'Network.getResponseBody', { requestId });
    if (base64Encoded) return { base64: true, length: body.length };
    const at = find ? body.indexOf(find, offset) : offset;
    if (at < 0) return { length: body.length, found: false };
    const from = find ? Math.max(0, at - Math.floor(length / 4)) : at;
    return { length: body.length, from, text: body.slice(from, from + length) };
  },
};
