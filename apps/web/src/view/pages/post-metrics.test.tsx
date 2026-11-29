// E55: the post page shows a published post's latest public counts, when they were read, a small trend and "read now";
// Today's recent posts carry a one-line summary; the channel page has the owner's switch with the automation note.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ViewLang } from '@smartsell/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { PostMetricsView } from '../../../../../packages/contracts/src/post-metrics';
import { viewKey } from '../data/keys';
import type { ChannelDetail, PostDetailView, PostSummary, TodayData } from '../data/hub-types';

registerHooks({ load: (url, context, next) => url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context) });
process.env.TZ = 'Asia/Shanghai';
const globals = globalThis as unknown as { localStorage?: unknown; document?: unknown; window?: unknown };
const storage = new Map<string, string>();
globals.localStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) };
globals.document ??= { documentElement: {} };
globals.window ??= { location: { origin: 'https://hub.example.ts.net', pathname: '/app/w1', search: '', hash: '' } };

const ws = 'w1';
const base = `/app/${ws}`;
const url = (path: string) => `https://hub.example.ts.net${base}${path}`;
const machineRef = { id: 'm-1', name: 'Mac-B', online: true, web_url: url('/machines/m-1') };
const latest = { read_at: '2026-11-25T02:05:00Z', read_at_local: '2026-11-25 10:05', counts: { views: 45_678, likes: 1234, replies: 12, reposts: 3, bookmarks: null },
  approximate: ['views'] as const, source: 'page' as const, change: { views: 45_378, likes: 1224 } };
const post = (over: Partial<PostSummary> = {}): PostSummary => ({
  post_id: 'p-1', status: 'published', scheduled_at: '2026-11-25T01:00:00Z', local_time: '2026-11-25 09:00', latest_local_time: '2026-11-25 09:30',
  content_item_id: 'ci-1', created_at: '2026-11-24T12:00:00Z', created_by_agent: true,
  channel: { id: 'c-1', provider: 'x', handle: 'makemylure', label: 'X @makemylure', web_url: url('/channels/c-1') }, machine: machineRef,
  route_kind: 'machine', mode: 'auto', caption_excerpt: 'New lure test', media_thumb_url: null, url: 'https://x.com/makemylure/status/1', blocker: null, task_id: 'j-1',
  approval: 'approved_by_channel_policy', approval_deadline: null, approval_deadline_local: null, owner_action: null, missed_reason: null, plan_tag: null,
  web_url: url('/posts/p-1'), ...over,
});
const detail: PostDetailView = {
  post: { ...post(), timezone: 'Asia/Shanghai', created_by: { type: 'agent', label: 'Agent' } },
  content: { content_item_id: 'ci-1', revision_id: 'r-1', caption: 'New lure test', platform: 'x' },
  media: [], approval: { status: 'approved_by_channel_policy', request_id: 'ar-1', decided_at: null, decided_by: 'channel_policy', resource_hash: 'h', deadline: null },
  task: null,
  result: { platform_post_id: 'pp-1', url: 'https://x.com/makemylure/status/1', external_post_id: '1', published_at: '2026-11-25T01:00:20Z', verification: 'system_verified', late_by_sec: 0, evidence: [] },
  actions: [], links: { calendar: url('/calendar'), machine: url('/machines/m-1'), channel: url('/channels/c-1') },
};
const metrics = (over: Partial<PostMetricsView> = {}): PostMetricsView => ({
  post_id: 'p-1', channel_id: 'c-1', provider: 'x', keys: ['views', 'likes', 'replies', 'reposts', 'bookmarks'], state: 'collecting', state_reason: null,
  latest: { ...latest, approximate: ['views'] },
  history: [
    { snapshot_id: 's-1', post_id: 'p-1', channel_id: 'c-1', machine_id: 'm-1', job_id: 'j-2', read_at: '2026-11-25T02:00:00Z', slot: '1h', source: 'page', counts: { views: 300, likes: 10 }, approximate: [] },
    { snapshot_id: 's-2', post_id: 'p-1', channel_id: 'c-1', machine_id: 'm-1', job_id: 'j-3', read_at: '2026-11-26T01:00:00Z', slot: '24h', source: 'page', counts: latest.counts, approximate: ['views'] },
  ],
  next_read_at: '2026-11-28T01:00:00Z', next_read_local: '2026-11-28 09:00',
  refresh: { allowed: true, available_at: null, available_local: null, reason: null }, last_task: null, timezone: 'Asia/Shanghai', ...over,
});

const channel: ChannelDetail = {
  channel_id: 'c-1', provider: 'x', handle: 'makemylure', display_name: 'MakeMyLure', machine: machineRef, login: { state: 'verified', checked_at: '2026-11-24T11:00:00Z', evidence_url: null },
  execution_mode: 'browser_auto', effective_mode: 'assist', approval_mode: 'direct', risk_ack: null, risk_ack_required: true, risk_ack_current: false,
  daily_cap: 10, scheduled_today: 0, published_today: 1, window: null, timezone: 'Asia/Shanghai', lateness_limit_min: 30, defaults_ready: true, pause: null,
  readiness: { logged_in: true, automation_notice: true, defaults_ready: true, approval_mode_chosen: true, risk_ack_or_assist: true, dry_run_passed: true },
  next_post: null, can_schedule: true, blockers: [], web_url: url('/channels/c-1'),
  settings: { id: 's-1', social_account_id: 'c-1', version: 3, created_at: '', updated_at: '', execution_mode: 'browser_auto', approval_mode: 'direct', approval_mode_confirmed_at: null,
    automation_notice_ack: { at: '2026-11-24T10:00:00Z', via: 'worker_app', by: 'device:m-1', version: 'automation-notice-2026-11' }, risk_ack: null, daily_cap: 10, window: null,
    timezone: 'Asia/Shanghai', lateness_limit_min: 30, caption_limit: null, chrome_profile_key: 'ch-0123456789ab', platform_defaults: { x: { reply_settings: 'everyone' } },
    settings_generation: 1, approval_generation: 1 },
  posts: [post()], checks: [], dry_runs: [],
  risk_terms: { version: 'browser-automation-risk-2026-11', zh_hant: 'X 的自動化規則寫明……', en: "X's automation rules state…" },
  automation_notice: { version: 'automation-notice-2026-11', zh_hant: 'SmartSell 會在這台機器上開啟並操作這個帳號的網頁……', en: 'SmartSell will open…',
    ack: { at: '2026-11-24T10:00:00Z', via: 'worker_app', by: 'device:m-1', version: 'automation-notice-2026-11' } },
};

async function render(path: string, reads: Record<string, unknown>, lang: 'zh' | 'en' = 'zh') {
  const { useCopy } = await import('../../i18n');
  const { ViewContext } = await import('../data/use-view');
  const { TodayPage } = await import('./TodayPage');
  const { PostPage } = await import('./PostPage');
  const { ChannelPage } = await import('./ChannelPage');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  for (const [key, data] of Object.entries(reads)) {
    client.setQueryData(viewKey(ws, key, {}), { data });
    client.setQueryData(viewKey(ws, key, {}, true), { data });
  }
  const workspace = { id: ws, name: 'MakeMyLure', role: 'owner' };
  const session = { user: { id: 'owner-1', name: 'Owner' }, workspaces: [workspace], csrf_token: 'csrf' };
  function Localized({ children }: { children: React.ReactNode }) { useCopy().setLanguage(lang === 'en' ? 'en' : 'zh-Hant'); return <>{children}</>; }
  return renderToStaticMarkup(<QueryClientProvider client={client}><MemoryRouter initialEntries={[`${base}${path}`]}><ViewLang lang={lang}>
    <ViewContext.Provider value={{ ws, base, session, workspace } as never}><Localized><Routes><Route path="/app/:ws">
      <Route index element={<TodayPage />} /><Route path="posts/:id" element={<PostPage />} /><Route path="channels/:id" element={<ChannelPage />} />
    </Route></Routes></Localized></ViewContext.Provider></ViewLang></MemoryRouter></QueryClientProvider>);
}
const visible = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('the post page shows the latest counts, when they were read, where from, a trend and "read now"', async () => {
  const out = await render('/posts/p-1', { '/views/posts/p-1': detail, '/views/posts/p-1/metrics': metrics() });
  const text = visible(out);
  assert.match(text, /成效（公開數字）/);
  assert.match(text, /觀看 約 4\.6萬/, 'rounded by the page: marked approximate');
  assert.match(text, /讚 1,234/);
  assert.match(text, /回覆 12/);
  assert.match(text, /書籤 —/, 'a count the page did not show is a dash, never 0');
  assert.match(text, /今天 10:05 讀取|11-25 10:05 讀取|10:05 讀取/);
  assert.match(text, /由 Mac-B 在你的瀏覽器打開貼文的公開頁面讀到；可能比平台上的數字慢/);
  assert.match(out, /<svg class="hub-sparkline"[^>]*aria-label="觀看的變化"/);
  assert.match(text, /下次讀取：/);
  assert.match(out, /<button type="button" class="vs-btn">.*現在讀取<\/button>/);
  const en = visible(await render('/posts/p-1', { '/views/posts/p-1': detail, '/views/posts/p-1/metrics': metrics() }, 'en'));
  assert.match(en, /Performance \(public counts\)/);
  assert.match(en, /Views ≈ 45\.7K/);
  assert.match(en, /may lag the platform/);
});

test('rate limit, off, sign-in wall and not-SmartSell states each say what happened and what to do', async () => {
  const wait = visible(await render('/posts/p-1', { '/views/posts/p-1': detail,
    '/views/posts/p-1/metrics': metrics({ refresh: { allowed: false, available_at: '2026-11-25T02:20:00Z', available_local: '2026-11-25 10:20', reason: 'At most one read per post every 15 minutes.' } }) }));
  assert.match(wait, /10:20 之後可以再讀（每則每 15 分鐘最多一次）/);
  const off = await render('/posts/p-1', { '/views/posts/p-1': detail, '/views/posts/p-1/metrics': metrics({ state: 'off', refresh: { allowed: false, available_at: null, available_local: null, reason: null } }) });
  assert.match(visible(off), /這個帳號已關閉成效讀取/);
  assert.match(off, /href="\/app\/w1\/channels\/c-1"/);
  assert.doesNotMatch(visible(off), /現在讀取/);
  const blocked = visible(await render('/posts/p-1', { '/views/posts/p-1': detail,
    '/views/posts/p-1/metrics': metrics({ state: 'blocked', state_reason: 'Mac-B 的 X @makemylure 登入已過期。', refresh: { allowed: false, available_at: null, available_local: null, reason: null } }) }));
  assert.match(blocked, /上次讀取遇到登入或驗證頁面，已停下/);
  assert.match(blocked, /Mac-B 的 X @makemylure 登入已過期/);
  const none = visible(await render('/posts/p-1', { '/views/posts/p-1': detail,
    '/views/posts/p-1/metrics': metrics({ state: 'not_available', latest: null, history: [], refresh: { allowed: false, available_at: null, available_local: null, reason: null } }) }));
  assert.match(none, /只讀取 SmartSell 發出、網址已確認的貼文/);
  // A post that is not published shows no metrics block at all.
  const scheduled = visible(await render('/posts/p-1', { '/views/posts/p-1': { ...detail, post: { ...detail.post, status: 'scheduled' }, result: null }, '/views/posts/p-1/metrics': metrics() }));
  assert.doesNotMatch(scheduled, /成效（公開數字）/);
});

test("Today's recent posts carry a one-line summary of the latest counts", async () => {
  const today: TodayData = {
    generated_at: '2026-11-25T03:00:00Z', timezone: 'Asia/Shanghai', date: '2026-11-25', attention: [], upcoming: [],
    recent_published: [{ ...post(), metrics: { ...latest, approximate: ['views'] } } as PostSummary], machines: [],
    counts: { scheduled: 0, published: 1, needs_owner: 0, missed: 0, unknown: 0 },
  };
  const text = visible(await render('', { '/views/today': today }));
  assert.match(text, /觀看 約 4\.6萬 · 讚 1,234/);
});

test('the channel page has the per-channel switch (on by default) with the automated-access note', async () => {
  const out = await render('/channels/c-1', { '/views/channels/c-1': channel,
    '/views/channels/c-1/metrics': { channel_id: 'c-1', supported: true, enabled: true, blocked: null, last_read_local: '2026-11-25 10:05' } });
  const text = visible(out);
  assert.match(text, /貼文成效/);
  assert.match(out, /<section class="vs-card" aria-label="貼文成效">.*<input type="checkbox" checked=""\/>/);
  assert.match(text, /這是以程式自動存取你自己的貼文：平台對發文的規則同樣適用，X 的規則限制自動化存取，所以你可以在這裡關閉/);
  assert.match(text, /不會按任何東西，也不讀留言者的資料/);
});

test('number helpers: compact counts, approximate marks and the trend metric', async () => {
  const { metricText, trendMetric, trendPoints } = await import('./post-metrics');
  const l = (pair: readonly [string, string]) => pair[0];
  assert.equal(metricText(45_678, true, l, 'zh'), '約 4.6萬');
  assert.equal(metricText(1234, false, l, 'zh'), '1,234');
  assert.equal(metricText(null, false, l, 'zh'), '—');
  const view = metrics();
  assert.equal(trendMetric(view), 'views');
  assert.deepEqual(trendPoints(view.history, 'likes').map(point => point.value), [10, 1234]);
  assert.equal(trendMetric({ keys: view.keys, history: view.history.slice(0, 1) }), null, 'one reading is not a trend');
});
