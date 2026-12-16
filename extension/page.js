// 控制頁入口：await __ccdbg('ping')、await __ccdbg('send', { tabId, method, params })
(() => {
  const REPLY_TIMEOUT = 25000; // ms
  let seq = 0;
  window.__ccdbg = (op, args) => new Promise((resolve, reject) => {
    seq += 1;
    const id = `${Date.now()}-${seq}`;
    const finish = (fn, v) => { clearTimeout(timer); document.removeEventListener('ccdbg:res', onRes); fn(v); };
    const onRes = (ev) => {
      const r = JSON.parse(ev.detail);
      if (r.id !== id) return;
      if (r.ok) finish(resolve, r.result); else finish(reject, new Error(r.error));
    };
    const timer = setTimeout(() => finish(reject, new Error(`Timed out: ${op}`)), REPLY_TIMEOUT);
    document.addEventListener('ccdbg:res', onRes);
    document.dispatchEvent(new CustomEvent('ccdbg:req', { detail: JSON.stringify({ id, op, args }) }));
  });
})();
