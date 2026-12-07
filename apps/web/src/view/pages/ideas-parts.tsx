// Shared pieces of the idea-to-product pages (phase1-design E59).
import { useState, type ReactNode } from 'react';
import { fill } from '../copy';
import { useViewContext } from '../data/use-view';
import { useText } from '../parts';
import { Badge } from '../hub-parts';
import { canSetUp } from './setup-data';
import { evidenceLevelText, ideaStatusText, ideas, stepStatusText, verdictText } from './ideas-copy';
import type { IdeaSummaryView } from './ideas-types';
import './ideas.css';

export const pct = (value: number | null | undefined) => typeof value === 'number' ? `${Math.round(value * 1000) / 10}%` : '';
export const money = (currency: string | null | undefined, value: number | null | undefined) =>
  typeof value === 'number' ? `${currency ?? ''} ${value.toFixed(2)}`.trim() : '';

/** Owners and admins make the decisions; everyone else reads. */
export const useCanDecide = () => canSetUp(useViewContext().workspace.role);

/** Who may add an idea (the roles of POST /hub/ideas); reviewers, analysts and viewers read. */
export const useCanStart = () => ['owner', 'admin', 'manager', 'editor'].includes(useViewContext().workspace.role ?? '');

/** One owner action at a time: pending while it runs, the refusal when it fails. */
export function useAction() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>();
  async function run(action: () => Promise<unknown>, done?: () => void) {
    setPending(true); setError(undefined);
    try { await action(); done?.(); } catch (failure) { setError(failure); } finally { setPending(false); }
  }
  return { pending, error, run };
}

/** A link the assistant recorded. Only http(s) becomes a link; anything else is shown as text. */
export function SourceLink({ url, children }: { url: string | null; children?: ReactNode }) {
  if (!url) return null;
  return /^https?:\/\//i.test(url) ? <a href={url} target="_blank" rel="noreferrer noopener" className="hub-ext">{children ?? url}</a> : <span className="muted">{url}</span>;
}

const STATUS_TONE: Record<string, string> = { active: 'info', go: 'good', no_go: 'critical', parked: 'neutral', archived: 'neutral' };
const STEP_TONE: Record<string, string> = { todo: 'neutral', draft: 'warning', approved: 'good', returned: 'info' };
const VERDICT_TONE: Record<string, string> = { no_test: 'neutral', cannot_tell: 'warning', wanted: 'good', not_wanted: 'critical' };
const EVIDENCE_TONE: Record<string, string> = { none: 'critical', thin: 'warning', some: 'info', strong: 'good' };

export function IdeaStatusBadge({ status }: { status: string }) {
  const { l } = useText();
  return <Badge tone={STATUS_TONE[status] ?? 'neutral'}>{ideaStatusText[status] ? l(ideaStatusText[status]) : status}</Badge>;
}
export function StepStatusBadge({ status }: { status: string }) {
  const { l } = useText();
  return <Badge tone={STEP_TONE[status] ?? 'neutral'}>{stepStatusText[status] ? l(stepStatusText[status]) : status}</Badge>;
}
export function VerdictBadge({ verdict }: { verdict: string }) {
  const { l } = useText();
  return <Badge tone={VERDICT_TONE[verdict] ?? 'neutral'}>{verdictText[verdict] ? l(verdictText[verdict]) : verdict}</Badge>;
}
export function EvidenceBadge({ level, count }: { level: string; count: number }) {
  const { l } = useText();
  return <Badge tone={EVIDENCE_TONE[level] ?? 'neutral'}>{evidenceLevelText[level] ? l(evidenceLevelText[level]) : level}{count ? ` · ${count}` : ''}</Badge>;
}

/** The margin against the owner's rule, with what it rests on (an estimate until a supplier quotes). */
export function MarginFact({ idea, rule }: { idea: Pick<IdeaSummaryView, 'gross_margin' | 'margin_basis' | 'clears_rule'>; rule: number }) {
  const { l } = useText();
  if (idea.margin_basis === 'incomplete') return <Badge tone="warning">{l(ideas.incomplete)}</Badge>;
  if (idea.gross_margin === null) return <span className="muted">{l(ideas.noMargin)}</span>;
  return <>
    <strong className={idea.clears_rule ? 'hub-ok-text' : 'hub-alert-text'}>{pct(idea.gross_margin)}</strong>
    <small className="muted">{fill(l(ideas.rule), { pct: pct(rule) })}</small>
    <Badge tone={idea.clears_rule ? 'good' : 'critical'}>{l(idea.clears_rule ? ideas.clears : ideas.below)}</Badge>
    <Badge tone="neutral">{l(idea.margin_basis === 'quote' ? ideas.fromQuote : ideas.estimate)}</Badge>
  </>;
}

/** Who wrote a draft: the assistant's drafts are always labelled as such. */
export function AuthorBadge({ authorship }: { authorship: string | null }) {
  const { l } = useText();
  if (!authorship) return null;
  return <Badge tone={authorship === 'agent' ? 'info' : 'neutral'}>{l(authorship === 'agent' ? ideas.aiDraft : ideas.yours)}</Badge>;
}
