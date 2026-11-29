// E51 end to end: `pnpm live-check` (scripts/live-check.mts, run as its own process like the owner runs it) against the
// fixture platforms, each machine working in the stand-in for the owner's Chrome (Playwright Chromium + the SmartSell
// extension). Checks the report files and the exit codes: every channel passing (0), a failing and a skipped channel (1),
// and setup errors or nothing checkable (2). Nothing is ever posted: the fixtures record no post in any run.
import './playwright-chrome.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { LiveCheckReport } from '../../scripts/live-check-report.mts';
import { ownChromeUnavailable } from '../connector-desktop/own-chrome-browser.ts';
import { stackUnavailable, startStack, until, type Stack } from './stack.ts';
import { repoRoot } from './video.ts';

const script = join(repoRoot, 'scripts/live-check.mts');

describe('E51 pnpm live-check: a dry run per real account, evidence in live-check/<runId>/, never a post', { skip: stackUnavailable ?? ownChromeUnavailable() ?? false, concurrency: false, timeout: 20 * 60_000 }, () => {
  let stack: Stack;
  let work: string;
  let passwordFile: string;
  before(async () => {
    stack = await startStack({ name: 'live-check', ownChrome: true, clip: false });
    work = mkdtempSync(join(tmpdir(), 'ss-live-check-'));
    passwordFile = join(work, 'password');
    writeFileSync(passwordFile, `${stack.owner.password}\n`, { mode: 0o600 });
  });
  after(async () => {
    await stack?.close();
    if (work && process.env.SMARTSELL_E2E_KEEP !== '1') rmSync(work, { recursive: true, force: true });
  });

  /** Runs the CLI as the owner would; returns its exit code, output and the report it wrote. */
  async function liveCheck(args: string[], options: { password?: string } = {}) {
    const out = mkdtempSync(join(work, 'out-'));
    let file = passwordFile;
    if (options.password !== undefined) { file = join(work, `password-${Date.now()}`); writeFileSync(file, options.password, { mode: 0o600 }); }
    const child = spawn(process.execPath, ['--import', 'tsx', script, '--hub', stack.origin, '--user', stack.owner.username, '--password-file', file,
      '--out', out, '--poll-sec', '1', '--evidence-wait-sec', '30', ...args], { cwd: repoRoot, env: { PATH: process.env.PATH, HOME: join(stack.dir, 'home'), TMPDIR: tmpdir(), LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout!.on('data', chunk => { output += chunk; });
    child.stderr!.on('data', chunk => { output += chunk; });
    const code = await new Promise<number | null>(resolve => child.once('exit', resolve));
    stack.log(`live-check ${args.join(' ')} → ${code}\n${output}`);
    const runs = readdirSync(out);
    assert.equal(runs.length, 1, `one run folder: ${runs.join(', ')}\n${output}`);
    const dir = join(out, runs[0]);
    const report = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')) as LiveCheckReport & { error: { code: string; message: string } | null };
    return { code, output, dir, report, markdown: readFileSync(join(dir, 'report.md'), 'utf8') };
  }

  test('every channel ready: both dry runs PASS_VERIFIED with screenshots, caption read back and the draft discarded; exit 0', async () => {
    const posts = stack.fixtures.posts().length;
    const { code, output, dir, report, markdown } = await liveCheck(['--timeout-min', '6']);
    assert.equal(code, 0, output);
    assert.equal(report.schema, 'smartsell.live-check.v1');
    assert.match(report.run_id, /^\d{8}-\d{6}-[0-9a-f]{4}$/);
    assert.equal(report.marker, `SS-LIVE-${report.run_id}`);
    assert.ok(report.caption.startsWith(report.marker));
    assert.equal(report.exit_code, 0);
    assert.equal(report.never_posted, true);
    assert.deepEqual(report.summary, { PASS_VERIFIED: 2, NEEDS_ATTENTION: 0, FAIL: 0, SKIPPED: 0, checked: 2 });
    for (const provider of ['x', 'tiktok'] as const) {
      const channel = report.channels.find(item => item.channel_id === stack.channels[provider].id)!;
      assert.equal(channel.verdict, 'PASS_VERIFIED', JSON.stringify(channel.reasons));
      assert.equal(channel.machine?.name, stack.channels[provider].machine);
      const run = channel.dry_run!;
      assert.equal(run.status, 'succeeded');
      assert.equal(run.post_clicked, false);
      assert.equal(run.caption.sent, report.caption);
      assert.equal(run.caption.matches, true, `${provider} caption read back: ${JSON.stringify(run.caption)}`);
      assert.ok(run.caption.readback?.includes(report.marker));
      assert.equal(run.media_upload.finished, true);
      assert.equal(run.media_upload.matched, 'primary');
      assert.deepEqual(run.discard, { confirmed: true, marker_visible: false, media_attached: false });
      assert.deepEqual(run.fallback_steps, []);
      assert.deepEqual(run.missing_steps, []);
      assert.ok(run.steps.some(step => step.step === (provider === 'x' ? 'x.discarded' : 'tt.discarded')));
      assert.match(run.driver ?? '', new RegExp(`^${provider}@`));
      assert.deepEqual(run.screenshots.map(shot => shot.label).sort(), ['after_discard', 'before_submit']);
      for (const shot of run.screenshots) {
        assert.ok(shot.file && existsSync(join(dir, shot.file)), `${provider} ${shot.label} saved`);
        assert.equal(readFileSync(join(dir, shot.file!)).subarray(0, 2).toString('hex'), 'ffd8', 'a JPEG');
        assert.equal(statSync(join(dir, shot.file!)).size, shot.bytes);
      }
    }
    // The fixtures confirm it independently: no post, and each composer was discarded.
    assert.equal(stack.fixtures.posts().length, posts, 'nothing was posted');
    for (const platform of ['x', 'tiktok']) assert.ok(stack.fixtures.events().some(event => event.platform === platform && event.event === 'discarded'), `${platform} draft discarded`);
    assert.ok(!stack.fixtures.events().some(event => event.event === 'post_clicked'), 'Post was never clicked');
    assert.match(markdown, /這個檢查從不按「發布」/);
    assert.ok(markdown.includes(report.marker));
    assert.match(markdown, /PASS_VERIFIED 通過（有證據）/);
    assert.match(markdown, /\| `x\.upload_done` \| \d+ ms \| 主要 \|/);
  });

  test('TikTok signed out is SKIPPED with the reason; X whose caption cannot be typed FAILs with its trace and discarded draft; exit 1', async () => {
    const tiktok = stack.channels.tiktok;
    stack.fixtures.setScenario('tiktok', 'login_expired');
    await stack.rest('POST', `/hub/channels/${tiktok.id}/check`, {});
    await until(async () => (await stack.view<{ login: { state: string } }>(`/views/channels/${tiktok.id}`)).login.state === 'login_required', 120_000, 'TikTok signed out');
    stack.fixtures.setScenario('x', 'text_rejected');
    const posts = stack.fixtures.posts().length;
    const { code, output, report, markdown } = await liveCheck(['--timeout-min', '6']);
    assert.equal(code, 1, output);
    assert.equal(report.exit_code, 1);
    assert.deepEqual(report.summary, { PASS_VERIFIED: 0, NEEDS_ATTENTION: 0, FAIL: 1, SKIPPED: 1, checked: 1 });
    const skipped = report.channels.find(item => item.channel_id === tiktok.id)!;
    assert.equal(skipped.verdict, 'SKIPPED');
    assert.equal(skipped.dry_run, null);
    assert.equal(skipped.preflight.login, 'login_required');
    assert.equal(skipped.reasons[0].code, 'signed_out');
    assert.match(skipped.reasons[0].message, /重新登入/);
    const failed = report.channels.find(item => item.channel_id === stack.channels.x.id)!;
    assert.equal(failed.verdict, 'FAIL', JSON.stringify(failed.reasons));
    const rejected = failed.reasons.find(item => item.code === 'caption_rejected');
    assert.ok(rejected, JSON.stringify(failed.reasons));
    assert.match(rejected.message, /^試跑時 /, 'dry-run wording');
    assert.doesNotMatch(rejected.message, /自己按發布/, 'a dry run never tells the owner to click Post');
    const run = failed.dry_run!;
    assert.equal(run.status, 'needs_owner');
    assert.equal(run.blocker?.code, 'caption_rejected');
    assert.equal(run.post_clicked, false);
    assert.equal(run.caption.matches, false, 'the read-back shows the caption did not go in');
    assert.equal(run.media_upload.finished, true, 'the upload had finished before the caption step');
    assert.equal(run.discard?.confirmed, true, 'the stopped dry run still discarded its draft');
    assert.ok(run.steps.some(step => step.step === 'x.textbox'), JSON.stringify(run.steps));
    assert.ok(run.screenshots.some(shot => shot.label === 'blocker' && shot.file), JSON.stringify(run.screenshots));
    assert.equal(stack.fixtures.posts().length, posts, 'nothing was posted');
    assert.match(markdown, /❌ FAIL 失敗/);
    assert.match(markdown, /⏭️ SKIPPED 略過/);
  });

  test('setup errors exit 2 with a report that says why: a wrong password, an unknown --channel, and nothing checkable', async () => {
    const wrong = await liveCheck([], { password: 'not-the-password' });
    assert.equal(wrong.code, 2, wrong.output);
    assert.equal(wrong.report.error?.code, 'sign_in_failed');
    assert.match(wrong.markdown, /使用者名稱或密碼不對/);
    assert.deepEqual(wrong.report.channels, []);
    const unknown = await liveCheck(['--channel', '@nobody']);
    assert.equal(unknown.code, 2, unknown.output);
    assert.equal(unknown.report.error?.code, 'channel_unknown');
    assert.match(unknown.report.error?.message ?? '', /找不到帳號「@nobody」/);
    // Only the signed-out TikTok selected: everything skipped is not a pass.
    const none = await liveCheck(['--channel', 'tiktok']);
    assert.equal(none.code, 2, none.output);
    assert.equal(none.report.exit_code, 2);
    assert.deepEqual(none.report.summary, { PASS_VERIFIED: 0, NEEDS_ATTENTION: 0, FAIL: 0, SKIPPED: 1, checked: 0 });
    assert.match(none.markdown, /沒有任何帳號完成檢查/);
  });
});
