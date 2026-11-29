// E55: the post metrics drivers on the fixture post pages, in a stand-in for the owner's own Chrome (Playwright Chromium with
// the SmartSell extension; own-chrome-browser.ts). Only 127.0.0.1 fixture origins are reachable. A read must take the post's
// own counts only (never a reply's or another video's), never click, and stop on a sign-in or captcha wall.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { readPostMetrics, type MetricsRead } from '../../apps/connector-desktop/src/drivers/metrics.ts';
import type { CdpPage, DriverContext } from '../../apps/connector-desktop/src/drivers/types.ts';
import type { ReadMetricsPayload } from '../../apps/connector-desktop/src/runtime/contracts.ts';
import type { ProfileLease } from '../../apps/connector-desktop/src/runtime/profiles.ts';
import { startPlatformFixtures, type FixturePost, type PlatformFixtures } from '../fixtures/platforms/server.ts';
import { ChromeHarness } from './fakes/driver-harness.ts';
import { ownChromeUnavailable } from './own-chrome-browser.ts';

const skip = ownChromeUnavailable() ?? false;

function payload(provider: 'x' | 'tiktok', post: FixturePost): ReadMetricsPayload {
  return {
    schema: 'smartsell.worker.read_metrics.v1', provider,
    channel: provider === 'x'
      ? { social_account_id: 'acct-x', handle: 'fixture_x', display_name: 'Fixture X', profile_key: 'ch-aaaaaaaaaaaa', expected_identity: 'fixture_x' }
      : { social_account_id: 'acct-tt', handle: 'fixture_tt', display_name: 'Fixture TT', profile_key: 'ch-bbbbbbbbbbbb', expected_identity: '7234567890123456789' },
    post: { post_id: 'post-1', external_post_id: post.id, url: null }, slot: '1h',
  };
}

const counts = (read: MetricsRead) => read.kind === 'read' ? read.counts : read;

for (const provider of ['x', 'tiktok'] as const) {
  describe(`${provider} metrics on fixture post pages (own Chrome via the extension)`, { skip, concurrency: false }, () => {
    let fixtures: PlatformFixtures;
    let harness: ChromeHarness;
    let lease: ProfileLease;
    before(async () => {
      fixtures = await startPlatformFixtures();
      harness = await ChromeHarness.create('own_chrome', fixtures, undefined);
      lease = await harness.profiles.acquire(provider === 'x' ? 'ch-aaaaaaaaaaaa' : 'ch-bbbbbbbbbbbb');
    });
    after(async () => { lease?.release(); await harness?.close(); await fixtures?.close(); });

    async function read(post: FixturePost, extra: Partial<DriverContext> = {}) {
      await lease.page.goto('about:blank');
      const ctx = harness.context(provider, lease.page as CdpPage, provider === 'x' ? 'fixture_x' : '7234567890123456789', [], { readyTimeoutMs: 6000, ...extra }) as DriverContext;
      const loads = Object.values(fixtures.pageLoads()).reduce((sum, value) => sum + value, 0);
      const result = await readPostMetrics(ctx, payload(provider, post));
      return { result, ctx, loads: Object.values(fixtures.pageLoads()).reduce((sum, value) => sum + value, 0) - loads };
    }
    const seed = (metrics: FixturePost['metrics'], text = 'New lure test') => { fixtures.reset(); return fixtures.seedPost({ platform: provider, text, metrics }); };

    if (provider === 'x') {
      test('reads the post\'s own action bar (full numbers), never the reply under it, in one page load', async () => {
        const post = seed({ replies: 12, reposts: 3, likes: 1234, bookmarks: 6, views: 45678 });
        const { result, loads } = await read(post);
        assert.equal(result.kind, 'read', JSON.stringify(result));
        assert.deepEqual(counts(result), { replies: 12, reposts: 3, likes: 1234, bookmarks: 6, views: 45678 });
        assert.deepEqual(result.kind === 'read' && result.approximate, [], 'aria-labels carry exact numbers');
        assert.equal(result.kind === 'read' && result.matched, 'primary');
        assert.equal(loads, 1);
        assert.equal(fixtures.events().length, 0, 'nothing was clicked');
      });

      test('zh-Hant labels; a count X leaves out of the label is 0', async () => {
        const post = seed({ likes: 5, views: 120, locale: 'zh_hant' });
        const { result } = await read(post);
        assert.deepEqual(counts(result), { replies: 0, reposts: 0, likes: 5, bookmarks: 0, views: 120 });
      });

      test('without the action-bar label, each button\'s own label is read (fallback)', async () => {
        const post = seed({ replies: 2, likes: 15000, views: 30000, noGroupLabel: true });
        const { result } = await read(post);
        assert.deepEqual(counts(result), { replies: 2, reposts: 0, likes: 15000, bookmarks: 0, views: 30000 });
        assert.equal(result.kind === 'read' && result.matched, 'fallback');
      });

      test('a sign-in wall stops the read with login_expired, without a screenshot of the page (it shows replies); no retry', async () => {
        const post = seed({ likes: 1, views: 2 });
        fixtures.setPostWall('x', 'login');
        const shots = harness.evidence.length;
        const { result, loads } = await read(post);
        assert.equal(result.kind, 'blocked');
        assert.equal(result.kind === 'blocked' && result.blocker.code, 'login_expired');
        assert.deepEqual(result.kind === 'blocked' && result.blocker.evidence_sha256, []);
        assert.equal(harness.evidence.length, shots, 'no screenshot was taken');
        assert.match(result.kind === 'blocked' ? result.blocker.message : '', /登入/);
        assert.equal(loads, 1);
      });

      test('a captcha stops the read; it is never touched', async () => {
        const post = seed({ likes: 1, views: 2 });
        fixtures.setPostWall('x', 'captcha');
        const { result } = await read(post);
        assert.equal(result.kind === 'blocked' && result.blocker.code, 'captcha');
        assert.equal(fixtures.events().length, 0);
      });

      test("risk wording in someone's reply does not stop the read (only structural blockers count once the post is found)", async () => {
        const post = seed({ likes: 7, views: 70, replyText: 'lol your account is suspended. Something went wrong' });
        const { result } = await read(post);
        assert.equal(result.kind, 'read', JSON.stringify(result));
        assert.equal(result.kind === 'read' && result.counts.likes, 7);
      });

      test('a page without the post (error page) is unreadable, not zero', async () => {
        fixtures.reset();
        const ghost: FixturePost = { platform: 'x', id: '1999999999999999999', author: 'fixture_x', text: '', media_sha256: null, created_at: new Date().toISOString(), job_hint: null };
        const { result } = await read(ghost, { readyTimeoutMs: 2000 });
        assert.equal(result.kind, 'unreadable');
      });
    } else {
      test('reads likes, comments, saves and shares of this video, plays from the link to this same video only', async () => {
        const post = seed({ likes: 1234, comments: 45, saves: 12, shares: 3, plays: 34_000 });
        const { result, loads } = await read(post);
        assert.equal(result.kind, 'read', JSON.stringify(result));
        // 88.8K (another video) and 987 (a comment's likes) are on the page too; neither may be taken.
        assert.deepEqual(counts(result), { plays: 34_000, likes: 1234, comments: 45, shares: 3, saves: 12 });
        assert.deepEqual(result.kind === 'read' && result.approximate, ['plays']);
        assert.equal(loads, 1);
        assert.equal(fixtures.events().length, 0, 'nothing was clicked');
      });

      test('zh-Hant rounded counts; saves through the favourites button; no play count on the page is null', async () => {
        const post = seed({ likes: 56_000, comments: 1200, saves: 34_000, shares: 9, locale: 'zh_hant' });
        const { result } = await read(post);
        assert.deepEqual(counts(result), { plays: null, likes: 56_000, comments: 1200, shares: 9, saves: 34_000 });
        assert.deepEqual(result.kind === 'read' && [...result.approximate].sort(), ['likes', 'saves']);
        assert.equal(result.kind === 'read' && result.matched, 'fallback');
      });

      test('a sign-in dialog stops the read with login_expired', async () => {
        const post = seed({ likes: 1 });
        fixtures.setPostWall('tiktok', 'login');
        const { result, loads } = await read(post);
        assert.equal(result.kind === 'blocked' && result.blocker.code, 'login_expired', JSON.stringify(result));
        assert.equal(loads, 1);
      });

      test('a captcha stops the read', async () => {
        const post = seed({ likes: 1 });
        fixtures.setPostWall('tiktok', 'captcha');
        const { result } = await read(post);
        assert.equal(result.kind === 'blocked' && result.blocker.code, 'captcha');
        assert.deepEqual(result.kind === 'blocked' && result.blocker.evidence_sha256, []);
      });

      test("risk wording in someone's comment does not stop the read", async () => {
        const post = seed({ likes: 3, comments: 1, saves: 0, shares: 0, replyText: 'Too many attempts? Permission Denied lol' });
        const { result } = await read(post);
        assert.equal(result.kind, 'read', JSON.stringify(result));
      });

      test('a removed video is unavailable', async () => {
        fixtures.reset();
        const ghost: FixturePost = { platform: 'tiktok', id: '7299999999999999999', author: 'fixture_tt', text: '', media_sha256: null, created_at: new Date().toISOString(), job_hint: null };
        const { result } = await read(ghost);
        assert.equal(result.kind, 'unavailable');
      });
    }
  });
}
