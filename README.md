# SmartSell

[English](README.en.md)

[![CI](https://github.com/dp0304/smartsell/actions/workflows/ci.yml/badge.svg)](https://github.com/dp0304/smartsell/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue)](LICENSE.md)

自架的多帳號社群發文工具。在筆電上跟 AI 助手（Codex、Claude Code、WorkBuddy）說要發什麼，SmartSell 會交給帳號所在的那台電腦，在它平常用的 Chrome 裡發出去，再把結果回報給你。

目前支援 X 和 TikTok 的影片貼文。

![今日頁](docs/images/web-today.png)

## 功能

- 排程發文：到時間由帳號綁定的電腦發出，發完讀回貼文網址
- 每個帳號可以設成直接發，或先在網頁上核准
- 也可以只把貼文準備好，停在「發布」前由你自己按；TikTok 可以存成草稿，也可以指定封面
- 遇到登入、驗證碼、二次驗證時停下來通知你；結果不明的貼文不會自動重發
- 讀取已發貼文的觀看、按讚、轉發數，讀取留言，經你同意後回覆
- 遠端操作：讓 AI 助手操作某台電腦的 Chrome，或接在上面的 Android 手機（預設關閉，只能進你允許的網站和 App）
- 把帳號的登入從一台電腦複製到另一台；每台電腦可以各設一個代理
- 新品：從一句話的想法開始，AI 助手整理市場證據、產品概念、規格、成本毛利、合規提示和詢價信草稿，再用實際發出的貼文驗證需求；每一步由你核准，詢價信由你自己寄
- 網頁看板：今天待處理的事、日曆、每台電腦和每個帳號的狀態

## 運作方式

```
筆電：Codex / Claude Code / WorkBuddy
   │ MCP
   ▼
中樞（一台常開的電腦）
   │ 依帳號派給綁定的電腦
   ├──▶ Mac-B：SmartSell Worker → Chrome → X
   └──▶ Win-C：SmartSell Worker → Chrome → TikTok
```

中樞負責排程、派工和網頁看板。每台發文的電腦裝 SmartSell Worker，透過 Chrome 擴充功能操作你自己的 Chrome，用的是你已經登入的帳號。所有電腦都在同一個 Tailscale 網路裡，不對外開放。影片由筆電分段上傳到中樞，不經過 AI 模型。

## 平台規則

X 的自動化規則禁止用腳本操作網站，TikTok 的服務條款也限制自動化，用 SmartSell 發文的帳號可能被限制或停權。SmartSell 不偽造瀏覽器指紋、不規避偵測、不破解驗證碼。Worker 要代你按「發布」之前，你得先在網頁上替這個帳號確認這項風險；沒確認的帳號只會把貼文準備好，由你自己按。要不要用、用在哪些帳號，請自己判斷。

## 目前狀態

早期版本，還在實機驗收中。

- 沒有預先建置好的安裝包，中樞和 Worker 都從原始碼建置，安裝腳本會處理
- 安裝包沒有程式碼簽章，第一次打開時系統會提醒
- 草稿、封面、成效和留言用到的頁面元素，還沒在真實帳號上驗證過

完整清單見操作手冊的〈[目前的限制](docs/user-guide.md#13-目前的限制)〉。

## 安裝

需要：

- 一台常開的 Mac 或 Windows 電腦當中樞，裝好 git、Node.js 24、ffmpeg 和 Tailscale
- 每台發文的電腦裝好 Google Chrome
- 筆電上有 Codex、Claude Code 或 WorkBuddy

在中樞上執行：

```bash
git clone https://github.com/dp0304/smartsell.git ~/smartsell   # Gitee 鏡像：https://gitee.com/yueshutech/smartsell.git
cd ~/smartsell
bash scripts/install-hub.sh
```

Windows 請在系統管理員 PowerShell 執行 `powershell -ExecutionPolicy Bypass -File scripts\install-hub.ps1 -Mode boot`。

腳本最後會印出一個設定網址。用已加入 Tailscale 網路的瀏覽器打開，建立擁有者帳號，再照網頁上的「開始設定」配對發文的電腦、新增帳號、連接 AI 助手。每一步的說明和截圖都在[操作手冊](docs/user-guide.md)，中樞的細節見[中樞安裝與維護](docs/hub-setup.md)。

## 使用

Mac 筆電可以裝 SmartSell App，選「這台是我的筆電」，它會自己寫好 Codex 或 Claude Code 的設定。也可以手動接：在網頁的 Agent 頁下載權杖檔，然後執行（以 Claude Code 為例）：

```bash
mkdir -p ~/.smartsell
curl -fsSL https://<中樞>/agent/relay.mjs -o ~/.smartsell/relay.mjs
mv ~/Downloads/token ~/.smartsell/token && chmod 600 ~/.smartsell/token
claude mcp add --scope user smartsell -- node ~/.smartsell/relay.mjs --hub https://<中樞> --token-file ~/.smartsell/token
```

Codex 和 WorkBuddy 的接法見[手冊第 7 節](docs/user-guide.md#7-連接你的-ai-助手)。接好之後直接交代：

```
把 ~/Movies/video.mp4 明天早上 9 點發到 Mac-B 的 X 和 Win-C 的 TikTok，文案是「新路亞實測」
```

AI 助手會回報每則貼文的時間、機器、狀態和網址。核准、風險確認這類決定只能由你在網頁上做。

AI 助手看得到 26 個工具（發文 12 個、留言 2 個、遠端操作 3 個、新品 9 個），用法見 [Agent 工作指南](docs/agent-guide.md)。n8n、Dify、shell 腳本這類不能接 MCP 的工具，可以用 [`smartsell` 命令列](packages/agent-relay/npm/README.md)。

## 文件

- [操作手冊](docs/user-guide.md)
- [中樞安裝與維護](docs/hub-setup.md)
- [SmartSell Worker](apps/connector-desktop/README.md)
- [Agent 工作指南](docs/agent-guide.md)
- [實機驗收檢查表](docs/restructure/phase1-owner-checklist.md)
- [第 1 階段設計](docs/restructure/phase1-design.md)
- [舊版功能](docs/legacy.md)

## 開發

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm dev      # API：127.0.0.1:3401，網頁：127.0.0.1:5173
pnpm verify   # 和 CI 相同的檢查
```

需要 Node.js 24 和 pnpm 10。參與開發請看 [CONTRIBUTING.md](CONTRIBUTING.md)，安全問題請照 [SECURITY.md](SECURITY.md) 回報。

## 授權

[PolyForm Noncommercial 1.0.0](LICENSE.md)，不是 OSI 認可的開源授權。

非商業用途可以免費使用、修改和轉發。用來經營有收入的帳號或店鋪、替客戶代操，或用它提供付費服務，都屬於商業用途，需要另外取得授權：請在 GitHub 或 Gitee 開一個標題為「商用授權」的 issue。
