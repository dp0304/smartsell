import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { fill } from '../copy';
import { useView, useViewContext } from '../data/use-view';
import { Loaded, PageHeader, RouterLink, Section, useText } from '../parts';
import { Badge, Empty, WriteError, tr, useHubWrite } from '../hub-parts';
import { ideaStatusText, ideas, marketText, stepText, supplierKindText } from './ideas-copy';
import { EvidenceBadge, IdeaStatusBadge, MarginFact, SourceLink, StepStatusBadge, VerdictBadge, pct, useAction, useCanDecide, useCanStart } from './ideas-parts';
import type { IdeaSettingsView, IdeaSuppliersView, IdeasBoardView, IdeaStepKey } from './ideas-types';

const STEP_ORDER: IdeaStepKey[] = ['brief', 'scan', 'score', 'concept', 'spec', 'compliance', 'economics', 'sourcing', 'demand'];

/** The margin rule, the default currency and the audience: the owner's own rules, which an Agent cannot change. */
function SettingsForm({ settings }: { settings: IdeaSettingsView }) {
  const { l } = useText();
  const write = useHubWrite();
  const action = useAction();
  const [rule, setRule] = useState(String(Math.round(settings.margin_rule * 1000) / 10));
  const [currency, setCurrency] = useState(settings.currency);
  const [audience, setAudience] = useState(settings.audience ?? '');
  const [saved, setSaved] = useState(false);
  function submit(event: FormEvent) {
    event.preventDefault();
    setSaved(false);
    void action.run(() => write('PUT', '/hub/idea-settings', { margin_rule: Number(rule) / 100, currency: currency.trim().toUpperCase(), audience: audience.trim() || null }), () => setSaved(true));
  }
  return <form className="hub-panel" onSubmit={submit} aria-label={l(ideas.settingsTitle)}>
    <small className="muted">{l(ideas.settingsHint)}</small>
    <div className="hub-form-grid">
      <label className="hub-field"><span>{l(ideas.marginRule)}</span><input type="number" min={5} max={95} step={0.5} required value={rule} onChange={event => setRule(event.target.value)} /></label>
      <label className="hub-field"><span>{l(ideas.currency)}</span><input type="text" maxLength={3} pattern="[A-Za-z]{3}" required value={currency} onChange={event => setCurrency(event.target.value)} /></label>
      <label className="hub-field hub-span"><span>{l(ideas.audience)}</span>
        <textarea rows={2} maxLength={2000} placeholder={l(ideas.audiencePlaceholder)} value={audience} onChange={event => setAudience(event.target.value)} /></label>
    </div>
    <div className="vs-actions"><button type="submit" className="vs-btn primary" disabled={action.pending}>{l(['儲存', 'Save'])}</button>
      {saved && <small className="hub-ok-text" role="status">{l(ideas.saved)}</small>}</div>
    <WriteError error={action.error} />
  </form>;
}

/** The owner types an idea themselves (E60); the assistant picks it up from the market scan. */
function StartForm() {
  const { l } = useText();
  const { base } = useViewContext();
  const write = useHubWrite();
  const action = useAction();
  const navigate = useNavigate();
  const [idea, setIdea] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [markets, setMarkets] = useState<string[]>([]);
  function submit(event: FormEvent) {
    event.preventDefault();
    void action.run(async () => {
      const { data: made } = await write<{ idea_id: string }>('POST', '/hub/ideas', { idea: idea.trim(), ...(name.trim() && { name: name.trim() }), ...(category.trim() && { category: category.trim() }),
        ...(markets.length > 0 && { markets }) });
      navigate(`${base}/ideas/${encodeURIComponent(made.idea_id)}`);
    });
  }
  return <form className="hub-panel" onSubmit={submit} aria-label={l(ideas.startTitle)}>
    <small className="muted">{l(ideas.startHint)}</small>
    <div className="hub-form-grid">
      <label className="hub-field hub-span"><span>{l(ideas.ideaLabel)}</span>
        <textarea rows={2} required minLength={5} maxLength={300} placeholder={l(ideas.ideaPlaceholder)} value={idea} onChange={event => setIdea(event.target.value)} /></label>
      <label className="hub-field"><span>{l(ideas.nameLabel)}</span><input type="text" maxLength={80} value={name} onChange={event => setName(event.target.value)} /></label>
      <label className="hub-field"><span>{l(ideas.categoryLabel)}</span><input type="text" maxLength={80} value={category} onChange={event => setCategory(event.target.value)} /></label>
      <fieldset className="hub-field hub-span idea-markets"><legend>{l(ideas.marketsLabel)}</legend>
        {Object.keys(marketText).map(code => <label key={code}><input type="checkbox" checked={markets.includes(code)}
          onChange={event => setMarkets(event.target.checked ? [...markets, code] : markets.filter(item => item !== code))} /> {tr(l, marketText, code)}</label>)}</fieldset>
    </div>
    <div className="vs-actions"><button type="submit" className="vs-btn primary" disabled={action.pending || idea.trim().length < 5}>{l(ideas.startButton)}</button></div>
    <WriteError error={action.error} />
  </form>;
}

function SupplierDirectory({ count }: { count: number }) {
  const { l } = useText();
  const { base } = useViewContext();
  const [open, setOpen] = useState(false);
  const read = useView<IdeaSuppliersView>('/views/idea-suppliers', {}, { enabled: open });
  return <details className="hub-reminders" onToggle={event => setOpen((event.target as HTMLDetailsElement).open)}>
    <summary>{fill(l(ideas.directory), { n: count })}</summary>
    <div className="hub-attn-list">
      {!count ? <p className="muted">{l(ideas.directoryEmpty)}</p> : <ul className="idea-list">{(read.value?.suppliers ?? []).map(supplier => <li key={supplier.supplier_id}>
        <header><strong>{supplier.name}</strong><Badge tone="neutral">{tr(l, supplierKindText, supplier.kind)}</Badge>
          {supplier.location && <small className="muted">{supplier.location}</small>}<small className="muted">{fill(l(ideas.quotesCount), { n: supplier.quotes })}</small></header>
        <SourceLink url={supplier.url} />
        {supplier.ideas.length > 0 && <small className="muted">{l(ideas.onIdeas).split('{names}')[0]}{supplier.ideas.map((idea, index) => <span key={idea.idea_id}>{index > 0 && '、'}
          <RouterLink to={`${base}/ideas/${encodeURIComponent(idea.idea_id)}`}>{idea.name}</RouterLink></span>)}</small>}
      </li>)}</ul>}
    </div>
  </details>;
}

/** /app/:ws/ideas — the product ideas board (E59): where each idea stands, its score, margin against the rule and demand verdict. */
export function IdeasPage() {
  const { l } = useText();
  const { base } = useViewContext();
  const canDecide = useCanDecide();
  const canStart = useCanStart();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const read = useView<IdeasBoardView>('/views/ideas', { status });
  const setStatus = (value: string) => { const next = new URLSearchParams(params); if (value) next.set('status', value); else next.delete('status'); setParams(next, { replace: true }); };
  return <>
    <PageHeader title={l(ideas.title)} subtitle={l(ideas.subtitle)} asOf={read.asOf}>
      <label className="vs-select"><span>{l(ideas.filter)}</span><select value={status} onChange={event => setStatus(event.target.value)}>
        <option value="">{l(ideas.filterOpen)}</option>{Object.keys(ideaStatusText).map(value => <option key={value} value={value}>{tr(l, ideaStatusText, value)}</option>)}</select></label>
    </PageHeader>
    <Loaded read={read}>{board => <div className="hub-today">
      <dl className="hub-counts">
        <div><dt>{l(ideas.active)}</dt><dd>{board.supervisor.active}</dd></div>
        <div className={board.supervisor.waiting_for_owner ? 'alert' : undefined}><dt>{l(ideas.waiting)}</dt><dd>{board.supervisor.waiting_for_owner}</dd></div>
        <div className={board.supervisor.overdue.length ? 'alert' : undefined}><dt>{l(ideas.overdue)}</dt><dd>{board.supervisor.overdue.length}</dd></div>
        {(board.supervisor.suggestions_to_pick ?? 0) > 0 && <div className="alert"><dt>{l(ideas.toPick)}</dt><dd>{board.supervisor.suggestions_to_pick}</dd></div>}
        <div><dt>{l(ideas.suppliers)}</dt><dd>{board.suppliers}</dd></div>
        <div><dt>{l(ideas.marginRule)}</dt><dd>{pct(board.settings.margin_rule)}</dd></div>
      </dl>
      {board.supervisor.overdue.length > 0 && <div className="hub-callout warn" role="note"><p><strong>{l(ideas.overdueTitle)}</strong></p>
        <ul>{board.supervisor.overdue.map(item => <li key={`${item.idea_id}:${item.step}`}>
          <RouterLink to={`${base}/ideas/${encodeURIComponent(item.idea_id)}`}>{fill(l(ideas.overdueRow), { name: item.name, step: tr(l, stepText, item.step), due: item.due_on ?? '' })}</RouterLink>
          {' · '}{l(item.with === 'owner' ? ideas.withOwner : ideas.withAgent)}</li>)}</ul></div>}
      {board.ideas.length ? <div className="hub-card-grid">{board.ideas.map(idea => <article key={idea.idea_id} className="hub-card idea-card">
        <header><h2><RouterLink to={`${base}/ideas/${encodeURIComponent(idea.idea_id)}`}>{idea.name}</RouterLink></h2>
          <span className="idea-card-tags"><IdeaStatusBadge status={idea.status} />{idea.shortlisted && <Badge tone="good">{l(ideas.shortlisted)}</Badge>}
            {idea.suggested && <Badge tone="info">{l(ideas.suggested)}</Badge>}</span></header>
        <p className="muted">{idea.idea}</p>
        {idea.awaiting_pick && <small className="idea-pick">{l(ideas.awaitingPickShort)}</small>}
        <dl className="hub-facts tight">
          <div><dt>{fill(l(ideas.stepOf), { n: STEP_ORDER.indexOf(idea.step.step) + 1 })}</dt><dd>{tr(l, stepText, idea.step.step)} <StepStatusBadge status={idea.step.status} /></dd></div>
          <div><dt>{l(ideas.score)}</dt><dd>{idea.opportunity_score === null ? <span className="muted">{l(ideas.noScore)}</span>
            : <span className="idea-score">{idea.opportunity_score}<small> / 100</small></span>} <EvidenceBadge level={idea.evidence_level} count={idea.evidence_count} /></dd></div>
          <div><dt>{l(ideas.margin)}</dt><dd><MarginFact idea={idea} rule={board.settings.margin_rule} /></dd></div>
          <div><dt>{l(ideas.demand)}</dt><dd><VerdictBadge verdict={idea.demand_verdict} /></dd></div>
        </dl>
        <small className="muted">{fill(l(ideas.approvedOf), { n: idea.steps_approved })}{idea.waiting_for_owner > 0 && ` · ${l(ideas.waiting)} ${idea.waiting_for_owner}`}</small>
      </article>)}</div> : <section className="vs-card"><Empty>{l(status ? ideas.emptyFilter : ideas.empty)}</Empty></section>}
      {board.truncated && <p className="muted hub-small">{fill(l(ideas.truncated), { n: board.ideas.length, total: board.total })}</p>}
      <Section title={l(ideas.startTitle)}>
        {canStart && <StartForm />}
        <div className="hub-callout" role="note"><p><strong>{l(ideas.findTitle)}</strong></p><p>{l(ideas.findHint)}</p></div>
      </Section>
      <Section title={l(ideas.settingsTitle)}>
        {canDecide ? <SettingsForm key={`${board.settings.margin_rule}:${board.settings.currency}:${board.settings.audience ?? ''}`} settings={board.settings} />
          : <p className="muted">{l(ideas.marginRule)} {pct(board.settings.margin_rule)} · {board.settings.currency}{board.settings.audience ? ` · ${board.settings.audience}` : ''}</p>}
        <SupplierDirectory count={board.suppliers} />
      </Section>
    </div>}</Loaded>
  </>;
}
