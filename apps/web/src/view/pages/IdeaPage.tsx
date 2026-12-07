import { useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { Busy } from '@smartsell/ui';
import { fill } from '../copy';
import { useView, useViewContext } from '../data/use-view';
import { Loaded, PageHeader, RouterLink, Section, useText } from '../parts';
import { Badge, WriteError, isoLocal, tr, useHubWrite } from '../hub-parts';
import { useSignedUrl } from './post-detail';
import {
  costFieldText, decisionText, dimensionText, documentKindText, evidenceKindText, ideas, ownerActionText, roleText, sentViaText, signalKindText,
  specFieldText, stepText, supplierKindText, traitText, verdictReasonText,
} from './ideas-copy';
import { AuthorBadge, EvidenceBadge, IdeaStatusBadge, MarginFact, SourceLink, StepStatusBadge, VerdictBadge, money, pct, useAction, useCanDecide } from './ideas-parts';
import type { IdeaDetailView, IdeaDocumentView, IdeaStepView } from './ideas-types';

const ideaPath = (id: string) => `/hub/ideas/${encodeURIComponent(id)}`;
const day = (iso: string | null | undefined) => (isoLocal(iso) ?? iso ?? '').slice(0, 10);

/** One step: who plays it, where it stands, and the owner's approve / return / due date. */
function StepRow({ idea, step, canDecide }: { idea: IdeaDetailView; step: IdeaStepView; canDecide: boolean }) {
  const { l, lang } = useText();
  const write = useHubWrite();
  const action = useAction();
  const [returning, setReturning] = useState(false);
  const [note, setNote] = useState('');
  const [due, setDue] = useState(step.due_on ?? '');
  const open = idea.status === 'active';
  const review = (body: Record<string, unknown>, done?: () => void) => void action.run(() => write('POST', `${ideaPath(idea.idea_id)}/steps/${step.step}/review`, body), done);
  function sendBack(event: FormEvent) {
    event.preventDefault();
    review({ decision: 'return', note: note.trim() }, () => { setReturning(false); setNote(''); });
  }
  return <li className={`idea-step${step.overdue ? ' overdue' : ''}`}>
    <header><strong>{lang === 'zh' ? step.name_zh : step.name_en}</strong><StepStatusBadge status={step.status} />
      {step.status !== 'todo' && <AuthorBadge authorship={step.authorship} />}
      <small className="muted">{l(ideas.role)}：{tr(l, roleText, step.role)}</small>
      {step.due_on && <small className={step.overdue ? 'hub-alert-text' : 'muted'}>{l(ideas.due)} {step.due_on}{step.overdue && ` · ${l(ideas.overdueBadge)}`}</small>}</header>
    {step.note && <p className="muted">{fill(l(ideas.ownerNote), { note: step.note })}</p>}
    {canDecide && open && <div className="vs-actions">
      {(step.status === 'draft' || step.status === 'returned') && <button type="button" className="vs-btn primary-soft" disabled={action.pending} onClick={() => review({ decision: 'approve' })}>{l(ideas.approve)}</button>}
      {(step.status === 'draft' || step.status === 'approved') && !returning && <button type="button" className="vs-btn" disabled={action.pending} onClick={() => setReturning(true)}>{l(ideas.returnIt)}</button>}
      <label className="vs-select"><span>{l(ideas.due)}</span><input type="date" value={due} onChange={event => setDue(event.target.value)} /></label>
      {due !== (step.due_on ?? '') && <button type="button" className="vs-btn" disabled={action.pending} onClick={() => review({ due_on: due || null })}>{l(due ? ideas.setDue : ideas.clearDue)}</button>}
    </div>}
    {returning && <form className="hub-panel" onSubmit={sendBack}>
      <label className="hub-field"><span>{l(ideas.returnNote)}</span><textarea rows={2} maxLength={1000} required value={note} onChange={event => setNote(event.target.value)} /></label>
      <div className="vs-actions"><button type="submit" className="vs-btn primary" disabled={action.pending || !note.trim()}>{l(ideas.sendBack)}</button>
        <button type="button" className="vs-btn" onClick={() => setReturning(false)}>{l(ideas.cancel)}</button></div>
    </form>}
    <WriteError error={action.error} />
  </li>;
}

function Decision({ idea, canDecide }: { idea: IdeaDetailView; canDecide: boolean }) {
  const { l } = useText();
  const write = useHubWrite();
  const action = useAction();
  const [reason, setReason] = useState('');
  const decide = (decision: string) => void action.run(() => write('POST', `${ideaPath(idea.idea_id)}/decide`, { decision, ...(reason.trim() && { reason: reason.trim() }) }), () => setReason(''));
  const open = idea.status === 'active';
  const pending = idea.steps.filter(step => step.status !== 'approved');
  return <Section title={l(ideas.decision)}>
    {idea.decision && <p><Badge tone={idea.decision.decision === 'go' ? 'good' : idea.decision.decision === 'no_go' ? 'critical' : 'neutral'}>
      {fill(l(ideas.decided), { decision: tr(l, decisionText, idea.decision.decision), at: day(idea.decision.decided_at) })}</Badge>{idea.decision.reason && ` ${idea.decision.reason}`}</p>}
    {!open && <p className="muted">{l(ideas.closedHint)}</p>}
    {open && <><p className="muted">{l(ideas.decisionHint)}</p>
      <p className={pending.length ? undefined : 'hub-ok-text'}>{pending.length ? fill(l(ideas.notApproved), { steps: pending.map(step => tr(l, stepText, step.step)).join('、') }) : l(ideas.allApproved)}</p></>}
    {canDecide ? <>
      {open && <label className="hub-field"><span>{l(ideas.reason)}</span><input type="text" maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} /></label>}
      <div className="vs-actions">
        {open && <><button type="button" className="vs-btn primary" disabled={action.pending} onClick={() => decide('go')}>{l(ideas.go)}</button>
          <button type="button" className="vs-btn" disabled={action.pending} onClick={() => decide('no_go')}>{l(ideas.noGo)}</button>
          <button type="button" className="vs-btn" disabled={action.pending} onClick={() => decide('park')}>{l(ideas.park)}</button></>}
        {!open && <button type="button" className="vs-btn primary-soft" disabled={action.pending} onClick={() => decide('reopen')}>{l(ideas.reopen)}</button>}
        {idea.status !== 'archived' && <button type="button" className="vs-btn" disabled={action.pending} onClick={() => decide('archive')}>{l(ideas.archive)}</button>}
      </div>
      <WriteError error={action.error} />
    </> : <p className="muted hub-small">{l(ideas.notOwner)}</p>}
  </Section>;
}

function Research({ idea }: { idea: IdeaDetailView }) {
  const { l } = useText();
  const score = idea.research.score;
  return <Section title={l(ideas.research)} action={<EvidenceBadge level={idea.evidence_level} count={idea.evidence_count} />}>
    {score && <div className="hub-block"><h3>{l(ideas.score)}</h3>
      <p><span className="idea-score">{score.score}<small> / 100</small></span></p>
      <dl className="idea-dims">{Object.entries(score.dimensions).map(([key, dimension]) => <div key={key}>
        <dt>{tr(l, dimensionText, key)} <small>{fill(l(ideas.weight), { pct: pct(score.weights[key]) })}</small></dt>
        <dd><strong>{dimension.score}</strong></dd>
        <small className="muted">{dimension.source === 'default' ? l(ideas.notScored)
          : dimension.supported ? fill(l(ideas.cites), { refs: dimension.evidence_refs.join(', ') })
            : `${fill(l(ideas.given), { n: dimension.given ?? '' })} · ${l(ideas.cappedNoEvidence)}`}{dimension.note && ` · ${dimension.note}`}</small>
      </div>)}</dl>
      <small className="muted">{l(ideas.scoreHint)}</small></div>}
    {idea.research.summary && <p>{idea.research.summary}</p>}
    {idea.research.evidence.length ? <><small className="muted">{l(ideas.evidenceHint)}</small>
      <ul className="idea-list">{idea.research.evidence.map(item => <li key={item.ref}>
        <header><Badge tone="neutral">{item.ref}</Badge><strong>{item.title}</strong><small className="muted">{tr(l, evidenceKindText, item.kind)}</small>
          {item.observed_on && <small className="muted">{fill(l(ideas.observed), { date: item.observed_on })}</small>}</header>
        <p>{item.finding}</p><SourceLink url={item.url} />
      </li>)}</ul></> : <p className="muted">{l(ideas.noEvidence)}</p>}
  </Section>;
}

function ConceptImage({ image }: { image: NonNullable<NonNullable<IdeaDetailView['concept']>['image']> }) {
  const { l } = useText();
  const signed = useSignedUrl(image.file_id && image.status === 'ready' ? `/files/${encodeURIComponent(image.file_id)}/download?inline=true` : null);
  return <figure className="idea-image">{signed.data ? <img src={signed.data} alt={l(ideas.imageAlt)} /> : <div className="hub-media-placeholder">{l(ideas.imagePending)}</div>}</figure>;
}

function ConceptAndSpec({ idea }: { idea: IdeaDetailView }) {
  const { l } = useText();
  const concept = idea.concept;
  const spec = idea.spec;
  return <>
    <Section title={l(ideas.concept)}>
      {concept ? <div className="idea-concept">
        {concept.image && <ConceptImage image={concept.image} />}
        <div>{concept.name && <strong>{concept.name}</strong>}{concept.pitch && <p>{concept.pitch}</p>}
          {concept.features.length > 0 && <ul className="idea-bullets">{concept.features.map(feature => <li key={feature}>{feature}</li>)}</ul>}
          {concept.differentiator && <p><span className="muted">{l(ideas.differentiator)}：</span>{concept.differentiator}</p>}</div>
      </div> : <p className="muted">{l(ideas.noConcept)}</p>}
    </Section>
    <Section title={l(ideas.spec)} action={spec?.version ? <small className="muted">{fill(l(ideas.specVersion), { n: spec.version, date: day(spec.dated) })}</small> : undefined}>
      {spec ? <>
        <dl className="hub-facts">{Object.keys(specFieldText).filter(key => typeof spec[key] === 'string' && spec[key]).map(key =>
          <div key={key}><dt>{tr(l, specFieldText, key)}</dt><dd>{String(spec[key])}</dd></div>)}</dl>
        {(spec.must_haves?.length ?? 0) > 0 && <div className="hub-block"><h3>{l(ideas.mustHaves)}</h3><ul className="idea-bullets">{spec.must_haves!.map(item => <li key={item}>{item}</li>)}</ul></div>}
        {(spec.open_questions?.length ?? 0) > 0 && <div className="hub-block"><h3>{l(ideas.openQuestions)}</h3><ul className="idea-bullets">{spec.open_questions!.map(item => <li key={item}>{item}</li>)}</ul></div>}
      </> : <p className="muted">{l(ideas.noSpec)}</p>}
    </Section>
  </>;
}

function Compliance({ idea }: { idea: IdeaDetailView }) {
  const { l, lang } = useText();
  const compliance = idea.compliance;
  return <Section title={l(ideas.compliance)} action={compliance.flags.length ? <Badge tone="warning">{compliance.flags.length}</Badge> : undefined}>
    <div className="hub-callout" role="note"><p>{lang === 'zh' ? compliance.disclaimer.zh : compliance.disclaimer.en}</p></div>
    {compliance.traits.length > 0 && <p><span className="muted">{l(ideas.traits)}：</span>{compliance.traits.map(trait => tr(l, traitText, trait)).join('、')}</p>}
    {compliance.claims.length > 0 && <p><span className="muted">{l(ideas.claims)}：</span>{compliance.claims.join('；')}</p>}
    {compliance.markets_without_rules.length > 0 && <p className="hub-alert-text">{fill(l(ideas.noRules), { markets: compliance.markets_without_rules.join('、') })}</p>}
    {compliance.flags.length ? <ul className="idea-list">{compliance.flags.map(flag => <li key={flag.id}>
      <header><Badge tone="warning">{flag.market}</Badge><strong>{flag.regime}</strong></header>
      <p>{lang === 'zh' ? flag.check_zh : flag.check_en}</p>
      {flag.matched && <small className="muted">{fill(l(ideas.matched), { text: flag.matched })}{flag.in_listing && flag.regime !== 'listing text' && ` ${l(ideas.alsoInListing)}`}</small>}
    </li>)}</ul> : <p className="muted">{l(ideas.noFlags)}</p>}
    {compliance.notes && <p className="muted">{compliance.notes}</p>}
  </Section>;
}

function Economics({ idea }: { idea: IdeaDetailView }) {
  const { l } = useText();
  const eco = idea.economics;
  const cash = (value: number | null | undefined) => money(eco?.currency, value);
  return <Section title={l(ideas.economics)}>
    {!eco ? <p className="muted">{l(ideas.noEconomics)}</p> : <>
      <p className="vs-actions"><MarginFact idea={idea} rule={idea.margin_rule} /></p>
      {eco.basis === 'incomplete' ? <p className="hub-alert-text">{l(ideas.missingCost)}{eco.note && ` ${eco.note}`}</p> : <>
        <p className="muted">{eco.quote ? fill(l(ideas.quoteBasis), { supplier: eco.quote.supplier_name }) : l(ideas.untilQuote)}</p>
        <dl className="hub-facts">
          <div><dt>{l(ideas.price)}</dt><dd>{cash(eco.target_price)}</dd></div>
          <div><dt>{l(ideas.unitCost)}</dt><dd>{cash(eco.unit_cost)}</dd></div>
          <div><dt>{l(ideas.landed)}</dt><dd>{cash(eco.landed_cost)}</dd></div>
          <div><dt>{l(ideas.selling)}</dt><dd>{cash(eco.selling_costs)}</dd></div>
          <div><dt>{l(ideas.profit)}</dt><dd>{cash(eco.gross_profit)}</dd></div>
          <div><dt>{l(ideas.maxCost)}</dt><dd>{cash(eco.max_unit_cost_for_rule)}</dd></div>
          {typeof eco.contribution_after_marketing === 'number' && <div><dt>{l(ideas.afterMarketing)}</dt><dd>{cash(eco.contribution_after_marketing)}</dd></div>}
          {eco.first_order_units && typeof eco.first_order_cost === 'number' && <div><dt>{fill(l(ideas.firstOrder), { n: eco.first_order_units })}</dt><dd>{cash(eco.first_order_cost)}</dd></div>}
          {typeof eco.breakeven_units === 'number' && eco.breakeven_units > 0 && <div><dt>{l(ideas.breakeven)}</dt><dd>{eco.breakeven_units}</dd></div>}
        </dl>
        {eco.not_included.length > 0 && <p className="hub-alert-text">{fill(l(ideas.notIncluded), { fields: eco.not_included.map(field => tr(l, costFieldText, field)).join('、') })}</p>}
      </>}
      {eco.sources && <p className="muted hub-small">{fill(l(ideas.sources), { text: eco.sources })}</p>}
    </>}
  </Section>;
}

function Sourcing({ idea, canDecide }: { idea: IdeaDetailView; canDecide: boolean }) {
  const { l } = useText();
  const write = useHubWrite();
  const action = useAction();
  const open = idea.status === 'active';
  const choose = (supplierId: string | null) => void action.run(() => write('POST', `${ideaPath(idea.idea_id)}/supplier`, { supplier_id: supplierId }));
  const { suppliers, quotes, chosen_supplier_id: chosen } = idea.sourcing;
  return <Section title={l(ideas.sourcing)}>
    <small className="muted">{l(ideas.sourcingHint)}</small>
    {suppliers.length ? <ul className="idea-list">{suppliers.map(supplier => {
      const own = quotes.filter(quote => quote.supplier_id === supplier.supplier_id);
      const formal = own.some(quote => quote.source === 'owner_forwarded');
      return <li key={supplier.supplier_id}>
        <header><strong>{supplier.name}</strong><Badge tone="neutral">{tr(l, supplierKindText, supplier.kind)}</Badge>
          {supplier.location && <small className="muted">{supplier.location}</small>}
          {chosen === supplier.supplier_id && <Badge tone="good">{l(ideas.chosen)}</Badge>}</header>
        <SourceLink url={supplier.url} />
        {supplier.checked && <small className="muted">{fill(l(ideas.checked), { text: supplier.checked })}</small>}
        {own.map(quote => <p key={quote.quote_id}>
          <Badge tone={quote.source === 'owner_forwarded' ? 'info' : 'neutral'}>{l(quote.source === 'owner_forwarded' ? ideas.formalQuote : ideas.publicPrice)}</Badge>{' '}
          <strong>{fill(l(ideas.quoteLine), { price: money(quote.currency, quote.unit_price) })}</strong>
          <small className="muted">{[quote.moq !== null && fill(l(ideas.moq), { n: quote.moq }), quote.lead_time_days !== null && fill(l(ideas.leadTime), { n: quote.lead_time_days }),
            quote.tooling_cost !== null && fill(l(ideas.tooling), { v: money(quote.currency, quote.tooling_cost) }), quote.sample_cost !== null && fill(l(ideas.sample), { v: money(quote.currency, quote.sample_cost) }),
            quote.incoterm && `${quote.incoterm}${quote.incoterm_place ? ` ${quote.incoterm_place}` : ''}`, quote.valid_until && fill(l(ideas.validUntil), { date: quote.valid_until }), quote.includes]
            .filter(Boolean).map(part => ` · ${String(part)}`).join('')}</small>
          {quote.spec_version !== null && idea.spec?.version && quote.spec_version < idea.spec.version && <> <Badge tone="warning">{l(ideas.oldSpec)}</Badge></>}
        </p>)}
        {canDecide && open && <div className="vs-actions">
          {chosen === supplier.supplier_id ? <button type="button" className="vs-btn" disabled={action.pending} onClick={() => choose(null)}>{l(ideas.clearChoice)}</button>
            : formal ? <button type="button" className="vs-btn primary-soft" disabled={action.pending} onClick={() => choose(supplier.supplier_id)}>{l(ideas.choose)}</button>
              : <small className="muted">{l(ideas.noFormalQuote)}</small>}
        </div>}
      </li>;
    })}</ul> : <p className="muted">{l(ideas.noSuppliers)}</p>}
    <WriteError error={action.error} />
  </Section>;
}

function DocumentRow({ idea, doc, canDecide }: { idea: IdeaDetailView; doc: IdeaDocumentView; canDecide: boolean }) {
  const { l } = useText();
  const write = useHubWrite();
  const action = useAction();
  const [via, setVia] = useState('email');
  const [copied, setCopied] = useState(false);
  const supplier = doc.supplier_id ? idea.sourcing.suppliers.find(item => item.supplier_id === doc.supplier_id)?.name : undefined;
  const enquiry = doc.kind === 'supplier_enquiry';
  async function copy() {
    try { await navigator.clipboard.writeText(doc.markdown); setCopied(true); } catch { setCopied(false); }
  }
  return <li><details className="idea-doc">
    <summary><strong>{doc.title}</strong><Badge tone="neutral">{tr(l, documentKindText, doc.kind)}</Badge>
      {supplier && <small className="muted">{fill(l(ideas.to), { supplier })}</small>}
      <small className="muted">{fill(l(ideas.version), { n: doc.version })}</small>
      {enquiry ? <Badge tone={doc.status === 'sent' ? 'good' : 'warning'}>{l(doc.status === 'sent' ? ideas.sent : ideas.draft)}</Badge> : <AuthorBadge authorship={doc.authorship} />}
      {doc.outdated && <Badge tone="warning">{l(ideas.oldSpec)}</Badge>}</summary>
    {/* Plain text: a document is data written by the assistant, never markup. */}
    <pre>{doc.markdown}</pre>
  </details>
  {doc.outdated && <small className="hub-alert-text">{l(ideas.outdated)}</small>}
  {enquiry && doc.status === 'sent' && <small className="muted">{fill(l(ideas.sentOn), { date: day(doc.sent_at), via: tr(l, sentViaText, doc.sent_via) })}</small>}
  <div className="vs-actions">
    <button type="button" className="vs-btn" onClick={() => void copy()}>{l(ideas.copy)}</button>{copied && <small className="hub-ok-text" role="status">{l(ideas.copied)}</small>}
    {enquiry && doc.status !== 'sent' && canDecide && idea.status === 'active' && <>
      <label className="vs-select"><span>{l(ideas.sentVia)}</span><select value={via} onChange={event => setVia(event.target.value)}>
        {Object.keys(sentViaText).map(value => <option key={value} value={value}>{tr(l, sentViaText, value)}</option>)}</select></label>
      <button type="button" className="vs-btn primary-soft" disabled={action.pending}
        onClick={() => void action.run(() => write('POST', `/hub/idea-documents/${encodeURIComponent(doc.document_id)}/sent`, { sent_via: via }))}>{l(ideas.markSent)}</button>
    </>}
  </div>
  {enquiry && doc.status !== 'sent' && <small className="muted">{l(ideas.enquiryHint)}</small>}
  <WriteError error={action.error} />
  </li>;
}

function Demand({ idea, canDecide }: { idea: IdeaDetailView; canDecide: boolean }) {
  const { l } = useText();
  const { base } = useViewContext();
  const write = useHubWrite();
  const action = useAction();
  const [kind, setKind] = useState('preorder');
  const [count, setCount] = useState('');
  const [note, setNote] = useState('');
  const demand = idea.demand;
  const totals = demand.totals;
  const show = (value: number | null | undefined) => typeof value === 'number' ? String(value) : l(ideas.unknown);
  function record(event: FormEvent) {
    event.preventDefault();
    void action.run(() => write('POST', `${ideaPath(idea.idea_id)}/demand-signals`, { kind, count: Number(count), ...(note.trim() && { note: note.trim() }) }), () => { setCount(''); setNote(''); });
  }
  return <Section title={l(ideas.demandTitle)} action={<VerdictBadge verdict={demand.verdict} />}>
    {!demand.plan ? <p className="muted">{l(ideas.noTest)}</p> : <>
      {demand.hypothesis && <p><span className="muted">{l(ideas.hypothesis)}：</span>{demand.hypothesis}</p>}
      <p className="muted">{fill(l(ideas.thresholds), { views: demand.plan.min_views, rate: pct(demand.plan.min_engagement_rate), intent: demand.plan.min_intent })}
        {demand.thresholds_default?.length ? ` (${l(ideas.defaultValue)})` : ''}{demand.plan.ends_on && ` · ${fill(l(ideas.endsOn), { date: demand.plan.ends_on })}`}</p>
      {demand.plan.changed_after_results && <p className="hub-alert-text">{l(ideas.changedAfter)}</p>}
      <div className="hub-block"><h3>{l(ideas.why)}</h3><ul className="idea-bullets">{demand.reasons.map(reason => <li key={reason}>{tr(l, verdictReasonText, reason)}</li>)}</ul></div>
      {demand.posts.length > 0 && <div className="hub-block"><h3>{l(ideas.testPosts)}</h3><ul className="idea-list">{demand.posts.map(post => <li key={post.post_id}>
        <header><RouterLink to={`${base}/posts/${encodeURIComponent(post.post_id)}`}>{post.provider.toUpperCase()} · {post.post_id.slice(0, 8)}</RouterLink>
          {!post.published ? <Badge tone="neutral">{l(ideas.notPublished)}</Badge> : !post.read_at ? <Badge tone="warning">{l(ideas.notRead)}</Badge> : <>
            <small>{post.views === null ? l(ideas.viewsUnknown) : fill(l(ideas.viewsN), { n: post.views })}</small>
            {post.engagements !== null && <small>{fill(l(ideas.engagementsN), { n: post.engagements })}</small>}
            {post.read_at_local && <small className="muted">{fill(l(ideas.readAt), { at: post.read_at_local })}</small>}</>}
          <SourceLink url={post.url}>{l(['平台上的貼文', 'Post on the platform'])}</SourceLink></header>
      </li>)}</ul></div>}
      {totals && <p>{fill(l(ideas.totals), { views: show(totals.views), rate: totals.engagement_rate === null ? l(ideas.unknown) : pct(totals.engagement_rate), intent: totals.intent,
        owner: totals.intent_owner, comments: totals.intent_comments })}</p>}
    </>}
    <div className="hub-block"><h3>{l(ideas.signals)}</h3>
      <small className="muted">{l(ideas.signalsHint)}</small>
      {demand.signals.length > 0 && <ul className="idea-bullets">{demand.signals.map(signal => <li key={signal.kind}>{tr(l, signalKindText, signal.kind)}：<strong>{signal.count}</strong>
        {signal.note && ` · ${signal.note}`}{signal.recorded_at && <small className="muted"> · {day(signal.recorded_at)}</small>}</li>)}</ul>}
      {canDecide && idea.status === 'active' && <form className="idea-inline" onSubmit={record}>
        <label className="hub-field"><span>{l(ideas.signalKind)}</span><select value={kind} onChange={event => setKind(event.target.value)}>
          {Object.keys(signalKindText).map(value => <option key={value} value={value}>{tr(l, signalKindText, value)}</option>)}</select></label>
        <label className="hub-field"><span>{l(ideas.signalCount)}</span><input type="number" min={0} max={1000000} step={1} required value={count} onChange={event => setCount(event.target.value)} /></label>
        <label className="hub-field"><span>{l(ideas.signalNote)}</span><input type="text" maxLength={300} value={note} onChange={event => setNote(event.target.value)} /></label>
        <button type="submit" className="vs-btn primary-soft" disabled={action.pending || count === ''}>{l(ideas.record)}</button>
      </form>}
      <WriteError error={action.error} /></div>
  </Section>;
}

export function IdeaDetailBody({ idea }: { idea: IdeaDetailView }) {
  const { l } = useText();
  const { base } = useViewContext();
  const canDecide = useCanDecide();
  const write = useHubWrite();
  const action = useAction();
  const open = idea.status === 'active';
  return <div className="idea-detail">
    <section className="vs-card idea-head">
      <p><RouterLink to={`${base}/ideas`}>← {l(ideas.back)}</RouterLink></p>
      <p>{idea.idea}</p>
      <div className="vs-actions"><IdeaStatusBadge status={idea.status} />{idea.shortlisted && <Badge tone="good">{l(ideas.shortlisted)}</Badge>}
        {idea.suggested ? <Badge tone="info">{l(ideas.suggested)}</Badge> : <AuthorBadge authorship={idea.created_by === 'agent' ? 'agent' : 'human'} />}
        {canDecide && open && <button type="button" className="vs-btn" disabled={action.pending}
          onClick={() => void action.run(() => write('POST', `${ideaPath(idea.idea_id)}/shortlist`, { shortlisted: !idea.shortlisted }))}>{l(idea.shortlisted ? ideas.unshortlist : ideas.shortlist)}</button>}</div>
      {idea.awaiting_pick && <div className="hub-callout" role="note"><p>{l(ideas.awaitingPick)}</p></div>}
      <WriteError error={action.error} />
      <dl className="hub-facts">
        <div><dt>{l(ideas.audienceLabel)}</dt><dd>{idea.audience ? <>{idea.audience}{idea.audience_source === 'workspace' && <small className="muted"> {l(ideas.audienceFromWorkspace)}</small>}</> : <span className="muted">{l(ideas.audienceNone)}</span>}</dd></div>
        {idea.markets.length > 0 && <div><dt>{l(ideas.markets)}</dt><dd>{idea.markets.join('、')}</dd></div>}
        {idea.category && <div><dt>{l(ideas.category)}</dt><dd>{idea.category}</dd></div>}
        <div><dt>{l(ideas.score)}</dt><dd>{idea.opportunity_score === null ? <span className="muted">{l(ideas.noScore)}</span> : <span className="idea-score">{idea.opportunity_score}<small> / 100</small></span>}</dd></div>
        <div><dt>{l(ideas.margin)}</dt><dd><MarginFact idea={idea} rule={idea.margin_rule} /></dd></div>
        <div><dt>{l(ideas.demand)}</dt><dd><VerdictBadge verdict={idea.demand_verdict} /></dd></div>
      </dl>
    </section>

    <Section title={l(ideas.yourTurn)}>
      {idea.waiting_for_owner_actions.length ? <ul className="idea-bullets">{idea.waiting_for_owner_actions.map((item, index) => <li key={`${item.action}:${item.step ?? item.document_id ?? index}`}>
        {ownerActionText[item.action] ? fill(l(ownerActionText[item.action]), { step: item.step ? tr(l, stepText, item.step) : '', title: item.title ?? '' }) : item.action}
        {item.overdue_since && <> <Badge tone="critical">{l(ideas.overdueBadge)} {item.overdue_since}</Badge></>}</li>)}</ul> : <p className="muted">{l(ideas.nothingForYou)}</p>}
      <div className="hub-block"><h3>{l(ideas.agentNext)}</h3>
        {idea.next_for_agent.length ? <><ul className="idea-bullets">{idea.next_for_agent.map((item, index) => <li key={`${item.step ?? item.document ?? index}`}>
          <strong>{tr(l, roleText, item.role)}</strong>：{item.step ? tr(l, stepText, item.step) : tr(l, documentKindText, item.document)}
          {item.returned_note && <small className="muted"> · {fill(l(ideas.returnedNote), { note: item.returned_note })}</small>}</li>)}</ul>
          <small className="muted">{l(ideas.agentNextHint)}</small></> : <p className="muted">{l(ideas.agentIdle)}</p>}</div>
    </Section>

    <Section title={l(ideas.steps)} action={<small className="muted">{fill(l(ideas.approvedOf), { n: idea.steps_approved })}</small>}>
      <ol className="idea-steps">{idea.steps.map(step => <StepRow key={step.step} idea={idea} step={step} canDecide={canDecide} />)}</ol>
    </Section>

    <Research idea={idea} />
    <ConceptAndSpec idea={idea} />
    <Compliance idea={idea} />
    <Economics idea={idea} />
    <Sourcing idea={idea} canDecide={canDecide} />
    <Section title={l(ideas.documents)}>
      {idea.documents.length ? <ul className="idea-list">{idea.documents.map(doc => <DocumentRow key={doc.document_id} idea={idea} doc={doc} canDecide={canDecide} />)}</ul>
        : <p className="muted">{l(ideas.noDocuments)}</p>}
    </Section>
    <Demand idea={idea} canDecide={canDecide} />
    <Decision idea={idea} canDecide={canDecide} />
  </div>;
}

/** /app/:ws/ideas/:id — one product idea (E59): its 9 steps and everything only the owner decides. */
export function IdeaPage() {
  const { id = '' } = useParams();
  const { l } = useText();
  const read = useView<IdeaDetailView>(`/views/ideas/${encodeURIComponent(id)}`);
  const value = read.value?.idea_id === id ? read.value : undefined;
  return <>
    <PageHeader title={value?.name ?? l(ideas.title)} subtitle={l(ideas.title)} asOf={read.asOf} />
    <Loaded read={read}>{detail => detail.idea_id === id ? <IdeaDetailBody idea={detail} /> : <Busy label={l(ideas.title)} />}</Loaded>
  </>;
}
