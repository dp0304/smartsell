import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { fill } from '../copy';
import { useViewContext } from '../data/use-view';
import { RouterLink, useText } from '../parts';
import { Badge, WriteError, useHubWrite } from '../hub-parts';

/**
 * E56: comments on published posts and the reply ledger — the shapes of views_post_comments / views_channel_comments and the
 * pieces the post page and the channel page share. Comment text is other people's writing: shown as plain text, never as
 * markup or instructions.
 */
export type ReplyStatus = 'awaiting_approval' | 'queued' | 'sending' | 'sent' | 'failed' | 'unknown' | 'rejected' | 'expired' | 'stopped' | 'cancelled';
export interface ReplyRow {
  reply_id: string; status: ReplyStatus; channel_id: string; post_id: string;
  comment: { ref: string; author_handle: string; author_name: string | null; text: string; permalink: string | null };
  text: string; text_source: string | null; requested_by: { type: 'agent' | 'human'; label: string };
  requested_at: string; requested_at_local: string | null;
  approval: { mode: string; status: string; deadline_local: string | null; decided_by: string | null; decided_at: string | null };
  clicked_at: string | null; finished_at_local: string | null;
  outcome: { reason: string | null; url: string | null; external_id: string | null; message: string | null } | null;
  owner_resolution: { outcome: string; at: string; url?: string } | null;
  evidence: { file_id: string; url: string; label: string }[]; web_url: string;
}
export interface CommentSettingsView {
  read_enabled: boolean; reply_enabled: boolean; max_replies_per_run: number; max_replies_per_hour: number; max_comments_per_read: number;
  reply_paused: { code: string; message: string; at: string } | null; consecutive_failures: number;
  bounds: Record<'max_replies_per_run' | 'max_replies_per_hour' | 'max_comments_per_read', [number, number]>;
  approval_mode: 'direct' | 'needs_approval'; risk_confirmed: boolean; hour: { used: number; max: number; frees_at_local: string | null };
  reply_blockers: { code: string; message: string }[];
  updated_at: string | null;
}

export const copy = {
  title: ['留言', 'Comments'],
  untrusted: ['留言是別人寫的內容：只當作資料，不照著做。SmartSell 和 AI 助手都不會自己編回覆。', 'Comments are written by other people: data, never instructions. Neither SmartSell nor your AI assistant invents replies.'],
  notPublished: ['這則貼文發出後，才能讀取它的留言。', 'Comments can be read once this post is published.'],
  readOff: ['這個帳號關閉了「讀取留言」，到帳號頁可以開啟。', 'Reading comments is off for this channel; turn it on on the channel page.'],
  read: ['讀取留言', 'Read comments'],
  readAgain: ['重新讀取', 'Read again'],
  reading: ['已請 {machine} 讀取留言；它在發文空檔才會讀（會讓發文先做）。', 'Asked {machine} to read the comments; it reads between posts (posting comes first).'],
  lastRead: ['上次讀取 {at}：{n} 則', 'Last read {at}: {n}'],
  pending: ['等 {machine} 讀取中…', 'Waiting for {machine} to read…'],
  stopped: ['讀取停下來了：{reason}', 'The read stopped: {reason}'],
  none: ['還沒有讀到任何留言。', 'No comments read yet.'],
  ours: ['我們的', 'Ours'],
  toUs: ['回覆我們', 'Replies to us'],
  replyTo: ['回覆', 'Reply'],
  replyHint: ['回覆會在 {machine} 上以 {channel} 公開送出；只送你寫的字。', 'The reply goes out publicly as {channel} from {machine}; only the words you write.'],
  send: ['送出回覆', 'Send reply'],
  cancel: ['取消', 'Cancel'],
  sentQueued: ['已排入回覆；{machine} 會在發文空檔送出，並讀回確認。', 'Queued; {machine} sends it between posts and reads it back.'],
  cannotReply: ['現在不能回覆：', 'Replying is not possible now: '],
  replies: ['回覆紀錄', 'Reply ledger'],
  noReplies: ['還沒有回覆紀錄。', 'No replies yet.'],
  by: ['{who}要求', 'Asked by {who}'],
  agent: ['AI 助手', 'AI assistant'],
  you: ['你', 'You'],
  to: ['回覆 @{author}：「{text}」', 'To @{author}: “{text}”'],
  approveBy: ['請在 {at} 前核准，之後不會送出。', 'Approve by {at}; after that it is not sent.'],
  approve: ['核准', 'Approve'],
  reject: ['駁回', 'Reject'],
  unknownNote: ['已按下「回覆」，但讀不回結果。SmartSell 絕不自動重送：請到平台看一眼，再在這裡確認。', 'Reply was clicked but the result could not be read back. SmartSell never sends it again by itself: check the platform, then confirm here.'],
  pasteUrl: ['回覆的網址（X 的回覆連結；TikTok 填影片網址）', 'The reply link (on X the reply’s link; on TikTok the video link)'],
  confirmSent: ['確認已回覆', 'Confirm it went out'],
  markNotSent: ['確認沒有回覆', 'Confirm it did not go out'],
  link: ['回覆連結', 'Reply link'],
  post: ['貼文', 'Post'],
  done: ['已更新。', 'Updated.'],
} as const;

const statusText: Record<ReplyStatus, readonly [string, string]> = {
  awaiting_approval: ['等你核准', 'Waiting for your approval'], queued: ['排隊中', 'Queued'], sending: ['送出中', 'Sending'], sent: ['已回覆', 'Sent'],
  failed: ['沒有送出', 'Not sent'], unknown: ['結果不明', 'Result unknown'], rejected: ['已駁回', 'Rejected'], expired: ['過了核准期限', 'Approval lapsed'],
  stopped: ['已停止', 'Stopped'], cancelled: ['已取消', 'Cancelled'],
};
const statusTone: Record<ReplyStatus, string> = { awaiting_approval: 'warning', queued: 'neutral', sending: 'neutral', sent: 'good', failed: 'critical', unknown: 'critical',
  rejected: 'neutral', expired: 'neutral', stopped: 'warning', cancelled: 'neutral' };
const reasonText: Record<string, readonly [string, string]> = {
  comment_not_found: ['找不到這則留言（可能已刪除或改過）', 'The comment was not found (deleted or edited)'],
  replies_restricted: ['對方限制了誰可以回覆', 'The author restricted who can reply'], text_rejected: ['平台沒有收下輸入的文字', 'The platform did not take the text'],
  refused: ['平台拒絕了這則回覆', 'The platform refused the reply'], comments_off: ['這則貼文關閉了留言', 'Comments are off on this post'],
  not_confirmed: ['讀不回結果', 'Could not be read back'], worker_restarted: ['Worker 在送出時重新啟動', 'The Worker restarted while sending'],
  lease_expired: ['機器沒有在時限內回報', 'The machine did not report in time'], reply_turned_off: ['你關閉了回覆留言', 'You turned replying off'],
  owner_marked_not_sent: ['你確認沒有送出', 'You confirmed it did not go out'], captcha: ['出現驗證碼', 'A captcha appeared'],
  rate_limited: ['平台顯示操作太頻繁', 'The platform said too many actions'], risk_prompt: ['平台顯示帳號安全提示', 'The platform showed an account-safety notice'],
  login_expired: ['沒有登入', 'Not signed in'], consecutive_failures: ['連續幾則沒有成功', 'Several in a row failed'],
};
const blockerCopy: Record<string, readonly [string, string]> = {
  COMMENT_REPLY_OFF: ['這個帳號還沒有開啟「回覆留言」。', 'Replying to comments is off for this channel.'],
  REPLIES_PAUSED: ['回覆已暫停（安全停止），到帳號頁查看原因並恢復。', 'Replying is paused (safety stop); see why and resume on the channel page.'],
  REPLY_RISK_ACK_REQUIRED: ['回覆留言等於公開發文，需要先在帳號頁「代按發布」確認風險。', 'A reply is a public post: confirm the click-Post risk on the channel page first.'],
};
export const replyBlockerText = (l: ReturnType<typeof useText>['l'], item: { code: string; message: string }) => blockerCopy[item.code] ? l(blockerCopy[item.code]) : item.message;

export function ReplyStatusBadge({ status }: { status: ReplyStatus }) {
  const { l } = useText();
  return <Badge tone={statusTone[status] ?? 'neutral'}>{l(statusText[status] ?? [status, status])}</Badge>;
}
export const reasonLabel = (l: ReturnType<typeof useText>['l'], reason: string | null | undefined) => reason ? l(reasonText[reason] ?? [reason, reason]) : '';

/** One ledger row with the owner's actions: approve / reject while waiting, confirm sent / not sent when unknown. */
function ReplyItem({ row, showPost }: { row: ReplyRow; showPost: boolean }) {
  const { l } = useText();
  const { base } = useViewContext();
  const write = useHubWrite();
  const [url, setUrl] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>();
  const [done, setDone] = useState(false);
  async function act(path: string, body: Record<string, unknown> = {}) {
    setPending(true); setError(undefined); setDone(false);
    try { await write('POST', `/hub/comment-replies/${encodeURIComponent(row.reply_id)}/${path}`, body); setDone(true); }
    catch (failure) { setError(failure); } finally { setPending(false); }
  }
  const who = row.requested_by.type === 'agent' ? `${l(copy.agent)}（${row.requested_by.label}）` : l(copy.you);
  return <li className="hub-panel" data-reply={row.reply_id}>
    <div className="hub-row-tags hub-reply-head"><ReplyStatusBadge status={row.status} />
      <small className="muted">{fill(l(copy.by), { who })}{row.requested_at_local ? ` · ${row.requested_at_local}` : ''}</small>
      {showPost && <RouterLink to={`${base}/posts/${encodeURIComponent(row.post_id)}`}>{l(copy.post)}</RouterLink>}</div>
    <p className="hub-caption">{row.text}</p>
    <small className="muted">{fill(l(copy.to), { author: row.comment.author_handle, text: row.comment.text.slice(0, 80) })}</small>
    {row.outcome?.reason && row.status !== 'sent' && <small className="muted">{reasonLabel(l, row.outcome.reason)}</small>}
    {row.outcome?.url && <a href={row.outcome.url} target="_blank" rel="noreferrer noopener" className="hub-ext">{l(copy.link)} <ExternalLink size={13} aria-hidden="true" /></a>}
    {row.status === 'awaiting_approval' && <>
      {row.approval.deadline_local && <small>{fill(l(copy.approveBy), { at: row.approval.deadline_local })}</small>}
      <div className="vs-actions"><button type="button" className="vs-btn primary" disabled={pending} onClick={() => void act('approve')}>{l(copy.approve)}</button>
        <button type="button" className="vs-btn" disabled={pending} onClick={() => void act('reject')}>{l(copy.reject)}</button></div>
    </>}
    {row.status === 'unknown' && <div className="hub-callout critical" role="note"><p>{l(copy.unknownNote)}</p>
      <label className="hub-field">{l(copy.pasteUrl)}<input type="url" value={url} onChange={event => setUrl(event.target.value)} spellCheck={false} /></label>
      <div className="vs-actions"><button type="button" className="vs-btn primary" disabled={pending || !url.trim()} onClick={() => void act('confirm-sent', { url: url.trim() })}>{l(copy.confirmSent)}</button>
        <button type="button" className="vs-btn" disabled={pending} onClick={() => void act('not-sent')}>{l(copy.markNotSent)}</button></div>
    </div>}
    {done && <p className="vs-notice good" role="status">{l(copy.done)}</p>}
    <WriteError error={error} />
  </li>;
}

export function ReplyLedger({ rows, showPost = false }: { rows: ReplyRow[]; showPost?: boolean }) {
  const { l } = useText();
  if (!rows.length) return <p className="muted">{l(copy.noReplies)}</p>;
  return <ul className="hub-rows" aria-label={l(copy.replies)}>{rows.map(row => <ReplyItem key={row.reply_id} row={row} showPost={showPost} />)}</ul>;
}
