import { useState, type FormEvent } from 'react';
import { fill } from '../copy';
import { useView, useViewContext } from '../data/use-view';
import { RouterLink, useText } from '../parts';
import { Badge, WriteError, isoLocal, useHubWrite } from '../hub-parts';
import { ReplyLedger, ReplyStatusBadge, copy, reasonLabel, replyBlockerText, type CommentSettingsView, type ReplyRow, type ReplyStatus } from './comments-parts';

/** views_post_comments (E56). */
export interface PostCommentsView {
  post: { post_id: string; channel_id: string; channel_label: string; provider: string; url: string | null; published: boolean; machine: { id: string; name: string } | null; web_url: string };
  settings: CommentSettingsView | null;
  read: { task_id: string; status: string; requested_at: string; finished_at_local: string | null; count: number | null; complete: boolean | null;
    stop: { code: string; message: string } | null; evidence: { file_id: string; url: string; label: string }[] } | null;
  comments: { comment_ref: string; author_handle: string; author_name: string | null; text: string; posted_at: string | null; time_text: string | null;
    permalink: string | null; reply_to_us: boolean; is_ours: boolean; parent_ref: string | null; replied: { reply_id: string; status: ReplyStatus } | null }[];
  replies: ReplyRow[];
}

function ReplyForm({ view, commentRef, onClose }: { view: PostCommentsView; commentRef: string; onClose(): void }) {
  const { l } = useText();
  const write = useHubWrite();
  const [text, setText] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>();
  const [queued, setQueued] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true); setError(undefined);
    try {
      await write('POST', `/hub/posts/${encodeURIComponent(view.post.post_id)}/comments/reply`, { channel_id: view.post.channel_id, comment_ref: commentRef, text: text.trim(), confirm: true });
      setQueued(true); setText('');
    } catch (failure) { setError(failure); } finally { setPending(false); }
  }
  const names = { machine: view.post.machine?.name ?? '', channel: view.post.channel_label };
  if (queued) return <p className="vs-notice good" role="status">{fill(l(copy.sentQueued), names)}</p>;
  return <form className="hub-panel" onSubmit={event => void submit(event)} aria-label={l(copy.replyTo)}>
    <small className="muted">{fill(l(copy.replyHint), names)}</small>
    <textarea rows={2} maxLength={1000} value={text} onChange={event => setText(event.target.value)} />
    <div className="vs-actions"><button type="submit" className="vs-btn primary" disabled={pending || !text.trim()}>{l(copy.send)}</button>
      <button type="button" className="vs-btn" onClick={onClose}>{l(copy.cancel)}</button></div>
    <WriteError error={error} />
  </form>;
}

/** The post page's comments (E56): read on request, read as data, reply by the owner, the ledger with the owner's decisions. */
export function PostCommentsSection({ postId }: { postId: string }) {
  const { l } = useText();
  const { base } = useViewContext();
  const write = useHubWrite();
  const read = useView<PostCommentsView>(`/views/comments/posts/${encodeURIComponent(postId)}`);
  const [open, setOpen] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  const [error, setError] = useState<unknown>();
  const view = read.value?.post.post_id === postId ? read.value : undefined;
  if (!view) return null;
  const machine = view.post.machine?.name ?? '';
  const settings = view.settings;
  const blockers = settings?.reply_blockers ?? [];
  async function requestRead() {
    setError(undefined);
    try { await write('POST', `/hub/posts/${encodeURIComponent(postId)}/comments/read`, {}); setAsked(true); } catch (failure) { setError(failure); }
  }
  const pending = view.read && ['queued', 'claimed'].includes(view.read.status);
  return <section className="hub-block" aria-label={l(copy.title)}><h3>{l(copy.title)}</h3>
    {!view.post.published ? <p className="muted">{l(copy.notPublished)}</p> : <>
      <p className="muted hub-small">{l(copy.untrusted)}</p>
      {settings && !settings.read_enabled && <p className="muted"><RouterLink to={`${base}/channels/${encodeURIComponent(view.post.channel_id)}`}>{l(copy.readOff)}</RouterLink></p>}
      <div className="vs-actions">
        {view.read?.finished_at_local && view.read.status === 'done' && <small className="muted">{fill(l(copy.lastRead), { at: view.read.finished_at_local, n: view.read.count ?? 0 })}</small>}
        {pending && <small className="muted">{fill(l(copy.pending), { machine })}</small>}
        {settings?.read_enabled !== false && <button type="button" className="vs-btn primary-soft" disabled={!!pending} onClick={() => void requestRead()}>{l(view.read ? copy.readAgain : copy.read)}</button>}
      </div>
      {asked && !pending && <p className="vs-notice good" role="status">{fill(l(copy.reading), { machine })}</p>}
      {view.read?.stop && view.read.status !== 'done' && <div className="hub-callout warn" role="note"><p>{fill(l(copy.stopped), { reason: view.read.stop.message || reasonLabel(l, view.read.stop.code) })}</p></div>}
      <WriteError error={error} />
      {view.comments.length ? <ul className="hub-rows">{view.comments.map(comment => <li key={comment.comment_ref} className="hub-row static">
        <span className="hub-row-main">
          <strong>{comment.author_name ?? comment.author_handle} <small className="muted">@{comment.author_handle}</small></strong>
          <span>{comment.text}</span>
          <small className="muted">{isoLocal(comment.posted_at) ?? comment.time_text ?? ''}</small>
        </span>
        <span className="hub-row-tags">
          {comment.is_ours && <Badge tone="neutral">{l(copy.ours)}</Badge>}
          {!comment.is_ours && comment.reply_to_us && <Badge tone="neutral">{l(copy.toUs)}</Badge>}
          {comment.replied && <ReplyStatusBadge status={comment.replied.status} />}
          {!comment.is_ours && !comment.replied && !blockers.length && <button type="button" className="vs-btn" onClick={() => setOpen(open === comment.comment_ref ? null : comment.comment_ref)}>{l(copy.replyTo)}</button>}
        </span>
        {open === comment.comment_ref && <ReplyForm view={view} commentRef={comment.comment_ref} onClose={() => setOpen(null)} />}
      </li>)}</ul> : <p className="muted">{l(copy.none)}</p>}
      {view.comments.length > 0 && blockers.length > 0 && <p className="muted hub-small">{l(copy.cannotReply)}{blockers.map(item => replyBlockerText(l, item)).join(' ')}{' '}
        <RouterLink to={`${base}/channels/${encodeURIComponent(view.post.channel_id)}`}>{view.post.channel_label}</RouterLink></p>}
    </>}
    {view.replies.length > 0 && <><h3 className="vs-subhead">{l(copy.replies)}</h3><ReplyLedger rows={view.replies} /></>}
  </section>;
}
