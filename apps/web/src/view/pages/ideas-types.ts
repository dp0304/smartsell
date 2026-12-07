// The read models of the idea-to-product pages (phase1-design E59): views_ideas, views_idea and views_idea_suppliers.

export type IdeaStepKey = 'brief' | 'scan' | 'score' | 'concept' | 'spec' | 'compliance' | 'economics' | 'sourcing' | 'demand';
export type IdeaStepStatus = 'todo' | 'draft' | 'approved' | 'returned';
export type IdeaStatus = 'active' | 'go' | 'no_go' | 'parked' | 'archived';
export type DemandVerdict = 'no_test' | 'cannot_tell' | 'wanted' | 'not_wanted';

export interface IdeaSummaryView {
  idea_id: string; name: string; idea: string; category: string | null; markets: string[]; status: IdeaStatus | string; shortlisted: boolean;
  /** The assistant proposed it; awaiting_pick until the owner shortlists it (E60). */
  suggested?: boolean; awaiting_pick?: boolean;
  step: { step: IdeaStepKey; status: IdeaStepStatus };
  steps_approved: number; steps_draft: number;
  opportunity_score: number | null; evidence_level: 'none' | 'thin' | 'some' | 'strong'; evidence_count: number;
  gross_margin: number | null; margin_basis: 'estimate' | 'quote' | 'incomplete' | null; clears_rule: boolean | null;
  target_price: number | null; currency: string | null;
  demand_verdict: DemandVerdict;
  waiting_for_owner: number;
  overdue: { step: IdeaStepKey; due_on: string | null; with: 'owner' | 'agent' }[];
  decision: { decision: string; reason: string | null; decided_at: string | null } | null;
  image_media_id: string | null; updated_at: string; web_url: string;
}

export interface IdeaSettingsView { margin_rule: number; currency: string; audience: string | null }

export interface IdeasBoardView {
  ideas: IdeaSummaryView[]; total: number; truncated: boolean; settings: IdeaSettingsView; suppliers: number;
  supervisor: { active: number; waiting_for_owner: number; suggestions_to_pick?: number; overdue: { idea_id: string; name: string; step: IdeaStepKey; due_on: string | null; with: 'owner' | 'agent' }[] };
}

export interface IdeaStepView {
  step: IdeaStepKey; name_zh: string; name_en: string; role: string; status: IdeaStepStatus; updated_at: string | null; authorship: 'agent' | 'human' | null;
  reviewed_at: string | null; note: string | null; due_on: string | null; overdue: boolean;
}
export interface EvidenceView { ref: string; kind: string; title: string; finding: string; url: string | null; observed_on: string | null; added_at: string }
export interface DimensionView { score: number; given: number | null; source: 'given' | 'default'; supported: boolean; evidence_refs: string[]; note: string | null }
export interface ScoreView { score: number; dimensions: Record<string, DimensionView>; weights: Record<string, number>; evidence_level: string; defaults: string[]; unsupported: string[] }
export interface FlagView { id: string; market: string; trait: string; regime: string; check_zh: string; check_en: string; matched?: string; in_listing?: boolean }
export interface EconomicsView {
  currency: string; target_price: number; basis: 'estimate' | 'quote' | 'incomplete'; gross_margin: number | null; clears_rule: boolean | null; margin_rule: number;
  unit_cost?: number; landed_cost?: number; selling_costs?: number; gross_profit?: number; max_unit_cost_for_rule?: number;
  marketing_cost?: number | null; contribution_after_marketing?: number | null; one_off_costs?: number; first_order_units?: number | null;
  first_order_cost?: number | null; breakeven_units?: number | null;
  missing: string[]; not_included: string[]; quote: { quote_id: string; supplier_name: string } | null; note?: string | null; sources: string | null;
}
export interface SupplierView { supplier_id: string; name: string; kind: string; location: string | null; url: string | null; contact: string | null; checked: string | null; added_by: string }
export interface QuoteView {
  quote_id: string; supplier_id: string; supplier_name: string; unit_price: number; currency: string; quantity: number | null; moq: number | null;
  tooling_cost: number | null; sample_cost: number | null; lead_time_days: number | null; incoterm: string | null; incoterm_place: string | null;
  valid_until: string | null; includes: string | null; source: 'owner_forwarded' | 'public_listing' | string; spec_version: number | null; recorded_at: string; chosen: boolean;
}
export interface IdeaDocumentView {
  document_id: string; kind: 'spec_pack' | 'listing' | 'supplier_enquiry' | 'compliance_memo' | 'decision_brief' | string; title: string; version: number; versions: number;
  supplier_id: string | null; status: 'draft' | 'sent' | string; authorship: string; sent_at: string | null; sent_via: string | null; spec_version: number | null;
  outdated: boolean; updated_at: string; markdown: string; truncated: boolean;
}
export interface DemandView {
  hypothesis: string | null;
  plan: { min_views: number; min_engagement_rate: number; min_intent: number; ends_on: string | null; changed_after_results?: boolean } | null;
  thresholds_default: string[] | null;
  posts: { post_id: string; published: boolean; read_at: string | null; views: number | null; engagements: number | null; provider: string; url: string | null; read_at_local: string | null; web_url: string }[];
  signals: { kind: string; count: number; note: string | null; recorded_at: string | null }[];
  intent_comments: { post_id: string; comment_ref: string }[];
  verdict: DemandVerdict; reasons: string[];
  totals: { posts: number; posts_published: number; posts_read: number; views: number | null; engagements: number | null; engagement_rate: number | null;
    intent_owner: number; intent_comments: number; intent: number } | null;
}
export interface OwnerAction { action: 'pick_suggestion' | 'review_step' | 'send_enquiry' | 'choose_supplier' | 'decide' | 'reopen' | string; step?: IdeaStepKey; document_id?: string; title?: string; overdue_since?: string | null }
export interface AgentAction { step?: IdeaStepKey; document?: string; role: string; role_name: string; tool: string; returned_note?: string; overdue_since?: string | null }

export interface IdeaDetailView extends IdeaSummaryView {
  audience: string | null; audience_source: 'idea' | 'workspace' | null; created_by: string;
  steps: IdeaStepView[];
  research: { evidence: EvidenceView[]; summary: string | null; score: ScoreView | null };
  concept: { name: string | null; pitch: string | null; features: string[]; differentiator: string | null; image_media_id: string | null;
    image: { media_id: string; file_id: string | null; status: string } | null } | null;
  spec: ({ version: number | null; dated: string | null; must_haves?: string[]; open_questions?: string[] } & Record<string, unknown>) | null;
  compliance: { traits: string[]; claims: string[]; notes: string | null; flags: FlagView[]; markets_without_rules: string[]; disclaimer: { zh: string; en: string } };
  economics: EconomicsView | null;
  sourcing: { suppliers: SupplierView[]; quotes: QuoteView[]; chosen_supplier_id: string | null };
  documents: IdeaDocumentView[];
  demand: DemandView;
  margin_rule: number;
  next_for_agent: AgentAction[]; waiting_for_owner_actions: OwnerAction[];
}

export interface IdeaSuppliersView { suppliers: (SupplierView & { ideas: { idea_id: string; name: string }[]; quotes: number })[] }
