// Idea to product (phase1-design E59): a product idea goes through 9 steps played by 11 roles, from a market scan to a
// factory enquiry and a demand test on real posts. Full hub_* / views_* names (§4.6). Agent-callable: the reads and the
// seven draft writes. Person only (HUMAN_ONLY, and requireHuman inside each): reviewing a step, shortlisting, marking an
// enquiry sent, choosing a supplier, recording pre-orders, the go / no-go decision and the settings.
import { ADMIN, READ, WRITE, type Operation } from '@smartsell/contracts';
import { ideaDetail, ideasBoard, suppliersView } from './model.js';
import { chooseSupplier, decide, markDocumentSent, recordDemandSignal, reviewStep, shortlist, updateSettings } from './owner.js';
import { saveDefinition, saveDemandTest, saveDocument, saveEconomics, saveResearch, saveSourcing, startIdea } from './writes.js';

export const operations: Operation[] = [
  { method: 'GET', path: '/views/ideas', name: 'views_ideas', roles: READ,
    summary: 'The product ideas board: step, opportunity score, margin against the rule, demand verdict and what is waiting or overdue',
    run: (ctx, input) => ideasBoard(ctx, { ...(input.query.status && { status: input.query.status }) }) },
  { method: 'GET', path: '/views/ideas/:id', name: 'views_idea', roles: READ,
    summary: 'One product idea with its 9 steps, evidence, compliance flags, unit economics, suppliers, quotes, documents and demand test',
    run: (ctx, input) => ideaDetail(ctx, input.params.id!, { fullDocuments: true }) },
  { method: 'GET', path: '/views/idea-suppliers', name: 'views_idea_suppliers', roles: READ,
    summary: "The owner's supplier directory with the ideas each supplier is on",
    run: ctx => suppliersView(ctx) },
  { method: 'POST', path: '/hub/ideas', name: 'hub_ideas_start', roles: WRITE,
    summary: 'Start a product idea from one sentence (a draft; nothing is decided)',
    run: (ctx, input) => startIdea(ctx, input.body) },
  { method: 'POST', path: '/hub/ideas/:id/research', name: 'hub_ideas_research', roles: WRITE,
    summary: 'Add market evidence and score an idea; the hub computes the opportunity score',
    run: (ctx, input) => saveResearch(ctx, input.params.id!, input.body) },
  { method: 'POST', path: '/hub/ideas/:id/define', name: 'hub_ideas_define', roles: WRITE,
    summary: 'Save the concept, specification and compliance traits of an idea; the hub returns compliance flags',
    run: (ctx, input) => saveDefinition(ctx, input.params.id!, input.body) },
  { method: 'POST', path: '/hub/ideas/:id/economics', name: 'hub_ideas_economics', roles: WRITE,
    summary: 'Save unit economics inputs; the hub computes landed cost and gross margin against the margin rule',
    run: (ctx, input) => saveEconomics(ctx, input.params.id!, input.body) },
  { method: 'POST', path: '/hub/ideas/:id/sourcing', name: 'hub_ideas_sourcing', roles: WRITE,
    summary: 'Add candidate suppliers and record their quotes (no supplier is contacted)',
    run: (ctx, input) => saveSourcing(ctx, input.params.id!, input.body) },
  { method: 'POST', path: '/hub/ideas/:id/documents', name: 'hub_ideas_document', roles: WRITE,
    summary: 'Save a new version of a spec pack, listing, supplier enquiry, compliance memo or decision brief (a draft; nothing is sent)',
    run: (ctx, input) => saveDocument(ctx, input.params.id!, input.body) },
  { method: 'POST', path: '/hub/ideas/:id/demand-test', name: 'hub_ideas_demand_test', roles: WRITE,
    summary: 'Plan a demand test on published posts and read its verdict',
    run: (ctx, input) => saveDemandTest(ctx, input.params.id!, input.body) },
  { method: 'POST', path: '/hub/ideas/:id/steps/:step/review', name: 'hub_ideas_review_step', roles: ADMIN,
    summary: 'Approve a step of an idea, return it with a note, or set its due date (person only)',
    run: (ctx, input) => reviewStep(ctx, input.params.id!, input.params.step!, input.body) },
  { method: 'POST', path: '/hub/ideas/:id/shortlist', name: 'hub_ideas_shortlist', roles: ADMIN,
    summary: 'Put an idea on the shortlist or take it off (person only)',
    run: (ctx, input) => shortlist(ctx, input.params.id!, input.body) },
  { method: 'POST', path: '/hub/ideas/:id/decide', name: 'hub_ideas_decide', roles: ADMIN,
    summary: 'Decide go, no-go or park for an idea, archive it or reopen it (person only)',
    run: (ctx, input) => decide(ctx, input.params.id!, input.body) },
  { method: 'POST', path: '/hub/ideas/:id/supplier', name: 'hub_ideas_choose_supplier', roles: ADMIN,
    summary: 'Choose the supplier whose quote the margin uses (person only)',
    run: (ctx, input) => chooseSupplier(ctx, input.params.id!, input.body) },
  { method: 'POST', path: '/hub/ideas/:id/demand-signals', name: 'hub_ideas_demand_signal', roles: ADMIN,
    summary: 'Record pre-orders, sign-ups or messages the owner counted for a demand test (person only)',
    run: (ctx, input) => recordDemandSignal(ctx, input.params.id!, input.body) },
  { method: 'POST', path: '/hub/idea-documents/:id/sent', name: 'hub_idea_documents_mark_sent', roles: ADMIN,
    summary: 'Mark a supplier enquiry as sent by the owner (person only; SmartSell never sends one)',
    run: (ctx, input) => markDocumentSent(ctx, input.params.id!, input.body) },
  { method: 'PUT', path: '/hub/idea-settings', name: 'hub_ideas_settings', roles: ADMIN,
    summary: 'Set the margin rule, default currency and audience for product ideas (person only)',
    run: (ctx, input) => updateSettings(ctx, input.body) },
];

/** The person-only names (operations.ts HUMAN_ONLY lists the same). */
export const IDEA_HUMAN_ONLY = ['hub_ideas_review_step', 'hub_ideas_shortlist', 'hub_ideas_decide', 'hub_ideas_choose_supplier', 'hub_ideas_demand_signal',
  'hub_idea_documents_mark_sent', 'hub_ideas_settings'] as const;

export { ideaDetail, ideasBoard, suppliersView } from './model.js';
