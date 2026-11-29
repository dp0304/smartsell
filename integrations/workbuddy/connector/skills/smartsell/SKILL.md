---
name: smartsell
description: SmartSell 連接器的工作規則與工具說明。凡是用 SmartSell 排程、改期、取消或查回 X 與 TikTok 貼文、上傳影片、查帳號或機器狀態，先讀這份（發片、排程、查有沒有發出；发视频、排期、查发布结果; schedule a video to X or TikTok, check whether it went out）。
version: {{version}}
author: {{author}}
---

# SmartSell 連接器：規則與工具（SmartSell connector: rules and tools）

SmartSell 在主人自己的電腦上、用主人自己已登入的帳號發社群貼文；主人在 SmartSell 網頁核准與查看。這個連接器在本機啟動 SmartSell relay（`npx -y smartsell-mcp@latest`），把工具呼叫轉給主人的中樞。

WorkBuddy 不會把 MCP 伺服器說明（server instructions）交給模型，所以下面原文附上那段說明：它就是 SmartSell 對你的規則，每一條都要遵守。`smartsell_overview` 的結果也帶同一段 `rules`。

WorkBuddy does not pass the MCP server instructions to the model, so they are quoted verbatim below: they are SmartSell's rules for you. `smartsell_overview` returns the same text as `rules`.

## Rules (the hub's server instructions, verbatim)

{{hub_rules}}

{{caption_rules}}

## 連線、權限與常見錯誤（Connection, scope and errors）

- **權限範圍：**一個 Agent 權杖只屬於主人的一個工作區。它能排程、改期、取消、查詢貼文與上傳影片；核准貼文、接受平台風險、綁定機器、恢復發文與確認結果只有主人能在網頁做（回 `HUMAN_REQUIRED`，附 `web_url`）。The token belongs to one workspace; owner-only steps answer `HUMAN_REQUIRED` with a `web_url`.
- **權杖失效或被撤銷：**relay 會回「SmartSell 拒絕了這個連線（401）」。請主人到網頁 Agent 頁重新「建立連線並下載權杖檔」，把新權杖貼到 WorkBuddy 的 SmartSell 連接器設定，再重開對話。An expired or revoked token answers 401: the owner creates a new connection and pastes the new token into this connector's settings.
- **連不上中樞：**請主人確認中樞電腦開著、Tailscale 已連線、中樞網址是 `https://` 開頭。The hub is unreachable: the owner checks the hub computer, Tailscale and the https address.
- **影片：**一律用 `media_upload {path}`（本機的絕對路徑），由 relay 在這台電腦分段上傳；不要把檔案讀進對話或 base64。Always `media_upload {path}` with an absolute path; never read or base64 the file.
- 其他錯誤碼照原文轉述 `message` 與 `web_url`；`INVALID_ARGUMENTS` 照列出的允許欄位修正後重試一次。

## Tools

{{tools}}
