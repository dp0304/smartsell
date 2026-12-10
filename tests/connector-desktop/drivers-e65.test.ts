// E65 text-only X posts on the fixture X page over the CDP pipe (Playwright Chromium). Fixture pages only: nothing here
// opens a real platform or the owner's real Chrome.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { CdpPage, DriverBlocker, DriverContext, PublishOptions } from '../../apps/connector-desktop/src/drivers/types.ts';
import { XDriver } from '../../apps/connector-desktop/src/drivers/x.ts';
import type { ProfileLease } from '../../apps/connector-desktop/src/runtime/profiles.ts';
import { startPlatformFixtures, type PlatformFixtures } from '../fixtures/platforms/server.ts';
import { chromePathSync, ChromeHarness, makeClip, publishJob } from './fakes/driver-harness.ts';

const executable = chromePathSync();

function opts(): PublishOptions & { state: { clicks: number } } {
  const state = { clicks: 0 };
  const value: PublishOptions = {
    dryRun: false, mode: 'auto', revoked: () => false, ownerWaitUntil: Date.now() + 60_000,
    onBeforeClick: async () => { state.clicks += 1; return true; }, onOwnerWait: async (_blocker: DriverBlocker) => {},
  };
  return Object.assign(value, { state });
}

describe('E65 text-only X post (pipe)', { skip: executable ? false : 'No Chrome (set SMARTSELL_CHROME_PATH to Playwright Chromium)', concurrency: false }, () => {
  let fixtures: PlatformFixtures;
  let harness: ChromeHarness;
  let lease: ProfileLease;
  let clip: ReturnType<typeof makeClip>;
  const x = new XDriver();

  before(async () => {
    fixtures = await startPlatformFixtures({ uploadMs: 300, xProcessingMs: 300 });
    harness = await ChromeHarness.create('pipe', fixtures, executable);
    clip = makeClip(harness.dir);
    lease = await harness.profiles.acquire('ch-aaaaaaaaaaaa');
  });
  after(async () => { lease?.release(); await harness?.close(); await fixtures?.close(); });

  function fresh(text: string) {
    fixtures.reset();
    fixtures.setScenario('x', 'ok');
    const ctx = harness.context('x', lease.page as CdpPage, 'fixture_x', [], { readyTimeoutMs: 8000, provider: 'x', ownText: [text] }) as DriverContext;
    return { ctx, job: publishJob('x', clip, { media: [], caption: { text, title: null } }) };
  }

  test('no media: prepare passes, the text is typed, Post is clicked once and nothing is attached', async () => {
    await lease.page.goto('about:blank');
    const { ctx, job } = fresh('Just text from SmartSell');
    assert.equal((await x.prepare(ctx, job)).ok, true);
    const o = opts();
    const outcome = await x.publish(ctx, job, o);
    assert.equal(outcome.kind, 'submitted', JSON.stringify(outcome));
    const posts = fixtures.posts().filter(post => post.platform === 'x' && post.text.trim() === 'Just text from SmartSell');
    assert.equal(posts.length, 1);
    assert.equal(posts[0]!.media_sha256, null, 'no media was attached');
    assert.equal(o.state.clicks, 1);
  });

  test('no media and no text: refused in prepare (caption_rejected), nothing posted', async () => {
    await lease.page.goto('about:blank');
    const { ctx, job } = fresh('');
    const before = fixtures.posts().length;
    const prepared = await x.prepare(ctx, job);
    assert.equal(!prepared.ok && prepared.blocker.code, 'caption_rejected');
    assert.equal(fixtures.posts().length, before, 'nothing posted');
  });
});
