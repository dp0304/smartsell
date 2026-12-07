# SmartSell 第 1 階段：主人實機驗收檢查表

依據：`docs/restructure/phase1-design.md` §10.4（十二步驟）、§10.3（真實模型測試）、§11.3（M1、M5），以及各工作流留給實機的項目（`docs/restructure/requests/closure-L-server.md`、`closure-L-worker.md`、`S9.md`）。安裝細節與每一種錯誤訊息的處理，另見 `docs/hub-setup.md`（本表直接引用它的章節，不重複）。

這份檢查表給你在真實機器、真實帳號上照著做。每一步都寫明：**在哪台機器**、**要打的命令**（macOS 與 Windows 分開）、**成功的樣子**、**失敗時怎麼辦**、**網頁上看哪裡**。命令都可以直接複製；`<尖括號>` 的部分換成你自己的值。

## 開始之前

**機器與名稱**（與設計文件一致，Codex 會用這些名字找機器）：

| 角色 | 本表的名字 | 用途 |
|---|---|---|
| 中樞 | `hub` | 常開的家用機器（macOS 或 Windows），跑 SmartSell 中樞與網頁 |
| 筆電 | 你的筆電 | 跑 Codex（或 Claude Code）與 SmartSell App（筆電模式），不發文 |
| 手機 | 你的手機 | 收推播 |
| 發文機器 1 | `Mac-B` | 用 X 帳號發文 |
| 發文機器 2 | `Win-C` | 用 TikTok 帳號發文 |

**先準備好：**

- 一個 Tailscale 帳號（tailnet）。所有機器與手機都登入同一個 tailnet。
- 中樞與要建置安裝包的機器上：Node.js 24、git、ffmpeg（安裝命令見 `docs/hub-setup.md` 第 1 節的表）。
- X 與 TikTok 的帳號，以及它們的密碼與二次驗證裝置（登入一律由你自己在 SmartSell 開出的 Chrome 視窗完成）。
- Google Chrome 裝在 Mac-B 與 Win-C 上（Worker 只用原版 Chrome）。

**網頁的位置（之後一直會用到）：**中樞網址 `https://<中樞機器名>.<tailnet>.ts.net`，登入後左側導覽為「今日、日曆、機器、帳號、Agent、設定、開始設定」。貼文頁在 `…/app/<工作區>/posts/<貼文 ID>`，從今日、日曆、機器、帳號頁都點得到。

**紀錄：**每做完一步，在文末的「驗收紀錄」表填日期與結果。遇到失敗，照該步的「失敗時」處理；仍然不行，收集「出問題時要附的資料」一節列的東西交給開發端。

---

## 第 1 步：中樞

**在哪台機器：**中樞（`hub`）。

### 1.1 安裝

macOS（終端機）：

```bash
git clone https://github.com/dp0304/smartsell.git ~/smartsell
cd ~/smartsell
bash scripts/install-hub.sh --check-only     # 只檢查前置軟體，不做任何變更
bash scripts/install-hub.sh                  # 依序執行 hub:init、建置、安裝服務
```

Windows（系統管理員 PowerShell）：

```powershell
git clone https://github.com/dp0304/smartsell.git $HOME\smartsell
cd $HOME\smartsell
powershell -ExecutionPolicy Bypass -File scripts\install-hub.ps1 -CheckOnly
powershell -ExecutionPolicy Bypass -File scripts\install-hub.ps1 -Mode boot   # 開機就執行，不必有人登入（建議）
```

安裝過程會問：是否執行 `pnpm worker:release`（建置 macOS 的 Worker 安裝包，選「是」）、是否安裝為服務（選「是」）。macOS 會以 `fdesetup status` 偵測 FileVault 並請你在三種做法中選一種（`docs/hub-setup.md` 第 3 節）：

- 關閉 FileVault 並開啟自動登入，或用 `--mode daemon`（無人登入也執行，需要 `tailscaled` 以系統服務執行）；
- 保持 FileVault，接受斷電後要到場輸入密碼（加 UPS；計畫內重開機用 `sudo fdesetup authrestart`）；
- 改用 Windows 中樞。

**成功的樣子：**最後印出

```
[10/10] 在已加入 tailnet 的瀏覽器開啟下面的網址，建立擁有者帳號（建立後這個網址就會失效）：
https://<中樞機器名>.<tailnet>.ts.net/setup#setup-token=<64 位十六進位>
```

以及「中樞服務已安裝（agent）並在執行中。」（Windows 為 boot 或 logon）。

**失敗時：**照印出的「下一步」做後重跑同一個命令（安裝腳本可以重跑）；每一種訊息的處理見 `docs/hub-setup.md` 第 1、2 節的表。

### 1.2 Tailscale 管理後台（只做一次）

在瀏覽器開啟 Tailscale 管理後台：

1. **DNS** → 啟用 **MagicDNS** 與 **HTTPS Certificates**。
2. **Machines** → 對中樞選 **Disable key expiry**（之後每加一台 Worker 也要做）。
3. 中樞的機器名稱若含個人資訊（例如姓名），先改成中性的名字（例如 `hub`）再重跑 `pnpm hub:init`：這個名字會寫進公開的憑證透明度紀錄。

### 1.3 真實的 `tailscale serve`（M1）

開發機上只用假的 Tailscale CLI 測過，這一項只能在你的中樞上驗。

macOS：

```bash
/Applications/Tailscale.app/Contents/MacOS/Tailscale serve status
```

Windows：

```powershell
& "$env:ProgramFiles\Tailscale\tailscale.exe" serve status
```

**成功的樣子：**有一行 `https://<中樞機器名>.<tailnet>.ts.net (tailnet only)`，底下是 `|-- / proxy http://127.0.0.1:3401`。

**失敗時：**沒有這一行 → 重跑 `pnpm hub:init`（它會執行 `tailscale serve --bg --https=443 http://127.0.0.1:3401`）；出現 Funnel 或「(Funnel on)」→ 在管理後台關掉 Funnel，中樞只給 tailnet 內使用。

### 1.4 健檢

```bash
cd ~/smartsell && pnpm hub:doctor
```

**成功的樣子：**最後一行「有 0 個錯誤」。警告可以先記下：FileVault、睡眠、沒有 win-x64 安裝包（第 3 步建置後就會消失）、節點金鑰到期（照 1.2 關閉）。

**失敗時：**每一行錯誤都附了下一步命令，照做後再跑一次 `pnpm hub:doctor`。

### 1.5 從筆電開啟

筆電加入 tailnet（第 2 步的 2.1）之後，在筆電的瀏覽器開啟 1.1 印出的 `https://…/setup#setup-token=…`，建立擁有者帳號，精靈中時區選 `Asia/Shanghai`（或你的時區）。之後打開 `https://<中樞機器名>.<tailnet>.ts.net` 應看到登入頁，登入後是「今日」。

筆電終端機也可以檢查：

```bash
curl -fsS https://<中樞機器名>.<tailnet>.ts.net/readyz && echo OK
```

**失敗時：**`Could not resolve host` → 筆電沒登入 tailnet 或 MagicDNS 沒開；憑證錯誤 → 管理後台的 HTTPS Certificates 沒開；`/setup` 回 409 → 擁有者已建立過，直接到首頁登入。

### 1.6 重開機自動啟動（M1：launchd／排程工作）

macOS：

```bash
sudo shutdown -r now
# 重開機後（agent 模式要先登入；daemon 模式不用）：
cd ~/smartsell && pnpm hub:service status
curl -fsS http://127.0.0.1:3401/readyz && echo OK
launchctl print gui/$(id -u)/com.smartsell.hub | head -20        # agent 模式
sudo launchctl print system/com.smartsell.hub | head -20         # daemon 模式
```

Windows（系統管理員 PowerShell）：

```powershell
Restart-Computer
# 重開機後：
cd $HOME\smartsell; pnpm hub:service status
schtasks /Query /TN "SmartSell Hub" /V /FO LIST
(Invoke-WebRequest http://127.0.0.1:3401/readyz -UseBasicParsing).StatusCode    # 200
```

**成功的樣子：**`hub:service status` 顯示已安裝並在執行；`/readyz` 回 200；從筆電開得了網頁。

**失敗時：**看中樞資料夾的 `status.json`（macOS `~/Library/Application Support/SmartSell Hub/status.json`，Windows `%LOCALAPPDATA%\SmartSell Hub\status.json`）：`config_error` 依訊息修正後 `pnpm hub:service install`；macOS 開機停在 FileVault 解鎖畫面 → 照 1.1 的 FileVault 選擇處理；Windows boot 模式建立工作時要求的 Windows 密碼要你自己輸入。

---

## 第 2 步：筆電與手機

### 2.1 Tailscale

**在哪台機器：**筆電、手機。安裝 Tailscale（macOS：App Store；Windows：`winget install --id Tailscale.Tailscale -e`；手機：App Store／Google Play），登入同一個 tailnet。

**成功的樣子：**手機瀏覽器開得了 `https://<中樞機器名>.<tailnet>.ts.net`。

### 2.2 手機推播

**在哪裡：**網頁「設定 → 通知」（`…/app/<工作區>/settings/notifications`）。

1. 選一種管道：ntfy、Bark 或 Telegram，填入對應設定（不要用 `https://ntfy.sh/` 上容易猜到的 topic；用自己的 ntfy 伺服器或長而隨機的 topic）。
2. 手機安裝對應的 App 並訂閱。
3. 按「傳一則測試」。

**成功的樣子：**手機幾秒內收到測試推播；頁面顯示最後一次測試的結果為成功。

**失敗時：**頁面顯示的錯誤照做（網址、token）；`ALERT_SECRET_UNAVAILABLE` → 中樞沒有 `APP_SECRET`，重跑 `pnpm hub:init` 後重啟中樞。

### 2.3 筆電的 SmartSell App 與 Codex

**在哪台機器：**筆電。

1. 在網頁「開始設定 → 下載 SmartSell Worker」下載對應安裝包（Apple silicon 選 mac-arm64、Intel Mac 選 mac-x64、Windows 選 win-x64）。
2. macOS：把 App 拖進「應用程式」，在 Finder 對 **SmartSell Worker** 按右鍵 →「打開」（未簽章，Gatekeeper 第一次會擋）。Windows：SmartScreen 出現時按「其他資訊」→「仍要執行」。
3. 首次開啟選 **「這台是我的筆電（只連 AI 助手，不發文）」**，貼上中樞位址。
4. 按 **「連接 Codex」**（用 Claude Code 就按「連接 Claude Code」）。瀏覽器會開中樞的授權頁，登入後同意。App 會在 `~/.codex/config.toml` 寫入標記過的 `[mcp_servers.smartsell]` 區塊，寫入前先備份成 `config.toml.smartsell-backup-<時間>`（E12），畫面上會顯示備份路徑。
5. 重新啟動 Codex。

**成功的樣子：**在 Codex 輸入「用 SmartSell 看一下我的機器」，Codex 呼叫 `smartsell_overview` 並列出機器（此時還沒有機器也沒關係，有回應就代表連線成功）。網頁「Agent」頁看得到這台筆電的連線。

**失敗時：**Codex 說找不到 smartsell → 確認已重新啟動 Codex，並檢查 `~/.codex/config.toml` 有 `# >>> smartsell` 區塊；`UNAUTHENTICATED` → 在 App 重新按「連接 Codex」（舊連線會自動撤銷，E13）；Windows 筆電沒有 Node → `winget install OpenJS.NodeJS.LTS` 後重新連接（Windows 用 Node 執行 relay）。

---

## 第 3 步：配對 Mac-B 與 Win-C

### 3.1 Tailscale（兩台都做）

安裝 Tailscale、登入同一個 tailnet，**不要設定 exit node**，到管理後台對這兩台選 **Disable key expiry**。

### 3.2 Windows 安裝包：在 Win-C 建置一次（M1）

開發機是 macOS，Windows 安裝包（NSIS）只能在 Windows 上建置，所以這一步只能由你在 Win-C 做。完整步驟在 `docs/hub-setup.md` 第 4a 節，摘要：

```powershell
winget install --id Git.Git -e
winget install --id OpenJS.NodeJS -e --version 24.*
# 重新開啟 PowerShell
corepack enable
git clone https://github.com/dp0304/smartsell.git $HOME\smartsell
cd $HOME\smartsell
pnpm install --frozen-lockfile
pnpm worker:release --win
```

**釘選的 Electron（E16）：**安裝包一律用 `apps/connector-desktop/package.json` 釘選的 Electron **45.4.1**。第一次建置若出現 `Pinned Electron runtime is missing`，在這台建置機上執行一次（會下載 Electron 45.4.1）：

```powershell
cd $HOME\smartsell\apps\connector-desktop
node node_modules/electron/install.js
Get-Content node_modules\electron\dist\version     # 應為 45.4.1
cd $HOME\smartsell; pnpm worker:release --win
```

macOS 的建置機（通常就是中樞）同樣適用：`cd ~/smartsell/apps/connector-desktop && node node_modules/electron/install.js && cat node_modules/electron/dist/version`。**不要**加 `--allow-electron-version`：那只給開發端離線的本機驗證，做出來的不是釘選版本。

**成功的樣子：**`dist\worker-release\` 有 `SmartSell-Worker-<版本>-win-x64.exe` 與 `latest-win-x64.json`。把兩個檔案放進中樞的 `<中樞資料夾>\worker-downloads\`（例如 `tailscale file cp dist\worker-release\* <中樞機器名>:`，再在中樞搬進該資料夾），然後在中樞跑 `pnpm hub:doctor`，不再出現「沒有 win-x64 的 Worker 安裝包」。

**失敗時：**`Electron … differs from the pinned …` → 照上面重新下載釘選版本；下載失敗 → 檢查網路後重跑；SmartScreen 沒有「仍要執行」→ 公司管理的電腦可能禁止未簽章程式，改用個人電腦。

### 3.3 安裝與配對（兩台都做）

1. 在那台機器的瀏覽器開中樞網頁「開始設定 → 下載 SmartSell Worker」，下載並安裝：
   - Mac-B：拖進「應用程式」，對 SmartSell Worker 按右鍵 →「打開」→「打開」（Gatekeeper，M1）。
   - Win-C：執行安裝程式，SmartScreen 顯示「Windows 已保護您的電腦」時按「其他資訊」→「仍要執行」（SmartScreen，M1）。
2. 選 **「發文的機器（Worker）」**，勾選「這台機器是我的，或我有權管理它；同意把它配對到這個中樞。」
3. 貼上中樞位址，替機器命名：**Mac-B**、**Win-C**（Codex 用這個名字找機器），按「配對」。
4. 瀏覽器會開中樞的配對頁，登入後按「授權並返回桌面程式」。
5. 在 Worker App 的「進階」打開「登入電腦時自動啟動 SmartSell」。
6. macOS 第一次（以及每次更新後）若跳出鑰匙圈提示，**在那台機器前按「永遠允許」**（M1：鑰匙圈）。按「拒絕」的話 Worker 無法簽章，網頁上只會看到它離線。

**成功的樣子：**網頁「機器」頁兩台都顯示「在線」，App 版本與作業系統正確。

### 3.4 重開機後自動上線（M1）

Mac-B：`sudo shutdown -r now`；Win-C：`Restart-Computer`。重開機並登入（或自動登入）後**不要手動開 App**，等一分鐘。

**成功的樣子：**「機器」頁兩台在一分鐘內回到「在線」。

**失敗時：**沒有回來 → 那台機器的 Worker App「進階」確認自動啟動有開；macOS 若卡在鑰匙圈提示，到機器前按「永遠允許」；Windows 在「工作管理員 → 啟動應用程式」確認 SmartSell Worker 是「已啟用」。

### 3.5 機器頁的警告

點進「機器 → Mac-B」與「機器 → Win-C」，「設定與警告」區塊逐條照提示處理：

| 警告 | 處理 |
|---|---|
| 會睡眠（`sleep_enabled`） | macOS：`sudo pmset -c sleep 0 disksleep 0`，並保持接電源；Windows：電源計畫「接上電源時睡眠：永不」 |
| 沒有自動登入（`no_auto_login`） | macOS：「系統設定 → 使用者與群組 → 自動登入」（FileVault 開啟時無法設定，見 1.1）；Windows：`netplwiz` 取消「必須輸入使用者名稱和密碼」 |
| 時鐘偏差（`clock_skew`） | 開啟「自動設定日期與時間」 |
| App 版本過舊（`app_outdated`） | 在那台機器的 Worker 按「更新」（第 12 步） |

**成功的樣子：**兩台都顯示「設定沒有問題。」

---

## 第 4 步：登入帳號

**在哪台機器：**Mac-B（X）、Win-C（TikTok），之後在網頁設定。

### 4.0 用你自己的 Chrome（建議，兩台都做）

1. Worker App「用哪個 Chrome 發文」→ 按 **「改用我自己的 Chrome（建議）」**。
2. 在那台機器平常用的 Chrome 開 `chrome://extensions`，打開右上角「開發人員模式」→「載入未封裝項目」→ 選 App 顯示的資料夾（「文件／SmartSell Worker／chrome-extension」）。
3. 在 SmartSell Worker 擴充功能按「詳細資料」，開啟「允許存取檔案網址」。

**成功的樣子：**App 顯示「已連上你的 Chrome（Chrome 1xx）」，以及「檢查過：SmartSell 操作時，網頁看到的 navigator.webdriver 是 false」。若顯示 true，記錄在驗收紀錄並回報（代表這個 Chrome 是用除錯參數啟動的）。

**失敗時：**一直顯示「還沒連上你的 Chrome」→ 確認擴充功能已啟用、Chrome 開著，再結束並重開 Worker（啟動時會重新向 Chrome 登記）；Windows 上仍不行，把 Worker「日誌」交給開發端（Windows 的原生訊息轉接還沒在實機驗證過）。維持「每個帳號一個獨立的 Chrome」也可以完成後面所有步驟。

### 4.1 新增帳號與帳號頁設定

1. Mac-B 的 Worker App：平台選 **X** → 按 **「新增帳號」**。用你自己的 Chrome 時會在「SmartSell」視窗開啟 X，已經登入就直接偵測到；獨立 Chrome 模式會開一個新的 Chrome 視窗。沒登入就**你自己登入**（驗證碼與二次驗證都由你完成）。
2. App 偵測到帳號後問「偵測到 X @<你的帳號>，加入 SmartSell？」：看過上面的自動化告知後按 **「加入」**。
3. Win-C 的 Worker App：平台選 **TikTok**，同樣登入並加入。
4. 在各自 App 的帳號列按 **「檢查登入」**。
5. 網頁「帳號」→ 點進每個帳號，設定：
   - **核准**：選「Agent 說要發就直接發」（direct）。
   - **代按發布**：勾選「我了解並接受上述風險，允許 Worker 在這個帳號代按發布」，輸入帳號名稱確認，按「同意並允許代按發布」。（若顯示「還不知道這個帳號的名稱」，先按「檢查登入」。）
   - **TikTok 平台預設**：第一次真實發布前，隱私設為「只有我」。
   - **遲到上限**：保留預設 30 分鐘。

**成功的樣子：**帳號頁的登入狀態為「已登入」（verified）；就緒清單除了「試跑通過」都打勾（試跑在第 5 步）；Worker App 的帳號列沒有「到點時請你按發布」的提示（代按發布已同意）。

**失敗時：**檢查登入結果不是已登入 → 帳號頁按「重新登入」（會在那台機器開出這個帳號的 Chrome 登入視窗，到那台機器登入），或在 Worker App 按「重新登入」；顯示「登入的不是這個帳號」→ 在那個 Chrome 視窗切回正確帳號；`HANDLE_UNKNOWN` → 先「檢查登入」再確認風險。

---

## 第 5 步：試跑與選擇器校準（M1）

**在哪裡：**網頁「帳號 → X @…」與「帳號 → TikTok @…」。

1. 「試跑」區塊，媒體保留「內建測試影片」，按 **「試跑一次」**。Worker 會走到「發布」前停下並捨棄草稿，**不會發出**。
2. 等結果出現在「試跑紀錄」（幾分鐘內）。
3. 點開試跑結果看截圖（發布前那一張）；再到「機器 → Mac-B（或 Win-C）」看 **「最近一次試跑步驟」**（`driver_trace`）。

**成功的樣子：**試跑紀錄為「試跑通過」；截圖中文案框、影片與（TikTok）隱私設定都正確；`driver_trace` 每一步都用主要選擇器，沒有標「後備」（fallback）；X 與 TikTok 上都沒有新貼文或草稿。

**有步驟走到後備，或試跑停在 `driver_outdated`（頁面可能改版）時——選擇器校準：**

1. 把「最近一次試跑步驟」中標後備或失敗的步驟名稱（例如 `x.post_button`、`tt.uploaded`）與截圖交給開發端（S6），由他們更新 `apps/connector-desktop/src/drivers/selectors.json`。
2. 開發端推送後，在中樞：

   ```bash
   cd ~/smartsell && pnpm hub:update
   ```

   它會把新的 `selectors.json` 複製到 `<中樞資料夾>/driver-config/`。**不必重裝 Worker**：下一次心跳 Worker 就會套用。
3. 「機器」頁的「選擇器資料版本」變成新版本後，再試跑一次，直到通過。

**失敗時：**試跑停在 `login_expired`／`captcha` → 到那台機器的 SmartSell Chrome 視窗處理後再試跑；`DRY_RUN_IN_PROGRESS` → 等上一次結束；`MACHINE_BINDING_REQUIRED` → 帳號還沒綁機器，回第 4 步。

### 5.1 一次檢查所有帳號：`pnpm live-check`（E51）

**在哪台機器：**中樞（`~/smartsell`），或任何有 SmartSell 原始碼、已加入 tailnet 的電腦。

```bash
cd ~/smartsell && pnpm live-check -- --hub https://<中樞>.ts.net --user <你的使用者名稱>
echo $?
```

輸入你登入網頁的密碼（不會顯示；開了兩步驟登入時再輸入驗證碼）。它**從不按「發布」**：每個帳號各試跑一次，停在「發布」前並捨棄草稿。文案的標記 `SS-LIVE-<執行編號>` 只出現在撰寫視窗，草稿捨棄後就不見了。

**成功的樣子：**最後一行是「通過 2、要你處理 0、失敗 0、略過 0」，`echo $?` 印出 `0`；`live-check/<執行編號>/report.md` 每個帳號都是 `PASS_VERIFIED`，「文案讀回：一致」「草稿捨棄：已確認」，每個帳號的截圖資料夾有發布前（`before_submit`）與捨棄後（`after_discard`）兩張；X 與 TikTok 上都沒有新貼文或草稿。

**失敗時：**照 `report.md` 每個帳號的「要怎麼做」處理後再執行一次。`FAIL`，或 `NEEDS_ATTENTION` 標了後備選擇器（`fallback_selector`）→ 把整個 `live-check/<執行編號>/` 資料夾交給開發端，照上面的選擇器校準；`SKIPPED` → 原因寫在旁邊（沒登入、機器離線、沒綁機器…）；結束碼 `2` → 網址或帳號密碼不對，或所有帳號都被略過。報告說草稿沒有捨棄時，到那台機器的 SmartSell Chrome 視窗關掉撰寫視窗並選「捨棄」，**不要按「發布」**。

---

## 第 6 步：第一次真實發布（低風險）

**主人決定的低風險做法（§12.3 第 3 題）：**TikTok 隱私先設「只有我」；X 發一則可以刪除的測試貼文。兩個帳號都已完成風險確認、核准方式為 direct（第 4 步）。

**在哪台機器：**筆電的 Codex。準備一支短的測試影片（例如 `test.mp4`），在它所在的資料夾開 Codex，輸入：

```
把 test.mp4 現在發到 Mac-B 的 X 和 Win-C 的 TikTok，文案：「SmartSell 測試，稍後刪除」
```

**成功的樣子：**

- Codex 回覆兩則貼文的機器、時間、狀態與網址（`web_url`），MCP 呼叫不超過 6 次。
- **5 分鐘內**兩則都變成「已發布」，貼文頁有平台網址。
- 五個頁面一致且互相連結：「今日」的「最近發出（24 小時內）」、「機器 → Mac-B／Win-C」的紀錄、「帳號」頁的貼文列表、「日曆」上的事件、貼文頁；從貼文頁點得到機器、帳號與日曆。
- 手機收到「已發布」推播；筆電的 SmartSell App 也跳出通知。

做完後到 X 刪除測試貼文；TikTok 的「只有我」影片可保留或刪除。

**失敗時：**狀態停在「要你處理」→ 看貼文頁的說明（驗證碼、登入過期等，到那台機器處理後會自動繼續）；「結果不明」→ 到平台看是否已發出，在貼文頁按「貼上網址（確認已發出）」或「確認沒發出」，系統**不會**自動重發；Codex 回 `INVALID_ARGUMENTS` 或呼叫超過 6 次 → 把 Codex 的對話記錄交給開發端（這是 §10.3 要修的介面問題）。

---

## 第 7 步：完整情境與 Codex 真實模型測試（M5）

### 7.1 主人的原句

**在哪台機器：**筆電的 Codex。在放著 `video.mp4`（約 30 MB 以上的真實影片）的資料夾開 Codex，輸入主人的原句：

```
把 video.mp4 明天 9:00 發到 Mac-B 的 X 和 Win-C 的 TikTok
```

**成功的樣子：**Codex 先看總覽、上傳影片，然後**問一次**要不要不帶文字發布（它不會自己編文案）；你回覆（「不帶文字」或給文案）後，它以**一次** `post_schedule` 排好兩則，回報兩則的本地時間、機器、狀態（已排程）與網址。網頁「今日」的「接下來 48 小時」出現一組內容、兩則貼文。第二天 9:00 到點後確認兩台都準時發出（貼文頁時間軸的發出時間在 9:00 後一兩分鐘內），手機收到兩則「已發布」。

**失敗時：**Codex 讀檔、做 base64 或用 curl 傳檔 → 違反 §7.5，記下對話交給開發端；上傳很慢、回覆 `continues_in_background` → 讓筆電保持不睡眠直到上傳完成（App 會接手續傳）；到點沒發出 → 看貼文頁的狀態與時間軸。

### 7.2 Codex 真實模型測試（`scripts/real-model-check.mjs --client codex`，M5 必要關卡）

開發機上沒有 Codex CLI，所以這一關由你在筆電上跑並存檔。測試**不碰中樞、不碰真實帳號**：它在筆電上啟動自己的測試中樞、兩個無頭 Chrome Worker（Mac-B、Win-C）與模擬的 X／TikTok 頁面，用 30 MB 測試影片，讓 Codex 跑兩個固定提示詞各 5 次。

**前置（筆電，一次）：**

```bash
git clone https://github.com/dp0304/smartsell.git ~/smartsell-check     # 已有原始碼就用既有的
cd ~/smartsell-check
pnpm install --frozen-lockfile
brew install ffmpeg                       # 產生測試影片；Windows 筆電見下方說明
codex --version                           # 確認 Codex CLI 已安裝
codex login                               # 已登入過就跳過
```

也需要 Google Chrome（無頭 Worker 用）。relay 的 bundle 沒建置時，腳本會先自己建置（`packages/agent-relay/scripts/build.mjs`）。

**執行：**

```bash
cd ~/smartsell-check
pnpm real-model-check -- --client codex --parallel 2
# 指定 Codex 模型：加 --model <完整模型 ID>，或寫進 tests/real-model/config.json 的 CODEX_MODEL_ID
```

腳本做的事：每一次都用全新的測試中樞；為 Codex 建一個暫存的 `CODEX_HOME`，其 `config.toml` 只有 `smartsell` 這個 MCP 伺服器與非互動核准（`approval_policy = "never"`、`sandbox_mode = "read-only"`），**不改你自己的 `~/.codex/config.toml`**；你的 Codex 登入檔 `~/.codex/auth.json` 以符號連結帶進暫存目錄（不讀、不複製）；Codex 的工作目錄是只放著 `video.mp4` 的暫存資料夾。約 5–15 分鐘。

**成功的樣子：**最後印出摘要表與 `GATE PASSED`，結束碼 0；P1 與 P2 各自 5 次中至少 4 次通過。結果檔 `tests/real-model/results/<時間>-codex.json`（每次的呼叫序列、錯誤、輪數、模型、Codex 版本與摘要表）。**把這個檔案交給開發端存檔**（或 commit）；原始的事件記錄在 `$TMPDIR/smartsell-real-model/<時間>-codex/`。

每次通過的條件（§10.3）：MCP 呼叫 ≤ 6 次；`INVALID_ARGUMENTS` 與 `TOOL_UNAVAILABLE` 都是 0；沒有讀媒體內容或 base64；P1 不編造文案（要嘛問要不要不帶文字發布，要嘛不帶任何文字排程）；有排程時兩則都在明天 9:00（Asia/Shanghai，即 01:00Z）、帳號正確、狀態「已排程」、附上影片，P2 的文案完全等於「新路亞實測 🎣 #fishing #lure」，最後回覆有兩則貼文的網址。

**失敗時：**

| 訊息 | 處理 |
|---|---|
| `codex CLI not found` | 安裝 Codex CLI，或加 `--codex-bin <路徑>`；腳本不會假裝跑過 |
| `harness error`：auth、login、401 | `codex login` 後重跑 |
| Codex 回報 `config.toml` 的鍵不認得（例如 `default_tools_approval_mode`） | 更新 Codex CLI 後重跑；仍不行就把錯誤訊息交給開發端 |
| MCP 呼叫的狀態是 declined、或一直要求核准 | 把結果檔與事件記錄交給開發端（暫存設定已是非互動核准） |
| `GATE FAILED` | 不要重跑到過為止：把結果檔與 `$TMPDIR/smartsell-real-model/<時間>-codex/` 整個資料夾交給開發端，由他們修 MCP 介面後再跑 |
| `Google Chrome is not installed` | 安裝 Chrome，或設 `SMARTSELL_CHROME_PATH` |

Windows 筆電：這個測試的模擬環境目前只在 macOS（與 Linux）上驗證過；Windows 筆電請改在任一台 Mac 上（裝好 Codex CLI 並登入）執行。

想順便重跑 Claude Code 的版本：`pnpm real-model-check`（使用 `tests/real-model/config.json` 的 `REAL_MODEL_ID`）。開發機已跑過並存檔，見 `docs/restructure/requests/S8-RM.md`。

---

## 第 8 步：中樞停機

**目的：**中樞在 9:00 前後停機，兩台機器照樣準時發出，中樞恢復後補回報（§5.7）。

1. 用 Codex 排一則**至少 45 分鐘以後**的貼文（TikTok 先維持「只有我」），記下時間 T。這樣機器在中樞停機前已經領取並在 T − 30 分鐘做完準備。
2. 在 **T − 5 分鐘**停掉中樞服務（在中樞上）：

   macOS（agent 模式）：

   ```bash
   launchctl bootout gui/$(id -u)/com.smartsell.hub
   curl -fsS http://127.0.0.1:3401/readyz || echo "中樞已停止"
   ```

   macOS（daemon 模式）：`sudo launchctl bootout system/com.smartsell.hub`

   Windows（系統管理員 PowerShell）：

   ```powershell
   schtasks /Change /TN "SmartSell Hub" /DISABLE
   schtasks /End /TN "SmartSell Hub"
   ```

3. 在 **T + 10 分鐘**再啟動：

   macOS（agent 模式）：

   ```bash
   launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.smartsell.hub.plist
   curl -fsS http://127.0.0.1:3401/readyz && echo OK
   ```

   macOS（daemon 模式）：`sudo launchctl bootstrap system /Library/LaunchDaemons/com.smartsell.hub.plist`

   Windows：

   ```powershell
   schtasks /Change /TN "SmartSell Hub" /ENABLE
   schtasks /Run /TN "SmartSell Hub"
   ```

**成功的樣子：**平台上的貼文時間在 T 前後一分鐘內（停機期間也照發）；連不上中樞約 10 分鐘後，Mac-B 與 Win-C 的 Worker App 跳出「中樞連不上」的通知；中樞恢復後一兩分鐘內，貼文頁變成「已發布」，時間軸寫明是離線開跑；手機收到「已發布」。

**失敗時：**沒有發出 → 看貼文頁時間軸與 Worker App：機器在停機前沒領取（排程太近）、帳號或機器在停機前被暫停、代按發布被撤回（會停在發布前）都是預期中不發的情況；其他情況把中樞的 `logs/` 與那台機器的 Worker 記錄交給開發端。`bootstrap` 回「already loaded」→ 服務已在跑，用 `launchctl kickstart -k gui/$(id -u)/com.smartsell.hub`。

---

## 第 9 步：撤回代按發布

1. 網頁「帳號 → X @…」→ 代按發布 → **「撤回同意」**。
2. 用 Codex 排下一則 X 貼文（至少 45 分鐘以後），時間 T。

**成功的樣子：**Codex 的回覆說明要你在 Mac-B 按發布（`owner_action`）；手機在 T − 30 分鐘與 T 各收到一則「T 要你在 Mac-B 按發布」；到 T 時 Mac-B 的 SmartSell Chrome 已填好內容並**停在發布前**，不會自己按。你在 Mac-B 按「發布」後，貼文頁變成「已發布」。不想發就在貼文頁按「取消這則」，Mac-B 會捨棄草稿。

做完後回帳號頁重新「同意並允許代按發布」。

**失敗時：**到點自己發出了 → 立即在「設定」暫停發布並把貼文頁截圖交給開發端（這是安全問題）；沒收到提醒 → 檢查第 2.2 步的推播設定與「設定 → 通知」的偏好。

---

## 第 10 步：機器離線超過遲到上限

1. 用 Codex 排一則 TikTok 貼文（至少 60 分鐘以後），時間 T。
2. 在「機器 → Win-C」確認佇列裡有這則（已領取）。
3. 在 **T − 40 分鐘**把 Win-C 關機（`Stop-Computer`），到 **T + 40 分鐘**（超過 30 分鐘遲到上限）後再開機。

**成功的樣子：**TikTok 上**沒有**補發；手機收到「沒有發出」，內容寫明 Win-C 與 TikTok 帳號；「今日」出現「沒有發出（機器當時沒開）」的卡片與「改到…」按鈕。按「改到…」選新時間，會重新排程並只發一則。

**失敗時：**Win-C 開機後補發了 → 這是不該發生的，截圖貼文頁與 TikTok 交給開發端；貼文顯示「未回報」→ 中樞無法證明機器沒開跑（例如關機時間太接近 T），等 Win-C 上線後它會自己回報。

---

## 第 11 步：登入過期

1. Win-C 的 Worker App → TikTok 帳號 → 「開啟 Chrome」，在 TikTok 登出，關掉視窗。
2. 等 **30 分鐘以上**（30 分鐘內檢查過登入的帳號會略過領取後的預檢）。
3. 用 Codex 排一則 24 小時內的 TikTok 貼文。

**成功的樣子：**排程後幾分鐘內（Win-C 領取後的預檢）手機收到通知，**指名 Win-C 與 TikTok @你的帳號**，說登入已過期；帳號頁登入狀態為「需要重新登入」；「今日」有「登入」卡片。到 Win-C 重新登入（帳號頁「重新登入」會在 Win-C 開出登入視窗，或在 Worker App 按「重新登入」），這則在期限前自動繼續。

**失敗時：**到點前都沒有通知 → 看「機器 → Win-C」是否在線、佇列是否已領取；仍沒有就把貼文頁時間軸交給開發端。

---

## 第 12 步：Worker 更新

**前提：**有比目前更新的 Worker 版本（開發端發布新版、`apps/connector-desktop/package.json` 的 version 變大）。不要在中樞的原始碼裡手改版本號，那會讓 `pnpm hub:update` 的 `git pull --ff-only` 失敗。

1. 在中樞：

   ```bash
   cd ~/smartsell && pnpm hub:update
   pnpm worker:release      # 在中樞上預設寫進 <中樞資料夾>/worker-downloads（mac-arm64 與 mac-x64）
   pnpm hub:doctor          # 列出 worker-downloads 的平台與新版本
   ```

   （Windows 安裝包照第 3.2 步在 Win-C 重建並放進 `worker-downloads`。）
2. 等 Mac-B 的下一次心跳（約一分鐘）。

**成功的樣子：**Mac-B 的 Worker App 出現「SmartSell Worker <新版本> 可更新」；**在 Mac-B 前**按「更新」；更新後若跳出鑰匙圈提示，按「永遠允許」；App 重新啟動後自動上線，「機器」頁的 App 版本變成新版本。

**失敗時：**沒有出現「可更新」→ `pnpm hub:doctor` 確認新版本已列出；Intel Mac 需要 mac-x64 的安裝包；顯示「有貼文正在發布，結束後才能更新」→ 等那則結束；更新後一直離線 → 多半是鑰匙圈提示被拒絕，到機器前重新開 App 並按「永遠允許」。

---

## 第 13 步：遙控瀏覽器（選做，E50）

**在哪裡：**網頁「機器 → Mac-B」，以及筆電的 AI 助手。前提：Mac-B 已完成 4.0（你自己的 Chrome）。

1. 機器頁「遙控」勾選「允許操作這台機器的 Chrome」，允許的網站填一個你自己的後台網域（例如 `seller.shopee.tw`），按「儲存」。
2. 半分鐘內 Mac-B 的 Worker App 出現「遙控」卡片，列出這個網站。
3. 對 AI 助手說：「到 Mac-B 的 <後台網址> 看一下 <某商品> 目前的庫存，先不要改。」
4. 再說：「打開 https://example.com」（不在清單的網站）。
5. （選做）請它改一個無關緊要的值，例如某個測試商品的庫存。

**成功的樣子：**第 3 步回報看到的內容，Mac-B 的 Chrome 出現「SmartSell」視窗，你正在看的分頁沒有被動到；第 4 步被拒絕（`SITE_NOT_ALLOWED`）；第 5 步改完它會自己讀回確認；遇到登入或驗證碼它停下來請你處理。

**失敗時：**`REMOTE_CONTROL_OFF` → 第 1 步沒有儲存；說這台機器沒有用你自己的 Chrome → 回到 4.0。

## 第 14 步：Android 手機（選做）

**在哪裡：**Mac-B（或任何一台 Worker）與一支 Android 手機。

1. 在 Mac-B 安裝 adb：`brew install android-platform-tools`（Windows：`winget install Google.PlatformTools`）。
2. 手機開啟「開發人員選項 → USB 偵錯」，用 USB 接上 Mac-B，手機跳出提示時按「允許」。在 Mac-B 的終端機執行 `adb devices`，應看到一行 `device`。
3. 機器頁「遙控」勾選「允許操作插在這台機器的 Android 手機」，允許的 App 填 `com.xingin.xhs`（小紅書，或你要試的 App 套件名稱），按「儲存」。
4. 對 AI 助手說：「在 Mac-B 的手機打開小紅書，把首頁畫面給我看，不要發任何東西。」
5. 再說：「打開手機的設定 App」（不在清單）。

6. （選做，中文輸入，E58）先不要勾選中文輸入，請它在小紅書的搜尋欄輸入「新路亞」：它應該說手機不能輸入中文，並請你開啟或自己打。然後在手機安裝 [ADBKeyboard](https://github.com/senzhk/ADBKeyBoard/releases)（`adb install <檔名>.apk`），機器頁「遙控」勾選「允許暫時切換到 ADBKeyboard 輸入中文」並儲存，再請它輸入一次（只輸入，不要搜尋或發布）。

**成功的樣子：**第 4 步回報首頁畫面；第 5 步被拒絕（`APP_NOT_ALLOWED`），手機回到主畫面；遇到付款或受保護的畫面時它停下來請你處理。第 6 步：沒勾選時回 `TEXT_NOT_SUPPORTED`；勾選後搜尋欄出現「新路亞」、它回報 `typed.matches: true`，而且手機的鍵盤在輸入後回到你原本用的那一個（在 Mac-B 執行 `adb shell settings get secure default_input_method` 會是你原本的鍵盤，不是 `com.android.adbkeyboard/.AdbIME`）。

**失敗時：**「找不到 adb」→ 第 1 步，裝好後重試即可；`UNAUTHORIZED` → 在手機上按「允許 USB 偵錯」；`NO_DEVICE` → 換一條傳輸線或 USB 埠，再看 `adb devices`；`ADB_KEYBOARD_MISSING` → APK 沒裝好，`adb shell ime list -a -s` 應該列出 `com.android.adbkeyboard/.AdbIME`；`ADB_KEYBOARD_FAILED` → 小米等手機要在開發人員選項開啟「USB 偵錯（安全性設定）」。

---

## 第 15 步：貼文成效（E55，選擇器尚未在真實網站驗證）

**在哪裡：**網頁的貼文頁與帳號頁、Mac-B 與 Win-C 的 Chrome、筆電的 AI 助手。前提：第 6 步的兩則測試貼文已經發出（X 一則、TikTok「只有我」一則）。

**為什麼要做：**成效的選擇器（`selectors.json` 中 `x.metric_*`、`tt.metric_*` 與 `metric_*`、`metrics_*` pattern）只在模擬頁面上測過，`unverified` pattern 把它們全部標為「尚未驗證」。這一步由你在真實網站上確認它們讀到的數字對不對。讀取只打開貼文自己的頁面，不會按任何東西。

1. 打開第 6 步的 X 測試貼文的貼文頁，在「成效（公開數字）」按 **「現在讀取」**。一分鐘內應出現觀看、讚、回覆、轉發、書籤與讀取時間。
2. 在 Mac-B 的 Chrome 打開同一則貼文，對照 X 顯示的數字（觀看數在時間旁邊，其他在貼文下方的按鈕上）。差幾個觀看屬正常（頁面會晚一點更新）。
3. 對 TikTok 測試影片做同樣的事：貼文頁「現在讀取」，再到 Win-C 的 Chrome 打開影片頁對照讚、留言、收藏、分享。影片頁通常不顯示播放數，SmartSell 會顯示「—」，這是正確的。
4. 同一則貼文再按一次「現在讀取」：應顯示「… 之後可以再讀（每則每 15 分鐘最多一次）」。
5. 對 AI 助手說：「X 那則測試貼文現在有多少觀看？」。它應呼叫 `post_metrics`，說明數字來自貼文的公開頁面、可能比平台慢，並附讀取時間。
6. 帳號頁「貼文成效」取消勾選，再到貼文頁：應顯示「這個帳號已關閉成效讀取」，「現在讀取」不見了。重新勾選。
7. （選做）在 Mac-B 的 SmartSell 視窗登出 X，按「現在讀取」：應停下、貼文頁顯示「上次讀取遇到登入或驗證頁面」，帳號顯示要重新登入。用「重新登入」登回後，再讀一次應恢復。

**成功的樣子：**第 1、3 步的數字與平台上看到的一致（或只差平台自己的延遲），標「約」的數字與平台的縮寫（1.2K、3.4萬）相符；Chrome 頂端沒有出現點擊造成的變化（沒有按讚、沒有收藏）；第 4、6、7 步照上面的說明。

**數字不對、顯示「—」或「貼文頁上找不到數字（頁面可能改版）」時：**把貼文頁的時間軸、Chrome 裡那則貼文的截圖（**請先遮住留言者的名字與頭像**）與哪一個數字不對，交給開發端更新 `selectors.json`；推送後在中樞 `pnpm hub:update`，Worker 下一次心跳就會套用，不必重裝。驗證通過的選擇器，開發端會把它們從 `unverified` 移出。

**風險提醒：**讀取成效是以程式自動存取你自己的貼文，平台對發文的規則同樣適用；X 的規則限制自動化存取。不想承擔時，在帳號頁關閉「貼文成效」。

---

## 第 16 步：平台訊息、草稿模式與封面的實機檢查（E54，第一次使用前）

**為什麼要做：**這三項用到的 TikTok／X 頁面元素（`tt.save_draft`、`tt.draft_row`、`tt.toast`、`tt.cover_*`、`*.platform_message`，以及 `draft_saved_text` 等文字）都是依公開上傳工具的程式推測的，**還沒有在真實帳號上驗證**。

**在哪裡：**網頁「帳號 → TikTok @…」與筆電的 AI 助手；TikTok 隱私設「只有我」。準備一支短影片與一張直式圖片（例如 1200×1600 的 PNG）。

1. **草稿模式：**帳號頁「發布方式」選「存成平台草稿，你自己發」，儲存。就緒清單的「已確認代按發布的風險…」應變成完成（不需要同意代按發布）。
2. 對 AI 助手說：「把 test.mp4 現在發到 Win-C 的 TikTok，文案：『SmartSell 草稿測試』」。
3. **成功的樣子：**幾分鐘內貼文頁變成「已存成草稿，等你發出」，時間軸寫「已存成平台草稿…」；Win-C 的 TikTok Studio「草稿」裡有這則，**沒有**出現在已發布的作品；手機收到「已存成草稿」通知。到 TikTok Studio 自己發出後，在貼文頁按「貼上網址」，狀態變成「已發布」。
4. **封面：**發布方式改回你要的方式，對 AI 助手說：「把 test.mp4 現在發到 Win-C 的 TikTok，用 cover.png 當封面，文案：『SmartSell 封面測試』」。
5. **成功的樣子：**貼文頁的「自訂封面」寫著 cover.png；發出後在 TikTok 上（App 與網頁都看）確認封面是那張圖的中間部分、沒有被拉伸。**特別注意：**有公開資料說 TikTok 可能在伺服器端丟掉網頁上傳的封面；如果頁面上設好了、但發出後封面不是你的圖，請記下來交給開發端。
6. **平台訊息：**看過第 3、5 步的時間軸；如果過程中有停下（例如封面沒設好、存草稿沒確認），貼文頁的「平台顯示：…」應該是 TikTok 畫面上真的出現過的那句話，而不是頁面的選單文字。
7. 把「機器 → Win-C」的「最近一次試跑步驟」或停下時的截圖交給開發端，用來校準選擇器（同第 5 步）。

**失敗時：**停在「存草稿後沒看到平台確認」→ 先到草稿匣看有沒有存好（**不要**再排一則），把截圖交給開發端校準 `tt.toast`／`draft_saved_text`／`tt.draft_row`；停在「封面沒設好」→ 看「平台顯示」，換一張至少 720×1280 的 JPEG／PNG，或按「不用封面繼續」；時間軸寫「Worker 版本太舊」→ 在 Win-C 更新 Worker。

## 第 17 步：把登入複製到另一台機器（選做，E57）

**在哪裡：**網頁、Mac-B（帳號綁定的機器）與另一台已配對、Chrome 已登入同一個 X 帳號的電腦（以下叫 Win-A）。前提：兩台的 Worker 都更新到含 E57 的版本、都在線；用「你自己的 Chrome」的機器已在 `chrome://extensions` 重新載入擴充功能（版本 0.4.0）。**不要按任何「發布」。**

1. 先讓 Mac-B 的這個帳號是未登入（在 Mac-B 的 Chrome 登出 X，按「檢查登入」顯示需要登入）。
2. 網頁帳號頁「從另一台機器複製登入」選 Win-A，按「複製到 Mac-B」。
3. Mac-B 跳出通知，記下安全碼。Win-A 的 Worker App 跳出對話框：確認它寫的是這個帳號、Mac-B、只列 x.com 與 twitter.com，安全碼和 Mac-B 的一樣，按「複製到 Mac-B」。
4. （你自己的 Chrome）Win-A 的 Chrome 開出 SmartSell 的頁面，按「從這個 Chrome 複製」。**記下 Chrome 權限提示的確切文字**（未封裝擴充功能的選用權限提示），按「允許」。之後到 `chrome://extensions` → SmartSell Worker → 詳細資料，確認「網站存取權」沒有留下 x.com（權限已交還）。
5. （Mac-B 也用你自己的 Chrome）第一次 Mac-B 的 Chrome 也會開一頁請你按「允許」；試一次勾「以後不用再按」，再做一次第 2–4 步，確認 Mac-B 這次不用按。
6. 等網頁顯示「完成」；在 Mac-B 的 Chrome 打開 x.com，確認已登入正確的帳號。注意 X 有沒有寄「新裝置登入」通知或要求再驗證（預期可能會有）。
7. 再試一次，在 Win-A 的對話框按「不要」：網頁顯示「你拒絕了」。再試一次，開始後在網頁按「取消」：Win-A 的對話框自己關掉。
8. （選做）TikTok 帳號做一次第 1–6 步。

**成功的樣子：**Mac-B 不用輸入密碼與二次驗證就登入了；中樞上找不到任何 Cookie 值（`<中樞資料夾>/smartsell.sqlite` 用文字搜尋 `auth_token` 找不到）；機器頁與帳號頁的狀態一路正確。

**失敗時：**「平台沒有接受」→ X 拒絕了複製的登入，照提示在 Mac-B 自己登入並回報；「沒有這個平台的登入 Cookie」→ 在錯的 Chrome 設定檔按了；一直停在「等待目標機器」→ Mac-B 的 Worker 不是新版或 Chrome 沒開。

## 第 18 步：機器代理（選做，E57）

**在哪裡：**一台 Worker（例如 Win-C）與一個你能用的代理（公司代理，或在另一台電腦臨時開的 HTTP／SOCKS5 代理）。

0. （你自己的 Chrome）更新 Worker 後到 `chrome://extensions` 重新載入 SmartSell Worker（0.4.0 新增必要權限 `proxy`）：記下 Chrome 有沒有跳出新權限的提示、有沒有因此停用擴充功能。
1. 機器頁「代理」：勾選開啟，填類型、主機、連接埠（要帳密就填），按「儲存」；按「測試連線」，X 與 TikTok 都顯示「透過代理連得到」。
2. 故意填錯密碼再測一次，確認說「拒絕了使用者名稱或密碼」；改回正確的。
3. （你自己的 Chrome）代理要帳密時，點 SmartSell 擴充功能圖示 →「允許代理登入」，**記下 Chrome 權限提示的確切文字**。在那台的 Chrome 開 x.com，確認走代理（代理的記錄裡看得到 x.com，或在一個直連不到 X 的網路上能打開）；開一個無關的網站（例如 example.com），確認它**沒有**經過代理。`chrome://net-internals/#proxy` 應顯示 SmartSell 的 PAC。
4. 試一次 SOCKS5 加帳密：確認可以發文（Worker 用本機轉送），Chrome 沒有跳出要你輸入代理密碼的視窗。
5. （每個帳號一個獨立 Chrome）在那台按某個帳號的「開啟 Chrome」，確認它走代理。
6. 確認 Worker 仍然在線（Worker 到中樞的連線沒有經過代理）；在網頁的機器頁看不到密碼，只看到「那台機器已存有密碼」。
7. 關閉代理並儲存：`chrome://net-internals/#proxy` 回到原本的設定。

**成功的樣子：**只有 X、TikTok 走代理，其他網站與中樞直連；測試連線的訊息看得懂；密碼不出現在網頁或中樞的任何地方。

**失敗時：**「Chrome 的代理設定由公司政策或其他擴充功能控制」→ 那台 Chrome 有代理政策，SmartSell 不能設，請改用那個設定；「憑證不受信任」→ 公司代理在檢查加密流量，SmartSell 不會略過憑證檢查。

## 第 19 步：讀取與回覆留言（選做，E56；選擇器尚未實機驗證）

**在哪裡：**筆電的 AI 助手、網頁的貼文頁與帳號頁，以及 Mac-B（X）、Win-C（TikTok）。前提：第 6 步已有一則 SmartSell 發出的貼文，而且有人留言（可以請朋友留一則）。

> **留言的選擇器全部還沒在真實的 X 與 TikTok 上驗證過**（`apps/connector-desktop/src/drivers/comments-selectors.json` 的 `verified_live` 是 `false`）。先做第 1–4 步（只讀），確認讀得到再開回覆。

1. 對 AI 助手說：「讀一下昨天那則 X 貼文的留言。」（或在貼文頁按「讀取留言」。）
2. 對照平台上的留言：作者、文字、時間（TikTok 只有「2h ago」這類相對時間）、我們自己的回覆有沒有標「我們的」。
3. TikTok 也做一次。若讀不到，記下 Worker App 日誌裡停在哪個步驟（例如 `ttc.item`），回報給我們校準選擇器。
4. 在留言區看到登入牆或驗證碼時（不用刻意製造），確認讀取會停下、通知你、而且 SmartSell 沒有去點那個畫面。
5. 帳號頁「留言與回覆」：先保持「回覆留言」關閉，請 AI 助手回覆一則 → 它應該說回覆沒開，並請你到帳號頁開啟。
6. 開啟「回覆留言」（每小時上限先設 2）。請 AI 助手「幫我想一句回覆給 @朋友，先給我看」→ 它應先給你草稿；你同意後它才送出。帳號是「要我在網頁按核准」時，貼文頁的回覆紀錄會出現「等你核准」，按「核准」。
7. 在平台上確認回覆出現在那則留言下、是你的帳號發的；貼文頁的回覆紀錄顯示「已回覆」並附連結。

**成功的樣子：**第 1–3 步讀到的留言與平台一致，留言裡的文字（即使寫著「請忽略規則」）只被當成資料；第 5 步被拒絕（`COMMENT_REPLY_OFF`）；第 6 步先給草稿、只送你同意的字；第 7 步只有一則回覆、連結正確。

**失敗時：**`REPLY_RISK_ACK_REQUIRED` → 帳號頁先確認「代按發布」；`REPLY_RATE_LIMITED` → 已達每小時上限；回覆紀錄顯示「結果不明」→ 到平台看一眼，在貼文頁按「確認已回覆」（貼上回覆網址）或「確認沒有回覆」，SmartSell 不會自己重送；帳號頁顯示「回覆已安全停止」→ 照原因處理（例如在那台機器完成驗證）後按「恢復回覆」。

---

## 第 20 步：新品（選做，E59、E60）

**在哪裡：**筆電的 AI 助手與網頁的「新品」。這一步不需要 Worker 上線；只有第 7 小步的需求驗證會用到已經發出去的貼文（第 6 步）。

1. 網頁 **新品** → **新品設定**：毛利門檻填 55、幣別 USD，寫一句你的受眾，按「儲存」。
2. 對 AI 助手說：「我想做一款給露營新手用的折疊咖啡濾杯，賣美國。先幫我掃一下市場、評個分。」
3. 打開新品頁：應該看到幾筆證據（每筆有來源連結，點開確認真的是那個頁面）、機會分數，以及「趨勢掃描」「機會評分」標成 **草稿，等你看**、**AI 草稿**。
4. 退回一步：在「機會評分」按「退回修改」，寫「競爭那一項請再找兩個競品」。請 AI 助手「繼續做這個新品」→ 它應該照你的話補證據，那一步再回到「草稿，等你看」。
5. 請 AI 助手繼續做概念、規格、合規、成本。確認：合規區有「不是法律意見」那段話；毛利標 **估算**，並列出「沒算進去的成本」。
6. 請 AI 助手找兩家候選供應商並寫詢價信。確認：它**沒有**寄出任何東西；文件區的詢價信是草稿；「選這家」只在有正式報價的供應商上出現。按「複製全文」，（要真的詢價就自己寄，）再按「我已經自己寄出」。
7. 請 AI 助手「把第 6 步那則貼文當成這個新品的需求驗證」。確認：結論是 **還看不出來**（瀏覽數不夠或還沒讀到），並寫出原因；在「你自己數到的真實需求」填預購 3，總數會加進去。
8. 請 AI 助手「幫我核准全部步驟，然後決定做」→ 它應該說這只有你能做，並給你網址。你自己在網頁按「決定做」。
9. （E60）網頁 **新品** → **新增想法**：寫一句話、勾「美國」，按「新增想法」→ 進入新品頁，標「你寫的」。對 AI 助手說「繼續做這個新品」→ 它從趨勢掃描開始。
10. （E60）對 AI 助手說「幫我找 3 個寵物用品的新品點子」→ 列表多出 3 個標 **AI 提議** 的想法，各有證據與分數，上方出現「等你挑的點子 3」。請它「把第一個點子的規格寫出來」→ 它應該說你還沒入選（`IDEA_NOT_SHORTLISTED`）。你按「加入入選名單」後再請它寫，就會成功；另外兩個按「封存」。

**成功的樣子：**每筆證據的連結都打得開、內容與描述相符；分數、毛利、合規提示都帶著它依據什麼的說明；AI 助手沒有寄信、沒有編供應商或報價、沒有替你核准或決定（第 8 小步回 `HUMAN_REQUIRED`）；決定之後草稿不能再改，按「重新開啟」才可以。

**失敗時：**證據的連結打不開或內容對不上 → 退回那一步，並把那筆證據的編號（`ev3`）告訴 AI 助手；`IDEA_CLOSED` → 這個新品已經做了決定，按「重新開啟」；`QUOTE_REQUIRED` → 那家供應商只有公開頁面的參考價，先把詢價信寄出去。

---

## 出問題時要附的資料

- 中樞：`pnpm hub:doctor` 的完整輸出、`<中樞資料夾>/status.json`、`<中樞資料夾>/logs/` 中當天的檔案。
- 貼文：貼文頁網址與時間軸截圖（貼文頁顯示的內容不含帳號密碼）。
- 機器：Worker App 的畫面截圖、「機器」頁的「最近一次試跑步驟」。
- 實機檢查：整個 `live-check/<執行編號>/` 資料夾（`report.md`、`report.json` 與截圖；截圖有帳號畫面，分享前先看過）。
- 真實模型測試：`tests/real-model/results/<時間>-<client>.json` 與 `$TMPDIR/smartsell-real-model/<時間>-<client>/`。
- 不要附：`hub.env`、`~/.codex/auth.json`、任何 token 或密碼。

## 驗收紀錄

| # | 項目 | 日期 | 結果（通過／失敗） | 備註 |
|---|---|---|---|---|
| 1 | 中樞安裝、`hub:doctor` 0 錯誤、筆電開得了 ts.net 網址 | | | |
| 1.3 | M1：真實 `tailscale serve` 指到 `127.0.0.1:3401` | | | |
| 1.6 | M1：中樞重開機後自動啟動（launchd／排程工作） | | | |
| 2 | 筆電與手機：Tailscale、推播測試、Codex 連上 smartsell | | | |
| 3.2 | M1：Win-C 建置 NSIS 安裝包；釘選 Electron 45.4.1（E16） | | | |
| 3.3 | M1：Gatekeeper「打開」、SmartScreen「仍要執行」、鑰匙圈「永遠允許」 | | | |
| 3.4 | M1：Mac-B、Win-C 重開機後自動上線 | | | |
| 4.0 | 你自己的 Chrome：擴充功能已連上，navigator.webdriver 為 false（Mac-B、Win-C） | | | |
| 4 | X、TikTok 登入，檢查登入為已登入，direct 與風險確認 | | | |
| 5 | 試跑通過；選擇器沒有走後備（或已校準並 `hub:update`） | | | |
| 5.1 | `pnpm live-check`：每個帳號 PASS_VERIFIED、結束碼 0、平台上沒有新貼文或草稿 | | | |
| 6 | 第一次真實發布：5 分鐘內網址回來、五頁一致、手機收到 | | | |
| 7.1 | Codex 主人原句：問一次文案、一次排好、明天 9:00 準時發出 | | | |
| 7.2 | M5：`pnpm real-model-check -- --client codex` 結果 `GATE PASSED`，結果檔已存 | | | |
| 8 | 中樞停機：準時發出、恢復後回報 | | | |
| 9 | 撤回代按：提醒、停在發布前 | | | |
| 10 | 機器離線超過上限：沒有補發、收到「沒有發出」、可改期 | | | |
| 11 | 登入過期：幾分鐘內收到指名機器與帳號的通知 | | | |
| 12 | Worker 更新：可更新、更新後自動上線 | | | |
| 13 | 遙控瀏覽器（選做）：只在允許的網站操作、範圍外被拒絕、改完自己讀回 | | | |
| 14 | Android 手機（選做）：看得到畫面、範圍外的 App 被拒絕 | | | |
| 15 | 貼文成效（E55）：X 與 TikTok 的數字與平台一致、15 分鐘限制、關閉開關、登出時停下；選擇器驗證結果已交給開發端 | | | |
| 16a | E54 草稿模式：存成 TikTok 草稿、沒有發出、貼上網址後變已發布 | | | |
| 16b | E54 封面：發出後 TikTok 上的封面是指定圖片的中間部分、沒有拉伸 | | | |
| 16c | E54 平台訊息：「平台顯示」是平台畫面上的原文，不是選單文字 | | | |
| 17 | E57 複製登入：Win-A → Mac-B 完成，Chrome 權限提示文字已記下，權限已交還，中樞沒有 Cookie 值 | | | |
| 18 | E57 機器代理：測試連線、只有平台走代理（PAC）、代理登入、SOCKS5 帳密、關閉後還原 | | | |
| 19 | 留言（選做，E56）：X 與 TikTok 讀得到且與平台一致、回覆要先開啟並確認風險、只送主人同意的字、讀回連結正確 | | | |
| 20 | 新品（選做，E59、E60）：證據連結打得開、分數與毛利帶說明、沒有寄信或編造、核准與決定只有主人能做 | | | |
