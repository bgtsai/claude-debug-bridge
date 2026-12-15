// 中繼：頁面入口（page.js）⇄ background。用 JSON 字串傳，物件跨不過隔離環境
document.addEventListener('ccdbg:req', async (ev) => {
  let id = null;
  let res;
  try {
    const msg = JSON.parse(ev.detail);
    id = msg.id;
    res = await chrome.runtime.sendMessage({ op: msg.op, args: msg.args });
  } catch (e) {
    res = { ok: false, error: String(e?.message || e) };
  }
  document.dispatchEvent(new CustomEvent('ccdbg:res', { detail: JSON.stringify({ id, ...res }) }));
});
