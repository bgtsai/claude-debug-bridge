[Switch to English](README.md)

# Claude Debug Bridge（Claude 除錯橋接）

讓 Claude 自己使用 Chrome 除錯工具的擴充功能。網頁出問題時，Claude 可以直接查網路請求、下中斷點、讀函式裡的變數、錄製效能，不用再請你打開開發者工具、把結果複製回來。

要搭配 [Claude in Chrome](https://claude.com/chrome) 使用。這是個人做的非官方工具，不是 Anthropic 推出或認可的產品。

> [!IMPORTANT]
> 開啟期間，Claude 讀得到你在 Chrome 開著的網頁，包括已經登入的。請在需要時才開，用完就關。它平常是關閉的，開啟 12 小時後也會自動關閉。

## 安裝

1. 下載 [claude-debug-bridge.zip](https://github.com/bgtsai/claude-debug-bridge/releases/latest/download/claude-debug-bridge.zip)，解壓縮到一個會長期保留的資料夾。Chrome 是從這個資料夾載入的，所以不能移動或刪除。
2. 打開 `chrome://extensions`，開啟「開發人員模式」。
3. 按「載入未封裝項目」，選那個資料夾。

更新時，把新版解壓縮、覆蓋同一個資料夾，再按這個擴充功能卡片上的重新載入。

更新後請 Claude 確認新版真的在執行。只看版本號不夠：它可能已經是新的，背景程式卻還是舊的。在控制頁檢查：

- 剛開啟時，`ping` 的 `minutesLeft` 約為 720。
- 開啟時送一個不存在的操作，例如 `__ccdbg('nope')`，錯誤訊息是 `No such operation: nope`。

有任何一項不符，就移除這個擴充功能，再按「載入未封裝項目」重新選那個資料夾。

## 使用

1. 按工具列上的圖示，出現 **ON** 就是已開啟，再按一下關閉。
2. 請 Claude 幫你除錯，並請它先看這份說明。

Claude 會在自己的分頁打開控制頁 `https://example.com/claude-debug-bridge`，在那裡執行下面的指令。

### 指令（給 Claude 看）

在控制頁用 `javascript_tool` 執行。只回傳需要的欄位，輸出太長會被截斷。

```js
await __ccdbg('ping')                              // 版本、開關、剩幾分鐘（關閉時也能用）
await __ccdbg('tabs', { match: '網址或標題關鍵字' })  // 找 tabId，至少 3 個字
await __ccdbg('attach', { tabId })
await __ccdbg('contexts', { tabId })               // 執行環境清單
await __ccdbg('send', { tabId, method, params })   // 允許的指令見 background.js 的 ALLOWED_METHODS
await __ccdbg('events', { tabId, prefix, clear })  // 累積的事件
await __ccdbg('detach', { tabId })

// 網路：登入憑證的標頭會遮掉，網址只留參數名稱；內容與 events 的原始資料不遮
await __ccdbg('network', { tabId })                          // 開始記錄，要在請求發生前叫
await __ccdbg('requests', { tabId, match, failed, limit })   // 摘要清單
await __ccdbg('request', { tabId, requestId })               // 單筆標頭與送出的資料
await __ccdbg('body', { tabId, requestId, find, offset, length })

// 中斷點：行號從 1 起算；停住 2 分鐘自動放行，detach 也會放行
await __ccdbg('debug', { tabId })
await __ccdbg('scripts', { tabId, match })
await __ccdbg('source', { tabId, scriptId, find })           // 或 { line, around }
await __ccdbg('breakpoint', { tabId, scriptId, line, column, condition, reload })  // reload: true＝重新整理後仍有效
await __ccdbg('paused', { tabId })
await __ccdbg('vars', { tabId, frame, match })               // 包在函式裡的變數
await __ccdbg('evalFrame', { tabId, frame, expression })
await __ccdbg('step', { tabId, kind })                       // over／into／out
await __ccdbg('resume', { tabId })
await __ccdbg('unbreak', { tabId, breakpointId })

// 效能
await __ccdbg('perfStart', { tabId })
await __ccdbg('perfStop', { tabId, limit })                  // 最花時間的函式、卡頓、版面計算次數
```

## 安全限制

- 平常關閉；開啟 12 小時後、或 Chrome 重新開啟時自動關閉。
- 只接受控制頁送來的指令，其他網站沒有入口。
- `claude.ai`、`claude.com`、`anthropic.com`、`claudeusercontent.com` 一律不碰，分頁換到這些網站會立刻中斷連線。
- 不進入其他擴充功能，只有 Tampermonkey 例外，這樣才能除錯使用者腳本。

## 不支援

- 跨網站的 iframe、Web Worker 裡的程式
- Tampermonkey 背景送出的請求
- Chrome 以外的瀏覽器

## 授權

[MIT](LICENSE)
