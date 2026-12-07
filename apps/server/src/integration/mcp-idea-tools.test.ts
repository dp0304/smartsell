// E59 over real MCP: the idea tools on an in-process hub with a real agent connection. The Agent drafts an idea from a
// sentence through research, definition, economics, sourcing, documents and a demand test; every decision (review a
// step, mark an enquiry sent, choose a supplier, record pre-orders, go / no-go) is refused for the Agent's token and
// works for the owner's session.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { Context } from '@smartsell/contracts';
import { buildApp } from '../app.js';
import { configuration } from '../config.js';
import { makeContext } from '../context.js';
import { MemoryStore } from '../memory.js';
import { registerOperationRoutes } from '../operation-server.js';
import { discoverOperations } from '../operations.js';
import { discover } from '../registry.js';
import { operationRecords } from './operation-records.js';

type Json = Record<string, any>;
const accept = 'application/json, text/event-stream';

async function hub(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'smartsell-e59-mcp-'));
  const config = configuration({ SETUP_TOKEN: 'mcp-idea-tools-setup-token', MEDIA_DIRECTORY: join(dir, 'media') });
  const store = new MemoryStore();
  const [{ operations }, discovered] = await Promise.all([discoverOperations(), discover()]);
  const { app } = buildApp({ ...config, ...discovered, store, operationApi: { config, operations, register: registerOperationRoutes } });
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  async function request(path: string, { method = 'GET', body, headers = {}, status = 200 }: { method?: string; body?: unknown; headers?: Json; status?: number } = {}) {
    const response = await fetch(base + path, { method, headers: { ...headers, ...body !== undefined && { 'content-type': 'application/json' } },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const raw = await response.text();
    assert.equal(response.status, status, `${method} ${path}: ${raw}`);
    return raw ? JSON.parse(raw) : undefined;
  }
  const setup = await fetch(`${base}/api/v1/setup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-setup-token': config.setupToken! },
    body: JSON.stringify({ email: 'e59-owner@example.test', name: 'Owner', workspaceName: 'MakeMyLure', password: 'acceptance-only-1234' }) });
  assert.equal(setup.status, 201);
  const { data: { workspaces: [{ id: wid }] } } = await setup.json();
  const cookie = setup.headers.get('set-cookie')!.split(';')[0]!;
  const session = createHash('sha256').update(decodeURIComponent(cookie.split('=')[1]!)).digest('hex');
  const { csrf_token } = await request('/api/v1/session/csrf', { headers: { cookie } });
  const owner = { cookie, 'x-csrf-token': csrf_token };
  const root = `/api/v1/workspaces/${wid}`;
  const write = <T>(fn: (ctx: Context) => T) => store.workspace(session, wid, unit => unit.command({ module: 'test', action: 'seed', key: `test/${randomUUID()}`, fingerprint: '' }, async () => {
    const { records, flush } = await operationRecords(unit.context, false);
    const result = fn(makeContext(records, unit.context, unit.context.role));
    await flush();
    return result;
  })) as Promise<T>;
  const connection = (await request(`${root}/agent-connections`, { method: 'POST', status: 201, body: { label: 'MacBook Claude', client: 'claude_code' }, headers: owner })).data;
  const agent = { authorization: `Bearer ${connection.token}` };
  const rpc = async (method: string, params: Json = {}) => {
    const value = await request('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: randomUUID(), method, params }, headers: { ...agent, accept } });
    assert.ok(value.result, JSON.stringify(value));
    return value.result;
  };
  const call = (name: string, args: Json = {}) => rpc('tools/call', { name, arguments: args });
  return { request, write, call, rpc, owner, agent, root };
}

const ok = (result: Json) => {
  assert.equal(result.isError, undefined, JSON.stringify(result));
  return result.structuredContent;
};
const failure = (result: Json) => {
  assert.equal(result.isError, true, JSON.stringify(result));
  return result.structuredContent.error;
};

test('E59 tools are listed with their rules: drafts only, sources that were opened, flags are not legal advice, the owner sends and decides', async t => {
  const h = await hub(t);
  const tools = new Map(((await h.rpc('tools/list')).tools as Json[]).map(tool => [tool.name, tool]));
  assert.match(tools.get('idea_get')!.description, /next_for_agent/);
  assert.match(tools.get('idea_research')!.description, /only from sources you opened/);
  assert.match(tools.get('idea_research')!.description, /not a recommendation/);
  assert.match(tools.get('idea_define')!.description, /not a legal opinion/);
  assert.match(tools.get('idea_sourcing')!.description, /Never invent a supplier or a price/);
  assert.match(tools.get('idea_sourcing')!.description, /never contact a supplier/);
  assert.match(tools.get('idea_document')!.description, /never sent by you/);
  assert.match(tools.get('idea_demand_test')!.description, /cannot_tell/);
  assert.match(tools.get('idea_demand_test')!.description, /Only the owner records pre-orders/);
  for (const name of ['ideas_list', 'idea_get']) assert.equal(tools.get(name)!.annotations.readOnlyHint, true, name);
  for (const name of ['idea_start', 'idea_research', 'idea_define', 'idea_economics', 'idea_sourcing', 'idea_document', 'idea_demand_test']) {
    assert.equal(tools.get(name)!.annotations.readOnlyHint, false, name);
    assert.equal(tools.get(name)!.annotations.destructiveHint, false, name);
  }
});

test('an idea from one sentence to a decision: the Agent drafts every step over MCP, the owner decides in the web app', async t => {
  const h = await hub(t);
  const started = ok(await h.call('idea_start', { idea: 'A quiet ceramic water fountain for cats in small apartments', category: 'pet supplies', markets: ['US', 'EU'] }));
  const id = started.idea_id as string;
  assert.deepEqual([started.status, started.next_for_agent[0].role_name, started.next_for_agent[0].tool], ['active', 'Trend scout', 'idea_research']);
  assert.match(started.rules, /Only the owner approves/);
  assert.match(started.web_url, new RegExp(`/ideas/${id}$`));

  // Strict like every hub tool: an unknown field is refused with the allowed list.
  const unknown = failure(await h.call('idea_research', { idea_id: id, sources: [] }));
  assert.equal(unknown.code, 'INVALID_ARGUMENTS');
  assert.deepEqual([unknown.issues[0].path, unknown.issues[0].allowed.includes('evidence')], ['sources', true]);

  const researched = ok(await h.call('idea_research', { idea_id: id,
    evidence: [{ kind: 'marketplace', title: 'Top 20 cat fountains', finding: '14 of 20 are plastic; reviews complain about pump noise', url: 'https://www.example.com/best-sellers' },
      { kind: 'review', title: 'Reviews of the best seller', finding: '31% of 1-star reviews mention noise', url: 'https://www.example.com/reviews' },
      { kind: 'forum', title: 'r/cats thread', finding: 'Owners ask for a ceramic one that is quiet', url: 'https://www.example.com/thread' }],
    scores: { demand: { score: 72, evidence_refs: ['ev1', 'ev2'] }, competition: { score: 55, evidence_refs: ['ev1'] }, fit: { score: 80, evidence_refs: ['ev3'] }, supply: { score: 90, evidence_refs: [] } } }));
  assert.deepEqual(researched.opportunity_score, { score: Math.round(0.35 * 72 + 0.2 * 55 + 0.2 * 80 + 0.25 * 50), defaults: [], unsupported: ['supply'] });
  assert.equal(researched.evidence_level, 'some');

  const defined = ok(await h.call('idea_define', { idea_id: id,
    concept: { name: 'Quiet Ceramic Cat Fountain', pitch: 'A fountain you cannot hear from the next room', features: ['Glazed ceramic bowl', 'Replaceable filter'] },
    spec: { materials: 'Glazed ceramic, food-contact glaze', dimensions: '20 cm wide, 1.5 L', quantity: '500 units', open_questions: ['Pump voltage and plug type per market'] },
    compliance: { traits: ['pet', 'mains_powered', 'food_contact'], claims: ['Whisper-quiet pump', 'Non-toxic glaze'] } }));
  assert.equal(defined.spec_version, 1);
  assert.ok(defined.compliance_flags.some((flag: Json) => flag.regime.includes('1935/2004')));
  assert.deepEqual(defined.compliance_flags.filter((flag: Json) => flag.trait === 'claim').map((flag: Json) => flag.matched), ['Non-toxic']);

  const costed = ok(await h.call('idea_economics', { idea_id: id, currency: 'USD', target_price: 39, unit_cost: 9.5, inbound_shipping: 2.1, platform_fee_rate: 0.15 }));
  assert.deepEqual([costed.economics.basis, costed.economics.gross_margin, costed.economics.clears_rule, costed.economics.margin_rule], ['estimate', 0.5526, true, 0.55]);
  assert.ok(costed.economics.not_included.includes('duty_rate'));

  const sourced = ok(await h.call('idea_sourcing', { idea_id: id, suppliers: [{ name: 'Chaozhou Ceramics Co.', kind: 'manufacturer', location: 'Chaozhou, Guangdong', checked: 'Company page lists its own kilns' }] }));
  const supplier = sourced.suppliers[0].supplier_id as string;
  const enquiry = ok(await h.call('idea_document', { idea_id: id, kind: 'supplier_enquiry', supplier_id: supplier, title: 'RFQ: ceramic cat fountain, 500 units',
    markdown: 'Hello,\n\nPlease quote 500 units of the attached specification (v1): unit price FOB, MOQ, tooling, samples and lead time.' }));
  const documentId = enquiry.document.document_id as string;
  assert.match(enquiry.note, /Not sent/);

  // Every decision is the owner's: the Agent's connection is refused whichever way it asks.
  const refused = async (operation: string, params: Json, body: Json) => {
    const result = await h.call('smartsell_operation_call', { operation, params, body });
    assert.equal(result.isError, true, JSON.stringify(result));
    return (result.structuredContent?.error ?? JSON.parse(result.content[0].text).error).code;
  };
  assert.equal(await refused('hub_idea_documents_mark_sent', { id: documentId }, { sent_via: 'email' }), 'HUMAN_REQUIRED');
  assert.equal(await refused('hub_ideas_review_step', { id, step: 'spec' }, { decision: 'approve' }), 'HUMAN_REQUIRED');
  assert.equal(await refused('hub_ideas_choose_supplier', { id }, { supplier_id: supplier }), 'HUMAN_REQUIRED');
  assert.equal(await refused('hub_ideas_demand_signal', { id }, { kind: 'preorder', count: 99 }), 'HUMAN_REQUIRED');
  assert.equal(await refused('hub_ideas_decide', { id }, { decision: 'go' }), 'HUMAN_REQUIRED');
  await h.request(`${h.root}/hub/ideas/${id}/decide`, { method: 'POST', body: { decision: 'go' }, headers: h.agent, status: 401 });

  // The owner sends the enquiry themselves, hands the reply to the Agent, and chooses the supplier.
  await h.request(`${h.root}/hub/idea-documents/${documentId}/sent`, { method: 'POST', body: { sent_via: 'email' }, headers: h.owner });
  ok(await h.call('idea_sourcing', { idea_id: id, quotes: [{ supplier_id: supplier, unit_price: 8.2, currency: 'USD', moq: 500, tooling_cost: 600, lead_time_days: 35, incoterm: 'FOB', incoterm_place: 'Shantou', source: 'owner_forwarded' }] }));
  const chosen = (await h.request(`${h.root}/hub/ideas/${id}/supplier`, { method: 'POST', body: { supplier_id: supplier }, headers: h.owner })).data;
  assert.deepEqual([chosen.economics.basis, chosen.economics.unit_cost, chosen.economics.quote.supplier_name], ['quote', 8.2, 'Chaozhou Ceramics Co.']);
  await h.request(`${h.root}/hub/ideas/${id}/steps/spec/review`, { method: 'POST', body: { decision: 'approve' }, headers: h.owner });

  // A demand test on a post SmartSell published: real metrics decide, and the Agent reports "cannot tell" as it is.
  const post = await h.write(ctx => {
    const account = ctx.create('social_account', { provider: 'x', status: 'active', brand_id: null, external_account_id: 'makemylure', handle: 'makemylure', display_name: 'makemylure' });
    const target = ctx.create('publish_target', { social_account_id: account.id, plan_status: 'closed', scheduled_at: ctx.now, worker_job_id: null });
    const job = ctx.create('worker_job', { kind: 'publish_post', status: 'succeeded', social_account_id: account.id, publish_target_id: target.id,
      result: { url: 'https://x.com/makemylure/status/1861234567890000001', external_post_id: '1861234567890000001', published_at: ctx.now, evidence_sha256: [] } });
    ctx.update('publish_target', target.id, { worker_job_id: job.id });
    ctx.create('post_metrics_snapshot', { post_id: target.id, social_account_id: account.id, read_at: ctx.now, slot: '24h', counts: { views: 620, likes: 31, replies: 4, reposts: 2, bookmarks: 1 }, approximate: [] });
    return target.id;
  });
  const tested = ok(await h.call('idea_demand_test', { idea_id: id, hypothesis: 'Cat owners ask where to buy', post_ids: [post], min_views: 500, min_intent: 5, ends_on: '2020-01-01' }));
  assert.deepEqual([tested.demand.verdict, tested.demand.reasons, tested.demand.totals.views], ['cannot_tell', ['engagement_without_intent'], 620]);
  assert.match(tested.note, /cannot be told yet/);
  await h.request(`${h.root}/hub/ideas/${id}/demand-signals`, { method: 'POST', body: { kind: 'preorder', count: 7, note: 'Pre-order page' }, headers: h.owner });

  const view = ok(await h.call('idea_get', { idea_id: id }));
  assert.deepEqual([view.demand.verdict, view.economics.basis, view.steps.find((step: Json) => step.step === 'spec').status], ['wanted', 'quote', 'approved']);
  assert.equal(view.documents[0].status, 'sent');
  assert.ok(view.waiting_for_owner_actions.some((item: Json) => item.action === 'decide'));
  assert.ok(view.next_for_agent.some((item: Json) => item.document === 'compliance_memo'), 'flags without a memo');
  const board = ok(await h.call('ideas_list', {}));
  assert.deepEqual([board.ideas.length, board.ideas[0].opportunity_score, board.ideas[0].demand_verdict, board.supervisor.active], [1, researched.opportunity_score.score, 'wanted', 1]);

  // The web reads the same view; the owner decides, and the idea then takes no more drafts.
  const page = (await h.request(`${h.root}/views/ideas/${id}`, { headers: h.owner })).data;
  assert.equal(page.documents[0].markdown.startsWith('Hello,'), true);
  const decided = (await h.request(`${h.root}/hub/ideas/${id}/decide`, { method: 'POST', body: { decision: 'go', reason: 'Pre-orders cleared the bar' }, headers: h.owner })).data;
  assert.equal(decided.status, 'go');
  assert.equal(failure(await h.call('idea_economics', { idea_id: id, currency: 'USD', target_price: 45 })).code, 'IDEA_CLOSED');
});
