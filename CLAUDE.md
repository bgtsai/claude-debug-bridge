# Claude 除錯橋接 — 工作守則

- 自用工具，2026-12-15 從私人的 `claude-knowledge-base/_scripts/claude_debug_bridge/` 搬來（v0.3.2），當時公開，2026-12-16 使用者改成私人。Tampermonkey 除錯外殼在公開 repo `userscript-dev-shell`（產生的外殼在各腳本 repo 的 `dev` 分支），不要放進來。指令用法在 README。
- 版號在 `extension/manifest.json`，任何改動都要遞增。推送 `main` 且 `extension/` 有變動時，Actions 讀版號、打包 `claude-debug-bridge.zip` 並發布 Release。
- zip 裡直接是擴充功能的檔案、沒有外層資料夾：使用者更新時要能直接覆蓋原本載入的資料夾。
- README 中英兩份逐段對應，改一份要同步另一份。
- 使用者看得到的字在 `extension/_locales/`（`en`、`zh_TW`，Chrome 依介面語言自動選，其他語言顯示英文）。指令的錯誤訊息是給 Claude 讀的，一律英文。兩種語言都要測：`LANG_ZH=1 node tests/test.js` 測中文。

## 測試

`node tests/test.js`（要 Playwright 與 openssl；套件位置用 `PLAYWRIGHT=` 指定）；反證 `node tests/test.js --mutants`，要在基本檢查出現 `FAILS 0` 之後才跑，否則全部是假的「抓到」。

## 安全限制（改之前先問使用者）

- 入口只在控制頁那一個路徑。不能放寬成整個 example.com：HTML 預覽腳本會借用那個網域顯示別的內容。
- Claude 自己的網站一律不碰，分頁換過去會立刻放掉連線。
- 不進入其他擴充功能的隔離環境，只有 Tampermonkey 例外。

## 設計決定與踩坑

- **使用者定**：自動關閉是 12 小時（2026-12-16，v0.4.0，原本 60 分鐘）：開發常拖五、六個小時，流程要能無人看守。平常關著、要用才開；不逐站限定，也不要先開網站再按圖示。維持「載入未封裝項目」，不上架商店（每次改版都要等審查）。狀態文字用「已開啟／已關閉」，不用「關閉中」（會看成正在關閉）。
- **不用密鑰，改用控制頁**：密鑰要經過網頁傳，惡意網頁攔得到；入口只放在控制頁，目標網站上就沒有東西可攔。目標停在中斷點時控制頁也不會卡住。
- **兩個擴充功能可以同時用 chrome.debugger 接同一個分頁**，跟 Claude in Chrome 不衝突（實機驗過）。
- **文件列為可用不等於能用**：官方文件列了 `Profiler`，Chrome 158 實測回「wasn't found」，改用 `Tracing`。加新功能前先寫探測腳本逐個指令試。
- 擴充功能錄到的 Tracing 只有目標分頁的程序，沒有 `TracingStartedInBrowser`；`RunTask` 在 `disabled-by-default-devtools.timeline` 類別。
- 事件前綴 `Network.responseReceived` 會同時比對到 `responseReceivedExtraInfo`（沒有 `response` 欄位）。
- 量時間的測試不要每圈都呼叫 `performance.now()`，約一半時間會被算在它身上，看起來像錄製少算。
