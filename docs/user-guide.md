# SmartSell 操作手冊

這份手冊給**使用 SmartSell 的人**：從第一次安裝，到每天交代 AI 助手發文、在網頁處理要你決定的事，以及出問題時怎麼辦。每一步都寫明在哪台電腦做、畫面上按什麼。

- 只想裝中樞、要看每個命令與錯誤訊息的細節：[中樞安裝與維護](hub-setup.md)
- 要在真實機器上逐項驗收：[主人實機驗收檢查表](restructure/phase1-owner-checklist.md)
- 給 AI 助手讀的規則：[Agent 工作指南](agent-guide.md)

> 截圖用的是虛構資料（Mac-B、Win-C、`@lurelab_x`）。要更新截圖：`SMARTSELL_DOCS_SCREENSHOTS=1 pnpm exec playwright test tests/web-e2e/docs-screenshots.spec.mjs`。

## 目錄

1. [先認識四個部分](#1-先認識四個部分)
2. [開始前要準備什麼](#2-開始前要準備什麼)
3. [安裝中樞（只做一次）](#3-安裝中樞只做一次)
4. [每台發文的電腦：安裝並配對 Worker](#4-每台發文的電腦安裝並配對-worker)
5. [讓 Worker 用你自己的 Chrome](#5-讓-worker-用你自己的-chrome)
6. [新增帳號，完成就緒清單](#6-新增帳號完成就緒清單)
7. [連接你的 AI 助手](#7-連接你的-ai-助手)
8. [每天怎麼用](#8-每天怎麼用)
9. [遙控：讓 AI 助手操作網站或手機](#9-遙控讓-ai-助手操作網站或手機)
10. [更新](#10-更新)
11. [常見問題](#11-常見問題)
12. [安全與隱私](#12-安全與隱私)
13. [目前的限制](#13-目前的限制)
14. [附錄：在專案安裝 Agent Skills](#14-附錄在專案安裝-agent-skills)

---

## 1. 先認識四個部分

| 部分 | 裝在哪 | 做什麼 |
|---|---|---|
| **中樞（hub）** | 一台常開的電腦（家裡的 Mac mini 或 Windows 電腦） | 存排程、帳號設定與結果，派工給各台電腦，提供網頁。只在你的 Tailscale 私人網路（tailnet）裡連得到。 |
| **SmartSell Worker** | 每台要發文的電腦（例如 Mac-B、Win-C） | 到點時在那台電腦的 Chrome 裡替帳號發文，把貼文網址讀回中樞。 |
| **你的 AI 助手** | 你的筆電：Codex、Claude Code 或 WorkBuddy | 你用一句話交代工作，它透過 MCP 呼叫 SmartSell 的工具排程、查詢、上傳影片。 |
| **網頁** | 任何在 tailnet 裡的瀏覽器（筆電、手機） | 看今天要你處理什麼、每台機器與帳號的狀態、日曆與每則貼文；核准、確認風險、恢復暫停都在這裡做。 |

```
你的筆電：AI 助手 ──MCP──▶ 中樞 ──派工──▶ Mac-B 的 Worker（在你的 Chrome 發 X）
                              └──派工──▶ Win-C 的 Worker（在你的 Chrome 發 TikTok）
```

**AI 助手能做的**：排程、改時間、改文案、取消、上傳影片、查狀態、查已發貼文的公開數字（成效）、暫停發布；在你開啟遙控的機器上一步一步操作網站或 Android 手機。

**只有你能做的**（AI 助手做不到，網頁會要求你本人操作）：核准貼文、同意代按發布的風險、恢復暫停、確認結果不明的貼文、開關遙控、撤銷機器或 Agent 連線、把帳號登入從一台機器複製到另一台、設定機器的代理。

## 2. 開始前要準備什麼

- **Tailscale 帳號**：中樞、每台發文的電腦、你的筆電與手機都登入同一個 tailnet（免費方案即可）。
- **中樞那台電腦**：macOS 或 Windows，常開不睡眠；裝好 git、Node.js 24、ffmpeg 與 Tailscale（安裝命令見 [中樞安裝與維護 第 1 節](hub-setup.md#1-一鍵安裝在中樞上)）。
- **每台發文的電腦**：Google Chrome，並且已經登入要發文的 X 或 TikTok 帳號（也可以之後再登入）。
- **你的筆電**：Codex、Claude Code 或 WorkBuddy 其中一個；沒有 SmartSell App 時要有 Node.js 24。
- 先讀 README 的〈請先了解平台規則〉：X 與 TikTok 的條款限制自動化，帳號可能因此受限。

## 3. 安裝中樞（只做一次）

**在中樞那台電腦：**

```bash
git clone https://github.com/dp0304/smartsell.git ~/smartsell     # 中國大陸可改用 https://gitee.com/yueshutech/smartsell.git
cd ~/smartsell
bash scripts/install-hub.sh --check-only    # 先檢查缺什麼，不做任何變更
bash scripts/install-hub.sh                 # 安裝、設定 Tailscale、建置、安裝成開機自動執行的服務
```

Windows 用系統管理員 PowerShell：`powershell -ExecutionPolicy Bypass -File scripts\install-hub.ps1 -Mode boot`。

安裝腳本最後會印出一個網址，例如 `https://hub.tail1234.ts.net/setup#setup-token=…`。**在任何已加入 tailnet 的瀏覽器打開它**，建立擁有者帳號（這個網址用過一次就失效）。

安裝過程會問要不要建置 Worker 安裝包，選「是」（在 Mac 中樞上會建置兩種 Mac 的安裝包；Windows 的安裝包要在一台 Windows 電腦上建置一次，見 [中樞安裝與維護 第 4a 節](hub-setup.md#4a-windows-安裝包在-win-c-建置一次)）。Tailscale 管理後台要做的一次性設定（MagicDNS、HTTPS 憑證、關閉金鑰到期）與每一種錯誤訊息的處理，見 [中樞安裝與維護](hub-setup.md)。

登入網頁後，左側的 **開始設定** 會帶你走完五步：工作區時區 → 連接機器 → 新增帳號 → 通知 → 連接 AI 助手。每一步都可以「稍後再設定」。

![開始設定精靈](images/web-setup.png)

## 4. 每台發文的電腦：安裝並配對 Worker

**在每台要發文的電腦（Mac-B、Win-C…）：**

1. 安裝 Tailscale，登入同一個 tailnet。不要設定 exit node；到 Tailscale 管理後台對這台電腦選 **Disable key expiry**。
2. 用這台電腦的瀏覽器開中樞網頁，到 **開始設定 → 連接機器 → 下載 SmartSell Worker**，下載並安裝。
   - macOS：拖進「應用程式」，第一次對 App 按右鍵 →「打開」（安裝包還沒有 Apple 簽章）。
   - Windows：SmartScreen 顯示「Windows 已保護您的電腦」時，按「其他資訊」→「仍要執行」。
3. 打開 SmartSell Worker，選 **「發文的機器（Worker）」**。

   ![選擇這台機器的用途](images/worker-role.png)

4. 貼上中樞位址（例如 `https://hub.tail1234.ts.net`），替機器取一個你平常叫它的名字（AI 助手會用這個名字找機器），勾選「這台機器是我的…」，按 **配對**。

   ![配對到中樞](images/worker-pair.png)

5. 瀏覽器會開啟中樞的配對頁：登入後按 **「授權並返回桌面程式」**。
6. 在 Worker 的 **進階** 打開「登入電腦時自動啟動 SmartSell」，重開機後才會自動上線。
7. macOS 第一次（以及每次更新後）若跳出鑰匙圈提示，**按「永遠允許」**；按「拒絕」的話 Worker 無法連線。

完成後，網頁的 **機器** 頁會看到這台電腦「在線」。機器頁的「設定與警告」會提醒會讓貼文錯過的設定（會睡眠、沒有自動登入、時鐘不準），照提示處理即可。

### 這台電腦連不到 X 或 TikTok：設定代理

有些網路連不到 X 或 TikTok，或公司規定上網要經過代理。每台機器可以設一個代理，**只給 X、TikTok 用**：

1. 網頁 **機器 → 點進那台機器 → 代理**（或那台電腦的 Worker App →「代理」→「修改代理設定」）。
2. 勾選 **開啟這台機器的代理**，選類型（HTTP、HTTPS 或 SOCKS5），填主機（例如 `proxy.example.com` 或 `10.0.0.2`，不要加 `http://`）與連接埠；代理要帳號密碼就一起填。按 **儲存**。
3. 按 **測試連線**。幾秒後會顯示 X 與 TikTok 各自連不連得到，連不到時會說是哪一段出問題（連不到代理、帳號密碼不對、代理擋了網站、憑證不受信任、逾時）。

要知道的事：

- **只有 X、TikTok 的網站走代理**（x.com、twimg.com、t.co、tiktok.com 與它們的圖片、影片網站），其他網站照常直連。SmartSell Worker 和中樞之間的連線（Tailscale）也不經過代理。
- 用「你自己的 Chrome」時，**這會改變你自己的 Chrome 連到 X、TikTok 的方式**：你自己打開 x.com 也會走這個代理。關閉代理後，設定會從 Chrome 移除。如果 Chrome 的代理由公司政策或其他擴充功能控制，SmartSell 會說無法設定。
- 代理要帳號密碼時，在你自己的 Chrome 點 SmartSell Worker 擴充功能的圖示，按一次 **允許代理登入**（Chrome 會問你是否允許）。SOCKS5 的帳號密碼 Chrome 不支援，Worker 會自己在這台電腦轉送，你不用另外設定。
- 每個帳號一個獨立 Chrome 時，之後開的 SmartSell Chrome 會用代理；已經開著的在下次開啟時套用（閒置 10 分鐘會自動關閉）。
- **密碼只存在那台電腦**（系統的安全儲存）。在網頁輸入的密碼只經過中樞轉交一次，網頁之後只會顯示「已設定」，不會顯示密碼；中樞重新啟動前還沒送到的話，網頁會請你再輸入一次。
- 這是為了連得上網，不是每個帳號一個 IP，也不會輪換 IP，不會讓帳號看起來彼此無關。

## 5. 讓 Worker 用你自己的 Chrome

Worker 有兩種發文方式，在 App 的 **用哪個 Chrome 發文** 切換：

| 方式 | 說明 |
|---|---|
| **你自己的 Chrome（建議）** | 在你平常用、已經登入的 Chrome 裡操作，不用再登入一次。SmartSell 只在它自己開的「SmartSell」視窗裡做事，不碰你正在看的分頁。 |
| 每個帳號一個獨立的 Chrome | Worker 為每個帳號開一個獨立的 Chrome 設定檔，你要在那個視窗另外登入一次。 |

**改用你自己的 Chrome（約 1 分鐘）：**

1. 在 Worker 按 **改用我自己的 Chrome（建議）**。
2. 在 Chrome 網址列輸入 `chrome://extensions`，打開右上角的 **開發人員模式**。
3. 按 **載入未封裝項目**，選 App 顯示的資料夾（按「打開資料夾」可以直接看到；位置在「文件／SmartSell Worker／chrome-extension」）。
4. 在 SmartSell Worker 擴充功能按 **詳細資料**，開啟 **允許存取檔案網址**（上傳影片需要）。
5. App 顯示「已連上你的 Chrome」就完成了。

![安裝 SmartSell 擴充功能](images/worker-chrome-setup.png)

要知道的事：

- **Chrome 要開著**，Worker 才能發文。到點時 Chrome 沒連上，那則會停下並通知你；打開 Chrome 後會自動繼續（在遲到上限之前）。
- Worker 操作時，Chrome 頂端會顯示「SmartSell Worker 已開始對這個瀏覽器進行偵錯」。這是 Chrome 的固定提示；**按「取消」會中斷那一則**，不會自動重發，要繼續請在貼文頁按「恢復」。
- 同一個平台有第二個帳號時，把它放在另一個 Chrome 設定檔，並在那個設定檔也裝一次擴充功能；App 會請你為每個帳號選一個設定檔。
- App 會顯示「檢查過：SmartSell 操作時，網頁看到的 navigator.webdriver 是 false」。如果顯示的是 true，代表這個 Chrome 是用除錯參數啟動的，請改用一般方式打開 Chrome 並回報給我們。

連上之後，Worker 的畫面大致如下：連線狀態、Chrome、帳號與已領到的任務。

![Worker 執行中](images/worker-running.png)

## 6. 新增帳號，完成就緒清單

**在帳號所在的那台電腦（Worker App）：**

1. 在 **帳號** 選 X 或 TikTok，按 **新增帳號**。
2. 已經登入的帳號會馬上偵測到；沒登入就在 SmartSell 視窗裡自己登入（驗證碼與二次驗證都由你完成）。
3. App 問「偵測到 X @…，加入 SmartSell？」：讀過上面的自動化告知後按 **加入**。

**接著到網頁「帳號」→ 點進這個帳號**，把 **就緒清單** 做完：

![帳號頁與就緒清單](images/web-channel.png)

| 清單項目 | 在哪裡設定 | 說明 |
|---|---|---|
| 已登入 | 自動 | 「檢查登入」或「重新登入」可以隨時重試。 |
| 已確認自動化告知 | Worker 按「加入」時 | |
| 已選擇核准方式 | **怎麼發 → 核准** | 「Agent 說要發就直接發」，或「要我在網頁按核准」（預設，較安全）。 |
| 已確認代按發布的風險，或選了「我自己按發布」或「存成平台草稿」 | **代按發布**／**怎麼發 → 發布方式** | 勾選「我了解並接受上述風險…」、輸入帳號名稱、按「同意並允許代按發布」，Worker 才會替你按發布。沒同意的帳號，到點時 Worker 會準備好貼文、停在「發布」前，等你在那台電腦按。隨時可以「撤回同意」。選了「存成平台草稿，你自己發」（只有 TikTok）就不需要同意，因為 Worker 從不按「發布」。 |
| TikTok 預設選項已設定（只有 TikTok） | **平台預設** | 隱私、留言、合拍與拼接、商業內容揭露。第一次真實發布建議先設「只有我」。 |
| 試跑通過 | **試跑 → 試跑一次** | Worker 走到「發布」前停下並捨棄草稿，**不會發出**。用來確認這台電腦、這個帳號一切正常。要一次檢查所有帳號並留下證據，見 [8.8](#88-實機檢查一次試跑所有帳號pnpm-live-check)。 |

**限制** 區塊可以設定每日上限（預設 10 則）、遲到上限（機器離線或晚到超過這個時間就不補發，預設 30 分鐘）、時區與允許發布的時段。

**發布方式**（帳號頁「怎麼發 → 發布方式」）有三種：

| 發布方式 | 到點時 Worker 做什麼 | 你要做什麼 |
|---|---|---|
| Worker 代發 | 填好影片、文案與設定，按「發布」，讀回貼文網址 | 先在「代按發布」同意風險 |
| Worker 準備好、我自己按 | 填好後停在「發布」前，等你在那台電腦按 | 到點到那台電腦按「發布」 |
| **存成平台草稿，你自己發**（只有 TikTok） | 填好影片、文案、設定（與封面）後按「存草稿」，**從不按「發布」**；看到 TikTok 說已存好，或草稿匣多了這則，才算存好 | 有空時到那台電腦的 TikTok Studio 草稿匣檢查、自己發出，再到貼文頁按「貼上網址」 |

X 沒有草稿模式：X 網頁版的草稿不一定會保留影片或圖片。草稿模式和核准方式可以一起用，例如「Agent 說要發就直接發」＋「存成平台草稿」，就是 AI 助手排好、到點存成草稿、由你最後決定要不要發。

### 從另一台機器複製登入（不必再登入一次）

帳號綁在 Mac-B，但你是在另一台電腦（例如 Win-A）的 Chrome 登入 X 的？可以把登入**複製到 Mac-B**，不必在 Mac-B 再登入一次（二次驗證、手機確認等）。兩台都要開著 SmartSell Worker。

1. **在網頁**：帳號頁 →「從另一台機器複製登入」，選 **從哪台機器複製**（Win-A），按 **複製到 Mac-B**。
2. **在 Win-A**：Worker App 跳出對話框，寫著帳號、要複製到哪台、只複製哪些網域（X 是 x.com、twitter.com；TikTok 是 tiktok.com），以及一組六位數的**安全碼**。Mac-B 也會跳通知顯示同一組安全碼；看得到兩台時，確認一樣再按 **複製到 Mac-B**。
3. 用「你自己的 Chrome」時，Win-A 的 Chrome 會開一頁 SmartSell 的頁面：在**登入這個帳號的那個 Chrome 設定檔**按 **從這個 Chrome 複製**，Chrome 會再問一次是否允許讀取這些網站的 Cookie，按「允許」。讀完後 SmartSell 會把這個權限還回去。
4. 如果 Mac-B 也用你自己的 Chrome，第一次可能要在 Mac-B 的 Chrome 按一次 **允許**（SmartSell 開的頁面）。勾「以後把登入複製到這個 Chrome 時不用再按」，下次就不用到 Mac-B 按；要撤回就到擴充功能的小視窗按「撤回」。
5. 網頁會一路顯示進度：寫入 Mac-B 後，SmartSell 自動在 Mac-B「檢查登入」。顯示 **完成** 就好了。

要知道的事：

- **X 或 TikTok 可能會發現登入換到另一台裝置**，寄通知給你或要你再驗證一次，這是正常的，照平台的指示做即可。
- 顯示 **平台沒有接受** 時，代表平台不接受複製過去的登入：請到 Mac-B 的 Chrome 自己登入一次，再按「檢查登入」。
- 只複製這個平台自己網域的 Cookie，其他網站一律不碰。資料在 Win-A 加密給 Mac-B，**中樞只轉交它看不懂的密文、不保存**；兩台電腦都不會把它另存成檔案。
- 每次複製只能用一次，**10 分鐘內沒完成就失效**；在 Mac-B 寫入之前可以按「取消」。在 Win-A 按「不要」也不會複製任何東西。
- 這件事只能由你在網頁開始，AI 助手不能使用。

## 7. 連接你的 AI 助手

任選一種，在 **你的筆電** 上做。

### 方式一（建議）：筆電上的 SmartSell App

1. 在筆電安裝同一個 SmartSell Worker App，首次開啟選 **「這台是我的筆電（只連 AI 助手，不發文）」**。
2. 填中樞位址，按 **連接 Codex** 或 **連接 Claude Code**。
3. 瀏覽器開啟中樞的連線頁，登入後按 **「授權並返回 SmartSell App」**。App 會自己寫好設定。

App 也會顯示所有機器的通知，並在 AI 助手結束後接手還沒傳完的影片上傳。

![筆電模式](images/worker-laptop.png)

### 方式二：Node relay（Windows 筆電、WorkBuddy，或不想裝 App）

在網頁 **Agent** 頁的「方式二」按 **建立連線並下載權杖檔**，然後照頁面上的命令做。頁面已經填好你的中樞位址，按「複製」即可。relay 有兩種取得方式，用起來一樣：

**從中樞下載 relay（現在的做法）：**

```bash
mkdir -p ~/.smartsell && curl -fsSL https://<中樞>/agent/relay.mjs -o ~/.smartsell/relay.mjs
mv ~/Downloads/token ~/.smartsell/token && chmod 600 ~/.smartsell/token
codex mcp add smartsell -- node ~/.smartsell/relay.mjs --hub https://<中樞> --token-file ~/.smartsell/token
# Claude Code：claude mcp add --scope user smartsell -- node ~/.smartsell/relay.mjs --hub https://<中樞> --token-file ~/.smartsell/token
```

**從 npm 執行（`smartsell-mcp` 發布到 npm 之後）：**不用下載 relay，AI 助手每次用 `npx` 啟動最新版。發布之後 Agent 頁會自動改顯示這個形式：

```bash
mkdir -p ~/.smartsell && mv ~/Downloads/token ~/.smartsell/token && chmod 600 ~/.smartsell/token
codex mcp add smartsell -- npx -y smartsell-mcp@latest --hub https://<中樞> --token-file ~/.smartsell/token
# Claude Code：claude mcp add --scope user smartsell -- npx -y smartsell-mcp@latest --hub https://<中樞> --token-file ~/.smartsell/token
```

Windows 上 `npx` 要經過 `cmd /c`：把 `npx -y …` 換成 `cmd /c npx -y …`（Agent 頁的 Windows 分頁已經寫好）。

**WorkBuddy**：在「聯結器 → 自定義聯結器 → 新增 MCP」加入一個 stdio 項目，`command` 與 `args` 照 Agent 頁顯示的 JSON 填（下載形式是 `node`，npm 形式是 `npx`，Windows 的 npm 形式是 `cmd`；把「你的使用者名稱」換成你的家目錄），儲存後按「信任」。

### 方式三：WorkBuddy 的 SmartSell 連接器

SmartSell 連接器上架到 WorkBuddy 後，不必下載 relay 或改設定檔：

1. 在網頁 **Agent** 頁按 **建立連線並下載權杖檔**，用文字編輯器打開下載的 `token` 檔，複製整段（以 `ss_command_` 開頭）。
2. 在 WorkBuddy 的「專家·技能·連接器 → 連接器」找到 **SmartSell**，按「連接」。
3. 表單裡填 **中樞網址**（`https://<中樞>.ts.net`，Agent 頁上有）與 **Agent 權杖**（剛才複製的內容）。兩個值只存在這台電腦的 WorkBuddy 設定裡。
4. 第一次連接時 WorkBuddy 會用 npm 下載 SmartSell relay（先試 npmmirror，再試 npmjs），需要網路。

權杖失效或被撤銷時，回到 Agent 頁重新建立一次，把新權杖貼進連接器設定。想讓 AI 助手先替你把文案改成各平台各一版、排程前檢查帳號，可以在「專家」召喚 **Sola（跨平台發文編輯）**。

![Agent 頁](images/web-agent.png)

### 確認連上

**完整重開** AI 助手，請它「呼叫一次 SmartSell 的 smartsell_overview」。回到網頁，開始設定的最後一步會顯示「已有 Agent 透過 MCP 呼叫過 SmartSell。」，Agent 頁的活動紀錄也會出現它做的事。

### 沒有 MCP 的工具：`smartsell` 命令列（n8n、Dify、腳本）

n8n 的 Execute Command、shell 腳本這類不能接 MCP 的工具，用 `smartsell` 命令列做同樣的事。它和 relay 用同一個中樞位址與權杖檔（也可以用環境變數 `SMARTSELL_HUB_URL`，加上 `SMARTSELL_TOKEN_FILE` 權杖檔或 `SMARTSELL_TOKEN` 權杖本身），呼叫的是同一組工具，規則也一樣：

```bash
export SMARTSELL_HUB_URL=https://<中樞> SMARTSELL_TOKEN_FILE=~/.smartsell/token
smartsell overview --json                                  # 機器、帳號（channel_id）、時區
smartsell upload ~/Movies/lure.mp4 --json                  # 也可以是 http(s) 連結；等到 ready 才結束
smartsell schedule --media <media_id> --channel <channel_id> --when '2026-12-01 09:00' --caption '新路亞實測 🎣' --tags fishing,lure --json
```

- 取得方式：`smartsell-mcp` 發布到 npm 之後用 `npx -y -p smartsell-mcp@latest smartsell …`（或 `npm i -g smartsell-mcp`）；在那之前，用中樞原始碼資料夾裡建好的 `packages/agent-relay/dist/smartsell.mjs`（`node smartsell.mjs …`，`pnpm hub:init` 與 `hub:update` 會一併建置）。
- `schedule` 一定要有你給的文案，或明確加上 `--no-caption`（不帶文字發出）；它不會替你補文案。
- `--json` 在 stdout 印一個固定格式的 JSON，訊息在 stderr。結束碼：0 成功、1 意外錯誤、2 參數錯誤、3 中樞拒絕（看 `error.code`）、4 需要你處理（等核准、要你按發布、結果不明、要重新登入）。
- 每個指令都有 `--help`；完整說明見 [packages/agent-relay/npm/README.md](../packages/agent-relay/npm/README.md)。

## 8. 每天怎麼用

### 8.1 直接交代 AI 助手

用平常說話的方式，講清楚**哪個影片、哪台機器的哪個帳號、什麼時候、文案**：

- 「把 ~/Movies/lure.mp4 明天早上 9:00 發到 Mac-B 的 X 和 Win-C 的 TikTok，文案：『新路亞實測 🎣』，加上 #fishing #lure。」
- 「TikTok 那則用 ~/Pictures/cover.png 當封面。」（只有 TikTok 能自訂封面；X 網頁版沒有影片封面，AI 助手會分開排 X。Worker 會把圖片置中裁成 9:16、1080×1920，不會拉伸。）
- 「明天 9 點那則改到 10:30。」／「TikTok 那則的文案改成『夜釣實測』。」／「取消週五的貼文。」
- 「今天有哪些貼文要我處理？」／「昨天發的貼文網址給我。」／「昨天那則 X 貼文現在有多少觀看和讚？」
- 「先暫停 Win-C 的所有發文。」

AI 助手會回報每則貼文的當地時間、機器、狀態，發出後附上網址。你沒給文案時，它會先問你要不要不帶文字直接發。

**文案長度：**X 一般帳號最多 280 加權字元（中文與表情符號算 2，網址算 23，約 140 個中文字）；TikTok 最多 2,200 字，標籤後面要空一格。太長時 SmartSell 不會幫你截斷，AI 助手會請你給短一點的版本，或為 X 與 TikTok 各寫一段，給你看過再排。你的 X 帳號有 Premium 的話，到帳號頁把「文字上限」改成 X Premium（25,000 字）。影片一律走 API 上傳（分段、校驗、可續傳），不會經過模型。

影片在網路上時，直接給連結也可以（「把 https://…/lure.mp4 明天 9 點發到 X」）：筆電上的 relay 先下載，再照同樣的方式上傳。中樞不會自己去抓網址。連結必須能直接下載到影片或圖片本身；回傳登入頁或錯誤頁時，AI 助手會告訴你。

### 8.2 今日頁：今天要你處理什麼

![今日頁](images/web-today.png)

最上面的數字是今天的概況；**要你處理** 列出需要你的事，每一項都有直接處理的按鈕或連結：

| 標籤 | 意思 | 怎麼處理 |
|---|---|---|
| 核准 | 帳號設成「要我在網頁按核准」，這則在等你 | 按「核准／駁回」。過了期限沒核准的貼文不會發出。 |
| 帳號設定 | 就緒清單還沒完成，貼文排不進去 | 按「開啟帳號設定」補完。補完後被擋下的貼文會自動重新送出。 |
| 要你處理 | 這則被擋下（例如沒登入、遇到驗證碼、TikTok 預設沒設） | 照說明處理；需要到那台電腦時，Worker App 的任務會有「開啟該 Chrome 處理」。 |
| 結果不明 | 按了發布（或「存草稿」），但讀不回結果 | 見 8.4。 |
| 存成草稿 | 這個 TikTok 帳號用「存成平台草稿」，草稿已存好，還沒有發出 | 到那台電腦的 TikTok Studio 草稿匣檢查、自己發出，再按「貼上網址」。 |
| 沒有發出 | 機器離線或晚到超過遲到上限 | 請 AI 助手改期，或在貼文頁「改到…」。 |

**接下來 48 小時** 列出即將發出的貼文與它們的狀態；**機器** 與 **最近發出** 在頁面下方。

### 8.3 貼文頁：核准、改期、取消

從今日、日曆、機器或帳號頁點進任何一則貼文：

![貼文頁](images/web-post.png)

- **核准／駁回**：只有你能按，AI 助手不能代做。
- **改到…**：改時間；**取消這則**：不發了。
- 沒有同意代按發布的帳號，貼文頁會寫「明天 09:00–09:30 要你在 Mac-B 按『發布』」：到點時到那台電腦，Worker 已經準備好，你看過內容後自己按「發布」。
- 用「存成平台草稿」的帳號，貼文頁會寫「09:00–09:30 會在 Mac-B 的 TikTok Studio 存成草稿，之後由你自己發出」；存好後狀態是 **已存成草稿，等你發出**，貼文頁有「貼上網址（確認已發出）」。
- **平台顯示：…**：Worker 停下來時，如果平台在畫面上跳出了自己的訊息（提示框、對話框、欄位旁的紅字），貼文頁與今日頁會在說明下面列出「平台顯示：「…」」（最多 300 字）。那是平台的原文，只是讓你知道平台說了什麼；SmartSell 不會照它做任何事，也不會因此重試。
- **自訂封面**（只有 TikTok）：貼文頁的「自訂封面」寫出用的是哪張圖。Worker 設不上封面時會停在「發布」前（「封面沒設好」），這則還沒有發出：按 **恢復** 再試一次，或按 **不用封面繼續**（TikTok 會用影片的畫面當封面）。沒有你的選擇，Worker 不會自己省略封面。

### 8.4 結果不明時

Worker 按了發布，但沒讀回貼文網址（網路中斷、平台變慢），貼文會標成 **結果不明**。SmartSell **絕不自動重發**，以免重複貼文。請到平台上看一眼：

- 有發出：在貼文頁按 **貼上網址（確認已發出）**，貼上那則貼文的網址。
- 沒發出：按 **確認沒發出**，之後可以改期重發。

「存成平台草稿」的帳號按了「存草稿」卻沒看到 TikTok 確認（或 TikTok 說存草稿失敗）時，也是 **結果不明**，SmartSell 不會再存一次。到 TikTok Studio 的草稿匣看：草稿在，就自己發出後貼上網址；沒有，就按「確認沒發出」後改期。

### 8.5 日曆

![日曆](images/web-calendar.png)

月、週、列表三種檢視。上方會告訴你接下來要發什麼、這段期間有幾則要你處理（「到今日處理」直接跳到今日頁）。

### 8.6 暫停

| 範圍 | 在哪裡 | 說明 |
|---|---|---|
| 一個帳號 | 帳號頁 **暫停 → 暫停這個帳號** | |
| 一台機器 | 機器頁 **暫停這台機器** | 這台機器上所有帳號都不會發文。 |
| 全部 | **設定 → 緊急暫停發布** | 可以選擇是否同時取消已排程的貼文。 |
| 立刻停手 | 那台電腦的 Worker App 右上角 **緊急停止** | 只影響這台電腦，按「解除緊急停止」恢復。 |

AI 助手也能暫停（例如你說「先暫停 Win-C」），但**恢復只能由你在網頁做**。暫停期間排的貼文，恢復後照常發出。

### 8.7 通知

要你處理的事（驗證碼、登入過期、要你按發布、沒有發出、結果不明）會送到：

- 網頁右上角的鈴鐺；
- 筆電的 SmartSell App（筆電模式）；
- **手機推播**（建議設定）：在 **開始設定 → 通知**，或 **設定 → 推播設定**，加入 ntfy、Bark 或 Telegram，按「傳一則測試」。推播只含機器、帳號、時間與一句說明，不含文案與媒體。手機也要加入 tailnet，通知裡的連結才打得開。

### 8.8 實機檢查：一次試跑所有帳號（`pnpm live-check`）

更新 SmartSell 之後、平台改版之後，或 AI 助手改了發文流程、請你「跑一次實機檢查」時，用這個命令在每個帳號自己的機器上各試跑一次，並留下證據。**它從不按「發布」**：每個帳號都走到「發布」前停下，捨棄草稿。

**在中樞那台電腦**（或任何有 SmartSell 原始碼、已加入 tailnet 的電腦）：

```bash
cd ~/smartsell
pnpm live-check -- --hub https://hub.tail1234.ts.net --user <你的使用者名稱>
```

- 密碼會在終端機詢問，輸入時不會顯示。用的是你登入網頁的同一組帳號密碼：試跑只有你本人能開始，AI 助手的連線做不到。開了兩步驟登入時，它會再問驗證碼。結束時會自動登出。
- **不要把密碼交給 AI 助手。**AI 助手需要實機檢查時，會請你自己執行這個命令，再把報告給它看。
- 只檢查部分帳號：`--channel x`、`--channel tiktok`、`--channel @帳號名稱` 或帳號 ID，可以重複。最多等 20 分鐘，`--timeout-min` 可以改。

它會依序：

1. **先略過不能試跑的帳號**並寫明原因：沒綁機器、機器離線或暫停、沒登入（或登入狀態不明）、發布暫停、就緒清單沒做完。
2. **其餘帳號各試跑一次**，文案是 `SS-LIVE-<執行編號> SmartSell 試跑（不會發出）`。這個標記只出現在撰寫視窗裡，草稿捨棄後就不見了，平台上不會出現。
3. **等結果並收集證據**：Worker 拍的截圖（發布前、捨棄草稿後、停下時）、每一步找到的是主要還是後備選擇器、打完字後讀回的文案、影片有沒有上傳完、草稿有沒有真的捨棄。
4. **寫報告**到 `live-check/<執行編號>/`：`report.md`（給你看）、`report.json`（給程式與 AI 助手讀）、每個帳號一個截圖資料夾。

**怎麼看報告**：`report.md` 最上面是總覽，每個帳號一列；下面每個帳號有「要怎麼做」與每一步的表格。

| 結果 | 意思 | 怎麼做 |
|---|---|---|
| ✅ PASS_VERIFIED 通過（有證據） | 每一項都有證據：停在「發布」前、每一步都用主要選擇器、影片上傳完成、讀回的文案和送出的一樣、草稿已捨棄、截圖都拿到 | 不用做什麼 |
| ⚠️ NEEDS_ATTENTION 要你處理 | 驗證碼、登入過期、平台提示、Chrome 沒開、用了後備選擇器、沒能確認草稿已捨棄、截圖沒拿到 | 照該帳號下的「要怎麼做」處理，再執行一次 |
| ❌ FAIL 失敗 | SmartSell 沒能走完流程：頁面可能改版、文案打不進去、影片上傳失敗、等太久沒結果 | 把這個資料夾交給開發端；修好後 `pnpm hub:update`，再檢查一次 |
| ⏭️ SKIPPED 略過 | 沒有檢查，原因寫在旁邊 | 處理原因後再執行 |

命令的結束碼：**0** 每個檢查的帳號都通過；**1** 有帳號要你處理或失敗；**2** 設定有問題（網址、帳號密碼），或沒有任何帳號能檢查（全部略過不算通過）。

- 試跑停下時沒能捨棄草稿的帳號，報告會請你到那台電腦的 SmartSell Chrome 視窗把撰寫視窗關掉並選「捨棄」——**不要按「發布」**。
- `live-check/` 不會進 git。裡面沒有密碼或權杖，但截圖有帳號畫面，分享前先看過。

### 8.9 成效：已發貼文的公開數字

SmartSell 發出的貼文，Worker 會在發布後約 **1 小時、24 小時、3 天、7 天**（每次前後有些隨機的誤差）回到那則貼文的頁面，讀它的公開數字：

| 平台 | 讀哪些數字 |
|---|---|
| X | 觀看、讚、回覆、轉發、書籤 |
| TikTok | 讚、留言、收藏、分享；播放數只在頁面上有顯示時才讀（影片頁本身通常不顯示） |

- **在哪裡看**：貼文頁（和日曆裡打開的貼文）的「成效（公開數字）」區塊顯示最新數字、讀取時間與一條小趨勢線；今日頁「最近發出」每則多一行摘要。AI 助手可以用 `post_metrics` 讀同樣的數字與歷史。
- **現在讀取**：貼文頁的「現在讀取」（或請 AI 助手更新）會請那台機器馬上讀一次；每則每 15 分鐘最多一次，每個帳號每小時最多讀 3 次頁面。
- **數字的來源**：這些是貼文公開頁面上的數字，可能比平台上的數字慢；標「約」的是平台四捨五入後的數字（例如 1.2K、3.4萬）；頁面沒顯示的數字是「—」，不會當成 0。
- **怎麼讀**：在帳號綁定的那台機器、用跟發文同一個瀏覽器（你自己的 Chrome 或那個帳號的 SmartSell Chrome）開一個 SmartSell 分頁讀。**不會按任何東西**，也不讀留言內容或留言者的資料；讀取不截圖（貼文頁上會有別人的回覆）。
- **發文優先**：暫停發布（帳號、機器或全部）期間不讀；那台機器 45 分鐘內有貼文、或正在發布時也不讀，貼文需要瀏覽器時讀取會立刻讓開。
- **遇到登入或驗證碼**：讀取會停下並記錄（和發文一樣，帳號會顯示要重新登入），之後不再讀這個帳號，直到你在那台機器重新登入（帳號頁「重新登入」或「檢查登入」）。SmartSell 不會解驗證碼，也不會重試繞過。
- **關閉**：帳號頁的 **貼文成效** 取消勾選，就不再讀這個帳號的貼文（預設開啟）。

> **要知道的風險**：讀取成效是**以程式自動存取你自己的貼文**，在你自己的瀏覽器裡進行。發文的平台風險說明（README〈請先了解平台規則〉、帳號頁的自動化告知）在這裡同樣適用；**X 的規則限制自動化存取**，所以每個帳號都可以單獨關閉。

## 9. 遙控：讓 AI 助手操作網站或手機

沒有專用工具的工作（例如到電商後台改庫存、看訂單），可以讓 AI 助手在某台電腦上**看畫面、一步一步操作**。每台機器預設關閉，只有你能開。

**開啟（在網頁「機器」→ 點進那台機器 → 遙控）：**

1. 勾選 **允許操作這台機器的 Chrome**，在「允許的網站」每行填一個網域（例如 `seller.shopee.tw`；也包含它的子網域）。這台機器的 Worker 要用「你自己的 Chrome」。
2. 要操作 Android 手機時，勾選 **允許操作插在這台機器的 Android 手機**，在「允許的 App」每行填一個套件名稱（例如 `com.xingin.xhs`）。
3. 按 **儲存**。這台機器的 Worker 會在半分鐘內套用，App 裡會出現「遙控」卡片列出允許的範圍。

![機器頁的遙控設定](images/web-machine.png)

**然後直接交代 AI 助手**，例如：「到 Mac-B 的蝦皮賣家中心，把 Lure 7cm 的庫存改成 42，改完確認一下。」

規則：

- AI 助手只能在你列出的網站或 App 裡操作；連結或轉址離開範圍，Worker 會停下。
- 改任何東西之前，你沒有明確交代的，它要先問你。
- 遇到登入、驗證碼、二次驗證或付款畫面，它會停下來請你處理（手機上受保護的畫面截圖是黑的，Worker 會直接交還給你）。
- 隨時可以在機器頁取消勾選，或在 Worker 按「緊急停止」。

**Android 手機要準備：**

1. 在那台電腦安裝 adb：macOS `brew install android-platform-tools`；Windows `winget install Google.PlatformTools`。
2. 手機開啟「開發人員選項 → USB 偵錯」，用 USB 接上那台電腦，手機跳出「允許 USB 偵錯嗎？」時按「允許」（建議勾「一律允許」）。
3. adb 本身只能輸入英文、數字與符號。沒有做下面的設定時，需要輸入中文，AI 助手會請你在手機上自己打。

**讓 AI 助手在手機上輸入中文（選用，每台機器分開開啟）：**

1. 在手機安裝 **[ADBKeyboard](https://github.com/senzhk/ADBKeyBoard)**：這是第三方的開源輸入法（GPL-2.0 授權，SmartSell 不附帶、也不替你安裝）。從它的 [Releases](https://github.com/senzhk/ADBKeyBoard/releases) 下載 APK，在那台電腦執行 `adb install <下載的檔名>.apk`。
2. 不必自己切換鍵盤：SmartSell 需要時會透過 adb 啟用它。你也可以先在手機的「設定 → 語言與輸入 → 螢幕鍵盤」啟用。
3. 在網頁的機器頁 → 遙控，勾選 **允許暫時切換到 ADBKeyboard 輸入中文**（預設關閉），按 **儲存**。

之後 AI 助手要輸入中文或表情符號時，Worker 會記住你原本的鍵盤、把手機的鍵盤暫時切到 ADBKeyboard、輸入完立刻切回來（輸入失敗也會切回），再從畫面讀回欄位確認。切換的那幾秒，手機上看不到鍵盤是正常的。英文、數字一律照原本的方式輸入，不會切換鍵盤。

## 10. 更新

**中樞（在中樞那台電腦）：**

```bash
cd ~/smartsell && pnpm hub:update
```

它會先備份資料、更新原始碼、建置並檢查新版本，確認能啟動才換上；任何一步失敗都會自動回到更新前的版本。詳見 [中樞安裝與維護 第 6 節](hub-setup.md#6-更新pnpm-hubupdate在中樞上)。

**Worker：**中樞有新版安裝包時，每台電腦的 Worker App 會出現「SmartSell Worker x.y.z 可更新（發行簽章已驗證）」，在那台電腦前按 **更新**。有貼文正在發布時會等它結束。macOS 更新後若跳出鑰匙圈提示，按「永遠允許」。

## 11. 常見問題

| 狀況 | 原因 | 怎麼辦 |
|---|---|---|
| Worker 顯示「還沒連上你的 Chrome」 | 擴充功能沒裝，或 Chrome 沒開 | 照第 5 節安裝；確認 Chrome 開著。仍然不行就結束並重開 SmartSell Worker（啟動時會重新向 Chrome 登記）。 |
| 上傳影片失敗，Worker 提到「允許存取檔案網址」 | 擴充功能沒有檔案權限 | `chrome://extensions` → SmartSell Worker → 詳細資料 → 開啟「允許存取檔案網址」。 |
| 帳號顯示沒登入或登入過期 | 平台登出了 | 帳號頁或 Worker 按「重新登入」，到那台電腦的 Chrome 登入，再按「檢查登入」。 |
| 「Chrome 登入的是 @A，不是這個帳號」 | 那個 Chrome 登入了別的帳號 | 在那個 Chrome 切回正確的帳號；同平台的第二個帳號放在另一個 Chrome 設定檔。 |
| 遇到驗證碼或二次驗證 | 平台要求本人確認 | Worker 會停下並通知你，到那台電腦按 Worker 任務的「開啟該 Chrome 處理」，完成後它會繼續。SmartSell 不會自動解驗證碼。 |
| 機器頁顯示離線 | 電腦睡眠、關機、Tailscale 斷線，或鑰匙圈提示被拒絕 | 叫醒或開機；確認 Tailscale 已連線；macOS 打開 Worker，鑰匙圈提示按「永遠允許」。 |
| 貼文「沒有發出」 | 機器離線或晚到超過遲到上限 | SmartSell 不會在你不知情時補發。請 AI 助手改期，或在貼文頁「改到…」。 |
| 貼文「結果不明」 | 按了發布但讀不回結果 | 見 8.4：貼上網址，或確認沒發出。 |
| 按了 Chrome 頂端的「取消」 | 中斷了 Worker 的操作 | 那一則會停下並通知你，不會自動重發；要繼續在貼文頁按「恢復」，或請 AI 助手改期。 |
| 貼文停在「封面沒設好」 | TikTok 的封面編輯器沒有接受這張圖（太小、格式不對），或頁面改版 | 看貼文頁的「平台顯示：…」；換一張 JPEG／PNG 請 AI 助手改封面，或按「恢復」再試、「不用封面繼續」。 |
| 時間軸寫「Worker 版本太舊，不支援這則的自訂封面」 | 那台電腦的 SmartSell Worker 是舊版 | 在那台電腦更新 Worker（第 10 節）；舊版不會領取帶封面的貼文，以免默默不設封面就發出。 |
| X 帳號選不到「存成平台草稿」 | X 網頁版的草稿不一定保留影片或圖片 | 目前只有 TikTok 有草稿模式；X 請選「Worker 代發」或「我自己按」。 |
| AI 助手說找不到 SmartSell 工具 | MCP 設定改了但助手沒重開 | 完整結束 AI 助手再開；Codex／Claude Code 可以用 `codex mcp list`／`claude mcp list` 確認有 smartsell。 |
| AI 助手說「這台機器沒有開啟遙控」 | 遙控預設關閉 | 在網頁的機器頁開啟並列出允許的網站或 App（第 9 節）。 |
| 手機遙控說找不到 adb | 那台電腦沒有 Android platform-tools | 照第 9 節安裝 adb，裝好後重試即可。 |
| 手機遙控說手機未授權 | 手機沒按「允許 USB 偵錯」 | 拔掉重插，在手機上按「允許」。 |
| AI 助手說手機不能輸入中文 | 機器頁沒有勾選「允許暫時切換到 ADBKeyboard 輸入中文」 | 照第 9 節安裝 ADBKeyboard 並勾選；或那段文字由你在手機上打。英文、數字照常可以輸入。 |
| AI 助手說手機沒有安裝 ADBKeyboard | 勾選了，但手機上沒有這個 App | 照第 9 節下載 APK，用 `adb install` 裝到手機，再請它重試。 |
| 手機切換到 ADBKeyboard 失敗 | 小米、OPPO、vivo 等手機要另外允許 adb 改設定 | 在手機的「開發人員選項」開啟「USB 偵錯（安全性設定）」之類的選項，或先在鍵盤設定啟用 ADBKeyboard。 |
| 手機的鍵盤沒有按鍵（停在 ADBKeyboard） | Worker 切回原本的鍵盤時失敗（AI 助手會告訴你） | 到手機的「設定 → 語言與輸入 → 螢幕鍵盤」選回你的鍵盤。 |
| 更新後 Worker 一直離線（macOS） | 鑰匙圈提示被拒絕 | 到那台電腦打開 Worker，提示出現時按「永遠允許」。 |
| 貼文頁的成效寫「上次讀取遇到登入或驗證頁面」 | 那個帳號在那台機器的瀏覽器登出了，或平台要求驗證 | 帳號頁按「重新登入」，在那台機器登入或完成驗證；之後成效會自動繼續讀。 |
| 貼文頁的成效一直「還沒讀過」 | 機器離線或在忙著發文、發布暫停中，或那台機器的 Worker 版本太舊 | 確認機器在線、沒有暫停；更新 Worker（第 10 節）。也可以按「現在讀取」。 |
| 中樞網址打不開 | 這台裝置不在 tailnet，或中樞沒在執行 | 確認 Tailscale 已連線；在中樞執行 `pnpm hub:doctor`，照輸出處理。 |
| 複製登入顯示「平台沒有接受」 | X／TikTok 不接受複製過去的登入 | 到目標機器的 Chrome 自己登入一次，再按「檢查登入」（第 6 節）。 |
| 複製登入一直停在「等待你在來源機器確認」 | 來源機器的 Worker 對話框或 Chrome 頁面還沒按 | 到那台電腦按「複製」，再在 SmartSell 開的 Chrome 分頁按「從這個 Chrome 複製」；10 分鐘內沒完成就要重新開始。 |
| 複製登入說「來源機器的 Chrome 裡沒有這個平台的登入 Cookie」 | 選錯了機器，或那台的 Chrome 設定檔沒登入 | 選真的登入了這個帳號的機器；有多個 Chrome 設定檔時，在登入的那一個按。 |
| 代理「測試連線」失敗 | 代理位址、帳號密碼不對，或代理擋了 X／TikTok | 照畫面上的說明修正；說「憑證不受信任」時，公司的代理在檢查加密流量，請洽代理的管理者（SmartSell 不會略過憑證檢查）。 |
| 開了代理後，我自己的 Chrome 開 x.com 也走代理 | 「你自己的 Chrome」模式下代理套用在整個 Chrome 的 X、TikTok 網站 | 這是預期的；不要的話在機器頁關閉代理，設定會從 Chrome 移除。 |

回報問題時請附：網頁貼文頁的網址與時間軸截圖、Worker App 的畫面、中樞的 `pnpm hub:doctor` 輸出。**不要附** `hub.env`、權杖檔或任何密碼。安全問題請照 [SECURITY.md](../SECURITY.md) 私下回報。

## 12. 安全與隱私

- **資料都在你自己的中樞**：排程、文案、影片、帳號設定只存在中樞那台電腦，不經過 SmartSell 的伺服器（沒有這種伺服器）。
- **只在 tailnet 內**：不要對中樞開 Tailscale Funnel；中樞偵測到 Funnel 時會警告。
- **帳號密碼不交給 SmartSell**：登入一律由你在 Chrome 裡完成，SmartSell 不保存平台密碼。
- **AI 助手的權限**：每個 Agent 連線有自己的權杖，可以在 Agent 頁撤銷；核准、風險、恢復、遙控開關只有人能做。
- **SmartSell 不做的事**：不偽造瀏覽器指紋、不改 `navigator.webdriver`、不規避平台偵測、不解驗證碼、不批量註冊或養帳號。
- **讀成效**：只讀自己貼文頁面上的數字，不讀留言者的資料；這是以程式自動存取你自己的貼文，可以在帳號頁逐帳號關閉（8.9 節）。
- 更新有發行簽章：Worker 只安裝簽章驗證通過的版本。
- **複製登入**只在你開始並在來源機器確認後進行，資料端對端加密給目標機器，中樞只轉交看不懂的密文；只複製平台自己網域的 Cookie。
- **代理密碼**只存在那台電腦，網頁只能設定、看不到；代理只用在 X、TikTok 的網站。

## 13. 目前的限制

- **發文平台**：X 與 TikTok 的影片貼文。其他平台還沒有。
- **成效**：只有 SmartSell 發出的貼文、從貼文公開頁面讀到的數字（8.9 節）；粉絲數、不是 SmartSell 發的貼文、留言內容都不讀。成效的選擇器還沒在真實網站驗證，第一次使用請照主人驗收檢查表第 15 步確認。
- **瀏覽器**：Google Chrome（建議用你自己的 Chrome；也可以每個帳號一個獨立 Chrome 設定檔）。
- **手機**：只有遙控（Android，透過 adb）；輸入中文要你在手機安裝 ADBKeyboard 並在機器頁開啟（第 9 節），否則只能輸入英數。排程發到手機 App、iPhone 都還沒有。
- **安裝包**：沒有 Apple Developer ID 與 Windows 程式碼簽章，第一次打開時系統會提醒（照第 4 節處理）。
- **部署**：每個人或每個團隊自己架一台中樞；沒有雲端代管版本。
- **平台改版**：X 或 TikTok 改版時，試跑可能停在「頁面可能改版」。更新 SmartSell（`pnpm hub:update`）後 Worker 會在下一次心跳拿到新的頁面設定，不必重裝；之後用 `pnpm live-check`（8.8）確認每個帳號都通過。
- **草稿模式、自訂封面、「平台顯示」還沒在真實帳號上驗證過**：它們用到的頁面元素是依公開資料推測的，第一次使用前請照 [主人實機驗收檢查表](restructure/phase1-owner-checklist.md) 第 16 步試一次。有公開資料指出 TikTok 可能在伺服器端丟掉網頁上傳的封面，SmartSell 從頁面看不出來；第一則帶封面的貼文請到 TikTok 上確認封面對不對。
- **草稿模式與封面只有 TikTok**：X 網頁版沒有影片封面，草稿也不一定保留媒體。

## 14. 附錄：在專案安裝 Agent Skills

Worker 安裝包附有三份 Skills，讓 AI 助手在你的營運專案裡更熟悉 SmartSell：`smartsell-video-publish`（上傳、排程、查回）、`smartsell-data-collection`（帳號狀態與 SmartSell 的貼文）、`smartsell-product-listing`（說明第 1 階段不管理商品與店鋪）。在 SmartSell 原始碼根目錄執行：

```sh
pnpm --filter @smartsell/connector-desktop build
node apps/connector-desktop/dist/smartsell-install-skills.mjs /path/to/your-project
```

會裝到該專案的 `.claude/skills/` 與 `.agents/skills/`；同名的既有 Skills 會保留。

**WorkBuddy：**同樣的內容也打包成 WorkBuddy 開放平台的連接器、Skill 與專家（`integrations/workbuddy/`，用 `node scripts/pack-workbuddy.mjs --author-email <發布者信箱>` 產生 `build/workbuddy/*.zip`），由發布者上傳到開放平台審核。說明見 [integrations/workbuddy/README.md](../integrations/workbuddy/README.md)。已安裝 Worker 的人也可以直接執行安裝包內的 `resources/app.asar.unpacked/dist/smartsell-install-skills.mjs`（macOS 在 `.app/Contents/Resources`）。
