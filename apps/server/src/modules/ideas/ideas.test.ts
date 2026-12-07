// E59 idea to product: the hub's arithmetic (score, margin, verdict), the compliance flags, what an Agent may draft and
// what only the owner may decide.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Problem, type Context, type Data } from '@smartsell/contracts';
import { hubFixture } from '../worker/fixtures.js';
import { HUMAN_ONLY, agentCallable } from '../../operations.js';
import { HUB_TOOL_NAMES, TOOL_EXAMPLES, parseToolArgs, toolInputSchema } from '../posting/schemas.js';
import { demandVerdict, evidenceLevel, opportunityScore, unitEconomics, type Evidence } from './compute.js';
import { COMPLIANCE_TRAITS, complianceFlags } from './compliance.js';
import { IDEA_HUMAN_ONLY, operations } from './index.js';
import { ideaDetail, ideasBoard, suppliersView } from './model.js';
import { chooseSupplier, decide, markDocumentSent, recordDemandSignal, reviewStep, shortlist, updateSettings } from './owner.js';
import { IDEA_STEPS, ROLES, STEPS } from './roles.js';
import { IDEA_TOOL_OPERATIONS, ideaToolSchemas } from './schemas.js';
import { saveDefinition, saveDemandTest, saveDocument, saveEconomics, saveResearch, saveSourcing, startIdea } from './writes.js';

const agentOf = (ctx: Context) => Object.assign(Object.create(ctx), { agentCredentialId: 'cred-agent-1' }) as Context;
const code = (fn: () => unknown) => { try { fn(); } catch (error) { if (error instanceof Problem) return error.code; throw error; } return 'NO_ERROR'; };
const issue = (fn: () => unknown) => { try { fn(); } catch (error) { if (error instanceof Problem) return ((error.details as Data | undefined)?.issues as Data[] | undefined)?.[0]?.path; throw error; } return undefined; };
const ev = (ref: string, kind: Evidence['kind'] = 'marketplace'): Evidence => ({ ref, kind, title: ref, finding: 'x', url: 'https://example.com', observed_on: null, added_at: '2027-01-01T00:00:00.000Z' });

function world() {
  const f = hubFixture();
  const agent = agentOf(f.ctx);
  const started = startIdea(agent, { idea: 'A quiet ceramic water fountain for cats in small apartments', category: 'pet supplies', markets: ['US', 'EU'] }) as Data;
  return { f, agent, id: String(started.idea_id), started };
}

// ---------- Arithmetic ----------

test('evidence level counts sources and how many kinds they are', () => {
  assert.equal(evidenceLevel([]), 'none');
  assert.equal(evidenceLevel([ev('ev1'), ev('ev2')]), 'thin');
  assert.equal(evidenceLevel([ev('ev1'), ev('ev2'), ev('ev3')]), 'some');
  assert.equal(evidenceLevel(Array.from({ length: 8 }, (_, index) => ev(`ev${index}`))), 'some', 'eight sources of one kind are not strong');
  assert.equal(evidenceLevel([ev('a'), ev('b'), ev('c', 'review'), ev('d', 'review'), ev('e', 'forum'), ev('f', 'forum')]), 'strong');
});

test('opportunity score: a missing dimension counts as 50 and is listed; a score without evidence is capped at 50', () => {
  const evidence = [ev('ev1'), ev('ev2')];
  const all = opportunityScore({ demand: { score: 80, evidence_refs: ['ev1'] }, competition: { score: 60, evidence_refs: ['ev2'] },
    fit: { score: 70, evidence_refs: ['ev1'] }, supply: { score: 40, evidence_refs: ['ev2'] } }, evidence);
  assert.equal(all.score, Math.round(0.35 * 80 + 0.2 * 60 + 0.2 * 70 + 0.25 * 40));
  assert.deepEqual([all.defaults, all.unsupported], [[], []]);
  const guess = opportunityScore({ demand: { score: 95, evidence_refs: [] }, supply: { score: 90, evidence_refs: ['ev9'] } }, evidence);
  assert.equal(guess.dimensions.demand.score, 50, 'no evidence: capped');
  assert.equal(guess.dimensions.demand.given, 95, 'what the Agent said is kept next to it');
  assert.equal(guess.dimensions.supply.score, 50, 'a ref that is not evidence of this idea does not count');
  assert.equal(guess.score, 50);
  assert.deepEqual(guess.defaults, ['competition', 'fit']);
  assert.deepEqual(guess.unsupported, ['demand', 'supply']);
  assert.equal(opportunityScore({ demand: { score: 20, evidence_refs: [] } }, []).dimensions.demand.score, 20, 'the cap never raises a low score');
});

test('unit economics: landed cost, margin against the rule, what was left out, and a quote in the same currency replaces the estimate', () => {
  const input = { currency: 'USD', target_price: 40, unit_cost: 10, inbound_shipping: 2, duty_rate: 0.1, platform_fee_rate: 0.15, fulfilment_cost: 4 };
  const estimate = unitEconomics(input, 0.55)!;
  assert.equal(estimate.landed_cost, 13);                 // 10 + 2 + 10% of 10
  assert.equal(estimate.selling_costs, 10);               // 15% of 40 + 4
  assert.equal(estimate.gross_profit, 17);
  assert.equal(estimate.gross_margin, 0.425);
  assert.equal(estimate.clears_rule, false);
  assert.equal(estimate.basis, 'estimate');
  assert.deepEqual(estimate.not_included, ['packaging_cost', 'payment_fee_rate', 'return_rate']);
  // (40 × 0.45 − 10 − 0 − 2) / 1.1: the factory price that would clear 55%.
  assert.equal(estimate.max_unit_cost_for_rule, 5.45);
  const quote = { quote_id: 'q1', supplier_name: 'Kiln Co', currency: 'USD', unit_price: 5, tooling_cost: 1200, sample_cost: 80, moq: 500 };
  const quoted = unitEconomics(input, 0.55, quote)!;
  assert.deepEqual([quoted.basis, quoted.unit_cost, quoted.gross_margin, quoted.clears_rule], ['quote', 5, 0.5625, true]);
  assert.deepEqual([quoted.one_off_costs, quoted.first_order_units, quoted.breakeven_units], [1280, 500, Math.ceil(1280 / 22.5)]);
  assert.equal(quoted.first_order_cost, 500 * 7.5 + 1280);
  const foreign = unitEconomics(input, 0.55, { ...quote, currency: 'CNY' })!;
  assert.equal(foreign.basis, 'estimate', 'the hub has no exchange rates');
  assert.match(String(foreign.note), /CNY/);
  assert.equal(unitEconomics({ currency: 'USD', target_price: 40 }, 0.55)!.basis, 'incomplete');
  assert.equal(unitEconomics(null, 0.55), null);
});

test('demand verdict: enough views first, then intent; short of that it cannot tell, and "no" waits for the end of the test', () => {
  const plan = { min_views: 1000, min_engagement_rate: 0.03, min_intent: 10, ends_on: '2027-01-10' };
  const post = (views: number | null, engagements: number | null, extra: Data = {}) => ({ post_id: 'p', published: true, read_at: '2027-01-02T00:00:00.000Z', views, engagements, ...extra });
  const verdict = (posts: ReturnType<typeof post>[], owner: number, comments = 0, day = '2027-01-11', p: typeof plan | null = plan) => demandVerdict(p, posts, { owner, comments }, day);
  assert.equal(verdict([], 0).verdict, 'no_test');
  assert.deepEqual(verdict([post(null, null, { published: false, read_at: null })], 50).reasons, ['posts_not_published']);
  assert.deepEqual(verdict([post(null, null, { read_at: null })], 50).reasons, ['metrics_not_read']);
  assert.deepEqual(verdict([post(null, 40)], 50).reasons, ['views_unknown'], 'TikTok plays the page did not show are unknown, never 0');
  assert.deepEqual([verdict([post(400, 30)], 50).verdict, verdict([post(400, 30)], 50).reasons], ['cannot_tell', ['not_enough_views']], 'pre-orders alone do not make a verdict on 400 views');
  assert.equal(verdict([post(900, 20), post(600, 30)], 12).verdict, 'wanted');
  assert.equal(verdict([post(1500, 60)], 7, 3).verdict, 'wanted', 'owner-counted intent and tagged comments add up');
  assert.deepEqual(verdict([post(5000, 20)], 2, 0, '2027-01-05').reasons, ['test_still_running']);
  assert.equal(verdict([post(5000, 20)], 2).verdict, 'not_wanted');
  assert.deepEqual(verdict([post(5000, 400)], 2).reasons, ['engagement_without_intent'], 'liked but nobody asked to buy: cannot tell');
  assert.deepEqual(demandVerdict({ ...plan, changed_after_results: true }, [post(5000, 400)], { owner: 20, comments: 0 }, '2027-01-11').reasons,
    ['intent_and_engagement_met', 'thresholds_changed_after_results']);
});

test('compliance flags: by trait and market, one note for a market without rules, and risky phrases in claims', () => {
  const flags = complianceFlags(['food_contact', 'radio'], ['US', 'EU', 'JP'], [{ source: 'claim', text: 'Kills 99.9% of germs, FDA approved and eco-friendly' }]);
  const regimes = flags.map(flag => flag.regime);
  assert.ok(regimes.some(regime => regime.includes('1935/2004')) && regimes.some(regime => regime.includes('FCC Part 15')) && regimes.some(regime => regime.includes('2023/988')));
  assert.ok(!regimes.some(regime => regime.includes('Toy')), 'only the traits given');
  assert.deepEqual(flags.filter(flag => flag.regime === 'not covered').map(flag => flag.market), ['JP']);
  assert.deepEqual(flags.filter(flag => flag.trait === 'claim').map(flag => flag.matched), ['Kills 99.9% of germs', 'FDA approved', 'eco-friendly']);
  assert.deepEqual(complianceFlags([], [], [{ source: 'claim', text: '抗菌、食品級，獸醫推薦' }]).map(flag => flag.matched), ['抗菌', '食品級']);
  assert.equal(complianceFlags([], [], [{ source: 'claim', text: 'Quiet pump' }]).length, 0);
  for (const trait of COMPLIANCE_TRAITS) {
    for (const market of ['US', 'EU', 'UK']) assert.ok(complianceFlags([trait], [market], []).some(flag => flag.trait === trait), `${trait} has a ${market} rule`);
  }
});

// ---------- Tools ----------

test('the 9 idea tools are strict, small and their examples parse; each write tool has its operation', () => {
  const names = Object.keys(ideaToolSchemas);
  assert.deepEqual(names, ['ideas_list', 'idea_get', 'idea_start', 'idea_research', 'idea_define', 'idea_economics', 'idea_sourcing', 'idea_document', 'idea_demand_test']);
  assert.deepEqual(HUB_TOOL_NAMES.slice(-names.length), names, 'listed after the posting, remote and comment tools');
  for (const name of names as (keyof typeof ideaToolSchemas)[]) {
    assert.ok(Buffer.byteLength(JSON.stringify(toolInputSchema(name))) < 4096, name);
    assert.doesNotThrow(() => parseToolArgs(name, TOOL_EXAMPLES[name]), name);
  }
  const byName = new Map(operations.map(op => [op.name, op]));
  for (const operation of Object.values(IDEA_TOOL_OPERATIONS)) {
    assert.ok(byName.get(operation!)?.roles.includes('agent'), operation);
    assert.ok(!HUMAN_ONLY.has(operation!) && agentCallable({ ...byName.get(operation!)!, module: 'ideas' }), operation);
  }
  assert.deepEqual([...IDEA_HUMAN_ONLY].sort(), operations.filter(op => HUMAN_ONLY.has(op.name)).map(op => op.name).sort());
  for (const name of IDEA_HUMAN_ONLY) assert.ok(!byName.get(name)!.roles.includes('agent') && !agentCallable({ ...byName.get(name)!, module: 'ideas' }), name);
  assert.equal(Object.keys(ROLES).length, 11);
  assert.equal(IDEA_STEPS.length, 9);
  for (const step of IDEA_STEPS) assert.ok(ROLES[STEPS[step].role] && STEPS[step].brief.length > 40, step);
});

test('idea_start: a draft with the brief step, the next role to play, and no invented audience', () => {
  const { f, agent, id, started } = world();
  assert.deepEqual((started.steps as Data[])[0], { step: 'brief', status: 'draft' });
  assert.match(String(started.note), /never invent/);
  const next = started.next_for_agent as Data[];
  assert.deepEqual([next[0].step, next[0].role, next[0].tool], ['scan', 'trend_scout', 'idea_research']);
  const view = ideaDetail(f.ctx, id);
  assert.deepEqual([view.status, view.created_by, view.audience, view.opportunity_score, view.demand.verdict], ['active', 'agent', null, null, 'no_test']);
  assert.deepEqual(view.waiting_for_owner_actions, [{ action: 'review_step', step: 'brief' }]);
  assert.match(view.web_url, /\/ideas\//);
  // The owner's workspace audience is shown, and says where it came from.
  updateSettings(f.ctx, { audience: 'Cat owners in small city apartments' });
  assert.deepEqual([ideaDetail(f.ctx, id).audience, ideaDetail(f.ctx, id).audience_source], ['Cat owners in small city apartments', 'workspace']);
  const again = startIdea(agent, { idea: 'Another idea for testing retries', request_id: 'retry-0001' }) as Data;
  assert.deepEqual([(startIdea(agent, { idea: 'Another idea for testing retries', request_id: 'retry-0001' }) as Data).idea_id, ideasBoard(f.ctx).total], [again.idea_id, 2]);
  assert.equal(issue(() => startIdea(agent, { idea: 'A valid idea sentence', price: 5 })), 'price');
});

test('idea_research: evidence needs a page, scores cite evidence of this idea, and removing cited evidence reopens the score', () => {
  const { f, agent, id } = world();
  assert.equal(issue(() => saveResearch(agent, id, { evidence: [{ kind: 'marketplace', title: 'Top sellers', finding: 'Mostly plastic' }] })), 'evidence[0].url');
  assert.equal(issue(() => saveResearch(agent, id, {})), 'evidence');
  const added = saveResearch(agent, id, { evidence: [
    { kind: 'marketplace', title: 'Top 20 fountains', finding: '14 of 20 are plastic', url: 'https://example.com/top' },
    { kind: 'own_metrics', title: 'Our cat video', finding: '3x our usual views' }] }) as Data;
  assert.deepEqual((added.evidence as Data[]).map(item => item.ref), ['ev1', 'ev2']);
  assert.equal(added.opportunity_score, null, 'no score until someone scores');
  assert.equal(issue(() => saveResearch(agent, id, { scores: { demand: { score: 70, evidence_refs: ['ev7'] } } })), 'scores.demand.evidence_refs');
  const scored = saveResearch(agent, id, { scores: { demand: { score: 70, evidence_refs: ['ev1'] }, supply: { score: 90, evidence_refs: [] } } }) as Data;
  assert.deepEqual(scored.opportunity_score, { score: Math.round(0.35 * 70 + 0.2 * 50 + 0.2 * 50 + 0.25 * 50), defaults: ['competition', 'fit'], unsupported: ['supply'] });
  reviewStep(f.ctx, id, 'score', { decision: 'approve' });
  reviewStep(f.ctx, id, 'scan', { decision: 'approve' });
  saveResearch(agent, id, { remove_refs: ['ev1'] });
  const view = ideaDetail(f.ctx, id);
  assert.deepEqual(view.steps.filter(step => ['scan', 'score'].includes(step.step)).map(step => step.status), ['draft', 'draft'], 'the approval was for the old numbers');
  assert.equal(view.research.score!.dimensions.demand.supported, false);
  const kept = saveResearch(agent, id, { evidence: [{ kind: 'review', title: 'Reviews', finding: 'Pump noise', url: 'https://example.com/r' }] }) as Data;
  assert.deepEqual((kept.evidence as Data[]).map(item => item.ref), ['ev2', 'ev3'], 'refs are never reused');
});

test('idea_define: concept, a dated numbered specification and compliance flags; unknown fields are refused', () => {
  const { f, agent, id } = world();
  assert.equal(code(() => saveDefinition(agent, id, { image_media_id: f.asset.id })), 'INVALID_ARGUMENTS', 'an image needs a concept, and the fixture asset is a video');
  saveDefinition(agent, id, { concept: { name: 'Quiet Ceramic Cat Fountain', pitch: 'A fountain you cannot hear', features: ['Glazed ceramic'] } });
  assert.equal(issue(() => saveDefinition(agent, id, { image_media_id: f.asset.id })), 'image_media_id');
  assert.equal(code(() => saveDefinition(agent, id, { image_media_id: '0b8e6c2a-1f7d-4c39-9a51-6f0c2d7e8a11' })), 'MEDIA_NOT_FOUND');
  const first = saveDefinition(agent, id, { spec: { materials: 'Glazed ceramic', open_questions: ['Pump voltage?'] } }) as Data;
  const second = saveDefinition(agent, id, { spec: { materials: 'Glazed stoneware', dimensions: '20 cm' } }) as Data;
  assert.deepEqual([first.spec_version, second.spec_version], [1, 2]);
  const flagged = saveDefinition(agent, id, { compliance: { traits: ['pet', 'mains_powered', 'food_contact'], claims: ['Quiet pump', 'BPA-free bowl'] } }) as Data;
  const flags = flagged.compliance_flags as Data[];
  assert.ok(flags.some(flag => flag.market === 'EU' && flag.trait === 'food_contact') && flags.some(flag => flag.market === 'US' && flag.trait === 'mains_powered'));
  assert.deepEqual(flags.filter(flag => flag.trait === 'claim').map(flag => flag.matched), ['BPA-free']);
  assert.match(String(flagged.disclaimer), /not a legal opinion/);
  const view = ideaDetail(f.ctx, id);
  assert.deepEqual([view.spec!.version, view.spec!.dated, (view.spec as Data).materials], [2, '2027-01-01', 'Glazed stoneware']);
  assert.deepEqual(view.steps.filter(step => ['concept', 'spec', 'compliance'].includes(step.step)).map(step => step.status), ['draft', 'draft', 'draft']);
  assert.equal(issue(() => saveDefinition(agent, id, { spec: { colour: 'blue' } })), 'spec.colour');
  assert.equal(issue(() => saveDefinition(agent, id, { compliance: { traits: ['radioactive'], claims: [] } })), 'compliance.traits[0]');
});

test('sourcing: a shared supplier directory, quotes on record, an enquiry the owner sends, and the owner chooses the supplier', () => {
  const { f, agent, id } = world();
  saveEconomics(agent, id, { currency: 'USD', target_price: 40, unit_cost: 10, platform_fee_rate: 0.15 });
  const sourced = saveSourcing(agent, id, { suppliers: [{ name: 'Chaozhou Ceramics', kind: 'manufacturer', location: 'Chaozhou', checked: 'Own kilns on the company page' },
    { name: 'Yiwu Trade', kind: 'trading_company' }] }) as Data;
  const [kiln, trader] = (sourced.suppliers as Data[]).map(item => String(item.supplier_id));
  // The same supplier on another idea is one directory row.
  const other = String((startIdea(agent, { idea: 'A ceramic slow feeder bowl for dogs' }) as Data).idea_id);
  assert.deepEqual(((saveSourcing(agent, other, { suppliers: [{ name: 'chaozhou ceramics', kind: 'manufacturer' }] }) as Data).suppliers as Data[])[0], { supplier_id: kiln, name: 'chaozhou ceramics', new: false });
  assert.deepEqual(suppliersView(f.ctx).suppliers.map(row => [row.name, row.ideas.length]), [['chaozhou ceramics', 2], ['Yiwu Trade', 1]]);

  assert.equal(code(() => saveDocument(agent, id, { kind: 'supplier_enquiry', supplier_id: kiln, title: 'RFQ', markdown: 'Hello' })), 'SPEC_REQUIRED');
  saveDefinition(agent, id, { spec: { materials: 'Glazed ceramic', quantity: '500 units' } });
  assert.equal(issue(() => saveDocument(agent, id, { kind: 'supplier_enquiry', title: 'RFQ', markdown: 'Hello' })), 'supplier_id');
  const drafted = saveDocument(agent, id, { kind: 'supplier_enquiry', supplier_id: kiln, title: 'RFQ: cat fountain', markdown: 'Hello, please quote 500 units.' }) as Data;
  const documentId = String((drafted.document as Data).document_id);
  assert.match(String(drafted.note), /Not sent/);
  assert.ok((drafted.waiting_for_owner as Data[]).some(item => item.action === 'send_enquiry' && item.document_id === documentId));
  // Only a person says it was sent; the Agent never can.
  assert.equal(code(() => markDocumentSent(agent, documentId, {})), 'HUMAN_REQUIRED');
  markDocumentSent(f.ctx, documentId, { sent_via: 'email', sent_on: '2027-01-01' });
  assert.equal(code(() => markDocumentSent(f.ctx, documentId, {})), 'ALREADY_SENT');
  saveDefinition(agent, id, { spec: { materials: 'Stoneware', quantity: '500 units' } });
  assert.equal(ideaDetail(f.ctx, id).documents.find(doc => doc.document_id === documentId)!.outdated, true, 'the specification moved on after the enquiry');

  assert.equal(issue(() => saveSourcing(agent, other, { quotes: [{ supplier_id: trader, unit_price: 6, currency: 'USD', source: 'owner_forwarded' }] })), 'quotes[0].supplier_id');
  assert.equal(issue(() => saveSourcing(agent, id, { quotes: [{ supplier_id: kiln, unit_price: 6, currency: 'USD', source: 'owner_forwarded', valid_until: '2026-12-01' }] })), 'quotes[0].valid_until');
  saveSourcing(agent, id, { quotes: [{ supplier_id: trader, unit_price: 4, currency: 'USD', source: 'public_listing' },
    { supplier_id: kiln, unit_price: 6, currency: 'USD', moq: 500, tooling_cost: 900, incoterm: 'FOB', incoterm_place: 'Shantou', source: 'owner_forwarded' }] });
  assert.equal(ideaDetail(f.ctx, id).economics!.basis, 'estimate', 'a quote on record changes nothing until the owner chooses');
  assert.ok(ideaDetail(f.ctx, id).waiting_for_owner_actions.some(item => item.action === 'choose_supplier'));
  assert.equal(code(() => chooseSupplier(agent, id, { supplier_id: kiln })), 'HUMAN_REQUIRED');
  assert.equal(code(() => chooseSupplier(f.ctx, id, { supplier_id: trader })), 'QUOTE_REQUIRED', 'a price on a public page is not a quote');
  const chosen = chooseSupplier(f.ctx, id, { supplier_id: kiln });
  assert.deepEqual([chosen.economics!.basis, chosen.economics!.unit_cost, chosen.economics!.gross_margin, chosen.economics!.clears_rule, chosen.economics!.breakeven_units],
    ['quote', 6, 0.7, true, Math.ceil(900 / 28)]);
  assert.equal(chosen.sourcing.quotes.find(quote => quote.chosen)!.supplier_name, 'chaozhou ceramics');
  assert.equal(chooseSupplier(f.ctx, id, { supplier_id: null }).economics!.basis, 'estimate');
});

test('documents: versions, a listing is scanned for risky claims, and every kind has a role', () => {
  const { f, agent, id } = world();
  saveDocument(agent, id, { kind: 'listing', title: 'Cat fountain', markdown: 'Whisper quiet.' });
  const second = saveDocument(agent, id, { kind: 'listing', title: 'Cat fountain', markdown: 'Antibacterial ceramic, 100% safe and vet recommended.' }) as Data;
  assert.deepEqual([(second.document as Data).version, (second.document as Data).role], [2, 'copywriter']);
  assert.deepEqual((second.listing_flags as Data[]).map(flag => flag.matched), ['Antibacterial', '100% safe']);
  const view = ideaDetail(f.ctx, id);
  assert.deepEqual(view.documents.map(doc => [doc.kind, doc.version, doc.versions, doc.status]), [['listing', 2, 2, 'draft']]);
  assert.deepEqual(view.compliance.flags.filter(flag => flag.regime === 'listing text').map(flag => flag.matched), ['Antibacterial', '100% safe']);
  assert.equal(issue(() => saveDocument(agent, id, { kind: 'listing', title: 'x', markdown: 'y', supplier_id: '0d9c8b7a-6f5e-4d3c-9b2a-1f0e9d8c7b6a' })), 'supplier_id');
  assert.equal(ideaDetail(f.ctx, id, { fullDocuments: false }).documents[0].markdown.length <= 400, true);
});

test('demand test: only X and TikTok posts, real metrics, comments SmartSell read, and pre-orders only the owner records', async () => {
  const { f, agent, id } = world();
  const post = await f.schedule(60_000);
  assert.equal(code(() => saveDemandTest(agent, id, { post_ids: ['0b8e6c2a-1f7d-4c39-9a51-6f0c2d7e8a11'] })), 'POST_NOT_FOUND');
  const planned = saveDemandTest(agent, id, { hypothesis: 'Cat owners will ask where to buy', post_ids: [post.id], min_views: 1000, min_intent: 5, ends_on: '2027-01-03' }) as Data;
  assert.deepEqual([(planned.demand as Data).verdict, (planned.demand as Data).reasons], ['cannot_tell', ['posts_not_published']]);
  assert.match(String(planned.note), /cannot be told yet/);
  f.publishNow(f.jobOf(post.id).id, '1861234567890000001');
  assert.deepEqual(ideaDetail(f.ctx, id).demand.reasons, ['metrics_not_read']);
  f.ctx.create('post_metrics_snapshot', { post_id: post.id, social_account_id: f.account.id, read_at: f.ctx.now, slot: '24h', counts: { views: 2400, likes: 90, replies: 12, reposts: 6, bookmarks: 4 }, approximate: [] });
  const running = ideaDetail(f.ctx, id).demand;
  assert.deepEqual([running.verdict, running.reasons, running.totals!.views, running.totals!.engagement_rate], ['cannot_tell', ['test_still_running'], 2400, 0.0467]);

  assert.equal(issue(() => saveDemandTest(agent, id, { intent_comments: [{ post_id: post.id, comment_ref: 'c-404' }] })), 'intent_comments[0].comment_ref');
  f.ctx.create('post_comment', { post_id: post.id, ref: 'c-1', text: 'Where can I buy this?' });
  f.ctx.create('post_comment', { post_id: post.id, ref: 'c-2', text: 'Take my money' });
  saveDemandTest(agent, id, { intent_comments: [{ post_id: post.id, comment_ref: 'c-1' }, { post_id: post.id, comment_ref: 'c-2' }] });
  assert.equal(code(() => recordDemandSignal(agent, id, { kind: 'preorder', count: 50 })), 'HUMAN_REQUIRED', 'an Agent cannot write demand into existence');
  recordDemandSignal(f.ctx, id, { kind: 'preorder', count: 2 });
  recordDemandSignal(f.ctx, id, { kind: 'preorder', count: 3, note: 'Shopify pre-order page' });
  const wanted = ideaDetail(f.ctx, id).demand;
  assert.deepEqual([wanted.totals!.intent_owner, wanted.totals!.intent_comments, wanted.verdict], [3, 2, 'wanted'], 'a new count replaces the old one for that kind');
  assert.ok(ideaDetail(f.ctx, id).waiting_for_owner_actions.some(item => item.action === 'decide'));
  // Moving the goalposts after the results is allowed, and the verdict says so.
  const moved = saveDemandTest(agent, id, { min_intent: 4 }) as Data;
  assert.match(String(moved.warning), /after results/);
  assert.ok(ideaDetail(f.ctx, id).demand.reasons.includes('thresholds_changed_after_results'));
});

// ---------- The owner's decisions ----------

test('only a person reviews a step, shortlists, decides and changes settings; a returned step goes back to the Agent with the note', () => {
  const { f, agent, id } = world();
  for (const attempt of [() => reviewStep(agent, id, 'brief', { decision: 'approve' }), () => shortlist(agent, id, { shortlisted: true }),
    () => decide(agent, id, { decision: 'go' }), () => updateSettings(agent, { margin_rule: 0.1 })]) assert.equal(code(attempt), 'HUMAN_REQUIRED');
  assert.equal(code(() => reviewStep(f.ctx, id, 'scan', { decision: 'approve' })), 'STEP_EMPTY');
  assert.equal(issue(() => reviewStep(f.ctx, id, 'brief', { decision: 'return' })), 'note');
  const returned = reviewStep(f.ctx, id, 'brief', { decision: 'return', note: 'Sell in the UK too', due_on: '2026-12-30' });
  assert.deepEqual(returned.next_for_agent[0], { step: 'brief', role: 'supervisor', role_name: 'Supervisor', tool: 'idea_start', brief: STEPS.brief.brief, returned_note: 'Sell in the UK too', overdue_since: '2026-12-30' });
  assert.deepEqual(ideasBoard(f.ctx).supervisor.overdue, [{ idea_id: id, name: returned.name, step: 'brief', due_on: '2026-12-30', with: 'agent' }]);
  assert.equal(shortlist(f.ctx, id, { shortlisted: true }).shortlisted, true);
  assert.equal(updateSettings(f.ctx, { margin_rule: 0.6, currency: 'EUR' }).margin_rule, 0.6);
  assert.equal(issue(() => updateSettings(f.ctx, { margin_rule: 55 })), 'margin_rule');
  saveEconomics(agent, id, { currency: 'USD', target_price: 40, unit_cost: 16 });
  assert.deepEqual([ideaDetail(f.ctx, id).economics!.gross_margin, ideaDetail(f.ctx, id).economics!.clears_rule, ideaDetail(f.ctx, id).margin_rule], [0.6, true, 0.6]);

  const decided = decide(f.ctx, id, { decision: 'no_go', reason: 'Margin too thin after freight' });
  assert.deepEqual([decided.status, decided.decision!.decision, decided.next_for_agent], ['no_go', 'no_go', []]);
  assert.equal(code(() => saveEconomics(agent, id, { currency: 'USD', target_price: 45 })), 'IDEA_CLOSED');
  assert.equal(code(() => decide(f.ctx, id, { decision: 'go' })), 'IDEA_CLOSED');
  assert.equal(decide(f.ctx, id, { decision: 'reopen' }).status, 'active');
  assert.equal(decide(f.ctx, id, { decision: 'archive' }).status, 'archived');
  assert.deepEqual([ideasBoard(f.ctx).ideas.length, ideasBoard(f.ctx, { status: 'archived' }).ideas.length], [0, 1]);
});

test('once every step has a draft, next_for_agent asks for the missing documents, the decision brief last', () => {
  const { agent, id } = world();
  saveResearch(agent, id, { evidence: [{ kind: 'forum', title: 'Thread', finding: 'People ask for a quiet one', url: 'https://example.com/f' }], scores: { demand: { score: 60, evidence_refs: ['ev1'] } } });
  saveDefinition(agent, id, { concept: { name: 'Fountain', pitch: 'Quiet', features: ['Ceramic'] }, spec: { materials: 'Ceramic' }, compliance: { traits: ['pet'], claims: [] } });
  saveEconomics(agent, id, { currency: 'USD', target_price: 30 });
  const sourced = saveSourcing(agent, id, { suppliers: [{ name: 'Kiln Co', kind: 'manufacturer' }] }) as Data;
  const last = saveDemandTest(agent, id, { hypothesis: 'People ask to buy' }) as Data;
  assert.deepEqual((last.steps as Data[]).map(step => step.status), IDEA_STEPS.map(() => 'draft'));
  assert.deepEqual((last.next_for_agent as Data[]).map(item => [item.document, item.role]),
    [['spec_pack', 'spec_engineer'], ['compliance_memo', 'compliance_manager'], ['supplier_enquiry', 'sourcing_manager'], ['listing', 'copywriter']], 'a short list, in order');
  const supplier = String((sourced.suppliers as Data[])[0].supplier_id);
  for (const kind of ['spec_pack', 'compliance_memo', 'listing'] as const) saveDocument(agent, id, { kind, title: kind, markdown: 'Draft.' });
  const brief = saveDocument(agent, id, { kind: 'supplier_enquiry', supplier_id: supplier, title: 'RFQ', markdown: 'Please quote.' }) as Data;
  assert.deepEqual((brief.next_for_agent as Data[]).map(item => [item.document, item.role]), [['decision_brief', 'supervisor']]);
  assert.equal((brief.waiting_for_owner as Data[]).filter(item => item.action === 'review_step').length, 9, 'every draft waits for the owner');
});

// ---------- E60: the Agent suggests ideas, the owner picks; the owner adds an idea in the web app ----------

test('E60 a suggested idea takes only evidence and scores until the owner shortlists it; a person is never held back', () => {
  const f = hubFixture();
  const agent = agentOf(f.ctx);
  const started = startIdea(agent, { idea: 'A fold-flat silicone slow-feed dog bowl for travel', markets: ['US'], suggested: true }) as Data;
  const id = String(started.idea_id);
  assert.equal(started.suggested, true);
  assert.deepEqual((started.next_for_agent as Data[]).map(item => item.step), ['scan', 'score'], 'nothing past the score is asked for');
  assert.deepEqual((started.waiting_for_owner as Data[]).map(item => item.action), ['pick_suggestion'], 'picking comes before reviewing any step');
  const summary = ideasBoard(f.ctx);
  assert.deepEqual([summary.ideas[0]!.suggested, summary.ideas[0]!.awaiting_pick, summary.supervisor.suggestions_to_pick], [true, true, 1]);

  // Evidence and scores are what the owner picks from.
  saveResearch(agent, id, { evidence: [{ kind: 'marketplace', title: 'Top 20', finding: 'x', url: 'https://example.com/a' }], scores: { demand: { score: 70, evidence_refs: ['ev1'] } } });
  for (const write of [
    () => saveDefinition(agent, id, { concept: { name: 'Bowl', pitch: 'Folds flat', features: ['Silicone'] } }),
    () => saveEconomics(agent, id, { currency: 'USD', target_price: 22, unit_cost: 4 }),
    () => saveSourcing(agent, id, { suppliers: [{ name: 'Demo Silicone Co.', kind: 'manufacturer' }] }),
    () => saveDocument(agent, id, { kind: 'listing', title: 'Listing', markdown: 'Bowl' }),
    () => saveDemandTest(agent, id, { hypothesis: 'People ask where to buy it' }),
  ]) assert.equal(code(write), 'IDEA_NOT_SHORTLISTED');
  assert.equal(ideaDetail(f.ctx, id).concept, null, 'a refused draft saved nothing');
  // The owner may write on it themselves.
  assert.equal(code(() => saveEconomics(f.ctx, id, { currency: 'USD', target_price: 22, unit_cost: 4 })), 'NO_ERROR');

  assert.equal(code(() => shortlist(agent, id, { shortlisted: true })), 'HUMAN_REQUIRED', 'an Agent cannot pick its own suggestion');
  shortlist(f.ctx, id, { shortlisted: true });
  const picked = ideaDetail(f.ctx, id);
  assert.deepEqual([picked.suggested, picked.awaiting_pick], [true, false]);
  assert.ok(!picked.waiting_for_owner_actions.some(item => item.action === 'pick_suggestion'));
  assert.ok(picked.next_for_agent.some(item => item.step === 'concept'), 'the rest of the steps open up');
  assert.equal(code(() => saveDefinition(agent, id, { concept: { name: 'Bowl', pitch: 'Folds flat', features: ['Silicone'] } })), 'NO_ERROR');
  // Taken off the shortlist again, it waits again.
  shortlist(f.ctx, id, { shortlisted: false });
  assert.equal(code(() => saveDocument(agent, id, { kind: 'listing', title: 'Listing', markdown: 'Bowl' })), 'IDEA_NOT_SHORTLISTED');
});

test('E60 at most 10 suggestions wait for the owner; an idea the owner gave is never a suggestion and never counts', () => {
  const f = hubFixture();
  const agent = agentOf(f.ctx);
  const ids = Array.from({ length: 10 }, (_, index) => String((startIdea(agent, { idea: `Suggested product idea number ${index}`, suggested: true }) as Data).idea_id));
  assert.equal(code(() => startIdea(agent, { idea: 'One suggestion too many', suggested: true })), 'IDEA_SUGGESTION_LIMIT');
  assert.equal(code(() => startIdea(agent, { idea: 'An idea the owner said out loud' })), 'NO_ERROR', "the owner's own idea is not limited");
  // What a person types in the web app is theirs, whatever the body says.
  const typed = startIdea(f.ctx, { idea: 'A quiet ceramic water fountain for cats', suggested: true }) as Data;
  const detail = ideaDetail(f.ctx, String(typed.idea_id));
  assert.deepEqual([detail.suggested, detail.awaiting_pick, detail.created_by], [false, false, 'human']);
  assert.equal(detail.next_for_agent[0]!.step, 'scan', 'the Agent picks it up from the market scan');
  // Picking one or archiving one makes room.
  shortlist(f.ctx, ids[0]!, { shortlisted: true });
  assert.equal(code(() => startIdea(agent, { idea: 'Room for one more suggestion', suggested: true })), 'NO_ERROR');
  assert.equal(code(() => startIdea(agent, { idea: 'And now it is full again', suggested: true })), 'IDEA_SUGGESTION_LIMIT');
  decide(f.ctx, ids[1]!, { decision: 'archive' });
  assert.equal(code(() => startIdea(agent, { idea: 'Room after archiving one', suggested: true })), 'NO_ERROR');
});

// ---------- E61: one flag per risky phrase ----------

test('E61 a phrase flagged among the claims is not listed again for the listing; a phrase only the listing uses still is', () => {
  const flags = complianceFlags([], [], [{ source: 'claim', text: 'Food-grade 304 steel' }, { source: 'claim', text: 'Reusable' },
    { source: 'listing', text: 'Food-grade steel mesh. Eco-friendly, no paper filters.' }]);
  assert.deepEqual(flags.map(flag => [flag.matched, flag.regime, flag.in_listing ?? false]), [['Food-grade', 'marketing claim', true], ['Eco-friendly', 'listing text', true]]);
  assert.deepEqual(complianceFlags([], [], [{ source: 'claim', text: 'Food-grade' }]).map(flag => flag.in_listing), [undefined], 'not in a listing: not marked');

  // Saving the listing still tells the Agent every risky phrase it wrote, including the one already among the claims.
  const { f, agent, id } = world();
  saveDefinition(agent, id, { compliance: { traits: [], claims: ['Food-grade ceramic'] } });
  const saved = saveDocument(agent, id, { kind: 'listing', title: 'Cat fountain', markdown: 'Food-grade ceramic bowl, eco-friendly glaze.' }) as Data;
  assert.deepEqual((saved.listing_flags as Data[]).map(flag => flag.matched), ['Food-grade', 'eco-friendly']);
  const claimFlags = ideaDetail(f.ctx, id).compliance.flags.filter(flag => flag.trait === 'claim');
  assert.deepEqual(claimFlags.map(flag => [flag.matched, flag.regime, flag.in_listing ?? false]), [['Food-grade', 'marketing claim', true], ['eco-friendly', 'listing text', true]]);
});
