import { expect, test as base } from '@playwright/test';
import { localDev } from './local-dev.mjs';
import { agentConnection, mcpClient, ownerWorkspace } from './phase1-fixture.mjs';

// Idea to product (phase1-design E59) in a real browser on real data: an Agent drafts the steps over MCP, and the owner
// reviews, marks the enquiry sent, chooses the supplier, records pre-orders and decides, all by clicking in the web app.
const test = base.extend({ dev: localDev });
test.use({ viewport: { width: 1280, height: 900 }, timezoneId: 'UTC' });

async function draftedIdea(page, dev) {
  const ws = await ownerWorkspace(page, dev);
  const connection = await agentConnection(ws);
  const agent = mcpClient(connection.mcp_url, connection.token);
  await agent.initialize();
  const started = await agent.call('idea_start', { idea: 'A quiet ceramic water fountain for cats in small apartments', name: 'Quiet cat fountain', markets: ['US'] });
  const id = started.idea_id;
  await agent.call('idea_research', { idea_id: id,
    evidence: [{ kind: 'marketplace', title: 'Top 20 cat fountains', finding: '14 of 20 are plastic; reviews complain about pump noise', url: 'https://www.example.com/best-sellers' },
      { kind: 'review', title: 'Reviews of the best seller', finding: '31% of 1-star reviews mention noise', url: 'https://www.example.com/reviews' }],
    scores: { demand: { score: 72, evidence_refs: ['ev1', 'ev2'] }, supply: { score: 90, evidence_refs: [] } } });
  await agent.call('idea_define', { idea_id: id, spec: { materials: 'Glazed ceramic', quantity: '500 units', open_questions: ['Pump voltage per market'] },
    compliance: { traits: ['food_contact'], claims: ['Non-toxic glaze'] } });
  await agent.call('idea_economics', { idea_id: id, currency: 'USD', target_price: 39, unit_cost: 9.5, inbound_shipping: 2.1, platform_fee_rate: 0.15 });
  const sourced = await agent.call('idea_sourcing', { idea_id: id, suppliers: [{ name: 'Chaozhou Ceramics Co.', kind: 'manufacturer', location: 'Chaozhou' }] });
  const supplierId = sourced.suppliers[0].supplier_id;
  await agent.call('idea_document', { idea_id: id, kind: 'supplier_enquiry', supplier_id: supplierId, title: 'RFQ: ceramic cat fountain',
    markdown: 'Hello,\n\nPlease quote 500 units: unit price FOB, MOQ, tooling and lead time.' });
  return { ws, agent, id, supplierId };
}

/** The card (a section with this h2) on the idea page. */
const card = (page, name) => page.getByRole('main').locator('section').filter({ has: page.getByRole('heading', { level: 2, name, exact: true }) });

test('the board lists the idea an Agent drafted, and the owner sets their own margin rule', async ({ page, dev }) => {
  const { ws, id } = await draftedIdea(page, dev);
  await page.goto(ws.app);
  await page.getByRole('navigation').getByRole('link', { name: '新品', exact: true }).click();
  await expect(page).toHaveURL(`${ws.app}/ideas`);
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { level: 1, name: '新品', exact: true })).toBeVisible();
  const idea = main.getByRole('article').filter({ has: page.getByRole('link', { name: 'Quiet cat fountain', exact: true }) });
  await expect(idea).toHaveCount(1);
  // demand 72 with evidence, supply 90 without (counts as 50), competition and fit not scored (50 each).
  await expect(idea).toContainText(`${Math.round(0.35 * 72 + 0.2 * 50 + 0.2 * 50 + 0.25 * 50)} / 100`);
  await expect(idea).toContainText('證據很少 · 2');
  await expect(idea).toContainText('55.3%');
  await expect(idea).toContainText('過門檻');
  await expect(idea).toContainText('估算');
  await expect(idea).toContainText('還沒驗證');

  // The margin rule is the owner's: raise it to 60% and the same estimate no longer clears it.
  const settings = main.getByRole('form', { name: '新品設定', exact: true });
  await settings.getByLabel('毛利門檻（%）', { exact: true }).fill('60');
  await settings.getByRole('button', { name: '儲存', exact: true }).click();
  await expect(idea).toContainText('低於門檻');
  await expect(idea).toContainText('門檻 60%');

  await idea.getByRole('link', { name: 'Quiet cat fountain', exact: true }).click();
  await expect(page).toHaveURL(`${ws.app}/ideas/${id}`);
  await expect(main.getByRole('heading', { level: 1, name: 'Quiet cat fountain', exact: true })).toBeVisible();
});

test('the owner reviews steps, sends the enquiry themselves, chooses the supplier, records pre-orders and decides', async ({ page, dev }) => {
  const { ws, agent, id, supplierId } = await draftedIdea(page, dev);
  await page.goto(`${ws.app}/ideas/${id}`);
  const steps = card(page, '9 個步驟');
  const step = name => steps.getByRole('listitem').filter({ has: page.getByText(name, { exact: true }) });

  // Approve the market scan; return the score with a note the Agent then reads.
  await expect(step('趨勢掃描')).toContainText('草稿，等你看');
  await expect(step('趨勢掃描')).toContainText('AI 草稿');
  await step('趨勢掃描').getByRole('button', { name: '核准', exact: true }).click();
  await expect(step('趨勢掃描')).toContainText('已核准');
  await step('機會評分').getByRole('button', { name: '退回修改', exact: true }).click();
  await step('機會評分').getByLabel('要改什麼？（AI 助手會照這段話修改）', { exact: true }).fill('競爭那一項請再找兩個競品');
  await step('機會評分').getByRole('button', { name: '送出退回', exact: true }).click();
  await expect(step('機會評分')).toContainText('已退回，等修改');
  const afterReturn = await agent.call('idea_get', { idea_id: id });
  expect(afterReturn.next_for_agent.find(item => item.step === 'score')).toMatchObject({ role_name: 'Market analyst', returned_note: '競爭那一項請再找兩個競品' });
  // A step nobody drafted has nothing to approve.
  await expect(step('產品概念').getByRole('button', { name: '核准', exact: true })).toHaveCount(0);

  // The compliance flags come with the note that they are not legal advice.
  await expect(card(page, '合規風險提示')).toContainText('不是法律意見');
  await expect(card(page, '合規風險提示')).toContainText('Non-toxic');

  // The enquiry is a draft until the owner says they sent it; no supplier can be chosen without a formal quote.
  const documents = card(page, '文件');
  await expect(documents).toContainText('SmartSell 不會幫你寄。');
  const sourcing = card(page, '供應商與報價');
  await expect(sourcing).toContainText('還沒有正式報價');
  await expect(sourcing.getByRole('button', { name: '選這家', exact: true })).toHaveCount(0);
  await documents.getByRole('button', { name: '我已經自己寄出', exact: true }).click();
  await expect(documents).toContainText('已寄出');
  await expect(documents.getByRole('button', { name: '我已經自己寄出', exact: true })).toHaveCount(0);

  // The owner forwards the factory's reply; the Agent records it; now the owner can choose and the margin uses the quote.
  await agent.call('idea_sourcing', { idea_id: id, quotes: [{ supplier_id: supplierId, unit_price: 8.2, currency: 'USD', moq: 500, lead_time_days: 35, incoterm: 'FOB', source: 'owner_forwarded' }] });
  await sourcing.getByRole('button', { name: '選這家', exact: true }).click();
  await expect(sourcing).toContainText('已選這家');
  await expect(card(page, '成本與毛利')).toContainText('依 Chaozhou Ceramics Co. 的報價計算。');
  await expect(card(page, '成本與毛利')).toContainText('依報價');

  // Pre-orders are the owner's to count.
  const demand = card(page, '需求驗證');
  await demand.getByLabel('目前總數', { exact: true }).fill('3');
  await demand.getByRole('button', { name: '記錄', exact: true }).click();
  await expect(demand).toContainText('預購：3');

  // Go: the decision is never blocked, and the idea then takes no more drafts until the owner reopens it.
  const decision = card(page, '最後決定');
  await expect(decision).toContainText('還沒核准：');
  await decision.getByLabel('理由（選填）', { exact: true }).fill('先做 500 個試試');
  await decision.getByRole('button', { name: '決定做', exact: true }).click();
  await expect(decision).toContainText('先做 500 個試試');
  await expect(decision.getByRole('button', { name: '重新開啟', exact: true })).toBeVisible();
  await expect(decision.getByRole('button', { name: '決定做', exact: true })).toHaveCount(0);
  await expect(steps.getByRole('button', { name: '核准', exact: true })).toHaveCount(0);
  const closed = await agent.rpc('tools/call', { name: 'idea_economics', arguments: { idea_id: id, currency: 'USD', target_price: 45 } });
  expect(closed.isError).toBe(true);
  expect(closed.structuredContent.error.code).toBe('IDEA_CLOSED');
});
