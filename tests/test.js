// 執行：node tests/test.js　反證：node tests/test.js --mutants
const path = require('path'); const fs = require('fs'); const os = require('os');
const https = require('https'); const { execSync, spawnSync } = require('child_process');
const { chromium } = require(process.env.PLAYWRIGHT || '/opt/npm-tools/node_modules/playwright');
const ROOT = path.join(__dirname, '..'); const EXT = process.env.EXT || path.join(ROOT, 'extension');

const LANG_ZH = !!process.env.LANG_ZH; // 測中文介面；Linux 的 Chrome 看 LANGUAGE 決定介面語言

const MUTANTS = [
  ['提示沒有跟著語言', "chrome.i18n.getMessage('titleOn', String(AUTO_OFF_MINUTES / 60))", "'on'"],
  ['不擋 claude.ai', "return !BLOCKED_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));", 'return true;'],
  ['關閉時照樣執行', "if (!onUntil) throw", 'if (false) throw'],
  ['換網站不放掉', "if (method === 'Page.frameNavigated' &&", 'if (false &&'],
  ['關閉時不放掉連線', 'for (const tabId of [...sessions.keys()]) await detach(tabId);', ''],
  ['指令清單失效', 'if (!ALLOWED_METHODS.has(method)) throw', 'if (false) throw'],
  ['可進別的擴充功能', "if (method === 'Runtime.evaluate') requireAllowedContext(s, params);", ''],
  ['入口放寬到整個網域', '&& u.pathname === CONTROL_PATH', ''],
  ['自動關閉時間錯', 'AUTO_OFF_MINUTES * 60 * 1000', 'AUTO_OFF_MINUTES * 1000'],
  ['憑證沒遮', 'if (SECRET_HEADER.test(name)) headers[name] = REDACTED;', ';'],
  ['網址帶參數值', "`?${names.join('&')}`", 'u.search'],
  ['不自動放行', 'session.pauseTimer = setTimeout(() => resume(tabId), PAUSE_LIMIT_MS);', ''],
  ['列出其他擴充功能的程式', 'isScriptAllowed(s, x) && x.url', 'x.url'],
  ['長任務門檻錯', 'e.dur >= LONG_TASK_MS * 1000', 'e.dur >= LONG_TASK_MS * 1e6'],
  ['效能時間算錯', 'p.deltas[i + 1] ?? 0', '0'],
];
if (process.argv.includes('--mutants')) {
  let missed = 0;
  for (const [name, from, to] of MUTANTS) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccdbg-')); fs.cpSync(EXT, dir, { recursive: true });
    const f = fs.readdirSync(dir).map((x) => path.join(dir, x)).find((x) => fs.readFileSync(x, 'utf8').split(from).length === 2);
    const src = f && fs.readFileSync(f, 'utf8');
    if (!f) { console.log('原文對不上', name); missed++; continue; }
    fs.writeFileSync(f, src.replace(from, () => to));
    if (name.startsWith('入口放寬')) { const m = path.join(dir, 'manifest.json'); fs.writeFileSync(m, fs.readFileSync(m, 'utf8').replaceAll('/claude-debug-bridge*', '/*')); }
    const out = spawnSync('node', [__filename], { env: { ...process.env, EXT: dir }, encoding: 'utf8', timeout: 120000 }).stdout;
    const fails = out.split('\n').filter((l) => l.startsWith('FAIL ')).map((l) => l.slice(5, 60));
    const ok = fails.length > 0 && !/^中斷 /m.test(out); if (!ok) missed++;
    console.log(ok ? '抓到' : '沒抓到', name, '→', fails.join('｜') || out.slice(-300));
  }
  process.exit(missed ? 1 : 0);
}

// 仿 userscript：變數全包在 IIFE 裡，外面讀不到
const APP = `(function () {
  const ROOT = 'image_downloads';
  let count = 7;
  function work(n) {
    const local = n * 2;
    count += local;
    return ROOT + count;
  }
  function burn() { const t = performance.now(); let x = 0; while (performance.now() - t < 300) for (let i = 0; i < 1e5; i++) x += i; return x; }
  window.addEventListener('work', () => { window.__out = work(5); });
  window.addEventListener('burn', burn);
})();`;

let bad = 0;
const ck = (n, c, x) => { if (!c) bad++; console.log(c ? 'PASS' : 'FAIL', n, c ? '' : String(JSON.stringify(x)).slice(0, 300)); };
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cert-'));
  execSync(`openssl req -x509 -newkey rsa:2048 -nodes -keyout ${tmp}/k -out ${tmp}/c -days 2 -subj /CN=t`, { stdio: 'ignore' });
  const srv = https.createServer({ key: fs.readFileSync(`${tmp}/k`), cert: fs.readFileSync(`${tmp}/c`) }, (q, r) => {
    if (q.url === '/app.js') { r.setHeader('content-type', 'text/javascript'); r.end(APP); return; }
    if (q.url.split('?')[0] === '/api') { r.setHeader('set-cookie', 'sid=SECRET-9');  r.setHeader('content-type', 'application/json'); r.end('{"hello":"body-7788"}'); return; }
    r.setHeader('content-type', 'text/html'); r.end(`<title>${q.headers.host}</title><h1>hi</h1><script src="/app.js"></script>`);
  }).listen(0);
  const port = srv.address().port;
  const list = [EXT, path.join(__dirname, 'fake_claude'), path.join(__dirname, 'fake_tm')].join(',');
  const c = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true, ignoreHTTPSErrors: true, env: { ...process.env, LANGUAGE: LANG_ZH ? 'zh_TW' : 'en_US' },
    args: ['--no-proxy-server', `--disable-extensions-except=${list}`, `--load-extension=${list}`, `--host-resolver-rules=MAP * 127.0.0.1:${port}`] });
  try {
    const ctl = await c.newPage(); await ctl.goto('https://example.com/claude-debug-bridge');
    const tgt = await c.newPage(); await tgt.goto('https://target.test/'); await tgt.waitForTimeout(800);
    let fc; let me;
    for (const s of c.serviceWorkers()) {
      const k = await s.evaluate(() => (typeof FAKE !== 'undefined' ? 'fc' : typeof toggle !== 'undefined' ? 'me' : ''));
      if (k === 'fc') fc = s; if (k === 'me') me = s;
    }
    const CTL = 'example.com/claude-debug-bridge';
    const E = (code) => fc.evaluate(([m, x]) => ev(m, x), [CTL, code]).catch((e) => ({ err: String(e) }));
    const B = (op, args) => E(`await __ccdbg(${JSON.stringify(op)}, ${JSON.stringify(args || {})})`);
    await fc.evaluate((m) => att(m), CTL);
    let r = await B('ping'); ck('預設是關閉', r?.on === false, r);
    r = await B('tabs', { match: 'target' }); ck('關閉時拒絕操作', /bridge is off/.test(r?.err), r);
    await me.evaluate(() => toggle());
    r = await B('ping'); ck('開啟後剩 12 小時', r?.on && r.minutesLeft === 720, r);
    r = await me.evaluate(async () => ((await chrome.alarms.get('auto-off'))?.scheduledTime - Date.now()) / 60000); ck('自動關閉的鬧鐘在 12 小時後', r > 719 && r <= 720, r);
    r = await me.evaluate(async () => [chrome.i18n.getUILanguage(), chrome.runtime.getManifest().name, await chrome.action.getTitle({})]);
    ck('名稱與提示跟著介面語言', LANG_ZH ? r[1] === 'Claude 除錯橋接' && r[2].includes('12 小時後自動關閉') : r[1] === 'Claude Debug Bridge' && r[2].includes('after 12 hours'), r);
    r = await me.evaluate(() => chrome.action.getBadgeText({})); ck('圖示顯示 ON', r === 'ON', r);
    r = await B('tabs', { match: 'target.test' }); ck('找得到目標分頁', r?.length === 1, r); const tabId = r[0].tabId;
    r = await B('tabs', { match: '' }); ck('不給關鍵字就不列分頁', !!r?.err, r);
    r = await B('attach', { tabId }); ck('從控制頁接上另一個分頁', r?.attached, r);
    r = await B('send', { tabId, method: 'Runtime.evaluate', params: { expression: 'location.host' } }); ck('在目標分頁執行 JS', r?.result?.value === 'target.test', r);
    r = await B('contexts', { tabId }); const tm = r.find?.((x) => x.name === 'fake-tm'); ck('列得出執行環境', !!tm, r);
    r = await B('send', { tabId, method: 'Runtime.evaluate', params: { contextId: tm.id, expression: '1' } }); ck('不進其他擴充功能的環境', /other extensions/.test(r?.err), r);
    r = await B('send', { tabId, method: 'Page.navigate', params: {} }); ck('清單外指令被擋', /not on the allowed list/.test(r?.err), r);
    await B('send', { tabId, method: 'Network.enable' }); await tgt.evaluate(() => fetch('/api').then((x) => x.text()));
    r = await B('events', { tabId, prefix: 'Network.responseReceived' }); const q = r.events.find((e) => e.params.response?.url.endsWith('/api'));
    r = await B('send', { tabId, method: 'Network.getResponseBody', params: { requestId: q.params.requestId } }); ck('讀得到回應內容', /body-7788/.test(r?.body), r);
    ck('目標網站上沒有入口', (await tgt.evaluate(() => typeof window.__ccdbg)) === 'undefined');
    // 中斷點停住目標時，控制頁要還能用（階段 ④ 的前提）
    await fc.evaluate(() => att('target.test')); await fc.evaluate(() => cmd('target.test', 'Debugger.enable'));
    fc.evaluate(() => cmd('target.test', 'Runtime.evaluate', { expression: 'debugger; window.__after = 1' })).catch(() => {});
    await ctl.waitForTimeout(500); r = await B('events', { tabId }); ck('目標停在中斷點時控制頁仍可用', Array.isArray(r?.events), r);
    await fc.evaluate(() => cmd('target.test', 'Debugger.resume')); await fc.evaluate(() => cmd('target.test', 'Debugger.disable')); await fc.evaluate(async () => chrome.debugger.detach({ tabId: await find('target.test') }));
    // ── 網路 ──
    await tgt.evaluate(() => fetch('/api', { headers: { Authorization: 'Bearer SECRET-9' } }).then((x) => x.text()));
    await tgt.evaluate(() => fetch('/api', { credentials: 'include' }).then((x) => x.text())); await tgt.waitForTimeout(200);
    r = await B('requests', { tabId, match: '/api' }); ck('請求摘要', r?.items?.length >= 2 && r.items.at(-1).status === 200 && r.items.at(-1).ms >= 0, r); const rid = r.items.at(-1).id;
    r = JSON.stringify([await B('events', { tabId }), ...(await Promise.all(r.items.map((x) => B('request', { tabId, requestId: x.id }))))]); ck('登入憑證有遮掉', !r.includes('SECRET-9') && r.includes('[hidden]'), r.slice(Math.max(0, r.indexOf('SECRET-9') - 150)));
    r = await B('body', { tabId, requestId: rid, find: '7788', length: 12 }); ck('內容可搜尋、分段讀', r?.text?.includes('7788') && r.text.length <= 12, r);
    await tgt.evaluate(() => fetch('/api?token=VALUE-1&page=VALUE-2').then((x) => x.text())); await tgt.waitForTimeout(200);
    r = await B('requests', { tabId, match: 'token=VALUE-1' }); ck('網址只留參數名稱，仍可用完整網址搜尋', r?.items?.[0]?.url === 'https://target.test/api?token&page', r);
    r = await B('request', { tabId, requestId: r.items[0].id }); ck('單筆明細也不帶參數值', r?.url && !JSON.stringify(r).includes('VALUE-'), r);
    r = await me.evaluate(() => [safeUrlHeaders({ Referer: 'https://a.test/p?x=VALUE-3' }).Referer, safeUrl('https://a.test/p'), safeUrl('chrome-extension://a/userscript.html?name=abc')]); ck('標頭網址、無參數、腳本網址', r.join() === 'https://a.test/p?x,https://a.test/p,chrome-extension://a/userscript.html?name=abc', r);
    // ── 中斷點 ──
    await B('debug', { tabId });
    r = await B('scripts', { tabId, match: 'app.js' }); ck('找得到程式', r?.total === 1, r); const scriptId = r.items[0].scriptId;
    r = await B('scripts', { tabId, match: 'chrome-extension' }); ck('不列其他擴充功能的程式', r?.total === 0, r);
    r = await B('source', { tabId, scriptId, find: 'count += local' }); ck('搜尋原始碼得到行號', r?.hits?.[0]?.line === 6, r);
    r = await B('breakpoint', { tabId, scriptId, line: 6, reload: true }); ck('下中斷點', r?.line === 6, r); const bp = r.breakpointId;
    const fire = () => { tgt.evaluate(() => { setTimeout(() => window.dispatchEvent(new Event('work')), 0); }).catch(() => {}); return ctl.waitForTimeout(500); };
    await fire(); r = await B('paused', { tabId }); ck('停在函式裡', r?.paused && r.frames[0].fn === 'work' && r.frames[0].line === 6, r);
    r = await B('vars', { tabId }); const all = Object.assign({}, ...(Array.isArray(r) ? r.map((x) => x.vars) : [])); ck('讀得到包在函式裡的變數', all.ROOT === '"image_downloads"' && all.count === '7' && all.local === '10', r);
    r = await B('evalFrame', { tabId, expression: 'ROOT + "/" + (count + 1)' }); ck('在停住的地方計算', r === 'image_downloads/8', r);
    r = await B('step', { tabId, kind: 'over' }); ck('逐步執行到下一行', r?.frames?.[0]?.line === 7, r);
    r = await B('evalFrame', { tabId, expression: 'count' }); ck('變數跟著更新', r === '17', r);
    await B('resume', { tabId }); r = await B('paused', { tabId }); ck('可以放行', r?.paused === false, r);
    ck('放行後程式跑完', (await tgt.evaluate(() => window.__out)) === 'image_downloads17');
    await tgt.reload(); await tgt.waitForTimeout(300); await fire(); r = await B('paused', { tabId }); ck('重新整理後中斷點仍有效', r?.paused === true, r);
    r = await me.evaluate(() => PAUSE_LIMIT_MS); ck('停住上限是 2 分鐘', r === 120000, r);
    await B('detach', { tabId }); r = await Promise.race([tgt.evaluate(() => window.__out), ctl.waitForTimeout(1500).then(() => '還卡著')]); ck('放掉連線時網頁自動恢復', r === 'image_downloads17', r);
    await B('attach', { tabId }); await B('debug', { tabId });
    // 自動放行：把 setTimeout 的等待縮短，其他照正式程式跑
    await me.evaluate(() => { const st = self.setTimeout; self.setTimeout = (f, ms) => st(f, ms === 120000 ? 700 : ms); });
    r = await B('scripts', { tabId, match: 'app.js' }); r = await B('breakpoint', { tabId, scriptId: r.items?.[0]?.scriptId, line: 6 }); const bp2 = r.breakpointId;
    await fire(); await ctl.waitForTimeout(900); r = await B('paused', { tabId }); ck('停太久會自動放行', r?.paused === false, r);
    r = await B('unbreak', { tabId, breakpointId: bp2 }); ck('可以移除中斷點', r?.removed, r); ck('兩種中斷點都有編號', !!bp && !!bp2);
    // ── 效能 ──
    const other = await c.newPage(); await other.goto('https://other.test/'); await other.waitForTimeout(300);
    r = await B('perfStart', { tabId }); ck('開始效能錄製', r?.recording, r); await tgt.evaluate(() => window.dispatchEvent(new Event('burn'))); await other.evaluate(function otherTabBurn() { const t = performance.now(); while (performance.now() - t < 200) Math.sqrt(t); });
    r = await B('perfStop', { tabId, limit: 100 }); ck('效能錄製抓到最花時間的函式', /^burn .*app\.js:9/.test(r?.top?.[0]?.fn) && r.top[0].selfMs > 200 && r.top[0].selfMs < 400 && r.ms.ScriptDuration > 200, r); ck('不含其他分頁的函式', r?.top?.length > 0 && !/otherTabBurn/.test(JSON.stringify(r)), r); ck('抓得到卡頓的長任務', r?.longTasks?.maxMs >= 280, r);
    const prev = await c.newPage(); await prev.goto('https://example.com/preview'); await prev.waitForTimeout(300);
    r = await prev.evaluate(async () => (typeof window.__ccdbg === 'undefined' ? '沒有入口' : window.__ccdbg('ping').then(() => '有入口', (e) => e.message))); ck('example.com 其他頁面沒有入口', r === '沒有入口', r);
    await tgt.goto('https://claude.ai/'); await tgt.waitForTimeout(400);
    r = await me.evaluate((id) => sessions.has(id), tabId); ck('換到 claude.ai 時立刻放掉', r === false, r);
    r = await B('attach', { tabId }); ck('claude.ai 接不上', /not allowed/.test(r?.err), r);
    r = await B('tabs', { match: 'claude.ai' }); ck('claude.ai 不會列出來', r?.length === 0, r);
    for (const u of ['https://www.claude.ai/', 'https://claude.ai./']) { r = await me.evaluate((x) => isDebuggable(x), u); ck(`擋得住 ${u}`, r === false, r); }
    r = await me.evaluate(() => isDebuggable('https://notclaude.ai/')); ck('名稱相近的網站不誤擋', r === true, r);
    await tgt.goto('https://target.test/'); await B('attach', { tabId });
    await me.evaluate(() => onAlarm({ name: 'auto-off' }));
    r = await me.evaluate(async (id) => (await chrome.debugger.getTargets()).length >= 0 && chrome.debugger.sendCommand({ tabId: id }, 'Runtime.evaluate', { expression: '1' }).then(() => '還接著', () => '已放掉'), tabId); ck('時間到會放掉連線', r === '已放掉', r);
    r = await B('ping'); ck('時間到回到關閉', r?.on === false, r);
  } catch (e) { bad++; console.log('中斷', e); }
  console.log('FAILS', bad); await c.close(); srv.close(); process.exit(bad ? 1 : 0);
})();
