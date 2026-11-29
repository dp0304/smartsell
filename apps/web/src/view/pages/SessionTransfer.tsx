import { useEffect, useState } from 'react';
import type { MachineSummary } from '../data/hub-types';
import { useView } from '../data/use-view';
import { Badge, WriteError, useHubWrite } from '../hub-parts';
import { Section, useText } from '../parts';

/** E57: GET /hub/session-transfers/:id (apps/server/src/modules/transfer/model.ts transferView). Never any cookie value. */
export interface SessionTransferView {
  transfer_id: string; status: string; waiting: string | null;
  channel: { id: string; provider: 'x' | 'tiktok'; handle: string | null };
  source: { id: string; name: string }; target: { id: string; name: string }; domains: string[];
  created_at: string; expires_at: string; finished_at: string | null; cookies: number | null;
  error: { code: string; message: string } | null; check: { task_id: string; login: string } | null;
  message: [string, string];
}

const LIVE = ['awaiting_target', 'awaiting_source', 'sealed', 'importing', 'verifying'];
const TONE: Record<string, string> = { completed: 'good', session_rejected: 'warning', failed: 'critical', expired: 'neutral', cancelled: 'neutral', declined: 'neutral' };
const STATUS: Record<string, readonly [string, string]> = {
  awaiting_target: ['等待目標機器', 'Waiting for the target'], awaiting_source: ['等待你在來源機器確認', 'Waiting for you on the source'],
  sealed: ['已加密送出', 'Encrypted and sent'], importing: ['寫入中', 'Storing'], verifying: ['檢查登入中', 'Checking the sign-in'],
  completed: ['完成', 'Done'], session_rejected: ['平台沒有接受', 'Not accepted by the platform'], failed: ['失敗', 'Failed'],
  declined: ['你拒絕了', 'Declined'], cancelled: ['已取消', 'Cancelled'], expired: ['已失效', 'Expired'],
};

const copy = {
  title: ['從另一台機器複製登入', 'Copy the sign-in from another machine'],
  intro: ['如果你已經在另一台電腦的 Chrome 登入這個帳號，可以把登入複製到 {target}，不必在 {target} 再登入一次（二次驗證、手機確認等）。',
    'If this account is already signed in in Chrome on another of your computers, copy that sign-in to {target} instead of signing in there again (2FA, phone checks and so on).'],
  how: ['只會複製這個平台自己的網域的 Cookie（{domains}），其他網站一律不碰。資料在來源機器加密給 {target}，中樞只轉交看不懂的密文、不保存。你要在來源機器的 SmartSell Worker 再確認一次；10 分鐘內沒完成就失效。',
    'Only cookies of the platform\'s own domains ({domains}) are copied, nothing else. They are encrypted on the source machine for {target}; the hub only relays ciphertext it cannot read and keeps none of it. You confirm again in the SmartSell Worker on the source machine; it expires after 10 minutes.'],
  verify: ['{platform} 可能會發現登入換到另一台裝置，通知你或要你再驗證一次，這是正常的。', '{platform} may notice the sign-in moved to another device and notify you or ask you to verify again; that is expected.'],
  agent: ['這只能由你在這裡開始，AI 助手不能使用。', 'Only you can start this here; AI assistants cannot use it.'],
  from: ['從哪台機器複製', 'Copy from'], start: ['複製到 {target}', 'Copy to {target}'], cancel: ['取消', 'Cancel'],
  noMachine: ['這個帳號還沒有綁定發文的機器。', 'This account has no posting machine yet.'],
  noSource: ['沒有其他在線的機器。在登入這個帳號的那台電腦打開 SmartSell Worker 後再試。', 'No other machine is online. Open the SmartSell Worker on the computer that is signed in, then try again.'],
  recent: ['最近的複製', 'Recent copies'], cookies: ['{count} 個 Cookie', '{count} cookies'],
} as const;

const fillText = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '');

export function SessionTransferSection({ channelId, provider, machine }: { channelId: string; provider: string; machine: { id: string; name: string } | null }) {
  const { l, lang } = useText();
  const write = useHubWrite();
  const machines = useView<MachineSummary[]>('/views/machines');
  const [active, setActive] = useState<string | null>(null);
  const transfers = useView<SessionTransferView[]>('/hub/session-transfers', { channel_id: channelId }, { refetchInterval: active ? 2000 : 60_000 });
  const [source, setSource] = useState('');
  const [error, setError] = useState<unknown>();
  const [pending, setPending] = useState(false);
  const list = Array.isArray(transfers.value) ? transfers.value : [];
  const live = list.find(item => LIVE.includes(item.status));
  const ended = !!active && !live && list.some(item => item.transfer_id === active);
  useEffect(() => { if (ended) setActive(null); }, [ended]);
  const platform = provider === 'tiktok' ? 'TikTok' : 'X';
  const domains = provider === 'tiktok' ? 'tiktok.com' : 'x.com、twitter.com';
  if (provider !== 'x' && provider !== 'tiktok') return null;
  const target = machine?.name ?? '';
  const sources = (machines.value ?? []).filter(item => item.machine_id !== machine?.id && item.online);
  async function start() {
    setPending(true); setError(undefined);
    try {
      const { data } = await write<SessionTransferView>('POST', '/hub/session-transfers', { channel_id: channelId, source_machine_id: source || sources[0]?.machine_id });
      setActive(data.transfer_id);
    } catch (failure) { setError(failure); } finally { setPending(false); }
  }
  async function cancel(id: string) {
    setError(undefined);
    try { await write('POST', `/hub/session-transfers/${encodeURIComponent(id)}/cancel`, {}); } catch (failure) { setError(failure); }
  }
  const text = (pair: readonly [string, string]) => lang === 'en' ? pair[1] : pair[0];
  return <Section title={l(copy.title)}>
    <div className="hub-panel">
      {!machine ? <p className="muted">{l(copy.noMachine)}</p> : <>
        <p className="muted">{fillText(l(copy.intro), { target })}</p>
        <p className="muted">{fillText(l(copy.how), { target, domains })}</p>
        <p className="muted">{fillText(l(copy.verify), { platform })} {l(copy.agent)}</p>
        {live ? <div role="status">
          <p><Badge tone="warning">{text(STATUS[live.status] ?? [live.status, live.status])}</Badge> {text(live.message)}</p>
          {['awaiting_target', 'awaiting_source', 'sealed'].includes(live.status) && <div className="vs-actions">
            <button type="button" className="vs-btn" onClick={() => void cancel(live.transfer_id)}>{l(copy.cancel)}</button></div>}
        </div> : sources.length ? <>
          <label className="hub-field">{l(copy.from)}<select value={source || sources[0].machine_id} onChange={event => setSource(event.target.value)}>
            {sources.map(item => <option key={item.machine_id} value={item.machine_id}>{item.name}</option>)}</select></label>
          <div className="vs-actions"><button type="button" className="vs-btn primary" disabled={pending} onClick={() => void start()}>{fillText(l(copy.start), { target })}</button></div>
        </> : <p className="muted">{l(copy.noSource)}</p>}
        <WriteError error={error} />
        {list.filter(item => !LIVE.includes(item.status)).length > 0 && <details><summary className="muted">{l(copy.recent)}</summary>
          <ul className="hub-warnings">{list.filter(item => !LIVE.includes(item.status)).slice(0, 5).map(item => <li key={item.transfer_id}>
            <Badge tone={TONE[item.status] ?? 'neutral'}>{text(STATUS[item.status] ?? [item.status, item.status])}</Badge>{' '}
            {item.source.name} → {item.target.name} · {new Date(item.created_at).toLocaleString(lang === 'en' ? 'en' : 'zh-Hant')}
            {item.cookies ? ` · ${fillText(l(copy.cookies), { count: String(item.cookies) })}` : ''}<br /><small className="muted">{text(item.message)}</small></li>)}</ul></details>}
      </>}
    </div>
  </Section>;
}
