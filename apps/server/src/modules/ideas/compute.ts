// The numbers of an idea (phase1-design E59): evidence level, opportunity score, unit economics and the demand-test
// verdict. Pure functions: the Agent supplies inputs and sources, the hub does the arithmetic, so the same inputs always
// give the same number and a value the Agent did not supply is listed instead of being invented.

export const EVIDENCE_KINDS = ['search_trend', 'marketplace', 'social_post', 'own_metrics', 'competitor', 'review', 'forum', 'supplier', 'other'] as const;
export type EvidenceKind = typeof EVIDENCE_KINDS[number];
export interface Evidence { ref: string; kind: EvidenceKind; title: string; finding: string; url: string | null; observed_on: string | null; added_at: string }
export type EvidenceLevel = 'none' | 'thin' | 'some' | 'strong';

/** How much the research rests on: the count of sources and how many different kinds they are. */
export function evidenceLevel(evidence: readonly Pick<Evidence, 'kind'>[]): EvidenceLevel {
  const kinds = new Set(evidence.map(item => item.kind)).size;
  if (!evidence.length) return 'none';
  if (evidence.length <= 2) return 'thin';
  return evidence.length >= 6 && kinds >= 3 ? 'strong' : 'some';
}

export const SCORE_DIMENSIONS = ['demand', 'competition', 'fit', 'supply'] as const;
export type ScoreDimension = typeof SCORE_DIMENSIONS[number];
export const SCORE_WEIGHTS: Record<ScoreDimension, number> = { demand: 0.35, competition: 0.2, fit: 0.2, supply: 0.25 };
/** A dimension nobody scored, and the ceiling of a score that cites no evidence. */
export const NEUTRAL_SCORE = 50;
export interface DimensionInput { score: number; evidence_refs: string[]; note?: string | null }
export interface DimensionScore { score: number; given: number | null; source: 'given' | 'default'; supported: boolean; evidence_refs: string[]; note: string | null }

/**
 * Opportunity score out of 100. A missing dimension counts as 50 and is listed in `defaults`; a score without evidence is
 * capped at 50 and listed in `unsupported`, so an optimistic guess cannot lift the total.
 */
export function opportunityScore(scores: Partial<Record<ScoreDimension, DimensionInput>> | undefined, evidence: readonly Evidence[]) {
  const known = new Set(evidence.map(item => item.ref));
  const dimensions = {} as Record<ScoreDimension, DimensionScore>;
  let total = 0;
  for (const key of SCORE_DIMENSIONS) {
    const input = scores?.[key];
    const refs = (input?.evidence_refs ?? []).filter(ref => known.has(ref));
    const supported = refs.length > 0;
    const score = !input ? NEUTRAL_SCORE : supported ? input.score : Math.min(input.score, NEUTRAL_SCORE);
    dimensions[key] = { score, given: input ? input.score : null, source: input ? 'given' : 'default', supported, evidence_refs: refs, note: input?.note ?? null };
    total += SCORE_WEIGHTS[key] * score;
  }
  return {
    score: Math.round(total), dimensions, weights: SCORE_WEIGHTS, evidence_level: evidenceLevel(evidence),
    defaults: SCORE_DIMENSIONS.filter(key => dimensions[key].source === 'default'),
    unsupported: SCORE_DIMENSIONS.filter(key => dimensions[key].source === 'given' && !dimensions[key].supported),
  };
}

// ---------- Unit economics ----------

/** Per-unit money in the idea's currency; rates are fractions (0.15 = 15%). */
export interface EconomicsInput {
  currency: string; target_price: number;
  unit_cost?: number | null; packaging_cost?: number | null; inbound_shipping?: number | null; duty_rate?: number | null;
  fulfilment_cost?: number | null; platform_fee_rate?: number | null; payment_fee_rate?: number | null; return_rate?: number | null;
  marketing_cost?: number | null; first_order_units?: number | null; tooling_cost?: number | null; sample_cost?: number | null;
}
export interface QuoteCost { quote_id: string; supplier_name: string; currency: string; unit_price: number; tooling_cost: number | null; sample_cost: number | null; moq: number | null }
/** Costs left out make the margin look better than it is, so each one the Agent did not give is named. */
export const COST_FIELDS = ['packaging_cost', 'inbound_shipping', 'duty_rate', 'fulfilment_cost', 'platform_fee_rate', 'payment_fee_rate', 'return_rate'] as const;

const money = (value: number) => Math.round(value * 100) / 100;
const ratio = (value: number) => Math.round(value * 10000) / 10000;
const given = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isFinite(value);

export function unitEconomics(input: EconomicsInput | undefined | null, rule: number, quote?: QuoteCost | null) {
  if (!input || !given(input.target_price) || input.target_price <= 0) return null;
  const price = input.target_price;
  // A chosen supplier's quote replaces the estimate only in the same currency: the hub has no exchange rates.
  const useQuote = !!quote && quote.currency === input.currency;
  const unitCost = useQuote ? quote.unit_price : input.unit_cost;
  if (!given(unitCost)) {
    return { currency: input.currency, target_price: money(price), basis: 'incomplete' as const, gross_margin: null, clears_rule: null, margin_rule: rule,
      missing: ['unit_cost'], not_included: [] as string[], quote: null, note: quote && !useQuote ? `The chosen quote is in ${quote.currency}; give unit_cost in ${input.currency}.` : null };
  }
  const value = (key: typeof COST_FIELDS[number]) => given(input[key]) ? input[key]! : 0;
  const landed = unitCost + value('packaging_cost') + value('inbound_shipping') + value('duty_rate') * unitCost;
  const selling = price * (value('platform_fee_rate') + value('payment_fee_rate') + value('return_rate')) + value('fulfilment_cost');
  const profit = price - landed - selling;
  const margin = profit / price;
  const tooling = useQuote && given(quote.tooling_cost) ? quote.tooling_cost : input.tooling_cost;
  const sample = useQuote && given(quote.sample_cost) ? quote.sample_cost : input.sample_cost;
  const oneOff = (given(tooling) ? tooling : 0) + (given(sample) ? sample : 0);
  const units = given(input.first_order_units) && input.first_order_units > 0 ? input.first_order_units : useQuote && given(quote.moq) && quote.moq > 0 ? quote.moq : null;
  // The unit cost at which the margin equals the rule: what to negotiate towards.
  const maxUnitCost = (price * (1 - rule) - selling - value('packaging_cost') - value('inbound_shipping')) / (1 + value('duty_rate'));
  return {
    currency: input.currency, target_price: money(price), basis: useQuote ? 'quote' as const : 'estimate' as const,
    unit_cost: money(unitCost), landed_cost: money(landed), selling_costs: money(selling), gross_profit: money(profit), gross_margin: ratio(margin),
    margin_rule: rule, clears_rule: margin >= rule, max_unit_cost_for_rule: money(Math.max(0, maxUnitCost)),
    marketing_cost: given(input.marketing_cost) ? money(input.marketing_cost) : null,
    contribution_after_marketing: given(input.marketing_cost) ? money(profit - input.marketing_cost) : null,
    one_off_costs: money(oneOff), first_order_units: units,
    first_order_cost: units ? money(units * landed + oneOff) : null,
    breakeven_units: oneOff > 0 && profit > 0 ? Math.ceil(oneOff / profit) : oneOff > 0 ? null : 0,
    missing: [] as string[],
    /** Left at 0 because nobody gave them: the real margin is lower by whatever these cost. */
    not_included: COST_FIELDS.filter(key => !given(input[key])) as string[],
    quote: useQuote ? { quote_id: quote.quote_id, supplier_name: quote.supplier_name } : null,
    note: quote && !useQuote ? `The chosen quote is in ${quote.currency}, not ${input.currency}, so the estimate is still used.` : null,
  };
}
export type UnitEconomics = NonNullable<ReturnType<typeof unitEconomics>>;

// ---------- Demand test ----------

export const DEMAND_DEFAULTS = { min_views: 1000, min_engagement_rate: 0.03, min_intent: 10 } as const;
export interface DemandPlan { min_views: number; min_engagement_rate: number; min_intent: number; ends_on: string | null; changed_after_results?: boolean }
export interface DemandPost {
  post_id: string; published: boolean; read_at: string | null;
  /** null: the page did not show the number (unknown, never 0). */
  views: number | null; engagements: number | null;
}
export type DemandVerdict = 'no_test' | 'cannot_tell' | 'wanted' | 'not_wanted';

/**
 * Whether people want it. Both ways need enough views; then intent (pre-orders, sign-ups, people asking to buy) decides.
 * Anything short of that is "cannot tell yet", never a guess.
 */
export function demandVerdict(plan: DemandPlan | null | undefined, posts: readonly DemandPost[], intent: { owner: number; comments: number }, today: string) {
  if (!plan || !posts.length) return { verdict: 'no_test' as DemandVerdict, reasons: ['no_test_posts'], totals: null };
  const read = posts.filter(post => post.read_at);
  const viewsKnown = read.filter(post => post.views !== null);
  const views = viewsKnown.reduce((sum, post) => sum + (post.views ?? 0), 0);
  // Engagement rate only over posts whose views are known, so the two numbers describe the same posts.
  const engagements = viewsKnown.reduce((sum, post) => sum + (post.engagements ?? 0), 0);
  const rate = views > 0 ? ratio(engagements / views) : null;
  const intentTotal = intent.owner + intent.comments;
  const totals = { posts: posts.length, posts_published: posts.filter(post => post.published).length, posts_read: read.length, views: viewsKnown.length ? views : null,
    engagements: viewsKnown.length ? engagements : null, engagement_rate: rate, intent_owner: intent.owner, intent_comments: intent.comments, intent: intentTotal };
  const reasons: string[] = [];
  if (!posts.some(post => post.published)) reasons.push('posts_not_published');
  else if (!read.length) reasons.push('metrics_not_read');
  else if (!viewsKnown.length) reasons.push('views_unknown');
  else if (views < plan.min_views) reasons.push('not_enough_views');
  const running = !!plan.ends_on && today <= plan.ends_on;
  if (reasons.length) return { verdict: 'cannot_tell' as DemandVerdict, reasons, totals };
  const intentMet = intentTotal >= plan.min_intent;
  const engaged = rate !== null && rate >= plan.min_engagement_rate;
  if (intentMet) return { verdict: 'wanted' as DemandVerdict, reasons: [engaged ? 'intent_and_engagement_met' : 'intent_met', ...(plan.changed_after_results ? ['thresholds_changed_after_results'] : [])], totals };
  // "No" is only said once the test is over; until then a slow start is still "cannot tell".
  if (running) return { verdict: 'cannot_tell' as DemandVerdict, reasons: ['test_still_running'], totals };
  if (!engaged) return { verdict: 'not_wanted' as DemandVerdict, reasons: ['enough_views_no_intent_low_engagement', ...(plan.changed_after_results ? ['thresholds_changed_after_results'] : [])], totals };
  return { verdict: 'cannot_tell' as DemandVerdict, reasons: ['engagement_without_intent'], totals };
}
