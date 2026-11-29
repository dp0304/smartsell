# SmartSell Worker（macOS／Windows）

SmartSell Worker 是裝在每台要發文的電腦上的 App。它和中樞配對後，常駐在系統匣，到點替這台電腦綁定的帳號在 Chrome 裡發文（第 1 階段：X 與 TikTok），再把貼文網址讀回中樞。同一個 App 也可以裝在你的筆電，選「這台是我的筆電」，只負責連接 Codex／Claude Code、顯示通知與接手背景上傳，不發文。

一步一步的使用說明（含截圖）見 [操作手冊](../../docs/user-guide.md)；中樞安裝見 [中樞安裝與維護](../../docs/hub-setup.md)；設計以 [`docs/restructure/phase1-design.md`](../../docs/restructure/phase1-design.md) 為準。

## 在哪個 Chrome 發文

Worker 有兩種方式，在 App 的「用哪個 Chrome 發文」切換：

| 方式 | 說明 |
|---|---|
| **你自己的 Chrome（建議）** | Worker 透過 SmartSell 擴充功能，在你平常用、已經登入的 Google Chrome 裡操作，不用再登入一次。它只在自己開的「SmartSell」視窗與分頁裡做事，不碰你正在看的分頁。沒登入的帳號會停下來，通知你在那台電腦的 Chrome 登入。 |
| 每個帳號一個獨立的 Chrome | 第 1 階段原本的方式：Worker 為每個帳號開一個獨立的 Chrome 設定資料夾，你要在那個視窗另外登入一次。 |

### 安裝 SmartSell 擴充功能（用你自己的 Chrome 時）

1. 在 App 按「改用我自己的 Chrome（建議）」。App 會把擴充功能放到「文件／SmartSell Worker／chrome-extension」，並在這台電腦的 Chrome 登記 SmartSell（原生訊息主機 `com.smartsell.worker`）。
2. 在 Chrome 網址列輸入 `chrome://extensions`，打開右上角的「開發人員模式」。
3. 按「載入未封裝項目」，選上面那個資料夾。
4. 在 SmartSell Worker 擴充功能按「詳細資料」，開啟「允許存取檔案網址」（上傳影片需要）。
5. App 顯示「已連上你的 Chrome」就完成了。Chrome 要開著，Worker 才能發文。

注意：

- Worker 操作時，Chrome 頂端會顯示「SmartSell Worker 已開始對這個瀏覽器進行偵錯」。這是 Chrome 對 `chrome.debugger` 的固定提示；按「取消」會中斷那一則，而且不會自動重發。
- 同一個平台的第二個帳號，要放在另一個 Chrome 設定檔，並在那個設定檔也安裝一次擴充功能；有好幾個設定檔時，App 會請你為每個帳號選一個。
- 擴充功能只和這台電腦的 Worker 通訊（透過 Chrome 的原生訊息，不開任何網路連接埠）。它只操作自己開的分頁，只允許驅動用到的 DevTools 指令，不能導向 `file:` 或 `chrome:` 網址，也不修改瀏覽器的任何識別資訊（不偽造指紋、不改 `navigator.webdriver`、不解驗證碼）。
- 「擬人」指的是讓頁面像被人操作一樣正常反應（真實的點擊與逐字輸入、步驟之間有停頓、每帳號每日上限），不是保證平台偵測不到。X 與 TikTok 的條款都限制自動化，代按發布前每個帳號都要在網頁確認風險。

## 遙控（選用）

主人在網頁的機器頁開啟遙控、列出允許的網站或 App 後，AI 助手可以用 `browser_open`／`browser_act` 在這台電腦的「SmartSell」視窗操作那些網站（需要「你自己的 Chrome」），或用 `phone_act` 操作插在這台電腦的 Android 手機（需要 adb 與 USB 偵錯）。Worker 會照同一份清單擋下範圍外的網站與 App，遇到登入、驗證碼、付款或受保護的畫面就交還主人。adb 會在 PATH、`SMARTSELL_ADB`、Android SDK（`ANDROID_HOME`）、Homebrew 與 winget 的位置尋找；從 Finder 或開始功能表打開的 App 拿不到終端機的 PATH，所以不必另外設定。

手機上輸入中文（設計 E58）：adb 的 `input text` 只能打 ASCII。主人在手機裝了第三方輸入法 [ADBKeyboard](https://github.com/senzhk/ADBKeyBoard)（GPL-2.0，SmartSell 不附帶），並在機器頁勾選「允許暫時切換到 ADBKeyboard 輸入中文」後，`phone_act` 的 `type` 遇到非 ASCII 文字會：讀下目前的輸入法（`settings get secure default_input_method`）→ `ime enable`／`ime set com.android.adbkeyboard/.AdbIME` 並確認已切換 → 點那個欄位 → 以 `am broadcast -a ADB_INPUT_B64 -p com.android.adbkeyboard --es msg <base64>` 分段送出（每段最多 600 個 base64 字元，不切斷字元）→ 不論成功與否都切回原本的輸入法，原本沒啟用的就再停用 → 從下一個快照讀回欄位（`typed.matches`）。沒勾選回 `TEXT_NOT_SUPPORTED`，沒安裝回 `ADB_KEYBOARD_MISSING`（說明怎麼安裝，英數照常可用），切換失敗回 `ADB_KEYBOARD_FAILED`；切不回原本的鍵盤時，快照帶 `warning` 請 Agent 告訴主人。

## 複製登入（E57）

主人在網頁的帳號頁按「從另一台機器複製登入」後，兩台 Worker 透過中樞的簽章長輪詢（`machine-tasks/next`）協作：帳號綁定的機器（目標）產生一次性的 X25519 金鑰並以裝置金鑰簽章；已登入的機器（來源）驗簽後在 App 跳出本機對話框，列出帳號、目標機器、網域與安全碼（目標機器以通知顯示同一組碼），主人按「複製」才讀取 Cookie。只讀寫平台自己的網域（X：x.com、twitter.com；TikTok：tiktok.com），資料以 X25519＋HKDF-SHA256＋AES-256-GCM 加密給目標並由來源簽章，中樞只轉交密文一次。程式在 `src/session-transfer/`（`crypto.ts`、`cookies.ts`、`stores.ts`、`agent.ts`）與 `src/app/transfer-prompt.ts`。

- 「你自己的 Chrome」：擴充功能的 `cookies` 與平台網域權限是**選用權限**。來源機器的 Chrome 會開 SmartSell 的 `transfer.html`，主人在登入該帳號的設定檔按「從這個 Chrome 複製」時，Chrome 會跳出權限提示（確切文字還沒在真實 Chrome 上記錄，見主人實機驗收檢查表第 17 步）；讀完立刻交還（主人勾了「以後不用再按」的除外）。目標機器沒有權限時也會開這一頁請主人按「允許」，可以勾「以後不用再按」保留，擴充功能小視窗可撤回。
- 每個帳號一個獨立 Chrome：用 CDP `Storage.getCookies`／`Storage.setCookies` 讀寫那個帳號的 Chrome 設定資料夾（來源機器必須已經有那個資料夾，Worker 不會為了找登入而新建）。
- 寫入後中樞自動對那個帳號建立「檢查登入」；平台不接受時，網頁請主人到目標機器自己登入。

## 代理（E57）

每台機器一個代理（http、https、socks5，選填帳號密碼），在網頁的機器頁或 App 的「代理」卡片設定，只給 X、TikTok 的流量用（`PROXY_PLATFORM_HOSTS`，其他網站與 Worker 到中樞的連線都直連）。程式在 `src/proxy/`：

- `pac.ts`：只由驗證過的主機名與代理指令組成的 PAC；獨立 Chrome 啟動時加 `--proxy-pac-url=data:…`（`chrome.ts` 只放行這個旗標）。
- 「你自己的 Chrome」：擴充功能以 `chrome.proxy` 設 PAC（`proxy` 是必要權限，Chrome 不允許它當選用權限），代理的 407 由 `webRequestAuthProvider` 回答（主人要在擴充功能小視窗按一次「允許代理登入」）。這會改變主人自己的 Chrome 連到這些網站的方式；關閉代理時設定會移除。
- `forwarder.ts`：Chrome 自己不能用的帳密（SOCKS5，或獨立 Chrome 的任何代理帳密）走本機轉送（只聽 127.0.0.1、只接受平台主機 443 的 CONNECT）。
- `probe.ts`：「測試連線」透過代理對 x.com、www.tiktok.com 做 TLS（驗證憑證）與一個 HEAD，失敗時說明是哪一段。
- `secrets.ts`：密碼只存在這台的 `proxy-secret.enc`（safeStorage），從不回報中樞。

不做每個帳號一個代理、輪換 IP，或任何讓帳號看起來彼此無關的功能。

## 開發與測試

使用 Node 24，在根目錄裝好依賴後：

```sh
pnpm --filter @smartsell/connector-desktop typecheck
pnpm --filter @smartsell/connector-desktop build
node --import tsx --test tests/connector-desktop/*.test.ts tests/connector-desktop/app/*.test.ts
```

- `tests/connector-desktop/drivers-fixtures.test.ts` 用本機的模擬 X／TikTok 頁面跑真實驅動（需要 Google Chrome）。
- `tests/connector-desktop/drivers-fixtures-own-chrome.test.ts` 與 `own-chrome.test.ts` 跑同一批驅動，但改用「你自己的 Chrome」：Playwright 的 Chromium 載入真正的擴充功能，原生訊息主機登記在測試用的設定資料夾，不會寫進你自己的 Chrome（需要 `pnpm exec playwright install chromium`）。
- `tests/e2e-phase1/own-chrome.test.ts` 從 MCP 排程一路跑到兩台機器在各自的「主人 Chrome」發出、網址回到中樞。
- E57：`session-transfer-e2e.test.ts`（真的中樞＋兩台模擬 Worker，在兩個主人 Chrome 替身之間搬移假的 x.com Cookie）、`session-transfer-crypto.test.ts`、`extension-machine-tasks.test.ts`（擴充功能的權限、PAC 與代理登入）、`machine-proxy.test.ts`（PAC、啟動參數、對本機 HTTP CONNECT 與 SOCKS5 代理測試連線）。測試只用 Playwright 的 Chromium 與假的 Cookie，不開任何真實網站；需要權限提示的地方用預先給好權限的擴充功能副本（真實 Chrome 的權限提示要主人實機確認）。
- 無介面的 Worker（CI 與 E2E 用）：用法見 `src/headless/runner.ts` 開頭的說明；設定 `SMARTSELL_BROWSER=own_chrome` 改走擴充功能。

本機啟動 App：`pnpm --filter @smartsell/connector-desktop start`（缺 Electron 執行檔時先執行 `node apps/connector-desktop/node_modules/electron/install.js`）。

## 打包

在根目錄執行 `pnpm worker:release`（macOS 產生 mac-arm64 與 mac-x64；在 Windows 加 `--win` 產生 win-x64），輸出到 `dist/worker-release/`，放進中樞的 `worker-downloads/` 後即可從「開始設定」下載，步驟見 [中樞安裝與維護](../../docs/hub-setup.md) 第 4 節。第 1 階段的安裝包沒有 Apple Developer ID 與 Windows 程式碼簽章；正式簽章與自動更新的設定見 `scripts/package-config.mjs`。更新另有 Ed25519 發行簽章：`worker:release` 以 `SMARTSELL_RELEASE_SIGNING_KEY`（預設 `~/.smartsell/worker-release-key.pem`）簽 `latest-<platform>.json`，並以 `SMARTSELL_RELEASE_PUBLIC_KEY` 把公鑰內建進 App（`RELEASE.releasePublicKey`）；內建公鑰的 App 拒絕簽章不符的更新（安全審核 S1，§8.18）。

## 選用：在專案安裝 Agent Skills

```sh
node apps/connector-desktop/dist/smartsell-install-skills.mjs /path/to/ops-project
```

會把 `smartsell-video-publish`、`smartsell-data-collection`、`smartsell-product-listing` 三份 Skills 裝到該專案的 `.claude/skills/` 與 `.agents/skills/`，同名的既有內容會保留。

## 舊工作線

抖音、小紅書的人工交接、知乎與商品匯入等舊功能在 App 的「進階 → 舊工作線」，預設關閉，只為既有資料保留，第 2 階段整理。
