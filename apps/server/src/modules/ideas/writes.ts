// What an Agent (or a person) may save on an idea (phase1-design E59): drafts of the 9 steps, suppliers, quotes and
// documents. Nothing here approves, sends, chooses or decides: those are the owner's (owner.ts, HUMAN_ONLY).
import { Problem, type Context, type Data, type Row } from '@smartsell/contracts';
import { resolveMedia } from '../posting/schedule.js';
import { parseToolArgs } from '../posting/schemas.js';
import type { Evidence } from './compute.js';
import {
  DOCUMENT, IDEA, QUOTE, SUGGESTION_LIMIT, SUPPLIER, authorship, awaitingPick, demandView, documentsOf, draftSteps, evidenceOf, ideaDetail, ideaFlags, ideaNumbers, ideaSettings, ideaWebUrl,
  openIdea, pickedIdea, supplierRow, testPost, today,
} from './model.js';
import { DOCUMENTS, IDEA_RULES, type IdeaStep } from './roles.js';

const obj = (value: unknown): Data => value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {};
const arr = <T = Data>(value: unknown): T[] => Array.isArray(value) ? value as T[] : [];
const invalid = (path: string, message: string) => new Problem(422, 'INVALID_ARGUMENTS', message, { issues: [{ path, code: 'invalid', message }] });

function saved(ctx: Context, idea: Row, extra: Data = {}) {
  const view = ideaDetail(ctx, idea.id);
  return { idea_id: idea.id, name: view.name, status: view.status, steps: view.steps.map(step => ({ step: step.step, status: step.status })), ...extra,
    next_for_agent: view.next_for_agent, waiting_for_owner: view.waiting_for_owner_actions, rules: IDEA_RULES, web_url: view.web_url };
}
function touch(ctx: Context, idea: Row, patch: Data, steps: readonly IdeaStep[]) {
  const row = ctx.update(IDEA, idea.id, { ...patch, steps: draftSteps(ctx, { ...idea, ...patch } as Row, steps) });
  ctx.emit('ideas.updated', { idea_id: idea.id, steps: [...steps] });
  return row;
}

export function startIdea(ctx: Context, body: unknown) {
  const args = parseToolArgs('idea_start', body);
  const requestId = args.request_id;
  // The same request_id answers with the idea it already made (a retried call never makes two).
  const existing = requestId ? ctx.list(IDEA).find(row => row.request_id === requestId) : undefined;
  if (existing) return saved(ctx, existing, { reused: true });
  const settings = ideaSettings(ctx);
  // Only an Agent's own proposal is a suggestion: what a person types in the web app is theirs.
  const suggested = args.suggested === true && authorship(ctx) === 'agent';
  if (suggested && ctx.list(IDEA).filter(awaitingPick).length >= SUGGESTION_LIMIT) {
    throw new Problem(409, 'IDEA_SUGGESTION_LIMIT', `There are already ${SUGGESTION_LIMIT} suggested ideas the owner has not picked. Ask the owner to shortlist or archive some in the web app before you suggest more.`, {
      owner_message: `AI 助手提議的點子已經有 ${SUGGESTION_LIMIT} 個還沒處理。請先在網頁的新品頁把想做的按「入選」，不要的封存。`, web_url: ideaWebUrl(ctx),
    });
  }
  const row = ctx.create(IDEA, {
    idea: args.idea.trim(), name: (args.name ?? args.idea).trim().slice(0, 80), category: args.category?.trim() ?? null, markets: [...new Set(args.markets ?? [])],
    audience: args.audience?.trim() ?? null, status: 'active', shortlisted: false, suggested, created_by: authorship(ctx), request_id: requestId ?? null,
    steps: {}, research: { evidence: [], scores: {}, summary: null, evidence_seq: 0 }, concept: null, spec: null, compliance: null, economics: null,
    sourcing: { supplier_ids: [], chosen_supplier_id: null }, demand: null, decision: null,
  });
  const drafted = touch(ctx, row, {}, ['brief']);
  ctx.emit('ideas.created', { idea_id: row.id });
  return saved(ctx, drafted, { ...(suggested && { suggested: true, suggestion_note: 'Add evidence and scores with idea_research, then stop: the owner picks which suggestions go on.' }),
    ...(!args.audience && !settings.audience && { note: 'No audience was given. Ask the owner who it is for, or continue without one; never invent it.' }),
    ...(!args.markets?.length && { markets_note: 'No markets were given, so there are no compliance flags yet. Ask the owner where it will be sold.' }) });
}

export function saveResearch(ctx: Context, id: string, body: unknown) {
  const args = parseToolArgs('idea_research', { ...obj(body), idea_id: id });
  if (!args.evidence && !args.remove_refs && !args.scores && args.summary === undefined) throw invalid('evidence', 'Send at least one of evidence, remove_refs, scores or summary.');
  const idea = openIdea(ctx, id);
  const research = obj(idea.research);
  let evidence = evidenceOf(idea);
  let seq = typeof research.evidence_seq === 'number' ? research.evidence_seq : evidence.length;
  const changed: IdeaStep[] = [];
  if (args.remove_refs) {
    const unknown = args.remove_refs.find(ref => !evidence.some(item => item.ref === ref));
    if (unknown) throw invalid('remove_refs', `Unknown evidence ref ${unknown}. Read the refs from idea_get.`);
    evidence = evidence.filter(item => !args.remove_refs!.includes(item.ref));
    changed.push('scan');
    // A score that cited removed evidence changes value, so its approval no longer holds.
    if (Object.values(obj(research.scores)).some(score => arr<string>(obj(score).evidence_refs).some(ref => args.remove_refs!.includes(ref)))) changed.push('score');
  }
  for (const [index, item] of (args.evidence ?? []).entries()) {
    if (!item.url && item.kind !== 'own_metrics') throw invalid(`evidence[${index}].url`, `evidence[${index}].url is required: give the page you opened (only own_metrics has none).`);
    if (evidence.length >= 60) throw invalid('evidence', 'An idea keeps at most 60 evidence items; remove the weakest with remove_refs.');
    seq += 1;
    evidence.push({ ref: `ev${seq}`, kind: item.kind, title: item.title.trim(), finding: item.finding.trim(), url: item.url ?? null, observed_on: item.observed_on ?? null, added_at: ctx.now } satisfies Evidence);
    if (!changed.includes('scan')) changed.push('scan');
  }
  const scores = { ...obj(research.scores) };
  if (args.scores) {
    for (const [key, value] of Object.entries(args.scores)) {
      const unknown = value.evidence_refs.find(ref => !evidence.some(item => item.ref === ref));
      if (unknown) throw invalid(`scores.${key}.evidence_refs`, `scores.${key}.evidence_refs names ${unknown}, which is not evidence of this idea. Add the evidence first (the result lists the refs).`);
      scores[key] = { score: value.score, evidence_refs: [...new Set(value.evidence_refs)], note: value.note ?? null };
    }
    if (!changed.includes('score')) changed.push('score');
  }
  const next = { evidence, scores, summary: args.summary === undefined ? research.summary ?? null : args.summary.trim(), evidence_seq: seq };
  const row = touch(ctx, idea, { research: next }, changed);
  const numbers = ideaNumbers(ctx, row);
  return saved(ctx, row, { evidence: evidence.map(item => ({ ref: item.ref, kind: item.kind, title: item.title })), evidence_level: numbers.score.evidence_level,
    opportunity_score: numbers.scored ? { score: numbers.score.score, defaults: numbers.score.defaults, unsupported: numbers.score.unsupported } : null });
}

export function saveDefinition(ctx: Context, id: string, body: unknown) {
  const args = parseToolArgs('idea_define', { ...obj(body), idea_id: id });
  if (!args.concept && args.image_media_id === undefined && !args.spec && !args.compliance) throw invalid('concept', 'Send at least one of concept, image_media_id, spec or compliance.');
  const idea = pickedIdea(ctx, id);
  const patch: Data = {};
  const changed: IdeaStep[] = [];
  if (args.concept || args.image_media_id !== undefined) {
    const concept: Data = { ...obj(idea.concept), ...(args.concept ?? {}) };
    if (args.image_media_id !== undefined) {
      if (args.image_media_id !== null) {
        // The same lookup as post_schedule (MEDIA_NOT_FOUND, MEDIA_FAILED); still uploading is fine.
        const [media] = resolveMedia(ctx, [args.image_media_id]);
        if (media!.kind !== 'image') throw invalid('image_media_id', 'image_media_id must be an image from media_upload, not a video.');
      }
      concept.image_media_id = args.image_media_id;
    }
    if (!concept.name) throw invalid('concept', 'Save the concept (name, pitch, features) before or together with its image.');
    patch.concept = concept;
    changed.push('concept');
  }
  if (args.spec) {
    // A dated, numbered specification: every supplier is asked to quote the same version.
    patch.spec = { ...args.spec, version: (Number(obj(idea.spec).version) || 0) + 1, dated: today(ctx) };
    changed.push('spec');
  }
  if (args.compliance) {
    patch.compliance = { traits: [...new Set(args.compliance.traits)], claims: args.compliance.claims.map(claim => claim.trim()), notes: args.compliance.notes ?? null };
    changed.push('compliance');
  }
  const row = touch(ctx, idea, patch, changed);
  const flags = ideaFlags(ctx, row);
  return saved(ctx, row, {
    ...(args.spec && { spec_version: Number(obj(row.spec).version) }),
    ...(args.compliance && { compliance_flags: flags.map(flag => ({ market: flag.market, trait: flag.trait, regime: flag.regime, check: flag.check_en, ...(flag.matched && { matched: flag.matched }) })),
      ...(!arr(row.markets).length && { compliance_note: 'The idea has no markets, so only claim flags are shown. Ask the owner where it will be sold.' }),
      disclaimer: 'Flags say what to look into. They are not a legal opinion and no flag does not mean safe or lawful to sell.' }),
  });
}

export function saveEconomics(ctx: Context, id: string, body: unknown) {
  const { idea_id: _id, ...input } = parseToolArgs('idea_economics', { ...obj(body), idea_id: id });
  const idea = pickedIdea(ctx, id);
  const row = touch(ctx, idea, { economics: input }, ['economics']);
  const { economics } = ideaNumbers(ctx, row);
  return saved(ctx, row, { economics, note: 'Estimates until the owner chooses a supplier quote. Costs under not_included were left at 0 because no source was given: the real margin is lower.' });
}

export function saveSourcing(ctx: Context, id: string, body: unknown) {
  const args = parseToolArgs('idea_sourcing', { ...obj(body), idea_id: id });
  if (!args.suppliers && !args.quotes) throw invalid('suppliers', 'Send suppliers, quotes or both.');
  const idea = pickedIdea(ctx, id);
  const linked = new Set(arr<string>(obj(idea.sourcing).supplier_ids));
  const savedSuppliers: Data[] = [];
  for (const [index, item] of (args.suppliers ?? []).entries()) {
    const { supplier_id: supplierId, ...fields } = item;
    const name = fields.name.trim();
    // The directory is shared between ideas: the same name is the same supplier.
    const existing = supplierId ? supplierRow(ctx, supplierId) : ctx.list(SUPPLIER).find(row => row.status !== 'archived' && String(row.name).toLowerCase() === name.toLowerCase());
    if (!existing && ctx.list(SUPPLIER).length >= 500) throw invalid(`suppliers[${index}]`, 'The supplier directory is full (500).');
    const values = { ...fields, name };
    const row = existing ? ctx.update(SUPPLIER, existing.id, values) : ctx.create(SUPPLIER, { ...values, status: 'active', added_by: authorship(ctx) });
    linked.add(row.id);
    savedSuppliers.push({ supplier_id: row.id, name: row.name, new: !existing });
  }
  const specVersion = Number(obj(idea.spec).version) || null;
  const savedQuotes: Data[] = [];
  for (const [index, item] of (args.quotes ?? []).entries()) {
    const supplier = supplierRow(ctx, item.supplier_id);
    if (!linked.has(supplier.id)) throw invalid(`quotes[${index}].supplier_id`, `quotes[${index}].supplier_id is not a supplier of this idea. Add it under suppliers first.`);
    if (item.valid_until && item.valid_until < today(ctx)) throw invalid(`quotes[${index}].valid_until`, `quotes[${index}].valid_until is in the past: this quote has expired. Ask the owner for a current one.`);
    const row = ctx.create(QUOTE, { ...item, idea_id: idea.id, spec_version: specVersion, recorded_at: ctx.now, recorded_by: authorship(ctx) });
    savedQuotes.push({ quote_id: row.id, supplier_id: supplier.id, supplier_name: supplier.name });
  }
  const row = touch(ctx, idea, { sourcing: { ...obj(idea.sourcing), supplier_ids: [...linked] } }, ['sourcing']);
  return saved(ctx, row, { suppliers: savedSuppliers, quotes: savedQuotes,
    note: 'You never contact a supplier. Draft the enquiry with idea_document (kind supplier_enquiry); the owner reads it, sends it and gives you the reply. Only the owner chooses a supplier.' });
}

export function saveDocument(ctx: Context, id: string, body: unknown) {
  const args = parseToolArgs('idea_document', { ...obj(body), idea_id: id });
  const idea = pickedIdea(ctx, id);
  if (args.kind === 'supplier_enquiry') {
    if (!args.supplier_id) throw invalid('supplier_id', 'supplier_id is required for a supplier_enquiry: one enquiry is addressed to one supplier.');
    const supplier = supplierRow(ctx, args.supplier_id);
    if (!arr<string>(obj(idea.sourcing).supplier_ids).includes(supplier.id)) throw invalid('supplier_id', 'supplier_id is not a supplier of this idea. Add it with idea_sourcing first.');
    if (!idea.spec) throw new Problem(409, 'SPEC_REQUIRED', 'Save the specification with idea_define before drafting an enquiry: every supplier is asked to quote the same dated specification.');
  } else if (args.supplier_id) throw invalid('supplier_id', `supplier_id is only for a supplier_enquiry, not for ${args.kind}.`);
  const previous = documentsOf(ctx, idea.id).filter(row => row.kind === args.kind && String(row.supplier_id ?? '') === (args.supplier_id ?? ''));
  if (previous.length >= 30) throw invalid('markdown', 'This document already has 30 versions.');
  const row = ctx.create(DOCUMENT, { idea_id: idea.id, kind: args.kind, title: args.title.trim(), markdown: args.markdown, supplier_id: args.supplier_id ?? null,
    doc_version: previous.length + 1, status: 'draft', authorship: authorship(ctx), spec_version: Number(obj(idea.spec).version) || null, sent_at: null, sent_via: null });
  ctx.update(IDEA, idea.id, {});
  ctx.emit('ideas.updated', { idea_id: idea.id, document_id: row.id });
  const claimFlags = args.kind === 'listing' ? ideaFlags(ctx, ctx.get(IDEA, idea.id)).filter(flag => flag.regime === 'listing text') : [];
  return saved(ctx, ctx.get(IDEA, idea.id), { document: { document_id: row.id, kind: args.kind, version: row.doc_version, status: 'draft', role: DOCUMENTS[args.kind].role },
    ...(args.kind === 'supplier_enquiry' && { note: 'Not sent. The owner reads this enquiry in the web app, sends it themselves and marks it sent.' }),
    ...(claimFlags.length && { listing_flags: claimFlags.map(flag => ({ matched: flag.matched, check: flag.check_en })) }) });
}

export function saveDemandTest(ctx: Context, id: string, body: unknown) {
  const args = parseToolArgs('idea_demand_test', { ...obj(body), idea_id: id });
  const idea = pickedIdea(ctx, id);
  const before = obj(idea.demand);
  const postIds = args.post_ids ? [...new Set(args.post_ids)] : arr<string>(before.post_ids);
  for (const [index, postId] of (args.post_ids ?? []).entries()) {
    const post = testPost(ctx, postId);
    if (post.provider !== 'x' && post.provider !== 'tiktok') throw invalid(`post_ids[${index}]`, `post_ids[${index}] is a ${post.provider || 'unknown'} post; a demand test reads metrics, which SmartSell has only for X and TikTok posts.`);
  }
  for (const [index, item] of (args.intent_comments ?? []).entries()) {
    if (!postIds.includes(item.post_id)) throw invalid(`intent_comments[${index}].post_id`, `intent_comments[${index}].post_id is not one of this test's post_ids.`);
    if (!ctx.list('post_comment').some(row => row.post_id === item.post_id && row.ref === item.comment_ref)) {
      throw invalid(`intent_comments[${index}].comment_ref`, `intent_comments[${index}].comment_ref is not a comment SmartSell read on that post. Read them with comments_list first.`);
    }
  }
  // Thresholds are set before results. Changing them once there are views is allowed, and said out loud in the verdict.
  const thresholds = (['min_views', 'min_engagement_rate', 'min_intent'] as const).filter(key => args[key] !== undefined && before[key] !== undefined && args[key] !== before[key]);
  const hadResults = (demandView(ctx, idea).totals?.views ?? 0) > 0;
  const demand = {
    ...before, post_ids: postIds, signals: arr(before.signals),
    ...(args.hypothesis !== undefined && { hypothesis: args.hypothesis.trim() }),
    ...(args.min_views !== undefined && { min_views: args.min_views }), ...(args.min_engagement_rate !== undefined && { min_engagement_rate: args.min_engagement_rate }),
    ...(args.min_intent !== undefined && { min_intent: args.min_intent }), ...(args.ends_on !== undefined && { ends_on: args.ends_on }),
    ...(args.intent_comments !== undefined && { intent_comments: args.intent_comments }),
    ...(thresholds.length && hadResults && { changed_after_results: true }),
    planned_at: before.planned_at ?? ctx.now,
  };
  const row = touch(ctx, idea, { demand }, ['demand']);
  const view = demandView(ctx, row);
  return saved(ctx, row, { demand: { verdict: view.verdict, reasons: view.reasons, totals: view.totals, plan: view.plan, posts: view.posts.map(post => ({ post_id: post.post_id, published: post.published, views: post.views, read_at_local: post.read_at_local })) },
    note: view.verdict === 'cannot_tell' || view.verdict === 'no_test' ? 'There is no verdict yet. Tell the owner it cannot be told yet and why (reasons); do not present it as a yes or a no.' : 'Only the owner decides go or no-go.',
    ...(thresholds.length && hadResults && { warning: 'Thresholds were changed after results came in; the verdict says so.' }) });
}

export { ideaWebUrl };
