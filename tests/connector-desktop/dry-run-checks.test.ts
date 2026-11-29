// E51: what a dry run records for pnpm live-check — the caption read back from the composer and the check after the draft
// is discarded — on a scripted page. Never a Post click.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { confirmDiscarded, dryRunBlocker, noteCaption } from '../../apps/connector-desktop/src/drivers/dry-run-checks.ts';
import { defaultSelectors } from '../../apps/connector-desktop/src/drivers/selectors.ts';
import type { DriverContext, PublishOptions } from '../../apps/connector-desktop/src/drivers/types.ts';
import { XDriver } from '../../apps/connector-desktop/src/drivers/x.ts';
import { FakeCdpPage } from './fakes/fake-cdp-page.ts';
import { publishJob } from './fakes/driver-harness.ts';

const table = defaultSelectors();
const css = (step: string) => table.x.steps[step].primary[0].css!;
const MARKER = 'SS-LIVE-20261129-153012-a1b2';

function context(page: FakeCdpPage, shots: string[] = []): DriverContext {
  return {
    page, platformUrl: path => `http://127.0.0.1:9/x${path}`, expectedIdentity: 'fixture_x', signal: new AbortController().signal,
    evidence: async label => { shots.push(label); return label.padEnd(64, '0').replace(/[^a-f0-9]/g, 'a'); }, log: () => {}, now: () => Date.now(),
    sleep: ms => new Promise(done => setTimeout(done, Math.min(ms, 20))), selectors: table, mediaPaths: ['/tmp/video.mp4'], blockerPollMs: 20, trace: [],
    diagnostics: {}, messages: { machine: 'Mac-B', channel: 'X @fixture_x', deadline: '09:30' },
  };
}

const dryRun = (): PublishOptions => ({ dryRun: true, mode: 'auto', revoked: () => false, ownerWaitUntil: Date.now() + 60_000,
  onBeforeClick: async () => { throw new Error('a dry run never asks to click'); } });

/** X composer: Escape opens the discard sheet; `discards` says whether its Discard button really clears the draft. */
function xPage(discards: boolean) {
  const page = new FakeCdpPage();
  page.url_ = 'http://127.0.0.1:9/x/compose/post';
  page.onGoto = url => { page.url_ = url; };
  const box = page.add({ css: [css('x.ready'), css('x.textbox')], role: 'textbox', name: 'Post text', text: '' });
  page.add({ css: [css('x.identity')], attrs: { href: '/fixture_x' } });
  page.onInsert = text => { box.text = (box.text ?? '') + text; page.body = `Home ${box.text}`; };
  page.add({ css: [css('x.file_input')], visible: false, onFiles: () => {
    page.add({ css: [css('x.attached')] });
    page.responses.push({ url: 'https://upload.x.com/i/media/upload.json?command=STATUS', status: 200, body: JSON.stringify({ processing_info: { state: 'succeeded' } }), at: Date.now() });
  } });
  const post = page.add({ css: [css('x.post_button')], role: 'button', name: 'Post', attrs: { 'aria-disabled': 'false' } });
  page.onPress = key => {
    if (key !== 'Escape' || page.nodes.some(node => node.name === 'Discard')) return;
    page.add({ css: [css('x.discard')], role: 'button', name: 'Discard', onClick: () => {
      if (!discards) return;
      page.remove(node => node.css?.includes(css('x.attached')) ?? false);
      box.text = '';
      page.body = 'Home';
    } });
  };
  return { page, post };
}

test('E51: an X dry run reads the caption back and confirms the draft is gone after discarding; Post is never clicked', async () => {
  const { page, post } = xPage(true);
  const shots: string[] = [];
  const ctx = context(page, shots);
  const job = publishJob('x', { sha256: 'a'.repeat(64), bytes: 1000 }, { caption: { text: `${MARKER} 試跑`, title: null } });
  const outcome = await new XDriver().publish(ctx, job, dryRun());
  assert.equal(outcome.kind, 'dry_run_done');
  assert.equal(page.count('click', post.id), 0);
  assert.deepEqual(ctx.diagnostics!.caption, { expected: `${MARKER} 試跑`, readback: `${MARKER} 試跑`, matches: true });
  assert.equal(ctx.diagnostics!.discard!.confirmed, true);
  assert.equal(ctx.diagnostics!.discard!.marker_visible, false);
  assert.equal(ctx.diagnostics!.discard!.media_attached, false);
  assert.ok(ctx.diagnostics!.discard!.evidence_sha256);
  assert.deepEqual(ctx.trace.find(step => step.step === 'x.discarded')?.matched, 'primary');
  assert.deepEqual(shots, ['before_submit', 'after_discard']);
  // The dry run's own evidence stays the before_submit shot; the after-discard shot is named by the diagnostics.
  assert.equal(outcome.kind === 'dry_run_done' && outcome.evidence_sha256.length, 1);
});

test('E51: a discard that leaves the draft on the page is reported as not confirmed (trace step "none")', async () => {
  const { page, post } = xPage(false);
  const ctx = context(page);
  const job = publishJob('x', { sha256: 'a'.repeat(64), bytes: 1000 }, { caption: { text: `${MARKER} 試跑`, title: null } });
  const outcome = await new XDriver().publish(ctx, job, dryRun());
  assert.equal(outcome.kind, 'dry_run_done');
  assert.equal(page.count('click', post.id), 0);
  assert.deepEqual({ ...ctx.diagnostics!.discard, evidence_sha256: null }, { confirmed: false, marker_visible: true, media_attached: true, evidence_sha256: null });
  assert.equal(ctx.trace.find(step => step.step === 'x.discarded')?.matched, 'none');
});

test('E51: unreadable page text never counts as discarded; without a caption only the media is checked', async () => {
  const page = new FakeCdpPage();
  const ctx = context(page);
  page.body = '';
  await confirmDiscarded(ctx, 'x', { caption: MARKER, mediaStep: 'x.attached', timeoutMs: 100 });
  assert.equal(ctx.diagnostics!.discard!.confirmed, false);
  assert.equal(ctx.diagnostics!.discard!.marker_visible, null);
  const empty = context(page);
  await confirmDiscarded(empty, 'x', { caption: '', mediaStep: 'x.attached', timeoutMs: 100 });
  assert.equal(empty.diagnostics!.discard!.confirmed, true);
  assert.equal(empty.diagnostics!.discard!.marker_visible, false);
});

test('E51: a dry run\'s blocker text never tells the owner to click Post (the draft is already discarded)', () => {
  const messages = { machine: 'Mac-B', channel: 'X @fixture_x' };
  const rejected = dryRunBlocker({ code: 'caption_rejected', phase: 'before_submit', message: 'X @fixture_x 的文字框沒有接受程式輸入的文案。頁面已填好，請到 Mac-B 檢查後自己按發布。' }, messages);
  assert.match(rejected.message, /^試跑時 X @fixture_x .*草稿已捨棄，沒有發出。$/);
  assert.match(dryRunBlocker({ code: 'platform_error', phase: 'before_submit', message: '' }, messages).message, /停在 Mac-B，沒有發出/);
  const captcha = { code: 'captcha' as const, phase: 'before_submit' as const, message: '驗證碼' };
  assert.equal(dryRunBlocker(captcha, messages), captcha, 'other blockers keep their text');
});

test('E51: the caption note compares normalised text and clips what it keeps', () => {
  const ctx = context(new FakeCdpPage());
  noteCaption(ctx, `${MARKER}\n  試跑`, `${MARKER} 試跑`);
  assert.equal(ctx.diagnostics!.caption!.matches, true, 'line breaks and repeated spaces do not count');
  noteCaption(ctx, 'abc', 'ab');
  assert.equal(ctx.diagnostics!.caption!.matches, false);
  noteCaption(ctx, 'x'.repeat(1000), null);
  assert.deepEqual([ctx.diagnostics!.caption!.expected.length, ctx.diagnostics!.caption!.readback, ctx.diagnostics!.caption!.matches], [300, null, false]);
  const outside = { ...ctx, diagnostics: undefined };
  noteCaption(outside, 'abc', 'abc');
  assert.equal(outside.diagnostics, undefined, 'outside the job runner nothing is recorded');
});
