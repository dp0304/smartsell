// E51 pnpm live-check without a hub: the verdict rules, the exit codes, the report files, argument parsing, channel
// selection and preflight, and one main() run against a scripted hub (sign-in, dry run, screenshots, sign-out).
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  buildReport, exitCodeFor, judgeChannel, renderMarkdown, REPORT_SCHEMA, type ChannelInput, type ChannelResult, type DryRunView,
} from './live-check-report.mts';
import { captionFor, HubSession, main, markerFor, newRunId, parseArgs, preflight, selectChannels, SetupError } from './live-check.mts';

const sha = (char: string) => char.repeat(64);
const MACHINE = { id: 'dev-1', name: 'Mac-B', online: true, app_version: '0.2.0', driver_config_version: '2026.11.3' };
const CAPTION = 'SS-LIVE-20261129-153012-a1b2 SmartSell 試跑（不會發出）';
const PASS_TRACE: DryRunView['trace'] = [
  { step: 'x.ready', ms: 100, matched: 'primary' }, { step: 'x.file_input', ms: 10, matched: 'primary' }, { step: 'x.upload_done', ms: 900, matched: 'primary' },
  { step: 'x.textbox', ms: 20, matched: 'primary' }, { step: 'x.post_button', ms: 30, matched: 'primary' }, { step: 'x.discard', ms: 40, matched: 'primary' },
  { step: 'x.discarded', ms: 200, matched: 'primary' },
];

function view(overrides: Partial<DryRunView> = {}): DryRunView {
  return {
    job_id: 'job-1', status: 'succeeded', terminal: true, caption_sent: CAPTION, post_clicked: false, driver: { provider: 'x', version: 'x@2026.11.2' },
    created_at: '2026-11-29T07:30:00.000Z', started_at: '2026-11-29T07:30:05.000Z', finished_at: '2026-11-29T07:30:47.000Z', blocker: null, failure: null,
    trace: PASS_TRACE,
    diagnostics: { caption: { expected: CAPTION, readback: CAPTION, matches: true }, discard: { confirmed: true, marker_visible: false, media_attached: false, evidence_sha256: sha('b') } },
    evidence: [{ file_id: 'f1', sha256: sha('a'), label: 'before_submit', bytes: 10 }, { file_id: 'f2', sha256: sha('b'), label: 'after_discard', bytes: 10 }],
    evidence_missing: [], ...overrides,
  };
}
const SHOTS = [{ label: 'before_submit', sha256: sha('a'), file: 'x-lure/01-before_submit.jpg', bytes: 10 }, { label: 'after_discard', sha256: sha('b'), file: 'x-lure/02-after_discard.jpg', bytes: 10 }];
function input(overrides: Partial<ChannelInput> = {}): ChannelInput {
  return { channel_id: 'ch-x', provider: 'x', handle: 'lurelab', label: 'X @lurelab', machine: MACHINE, login: 'verified', dry_run: view(), screenshots: SHOTS, timeout_min: 20, ...overrides };
}
const codes = (result: ChannelResult) => result.reasons.map(item => item.code);

test('E51: PASS_VERIFIED needs every piece of evidence', () => {
  const result = judgeChannel(input());
  assert.equal(result.verdict, 'PASS_VERIFIED', JSON.stringify(result.reasons));
  assert.deepEqual(result.reasons, []);
  assert.equal(result.dry_run!.media_upload.finished, true);
  assert.equal(result.dry_run!.duration_ms, 42_000);
  assert.equal(result.dry_run!.selectors_version, '2026.11.3');
  assert.deepEqual(result.dry_run!.discard, { confirmed: true, marker_visible: false, media_attached: false });
});

test('E51: each missing piece of evidence lowers the verdict, with a reason that says what to do', () => {
  const cases: [string, Partial<ChannelInput>, 'NEEDS_ATTENTION' | 'FAIL', string][] = [
    ['fallback selector', { dry_run: view({ trace: PASS_TRACE.map(step => step.step === 'x.textbox' ? { ...step, matched: 'fallback' } : step) }) }, 'NEEDS_ATTENTION', 'fallback_selector'],
    ['step not found', { dry_run: view({ trace: [...PASS_TRACE, { step: 'x.reply_settings', ms: 3000, matched: 'none' }] }) }, 'FAIL', 'step_missing'],
    ['no upload step', { dry_run: view({ trace: PASS_TRACE.filter(step => step.step !== 'x.upload_done') }) }, 'FAIL', 'upload_unknown'],
    ['caption differs', { dry_run: view({ diagnostics: { ...view().diagnostics!, caption: { expected: CAPTION, readback: 'SS-LIVE', matches: false } } }) }, 'FAIL', 'caption_mismatch'],
    ['discard not confirmed', { dry_run: view({ diagnostics: { ...view().diagnostics!, discard: { confirmed: false, marker_visible: true, media_attached: false, evidence_sha256: null } } }) }, 'NEEDS_ATTENTION', 'discard_unconfirmed'],
    ['old Worker without diagnostics', { dry_run: view({ diagnostics: null }) }, 'NEEDS_ATTENTION', 'diagnostics_missing'],
    ['screenshot not uploaded', { dry_run: view({ evidence_missing: [sha('c')] }) }, 'NEEDS_ATTENTION', 'screenshot_missing'],
    ['screenshot not downloaded', { screenshots: [SHOTS[0], { ...SHOTS[1], file: null, error: '下載失敗（500）' }] }, 'NEEDS_ATTENTION', 'screenshot_missing'],
    ['no screenshot at all', { screenshots: [], dry_run: view({ evidence: [] }) }, 'NEEDS_ATTENTION', 'no_screenshot'],
    ['Post clicked', { dry_run: view({ post_clicked: true }) }, 'FAIL', 'post_clicked'],
  ];
  for (const [label, overrides, verdict, code] of cases) {
    const result = judgeChannel(input(overrides));
    assert.equal(result.verdict, verdict, `${label}: ${JSON.stringify(result.reasons)}`);
    assert.ok(codes(result).includes(code), `${label}: ${codes(result).join(',')}`);
    for (const item of result.reasons) assert.ok(item.message.length > 8, `${label}: ${item.code} has a message`);
  }
  assert.equal(codes(judgeChannel(input({ dry_run: view({ post_clicked: true }) })))[0], 'post_clicked', 'a Post click is said first');
});

test('E51: a stopped dry run — owner blockers need attention, SmartSell failures fail, a left-open composer is said', () => {
  const blocked = (code: string, phase = 'before_submit') => view({ status: 'needs_owner', terminal: false, finished_at: null, diagnostics: null, evidence: [], trace: PASS_TRACE.slice(0, 2),
    blocker: { code, phase, message: `${code} 的說明`, step: code === 'driver_outdated' ? 'x.attached' : null, url: null, resumable_by: 'owner' } });
  const captcha = judgeChannel(input({ dry_run: blocked('captcha'), screenshots: [] }));
  assert.equal(captcha.verdict, 'NEEDS_ATTENTION');
  assert.deepEqual(codes(captcha), ['captcha', 'composer_left_open']);
  const outdated = judgeChannel(input({ dry_run: blocked('driver_outdated'), screenshots: [] }));
  assert.equal(outdated.verdict, 'FAIL');
  assert.match(outdated.reasons[0].message, /停在 x\.attached/);
  assert.match(outdated.reasons[0].message, /pnpm hub:update/);
  const login = judgeChannel(input({ dry_run: blocked('login_expired', 'prepare'), screenshots: [] }));
  assert.deepEqual(codes(login), ['login_expired'], 'a prepare-phase stop never filled a composer');
  const rejected = judgeChannel(input({ dry_run: { ...blocked('caption_rejected'), diagnostics: { discard: { confirmed: true, marker_visible: false, media_attached: false, evidence_sha256: null } } }, screenshots: [] }));
  assert.deepEqual([rejected.verdict, codes(rejected)], ['FAIL', ['caption_rejected']]);
  const failed = judgeChannel(input({ dry_run: view({ status: 'failed', failure: { code: 'upload_rejected', message: 'X 在時限內沒有完成影片處理。' }, diagnostics: null }) }));
  assert.deepEqual([failed.verdict, codes(failed)], ['FAIL', ['upload_rejected']]);
});

test('E51: skipped, refused and unfinished channels', () => {
  const skipped = judgeChannel(input({ skip: { code: 'signed_out', message: '沒有登入' }, dry_run: null }));
  assert.deepEqual([skipped.verdict, skipped.dry_run, codes(skipped)], ['SKIPPED', null, ['signed_out']]);
  const busy = judgeChannel(input({ dry_run: null, start_error: { status: 409, code: 'DRY_RUN_IN_PROGRESS', message: '這個帳號已有一個試跑在進行中' } }));
  assert.equal(busy.verdict, 'NEEDS_ATTENTION');
  assert.match(busy.reasons[0].message, /再執行一次 pnpm live-check/);
  const unbound = judgeChannel(input({ dry_run: null, start_error: { status: 409, code: 'MACHINE_BINDING_REQUIRED', message: '還沒有綁定' } }));
  assert.equal(unbound.verdict, 'SKIPPED');
  const queued = view({ status: 'queued', terminal: false, finished_at: null, trace: [], diagnostics: null, evidence: [] });
  const late = judgeChannel(input({ dry_run: queued, wait_ended: 'timeout', screenshots: [] }));
  assert.equal(late.verdict, 'FAIL');
  assert.equal(codes(late)[0], 'timeout');
  assert.match(late.reasons[0].message, /20 分鐘內沒有結果/);
  const stopped = judgeChannel(input({ dry_run: queued, wait_ended: 'interrupted', screenshots: [] }));
  assert.deepEqual([stopped.verdict, codes(stopped)], ['NEEDS_ATTENTION', ['interrupted']]);
  assert.equal(judgeChannel(input({ dry_run: null })).verdict, 'FAIL');
});

test('E51: exit codes — 0 only when every checked channel passed with evidence; all skipped is not a pass', () => {
  const pass = judgeChannel(input());
  const attention = judgeChannel(input({ dry_run: view({ diagnostics: null }) }));
  const fail = judgeChannel(input({ dry_run: view({ post_clicked: true }) }));
  const skip = judgeChannel(input({ skip: { code: 'unbound', message: '沒有機器' } }));
  assert.equal(exitCodeFor([pass, pass]), 0);
  assert.equal(exitCodeFor([pass, skip]), 0);
  assert.equal(exitCodeFor([pass, attention]), 1);
  assert.equal(exitCodeFor([pass, fail, skip]), 1);
  assert.equal(exitCodeFor([skip, skip]), 2);
  assert.equal(exitCodeFor([]), 2);
});

test('E51: report.json keeps a stable shape; report.md is Traditional Chinese, says it never posts and escapes table cells', () => {
  const results = [judgeChannel(input()), judgeChannel(input({ channel_id: 'ch-t', provider: 'tiktok', handle: 'a|b', label: 'TikTok @a|b', skip: { code: 'signed_out', message: '沒有登入|請重新登入' } }))];
  const report = buildReport({ run_id: '20261129-153012-a1b2', marker: 'SS-LIVE-20261129-153012-a1b2', caption: CAPTION, hub: 'https://hub.example.ts.net', workspace_id: 'ws',
    started_at: '2026-11-29T07:30:00.000Z', finished_at: '2026-11-29T07:31:00.000Z', tool: { version: '0.1.0', git: 'abc1234' },
    options: { channels: [], timeout_min: 20, media_id: null }, out_dir: '/tmp/x' }, results);
  assert.deepEqual(Object.keys(report), ['schema', 'run_id', 'marker', 'caption', 'hub', 'workspace_id', 'started_at', 'finished_at', 'tool', 'options', 'summary', 'exit_code', 'never_posted', 'channels']);
  assert.equal(report.schema, REPORT_SCHEMA);
  assert.deepEqual(report.summary, { PASS_VERIFIED: 1, NEEDS_ATTENTION: 0, FAIL: 0, SKIPPED: 1, checked: 1 });
  assert.equal(report.exit_code, 0);
  assert.equal(report.never_posted, true);
  assert.deepEqual(Object.keys(report.channels[0]), ['channel_id', 'provider', 'handle', 'label', 'machine', 'preflight', 'verdict', 'reasons', 'dry_run']);
  assert.deepEqual(Object.keys(report.channels[0].dry_run!), ['job_id', 'status', 'started_at', 'finished_at', 'duration_ms', 'driver', 'selectors_version', 'post_clicked',
    'blocker', 'failure', 'steps', 'fallback_steps', 'missing_steps', 'caption', 'media_upload', 'discard', 'screenshots', 'screenshots_missing']);
  const md = renderMarkdown(report);
  assert.match(md, /^# SmartSell 實機試跑檢查（live-check）/);
  assert.match(md, /這個檢查從不按「發布」/);
  assert.match(md, /`SS-LIVE-20261129-153012-a1b2` 只出現在撰寫視窗/);
  assert.match(md, /\| X @lurelab \| Mac-B \| ✅ PASS_VERIFIED 通過（有證據） \| — \|/);
  assert.match(md, /TikTok @a\\\|b/, 'a pipe in a handle cannot break the table');
  assert.match(md, /沒有登入\\\|請重新登入/);
  assert.match(md, /\[before_submit\]\(x-lure\/01-before_submit\.jpg\)/);
  assert.match(md, /\| `x\.upload_done` \| 900 ms \| 主要 \|/);
  assert.match(md, /草稿捨棄：已確認/);
  const posted = buildReport({ ...JSON.parse(JSON.stringify({ run_id: 'r', marker: 'm', caption: 'c', hub: 'h', workspace_id: 'w', started_at: 's', finished_at: 'f', tool: { version: 'v', git: null }, options: { channels: [], timeout_min: 1, media_id: null }, out_dir: 'o' })) },
    [judgeChannel(input({ dry_run: view({ post_clicked: true }) }))]);
  assert.equal(posted.never_posted, false);
  assert.match(renderMarkdown(posted), /有帳號記錄到「發布」之後的事件/);
});

test('E51: arguments, run ids and the caption marker', () => {
  const options = parseArgs(['--', '--hub', 'https://hub.example.ts.net', '--channel', 'x,@lure', '--channel=ch-1', '--timeout-min', '5'], {});
  assert.deepEqual([options.hub, options.channels, options.timeoutMin, options.out], ['https://hub.example.ts.net', ['x', '@lure', 'ch-1'], 5, 'live-check']);
  assert.equal(parseArgs([], { SMARTSELL_HUB_URL: 'https://h.ts.net', SMARTSELL_OWNER: 'owner' }).user, 'owner');
  assert.throws(() => parseArgs(['--nope']), (error: SetupError) => error.code === 'bad_arguments' && /不認得的參數 --nope/.test(error.message));
  assert.throws(() => parseArgs(['--timeout-min', '0']), /0\.1 到 120/);
  assert.throws(() => parseArgs(['--hub']), /--hub 後面要接一個值/);
  const id = newRunId(new Date(2026, 10, 29, 15, 30, 12));
  assert.match(id, /^20261129-153012-[0-9a-f]{4}$/);
  assert.notEqual(newRunId(), newRunId());
  assert.equal(markerFor(id), `SS-LIVE-${id}`);
  assert.ok(captionFor(markerFor(id)).startsWith(markerFor(id)));
  assert.throws(() => new HubSession('http://hub.example.ts.net'), /要用 https/);
  assert.equal(new HubSession('http://127.0.0.1:3401/x').origin, 'http://127.0.0.1:3401');
});

test('E51: channel selection and preflight reasons', () => {
  const channel = (overrides: Record<string, unknown> = {}) => ({ channel_id: 'ch-x', provider: 'x', handle: 'lurelab', machine: { id: 'd', name: 'Mac-B', online: true },
    login: { state: 'verified' }, pause: null, blockers: [], ...overrides });
  const all = [channel(), channel({ channel_id: 'ch-t', provider: 'tiktok', handle: 'lure.tt' })];
  assert.deepEqual(selectChannels(all, []).map(item => item.channel_id), ['ch-x', 'ch-t']);
  assert.deepEqual(selectChannels(all, ['tiktok']).map(item => item.channel_id), ['ch-t']);
  assert.deepEqual(selectChannels(all, ['@LURELAB', 'ch-t']).map(item => item.channel_id), ['ch-x', 'ch-t']);
  assert.throws(() => selectChannels(all, ['@nobody']), (error: SetupError) => error.code === 'channel_unknown' && error.message.includes('ch-x'));
  assert.equal(preflight(channel()), null);
  const expect: [Record<string, unknown>, string][] = [
    [{ provider: 'instagram' }, 'no_driver'], [{ machine: null }, 'unbound'], [{ machine: { id: 'd', name: 'Mac-B', online: true, paused: true } }, 'machine_paused'],
    [{ machine: { id: 'd', name: 'Mac-B', online: false } }, 'machine_offline'], [{ login: { state: 'login_required' } }, 'signed_out'],
    [{ login: { state: 'challenge' } }, 'signed_out'], [{ login: { state: 'identity_mismatch' } }, 'signed_out'], [{ login: { state: 'checking' } }, 'login_unknown'],
    [{ pause: { reason: 'x' } }, 'paused'], [{ blockers: [{ code: 'channel_defaults_missing', message: 'TikTok 的預設選項還沒設定' }] }, 'not_ready'],
  ];
  for (const [overrides, code] of expect) assert.equal(preflight(channel(overrides) as never)?.code, code, JSON.stringify(overrides));
  assert.match(preflight(channel({ login: { state: 'login_required' } }) as never)!.message, /Mac-B.*重新登入/);
});

/** A scripted hub: owner sign-in, two channels (one signed out), one dry run that passes, two screenshots, sign-out. */
function scriptedHub(options: { password: string; totp?: boolean }) {
  const calls: string[] = [];
  let polls = 0;
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const fetchImpl = (async (url: string | URL, init: RequestInit = {}) => {
    const target = new URL(String(url));
    const method = init.method ?? 'GET';
    const headers = new Headers(init.headers);
    calls.push(`${method} ${target.pathname}`);
    assert.equal(headers.get('origin'), 'https://hub.example.ts.net', 'every call names the hub origin');
    const signedIn = headers.get('cookie') === 'smartsell_session=abc';
    if (target.pathname === '/api/v1/session' && method === 'POST') {
      const body = JSON.parse(String(init.body));
      if (body.password !== options.password) return json(401, { error: { code: 'INVALID_CREDENTIALS', message: 'Invalid sign-in credentials' } });
      if (options.totp) return json(200, { data: { required: true, challenge: 'ch-1' } });
      return json(200, { data: { csrf_token: 'csrf-1', workspaces: [{ id: 'ws-1', name: 'SmartSell' }] } }, { 'set-cookie': 'smartsell_session=abc; Path=/; HttpOnly' });
    }
    if (target.pathname === '/api/v1/auth/totp/challenge') {
      const body = JSON.parse(String(init.body));
      return body.totp === '123456' ? json(200, { data: { csrf_token: 'csrf-1', workspaces: [{ id: 'ws-1' }] } }, { 'set-cookie': 'smartsell_session=abc; Path=/' }) : json(401, { error: { code: 'INVALID_CODE' } });
    }
    assert.ok(signedIn, `${method} ${target.pathname} carries the session`);
    if (method !== 'GET') assert.equal(headers.get('x-csrf-token'), 'csrf-1', 'writes carry the CSRF token');
    if (target.pathname === '/api/v1/session' && method === 'DELETE') return new Response(null, { status: 204 });
    const path = target.pathname.replace('/api/v1/workspaces/ws-1', '');
    if (path === '/views/channels') return json(200, { data: [
      { channel_id: 'ch-x', provider: 'x', handle: 'lurelab', machine: { id: 'd1', name: 'Mac-B', online: true }, login: { state: 'verified' }, pause: null, blockers: [] },
      { channel_id: 'ch-t', provider: 'tiktok', handle: 'lure.tt', machine: { id: 'd2', name: 'Win-C', online: true }, login: { state: 'login_required' }, pause: null, blockers: [] },
    ] });
    if (path.startsWith('/views/machines/')) return json(200, { data: { app_version: '0.2.0', driver_config_version: '2026.11.3' } });
    if (path === '/hub/channels/ch-x/dry-run') {
      const body = JSON.parse(String(init.body));
      assert.match(body.caption, /^SS-LIVE-\d{8}-\d{6}-[0-9a-f]{4} /);
      return json(200, { data: { job_id: 'job-1', status: 'queued', dry_run: true } });
    }
    if (path === '/hub/dry-runs/job-1') {
      polls++;
      return json(200, { data: polls < 2 ? { ...view(), status: 'running', terminal: false, finished_at: null } : view() });
    }
    if (path === '/files/f1/download' || path === '/files/f2/download') return json(200, { data: { url: `/api/v1/workspaces/ws-1/files/${path.split('/')[2]}/bytes?token=t` } });
    if (path.endsWith('/bytes')) return new Response(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), { status: 200 });
    return json(404, { error: { code: 'NOT_FOUND', message: path } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

test('E51: main() signs in as the owner, skips the signed-out channel, passes the other with its screenshots, writes both reports and signs out', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ss-live-check-unit-'));
  try {
    const password = join(dir, 'pw');
    writeFileSync(password, 'secret-pass\n', { mode: 0o600 });
    const hub = scriptedHub({ password: 'secret-pass', totp: true });
    const lines: string[] = [];
    let asked = '';
    const code = await main(['--hub', 'https://hub.example.ts.net', '--user', 'owner', '--password-file', password, '--out', 'out', '--poll-sec', '0.1', '--evidence-wait-sec', '0'],
      { cwd: dir, fetch: hub.fetchImpl, log: line => lines.push(line), ask: async question => { asked = question; return '123456'; }, env: {} });
    assert.equal(code, 0, lines.join('\n'));
    assert.match(asked, /兩步驟驗證碼/);
    assert.equal(hub.calls.at(-1), 'DELETE /api/v1/session', 'signed out at the end');
    const [run] = readdirSync(join(dir, 'out'));
    const report = JSON.parse(readFileSync(join(dir, 'out', run, 'report.json'), 'utf8'));
    assert.deepEqual(report.summary, { PASS_VERIFIED: 1, NEEDS_ATTENTION: 0, FAIL: 0, SKIPPED: 1, checked: 1 });
    assert.equal(report.error, null);
    assert.deepEqual(report.channels.map((item: ChannelResult) => [item.label, item.verdict]), [['X @lurelab', 'PASS_VERIFIED'], ['TikTok @lure.tt', 'SKIPPED']]);
    assert.deepEqual(readdirSync(join(dir, 'out', run, 'x-lurelab')).sort(), ['01-before_submit.jpg', '02-after_discard.jpg']);
    assert.ok(!hub.calls.includes('POST /api/v1/workspaces/ws-1/hub/channels/ch-t/dry-run'), 'no dry run for a signed-out channel');
    assert.match(readFileSync(join(dir, 'out', run, 'report.md'), 'utf8'), /通過 1、要你處理 0、失敗 0、略過 1/);
    assert.ok(!readFileSync(join(dir, 'out', run, 'report.json'), 'utf8').includes('secret-pass'), 'the password is never written');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('E51: main() setup errors exit 2 — wrong password, a readable password file, no hub', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ss-live-check-unit-'));
  try {
    const password = join(dir, 'pw');
    writeFileSync(password, 'wrong', { mode: 0o600 });
    const lines: string[] = [];
    const deps = { cwd: dir, fetch: scriptedHub({ password: 'secret-pass' }).fetchImpl, log: (line: string) => lines.push(line), env: {} };
    assert.equal(await main(['--hub', 'https://hub.example.ts.net', '--user', 'owner', '--password-file', password, '--out', 'out'], deps), 2);
    assert.ok(lines.some(line => line.includes('使用者名稱或密碼不對')), lines.join('\n'));
    const [run] = readdirSync(join(dir, 'out'));
    const report = JSON.parse(readFileSync(join(dir, 'out', run, 'report.json'), 'utf8'));
    assert.deepEqual([report.exit_code, report.error.code], [2, 'sign_in_failed']);
    if (process.platform !== 'win32') {
      const open = join(dir, 'open');
      writeFileSync(open, 'secret-pass', { mode: 0o644 });
      lines.length = 0;
      assert.equal(await main(['--hub', 'https://hub.example.ts.net', '--user', 'owner', '--password-file', open, '--out', 'out2'], deps), 2);
      assert.ok(lines.some(line => line.includes('chmod 600')), lines.join('\n'));
    }
    lines.length = 0;
    assert.equal(await main(['--user', 'owner', '--out', 'out3'], deps), 2);
    assert.ok(lines.some(line => line.includes('--hub')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
