# WorkBuddy 開放平台套件（WorkBuddy open-platform packages）

這個資料夾是 SmartSell 上架到 [WorkBuddy 開放平台](https://open.workbuddy.cn/docs/skill) 的三個套件的**來源**。規則文字不在這裡手寫：`node scripts/pack-workbuddy.mjs` 在打包時從原始來源產生，並依平台文件檢查後才寫出 zip（設計見 phase1-design 附錄 E 的 E53）。

The sources of SmartSell's three WorkBuddy packages. Rule text is never copied by hand: the pack script generates it from the sources of truth and validates every package against the platform's documented fields before writing any zip.

| 資料夾 | 套件 | 內容 |
| --- | --- | --- |
| `connector/` | 連接器（MCP + Skill） | `connector-meta.json`、`mcp.json`（`npx -y smartsell-mcp@latest`，npm 映像依序 npmmirror、npmjs）、`token-schema.json`（主人填中樞網址與 Agent 權杖）、`icon.svg`、`skills/smartsell/SKILL.md`（規則與工具說明）；打包時另外放入 Worker 附的三份 Skills |
| `skill/smartsell-video-publish/` | 市集 Skill | 影片發布與查回；`references/` 放伺服器說明原文與工具說明 |
| `expert/` | 專家「Sola 跨平台發文編輯」 | 把同一支影片的文案依平台各改一版、排程前檢查帳號、發出後逐則回報；依賴 `smartsell` 連接器；頭像由 `scripts/workbuddy-avatar.mjs` 產生 |

### 由來源產生的內容（generated at pack time）

| 佔位 | 來源 |
| --- | --- |
| `{{hub_rules}}` | `apps/server/src/integration/mcp-hub-instructions.ts`（中樞的 MCP 伺服器說明原文；WorkBuddy 不把它交給模型，E48） |
| `{{caption_rules}}` | `packages/contracts/src/caption-limits.ts` 的 `CAPTION_RULES_MARKDOWN`（各平台文案上限） |
| `{{tools}}` | `apps/server/src/integration/mcp-hub-tools.ts` 每個工具的說明與輸入 schema |
| `{{skill:<id>}}`、`{{skill_description:<id>}}` | `apps/connector-desktop/skills/<id>/SKILL.md` |
| `{{version}}`、`{{author}}`、`{{author_email}}` | 套件自己的版本；`--author-name`、`--author-email` |

`tests/integrations/workbuddy-pack.test.mts` 確認產生的內容與來源一致，並確認檢查器會擋下平台文件說不行的東西。

## 打包（Pack）

```sh
node scripts/pack-workbuddy.mjs --author-email <發布者信箱> [--author-name <合作方名稱>]   # 寫到 build/workbuddy/
node scripts/pack-workbuddy.mjs --check --author-email <發布者信箱>                       # 只檢查
```

產物（`build/workbuddy/` 不進 git）：

- `smartsell-connector-<版本>.zip`
- `smartsell-video-publish-skill-<版本>.zip`
- `smartsell-post-editor-expert-<版本>.zip`
- 以及解開的資料夾 `connector/`、`skill/`、`expert/`，方便上傳前檢查。

每個 zip 的最上層是一個以套件命名的資料夾（和平台範本 `design-experts.zip` 相同）。任何錯誤都會讓指令不寫出檔案並以 1 結束。

檢查項目（依平台文件）：連接器與 Skill 的必填欄位；`source` 與名稱的 kebab-case；`mcp.json` 只有一個伺服器、沒有寫死的憑證或 Tailscale 網址、`env` 只用 `${VAR}` 而且每個都對應 `token-schema.json` 的欄位、權杖欄位是 `password`、`docUrl` 為 https；用到的欄位所需的 `minWorkbuddyVersion`；`@references/…` 都存在；沒有沒填的 `{{…}}`；專家的 `plugin.json` 必填欄位、`plugin` 等於 `name`、`displayDescription.zh` 40–50 字、`tags` 與 `quickPrompts` 各剛好 3 個、`defaultInitPrompt` 等於第一個 `quickPrompts`、`categoryId` 在清單內、Agent 檔名與 `name` 一致且沒有自己宣告 `tools`、頭像為 512×512 的 PNG 或 JPG 且不超過 500 KB。

想換頭像時，把 512×512 的 `expert.png` 放到 `integrations/workbuddy/expert/avatars/`，打包會改用它（同樣會檢查尺寸與大小）。

## 研究結果（2026-11-29，讀自開放平台文件）

- **連接器可以要每位使用者填自己的值。**`connector-meta.json` 設 `"auth_mode": "token"`，另附 `token-schema.json` 描述表單（`title`、`description`、`fields[]` 必填；欄位 `key`、`label`、`type: text|password`、`required`；檢查清單要求敏感欄位用 `password` 並提供 `docUrl`）。`mcp.json` 用 `${VAR}` 引用欄位：stdio 寫在 `env`，HTTP 寫在 `headers` 或 `url`；「stdio 下用户填的值会自动平铺进子进程环境变量」。表單項目不限於權杖，「API Base URL、工作区 ID 等都可作为表单项，私有部署场景靠这类字段让用户填自己的服务地址」。值存在使用者本機。需要 `minWorkbuddyVersion` ≥ 4.23.0。來源：https://open.workbuddy.cn/docs/connector （「选择认证方式」「用户自填凭证（auth_mode: "token"）」「提交检查清单」）。
- **`mcp.json`：**`mcpServers` 只能有一個伺服器（系統取第一個）；stdio 的 `command`、`args`、`env`；`runtime: {type: "node"}` 讓 WorkBuddy 自己準備 Node，`npmRegistries` 依序 fallback（兩者 5.0.0 起）；不得在任何檔案寫死真實 Token。來源同上（「编写 MCP 配置」「版本兼容性」）。
- **Skill：**`{skill-name}/SKILL.md`，YAML frontmatter 必填 `name`、`display_name`、`display_name_en`、`description`、`description_zh`、`description_en`、`version`、`author`；子資料夾 `references/`（以 `@references/xxx.md` 引用）、`scripts/`、`templates/`。來源：https://open.workbuddy.cn/docs/skill 。連接器內的 Skill 只要求 `name`、`description`。
- **專家：**`.codebuddy-plugin/plugin.json`、`agents/<agentName>.md`、`avatars/`、`README.md`；`displayDescription.zh` 40–50 字；`tags`、`quickPrompts` 固定 3 個；`defaultInitPrompt` 必須等於第一個 `quickPrompts`；頭像 PNG（建議）或 JPG、512×512、單張不超過 500 KB；開發者不能自己加 `tools`；可以用 `dependencies.connectors` 要求使用者先連上某個已上架的連接器。來源：https://open.workbuddy.cn/docs/expert （範本 https://codebuddy-platform-1258344699.cos.ap-beijing.myqcloud.com/open/static/files/design-experts.zip ）。
- **上架流程：**發布者要先完成企業或組織認證（https://open.workbuddy.cn/docs/onboarding ），在開放平台上傳 zip，審核通過後成為「待發布」，按發布後上架；更新時遞增 `version` 再送審。解析失敗可寄 openworkbuddy@tencent.com。

## 主人上架步驟（Owner steps to list the packages）

1. **先發布 relay 的 npm 套件 `smartsell-mcp`**（另一項工作）：連接器以 `npx -y smartsell-mcp@latest` 啟動，而且需要讀 `SMARTSELL_HUB_URL`、`SMARTSELL_TOKEN` 這兩個環境變數的 relay（本分支的 `packages/agent-relay/src/cli.ts`）。
2. 確認 `connector-meta.json` 的 `source`（`smartsell`）在市集上還沒被用；被用了就改成別的 kebab-case 名稱，並同步改 `mcp.json` 的伺服器名稱與專家 `plugin.json` 的 `dependencies.connectors`（打包會檢查兩者一致）。
3. 打包：`node scripts/pack-workbuddy.mjs --author-email <發布者信箱> --author-name <合作方名稱>`，確認沒有錯誤，檢查 `build/workbuddy/` 解開的內容。
4. 在開放平台完成企業或組織認證。
5. 上傳並送審 `smartsell-connector-1.0.0.zip`。審核要求「用真實憑證驗證 MCP Server 能正常連接和調用工具」：用自己的中樞網址與一個測試用的 Agent 權杖連一次，呼叫 `smartsell_overview`，之後在網頁 Agent 頁撤銷那個權杖。連接器審核通過並發布後再做下一步（專家依賴它）。
6. 上傳並送審 `smartsell-video-publish-skill-1.0.0.zip` 與 `smartsell-post-editor-expert-1.0.0.zip`。
7. 之後每次改動：遞增對應套件的 `version`（`connector-meta.json`、Skill 的 frontmatter、`plugin.json`），重新打包再送審。

## 尚未確認（Not verified）

- 沒有在真的 WorkBuddy 上安裝這些套件，也沒有送審；平台的解析器與這裡的檢查器可能有差異（例如 frontmatter 的寫法、zip 最上層資料夾）。
- 市集的文字用繁體中文（專案慣例）；WorkBuddy 的使用者多半讀簡體中文，上架前可以考慮另做簡體版本。
- `smartsell-mcp` 還沒發布到 npm；發布之前連接器無法啟動。
