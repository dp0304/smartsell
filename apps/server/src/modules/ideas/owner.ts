// The owner's decisions on an idea (phase1-design E59). Every one is person-only: the names are in HUMAN_ONLY
// (operations.ts) and each function calls requireHuman as defence in depth. An Agent drafts; a person reviews a step,
// shortlists, sends an enquiry, chooses a supplier, records real pre-orders and decides go or no-go.
import { Problem, type Context, type Data, type Row } from '@smartsell/contracts';
import { requireHuman } from '../../agent-actor.js';
import { audit } from '../account/input.js';
import {
  DOCUMENT, IDEA, MARGIN_RULE_BOUNDS, SETTINGS, SETTINGS_DEFAULT, ideaDetail, ideaRow, ideaSettings, openIdea, quotesOf, stepState, supplierRow,
} from './model.js';
import { IDEA_STEPS, type IdeaStep } from './roles.js';

const obj = (value: unknown): Data => value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {};
const arr = <T = Data>(value: unknown): T[] => Array.isArray(value) ? value as T[] : [];
const invalid = (path: string, message: string) => new Problem(422, 'INVALID_ARGUMENTS', message, { issues: [{ path, code: 'invalid', message }] });
function only(body: Data, allowed: readonly string[]) {
  const extra = Object.keys(body ?? {}).find(key => !allowed.includes(key));
  if (extra) throw invalid(extra, `不認得的欄位 ${extra}。可用：${allowed.join('、')}`);
}
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const text = (value: unknown, path: string, max: number) => {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > max) throw invalid(path, `${path} 需為 ${max} 個字以內的文字`);
  return value.trim() || null;
};
function changed(ctx: Context, idea: Row, action: string, data: Data = {}) {
  audit(ctx, `ideas.${action}`, { idea_id: idea.id, ...data });
  ctx.emit('ideas.updated', { idea_id: idea.id, action });
  return ideaDetail(ctx, idea.id);
}

/** Approve a step's draft, send it back with a note, or set when it is due (the supervisor chases what is late). */
export function reviewStep(ctx: Context, id: string, step: string, body: Data) {
  requireHuman(ctx, 'hub_ideas_review_step');
  only(body, ['decision', 'note', 'due_on']);
  if (!(IDEA_STEPS as readonly string[]).includes(step)) throw invalid('step', `不認得的步驟 ${step}`);
  const idea = openIdea(ctx, id);
  const state = stepState(idea, step as IdeaStep);
  const next: Data = { ...obj(obj(idea.steps)[step]) };
  if (body.due_on !== undefined) {
    if (body.due_on !== null && (typeof body.due_on !== 'string' || !DATE.test(body.due_on))) throw invalid('due_on', '期限需為 YYYY-MM-DD，或留空清除');
    next.due_on = body.due_on;
  }
  if (body.decision !== undefined) {
    if (body.decision !== 'approve' && body.decision !== 'return') throw invalid('decision', 'decision 需為 approve 或 return');
    if (state.status === 'todo') throw new Problem(409, 'STEP_EMPTY', '這一步還沒有草稿，沒有東西可以核准或退回。');
    const note = text(body.note, 'note', 1000);
    if (body.decision === 'return' && !note) throw invalid('note', '退回時請寫下要改什麼，AI 助手會照這段話修改。');
    Object.assign(next, { status: body.decision === 'approve' ? 'approved' : 'returned', reviewed_at: ctx.now, reviewed_by: ctx.actorId, note });
  } else if (body.due_on === undefined) throw invalid('decision', '請給 decision（approve 或 return）或 due_on');
  ctx.update(IDEA, idea.id, { steps: { ...obj(idea.steps), [step]: next } });
  return changed(ctx, idea, 'step_reviewed', { step, decision: body.decision ?? null, due_on: next.due_on ?? null });
}

export function shortlist(ctx: Context, id: string, body: Data) {
  requireHuman(ctx, 'hub_ideas_shortlist');
  only(body, ['shortlisted']);
  if (typeof body.shortlisted !== 'boolean') throw invalid('shortlisted', 'shortlisted 需為 true 或 false');
  const idea = openIdea(ctx, id);
  ctx.update(IDEA, idea.id, { shortlisted: body.shortlisted });
  return changed(ctx, idea, 'shortlisted', { shortlisted: body.shortlisted });
}

const DECISIONS = ['go', 'no_go', 'park', 'reopen', 'archive'] as const;
const STATUS_AFTER = { go: 'go', no_go: 'no_go', park: 'parked', reopen: 'active', archive: 'archived' } as const;

/** Go, no-go, park, archive or reopen. The hub never blocks the owner's decision; the page shows what is still open. */
export function decide(ctx: Context, id: string, body: Data) {
  requireHuman(ctx, 'hub_ideas_decide');
  only(body, ['decision', 'reason']);
  const decision = DECISIONS.find(item => item === body.decision);
  if (!decision) throw invalid('decision', `decision 需為 ${DECISIONS.join('、')} 其中之一`);
  const idea = ideaRow(ctx, id);
  if (decision === 'reopen' && idea.status === 'active') throw new Problem(409, 'IDEA_ALREADY_OPEN', '這個新品想法本來就在進行中。');
  if (decision !== 'reopen' && decision !== 'archive' && idea.status !== 'active') throw new Problem(409, 'IDEA_CLOSED', '這個新品想法已經做過決定。要改決定，請先重新開啟。');
  const reason = text(body.reason, 'reason', 1000);
  ctx.update(IDEA, idea.id, { status: STATUS_AFTER[decision],
    decision: decision === 'reopen' ? null : { decision, reason, decided_at: ctx.now, decided_by: ctx.actorId } });
  return changed(ctx, idea, 'decided', { decision });
}

/** The supplier whose quote the margin uses. null clears the choice. */
export function chooseSupplier(ctx: Context, id: string, body: Data) {
  requireHuman(ctx, 'hub_ideas_choose_supplier');
  only(body, ['supplier_id']);
  const idea = openIdea(ctx, id);
  let chosen: string | null = null;
  if (body.supplier_id !== null) {
    if (typeof body.supplier_id !== 'string') throw invalid('supplier_id', 'supplier_id 需為這個新品的供應商，或 null 清除');
    const supplier = supplierRow(ctx, body.supplier_id);
    if (!arr<string>(obj(idea.sourcing).supplier_ids).includes(supplier.id)) throw invalid('supplier_id', '這家供應商不在這個新品的名單裡。');
    if (!quotesOf(ctx, idea.id).some(quote => quote.supplier_id === supplier.id && quote.source === 'owner_forwarded')) {
      throw new Problem(409, 'QUOTE_REQUIRED', '這家供應商還沒有正式報價（只有公開頁面上的參考價，或完全沒有）。請先把詢價信寄出去，拿到回覆後交給 AI 助手記錄。');
    }
    chosen = supplier.id;
  }
  ctx.update(IDEA, idea.id, { sourcing: { ...obj(idea.sourcing), chosen_supplier_id: chosen } });
  return changed(ctx, idea, 'supplier_chosen', { supplier_id: chosen });
}

const SENT_VIA = ['email', 'platform_message', 'chat', 'other'] as const;

/** The owner sent this enquiry themselves; SmartSell never sends one. A sent version is kept as it was sent. */
export function markDocumentSent(ctx: Context, documentId: string, body: Data) {
  requireHuman(ctx, 'hub_idea_documents_mark_sent');
  only(body, ['sent_via', 'sent_on']);
  const row = ctx.list(DOCUMENT).find(item => item.id === documentId);
  if (!row) throw new Problem(404, 'DOCUMENT_NOT_FOUND', '找不到這份文件。');
  if (row.kind !== 'supplier_enquiry') throw new Problem(409, 'NOT_AN_ENQUIRY', '只有詢價信需要標記「已寄出」。');
  if (row.status === 'sent') throw new Problem(409, 'ALREADY_SENT', '這封詢價信已經標記為寄出了。');
  const via = SENT_VIA.find(item => item === (body.sent_via ?? 'email'));
  if (!via) throw invalid('sent_via', `sent_via 需為 ${SENT_VIA.join('、')} 其中之一`);
  if (body.sent_on !== undefined && (typeof body.sent_on !== 'string' || !DATE.test(body.sent_on))) throw invalid('sent_on', '寄出日期需為 YYYY-MM-DD');
  const idea = openIdea(ctx, String(row.idea_id));
  ctx.update(DOCUMENT, row.id, { status: 'sent', sent_at: typeof body.sent_on === 'string' ? `${body.sent_on}T00:00:00.000Z` : ctx.now, sent_via: via, sent_by: ctx.actorId });
  return changed(ctx, idea, 'enquiry_sent', { document_id: row.id, supplier_id: row.supplier_id ?? null, sent_via: via });
}

const SIGNAL_KINDS = ['preorder', 'signup', 'waitlist', 'message'] as const;

/** Real demand the owner counted themselves (pre-orders, sign-ups, people who wrote in). An Agent cannot record these. */
export function recordDemandSignal(ctx: Context, id: string, body: Data) {
  requireHuman(ctx, 'hub_ideas_demand_signal');
  only(body, ['kind', 'count', 'note']);
  const kind = SIGNAL_KINDS.find(item => item === body.kind);
  if (!kind) throw invalid('kind', `kind 需為 ${SIGNAL_KINDS.join('、')} 其中之一`);
  if (typeof body.count !== 'number' || !Number.isSafeInteger(body.count) || body.count < 0 || body.count > 1_000_000) throw invalid('count', 'count 需為 0 到 1000000 的整數');
  const idea = openIdea(ctx, id);
  const demand = obj(idea.demand);
  // One running total per kind: entering a new number replaces the old one.
  const signals = [...arr<Data>(demand.signals).filter(signal => signal.kind !== kind),
    { kind, count: body.count, note: text(body.note, 'note', 300), recorded_at: ctx.now, recorded_by: ctx.actorId }];
  ctx.update(IDEA, idea.id, { demand: { ...demand, post_ids: arr(demand.post_ids), signals } });
  return changed(ctx, idea, 'demand_signal', { kind, count: body.count });
}

/** The margin rule, the default currency and who the owner sells to. */
export function updateSettings(ctx: Context, body: Data) {
  requireHuman(ctx, 'hub_ideas_settings');
  only(body, ['margin_rule', 'currency', 'audience']);
  const patch: Data = {};
  if (body.margin_rule !== undefined) {
    if (typeof body.margin_rule !== 'number' || !(body.margin_rule >= MARGIN_RULE_BOUNDS[0] && body.margin_rule <= MARGIN_RULE_BOUNDS[1])) {
      throw invalid('margin_rule', `毛利門檻需為 ${MARGIN_RULE_BOUNDS[0] * 100}% 到 ${MARGIN_RULE_BOUNDS[1] * 100}% 之間（以小數表示，例如 0.55）`);
    }
    patch.margin_rule = body.margin_rule;
  }
  if (body.currency !== undefined) {
    if (typeof body.currency !== 'string' || !/^[A-Z]{3}$/.test(body.currency)) throw invalid('currency', '幣別需為 3 個大寫字母，例如 USD');
    patch.currency = body.currency;
  }
  if (body.audience !== undefined) patch.audience = text(body.audience, 'audience', 2000);
  if (!Object.keys(patch).length) throw invalid('margin_rule', '請至少給 margin_rule、currency 或 audience 其中一項');
  const row = ctx.list(SETTINGS)[0];
  if (row) ctx.update(SETTINGS, row.id, patch); else ctx.create(SETTINGS, { ...SETTINGS_DEFAULT, ...patch });
  audit(ctx, 'ideas.settings', patch);
  ctx.emit('ideas.settings.updated', { fields: Object.keys(patch) });
  return ideaSettings(ctx);
}
