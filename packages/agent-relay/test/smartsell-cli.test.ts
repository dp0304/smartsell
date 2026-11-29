import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseCliArgs, smartsellMain, type CliOutput } from '../src/smartsell-cli.ts';
import { fakeMp4 } from './fixtures/hub.ts';
import { startMcpHub, ZONE, type McpHub } from './fixtures/mcp-hub.ts';

type Json = Record<string, any>;
const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const COMMANDS = ['overview', 'machines', 'channels', 'check', 'upload', 'schedule', 'update', 'posts', 'post', 'task', 'pause'];
const KEYS = ['command', 'error', 'exit_code', 'needs_owner', 'ok', 'result', 'tool'];

/** Run `smartsell` in this process; stdout must be exactly one JSON line with --json. */
async function cli(argv: string[], env: Record<string, string | undefined> = {}, extra: Partial<Parameters<typeof smartsellMain>[0]> = {}) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let out = '';
  let err = '';
  stdout.on('data', chunk => { out += chunk; });
  stderr.on('data', chunk => { err += chunk; });
  const code = await smartsellMain({ argv, stdout, stderr, env, ...extra });
  const json = argv.includes('--json') ? JSON.parse(out) as CliOutput & { result: Json } : undefined;
  if (json) {
    assert.equal(out.trim().split('\n').length, 1, `one JSON line on stdout: ${out}`);
    assert.deepEqual(Object.keys(json).sort(), KEYS, 'every key is always there');
    assert.equal(json.exit_code, code);
  }
  return { code, out, err, json: json! };
}

const connected = (hub: McpHub) => ['--hub', hub.base, '--token-file', hub.tokenFile];
const tomorrow = () => new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);

async function video(t: TestContext, size = 2 * 1024 * 1024 + 77) {
  const dir = await mkdtemp(join(tmpdir(), 'smartsell-cli-media-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'lure.mp4');
  await writeFile(path, fakeMp4(size));
  return path;
}

test('every command has --help in Traditional Chinese and English; bad arguments exit 2 with the stable JSON shape', async () => {
  const top = await cli(['--help']);
  assert.equal(top.code, 0);
  for (const name of COMMANDS) assert.match(top.out, new RegExp(`\\n  ${name} `), name);
  assert.match(top.out, /結束碼 Exit codes/);
  for (const name of COMMANDS) {
    const help = await cli([name, '--help']);
    assert.equal(help.code, 0, name);
    assert.match(help.out, new RegExp(`^smartsell ${name}：`), name);
    assert.match(help.out, /用法 Usage: smartsell /, name);
    assert.equal(help.err, '', name);
  }
  assert.equal((await cli([])).code, 2);
  const unknown = await cli(['launch', '--json']);
  assert.deepEqual([unknown.code, unknown.json.ok, unknown.json.error!.code], [2, false, 'INVALID_ARGUMENTS']);
  assert.match(unknown.json.error!.message, /Unknown command 'launch'/);
  const option = await cli(['posts', '--colour', 'red', '--json']);
  assert.deepEqual([option.code, option.json.command, option.json.tool], [2, 'posts', 'posts_list']);
  assert.match(option.json.error!.message, /Unknown option --colour/);
  assert.match(option.err, /參數錯誤 bad arguments/, 'diagnostics on stderr too');
  const missing = await cli(['post', '--json']);
  assert.deepEqual([missing.code, missing.json.error!.issues], [2, [{ path: 'post_id', code: 'required' }]]);
  assert.equal((await cli(['update', 'a1d4f6b8-3c2e-4a59-8b7d-6e5f4c3b2a10', 'delete', '--json'])).code, 2);
  // No connection settings: exit 2 with the zh-Hant hint.
  const none = await cli(['overview', '--json']);
  assert.deepEqual([none.code, none.json.error!.code], [2, 'CONNECTION_SETTINGS']);
  assert.match(none.err, /SMARTSELL_HUB/);
  // Global options anywhere; command options and repeats.
  const parsed = parseCliArgs(['--json', 'schedule', '--media', 'a,b', '--media=c', '--hub', 'https://h.example.ts.net', '--no-caption']);
  assert.deepEqual([parsed.command?.name, parsed.json, parsed.connection.hub, parsed.parsed.values.get('--media'), [...parsed.parsed.flags]],
    ['schedule', true, 'https://h.example.ts.net', ['a,b', 'c'], ['--no-caption']]);
});

test('schedule never invents a caption: without --caption or an explicit --no-caption it stops before calling the hub', async t => {
  const hub = await startMcpHub(t);
  let calls = 0;
  const counting: typeof fetch = (input, init) => { calls++; return fetch(input, init); };
  const base = ['schedule', '--media', '0b8e6c2a-1f7d-4c39-9a51-6f0c2d7e8a11', '--channel', hub.seeded.x.account, '--when', `${tomorrow()} 09:00`, ...connected(hub), '--json'];
  const silent = await cli(base, {}, { fetch: counting });
  assert.deepEqual([silent.code, silent.json.error!.code, silent.json.error!.issues], [2, 'INVALID_ARGUMENTS', [{ path: 'captions', code: 'required' }]]);
  assert.match(silent.json.error!.message, /不會替你編文案/);
  assert.match(silent.json.error!.message, /never invents captions/);
  assert.equal(calls, 0, 'nothing reached the hub');
  assert.equal((await cli([...base, '--caption', '  '])).code, 2, 'an empty caption is not a caption');
  assert.equal((await cli([...base, '--caption', 'hi', '--no-caption'])).code, 2);
  assert.equal((await cli([...base, '--tags', 'fishing'])).code, 2, 'tags alone are not a caption');
  assert.equal((await cli([...base, '--captions-json', '{"default":{"text":"hi"}}', '--caption', 'hi'])).code, 2);
  // Raw arguments obey the same rule: no captions and no explicit no_caption stops here as well.
  const raw = await cli(['schedule', '--args', JSON.stringify({ media_ids: ['0b8e6c2a-1f7d-4c39-9a51-6f0c2d7e8a11'], channel_ids: [hub.seeded.x.account], when: `${tomorrow()} 09:00` }),
    ...connected(hub), '--json'], {}, { fetch: counting });
  assert.deepEqual([raw.code, calls], [2, 0]);
  // An explicit decision reaches the hub, which checks the rest (here: an unknown media_id).
  const explicit = await cli([...base, '--no-caption'], {}, { fetch: counting });
  assert.ok(calls > 0);
  assert.deepEqual([explicit.code, explicit.json.error!.code], [3, 'MEDIA_NOT_FOUND']);
});

test('against the in-process hub: overview, upload, schedule (exit 4 while TikTok awaits approval), post, update, posts, task, check, pause', async t => {
  const hub = await startMcpHub(t);
  const env = { SMARTSELL_HUB: hub.base, SMARTSELL_TOKEN_FILE: hub.tokenFile };

  const overview = await cli(['overview', '--json'], env);
  assert.deepEqual([overview.code, overview.json.ok, overview.json.tool, overview.json.result.workspace.timezone], [0, true, 'smartsell_overview', ZONE]);
  assert.ok(overview.json.result.rules, 'the operating rules come with the overview (E48)');
  const channels = await cli(['channels', '--provider', 'tiktok', '--json'], env);
  assert.deepEqual(channels.json.result.channels.map((row: Json) => row.channel_id), [hub.seeded.tiktok.account]);
  const machines = await cli(['machines', '--online-only', '--json'], env);
  assert.equal(machines.code, 0);
  assert.equal(machines.json.result.machines.length, 2);

  // upload runs the relay's resumable upload on this computer and waits until the hub has the media.
  const path = await video(t);
  const upload = await cli(['upload', path, '--title', 'Lure test', '--json'], env, { upload: { pollMs: 20 } });
  assert.equal(upload.code, 0, upload.err);
  assert.deepEqual([upload.json.result.status, upload.json.result.kind, upload.json.result.bytes, upload.json.tool], ['ready', 'video', 2 * 1024 * 1024 + 77, 'media_upload']);
  assert.match(upload.err, /Uploading lure\.mp4: \d+%/, 'progress on stderr');
  const mediaId = upload.json.result.media_id as string;

  // X is direct: exit 0. X and TikTok together: TikTok waits for approval and a click on Post, so exit 4 with both reasons.
  const day = tomorrow();
  const xOnly = await cli(['schedule', '--media', mediaId, '--channel', hub.seeded.x.account, '--when', `${day} 09:00`, '--caption', '新路亞實測 🎣', '--tags', 'fishing,#lure', '--json'], env);
  assert.equal(xOnly.code, 0, xOnly.err);
  const [xPost] = xOnly.json.result.posts as Json[];
  assert.deepEqual([xPost.status, xPost.approval], ['scheduled', 'approved_by_channel_policy']);
  assert.match(xPost.caption_preview, /^新路亞實測 🎣[\s\S]*#fishing #lure$/, 'the owner\'s text and tags, nothing else');
  assert.deepEqual(xOnly.json.needs_owner, []);
  const both = await cli(['schedule', '--media', mediaId, '--channel', `${hub.seeded.x.account},${hub.seeded.tiktok.account}`, '--when', `${day} 10:00`, '--no-caption', '--json'], env);
  assert.equal(both.code, 4, both.err);
  assert.equal(both.json.ok, true, 'scheduled; it only waits for the owner');
  const tiktokPost = (both.json.result.posts as Json[]).find(post => post.provider === 'tiktok')!;
  assert.deepEqual(both.json.needs_owner.map(need => [need.reason, need.post_id]), [['awaiting_approval', tiktokPost.post_id], ['click_post', tiktokPost.post_id]]);
  assert.match(both.err, /需要主人處理 Needs the owner \[awaiting_approval\]/);

  // post: TikTok still waits (4); X does not (0). Human output is the result as JSON.
  const read = await cli(['post', tiktokPost.post_id, '--json'], env);
  assert.deepEqual([read.code, read.json.result.approval, read.json.needs_owner[0].reason], [4, 'awaiting_owner', 'awaiting_approval']);
  const human = await cli(['post', xPost.post_id], env);
  assert.equal(human.code, 0);
  assert.equal(JSON.parse(human.out).post.post_id, xPost.post_id);

  // update: reschedule, then cancel; a cancelled post is final, so the hub refuses (3) with its code.
  const moved = await cli(['update', xPost.post_id, 'reschedule', '--when', `${day} 11:30`, '--json'], env);
  assert.deepEqual([moved.code, moved.json.result.changes], [0, ['scheduled_at']]);
  assert.equal((await cli(['update', xPost.post_id, 'cancel', '--reason', 'owner changed plans', '--json'], env)).code, 0);
  const final = await cli(['update', xPost.post_id, 'reschedule', '--when', `${day} 12:00`, '--json'], env);
  assert.deepEqual([final.code, final.json.ok, final.json.error!.code], [3, false, 'POST_FINAL']);
  assert.match(final.err, /\[POST_FINAL\]/);

  const posts = await cli(['posts', '--from', day, '--to', day, '--status', 'awaiting_approval', '--json'], env);
  assert.deepEqual([posts.code, posts.json.result.posts.map((post: Json) => post.post_id)], [0, [tiktokPost.post_id]], 'lists exit 0 even when items wait');

  // check: a login check; once the machine reports login_required, the owner has to sign in (4).
  const check = await cli(['check', hub.seeded.x.account, '--wait', '0', '--json'], env);
  assert.deepEqual([check.code, check.json.result.status], [0, 'pending']);
  const task = await cli(['task', check.json.result.task_id, '--json'], env);
  assert.deepEqual([task.code, task.json.result.kind, task.json.result.status], [0, 'check_login', 'queued']);
  // The same open check is reused; while the CLI waits, the machine reports login_required.
  const waiting = cli(['check', hub.seeded.x.account, '--wait', '20', '--json'], env);
  await new Promise(resolve => setTimeout(resolve, 300));
  await hub.write(ctx => {
    ctx.update('worker_job', check.json.result.task_id, { status: 'succeeded' });
    const session = ctx.list('browser_session').find(row => row.social_account_id === hub.seeded.x.account)!;
    ctx.update('browser_session', session.id, { status: 'login_required', checked_at: ctx.now });
  });
  const signIn = await waiting;
  assert.deepEqual([signIn.code, signIn.json.result.status, signIn.json.result.login, signIn.json.needs_owner.map(need => need.reason)],
    [4, 'done', 'login_required', ['sign_in']]);

  const pause = await cli(['pause', 'channel', hub.seeded.tiktok.account, '--reason', 'account locked', '--json'], env);
  assert.deepEqual([pause.code, pause.json.result.scope], [0, 'channel']);
  assert.equal((await cli(['pause', 'all', '--json'], env)).code, 2, 'reason is required (the hub says INVALID_ARGUMENTS)');
});

test('the hub refusing is exit 3 with its code, the hub unreachable is exit 1, a revoked token is 3 UNAUTHENTICATED', async t => {
  const hub = await startMcpHub(t);
  const missing = await cli(['post', 'a1d4f6b8-3c2e-4a59-8b7d-6e5f4c3b2a10', ...connected(hub), '--json']);
  assert.deepEqual([missing.code, missing.json.error!.code], [3, 'POST_NOT_FOUND']);
  const invalid = await cli(['post', 'POST-1', ...connected(hub), '--json']);
  assert.deepEqual([invalid.code, invalid.json.error!.code, (invalid.json.error!.issues as Json[])[0].path], [2, 'INVALID_ARGUMENTS', 'post_id']);
  const unknownChannel = await cli(['check', 'a1d4f6b8-3c2e-4a59-8b7d-6e5f4c3b2a10', ...connected(hub), '--json']);
  assert.deepEqual([unknownChannel.code, unknownChannel.json.error!.code], [3, 'CHANNEL_NOT_FOUND']);

  const dir = await mkdtemp(join(tmpdir(), 'smartsell-cli-bad-token-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const wrong = join(dir, 'token');
  await writeFile(wrong, `ss_command_${'z'.repeat(64)}\n`, { mode: 0o600 });
  const unauthorized = await cli(['overview', '--hub', hub.base, '--token-file', wrong, '--json']);
  assert.deepEqual([unauthorized.code, unauthorized.json.error!.code], [3, 'UNAUTHENTICATED']);
  assert.match(unauthorized.err, /重新連接/);

  const down = await cli(['overview', '--hub', 'http://127.0.0.1:9', '--token-file', hub.tokenFile, '--json']);
  assert.deepEqual([down.code, down.json.error!.code], [1, 'HUB_UNREACHABLE']);
  assert.match(down.err, /連不上 SmartSell 中樞/);
  const plain = await cli(['overview', '--hub', 'http://hub.example.com', '--token-file', hub.tokenFile, '--json']);
  assert.deepEqual([plain.code, plain.json.error!.code], [2, 'CONNECTION_SETTINGS'], 'https only, as the relay');
});

test('as a real process: --json on stdout only, diagnostics on stderr, the exit code is the process exit code', async t => {
  const hub = await startMcpHub(t);
  const run = (args: string[]) => new Promise<{ code: number | null; out: string; err: string }>(resolve => {
    const child = spawn(process.execPath, [join(packageRoot, 'src', 'smartsell-main.ts'), ...args],
      { env: { PATH: process.env.PATH, SMARTSELL_HUB: hub.base, SMARTSELL_TOKEN_FILE: hub.tokenFile }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { out += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { err += chunk; });
    child.once('exit', code => resolve({ code, out, err }));
  });
  const ok = await run(['overview', '--json']);
  assert.equal(ok.code, 0, ok.err);
  assert.equal(JSON.parse(ok.out).result.workspace.timezone, ZONE);
  const refused = await run(['post', 'a1d4f6b8-3c2e-4a59-8b7d-6e5f4c3b2a10', '--json']);
  assert.equal(refused.code, 3);
  assert.equal(JSON.parse(refused.out).error.code, 'POST_NOT_FOUND');
  assert.match(refused.err, /POST_NOT_FOUND/);
  const usage = await run(['schedule', '--when', 'now', '--json']);
  assert.equal(usage.code, 2);
});

test('upload takes an http(s) link: downloaded on this computer, uploaded with the same resumable upload; --quiet silences stderr', async t => {
  const hub = await startMcpHub(t);
  const bytes = fakeMp4(MiB_FOR_URL, 41);
  const server = createServer((request, response) => {
    if (request.url === '/clip.mp4') { response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': bytes.length }); return response.end(bytes); }
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<html>sign in</html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const temp = await mkdtemp(join(tmpdir(), 'smartsell-cli-url-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const env = { SMARTSELL_HUB: hub.base, SMARTSELL_TOKEN_FILE: hub.tokenFile };
  const ok = await cli(['upload', `${origin}/clip.mp4`, '--json', '--quiet'], env, { upload: { pollMs: 20, tempDir: temp } });
  assert.equal(ok.code, 0, ok.err);
  assert.deepEqual([ok.json.result.status, ok.json.result.filename, ok.json.result.bytes], ['ready', 'clip.mp4', bytes.length]);
  assert.equal(ok.err, '', '--quiet');
  assert.deepEqual(await readdir(temp), [], 'the temp file is gone');
  const page = await cli(['upload', `${origin}/login`, '--json'], env, { upload: { tempDir: temp } });
  assert.deepEqual([page.code, page.json.error!.code], [3, 'URL_NOT_MEDIA']);
  assert.match(page.err, /登入頁、預覽頁或錯誤頁/);
  const link = await cli(['upload', 'ftp://example.com/a.mp4', '--json'], env);
  assert.deepEqual([link.code, link.json.error!.code], [2, 'INVALID_ARGUMENTS'], 'a link must be http(s)');
  assert.match(link.json.error!.message, /only http:\/\/ and https:\/\//);
});
const MiB_FOR_URL = 1024 * 1024 + 17;
