// E54 on the Worker without a browser: cover crop math and normalization fallback, platform-message capture rules, the
// selector registry, and the job runner's draft-mode and cover handling.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { coverCrop, normalizeCover, normalizedCoverPath } from '../../apps/connector-desktop/src/drivers/cover-image.ts';
import { toBlocker } from '../../apps/connector-desktop/src/drivers/detect.ts';
import { blockerMessage } from '../../apps/connector-desktop/src/drivers/messages.ts';
import { capturePlatformMessage, cleanPlatformText, clipPlatformText, combinePlatformTexts } from '../../apps/connector-desktop/src/drivers/platform-message.ts';
import { defaultSelectors, REQUIRED_E54, SelectorTableError, validateSelectorTable } from '../../apps/connector-desktop/src/drivers/selectors.ts';
import { newDraftSeen } from '../../apps/connector-desktop/src/drivers/tiktok-studio.ts';
import type { DriverContext, ImageCrop } from '../../apps/connector-desktop/src/drivers/types.ts';
import bundled from '../../apps/connector-desktop/src/drivers/selectors.json' with { type: 'json' };
import { FakeCdpPage } from './fakes/fake-cdp-page.ts';
import { MIN, ScriptedDriver, T0, runnerHarness } from './fakes/runner-harness.ts';

const iso = (ms: number) => new Date(ms).toISOString();

// ---------- Cover crop math and normalization ----------

test('coverCrop: the largest centred 9:16 rectangle, drawn at 1080 × 1920 with one uniform scale (never stretched)', () => {
  const ratio = (crop: ImageCrop) => crop.sw / crop.sh;
  // Too wide (4:3 landscape): the sides are cut.
  assert.deepEqual(coverCrop(4000, 3000), { sx: 1156, sy: 0, sw: 1688, sh: 3000, out_width: 1080, out_height: 1920 });
  // Too tall: top and bottom are cut.
  assert.deepEqual(coverCrop(1000, 3000), { sx: 0, sy: 611, sw: 1000, sh: 1778, out_width: 1080, out_height: 1920 });
  // Already 9:16 (any size): the whole image.
  assert.deepEqual(coverCrop(1080, 1920), { sx: 0, sy: 0, sw: 1080, sh: 1920, out_width: 1080, out_height: 1920 });
  assert.deepEqual(coverCrop(720, 1280), { sx: 0, sy: 0, sw: 720, sh: 1280, out_width: 1080, out_height: 1920 });
  // A square: centred.
  assert.deepEqual(coverCrop(1600, 1600), { sx: 350, sy: 0, sw: 900, sh: 1600, out_width: 1080, out_height: 1920 });
  for (const [w, h] of [[4000, 3000], [1000, 3000], [1600, 1600], [1201, 1599], [3, 7]]) {
    const crop = coverCrop(w, h);
    assert.ok(Math.abs(ratio(crop) - 9 / 16) < 0.01 || crop.sw < 16, `${w}x${h}`);
    assert.ok(crop.sx >= 0 && crop.sy >= 0 && crop.sx + crop.sw <= w && crop.sy + crop.sh <= h, `${w}x${h} inside the image`);
    assert.ok(Number.isInteger(crop.sx) && Number.isInteger(crop.sy) && Number.isInteger(crop.sw) && Number.isInteger(crop.sh));
  }
  assert.deepEqual(coverCrop(1, 1), { sx: 0, sy: 0, sw: 1, sh: 1, out_width: 1080, out_height: 1920 });
  assert.throws(() => coverCrop(0, 100), RangeError);
  assert.throws(() => coverCrop(Number.NaN, 100), RangeError);
});

test('normalizeCover: writes the JPEG next to the original; any failure keeps the original image', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ss-cover-'));
  try {
    const original = join(dir, '0-cover.png');
    writeFileSync(original, Buffer.from('not really a png'));
    let seen: ImageCrop | undefined;
    const ok = await normalizeCover({ transcodeImage: async (_bytes, plan, quality) => {
      seen = plan({ width: 1200, height: 1600 });
      assert.equal(quality, 0.9);
      return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    } }, original);
    assert.equal(ok.ok, true);
    assert.equal(ok.path, normalizedCoverPath(original));
    assert.match(ok.path, /0-cover\.cover-1080x1920\.jpg$/);
    assert.deepEqual(seen, { sx: 150, sy: 0, sw: 900, sh: 1600, out_width: 1080, out_height: 1920 });
    assert.deepEqual([...readFileSync(ok.path).subarray(0, 3)], [0xff, 0xd8, 0xff]);
    // No transcoder (e.g. a page without it), a decode error, or something that is not a JPEG: the original is used.
    assert.deepEqual(await normalizeCover({}, original), { ok: false, path: original, reason: 'transcode_unavailable' });
    const failed = await normalizeCover({ transcodeImage: async () => { throw new Error('The source image could not be decoded.'); } }, original);
    assert.deepEqual([failed.ok, failed.path], [false, original]);
    const png = await normalizeCover({ transcodeImage: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47]) }, original);
    assert.deepEqual(png, { ok: false, path: original, reason: 'not_jpeg' });
    assert.deepEqual(await normalizeCover({ transcodeImage: async () => Buffer.alloc(0) }, join(dir, 'missing.png')), { ok: false, path: join(dir, 'missing.png'), reason: 'unreadable' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------- The platform's own message ----------

test('platform text: trimmed, control characters and invisible marks removed, at most 300 characters', () => {
  assert.equal(cleanPlatformText('  Something\u0007 went​ wrong\n\n '), 'Something went wrong');
  const long = clipPlatformText('é'.repeat(400));
  assert.equal([...long].length, 300);
  assert.ok(long.endsWith('…'));
  assert.equal(clipPlatformText('short'), 'short');
});

test('combinePlatformTexts: the most specific text wins, duplicates go, our own caption is never the platform\'s', () => {
  assert.equal(combinePlatformTexts(['Edit cover Upload cover Image too small. Try again Confirm Cancel', 'Image too small. Try again']), 'Image too small. Try again');
  assert.equal(combinePlatformTexts(['Saved to drafts', 'Saved to drafts']), 'Saved to drafts');
  assert.equal(combinePlatformTexts(['Upload failed', 'Network error']), 'Upload failed / Network error');
  assert.equal(combinePlatformTexts(['New lure test 🎣 #fishing — Cancel / Discard'], ['New lure test 🎣 #fishing']), undefined);
  assert.equal(combinePlatformTexts(['', '   ']), undefined);
});

function messageContext(page: FakeCdpPage, extra: Partial<DriverContext> = {}): DriverContext {
  return {
    page, platformUrl: path => `http://127.0.0.1:1/tiktok${path}`, expectedIdentity: '7234567890123456789', signal: new AbortController().signal,
    evidence: async () => 'f'.repeat(64), log: () => {}, now: () => Date.now(), sleep: async () => {}, selectors: defaultSelectors(), mediaPaths: [],
    blockerPollMs: 10, trace: [], messages: { machine: 'Win-C', channel: 'TikTok @lurelab', deadline: '09:30' }, provider: 'tiktok', ...extra,
  };
}

test('capturePlatformMessage reads only visible, on-screen overlays and the failed field\'s validation — never the page body', async () => {
  const page = new FakeCdpPage();
  const viewport = new Set<number>();
  Object.assign(page, { inViewport: async (node: { backendNodeId: number }) => viewport.has(node.backendNodeId) });
  page.body = 'TikTok Studio Home Posts Analytics Comments — static navigation that must never match';
  const alert = page.add({ css: ['[role="alert"]'], text: 'Video upload failed. Try again.' });
  viewport.add(alert.id);
  page.add({ css: ['[role="alert"]'], text: 'HIDDEN', visible: false });
  page.add({ css: ['[role="alert"]'], text: 'OFF-SCREEN' });   // rendered, but not in the viewport
  const field = page.add({ css: ['div[contenteditable="true"][role="combobox"]'], attrs: { 'aria-describedby': 'caption-hint caption-error' } });
  viewport.add(field.id);
  const error = page.add({ css: ['[id="caption-error"]'], text: 'Caption has unsupported characters' });
  viewport.add(error.id);
  const ctx = messageContext(page);
  assert.equal(await capturePlatformMessage(ctx, 'tiktok'), 'Video upload failed. Try again.');
  assert.equal(await capturePlatformMessage(ctx, 'tiktok', { field: 'tt.caption' }), 'Video upload failed. Try again. / Caption has unsupported characters');
  // toBlocker captures it; an explicit platform answer wins; capture:false skips it.
  const blocker = await toBlocker(ctx, 'caption_rejected', 'before_submit', { field: 'tt.caption' });
  assert.match(blocker.platform_message ?? '', /unsupported characters/);
  assert.equal((await toBlocker(ctx, 'platform_error', 'after_submit', { platform_message: ' Permission Denied ' })).platform_message, 'Permission Denied');
  assert.equal((await toBlocker(ctx, 'owner_click_required', 'before_submit', { capture: false })).platform_message, undefined);
  // Nothing visible: no message, and the blocker is still made.
  const quiet = messageContext(new FakeCdpPage());
  assert.equal((await toBlocker(quiet, 'login_expired', 'prepare')).platform_message, undefined);
  // Without a provider (older callers) nothing is captured.
  assert.equal((await toBlocker(messageContext(page, { provider: undefined }), 'captcha', 'prepare')).platform_message, undefined);
});

test('the owner sentence for the new codes names the machine and the account; upload_rejected quotes the platform', () => {
  const context = { machine: 'Win-C', channel: 'TikTok @lurelab', deadline: '09:30' };
  for (const code of ['draft_unconfirmed', 'draft_failed', 'cover_failed'] as const) {
    const text = blockerMessage(code, context, code === 'cover_failed' ? 'before_submit' : 'after_submit');
    assert.match(text, /TikTok @lurelab/, code);
    assert.doesNotMatch(text, /\{/, code);
  }
  assert.match(blockerMessage('draft_unconfirmed', context, 'after_submit'), /不會再存一次/);
  assert.match(blockerMessage('cover_failed', context, 'before_submit'), /不用封面繼續/);
  assert.match(blockerMessage('upload_rejected', { ...context, platform_message: 'Video too long' }), /「Video too long」/);
});

// ---------- Selector registry ----------

test('selectors: the new steps are in the bundled table, and a downloaded table without them is refused', () => {
  const table = defaultSelectors();
  for (const provider of ['x', 'tiktok'] as const) {
    for (const step of REQUIRED_E54[provider].steps) assert.ok(table[provider].steps[step], step);
    for (const key of REQUIRED_E54[provider].patterns) assert.ok(table[provider].patterns[key], key);
  }
  assert.ok(/Saved to drafts/i.test(table.tiktok.patterns.draft_saved_text));
  const missing = structuredClone(bundled) as { tiktok: { steps: Record<string, unknown> } };
  delete missing.tiktok.steps['tt.save_draft'];
  assert.throws(() => validateSelectorTable(missing), (error: unknown) => error instanceof SelectorTableError && /tt\.save_draft/.test(error.message));
});

test('newDraftSeen: only a new matching row counts (an older draft with the same caption does not)', () => {
  const before = { total: 2, texts: ['New lure test 🎣 #fishing', 'Other'] };
  assert.equal(newDraftSeen(before, { total: 2, texts: before.texts }, 'New lure test'), false);
  assert.equal(newDraftSeen(before, { total: 3, texts: ['New lure test 🎣 #fishing', ...before.texts] }, 'New lure test'), true);
  assert.equal(newDraftSeen(before, { total: 3, texts: ['Something else', ...before.texts] }, 'New lure test'), false);
  assert.equal(newDraftSeen(before, { total: 3, texts: ['', ...before.texts] }, ''), true, 'without a caption: one more row');
});

// ---------- Job runner ----------

test('runner, draft mode: Save draft behind onBeforeClick, draft_saved reported as a fact, never read back, no retry', async () => {
  const driver = new ScriptedDriver();
  driver.publishImpl = async (ctx, _job, opts) => {
    assert.equal(opts.mode, 'draft');
    if (!await opts.onBeforeClick()) return { kind: 'aborted' };
    return { kind: 'draft_saved', signal: 'toast', cover: 'none', platform_message: 'Saved to drafts', evidence_sha256: [await ctx.evidence('draft_saved')] };
  };
  const h = runnerHarness({ driver });
  try {
    const job = h.job({ not_before: iso(T0 + 60_000), not_after: iso(T0 + 31 * MIN) });
    h.setGo([], { go: true, mode: 'draft', server_time: iso(T0) });
    h.synced();
    h.runner.start();
    h.runner.addClaimed([job]);
    await h.time.advance(3 * MIN);
    assert.deepEqual(h.events_(job.job_id).slice(-3), ['started', 'submitting', 'draft_saved']);
    const saved = h.reports(job.job_id).at(-1)!.data;
    assert.deepEqual(saved.event === 'draft_saved' && [saved.signal, saved.cover, saved.platform_message], ['toast', 'none', 'Saved to drafts']);
    assert.equal(h.reports(job.job_id).find(report => report.event === 'started')?.data.event === 'started' &&
      (h.reports(job.job_id).find(report => report.event === 'started')!.data as { mode: string }).mode, 'draft');
    assert.equal(h.store.get(job.job_id)?.state, 'done');
    assert.ok(!driver.calls.includes('readBack'));
    assert.match(h.alerts.at(-1)?.title ?? '', /已存成草稿/);
    await h.time.advance(30 * MIN);
    assert.equal(driver.calls.filter(call => call.startsWith('publish')).length, 1, 'never retried');
  } finally { await h.cleanup(); }
});

test('runner, draft mode: a restart after the Save draft click is never read back as a post nor saved again → draft_unconfirmed', async () => {
  const driver = new ScriptedDriver();
  const h = runnerHarness({ driver });
  try {
    const job = h.job({ not_before: iso(T0 + 60_000), not_after: iso(T0 + 31 * MIN) });
    h.synced();
    h.runner.start();
    h.runner.addClaimed([job]);
    await h.time.advance(1000);
    // As if the process died right after `submitting` was written in draft mode.
    h.store.update(job.job_id, value => { value.state = 'submitting'; value.run_mode = 'draft'; value.submitting_at = iso(T0); });
    await h.runner.stop();
    const again = h.make();
    again.start();
    await h.time.advance(1000);
    await again.idle();
    const last = h.reports(job.job_id).at(-1)!.data;
    assert.deepEqual(last.event === 'blocked' && [last.blocker.code, last.blocker.phase], ['draft_unconfirmed', 'after_submit']);
    assert.ok(!driver.calls.includes('readBack'));
    assert.ok(!driver.calls.some(call => call.startsWith('publish')));
    await again.stop();
  } finally { await h.cleanup(); }
});

test('runner: the platform message travels with a blocker; the cover path and the owner\'s skip reach the driver', async () => {
  const driver = new ScriptedDriver();
  let coverSeen: { path: string | null | undefined; skip: boolean | undefined } | undefined;
  driver.publishImpl = async ctx => {
    coverSeen = { path: ctx.coverPath, skip: ctx.skipCover };
    return { kind: 'blocked', blocker: { code: 'cover_failed', phase: 'before_submit', message: '', step: 'tt.cover_preview', platform_message: ` Image too small ${'!'.repeat(400)}` } };
  };
  const h = runnerHarness({ driver });
  try {
    const coverFile = join(h.root, 'cover.png');
    writeFileSync(coverFile, 'png');
    h.media.ensureAll = async () => ({ 'file-1': h.clip.path, 'file-cover': coverFile });
    const job = h.job({ not_before: iso(T0 + 60_000), not_after: iso(T0 + 31 * MIN) }, {
      cover: { file_id: 'file-cover', sha256: 'd'.repeat(64), bytes: 3, mime: 'image/png', filename: 'cover.png', kind: 'image', duration_ms: null, width: 1200, height: 1600 },
    });
    h.synced();
    h.runner.start();
    h.runner.addClaimed([job]);
    await h.time.advance(3 * MIN);
    assert.match(String(coverSeen?.path), /staging.*cover\.png$/);
    assert.equal(coverSeen?.skip, false);
    const blocked = h.reports(job.job_id).find(report => report.event === 'blocked')!.data;
    assert.equal(blocked.event === 'blocked' && blocked.blocker.code, 'cover_failed');
    const text = blocked.event === 'blocked' ? blocked.blocker.platform_message ?? '' : '';
    assert.ok(text.startsWith('Image too small'));
    assert.equal([...text].length, 300);
    // The owner resumes without the cover: the hub's heartbeat carries skip_cover and a larger resume token.
    h.store.update(job.job_id, value => { value.sync = { ...value.sync, resume_token: 1, skip_cover: true }; });
    driver.publishImpl = async ctx => { coverSeen = { path: ctx.coverPath, skip: ctx.skipCover }; return { kind: 'aborted' }; };
    h.runner.synced();
    await h.time.advance(2 * MIN);
    assert.equal(coverSeen?.skip, true);
  } finally { await h.cleanup(); }
});
