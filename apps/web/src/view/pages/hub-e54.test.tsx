import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ViewLang } from '@smartsell/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { viewKey } from '../data/keys';
import type { ChannelDetail, MachineDetail, OwnerAlert, PostDetailView, PostSummary, TodayData } from '../data/hub-types';
// E54 pages: the platform's own message (escaped, labelled), a saved draft, the cover, and the TikTok-only draft mode.
// The fixtures and render() are the same as hub-pages.test.tsx.

registerHooks({ load: (url, context, next) => url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context) });
// The browser's zone for the pages that show times in it (machines and channels lists, WV-6); fixed so the tests do not depend on the host.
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
const post = (over: Partial<PostSummary> = {}): PostSummary => ({
  post_id: 'p-1', status: 'scheduled', scheduled_at: '2026-11-25T01:00:00Z', local_time: '2026-11-25 09:00', latest_local_time: '2026-11-25 09:30',
  content_item_id: 'ci-1', created_at: '2026-11-24T12:00:00Z', created_by_agent: true,
  channel: { id: 'c-1', provider: 'x', handle: 'makemylure', label: 'X @makemylure', web_url: url('/channels/c-1') }, machine: machineRef,
  route_kind: 'machine', mode: 'auto', caption_excerpt: 'New lure test', media_thumb_url: null, url: null, blocker: null, task_id: 'j-1',
  approval: 'approved_by_channel_policy', approval_deadline: null, approval_deadline_local: null, owner_action: null, missed_reason: null, plan_tag: null,
  web_url: url('/posts/p-1'), ...over,
});
const machine: MachineDetail = {
  machine_id: 'm-1', name: 'Mac-B', os: 'darwin', app_version: '0.2.0', latest_app_version: '0.2.1', online: true, last_seen_at: '2026-11-24T12:00:00Z', paused: false,
  channels: [{ social_account_id: 'c-1', provider: 'x', handle: 'makemylure', login: 'verified', web_url: url('/channels/c-1') }],
  queue: { queued: 1, ready: 1, running: 0, needs_owner: 1 }, next_job: { post_id: 'p-1', at: '2026-11-25T01:00:00Z', local_time: '2026-11-25 09:00', provider: 'x' },
  drivers: [{ provider: 'x', version: 'x@2026.11.1', health: 'outdated', step: 'compose' }],
  warnings: [{ code: 'sleep_enabled', message: 'Mac-B 閒置 10 分鐘會睡眠。' }, { code: 'app_outdated', message: 'Mac-B 的 Worker 是 0.2.0，有 0.2.1 可更新。' }],
  remote_url: 'vnc://mac-b.tail1234.ts.net', web_url: url('/machines/m-1'), clock_offset_ms: 1200, paired_at: '2026-11-20T00:00:00Z',
  posture: null, driver_config_version: '2026.11.2',
  upcoming: [{ task_id: 'j-1', kind: 'publish_post', status: 'claimed', post_id: 'p-1', channel_label: 'X @makemylure', not_before: '2026-11-25T01:00:00Z', local_time: '2026-11-25 09:00', blocker: null, url: null, dry_run: false, web_url: url('/posts/p-1') }],
  history: [], last_driver_trace: { provider: 'x', job_id: 'j-0', steps: [{ step: 'open_compose', ms: 820, matched: 'primary' }] },
};
const today: TodayData = {
  generated_at: '2026-11-24T12:00:00Z', timezone: 'Asia/Shanghai', date: '2026-11-24',
  attention: [
    { id: 'post:p-2', kind: 'job_blocker', severity: 'urgent', title: 'X @makemylure 11-24 21:00：出現驗證碼', detail: 'Mac-B 的 X @makemylure 出現驗證碼，已停止。 處理好後會自動繼續。',
      due_at: '2026-11-24T13:30:00Z', machine: { id: 'm-1', label: 'Mac-B', web_url: url('/machines/m-1') }, channel: { id: 'c-1', label: 'X @makemylure', web_url: url('/channels/c-1') },
      post: { id: 'p-2', label: 'X @makemylure', web_url: url('/posts/p-2') }, actions: [{ kind: 'open', label: '開啟貼文' }], web_url: url('/posts/p-2') },
    { id: 'post:p-3', kind: 'approval', severity: 'normal', title: 'TikTok @lurelab 11-25 09:00 的貼文等你核准', detail: '請在 11-25 09:30 前核准，之後這則不會發出。', due_at: '2026-11-25T01:30:00Z',
      machine: null, channel: null, post: { id: 'p-3', label: 'TikTok @lurelab', web_url: url('/posts/p-3') },
      actions: [{ kind: 'approve', label: '核准' }, { kind: 'reject', label: '駁回' }, { kind: 'open', label: '開啟貼文' }], web_url: url('/posts/p-3') },
  ],
  upcoming: [{ content_item_id: 'ci-1', caption_excerpt: 'New lure test', media_thumb_url: null, created_at: '2026-11-24T11:50:00Z', created_by_agent: true, just_scheduled: true,
    title: 'video.mp4', media_filename: 'video.mp4',
    posts: [post(), post({ post_id: 'p-3', status: 'awaiting_approval', mode: 'assist', approval: 'awaiting_owner', approval_deadline_local: '2026-11-25 09:30',
      channel: { id: 'c-2', provider: 'tiktok', handle: 'lurelab', label: 'TikTok @lurelab', web_url: url('/channels/c-2') }, machine: { ...machineRef, id: 'm-2', name: 'Win-C' } })] }],
  recent_published: [post({ post_id: 'p-0', status: 'published', url: 'https://x.com/makemylure/status/1', local_time: '2026-11-24 08:00' })],
  machines: [machine], counts: { scheduled: 2, published: 1, needs_owner: 1, missed: 0, unknown: 0 },
};
const detail: PostDetailView = {
  post: { ...post({ status: 'unknown', blocker: { code: 'platform_error', message: 'X 回報錯誤，可能已經發出，也可能沒有。', resumable_by: 'none' } }), timezone: 'Asia/Shanghai', created_by: { type: 'agent', label: 'Agent' } },
  content: { content_item_id: 'ci-1', revision_id: 'r-1', caption: '', platform: 'x' },
  media: [{ media_id: 'a-1', file_id: 'f-1', kind: 'video', filename: 'video.mp4', bytes: 31457280, sha256: 'b'.repeat(64), duration_ms: 20000, width: 1080, height: 1920, status: 'ready', uploaded_bytes: 31457280, preview_url: null, thumbnail_url: null }],
  approval: { status: 'approved_by_channel_policy', request_id: 'ar-1', decided_at: null, decided_by: 'channel_policy', resource_hash: 'h', deadline: null },
  task: { task_id: 'j-1', kind: 'publish_post', status: 'outcome_unknown', post_id: 'p-1', channel_label: 'X @makemylure', not_before: '2026-11-25T01:00:00Z', local_time: '2026-11-25 09:00',
    blocker: null, url: null, dry_run: false, web_url: url('/posts/p-1'), attempts: 1, not_after: '2026-11-25T01:30:00Z', go_source: 'hub',
    timeline: [{ at: '2026-11-25T01:00:05Z', at_local: '2026-11-25 09:00', event: 'started', actor: 'device', text: 'Mac-B 開始發布', detail: {} },
      { at: '2026-11-25T01:00:09Z', at_local: '2026-11-25 09:00', event: 'outcome_unknown', actor: 'device', text: '已按「發布」，但讀不到貼文網址；系統不會自動重發', detail: {} }] },
  result: null, actions: ['confirm_result', 'mark_not_published'], links: { calendar: url('/calendar?view=week&week=2026-11-24&event=publish:p-1'), machine: url('/machines/m-1'), channel: url('/channels/c-1') },
};
const channel: ChannelDetail = {
  channel_id: 'c-1', provider: 'x', handle: 'makemylure', display_name: 'MakeMyLure', machine: machineRef, login: { state: 'verified', checked_at: '2026-11-24T11:00:00Z', evidence_url: null },
  execution_mode: 'browser_auto', effective_mode: 'assist', approval_mode: 'needs_approval', risk_ack: null, risk_ack_required: true, risk_ack_current: false,
  daily_cap: 10, scheduled_today: 1, published_today: 1, window: null, timezone: 'Asia/Shanghai', lateness_limit_min: 30, defaults_ready: true, pause: null,
  readiness: { logged_in: true, automation_notice: true, defaults_ready: true, approval_mode_chosen: false, risk_ack_or_assist: false, dry_run_passed: false },
  next_post: post(), can_schedule: true, blockers: [], web_url: url('/channels/c-1'),
  settings: { id: 's-1', social_account_id: 'c-1', version: 3, created_at: '', updated_at: '', execution_mode: 'browser_auto', approval_mode: 'needs_approval', approval_mode_confirmed_at: null,
    automation_notice_ack: { at: '2026-11-24T10:00:00Z', via: 'worker_app', by: 'device:m-1', version: 'automation-notice-2026-11' }, risk_ack: null, daily_cap: 10, window: null,
    timezone: 'Asia/Shanghai', lateness_limit_min: 30, caption_limit: null, chrome_profile_key: 'ch-0123456789ab', platform_defaults: { x: { reply_settings: 'everyone' } },
    settings_generation: 1, approval_generation: 1 },
  posts: [post()], checks: [], dry_runs: [],
  risk_terms: { version: 'browser-automation-risk-2026-11', zh_hant: 'X 的自動化規則寫明……', en: "X's automation rules state…" },
  automation_notice: { version: 'automation-notice-2026-11', zh_hant: 'SmartSell 會在這台機器上開啟並操作這個帳號的網頁……', en: 'SmartSell will open…',
    ack: { at: '2026-11-24T10:00:00Z', via: 'worker_app', by: 'device:m-1', version: 'automation-notice-2026-11' } },
};
const alerts: OwnerAlert[] = [{ id: 'al-1', kind: 'worker_blocker', severity: 'urgent', title: 'Mac-B 的 X @makemylure 出現驗證碼', body: '完成後會自動繼續。', at: '2026-11-24T12:00:00Z',
  machine: { id: 'm-1', label: 'Mac-B', web_url: url('/machines/m-1') }, channel: { id: 'c-1', label: 'X @makemylure', web_url: url('/channels/c-1') },
  post: { id: 'p-2', label: 'X @makemylure 21:00', web_url: url('/posts/p-2') }, web_url: url('/posts/p-2'), read_at: null }];

async function render(path: string, reads: Record<string, unknown>, lang: 'zh' | 'en' = 'zh') {
  const { useCopy } = await import('../../i18n');
  const { ViewContext } = await import('../data/use-view');
  const pages = await import('./TodayPage');
  const machines = await import('./MachinesPage');
  const { ChannelPage } = await import('./ChannelPage');
  const { ChannelsPage } = await import('./ChannelsPage');
  const { PostPage } = await import('./PostPage');
  const { NotificationsPage } = await import('./NotificationsPage');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  for (const [key, data] of Object.entries(reads)) {
    client.setQueryData(viewKey(ws, key, {}), { data });
    client.setQueryData(viewKey(ws, key, {}, true), { data });   // pages that read every page (WV-13)
  }
  const workspace = { id: ws, name: 'MakeMyLure', role: 'owner' };
  const session = { user: { id: 'owner-1', name: 'Owner' }, workspaces: [workspace], csrf_token: 'csrf' };
  function Localized({ children }: { children: React.ReactNode }) { useCopy().setLanguage(lang === 'en' ? 'en' : 'zh-Hant'); return <>{children}</>; }
  return renderToStaticMarkup(<QueryClientProvider client={client}><MemoryRouter initialEntries={[`${base}${path}`]}><ViewLang lang={lang}>
    <ViewContext.Provider value={{ ws, base, session, workspace } as never}><Localized><Routes><Route path="/app/:ws">
      <Route index element={<pages.TodayPage />} /><Route path="machines" element={<machines.MachinesPage />} /><Route path="machines/:id" element={<machines.MachinePage />} />
      <Route path="channels" element={<ChannelsPage />} /><Route path="channels/:id" element={<ChannelPage />} /><Route path="posts/:id" element={<PostPage />} />
      <Route path="notifications" element={<NotificationsPage />} />
    </Route></Routes></Localized></ViewContext.Provider></ViewLang></MemoryRouter></QueryClientProvider>);
}
const rawCodes = /\b(?:needs_owner|awaiting_approval|outcome_unknown|job_blocker|approved_by_channel_policy|sleep_enabled|app_outdated|worker_blocker|browser_auto|needs_approval|login_required)\b/;
const visible = (html: string) => html.replace(/<[^>]+>/g, ' ');


test('E54 post page: 平台顯示 is plain text after its label (never markup), the cover and 不用封面繼續 on a cover that failed', async () => {
  const hostile = '<img src=x onerror=alert(1)> Image too small';
  const failed: PostDetailView = { ...detail,
    post: { ...detail.post, status: 'needs_owner', blocker: { code: 'cover_failed', message: 'Win-C 的 TikTok @lurelab 沒能設定你指定的封面，已停在「發布」前。', resumable_by: 'owner' },
      platform_message: hostile, cover: { media_id: 'a-2', skipped: false } },
    media: [...detail.media, { ...detail.media[0]!, media_id: 'a-2', file_id: 'f-2', kind: 'image', filename: 'cover.png' }],
    actions: ['resume', 'resume_without_cover', 'cancel'] };
  const out = await render('/posts/p-1', { '/views/posts/p-1': failed });
  assert.match(out, /平台顯示：<\/span><q>&lt;img src=x onerror=alert\(1\)&gt; Image too small<\/q>/);
  assert.doesNotMatch(out, /<img src=x/);
  assert.match(out, /封面沒設好/);
  assert.match(out, /自訂封面<\/dt><dd>有（cover\.png）/);
  assert.match(out, /不用封面繼續/);
  const en = await render('/posts/p-1', { '/views/posts/p-1': failed }, 'en');
  assert.match(en, /The platform says: <\/span><q>/);
  assert.match(en, /Continue without the cover/);
});

test('E54 post page: saved as a draft says what the owner does next and offers 貼上網址; the draft window replaces the click window', async () => {
  const saved: PostDetailView = { ...detail,
    post: { ...detail.post, status: 'saved_as_draft', blocker: null, mode: 'draft', platform_message: 'Saved to drafts',
      owner_action: { kind: 'post_draft', machine: { id: 'm-1', name: 'Mac-B', remote_url: null }, from_local: '2026-11-25 09:00', until_local: '2026-11-25 09:30' } },
    actions: ['confirm_result'] };
  const out = await render('/posts/p-1', { '/views/posts/p-1': saved });
  assert.match(out, /已存成草稿，等你發出/);
  assert.match(out, /存成草稿，這則還沒有發出/);
  assert.match(out, /平台顯示：<\/span><q>Saved to drafts<\/q>/);
  assert.match(out, /貼上網址（確認已發出）/);
  assert.doesNotMatch(out, /要你在 Mac-B 按「發布」/);
  const scheduled = await render('/posts/p-1', { '/views/posts/p-1': { ...saved, post: { ...saved.post, status: 'scheduled' }, actions: [] } });
  assert.match(scheduled, /會在 Mac-B 的 TikTok Studio 存成草稿，之後由你自己發出/);
});

test('E54 channel page: 「存成平台草稿，你自己發」 is offered for TikTok only; X says why not', async () => {
  const tiktok: ChannelDetail = { ...channel, channel_id: 'c-2', provider: 'tiktok', handle: 'lurelab', execution_mode: 'browser_draft', effective_mode: 'draft',
    readiness: { ...channel.readiness, risk_ack_or_assist: true },
    settings: { ...channel.settings, social_account_id: 'c-2', execution_mode: 'browser_draft', platform_defaults: { tiktok: { privacy_level: 'SELF_ONLY', allow_comment: true, allow_duet: false, allow_stitch: false, commercial_disclosure: 'none', ai_generated: false } } } };
  const out = await render('/channels/c-2', { '/views/channels/c-2': tiktok, '/views/machines': [machine], '/views/media/recent': [] });
  assert.match(out, /<input type="radio" name="execution" checked=""\/>存成平台草稿，你自己發/);
  assert.match(out, /不會按「發布」，所以不需要同意代按發布/);
  assert.doesNotMatch(out, /尚未同意：到點會停在發布前/);
  const x = await render('/channels/c-1', { '/views/channels/c-1': channel, '/views/machines': [machine], '/views/media/recent': [] });
  assert.doesNotMatch(x, /name="execution"[^>]*\/>存成平台草稿/);
  assert.match(x, /X 不提供：X 網頁版的草稿無法確定會保留影片或圖片/);
});

test('E54 Today: the draft_saved card reads in English from its code, with the platform\'s words labelled', async () => {
  const card = { id: 'post:p-9', kind: 'draft_saved', severity: 'normal', title: 'TikTok @lurelab 11-25 09:00 已存成草稿，等你自己發出',
    detail: '已在 Win-C 的 TikTok Studio 存成草稿，這則還沒有發出。', due_at: null, code: 'draft_saved',
    params: { channel: 'TikTok @lurelab', when: '11-25 09:00', machine: 'Win-C', platform_message: 'Saved to drafts' },
    machine: { id: 'm-2', label: 'Win-C', web_url: url('/machines/m-2') }, channel: { id: 'c-2', label: 'TikTok @lurelab', web_url: url('/channels/c-2') },
    post: { id: 'p-9', label: 'TikTok @lurelab', web_url: url('/posts/p-9') }, actions: [{ kind: 'confirm_result', label: '貼上網址' }, { kind: 'open', label: '開啟貼文' }], web_url: url('/posts/p-9') };
  const data = { ...today, attention: [card as never] };
  const zh = await render('', { '/views/today': data });
  assert.match(zh, /存成草稿/);
  const en = await render('', { '/views/today': data }, 'en');
  assert.match(en, /saved as a draft — you post it/);
  assert.match(en, /The platform says: &quot;Saved to drafts&quot;/);
});
