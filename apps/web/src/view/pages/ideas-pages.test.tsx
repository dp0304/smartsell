// E59 web pages: the product ideas board and one idea with its 9 steps. Everything the assistant wrote is shown as a
// labelled draft and as plain data; approving a step, shortlisting, choosing a supplier, marking an enquiry sent, recording
// pre-orders and the go / no-go decision are buttons only an owner or admin sees. Rendered to static markup, zh-Hant and English.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ViewLang } from '@smartsell/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { viewKey } from '../data/keys';
import type { IdeaDetailView, IdeaStepKey, IdeaStepStatus, IdeaSummaryView, IdeasBoardView } from './ideas-types';

registerHooks({ load: (url, context, next) => url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context) });
process.env.TZ = 'Asia/Shanghai';
const globals = globalThis as unknown as { localStorage?: unknown; document?: unknown; window?: unknown };
const storage = new Map<string, string>();
globals.localStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) };
globals.document ??= { documentElement: {} };
globals.window ??= { location: { origin: 'https://hub.example.ts.net', pathname: '/app/w1/ideas', search: '', hash: '' } };

const ws = 'w1';
const base = `/app/${ws}`;
const STEPS: [IdeaStepKey, string, string, string][] = [['brief', '想法與受眾', 'Idea and audience', 'supervisor'], ['scan', '趨勢掃描', 'Market scan', 'trend_scout'],
  ['score', '機會評分', 'Opportunity score', 'market_analyst'], ['concept', '產品概念', 'Product concept', 'product_designer'], ['spec', '規格包', 'Specification', 'spec_engineer'],
  ['compliance', '合規檢查', 'Compliance check', 'compliance_manager'], ['economics', '成本與毛利', 'Unit economics', 'finance'],
  ['sourcing', '找工廠與詢價', 'Sourcing and enquiry', 'sourcing_manager'], ['demand', '需求驗證', 'Demand test', 'marketer']];

const summary = (over: Partial<IdeaSummaryView> = {}): IdeaSummaryView => ({
  idea_id: 'i-1', name: '折疊咖啡濾杯', idea: '給露營新手用的折疊咖啡濾杯', category: 'outdoor', markets: ['US', 'EU'], status: 'active', shortlisted: true,
  step: { step: 'scan', status: 'draft' }, steps_approved: 1, steps_draft: 2, opportunity_score: 62, evidence_level: 'some', evidence_count: 3,
  gross_margin: 0.48, margin_basis: 'estimate', clears_rule: false, target_price: 29, currency: 'USD', demand_verdict: 'cannot_tell', waiting_for_owner: 2,
  overdue: [{ step: 'scan', due_on: '2026-12-01', with: 'owner' }], decision: null, image_media_id: null, updated_at: '2026-12-06T08:00:00Z', web_url: 'https://hub/app/w1/ideas/i-1', ...over,
});
const board = (over: Partial<IdeasBoardView> = {}): IdeasBoardView => ({
  ideas: [summary()], total: 1, truncated: false, settings: { margin_rule: 0.55, currency: 'USD', audience: '週末露營的人' }, suppliers: 2,
  supervisor: { active: 1, waiting_for_owner: 2, overdue: [{ idea_id: 'i-1', name: '折疊咖啡濾杯', step: 'scan', due_on: '2026-12-01', with: 'owner' }] }, ...over,
});
const statuses: Partial<Record<IdeaStepKey, IdeaStepStatus>> = { brief: 'approved', scan: 'draft', score: 'draft', concept: 'returned' };
const detail = (over: Partial<IdeaDetailView> = {}): IdeaDetailView => ({
  ...summary(),
  audience: '週末露營的人', audience_source: 'workspace', created_by: 'agent',
  steps: STEPS.map(([step, zh, en, role]) => ({ step, name_zh: zh, name_en: en, role, status: statuses[step] ?? 'todo', updated_at: '2026-12-05T08:00:00Z',
    authorship: statuses[step] ? 'agent' : null, reviewed_at: null, note: step === 'concept' ? '名字太長' : null, due_on: step === 'scan' ? '2026-12-01' : null, overdue: step === 'scan' })),
  research: {
    evidence: [
      { ref: 'ev1', kind: 'marketplace', title: 'Amazon best sellers <b>camp</b>', finding: 'Top 5 drippers have 2,000+ reviews', url: 'https://www.amazon.com/bestsellers', observed_on: '2026-12-01', added_at: '2026-12-01T00:00:00Z' },
      { ref: 'ev2', kind: 'forum', title: 'Reddit thread', finding: 'People complain about bulk', url: 'javascript:alert(1)', observed_on: null, added_at: '2026-12-01T00:00:00Z' },
    ],
    summary: '有需求，但競品很多。',
    score: { score: 62, weights: { demand: 0.35, competition: 0.2, fit: 0.2, supply: 0.25 }, evidence_level: 'some', defaults: ['supply'], unsupported: ['fit'],
      dimensions: {
        demand: { score: 80, given: 80, source: 'given', supported: true, evidence_refs: ['ev1'], note: null },
        competition: { score: 40, given: 40, source: 'given', supported: true, evidence_refs: ['ev1', 'ev2'], note: null },
        fit: { score: 50, given: 90, source: 'given', supported: false, evidence_refs: [], note: null },
        supply: { score: 50, given: null, source: 'default', supported: false, evidence_refs: [], note: null },
      } },
  },
  concept: { name: 'FoldBrew', pitch: '一手就能收的濾杯', features: ['折疊後 2 公分', '不鏽鋼'], differentiator: '比競品輕一半', image_media_id: null, image: null },
  spec: { version: 2, dated: '2026-12-04T00:00:00Z', materials: '304 不鏽鋼', dimensions: '10 × 10 × 2 cm', must_haves: ['食品級材質'], open_questions: ['濾紙尺寸'] },
  compliance: { traits: ['food_contact'], claims: ['antibacterial'], notes: null, markets_without_rules: [],
    flags: [{ id: 'us-food-contact', market: 'US', trait: 'food_contact', regime: 'FDA 21 CFR 170–189', check_zh: '向工廠要食品接觸材質的測試報告。', check_en: 'Ask the factory for food-contact test reports.' },
      { id: 'claim-antimicrobial', market: 'US', trait: 'claim', regime: 'FIFRA', check_zh: '抗菌宣稱可能需要登記。', check_en: 'An antimicrobial claim may need registration.', matched: 'antibacterial' }],
    disclaimer: { zh: '這些是「該去查什麼」的提示，不是法律意見。', en: 'These flags say what to look into; they are not legal advice.' } },
  economics: { currency: 'USD', target_price: 29, basis: 'estimate', gross_margin: 0.48, clears_rule: false, margin_rule: 0.55, unit_cost: 9, landed_cost: 10.5, selling_costs: 4.58,
    gross_profit: 13.92, max_unit_cost_for_rule: 7.2, marketing_cost: null, contribution_after_marketing: null, one_off_costs: 1200, first_order_units: 500, first_order_cost: 6450,
    breakeven_units: 87, missing: [], not_included: ['return_rate', 'duty_rate'], quote: null, sources: '1688 公開價' },
  sourcing: {
    suppliers: [{ supplier_id: 's-1', name: 'Yongkang Steel', kind: 'manufacturer', location: 'Zhejiang', url: 'https://example.com/yk', contact: null, checked: '有出口紀錄', added_by: 'agent' },
      { supplier_id: 's-2', name: 'Ningbo Trade', kind: 'trading_company', location: null, url: null, contact: null, checked: null, added_by: 'agent' }],
    quotes: [{ quote_id: 'q-1', supplier_id: 's-1', supplier_name: 'Yongkang Steel', unit_price: 8.2, currency: 'USD', quantity: 500, moq: 500, tooling_cost: 1200, sample_cost: 60, lead_time_days: 30,
      incoterm: 'FOB', incoterm_place: 'Ningbo', valid_until: '2027-01-15', includes: null, source: 'owner_forwarded', spec_version: 1, recorded_at: '2026-12-05T00:00:00Z', chosen: false },
    { quote_id: 'q-2', supplier_id: 's-2', supplier_name: 'Ningbo Trade', unit_price: 7.5, currency: 'USD', quantity: null, moq: null, tooling_cost: null, sample_cost: null, lead_time_days: null,
      incoterm: null, incoterm_place: null, valid_until: null, includes: null, source: 'public_listing', spec_version: null, recorded_at: '2026-12-05T00:00:00Z', chosen: false }],
    chosen_supplier_id: null },
  documents: [
    { document_id: 'd-1', kind: 'supplier_enquiry', title: '詢價：FoldBrew', version: 1, versions: 1, supplier_id: 's-1', status: 'draft', authorship: 'agent', sent_at: null, sent_via: null,
      spec_version: 1, outdated: true, updated_at: '2026-12-04T00:00:00Z', markdown: '# RFQ\n<script>alert(1)</script>\nPlease quote 500 units.', truncated: false },
    { document_id: 'd-2', kind: 'supplier_enquiry', title: '詢價：Ningbo', version: 2, versions: 2, supplier_id: 's-2', status: 'sent', authorship: 'agent', sent_at: '2026-12-05T00:00:00.000Z', sent_via: 'email',
      spec_version: 2, outdated: false, updated_at: '2026-12-05T00:00:00Z', markdown: 'Hello', truncated: false },
    { document_id: 'd-3', kind: 'decision_brief', title: '決策簡報', version: 1, versions: 1, supplier_id: null, status: 'draft', authorship: 'agent', sent_at: null, sent_via: null,
      spec_version: null, outdated: false, updated_at: '2026-12-05T00:00:00Z', markdown: 'Score 62.', truncated: false }],
  demand: { hypothesis: '露營新手願意預購', plan: { min_views: 1000, min_engagement_rate: 0.03, min_intent: 10, ends_on: '2026-12-20', changed_after_results: false }, thresholds_default: ['min_views'],
    posts: [{ post_id: 'p-11111111', published: true, read_at: '2026-12-06T00:00:00Z', views: null, engagements: 12, provider: 'x', url: 'https://x.com/makemylure/status/1', read_at_local: '2026-12-06 08:00', web_url: '' },
      { post_id: 'p-22222222', published: false, read_at: null, views: null, engagements: null, provider: 'tiktok', url: null, read_at_local: null, web_url: '' }],
    signals: [{ kind: 'preorder', count: 4, note: '表單', recorded_at: '2026-12-06T00:00:00Z' }], intent_comments: [{ post_id: 'p-11111111', comment_ref: '101' }],
    verdict: 'cannot_tell', reasons: ['views_unknown'],
    totals: { posts: 2, posts_published: 1, posts_read: 1, views: null, engagements: null, engagement_rate: null, intent_owner: 4, intent_comments: 1, intent: 5 } },
  margin_rule: 0.55,
  next_for_agent: [{ step: 'concept', role: 'product_designer', role_name: 'Product designer', tool: 'idea_define', returned_note: '名字太長' },
    { document: 'spec_pack', role: 'spec_engineer', role_name: 'Spec engineer', tool: 'idea_document' }],
  waiting_for_owner_actions: [{ action: 'review_step', step: 'scan', overdue_since: '2026-12-01' }, { action: 'send_enquiry', document_id: 'd-1', title: '詢價：FoldBrew' }, { action: 'choose_supplier' }, { action: 'decide' }],
  ...over,
});

async function render(page: 'board' | 'detail', data: unknown, options: { lang?: 'zh' | 'en'; role?: string } = {}) {
  const { useCopy } = await import('../../i18n');
  const { ViewContext } = await import('../data/use-view');
  const { IdeasPage } = await import('./IdeasPage');
  const { IdeaDetailBody } = await import('./IdeaPage');
  const lang = options.lang ?? 'zh';
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  if (page === 'board') client.setQueryData(viewKey(ws, '/views/ideas', {}), { data });
  const workspace = { id: ws, name: 'MakeMyLure', role: options.role ?? 'owner' };
  const session = { user: { id: 'owner-1', name: 'Owner' }, workspaces: [workspace], csrf_token: 'csrf' };
  function Localized({ children }: { children: React.ReactNode }) { useCopy().setLanguage(lang === 'en' ? 'en' : 'zh-Hant'); return <>{children}</>; }
  return renderToStaticMarkup(<QueryClientProvider client={client}><MemoryRouter initialEntries={[`${base}/ideas`]}><ViewLang lang={lang}>
    <ViewContext.Provider value={{ ws, base, session, workspace } as never}><Localized>
      {page === 'board' ? <IdeasPage /> : <IdeaDetailBody idea={data as IdeaDetailView} />}
    </Localized></ViewContext.Provider></ViewLang></MemoryRouter></QueryClientProvider>);
}
const visible = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(match => visible(match[1]!).trim());

test('board: each idea shows its step, score, margin against the rule as an estimate, the verdict and what the supervisor found late', async () => {
  const out = await render('board', board());
  const text = visible(out);
  assert.match(out, /href="\/app\/w1\/ideas\/i-1"/);
  assert.match(text, /折疊咖啡濾杯/);
  assert.match(text, /第 2\/9 步/);
  assert.match(text, /62\s*\/ 100/);
  assert.match(text, /有一些證據 · 3/);
  assert.match(text, /48%\s*門檻 55%\s*低於門檻\s*估算/, 'the margin is compared with the owner\'s rule and labelled an estimate');
  assert.match(text, /還看不出來/);
  assert.match(text, /入選/);
  assert.match(text, /主管提醒：這些步驟過了期限/);
  assert.match(text, /折疊咖啡濾杯 · 趨勢掃描（期限 2026-12-01）\s*· 等你核准/);
  // The owner's own rules are editable by the owner.
  assert.match(text, /毛利門檻（%）/);
  assert.match(out, /value="55"/);
  assert.ok(buttons(out).includes('儲存'));
});

test('board: a member sees the rules but cannot change them; an empty board says how to start', async () => {
  const member = await render('board', board(), { role: 'editor' });
  assert.ok(!buttons(member).includes('儲存'));
  assert.match(visible(member), /毛利門檻（%） 55% · USD · 週末露營的人/);
  const empty = await render('board', board({ ideas: [], total: 0, supervisor: { active: 0, waiting_for_owner: 0, overdue: [] } }));
  assert.match(visible(empty), /還沒有新品想法。對你的 AI 助手說一句話就能開始/);
});

test('detail: drafts are labelled as the assistant\'s, and only a step with a draft can be approved or returned', async () => {
  const out = await render('detail', detail());
  const text = visible(out);
  assert.match(text, /趨勢掃描\s*草稿，等你看\s*AI 草稿\s*負責角色：趨勢偵察員\s*期限 2026-12-01 · 逾期/);
  assert.match(text, /產品概念\s*已退回，等修改/);
  assert.match(text, /你的備註：名字太長/);
  const all = buttons(out);
  // scan + score are drafts and concept is returned: three approve buttons; six steps have nothing to approve.
  assert.equal(all.filter(label => label === '核准').length, 3);
  // brief (approved) + scan + score (drafts) can be returned.
  assert.equal(all.filter(label => label === '退回修改').length, 3);
  assert.match(text, /等你決定/);
  assert.match(text, /看過「趨勢掃描」的草稿，核准或退回\s*逾期 2026-12-01/);
  assert.match(text, /讀過並自己寄出詢價信：詢價：FoldBrew/);
  assert.match(text, /產品設計師\s*：產品概念\s*· 你退回時寫的：名字太長/);
  assert.match(text, /規格工程師\s*：規格包/);
});

test('detail: what the assistant wrote is data, never markup or a script link', async () => {
  const out = await render('detail', detail());
  assert.match(out, /Amazon best sellers &lt;b&gt;camp&lt;\/b&gt;/);
  assert.doesNotMatch(out, /<b>camp<\/b>/);
  assert.match(out, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/, 'a document is shown as plain text');
  assert.doesNotMatch(out, /<script>alert/);
  assert.match(out, /href="https:\/\/www\.amazon\.com\/bestsellers"[^>]*rel="noreferrer noopener"/);
  assert.doesNotMatch(out, /href="javascript:/, 'only http(s) sources become links');
});

test('detail: the score names what it rests on; the margin names the costs nobody gave', async () => {
  const text = visible(await render('detail', detail()));
  assert.match(text, /需求 權重 35%\s*80\s*引用 ev1/);
  assert.match(text, /與受眾的契合 權重 20%\s*50\s*AI 給 90 · 沒有引用證據，算 50/);
  assert.match(text, /供應（好不好做、好不好運） 權重 25%\s*50\s*沒評，算 50/);
  assert.match(text, /分數由 SmartSell 依固定權重計算，只描述證據，不是建議/);
  assert.match(text, /這是估算，等工廠報價後才是實際數字。/);
  assert.match(text, /到岸成本\s*USD 10\.50/);
  assert.match(text, /要過門檻，單位成本最高\s*USD 7\.20/);
  assert.match(text, /首批成本（500 件）\s*USD 6450\.00/);
  assert.match(text, /沒算進去的成本（沒人給數字，所以實際毛利會更低）：退貨、關稅/);
});

test('detail: compliance flags come with the not-legal-advice note and the phrase that raised them', async () => {
  const text = visible(await render('detail', detail()));
  assert.match(text, /這些是「該去查什麼」的提示，不是法律意見。/);
  assert.match(text, /產品特性：\s*接觸食品/);
  assert.match(text, /US\s*FDA 21 CFR 170–189\s*向工廠要食品接觸材質的測試報告。/);
  assert.match(text, /出現在：「antibacterial」/);
  const none = visible(await render('detail', detail({ compliance: { ...detail().compliance, flags: [] } })));
  assert.match(none, /目前沒有提示。這不代表合法/);
});

test('detail: only a supplier with a formal quote can be chosen, and the owner marks an enquiry sent themselves', async () => {
  const out = await render('detail', detail());
  const text = visible(out);
  const all = buttons(out);
  assert.match(text, /SmartSell 不會聯絡任何供應商。詢價信由你自己寄/);
  assert.equal(all.filter(label => label === '選這家').length, 1, 'only Yongkang has a quote the owner forwarded');
  assert.match(text, /Ningbo Trade\s*貿易商\s*公開頁面參考價\s*USD 7\.50／件\s*還沒有正式報價/);
  assert.match(text, /正式報價\s*USD 8\.20／件\s*· 最低訂量 500 · 交期 30 天 · 模具 USD 1200\.00 · 樣品 USD 60\.00 · FOB Ningbo · 有效到 2027-01-15\s*依舊版規格/);
  assert.equal(all.filter(label => label === '我已經自己寄出').length, 1, 'the sent enquiry has no button; the brief is not an enquiry');
  assert.match(text, /規格在這封信之後改過，報價基準不同。/);
  assert.match(text, /你在 2026-12-05 寄出（電子郵件）/);
  assert.match(text, /SmartSell 不會幫你寄。請自己讀過、自己寄出/);
});

test('detail: the demand test says it cannot tell and why; unknown views stay unknown; pre-orders are the owner\'s to enter', async () => {
  const out = await render('detail', detail());
  const text = visible(out);
  assert.match(text, /需求驗證\s*還看不出來/);
  assert.match(text, /門檻：瀏覽 1000 次以上、互動率 3% 以上、購買意願 10 個以上\s*\(預設值\) · 測試到 2026-12-20/);
  assert.match(text, /平台頁面沒有顯示瀏覽數，所以不知道有多少人看到。/);
  assert.match(text, /瀏覽數未知\s*互動 12\s*讀於 2026-12-06 08:00/);
  assert.match(text, /還沒發出/);
  assert.match(text, /合計：瀏覽 未知、互動率 未知、購買意願 5（你記錄的 4 \+ 留言 1）/);
  assert.match(text, /預購：\s*4\s*· 表單/);
  assert.ok(buttons(out).includes('記錄'));
});

test('detail: the decision is the owner\'s and is never blocked; it lists what is not approved yet', async () => {
  const out = await render('detail', detail());
  const text = visible(out);
  assert.match(text, /做不做由你決定，SmartSell 不會擋你。/);
  assert.match(text, /還沒核准：趨勢掃描、機會評分、產品概念、規格包、合規檢查、成本與毛利、找工廠與詢價、需求驗證/);
  for (const label of ['決定做', '不做', '先擱著', '封存', '移出入選名單']) assert.ok(buttons(out).includes(label), label);
  assert.ok(!buttons(out).includes('重新開啟'));
});

test('detail: someone who is not an owner or admin gets no decision button at all', async () => {
  const out = await render('detail', detail(), { role: 'editor' });
  assert.deepEqual(buttons(out).filter(label => label !== '複製全文'), []);
  assert.match(visible(out), /只有擁有者或管理員可以做這些決定。/);
});

test('detail: a decided idea shows the decision and offers only reopen and archive', async () => {
  const out = await render('detail', detail({ status: 'go', decision: { decision: 'go', reason: '預購夠了', decided_at: '2026-12-06T02:00:00Z' },
    waiting_for_owner_actions: [{ action: 'reopen' }], next_for_agent: [] }));
  const text = visible(out);
  assert.match(text, /決定做（2026-12-06）\s*預購夠了/);
  assert.match(text, /這個新品想法已經做了決定，草稿不能再改。/);
  assert.deepEqual(buttons(out).filter(label => label !== '複製全文'), ['重新開啟', '封存']);
  assert.match(text, /AI 助手目前沒有待辦。/);
});

test('English: the same pages read in English', async () => {
  const boardText = visible(await render('board', board(), { lang: 'en' }));
  assert.match(boardText, /New products/);
  assert.match(boardText, /Step 2 of 9/);
  assert.match(boardText, /48%\s*rule 55%\s*Below the rule\s*Estimate/);
  assert.match(boardText, /Cannot tell yet/);
  const out = await render('detail', detail(), { lang: 'en' });
  const text = visible(out);
  assert.match(text, /Market scan\s*Draft, waiting for you\s*AI draft\s*Role：Trend scout/);
  assert.match(text, /These flags say what to look into; they are not legal advice\./);
  assert.match(text, /Ask the factory for food-contact test reports\./);
  assert.match(text, /This is an estimate until a supplier quotes\./);
  assert.match(text, /SmartSell never contacts a supplier\./);
  assert.match(text, /The platform page did not show a view count, so reach is unknown\./);
  for (const label of ['Approve', 'Return for changes', 'Choose this supplier', 'I sent it myself', 'Record', 'Go', 'No-go', 'Park', 'Archive']) assert.ok(buttons(out).includes(label), label);
  assert.doesNotMatch(text, /草稿，等你看|核准|退回修改|負責角色|還看不出來/, 'no zh-Hant interface text is left on the English page');
});

// ---------- E60: add an idea in the web app; ideas the assistant suggested wait for the owner's pick ----------

test('E60 board: whoever may write can add an idea themselves, a reader cannot; everyone is told how to ask for ideas', async () => {
  const owner = await render('board', board());
  assert.match(owner, /<form[^>]*aria-label="新增想法"/);
  assert.match(visible(owner), /你的想法（一句話）/);
  assert.match(visible(owner), /美國\s*歐盟\s*英國/);
  assert.ok(buttons(owner).includes('新增想法'));
  assert.match(visible(owner), /還沒有想法？\s*對 AI 助手說「幫我找幾個新品點子」。它會提出最多 5 個點子/);
  assert.ok(buttons(await render('board', board(), { role: 'editor' })).includes('新增想法'), 'an editor may add an idea (POST /hub/ideas)');
  const viewer = await render('board', board(), { role: 'viewer' });
  assert.doesNotMatch(viewer, /aria-label="新增想法"/);
  assert.match(visible(viewer), /還沒有想法？/);
});

test('E60 board and detail: a suggested idea is labelled and says it waits for the pick; once shortlisted the note is gone', async () => {
  const waiting = { suggested: true, awaiting_pick: true, shortlisted: false };
  const out = visible(await render('board', board({ ideas: [summary(waiting)], supervisor: { active: 1, waiting_for_owner: 0, suggestions_to_pick: 1, overdue: [] } })));
  assert.match(out, /等你挑的點子\s*1/);
  assert.match(out, /AI 提議/);
  assert.match(out, /等你挑：入選後 AI 助手才會繼續/);
  assert.doesNotMatch(visible(await render('board', board())), /等你挑的點子|AI 提議/, "nothing about suggestions on the owner's own ideas");

  const page = await render('detail', detail({ ...waiting, waiting_for_owner_actions: [{ action: 'pick_suggestion' }] }));
  assert.match(visible(page), /這是 AI 助手提議的點子。按「加入入選名單」，它才會繼續做後面的步驟；不想做就封存。/);
  assert.match(visible(page), /這是 AI 助手提議的點子：想做就按「加入入選名單」，不想做就封存/);
  assert.ok(buttons(page).includes('加入入選名單'));
  assert.doesNotMatch(visible(await render('detail', detail({ suggested: true, awaiting_pick: false }))), /它才會繼續做後面的步驟/);
  assert.match(visible(await render('detail', detail(waiting), { lang: 'en' })), /Suggested by AI .*Your assistant suggested this idea\. Add it to the shortlist/);
});

test('E61 detail: a phrase in both the claims and the listing is one flag that says the listing uses it too', async () => {
  const flag = { id: 'claim-safety', market: 'all', trait: 'claim', regime: 'marketing claim', check_zh: '這類宣稱要有測試報告。', check_en: 'Such claims need a test report.', matched: '食品級' };
  const withListing = detail();
  withListing.compliance = { ...withListing.compliance, flags: [{ ...flag, in_listing: true }, { ...flag, id: 'claim-eco', regime: 'listing text', matched: '環保', in_listing: true }] };
  const text = visible(await render('detail', withListing));
  assert.match(text, /出現在：「食品級」 商品文案的草稿裡也有這個說法。/);
  assert.match(text, /出現在：「環保」(?! 商品文案的草稿裡也有)/, 'a listing-only phrase needs no extra note');
  assert.equal(text.match(/出現在：「食品級」/g)?.length, 1);
});
