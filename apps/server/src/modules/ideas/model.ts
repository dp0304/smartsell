// Idea-to-product records and read models (phase1-design E59). One `idea` row carries its 9 steps; suppliers are the
// owner's directory (shared between ideas); quotes and documents hang off an idea. The web page and the MCP tools read
// the same view, so the owner sees exactly what the Agent was told.
import { Problem, type Context, type Data, type Row } from '@smartsell/contracts';
import { locate } from '../../../../../packages/domain/src/publishing/index.js';
import { fromAgent, isHubProvider, localText, mcpProvider, postingOrigin, webUrl, workspaceZone } from '../posting/model.js';
import { metricSnapshotsOf } from '../posting/metrics-summary.js';
import { latestJobForTarget } from '../worker/model.js';
import {
  DEMAND_DEFAULTS, demandVerdict, evidenceLevel, opportunityScore, unitEconomics,
  type DemandPlan, type DemandPost, type DimensionInput, type EconomicsInput, type Evidence, type QuoteCost, type ScoreDimension,
} from './compute.js';
import { COMPLIANCE_DISCLAIMER, complianceFlags, type ClaimText, type ComplianceTrait } from './compliance.js';
import { DOCUMENTS, IDEA_RULES, IDEA_STEPS, ROLES, STEPS, type DocumentKind, type IdeaStep, type StepStatus } from './roles.js';

export const IDEA = 'idea';
export const SUPPLIER = 'idea_supplier';
export const QUOTE = 'idea_quote';
export const DOCUMENT = 'idea_document';
export const SETTINGS = 'idea_settings';

export const SETTINGS_DEFAULT = { margin_rule: 0.55, currency: 'USD', audience: null as string | null };
export const MARGIN_RULE_BOUNDS = [0.05, 0.95] as const;

const str = (value: unknown) => typeof value === 'string' && value ? value : null;
const obj = (value: unknown): Data => value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {};
const arr = <T = Data>(value: unknown): T[] => Array.isArray(value) ? value as T[] : [];
const num = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;

export const ideaWebUrl = (ctx: Context, id?: string) => `${postingOrigin()}/app/${encodeURIComponent(ctx.workspaceId)}/ideas${id ? `/${encodeURIComponent(id)}` : ''}`;
/** Today's date in the workspace time zone (due dates and the end of a demand test are local days). */
export const today = (ctx: Context) => (localText(ctx.now, workspaceZone(ctx)) ?? ctx.now).slice(0, 10);
export const authorship = (ctx: Context) => fromAgent(ctx) ? 'agent' as const : 'human' as const;

// ---------- Settings ----------

export function ideaSettings(ctx: Context) {
  const row = ctx.list(SETTINGS)[0];
  const rule = num(row?.margin_rule);
  return {
    margin_rule: rule !== null && rule >= MARGIN_RULE_BOUNDS[0] && rule <= MARGIN_RULE_BOUNDS[1] ? rule : SETTINGS_DEFAULT.margin_rule,
    currency: str(row?.currency) ?? SETTINGS_DEFAULT.currency,
    audience: str(row?.audience),
    updated_at: str(row?.updated_at),
  };
}

// ---------- Rows ----------

export function ideaRow(ctx: Context, id: string): Row {
  const row = locate(ctx, IDEA, id);
  if (!row) throw new Problem(404, 'IDEA_NOT_FOUND', `Unknown idea_id ${id}. Read idea_id from ideas_list or idea_start.`);
  return row;
}
/** An idea that still takes drafts: decided or archived ideas are read-only until the owner reopens them. */
export function openIdea(ctx: Context, id: string): Row {
  const row = ideaRow(ctx, id);
  if (row.status !== 'active') {
    throw new Problem(409, 'IDEA_CLOSED', `This idea is ${String(row.status)}; it takes no more drafts. Only the owner can reopen it in the web app.`, {
      owner_message: '這個新品想法已經做了決定（或已封存），不能再改。要繼續，請在網頁的新品頁按「重新開啟」。', web_url: ideaWebUrl(ctx, row.id),
    });
  }
  return row;
}
/** An idea the Agent proposed that the owner has not picked (shortlisted) yet (E60). */
export const awaitingPick = (idea: Row) => idea.suggested === true && idea.shortlisted !== true && idea.status === 'active';
export const SUGGESTION_LIMIT = 10;
/**
 * An open idea an Agent may work on past the market scan and score: its own suggestion only once the owner shortlisted it,
 * so an Agent never runs a whole product plan on an idea nobody chose. A person is never held back.
 */
export function pickedIdea(ctx: Context, id: string): Row {
  const row = openIdea(ctx, id);
  if (awaitingPick(row) && fromAgent(ctx)) {
    throw new Problem(409, 'IDEA_NOT_SHORTLISTED', 'You suggested this idea and the owner has not shortlisted it. Until then it takes only evidence and scores (idea_research). Only the owner shortlists, in the web app.', {
      owner_message: '這是 AI 助手提議的點子，你還沒按「入選」。想讓它繼續做，請在網頁的新品頁按「加入入選名單」。', web_url: ideaWebUrl(ctx, row.id),
    });
  }
  return row;
}
export function supplierRow(ctx: Context, id: string): Row {
  const row = locate(ctx, SUPPLIER, id);
  if (!row || row.status === 'archived') throw new Problem(404, 'SUPPLIER_NOT_FOUND', `Unknown supplier_id ${id}. Read supplier_id from idea_get or idea_sourcing.`);
  return row;
}

export type StepState = { status: StepStatus; updated_at: string | null; authorship: 'agent' | 'human' | null; reviewed_at: string | null; note: string | null; due_on: string | null };
export const stepState = (idea: Row, step: IdeaStep): StepState => {
  const raw = obj(obj(idea.steps)[step]);
  return { status: (['draft', 'approved', 'returned'] as const).find(item => item === raw.status) ?? 'todo', updated_at: str(raw.updated_at), authorship: raw.authorship === 'agent' || raw.authorship === 'human' ? raw.authorship : null,
    reviewed_at: str(raw.reviewed_at), note: str(raw.note), due_on: str(raw.due_on) };
};
/** New content on a step makes it a draft again: an approval always refers to the text the owner saw. */
export function draftSteps(ctx: Context, idea: Row, steps: readonly IdeaStep[]): Data {
  const next = { ...obj(idea.steps) };
  for (const step of steps) next[step] = { ...obj(next[step]), status: 'draft', updated_at: ctx.now, authorship: authorship(ctx), reviewed_at: null, note: null };
  return next;
}

export const evidenceOf = (idea: Row) => arr<Evidence>(obj(idea.research).evidence);
export const quotesOf = (ctx: Context, ideaId: string) => ctx.list(QUOTE).filter(row => row.idea_id === ideaId)
  .sort((a, b) => String(a.recorded_at).localeCompare(String(b.recorded_at)));
export const documentsOf = (ctx: Context, ideaId: string) => ctx.list(DOCUMENT).filter(row => row.idea_id === ideaId)
  .sort((a, b) => Number(a.doc_version) - Number(b.doc_version) || String(a.created_at).localeCompare(String(b.created_at)));
const docKey = (row: Row) => `${String(row.kind)}:${String(row.supplier_id ?? '')}`;
/** The newest version of each document (one per kind, and per supplier for enquiries). */
export function latestDocuments(ctx: Context, ideaId: string) {
  const latest = new Map<string, { row: Row; versions: number }>();
  for (const row of documentsOf(ctx, ideaId)) latest.set(docKey(row), { row, versions: (latest.get(docKey(row))?.versions ?? 0) + 1 });
  return [...latest.values()];
}

// ---------- Demand test ----------

export function testPost(ctx: Context, postId: string) {
  const target = locate(ctx, 'publish_target', postId);
  if (!target) throw new Problem(404, 'POST_NOT_FOUND', `Unknown post_id ${postId}. Read post_id from post_schedule or posts_list.`);
  const account = locate(ctx, 'social_account', target.social_account_id);
  const job = latestJobForTarget(ctx, target.id);
  const result = job?.status === 'succeeded' ? obj(job.result) : {};
  const url = str(result.url) ?? str(locate(ctx, 'platform_post', target.platform_post_id)?.permalink);
  return { target, account, provider: account && isHubProvider(account.provider) ? mcpProvider(account.provider) : String(account?.provider ?? ''), url, published: !!url };
}

const ENGAGEMENT_KEYS = ['likes', 'replies', 'comments', 'reposts', 'shares', 'bookmarks', 'saves'] as const;
function demandPost(ctx: Context, postId: string): DemandPost & { provider: string; url: string | null; read_at_local: string | null; web_url: string; found: boolean } {
  const target = locate(ctx, 'publish_target', postId);
  if (!target) return { post_id: postId, published: false, read_at: null, views: null, engagements: null, provider: '', url: null, read_at_local: null, web_url: webUrl(ctx, 'post', postId), found: false };
  const post = testPost(ctx, postId);
  const latest = metricSnapshotsOf(ctx, postId).at(-1);
  const counts = obj(latest?.counts);
  const views = num(counts.views) ?? num(counts.plays);
  const known = ENGAGEMENT_KEYS.map(key => num(counts[key])).filter((value): value is number => value !== null);
  return { post_id: postId, published: post.published, read_at: latest ? String(latest.read_at) : null, views: latest ? views : null,
    engagements: latest && known.length ? known.reduce((sum, value) => sum + value, 0) : null, provider: post.provider, url: post.url,
    read_at_local: latest ? localText(latest.read_at, workspaceZone(ctx)) : null, web_url: webUrl(ctx, 'post', postId), found: true };
}

export function demandPlan(idea: Row): DemandPlan | null {
  const demand = obj(idea.demand);
  if (!arr(demand.post_ids).length && !str(demand.hypothesis)) return null;
  return { min_views: num(demand.min_views) ?? DEMAND_DEFAULTS.min_views, min_engagement_rate: num(demand.min_engagement_rate) ?? DEMAND_DEFAULTS.min_engagement_rate,
    min_intent: num(demand.min_intent) ?? DEMAND_DEFAULTS.min_intent, ends_on: str(demand.ends_on), changed_after_results: demand.changed_after_results === true };
}

export function demandView(ctx: Context, idea: Row) {
  const demand = obj(idea.demand);
  const plan = demandPlan(idea);
  const posts = arr<string>(demand.post_ids).map(id => demandPost(ctx, String(id)));
  const signals = arr<Data>(demand.signals);
  const owner = signals.reduce((sum, signal) => sum + (num(signal.count) ?? 0), 0);
  // Only comments SmartSell actually read on a linked post count, each once.
  const stored = new Set(ctx.list('post_comment').map(row => `${String(row.post_id)}:${String(row.ref)}`));
  const tagged = arr<Data>(demand.intent_comments).filter(item => posts.some(post => post.post_id === item.post_id) && stored.has(`${String(item.post_id)}:${String(item.comment_ref)}`));
  const outcome = demandVerdict(plan, posts.filter(post => post.found), { owner, comments: tagged.length }, today(ctx));
  return {
    hypothesis: str(demand.hypothesis), plan, thresholds_default: !plan ? null : (['min_views', 'min_engagement_rate', 'min_intent'] as const).filter(key => num(demand[key]) === null),
    posts: posts.map(({ found: _found, ...post }) => post),
    signals: signals.map(signal => ({ kind: String(signal.kind), count: num(signal.count) ?? 0, note: str(signal.note), recorded_at: str(signal.recorded_at) })),
    intent_comments: tagged.map(item => ({ post_id: String(item.post_id), comment_ref: String(item.comment_ref) })),
    verdict: outcome.verdict, reasons: outcome.reasons, totals: outcome.totals,
  };
}

// ---------- The view ----------

/** The concept image as the web needs it: the file to preview (a signed link is made on request) and whether it is ready. */
function imageOf(ctx: Context, mediaId: string | null) {
  if (!mediaId) return null;
  const asset = locate(ctx, 'asset', mediaId);
  const version = asset && (locate(ctx, 'asset_version', asset.current_version_id) ?? ctx.list('asset_version').filter(row => row.asset_id === asset.id).at(-1));
  return { media_id: mediaId, file_id: str(version?.file_object_id), status: String(asset?.status ?? 'missing') };
}

function supplierView(ctx: Context, row: Row) {
  return { supplier_id: row.id, name: String(row.name), kind: String(row.kind ?? 'unknown'), location: str(row.location), url: str(row.url), contact: str(row.contact),
    checked: str(row.checked), added_by: str(row.added_by) ?? 'agent' };
}
function quoteView(ctx: Context, row: Row, chosen: string | null) {
  const supplier = locate(ctx, SUPPLIER, row.supplier_id);
  return { quote_id: row.id, supplier_id: String(row.supplier_id), supplier_name: String(supplier?.name ?? ''), unit_price: num(row.unit_price) ?? 0, currency: String(row.currency),
    quantity: num(row.quantity), moq: num(row.moq), tooling_cost: num(row.tooling_cost), sample_cost: num(row.sample_cost), lead_time_days: num(row.lead_time_days),
    incoterm: str(row.incoterm), incoterm_place: str(row.incoterm_place), valid_until: str(row.valid_until), includes: str(row.includes), source: String(row.source),
    spec_version: num(row.spec_version), recorded_at: String(row.recorded_at), chosen: chosen === row.supplier_id };
}
function documentView(row: Row, versions: number, specVersion: number | null, full: boolean) {
  const markdown = String(row.markdown ?? '');
  return { document_id: row.id, kind: String(row.kind) as DocumentKind, title: String(row.title), version: Number(row.doc_version) || 1, versions,
    supplier_id: str(row.supplier_id), status: String(row.status ?? 'draft'), authorship: str(row.authorship) ?? 'agent',
    sent_at: str(row.sent_at), sent_via: str(row.sent_via), spec_version: num(row.spec_version),
    /** The specification changed after this was written: quotes from it are not on the current basis. */
    outdated: row.kind === 'supplier_enquiry' && specVersion !== null && num(row.spec_version) !== null && num(row.spec_version)! < specVersion,
    updated_at: String(row.created_at), markdown: full ? markdown : markdown.slice(0, 400), truncated: !full && markdown.length > 400 };
}

/** The latest quote of the chosen supplier, for the margin. */
function chosenQuote(ctx: Context, idea: Row): QuoteCost | null {
  const chosen = str(obj(idea.sourcing).chosen_supplier_id);
  if (!chosen) return null;
  const quote = quotesOf(ctx, idea.id).filter(row => row.supplier_id === chosen && row.source === 'owner_forwarded').at(-1);
  if (!quote) return null;
  return { quote_id: quote.id, supplier_name: String(locate(ctx, SUPPLIER, chosen)?.name ?? ''), currency: String(quote.currency), unit_price: num(quote.unit_price) ?? 0,
    tooling_cost: num(quote.tooling_cost), sample_cost: num(quote.sample_cost), moq: num(quote.moq) };
}

export function ideaNumbers(ctx: Context, idea: Row) {
  const research = obj(idea.research);
  const evidence = evidenceOf(idea);
  const scored = Object.keys(obj(research.scores)).length > 0;
  const score = opportunityScore(obj(research.scores) as Partial<Record<ScoreDimension, DimensionInput>>, evidence);
  const settings = ideaSettings(ctx);
  const economics = unitEconomics(idea.economics as EconomicsInput | undefined, settings.margin_rule, chosenQuote(ctx, idea));
  return { evidence, scored, score, economics, settings };
}

export function ideaFlags(ctx: Context, idea: Row) {
  const compliance = obj(idea.compliance);
  const listing = latestDocuments(ctx, idea.id).find(item => item.row.kind === 'listing')?.row;
  const texts: ClaimText[] = [...arr<string>(compliance.claims).map(text => ({ source: 'claim' as const, text: String(text) })),
    ...(listing ? [{ source: 'listing' as const, text: `${String(listing.title)}\n${String(listing.markdown)}` }] : [])];
  return complianceFlags(arr<ComplianceTrait>(compliance.traits), arr<string>(idea.markets), texts);
}

const OVERDUE = (state: StepState, day: string) => !!state.due_on && state.due_on < day && state.status !== 'approved';

/** What happens next: the roles the Agent should play, and what only the owner can do. */
function nextActions(ctx: Context, idea: Row, parts: { documents: ReturnType<typeof documentView>[]; quotes: number; suppliers: number; flags: number; verdict: string }) {
  const day = today(ctx);
  const agent: Data[] = [];
  const owner: Data[] = [];
  if (idea.status !== 'active') return { agent, owner: [{ action: 'reopen', message: `The idea is ${String(idea.status)}. Only the owner reopens it.` }] };
  // A suggestion nobody picked: the Agent may only gather evidence and score it; the owner shortlists or archives it.
  const waiting = awaitingPick(idea);
  if (waiting) owner.push({ action: 'pick_suggestion' });
  for (const step of waiting ? (['scan', 'score'] as const) : IDEA_STEPS) {
    const state = stepState(idea, step);
    const definition = STEPS[step];
    if (state.status === 'todo' || state.status === 'returned') {
      agent.push({ step, role: definition.role, role_name: ROLES[definition.role].en, tool: definition.tool, brief: definition.brief,
        ...(state.status === 'returned' && { returned_note: state.note ?? 'The owner asked for changes.' }), ...(OVERDUE(state, day) && { overdue_since: state.due_on }) });
    } else if (state.status === 'draft' && !waiting) {
      owner.push({ action: 'review_step', step, ...(OVERDUE(state, day) && { overdue_since: state.due_on }) });
    }
  }
  if (waiting) return { agent, owner };
  const has = (kind: DocumentKind) => parts.documents.some(doc => doc.kind === kind);
  const document = (kind: DocumentKind, why: string) => agent.push({ document: kind, role: DOCUMENTS[kind].role, role_name: ROLES[DOCUMENTS[kind].role].en, tool: 'idea_document', brief: `${DOCUMENTS[kind].brief} ${why}` });
  if (stepState(idea, 'spec').status !== 'todo' && !has('spec_pack')) document('spec_pack', 'The specification has no spec pack yet.');
  if (parts.flags > 0 && !has('compliance_memo')) document('compliance_memo', `There are ${parts.flags} compliance flags and no memo.`);
  if (parts.suppliers > 0 && !has('supplier_enquiry')) document('supplier_enquiry', 'There are suppliers and no enquiry draft.');
  if (stepState(idea, 'concept').status !== 'todo' && !has('listing')) document('listing', 'The concept has no listing draft.');
  const drafted = IDEA_STEPS.filter(step => stepState(idea, step).status !== 'todo').length;
  if (drafted >= 6 && !has('decision_brief')) document('decision_brief', 'Most steps have drafts and there is no decision brief.');
  for (const doc of parts.documents) {
    if (doc.kind === 'supplier_enquiry' && doc.status === 'draft') owner.push({ action: 'send_enquiry', document_id: doc.document_id, title: doc.title });
  }
  if (parts.quotes > 0 && !str(obj(idea.sourcing).chosen_supplier_id)) owner.push({ action: 'choose_supplier' });
  if (parts.verdict === 'wanted' || parts.verdict === 'not_wanted' || has('decision_brief')) owner.push({ action: 'decide' });
  return { agent, owner };
}

export function ideaSummary(ctx: Context, idea: Row) {
  const { evidence, scored, score, economics } = ideaNumbers(ctx, idea);
  const demand = demandView(ctx, idea);
  const day = today(ctx);
  const states = IDEA_STEPS.map(step => ({ step, ...stepState(idea, step) }));
  const current = states.find(state => state.status !== 'approved');
  return {
    idea_id: idea.id, name: String(idea.name), idea: String(idea.idea), category: str(idea.category), markets: arr<string>(idea.markets), status: String(idea.status),
    shortlisted: idea.shortlisted === true, suggested: idea.suggested === true, awaiting_pick: awaitingPick(idea),
    step: current ? { step: current.step, status: current.status } : { step: 'demand' as IdeaStep, status: 'approved' as StepStatus },
    steps_approved: states.filter(state => state.status === 'approved').length, steps_draft: states.filter(state => state.status === 'draft').length,
    opportunity_score: scored ? score.score : null, evidence_level: evidenceLevel(evidence), evidence_count: evidence.length,
    gross_margin: economics?.gross_margin ?? null, margin_basis: economics?.basis ?? null, clears_rule: economics?.clears_rule ?? null,
    target_price: economics?.target_price ?? null, currency: economics?.currency ?? null,
    demand_verdict: demand.verdict,
    waiting_for_owner: states.filter(state => state.status === 'draft').length,
    overdue: states.filter(state => OVERDUE(state, day)).map(state => ({ step: state.step, due_on: state.due_on, with: state.status === 'draft' ? 'owner' : 'agent' })),
    decision: idea.decision ? { decision: String(obj(idea.decision).decision), reason: str(obj(idea.decision).reason), decided_at: str(obj(idea.decision).decided_at) } : null,
    image_media_id: str(obj(idea.concept).image_media_id),
    updated_at: String(idea.updated_at), web_url: ideaWebUrl(ctx, idea.id),
  };
}

export function ideaDetail(ctx: Context, id: string, options: { fullDocuments?: boolean } = {}) {
  const idea = ideaRow(ctx, id);
  const { evidence, scored, score, economics, settings } = ideaNumbers(ctx, idea);
  const specVersion = num(obj(idea.spec).version);
  const chosen = str(obj(idea.sourcing).chosen_supplier_id);
  const suppliers = arr<string>(obj(idea.sourcing).supplier_ids).map(supplierId => locate(ctx, SUPPLIER, supplierId)).filter((row): row is Row => !!row && row.status !== 'archived');
  const quotes = quotesOf(ctx, idea.id).map(row => quoteView(ctx, row, chosen));
  const documents = latestDocuments(ctx, idea.id).map(item => documentView(item.row, item.versions, specVersion, options.fullDocuments === true));
  const flags = ideaFlags(ctx, idea);
  const demand = demandView(ctx, idea);
  const day = today(ctx);
  const next = nextActions(ctx, idea, { documents, quotes: quotes.length, suppliers: suppliers.length, flags: flags.length, verdict: demand.verdict });
  const { version: _specVersion, dated: _dated, ...specFields } = obj(idea.spec);
  return {
    ...ideaSummary(ctx, idea),
    audience: str(idea.audience) ?? settings.audience, audience_source: str(idea.audience) ? 'idea' : settings.audience ? 'workspace' : null,
    created_by: str(idea.created_by) ?? 'agent',
    steps: IDEA_STEPS.map(step => { const state = stepState(idea, step); return { step, name_zh: STEPS[step].zh, name_en: STEPS[step].en, role: STEPS[step].role, ...state, overdue: OVERDUE(state, day) }; }),
    research: { evidence, summary: str(obj(idea.research).summary), score: scored ? score : null },
    concept: idea.concept ? { name: str(obj(idea.concept).name), pitch: str(obj(idea.concept).pitch), features: arr<string>(obj(idea.concept).features),
      differentiator: str(obj(idea.concept).differentiator), image_media_id: str(obj(idea.concept).image_media_id),
      image: imageOf(ctx, str(obj(idea.concept).image_media_id)) } : null,
    spec: idea.spec ? { ...specFields, version: specVersion, dated: str(obj(idea.spec).dated) } : null,
    compliance: { traits: arr<string>(obj(idea.compliance).traits), claims: arr<string>(obj(idea.compliance).claims), notes: str(obj(idea.compliance).notes), flags,
      markets_without_rules: flags.filter(flag => flag.regime === 'not covered').map(flag => flag.market), disclaimer: COMPLIANCE_DISCLAIMER },
    economics: economics ? { ...economics, sources: str(obj(idea.economics).sources) } : null,
    sourcing: { suppliers: suppliers.map(row => supplierView(ctx, row)), quotes, chosen_supplier_id: chosen },
    documents,
    demand,
    margin_rule: settings.margin_rule,
    next_for_agent: next.agent.slice(0, 4), waiting_for_owner_actions: next.owner,
    rules: IDEA_RULES,
  };
}
export type IdeaDetail = ReturnType<typeof ideaDetail>;

export function ideasBoard(ctx: Context, options: { status?: string; limit?: number } = {}) {
  const all = ctx.list(IDEA);
  const rows = all.filter(row => options.status ? row.status === options.status : row.status !== 'archived')
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  const ideas = rows.slice(0, options.limit ?? 100).map(row => ideaSummary(ctx, row));
  const settings = ideaSettings(ctx);
  return {
    ideas, total: rows.length, truncated: rows.length > ideas.length,
    settings: { margin_rule: settings.margin_rule, currency: settings.currency, audience: settings.audience },
    suppliers: ctx.list(SUPPLIER).filter(row => row.status !== 'archived').length,
    // The supervisor's round: what is late and who it is waiting for.
    supervisor: {
      active: all.filter(row => row.status === 'active').length,
      waiting_for_owner: ideas.reduce((sum, idea) => sum + idea.waiting_for_owner, 0),
      suggestions_to_pick: all.filter(awaitingPick).length,
      overdue: ideas.flatMap(idea => idea.overdue.map(item => ({ idea_id: idea.idea_id, name: idea.name, ...item }))),
    },
    rules: IDEA_RULES, web_url: ideaWebUrl(ctx),
  };
}

export function suppliersView(ctx: Context) {
  const ideas = ctx.list(IDEA);
  return { suppliers: ctx.list(SUPPLIER).filter(row => row.status !== 'archived').sort((a, b) => String(a.name).localeCompare(String(b.name))).map(row => ({
    ...supplierView(ctx, row),
    ideas: ideas.filter(idea => arr<string>(obj(idea.sourcing).supplier_ids).includes(row.id)).map(idea => ({ idea_id: idea.id, name: String(idea.name) })),
    quotes: ctx.list(QUOTE).filter(quote => quote.supplier_id === row.id).length,
  })) };
}
