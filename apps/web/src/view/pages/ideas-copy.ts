// Owner copy for the idea-to-product pages (phase1-design E59): 繁體中文 first, English second.
type T = readonly [string, string];

export const ideasNav: T = ['新品', 'New products'];

export const ideas = {
  title: ['新品', 'New products'] as T,
  subtitle: ['從一句話的想法，到可以詢價、可以驗證需求的新品。AI 助手寫草稿，每一步都由你決定。', 'From a one-sentence idea to a product you can get quoted and test demand for. The assistant drafts; you decide every step.'] as T,
  empty: ['還沒有新品想法。對你的 AI 助手說一句話就能開始，例如：「我想做一款給露營新手用的折疊咖啡濾杯，先幫我看看市場。」', 'No product ideas yet. Start with one sentence to your AI assistant, for example: "I want to make a folding coffee dripper for first-time campers. Scan the market first."'] as T,
  emptyFilter: ['這個狀態下沒有新品想法。', 'No product ideas with this status.'] as T,
  filter: ['狀態', 'Status'] as T,
  filterOpen: ['未封存的全部', 'All except archived'] as T,
  truncated: ['只列出最近更新的 {n} 個，共 {total} 個。', 'Showing the {n} most recently updated of {total}.'] as T,
  active: ['進行中', 'Active'] as T,
  waiting: ['等你看的步驟', 'Steps waiting for you'] as T,
  overdue: ['逾期', 'Overdue'] as T,
  suppliers: ['供應商', 'Suppliers'] as T,
  overdueTitle: ['主管提醒：這些步驟過了期限', 'Supervisor: these steps are past their due date'] as T,
  overdueRow: ['{name} · {step}（期限 {due}）', '{name} · {step} (due {due})'] as T,
  withOwner: ['等你核准', 'waiting for your approval'] as T,
  withAgent: ['等 AI 助手交草稿', 'waiting for the assistant\'s draft'] as T,
  stepOf: ['第 {n}/9 步', 'Step {n} of 9'] as T,
  approvedOf: ['已核准 {n}/9', '{n} of 9 approved'] as T,
  score: ['機會分數', 'Opportunity score'] as T,
  noScore: ['還沒評分', 'Not scored'] as T,
  evidence: ['證據', 'Evidence'] as T,
  margin: ['毛利', 'Gross margin'] as T,
  noMargin: ['還沒算', 'Not calculated'] as T,
  rule: ['門檻 {pct}', 'rule {pct}'] as T,
  clears: ['過門檻', 'Clears the rule'] as T,
  below: ['低於門檻', 'Below the rule'] as T,
  demand: ['需求驗證', 'Demand test'] as T,
  shortlisted: ['入選', 'Shortlisted'] as T,
  estimate: ['估算', 'Estimate'] as T,
  fromQuote: ['依報價', 'From a quote'] as T,
  incomplete: ['缺成本', 'Cost missing'] as T,
  aiDraft: ['AI 草稿', 'AI draft'] as T,
  yours: ['你寫的', 'Yours'] as T,
  defaultValue: ['預設值', 'Default'] as T,
  back: ['回新品列表', 'Back to new products'] as T,
  notOwner: ['只有擁有者或管理員可以做這些決定。', 'Only an owner or admin can make these decisions.'] as T,

  settingsTitle: ['新品設定', 'Product idea settings'] as T,
  settingsHint: ['毛利門檻是你自己的規則：每個新品的毛利都會跟它比。受眾會交給 AI 助手當作研究的依據。', 'The margin rule is your own rule: every idea\'s margin is compared with it. The audience is given to the assistant as the basis of its research.'] as T,
  marginRule: ['毛利門檻（%）', 'Margin rule (%)'] as T,
  currency: ['預設幣別', 'Default currency'] as T,
  audience: ['你的受眾（賣給誰）', 'Your audience (who you sell to)'] as T,
  audiencePlaceholder: ['例如：25–40 歲、週末露營、在 TikTok 看裝備開箱的人', 'For example: 25–40, weekend campers who watch gear unboxings on TikTok'] as T,
  saved: ['已儲存。', 'Saved.'] as T,
  directory: ['供應商名錄（{n}）', 'Supplier directory ({n})'] as T,
  directoryEmpty: ['還沒有供應商。AI 助手在「找工廠與詢價」那一步會把候選名單加進來。', 'No suppliers yet. The assistant adds candidates in the sourcing step.'] as T,
  onIdeas: ['用在：{names}', 'On: {names}'] as T,
  quotesCount: ['{n} 份報價', '{n} quotes'] as T,

  // Detail
  yourTurn: ['等你決定', 'Waiting for you'] as T,
  nothingForYou: ['現在沒有等你決定的事。', 'Nothing is waiting for you right now.'] as T,
  agentNext: ['AI 助手接下來會做', 'What the assistant does next'] as T,
  agentNextHint: ['對 AI 助手說「繼續做這個新品」，它會從這裡接手。', 'Tell your assistant "continue this product idea" and it picks up here.'] as T,
  agentIdle: ['AI 助手目前沒有待辦。', 'The assistant has nothing to do right now.'] as T,
  returnedNote: ['你退回時寫的：{note}', 'Your note when you returned it: {note}'] as T,
  audienceLabel: ['受眾', 'Audience'] as T,
  audienceFromWorkspace: ['（來自新品設定）', '(from the settings)'] as T,
  audienceNone: ['沒有描述受眾。AI 助手不會自己編一個。', 'No audience described. The assistant will not invent one.'] as T,
  markets: ['市場', 'Markets'] as T,
  category: ['類別', 'Category'] as T,
  steps: ['9 個步驟', 'The 9 steps'] as T,
  role: ['負責角色', 'Role'] as T,
  due: ['期限', 'Due'] as T,
  setDue: ['設定期限', 'Set due date'] as T,
  clearDue: ['清除期限', 'Clear due date'] as T,
  approve: ['核准', 'Approve'] as T,
  returnIt: ['退回修改', 'Return for changes'] as T,
  returnNote: ['要改什麼？（AI 助手會照這段話修改）', 'What should change? (the assistant follows this note)'] as T,
  sendBack: ['送出退回', 'Return it'] as T,
  cancel: ['取消', 'Cancel'] as T,
  overdueBadge: ['逾期', 'Overdue'] as T,
  ownerNote: ['你的備註：{note}', 'Your note: {note}'] as T,
  shortlist: ['加入入選名單', 'Add to shortlist'] as T,
  unshortlist: ['移出入選名單', 'Remove from shortlist'] as T,

  decision: ['最後決定', 'Decision'] as T,
  decisionHint: ['做不做由你決定，SmartSell 不會擋你。下面是還沒核准的步驟，決定前可以先看一眼。', 'Whether to go ahead is your decision; SmartSell never blocks it. The steps below are not approved yet; look before you decide.'] as T,
  allApproved: ['9 個步驟都核准了。', 'All 9 steps are approved.'] as T,
  notApproved: ['還沒核准：{steps}', 'Not approved yet: {steps}'] as T,
  reason: ['理由（選填）', 'Reason (optional)'] as T,
  go: ['決定做', 'Go'] as T,
  noGo: ['不做', 'No-go'] as T,
  park: ['先擱著', 'Park'] as T,
  archive: ['封存', 'Archive'] as T,
  reopen: ['重新開啟', 'Reopen'] as T,
  decided: ['{decision}（{at}）', '{decision} ({at})'] as T,
  closedHint: ['這個新品想法已經做了決定，草稿不能再改。要繼續請重新開啟。', 'This idea has been decided; its drafts can no longer change. Reopen it to continue.'] as T,

  research: ['市場證據與評分', 'Market evidence and score'] as T,
  noEvidence: ['還沒有證據。', 'No evidence yet.'] as T,
  evidenceHint: ['每一筆都是 AI 助手實際打開過的來源。點開連結自己看。', 'Each item is a source the assistant actually opened. Follow the link to check it yourself.'] as T,
  observed: ['觀察日 {date}', 'observed {date}'] as T,
  scoreHint: ['分數由 SmartSell 依固定權重計算，只描述證據，不是建議。沒有引用證據的評分最高算 50；沒評的項目算 50。', 'SmartSell computes the score with fixed weights. It describes the evidence and is not a recommendation. A score that cites no evidence counts as 50 at most; an unscored dimension counts as 50.'] as T,
  weight: ['權重 {pct}', 'weight {pct}'] as T,
  given: ['AI 給 {n}', 'assistant gave {n}'] as T,
  cappedNoEvidence: ['沒有引用證據，算 50', 'no evidence cited, counted as 50'] as T,
  notScored: ['沒評，算 50', 'not scored, counted as 50'] as T,
  cites: ['引用 {refs}', 'cites {refs}'] as T,

  concept: ['產品概念', 'Product concept'] as T,
  noConcept: ['還沒有概念。', 'No concept yet.'] as T,
  differentiator: ['差異', 'What makes it different'] as T,
  imagePending: ['概念圖處理中…', 'Preparing the concept image…'] as T,
  imageAlt: ['概念圖', 'Concept image'] as T,

  spec: ['規格', 'Specification'] as T,
  noSpec: ['還沒有規格。', 'No specification yet.'] as T,
  specVersion: ['第 {n} 版 · {date}', 'Version {n} · {date}'] as T,
  mustHaves: ['一定要', 'Must-haves'] as T,
  openQuestions: ['還不知道的事', 'Open questions'] as T,

  compliance: ['合規風險提示', 'Compliance flags'] as T,
  noFlags: ['目前沒有提示。這不代表合法，只代表規則表裡沒有對上的項目。', 'No flags right now. That does not mean lawful; only that nothing in the rules table matched.'] as T,
  traits: ['產品特性', 'Traits'] as T,
  claims: ['文案會寫的宣稱', 'Claims the listing would make'] as T,
  matched: ['出現在：「{text}」', 'Raised by: "{text}"'] as T,
  noRules: ['這些市場沒有規則資料：{markets}', 'No rules data for these markets: {markets}'] as T,

  economics: ['成本與毛利', 'Unit economics'] as T,
  noEconomics: ['還沒有成本資料。', 'No cost data yet.'] as T,
  price: ['售價', 'Target price'] as T,
  unitCost: ['單位成本', 'Unit cost'] as T,
  landed: ['到岸成本', 'Landed cost'] as T,
  selling: ['銷售費用', 'Selling costs'] as T,
  profit: ['單位毛利', 'Gross profit per unit'] as T,
  maxCost: ['要過門檻，單位成本最高', 'Highest unit cost that clears the rule'] as T,
  firstOrder: ['首批成本（{n} 件）', 'First order cost ({n} units)'] as T,
  breakeven: ['回本件數', 'Break-even units'] as T,
  afterMarketing: ['扣掉每件行銷費後', 'After marketing per unit'] as T,
  notIncluded: ['沒算進去的成本（沒人給數字，所以實際毛利會更低）：{fields}', 'Costs not included (nobody gave a number, so the real margin is lower): {fields}'] as T,
  missingCost: ['缺單位成本，還算不出毛利。', 'The unit cost is missing, so the margin cannot be calculated yet.'] as T,
  untilQuote: ['這是估算，等工廠報價後才是實際數字。', 'This is an estimate until a supplier quotes.'] as T,
  quoteBasis: ['依 {supplier} 的報價計算。', 'Calculated from {supplier}\'s quote.'] as T,
  sources: ['數字來源：{text}', 'Where the numbers come from: {text}'] as T,

  sourcing: ['供應商與報價', 'Suppliers and quotes'] as T,
  noSuppliers: ['還沒有候選供應商。', 'No candidate suppliers yet.'] as T,
  sourcingHint: ['SmartSell 不會聯絡任何供應商。詢價信由你自己寄，收到回覆後交給 AI 助手記錄。', 'SmartSell never contacts a supplier. You send the enquiry yourself, then give the replies to the assistant to record.'] as T,
  checked: ['查過的事：{text}', 'What was checked: {text}'] as T,
  chosen: ['已選這家', 'Chosen'] as T,
  choose: ['選這家', 'Choose this supplier'] as T,
  clearChoice: ['取消選擇', 'Clear the choice'] as T,
  noFormalQuote: ['還沒有正式報價', 'No formal quote yet'] as T,
  publicPrice: ['公開頁面參考價', 'Public listing price'] as T,
  formalQuote: ['正式報價', 'Formal quote'] as T,
  quoteLine: ['{price}／件', '{price} per unit'] as T,
  moq: ['最低訂量 {n}', 'MOQ {n}'] as T,
  leadTime: ['交期 {n} 天', 'lead time {n} days'] as T,
  tooling: ['模具 {v}', 'tooling {v}'] as T,
  sample: ['樣品 {v}', 'sample {v}'] as T,
  validUntil: ['有效到 {date}', 'valid until {date}'] as T,
  oldSpec: ['依舊版規格', 'On an older specification'] as T,

  documents: ['文件', 'Documents'] as T,
  noDocuments: ['還沒有文件。', 'No documents yet.'] as T,
  version: ['第 {n} 版', 'Version {n}'] as T,
  draft: ['草稿', 'Draft'] as T,
  sent: ['已寄出', 'Sent'] as T,
  sentOn: ['你在 {date} 寄出（{via}）', 'You sent it on {date} ({via})'] as T,
  outdated: ['規格在這封信之後改過，報價基準不同。', 'The specification changed after this was written, so quotes are on a different basis.'] as T,
  copy: ['複製全文', 'Copy text'] as T,
  copied: ['已複製。', 'Copied.'] as T,
  markSent: ['我已經自己寄出', 'I sent it myself'] as T,
  sentVia: ['寄送方式', 'Sent by'] as T,
  enquiryHint: ['SmartSell 不會幫你寄。請自己讀過、自己寄出，再回來按這個按鈕。', 'SmartSell does not send it. Read it, send it yourself, then come back and press this button.'] as T,
  to: ['給 {supplier}', 'To {supplier}'] as T,

  demandTitle: ['需求驗證', 'Demand test'] as T,
  noTest: ['還沒有需求驗證。AI 助手會先跟你一起寫測試貼文，用 SmartSell 發出去，再看真實數字。', 'No demand test yet. The assistant writes test posts with you, publishes them through SmartSell, then reads the real numbers.'] as T,
  hypothesis: ['要驗證的假設', 'Hypothesis'] as T,
  thresholds: ['門檻：瀏覽 {views} 次以上、互動率 {rate} 以上、購買意願 {intent} 個以上', 'Thresholds: at least {views} views, engagement rate {rate}, {intent} signs of intent'] as T,
  endsOn: ['測試到 {date}', 'runs until {date}'] as T,
  changedAfter: ['門檻在看到結果之後改過。', 'The thresholds were changed after results came in.'] as T,
  testPosts: ['測試貼文', 'Test posts'] as T,
  notPublished: ['還沒發出', 'Not published'] as T,
  notRead: ['還沒讀數字', 'Numbers not read'] as T,
  viewsN: ['瀏覽 {n}', '{n} views'] as T,
  viewsUnknown: ['瀏覽數未知', 'views unknown'] as T,
  engagementsN: ['互動 {n}', '{n} engagements'] as T,
  readAt: ['讀於 {at}', 'read {at}'] as T,
  totals: ['合計：瀏覽 {views}、互動率 {rate}、購買意願 {intent}（你記錄的 {owner} + 留言 {comments}）', 'Totals: {views} views, engagement rate {rate}, {intent} signs of intent ({owner} you recorded + {comments} comments)'] as T,
  unknown: ['未知', 'unknown'] as T,
  signals: ['你自己數到的真實需求', 'Real demand you counted yourself'] as T,
  signalsHint: ['預購、登記、私訊想買的人數。只有你能填，AI 助手不能。每一類填目前的總數。', 'Pre-orders, sign-ups, people who wrote to buy. Only you can enter these; the assistant cannot. Enter the current total for each kind.'] as T,
  signalKind: ['類別', 'Kind'] as T,
  signalCount: ['目前總數', 'Current total'] as T,
  signalNote: ['備註（選填）', 'Note (optional)'] as T,
  record: ['記錄', 'Record'] as T,
  why: ['原因', 'Why'] as T,
} as const;

export const stepStatusText: Record<string, T> = {
  todo: ['還沒開始', 'Not started'], draft: ['草稿，等你看', 'Draft, waiting for you'], approved: ['已核准', 'Approved'], returned: ['已退回，等修改', 'Returned for changes'],
};
export const ideaStatusText: Record<string, T> = {
  active: ['進行中', 'Active'], go: ['決定做', 'Go'], no_go: ['不做', 'No-go'], parked: ['擱置', 'Parked'], archived: ['已封存', 'Archived'],
};
export const decisionText: Record<string, T> = { go: ['決定做', 'Go'], no_go: ['不做', 'No-go'], park: ['先擱著', 'Parked'], archive: ['封存', 'Archived'] };
export const stepText: Record<string, T> = {
  brief: ['想法與受眾', 'Idea and audience'], scan: ['趨勢掃描', 'Market scan'], score: ['機會評分', 'Opportunity score'], concept: ['產品概念', 'Product concept'],
  spec: ['規格包', 'Specification'], compliance: ['合規檢查', 'Compliance check'], economics: ['成本與毛利', 'Unit economics'],
  sourcing: ['找工廠與詢價', 'Sourcing and enquiry'], demand: ['需求驗證', 'Demand test'],
};
export const roleText: Record<string, T> = {
  supervisor: ['主管', 'Supervisor'], trend_scout: ['趨勢偵察員', 'Trend scout'], market_analyst: ['市場分析師', 'Market analyst'], product_designer: ['產品設計師', 'Product designer'],
  spec_engineer: ['規格工程師', 'Spec engineer'], compliance_manager: ['合規經理', 'Compliance manager'], finance: ['財務', 'Finance'], sourcing_manager: ['採購經理', 'Sourcing manager'],
  copywriter: ['文案', 'Copywriter'], marketer: ['行銷', 'Marketer'], demand_analyst: ['需求分析師', 'Demand analyst'],
};
export const evidenceLevelText: Record<string, T> = {
  none: ['沒有證據', 'No evidence'], thin: ['證據很少', 'Thin evidence'], some: ['有一些證據', 'Some evidence'], strong: ['證據充足', 'Strong evidence'],
};
export const evidenceKindText: Record<string, T> = {
  search_trend: ['搜尋趨勢', 'Search trend'], marketplace: ['電商平台', 'Marketplace'], social_post: ['社群貼文', 'Social post'], own_metrics: ['自己的貼文數字', 'Own post metrics'],
  competitor: ['競品', 'Competitor'], review: ['評論', 'Review'], forum: ['論壇', 'Forum'], supplier: ['供應商', 'Supplier'], other: ['其他', 'Other'],
};
export const dimensionText: Record<string, T> = {
  demand: ['需求', 'Demand'], competition: ['競爭（100 = 競爭少）', 'Competition (100 = little)'], fit: ['與受眾的契合', 'Fit with the audience'], supply: ['供應（好不好做、好不好運）', 'Supply (ease of making and shipping)'],
};
export const verdictText: Record<string, T> = {
  no_test: ['還沒驗證', 'Not tested'], cannot_tell: ['還看不出來', 'Cannot tell yet'], wanted: ['有人要', 'People want it'], not_wanted: ['看起來沒人要', 'People do not seem to want it'],
};
export const verdictReasonText: Record<string, T> = {
  no_test_posts: ['還沒有連結測試貼文。', 'No test posts are linked yet.'],
  posts_not_published: ['測試貼文還沒發出去。', 'The test posts are not published yet.'],
  metrics_not_read: ['貼文發了，但還沒讀到數字。', 'The posts are published but their numbers have not been read.'],
  views_unknown: ['平台頁面沒有顯示瀏覽數，所以不知道有多少人看到。', 'The platform page did not show a view count, so reach is unknown.'],
  not_enough_views: ['看到的人還不夠多，下不了結論。', 'Not enough people have seen it to conclude anything.'],
  test_still_running: ['測試還沒結束，現在說「沒人要」太早。', 'The test is still running; it is too early to say nobody wants it.'],
  intent_met: ['表示想買的人數達到門檻。', 'Enough people showed intent to buy.'],
  intent_and_engagement_met: ['表示想買的人數和互動率都達到門檻。', 'Both intent to buy and engagement reached the thresholds.'],
  enough_views_no_intent_low_engagement: ['夠多人看到了，但想買的人和互動率都沒到門檻。', 'Enough people saw it, but neither intent nor engagement reached the thresholds.'],
  engagement_without_intent: ['有互動，但沒有足夠的人表示想買。', 'There is engagement, but not enough people showed intent to buy.'],
  thresholds_changed_after_results: ['注意：門檻在看到結果之後改過。', 'Note: the thresholds were changed after results came in.'],
};
export const signalKindText: Record<string, T> = {
  preorder: ['預購', 'Pre-orders'], signup: ['登記', 'Sign-ups'], waitlist: ['候補名單', 'Waitlist'], message: ['私訊想買', 'Messages asking to buy'],
};
export const sentViaText: Record<string, T> = { email: ['電子郵件', 'Email'], platform_message: ['平台站內信', 'Platform message'], chat: ['通訊軟體', 'Chat app'], other: ['其他', 'Other'] };
export const documentKindText: Record<string, T> = {
  spec_pack: ['規格包', 'Spec pack'], listing: ['商品文案', 'Listing'], supplier_enquiry: ['詢價信', 'Supplier enquiry'], compliance_memo: ['合規備忘', 'Compliance memo'], decision_brief: ['決策簡報', 'Decision brief'],
};
export const supplierKindText: Record<string, T> = {
  manufacturer: ['工廠', 'Manufacturer'], trading_company: ['貿易商', 'Trading company'], unknown: ['未確認是工廠還是貿易商', 'Not confirmed as factory or trader'],
};
export const traitText: Record<string, T> = {
  food_contact: ['接觸食品', 'Food contact'], radio: ['無線電（藍牙、Wi-Fi）', 'Radio (Bluetooth, Wi-Fi)'], mains_powered: ['插電', 'Mains powered'], lithium_battery: ['鋰電池', 'Lithium battery'],
  electronics: ['電子產品', 'Electronics'], children: ['兒童用品', 'For children'], toy: ['玩具', 'Toy'], cosmetic: ['化妝品', 'Cosmetic'], textile: ['紡織品', 'Textile'], pet: ['寵物用品', 'Pet product'],
  pet_food: ['寵物食品', 'Pet food'], chemical: ['化學品', 'Chemical'], connected: ['連網裝置', 'Connected device'], health_claim: ['健康宣稱', 'Health claim'],
  antimicrobial_claim: ['抗菌宣稱', 'Antimicrobial claim'], eco_claim: ['環保宣稱', 'Environmental claim'],
};
export const costFieldText: Record<string, T> = {
  packaging_cost: ['包裝', 'packaging'], inbound_shipping: ['頭程運費', 'inbound shipping'], duty_rate: ['關稅', 'duty'], fulfilment_cost: ['出貨費', 'fulfilment'],
  platform_fee_rate: ['平台抽成', 'platform fee'], payment_fee_rate: ['金流手續費', 'payment fee'], return_rate: ['退貨', 'returns'],
};
export const specFieldText: Record<string, T> = {
  intended_use: ['用途', 'Intended use'], materials: ['材質', 'Materials'], dimensions: ['尺寸', 'Dimensions'], performance: ['性能', 'Performance'],
  packaging: ['包裝', 'Packaging'], branding: ['品牌標示', 'Branding'], quantity: ['首批數量', 'First-order quantity'], timing: ['時程', 'Timing'],
};
export const ownerActionText: Record<string, T> = {
  review_step: ['看過「{step}」的草稿，核准或退回', 'Review the draft of "{step}": approve or return it'],
  send_enquiry: ['讀過並自己寄出詢價信：{title}', 'Read and send the enquiry yourself: {title}'],
  choose_supplier: ['有報價了，選一家供應商（毛利會改用它的報價）', 'Quotes are in: choose a supplier (the margin then uses its quote)'],
  decide: ['做最後決定：做、不做，或先擱著', 'Make the decision: go, no-go or park'],
  reopen: ['這個想法已經結束。要繼續請重新開啟。', 'This idea is closed. Reopen it to continue.'],
};
