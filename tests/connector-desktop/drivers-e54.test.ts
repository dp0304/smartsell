// E54 drivers on the fixture pages: the platform's own visible message, draft mode (Save draft, never Post) and the TikTok
// cover, over the CDP pipe and over the SmartSell extension in a stand-in for the owner's Chrome (Playwright Chromium).
// Fixture pages only: nothing here opens a real platform or the owner's real Chrome.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { TikTokDriver } from '../../apps/connector-desktop/src/drivers/tiktok.ts';
import type { CdpPage, DriverBlocker, DriverContext, PublishOptions } from '../../apps/connector-desktop/src/drivers/types.ts';
import { XDriver } from '../../apps/connector-desktop/src/drivers/x.ts';
import { normalizedCoverPath } from '../../apps/connector-desktop/src/drivers/cover-image.ts';
import type { ProfileLease } from '../../apps/connector-desktop/src/runtime/profiles.ts';
import { startPlatformFixtures, type PlatformFixtures, type Scenario } from '../fixtures/platforms/server.ts';
import { chromePathSync, ChromeHarness, makeClip, publishJob, type Transport } from './fakes/driver-harness.ts';
import { ownChromeUnavailable } from './own-chrome-browser.ts';

const executable = chromePathSync();
const skipFor: Record<Transport, string | false> = {
  pipe: executable ? false : 'No Chrome for the pipe transport (set SMARTSELL_CHROME_PATH to Playwright Chromium)',
  own_chrome: ownChromeUnavailable() ?? false,
};

/** A solid-colour RGB PNG of the given size (no image library). */
export function makePng(path: string, width: number, height: number) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (bytes: Buffer) => { let c = 0xffffffff; for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, 'ascii');
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, tail]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) { row[1 + x * 3] = 200; row[2 + x * 3] = 80; row[3 + x * 3] = 30; }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const bytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  writeFileSync(path, bytes);
  return { path, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
}

function opts(overrides: Partial<PublishOptions> = {}) {
  const state = { clicks: 0, ownerWaits: [] as DriverBlocker[] };
  const value: PublishOptions = {
    dryRun: false, mode: 'auto', revoked: () => false, ownerWaitUntil: Date.now() + 60_000,
    onBeforeClick: async () => { state.clicks += 1; return true; }, onOwnerWait: async blocker => { state.ownerWaits.push(blocker); }, ...overrides,
  };
  return Object.assign(value, { state });
}

const DECOYS = /HIDDEN-ALERT|OFFSCREEN-ALERT|TikTok Studio|Allow users to/;

for (const transport of ['pipe', 'own_chrome'] as const) {
  describe(`E54 drivers on fixture pages (${transport})`, { skip: skipFor[transport], concurrency: false }, () => {
    let fixtures: PlatformFixtures;
    let harness: ChromeHarness;
    let ttLease: ProfileLease;
    let xLease: ProfileLease;
    let clip: ReturnType<typeof makeClip>;
    let cover: ReturnType<typeof makePng>;
    const tiktok = new TikTokDriver();
    const x = new XDriver();

    before(async () => {
      fixtures = await startPlatformFixtures({ uploadMs: 600, xProcessingMs: 600 });
      harness = await ChromeHarness.create(transport, fixtures, executable);
      clip = makeClip(harness.dir);
      cover = makePng(join(harness.dir, 'cover.png'), 1200, 1600);
      ttLease = await harness.profiles.acquire('ch-bbbbbbbbbbbb');
      xLease = await harness.profiles.acquire('ch-aaaaaaaaaaaa');
    });
    after(async () => { ttLease?.release(); xLease?.release(); await harness?.close(); await fixtures?.close(); });

    async function fresh(provider: 'x' | 'tiktok', scenario: Scenario, extra: Partial<DriverContext> = {}) {
      fixtures.reset();
      fixtures.setScenario(provider, scenario);
      const lease = provider === 'x' ? xLease : ttLease;
      await lease.page.goto('about:blank');
      const ctx = harness.context(provider, lease.page as CdpPage, provider === 'x' ? 'fixture_x' : '7234567890123456789', [clip.path],
        { readyTimeoutMs: 8000, provider, ownText: ['New lure test 🎣 #fishing #lure'], ...extra }) as DriverContext;
      return { ctx, job: publishJob(provider, clip) };
    }
    const posts = (provider: 'x' | 'tiktok') => fixtures.posts().filter(post => post.platform === provider);
    const clickedSave = () => fixtures.events().filter(event => event.event === 'save_draft_clicked').length;

    // ---------- Draft mode ----------

    test('draft_ok: fills everything, clicks Save draft once (after onBeforeClick), never Post; confirmed by the toast', async () => {
      const { ctx, job } = await fresh('tiktok', 'draft_ok');
      assert.equal((await tiktok.prepare(ctx, job)).ok, true);
      const o = opts({ mode: 'draft' });
      const outcome = await tiktok.publish(ctx, job, o);
      assert.equal(outcome.kind, 'draft_saved', JSON.stringify(outcome));
      assert.deepEqual(outcome.kind === 'draft_saved' && [outcome.signal, outcome.cover, outcome.platform_message], ['toast', 'none', 'Saved to drafts']);
      assert.equal(o.state.clicks, 1, 'one Save draft click, behind onBeforeClick');
      assert.equal(clickedSave(), 1);
      assert.equal(posts('tiktok').length, 0, 'nothing was posted');
      assert.ok(!fixtures.events().some(event => event.event === 'post_clicked'), 'Post was never clicked');
      const [draft] = fixtures.drafts();
      assert.equal(draft?.text.trim(), 'New lure test 🎣 #fishing #lure');
      assert.equal(draft?.options?.privacy_level, 'SELF_ONLY', 'settings were filled exactly as for posting');
    });

    test('draft_list_only: no toast, but one more matching row in the drafts list than before → saved (drafts_list)', async () => {
      const { ctx, job } = await fresh('tiktok', 'draft_list_only');
      const outcome = await tiktok.publish(ctx, job, opts({ mode: 'draft' }));
      assert.equal(outcome.kind === 'draft_saved' && outcome.signal, 'drafts_list', JSON.stringify(outcome));
      assert.equal(fixtures.drafts().length, 1);
    });

    test('draft_no_signal and draft_redirect: no signal → draft_unconfirmed after the click; the redirect is not a signal', async () => {
      for (const scenario of ['draft_no_signal', 'draft_redirect'] as const) {
        const { ctx, job } = await fresh('tiktok', scenario);
        const o = opts({ mode: 'draft' });
        const outcome = await tiktok.publish(ctx, job, o);
        assert.equal(outcome.kind, 'blocked', `${scenario}: ${JSON.stringify(outcome)}`);
        assert.deepEqual(outcome.kind === 'blocked' && [outcome.blocker.code, outcome.blocker.phase], ['draft_unconfirmed', 'after_submit'], scenario);
        assert.match(outcome.kind === 'blocked' ? outcome.blocker.message : '', /不會再存一次/);
        assert.deepEqual([o.state.clicks, clickedSave(), posts('tiktok').length, fixtures.drafts().length], [1, 1, 0, 0], `${scenario}: one click, no retry`);
      }
    });

    test('draft_error: TikTok\'s failure toast → draft_failed (after the click, never retried) with the platform\'s own text', async () => {
      const { ctx, job } = await fresh('tiktok', 'draft_error');
      const o = opts({ mode: 'draft' });
      const outcome = await tiktok.publish(ctx, job, o);
      assert.equal(outcome.kind === 'blocked' && outcome.blocker.code, 'draft_failed', JSON.stringify(outcome));
      assert.equal(outcome.kind === 'blocked' && outcome.blocker.platform_message, "Couldn't save draft. Try again later.");
      assert.deepEqual([o.state.clicks, clickedSave()], [1, 1]);
    });

    test('a refused onBeforeClick in draft mode: no Save draft click, the form is discarded', async () => {
      const { ctx, job } = await fresh('tiktok', 'draft_ok');
      const outcome = await tiktok.publish(ctx, job, opts({ mode: 'draft', onBeforeClick: async () => false }));
      assert.equal(outcome.kind, 'aborted');
      assert.deepEqual([clickedSave(), fixtures.drafts().length], [0, 0]);
    });

    test('X never clicks Post in a mode other than auto (draft is not offered for X; the Worker treats it like assist)', async () => {
      const { ctx, job } = await fresh('x', 'ok');
      const o = opts({ mode: 'draft', ownerWaitUntil: Date.now() + 3000 });
      const outcome = await x.publish(ctx, job, o);
      assert.equal(outcome.kind === 'blocked' && outcome.blocker.code, 'owner_click_required', JSON.stringify(outcome));
      assert.deepEqual([o.state.clicks, posts('x').length], [0, 0]);
    });

    // ---------- The cover ----------

    test('cover: normalized to a 1080 × 1920 JPEG (centre crop), uploaded in the cover editor and read back before Post', async () => {
      const { ctx, job } = await fresh('tiktok', 'ok', { coverPath: cover.path });
      const o = opts();
      const outcome = await tiktok.publish(ctx, job, o);
      assert.equal(outcome.kind, 'submitted', JSON.stringify(outcome));
      const [post] = posts('tiktok');
      assert.deepEqual([post?.options?.cover_type, post?.options?.cover_width, post?.options?.cover_height], ['image/jpeg', 1080, 1920]);
      assert.ok(existsSync(normalizedCoverPath(cover.path)));
      assert.notEqual(post?.options?.cover_sha256, cover.sha256, 'the normalized copy was uploaded, not the original');
    });

    test('cover in draft mode: the draft carries the cover; the outcome says so', async () => {
      const { ctx, job } = await fresh('tiktok', 'draft_ok', { coverPath: cover.path });
      const outcome = await tiktok.publish(ctx, job, opts({ mode: 'draft' }));
      assert.equal(outcome.kind === 'draft_saved' && outcome.cover, 'set', JSON.stringify(outcome));
      assert.equal(fixtures.drafts()[0]?.options?.cover_height, 1920);
    });

    test('cover_error: stops before Post with cover_failed and the editor\'s own message; nothing posted', async () => {
      const { ctx, job } = await fresh('tiktok', 'cover_error', { coverPath: cover.path });
      const o = opts();
      const outcome = await tiktok.publish(ctx, job, o);
      assert.equal(outcome.kind === 'blocked' && outcome.blocker.code, 'cover_failed', JSON.stringify(outcome));
      const blocker = (outcome as { blocker: DriverBlocker }).blocker;
      assert.equal(blocker.phase, 'before_submit');
      assert.equal(blocker.platform_message, 'Image too small. Upload an image of at least 720 x 1280.', 'the alert, not the whole dialog');
      assert.deepEqual([o.state.clicks, posts('tiktok').length], [0, 0]);
    });

    test('skipCover (the owner resumed without it): posts without touching the cover editor', async () => {
      const { ctx, job } = await fresh('tiktok', 'cover_error', { coverPath: cover.path, skipCover: true });
      const outcome = await tiktok.publish(ctx, job, opts());
      assert.equal(outcome.kind, 'submitted', JSON.stringify(outcome));
      assert.equal(posts('tiktok')[0]?.options?.cover_sha256, null);
    });

    // ---------- The platform's own message ----------

    test('caption refused: the inline validation next to the field is captured; hidden, off-screen and navigation text are not', async () => {
      const { ctx, job } = await fresh('tiktok', 'text_rejected');
      const outcome = await tiktok.publish(ctx, job, opts({ dryRun: true }));
      assert.equal(outcome.kind === 'blocked' && outcome.blocker.code, 'caption_rejected', JSON.stringify(outcome));
      const text = (outcome as { blocker: DriverBlocker }).blocker.platform_message ?? '';
      assert.match(text, /Couldn't add text/);
      assert.doesNotMatch(text, DECOYS);
      assert.ok([...text].length <= 300);
    });

    test('TikTok refuses Post: the after-submit blocker carries TikTok\'s answer; no decoy text', async () => {
      const { ctx, job } = await fresh('tiktok', 'post_error_not_created');
      const outcome = await tiktok.publish(ctx, job, opts());
      assert.equal(outcome.kind === 'blocked' && outcome.blocker.phase, 'after_submit', JSON.stringify(outcome));
      const text = (outcome as { blocker: DriverBlocker }).blocker.platform_message ?? '';
      assert.ok(text.length > 0);
      assert.doesNotMatch(text, DECOYS);
    });

    test('X refuses CreateTweet: the blocker carries X\'s own error text', async () => {
      const { ctx, job } = await fresh('x', 'post_error_not_created');
      const outcome = await x.publish(ctx, job, opts());
      assert.equal(outcome.kind === 'blocked' && outcome.blocker.platform_message, 'Something went wrong. Try sending your post again in a minute.', JSON.stringify(outcome));
    });
  });
}
