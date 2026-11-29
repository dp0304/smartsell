import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { formatNumber } from '@smartsell/ui';
import type { PostMetricKey, PostMetricsSummary, PostMetricsView } from '../../../../../packages/contracts/src/post-metrics';
import { fill } from '../copy';
import type { PostSummary } from '../data/hub-types';
import { useView, useViewContext } from '../data/use-view';
import { RouterLink, useText } from '../parts';
import { WriteError, localLabel, todayIn, tr, useHubWrite } from '../hub-parts';

/**
 * Post performance metrics (E55): the latest public counts of a published post, when they were read, a small trend, and a
 * "read now" button; a one-line summary for post lists (Today); and the owner's per-channel switch on the channel page.
 * The counts come from the post's public page in the owner's own browser and may lag the platform.
 */

type Pair = readonly [string, string];
export const METRIC_LABEL: Record<PostMetricKey, Pair> = {
  views: ['觀看', 'Views'], plays: ['播放', 'Plays'], likes: ['讚', 'Likes'], replies: ['回覆', 'Replies'], comments: ['留言', 'Comments'],
  reposts: ['轉發', 'Reposts'], shares: ['分享', 'Shares'], bookmarks: ['書籤', 'Bookmarks'], saves: ['收藏', 'Saves'],
};
export const METRICS_COPY = {
  title: ['成效（公開數字）', 'Performance (public counts)'],
  readAt: ['{at} 讀取', 'Read {at}'],
  source: ['由 {machine} 在你的瀏覽器打開貼文的公開頁面讀到；可能比平台上的數字慢。標示「約」的是平台四捨五入後的數字。',
    "Read by the Worker from the post's public page in your own browser; it may lag the platform. Numbers marked ≈ are rounded by the platform."],
  sourceNoMachine: ['由 Worker 在你的瀏覽器打開貼文的公開頁面讀到；可能比平台上的數字慢。', "Read by the Worker from the post's public page in your own browser; it may lag the platform."],
  none: ['還沒讀過。', 'Not read yet.'],
  next: ['下次讀取：{at}', 'Next read: {at}'],
  refresh: ['現在讀取', 'Read now'],
  refreshing: ['讀取中…', 'Reading…'],
  queued: ['已請機器讀取，通常一分鐘內會更新。', 'Asked the machine to read it; it usually updates within a minute.'],
  wait: ['{at} 之後可以再讀（每則每 15 分鐘最多一次）。', 'You can read it again after {at} (at most once every 15 minutes).'],
  busy: ['正在讀取。', 'A read is in progress.'],
  trend: ['{metric}的變化', '{metric} over time'],
  unknown: ['頁面沒有顯示', 'Not shown'],
  approx: ['約', '≈'],
  off: ['這個帳號已關閉成效讀取。', 'Reading metrics is off for this channel.'],
  openChannel: ['到帳號頁開啟', 'Turn it on on the channel page'],
  blocked: ['上次讀取遇到登入或驗證頁面，已停下。請在那台機器的 SmartSell 視窗登入（帳號頁「重新登入」），之後會自動繼續。',
    'The last read stopped on a sign-in or verification page. Sign in on that machine (「重新登入」 on the channel page); reads continue afterwards.'],
  paused: ['發布已暫停，暫停期間不讀取成效。', 'Publishing is paused; metrics are not read while it is paused.'],
  notAvailable: ['只讀取 SmartSell 發出、網址已確認的貼文。', 'Metrics are read only for posts SmartSell published, once their URL is known.'],
  done: ['已完成發布後 7 天內的定時讀取；仍可按「現在讀取」。', 'The scheduled reads for the first 7 days are done; you can still read it now.'],
  channelTitle: ['貼文成效', 'Post metrics'],
  channelToggle: ['發布後讀取貼文的公開數字（觀看、讚、回覆等）', 'Read the public counts of published posts (views, likes, replies…)'],
  channelHelp: ['發布後約 1 小時、24 小時、3 天、7 天，Worker 會在這台機器、跟發文同一個瀏覽器打開這則貼文的頁面讀數字，不會按任何東西，也不讀留言者的資料。這是以程式自動存取你自己的貼文：平台對發文的規則同樣適用，X 的規則限制自動化存取，所以你可以在這裡關閉。',
    "About 1 hour, 24 hours, 3 days and 7 days after publishing, the Worker opens the post's page on this machine, in the same browser it posts with, and reads the counts. It clicks nothing and reads no commenter data. This is automated access to your own posts: the platform rules for posting apply here too, and X's rules restrict automated access, so you can turn it off here."],
  channelBlocked: ['上次讀取停在登入或驗證頁面：{message}', 'The last read stopped on a sign-in or verification page: {message}'],
  channelLast: ['最近一次讀取：{at}', 'Last read: {at}'],
  saved: ['已儲存。', 'Saved.'],
} satisfies Record<string, Pair>;

const PRIMARY: PostMetricKey[] = ['views', 'plays', 'likes', 'comments', 'replies'];

/** A count as the owner reads it: compact past 10,000 (4.5萬 / 45K), "約" when the page rounded it, "—" when not shown. */
export function metricText(value: number | null | undefined, approximate: boolean, l: (pair: Pair) => string, lang: 'zh' | 'en') {
  if (typeof value !== 'number') return '—';
  return `${approximate ? `${l(METRICS_COPY.approx)} ` : ''}${formatNumber(value, lang, true)}`;
}

/** Points of one metric over time, oldest first, for the trend line. */
export function trendPoints(history: PostMetricsView['history'], key: PostMetricKey): { at: string; value: number }[] {
  return history.flatMap(row => typeof row.counts[key] === 'number' ? [{ at: row.read_at, value: row.counts[key] as number }] : []);
}
/** The metric the trend line follows: the first of views, plays, likes, comments, replies with two readings. */
export function trendMetric(view: Pick<PostMetricsView, 'keys' | 'history'>): PostMetricKey | null {
  return PRIMARY.filter(key => view.keys.includes(key)).find(key => trendPoints(view.history, key).length >= 2) ?? null;
}

export function Sparkline({ points, label }: { points: { at: string; value: number }[]; label: string }) {
  const width = 160, height = 36, pad = 3;
  const times = points.map(point => Date.parse(point.at));
  const values = points.map(point => point.value);
  const [t0, t1] = [Math.min(...times), Math.max(...times)];
  const [v0, v1] = [Math.min(...values), Math.max(...values)];
  const x = (t: number) => pad + (t1 === t0 ? 0.5 : (t - t0) / (t1 - t0)) * (width - 2 * pad);
  const y = (v: number) => height - pad - (v1 === v0 ? 0.5 : (v - v0) / (v1 - v0)) * (height - 2 * pad);
  const path = points.map((point, index) => `${index ? 'L' : 'M'}${x(times[index]).toFixed(1)},${y(point.value).toFixed(1)}`).join(' ');
  return <svg className="hub-sparkline" viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label={label}>
    <path d={path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
    <circle cx={x(times.at(-1)!)} cy={y(values.at(-1)!)} r="2.5" fill="currentColor" />
  </svg>;
}

function Counts({ summary, keys }: { summary: PostMetricsSummary; keys: PostMetricKey[] }) {
  const { l, lang } = useText();
  return <dl className="hub-metrics">{keys.map(key => {
    const value = summary.counts[key];
    const change = summary.change[key];
    return <div key={key}><dt>{tr(l, METRIC_LABEL, key)}</dt>
      <dd title={typeof value === 'number' ? value.toLocaleString(lang === 'en' ? 'en' : 'zh-Hant') : l(METRICS_COPY.unknown)}>
        {metricText(value, summary.approximate.includes(key), l, lang)}
        {typeof change === 'number' && change !== 0 && <small className="muted"> {change > 0 ? '+' : '−'}{formatNumber(Math.abs(change), lang, true)}</small>}
      </dd></div>;
  })}</dl>;
}

/** The post page's metrics block (also in the calendar drawer, compact). */
export function PostMetrics({ postId, machineName, channelId, compact = false }: { postId: string; machineName?: string | null; channelId: string; compact?: boolean }) {
  const { l, lang } = useText();
  const { base } = useViewContext();
  const read = useView<PostMetricsView>(`/views/posts/${encodeURIComponent(postId)}/metrics`);
  const write = useHubWrite();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>();
  const [message, setMessage] = useState<string>();
  const view = read.value?.post_id === postId ? read.value : undefined;
  if (!view) return null;
  const today = todayIn(view.timezone);
  const trend = trendMetric(view);
  async function refresh() {
    setPending(true); setError(undefined); setMessage(undefined);
    try { await write('POST', `/hub/posts/${encodeURIComponent(postId)}/metrics/refresh`, {}); setMessage(l(METRICS_COPY.queued)); }
    catch (failure) { setError(failure); } finally { setPending(false); }
  }
  const note = view.state === 'off' ? <p className="muted">{l(METRICS_COPY.off)} <RouterLink to={`${base}/channels/${encodeURIComponent(channelId)}`}>{l(METRICS_COPY.openChannel)}</RouterLink></p>
    : view.state === 'blocked' ? <div className="hub-callout warn" role="note"><p>{l(METRICS_COPY.blocked)}</p>{view.state_reason && <p className="muted">{view.state_reason}</p>}</div>
    : view.state === 'paused' ? <p className="muted">{l(METRICS_COPY.paused)}</p>
    : view.state === 'not_available' ? <p className="muted">{l(METRICS_COPY.notAvailable)}</p>
    : view.state === 'done' ? <p className="muted hub-small">{l(METRICS_COPY.done)}</p> : null;
  const live = view.last_task && ['queued', 'claimed', 'ready', 'running', 'needs_owner', 'releasing'].includes(view.last_task.status);
  return <section className="hub-block" aria-label={l(METRICS_COPY.title)}><h3>{l(METRICS_COPY.title)}</h3>
    {view.latest ? <>
      <Counts summary={view.latest} keys={view.keys} />
      <p className="muted hub-small">{fill(l(METRICS_COPY.readAt), { at: localLabel(view.latest.read_at_local, today, lang) })}
        {trend && !compact && <> · <Sparkline points={trendPoints(view.history, trend)} label={fill(l(METRICS_COPY.trend), { metric: tr(l, METRIC_LABEL, trend) })} /></>}</p>
      {!compact && <p className="muted hub-small">{machineName ? fill(l(METRICS_COPY.source), { machine: machineName }) : l(METRICS_COPY.sourceNoMachine)}</p>}
    </> : view.state !== 'not_available' && <p className="muted">{l(METRICS_COPY.none)}</p>}
    {note}
    {view.state === 'collecting' && view.next_read_local && !live && <p className="muted hub-small">{fill(l(METRICS_COPY.next), { at: localLabel(view.next_read_local, today, lang) })}</p>}
    {view.state !== 'not_available' && view.state !== 'off' && <div className="hub-actions">
      <button type="button" className="vs-btn" disabled={pending || !view.refresh.allowed} onClick={() => void refresh()}>
        <RefreshCw size={14} aria-hidden="true" /> {l(pending ? METRICS_COPY.refreshing : METRICS_COPY.refresh)}</button>
      {!view.refresh.allowed && (live ? <span className="muted hub-small">{l(METRICS_COPY.busy)}</span>
        : view.refresh.available_local && <span className="muted hub-small">{fill(l(METRICS_COPY.wait), { at: localLabel(view.refresh.available_local, today, lang) })}</span>)}
    </div>}
    {message && <p className="hub-notice good" role="status">{message}</p>}
    {error !== undefined && <WriteError error={error} />}
  </section>;
}

/** One line for post lists: the two headline counts of a published post ("觀看 4.5萬 · 讚 1,200"). */
export function MetricsInline({ post }: { post: PostSummary }) {
  const { l, lang } = useText();
  const summary = (post as PostSummary & { metrics?: PostMetricsSummary }).metrics;
  if (!summary) return null;
  const keys = (Object.keys(summary.counts) as PostMetricKey[]);
  const shown = PRIMARY.filter(key => keys.includes(key) && typeof summary.counts[key] === 'number').slice(0, 2);
  if (!shown.length) return null;
  return <small className="muted hub-metrics-inline" title={fill(l(METRICS_COPY.readAt), { at: summary.read_at_local ?? '' })}>
    {shown.map(key => `${tr(l, METRIC_LABEL, key)} ${metricText(summary.counts[key], summary.approximate.includes(key), l, lang)}`).join(' · ')}
  </small>;
}

interface ChannelMetricsView { channel_id: string; supported: boolean; enabled: boolean; blocked: { code: string; message: string; at: string } | null; last_read_local: string | null }

/** The channel page's switch (person only; on by default). */
export function ChannelMetricsSetting({ channelId, timezone }: { channelId: string; timezone: string }) {
  const { l, lang } = useText();
  const read = useView<ChannelMetricsView>(`/views/channels/${encodeURIComponent(channelId)}/metrics`);
  const write = useHubWrite();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>();
  const [saved, setSaved] = useState(false);
  const view = read.value?.channel_id === channelId ? read.value : undefined;
  if (!view?.supported) return null;
  async function toggle(enabled: boolean) {
    setPending(true); setError(undefined); setSaved(false);
    try { await write('PUT', `/hub/channels/${encodeURIComponent(channelId)}/metrics`, { enabled }); setSaved(true); }
    catch (failure) { setError(failure); } finally { setPending(false); }
  }
  return <section className="vs-card" aria-label={l(METRICS_COPY.channelTitle)}><header className="vs-card-head"><h2>{l(METRICS_COPY.channelTitle)}</h2></header>
    <label className="hub-check"><input type="checkbox" checked={view.enabled} disabled={pending} onChange={event => void toggle(event.target.checked)} /> {l(METRICS_COPY.channelToggle)}</label>
    <p className="muted hub-small">{l(METRICS_COPY.channelHelp)}</p>
    {view.blocked && <div className="hub-callout warn" role="note"><p>{fill(l(METRICS_COPY.channelBlocked), { message: view.blocked.message })}</p></div>}
    {view.last_read_local && <p className="muted hub-small">{fill(l(METRICS_COPY.channelLast), { at: localLabel(view.last_read_local, todayIn(timezone), lang) })}</p>}
    {saved && <p className="hub-notice good" role="status">{l(METRICS_COPY.saved)}</p>}
    {error !== undefined && <WriteError error={error} />}
  </section>;
}
