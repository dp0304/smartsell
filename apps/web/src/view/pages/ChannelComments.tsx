import { useState, type FormEvent } from 'react';
import { fill } from '../copy';
import { useView } from '../data/use-view';
import { Section, useText } from '../parts';
import { WriteError, useHubWrite } from '../hub-parts';
import { ReplyLedger, reasonLabel, replyBlockerText, type CommentSettingsView, type ReplyRow } from './comments-parts';

/** views_channel_comments (E56). */
export interface ChannelCommentsView {
  channel: { channel_id: string; label: string; provider: string; supported: boolean; web_url: string };
  settings: CommentSettingsView | null;
  ledger: ReplyRow[]; total: number;
}

const copy = {
  title: ['留言與回覆', 'Comments and replies'],
  intro: ['SmartSell 只讀它自己發出的貼文的留言（你或 AI 助手要求時），並在發文空檔才讀，讓發文先做。回覆留言等於用這個帳號公開發文。',
    'SmartSell reads comments only on posts it published (when you or your AI assistant ask), between posts so posting comes first. A reply is a public post from this account.'],
  read: ['讀取留言', 'Read comments'],
  reply: ['回覆留言（AI 助手只能送你寫的或核准的字）', 'Reply to comments (your AI assistant sends only words you wrote or approved)'],
  replyRisk: ['回覆需要先在上方「代按發布」確認風險；沒確認時不會回覆。', 'Replying needs the click-Post risk confirmation above; without it nothing is replied.'],
  approval: ['核准方式沿用這個帳號的「核准」設定：{mode}', 'Approval follows this channel’s setting: {mode}'],
  modeDirect: ['AI 助手要回覆就直接送', 'replies the assistant asks for go out directly'],
  modeApprove: ['AI 助手要回覆時，要你在網頁按核准', 'replies the assistant asks for wait for your approval here'],
  perRun: ['每一輪最多回覆（則）', 'Most replies per run'],
  perHour: ['每小時最多回覆（則）', 'Most replies per hour'],
  perRead: ['每次最多讀取（則）', 'Most comments per read'],
  usage: ['這一小時已用 {used} / {max} 則', '{used} of {max} used this hour'],
  save: ['儲存', 'Save'],
  saved: ['已儲存。', 'Saved.'],
  paused: ['回覆已安全停止：{reason}', 'Replying stopped for safety: {reason}'],
  pausedHow: ['SmartSell 不會自己繞過。處理好之後（例如在那台機器完成驗證），再按「恢復回覆」。', 'SmartSell never works around it. Once handled (for example, the verification on that machine), press Resume replies.'],
  resume: ['恢復回覆', 'Resume replies'],
  ledger: ['回覆紀錄（最近 100 則）', 'Reply ledger (latest 100)'],
  unsupported: ['這個平台還不支援讀取留言。', 'Comments are not supported on this platform yet.'],
} as const;

function Form({ channelId, settings }: { channelId: string; settings: CommentSettingsView }) {
  const { l } = useText();
  const write = useHubWrite();
  const [readOn, setReadOn] = useState(settings.read_enabled);
  const [replyOn, setReplyOn] = useState(settings.reply_enabled);
  const [perRun, setPerRun] = useState(String(settings.max_replies_per_run));
  const [perHour, setPerHour] = useState(String(settings.max_replies_per_hour));
  const [perRead, setPerRead] = useState(String(settings.max_comments_per_read));
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>();
  async function save(event: FormEvent) {
    event.preventDefault();
    setPending(true); setSaved(false); setError(undefined);
    try {
      await write('PATCH', `/hub/channels/${encodeURIComponent(channelId)}/comments`, { read_enabled: readOn, reply_enabled: replyOn,
        max_replies_per_run: Number(perRun), max_replies_per_hour: Number(perHour), max_comments_per_read: Number(perRead) });
      setSaved(true);
    } catch (failure) { setError(failure); } finally { setPending(false); }
  }
  const number = (label: readonly [string, string], value: string, set: (value: string) => void, [min, max]: [number, number]) =>
    <label className="hub-field">{l(label)}<input type="number" min={min} max={max} step={1} value={value} onChange={event => set(event.target.value)} /></label>;
  return <form className="hub-panel" onSubmit={event => void save(event)} aria-label={l(copy.title)}>
    <label className="hub-check"><input type="checkbox" checked={readOn} onChange={event => setReadOn(event.target.checked)} /> {l(copy.read)}</label>
    <label className="hub-check"><input type="checkbox" checked={replyOn} onChange={event => setReplyOn(event.target.checked)} /> {l(copy.reply)}</label>
    {replyOn && !settings.risk_confirmed && <small className="muted">{l(copy.replyRisk)}</small>}
    {replyOn && <small className="muted">{fill(l(copy.approval), { mode: l(settings.approval_mode === 'direct' ? copy.modeDirect : copy.modeApprove) })}</small>}
    <div className="vs-columns">
      {number(copy.perRun, perRun, setPerRun, settings.bounds.max_replies_per_run)}
      {number(copy.perHour, perHour, setPerHour, settings.bounds.max_replies_per_hour)}
      {number(copy.perRead, perRead, setPerRead, settings.bounds.max_comments_per_read)}
    </div>
    <small className="muted">{fill(l(copy.usage), { used: settings.hour.used, max: settings.hour.max })}</small>
    <div className="vs-actions"><button type="submit" className="vs-btn primary" disabled={pending}>{l(copy.save)}</button></div>
    {saved && <p className="vs-notice good" role="status">{l(copy.saved)}</p>}
    <WriteError error={error} />
  </form>;
}

/** The channel page's comment controls (E56): reading on (default) / replying off (default), limits, fail-stop resume, the ledger. */
export function ChannelCommentsSection({ channelId }: { channelId: string }) {
  const { l } = useText();
  const write = useHubWrite();
  const read = useView<ChannelCommentsView>(`/views/comments/channels/${encodeURIComponent(channelId)}`);
  const [error, setError] = useState<unknown>();
  const view = read.value?.channel.channel_id === channelId ? read.value : undefined;
  if (!view) return null;
  const settings = view.settings;
  async function resume() {
    setError(undefined);
    try { await write('POST', `/hub/channels/${encodeURIComponent(channelId)}/comments/resume`, {}); } catch (failure) { setError(failure); }
  }
  return <Section title={l(copy.title)}>
    {!settings ? <p className="muted">{l(copy.unsupported)}</p> : <>
      <p className="muted">{l(copy.intro)}</p>
      {settings.reply_paused && <div className="hub-callout critical" role="note">
        <strong>{fill(l(copy.paused), { reason: settings.reply_paused.message || reasonLabel(l, settings.reply_paused.code) })}</strong>
        <p>{l(copy.pausedHow)}</p>
        <div className="vs-actions"><button type="button" className="vs-btn primary" onClick={() => void resume()}>{l(copy.resume)}</button></div>
        <WriteError error={error} />
      </div>}
      {settings.reply_enabled && settings.reply_blockers.filter(item => item.code !== 'REPLIES_PAUSED').length > 0 && <div className="hub-callout warn" role="note">
        <ul>{settings.reply_blockers.filter(item => item.code !== 'REPLIES_PAUSED').map(item => <li key={item.code}>{replyBlockerText(l, item)}</li>)}</ul></div>}
      <Form key={settings.updated_at ?? 'default'} channelId={channelId} settings={settings} />
      <h3 className="vs-subhead">{l(copy.ledger)}</h3>
      <ReplyLedger rows={view.ledger} showPost />
    </>}
  </Section>;
}
