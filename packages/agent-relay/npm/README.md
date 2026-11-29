# smartsell-mcp

[SmartSell](https://github.com/dp0304/smartsell) 的本機程式，裝在**你的筆電**上，需要 Node.js 20 以上：

- **`smartsell-mcp`**：stdio MCP relay，讓 Codex、Claude Code、WorkBuddy 連到你的 SmartSell 中樞。影片與圖片由 relay 在本機分段上傳（SHA-256 校驗、可續傳），不經過模型。
- **`smartsell`**：命令列，給沒有 MCP 的工具（n8n、Dify、shell 腳本）。

**English:** the local side of [SmartSell](https://github.com/dp0304/smartsell), for **your laptop** (Node.js 20+): `smartsell-mcp` is the stdio MCP relay for Codex, Claude Code and WorkBuddy (media is uploaded from this computer in resumable, SHA-256-checked parts and never passes through the model); `smartsell` is a command line for tools without MCP (n8n, Dify, shell scripts). English follows each section.

## 1. 準備權杖 Get a token

1. 在中樞網頁的 **Agent** 頁按「建立連線並下載權杖檔」。
2. 把下載的 `token` 移到 `~/.smartsell/token`，權限 600：

```bash
mkdir -p ~/.smartsell && mv ~/Downloads/token ~/.smartsell/token && chmod 600 ~/.smartsell/token
```

On the hub's web app, open **Agent**, click "Create a connection and download the token file", and move the file to `~/.smartsell/token` with mode 600 (above). The token is shown only once.

## 2. 設定 Configuration

relay 與 `smartsell` 讀同樣的設定。命令列選項優先，其次是環境變數。
The relay and `smartsell` read the same settings; flags win over environment variables.

| 選項 Flag | 環境變數 Env | 說明 Meaning |
|---|---|---|
| `--hub <https://…>` | `SMARTSELL_HUB_URL`（或 or `SMARTSELL_HUB`） | 中樞位址，例如 `https://hub.tail1234.ts.net`。只接受 https（本機測試可用 `http://127.0.0.1`）。The hub origin; https only (http only on this computer). |
| `--token-file <path>` | `SMARTSELL_TOKEN_FILE` | 權杖檔，必須只有自己可讀（`chmod 600`）。The token file; it must be readable only by you. |
| — | `SMARTSELL_TOKEN` | 權杖本身（WorkBuddy 等以環境變數傳設定的連接器用）；沒有權杖檔時才讀。The token itself, for hosts such as WorkBuddy that pass settings as environment variables; read only when no token file is given. |
| `--config <config.json>` | — | SmartSell App 寫的設定檔（權杖讀旁邊的 `credential`）；有它時不讀環境變數。The App's config.json; the token is the `credential` next to it, and the environment is not read. |
| `--url-max-bytes <size>` | — | `media_upload {url}` 的下載上限，例如 `2GiB`（預設 `4GiB`；中樞的上傳上限較低時以中樞為準）。Download limit for links (default 4GiB; the hub's own limit applies when lower). |
| `--url-timeout <seconds>` | — | 下載一個連結的總時限（預設 1800 秒）。Total time to download one link (default 1800 s). |

權杖不放在命令列或環境變數裡，只放在 600 的檔案。The token itself never goes on the command line or into the environment; only its file path does.

## 3. 連接 AI 助手 Connect your AI assistant

把 `https://<中樞>` 換成你的中樞位址（網頁 Agent 頁會顯示已填好的命令）。Replace `https://<hub>` with your hub's address (the web app's Agent page shows the filled-in commands).

**Codex**

```bash
codex mcp add smartsell -- npx -y smartsell-mcp@latest --hub https://<中樞> --token-file ~/.smartsell/token
```

**Claude Code**

```bash
claude mcp add --scope user smartsell -- npx -y smartsell-mcp@latest --hub https://<中樞> --token-file ~/.smartsell/token
```

**WorkBuddy**：聯結器 → 自定義聯結器 → 新增 MCP，stdio。Connectors → Custom → Add MCP, stdio:

```json
{ "smartsell": { "command": "npx", "args": ["-y", "smartsell-mcp@latest", "--hub", "https://<中樞>", "--token-file", "/Users/你的使用者名稱/.smartsell/token"] } }
```

**Windows**：Codex、Claude Code 與 WorkBuddy 要經過 `cmd /c` 才能執行 `npx`：把上面的 `npx -y …` 換成 `cmd /c npx -y …`（WorkBuddy 的 `command` 是 `cmd`，`args` 開頭加 `"/c", "npx"`），權杖路徑寫成 `C:\Users\你的使用者名稱\.smartsell\token`。On Windows, run npx through `cmd /c` (WorkBuddy: `"command": "cmd"`, args starting with `"/c", "npx"`) and write the token path as `C:\Users\<you>\.smartsell\token`.

完整重開 AI 助手，請它呼叫一次 `smartsell_overview` 確認連上。Restart the assistant fully and ask it to call `smartsell_overview` once.

不想每次從 npm 下載的話，也可以從中樞下載單一檔案：`curl -fsSL https://<中樞>/agent/relay.mjs -o ~/.smartsell/relay.mjs`，再用 `node ~/.smartsell/relay.mjs --hub … --token-file …`。The same relay is also served by your hub at `/agent/relay.mjs` (run it with `node`).

## 4. 上傳：本機路徑或連結 Uploads: a path or a link

`media_upload` 有兩種經過 relay 的形式。Two forms go through the relay:

- `{"path": "/Users/me/Movies/lure.mp4"}`：讀這台電腦上的檔案。A file on this computer.
- `{"url": "https://example.com/lure.mp4"}`：relay **在這台電腦**下載連結，再照同樣的方式分段上傳。中樞從不自己抓連結（中樞在你的私人網路上，讓它抓網址等於開一個 SSRF 的洞）。The relay downloads the link **on this computer**, then uploads it the same way. The hub never fetches links: it sits on your private network.

連結的規則 Rules for links:

- 只接受 `http://`、`https://`，網址裡不能有帳號密碼（`user:pass@`）。Only http(s), no `user:pass@`.
- 回應必須是 `video/*`、`image/*`，或內容（magic number）是支援格式的 `application/octet-stream`；網頁、JSON、文字錯誤頁會被拒絕並說明原因。The response must be `video/*` or `image/*`, or `application/octet-stream` whose content is a supported format; web pages, JSON and text error pages are refused with a clear message.
- 支援 mp4、mov、webm、jpeg、png、webp、gif。最多跟隨 5 次轉址，每一次都重新檢查。Supported: mp4, mov, webm, jpeg, png, webp, gif. At most 5 redirects, each checked again.
- 先看 `Content-Length`，下載中也持續計算大小，超過上限就停。The size is checked from `Content-Length` and again while streaming.
- 暫存檔在系統暫存資料夾（`smartsell-url-…`，權限 600），失敗或上傳完成後刪除；超過 24 小時的舊暫存檔在下次使用時清掉。The temp file lives in the OS temp folder (`smartsell-url-…`, mode 600); it is removed on failure and after the upload, and leftovers older than 24 hours are pruned.
- 在 `wait_seconds` 內還沒下載完，回 `status: "downloading"`（還沒有 `media_id`）：用同一個 `url` 再呼叫一次就會接上同一個下載。Not downloaded within `wait_seconds`: the result is `status: "downloading"` without a `media_id`; call again with the same `url` to join the same download.

## 5. `smartsell` 命令列 The command line

```bash
export SMARTSELL_HUB_URL=https://<中樞> SMARTSELL_TOKEN_FILE=~/.smartsell/token
npx -y -p smartsell-mcp@latest smartsell overview --json
```

（全域安裝 `npm i -g smartsell-mcp` 之後直接打 `smartsell`。After `npm i -g smartsell-mcp`, just type `smartsell`.）

| 指令 Command | MCP 工具 Tool | 例子 Example |
|---|---|---|
| `overview` | `smartsell_overview` | `smartsell overview --json` |
| `machines` | `machines_list` | `smartsell machines --online-only` |
| `channels` | `channels_list` | `smartsell channels --provider tiktok` |
| `check` | `channel_check` | `smartsell check <channel_id> --wait 30` |
| `upload` | `media_upload`（在本機執行 runs locally） | `smartsell upload ~/Movies/lure.mp4`、`smartsell upload https://example.com/lure.mp4` |
| `schedule` | `post_schedule` | `smartsell schedule --media <media_id> --channel <id1>,<id2> --when '2026-12-01 09:00' --caption '新路亞實測 🎣' --tags fishing,lure` |
| `update` | `post_update` | `smartsell update <post_id> reschedule --when '2026-12-01 10:30'` |
| `posts` | `posts_list` | `smartsell posts --from 2026-12-01 --to 2026-12-07` |
| `post` | `post_get` | `smartsell post <post_id>` |
| `task` | `task_get` | `smartsell task <task_id>` |
| `pause` | `publishing_pause` | `smartsell pause channel <channel_id> --reason '帳號被鎖'` |

每個指令都有 `--help`。`--args '<json>'` 可以直接給工具參數。Every command has `--help`; `--args '<json>'` passes tool arguments directly.

**文案的規則和 AI 助手一樣**：`schedule` 一定要有主人給的文案（`--caption`、`--caption-x`…、`--captions-json`），或明確加上 `--no-caption`（主人同意不帶文字發出時）；命令列不會替你補文案。**The caption rule is the same as for agents**: `schedule` needs the owner's caption, or an explicit `--no-caption`; nothing is ever filled in for you.

`upload` 會等到中樞處理好（`ready`）才結束，進度印在 stderr。`upload` waits until the hub has the media ready; progress goes to stderr.

### `--json` 的輸出 Output

stdout 只印一個 JSON 物件，鍵永遠都在；給人看的訊息一律在 stderr。stdout holds exactly one JSON object with every key always present; messages for people go to stderr.

```json
{"ok": true, "exit_code": 0, "command": "schedule", "tool": "post_schedule", "result": {"posts": []}, "error": null, "needs_owner": []}
```

- `result`：工具的結果（MCP 的 `structuredContent`）。The tool result.
- `error`：`{code, message, issues?, details?}`，`code` 是中樞的錯誤碼。The hub's error code and message.
- `needs_owner`：等主人做的事 What waits for the owner：`[{reason, message, post_id?, channel_id?, task_id?, web_url?}]`，`reason` 為 `awaiting_approval`、`click_post`、`outcome_unknown`、`needs_owner`、`blocked`、`sign_in`、`owner_decision` 或 `owner_only`。

### 結束碼 Exit codes

| 碼 Code | 意思 Meaning |
|---|---|
| 0 | 成功 OK |
| 1 | 意外錯誤（例如連不上中樞）Unexpected error, e.g. the hub is unreachable |
| 2 | 參數錯誤（包括中樞的 `INVALID_ARGUMENTS`）Bad arguments, including the hub's `INVALID_ARGUMENTS` |
| 3 | 中樞拒絕，看 `error.code`（例如 `POST_FINAL`、`CHANNEL_NOT_FOUND`、`UNAUTHENTICATED`）The hub refused; see `error.code` |
| 4 | 需要主人處理：等核准、主人要按發布、結果不明、要重新登入，或只有主人能做的決定（`needs_owner` 說明是哪一件）Needs the owner: awaiting approval, click Post, outcome unknown, sign-in needed, or an owner-only decision |

結束碼 4 只用在單一項目的指令（`schedule`、`update`、`post`、`task`、`check`）與主人限定的錯誤；清單（`overview`、`machines`、`channels`、`posts`）成功就是 0。Exit code 4 comes only from single-item commands and owner-only errors; lists exit 0 when they succeed.

## 授權 License

非商業用途免費，以 [PolyForm Noncommercial 1.0.0](LICENSE.md) 授權；商業用途（經營會賺錢的帳號或店鋪、替客戶代操、付費服務）另外授權，請在 [GitHub](https://github.com/dp0304/smartsell/issues) 開一個標題寫「商用授權」的 issue。

Free for noncommercial use under [PolyForm Noncommercial 1.0.0](LICENSE.md). Commercial use (accounts or shops that make money, work for clients, paid services) needs a separate license: open an issue titled "Commercial license" on [GitHub](https://github.com/dp0304/smartsell/issues).
