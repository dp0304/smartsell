---
name: smartsell-video-publish
display_name: SmartSell 影片發布與查回
display_name_en: SmartSell Video Publishing
description: {{skill_description:smartsell-video-publish}}
description_zh: 用 SmartSell 把一支影片排程到自己的 X 與 TikTok 帳號：各平台文案分開寫、不超過上限，並查回每則貼文的狀態與網址。
description_en: Schedule one video to your own X and TikTok accounts through SmartSell, with a caption that fits each platform, and check every post's status and link.
examples_zh:
  - "把 ~/Movies/lure.mp4 明天 9:00 發到 X 和 TikTok，文案：「新路亞實測 🎣」"
  - "X 那則的文案太長了，幫我縮成一版給我確認"
  - "昨天排的貼文發出去了嗎？給我網址"
examples_en:
  - "Post ~/Movies/lure.mp4 to X and TikTok tomorrow at 9:00 with the caption \"New lure test 🎣\""
  - "The X caption is too long; shorten it and show me before scheduling"
  - "Did yesterday's posts go out? Give me the links"
version: 1.0.0
author: {{author}}
---

{{skill:smartsell-video-publish}}

## SmartSell 的規則與工具（Rules and tools）

這份 Skill 需要 SmartSell 連接器（或在「連接器 → 自定義連接器」手動加入的 SmartSell relay）。This skill needs the SmartSell connector, or the SmartSell relay added as a custom connector.

- SmartSell 的伺服器說明原文（WorkBuddy 不會交給模型）：@references/hub-rules.md
- 每個工具的用途與參數：@references/tools.md
