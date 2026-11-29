// scripts/gitee-release.mjs against a fake Gitee API v5 (no network): the release is created when missing, files are
// uploaded once, a re-run only fills the gaps, files over Gitee's limit are linked to GitHub, and errors say what to do
// without the token. Also checks the workflows that run it (release.yml's "Gitee release" job and gitee-release.yml).
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { GiteeError, giteeClient, main, parseArgs, releaseFiles, releaseNotes, syncRelease, TOO_LARGE_MARK } from './gitee-release.mjs';

const TOKEN = 'gitee-secret-token-123';
const SHA = 'a39b2d7c0ffee0000000000000000000000000ab';
const MB = 1024 * 1024;

/** The Gitee API v5 endpoints a release needs, in memory, answering in Gitee's formats (a missing release is `null`). */
function fakeGitee({ status = {}, failUploadOnce, release } = {}) {
  const calls = [];
  const state = { releases: release ? [{ ...release }] : [], files: new Map(), nextId: 100 };
  const json = (body, code = 200) => new Response(body === undefined ? null : JSON.stringify(body), { status: code, headers: { 'content-type': 'application/json' } });
  async function fetch(url, init = {}) {
    const method = init.method ?? 'GET';
    const target = new URL(url);
    const form = init.body instanceof FormData ? Object.fromEntries(init.body.entries())
      : init.body instanceof URLSearchParams ? Object.fromEntries(init.body.entries()) : {};
    const token = target.searchParams.get('access_token') ?? form.access_token;
    const path = target.pathname.replace('/api/v5/repos/yueshutech/smartsell', '');
    calls.push({ method, path, form, query: Object.fromEntries([...target.searchParams].filter(([key]) => key !== 'access_token')), token });
    const forced = status[`${method} ${path.replace(/\d+/g, ':id')}`];
    if (forced) return json({ message: forced.message ?? 'forced' }, forced.code);
    if (token !== TOKEN) return json({ message: '401 Unauthorized: Access token does not exist' }, 401);
    let match;
    if (method === 'GET' && (match = /^\/releases\/tags\/(.+)$/.exec(path))) return json(state.releases.find(item => item.tag_name === decodeURIComponent(match[1])) ?? null);
    if (method === 'POST' && path === '/releases') {
      for (const field of ['tag_name', 'name', 'body', 'target_commitish']) if (!form[field]) return json({ message: `${field} is missing` }, 400);
      const created = { id: state.nextId++, tag_name: form.tag_name, name: form.name, body: form.body.replaceAll('\n', '\r\n'), target_commitish: form.target_commitish,
        prerelease: form.prerelease === 'true', assets: [] };
      state.releases.push(created);
      return json(created, 201);
    }
    if (method === 'PATCH' && (match = /^\/releases\/(\d+)$/.exec(path))) {
      const found = state.releases.find(item => item.id === Number(match[1]));
      Object.assign(found, { name: form.name, body: form.body.replaceAll('\n', '\r\n'), prerelease: form.prerelease === 'true' });
      return json(found);
    }
    if ((match = /^\/releases\/(\d+)\/attach_files(?:\/(\d+))?$/.exec(path))) {
      const id = Number(match[1]);
      const files = state.files.get(id) ?? [];
      if (method === 'GET') {
        const page = Number(target.searchParams.get('page') ?? 1), per = Number(target.searchParams.get('per_page') ?? 20);
        return json(files.slice((page - 1) * per, page * per));
      }
      if (method === 'POST') {
        const file = form.file;
        const stored = { id: state.nextId++, name: file.name, size: file.size, browser_download_url: `https://gitee.com/yueshutech/smartsell/releases/download/x/${file.name}` };
        state.files.set(id, [...files, stored]);
        if (failUploadOnce?.(file.name)) { failUploadOnce = null; return json({ message: 'Bad Gateway' }, 502); }   // landed, but the answer was lost
        return json(stored, 201);
      }
      if (method === 'DELETE') { state.files.set(id, files.filter(item => item.id !== Number(match[2]))); return json(undefined, 204); }
    }
    return json({ message: `no route ${method} ${path}` }, 404);
  }
  return { fetch, calls, state };
}

const blob = bytes => async () => new Blob([new Uint8Array(bytes)]);
const files = [
  { name: 'SmartSell-Worker-0.3.0-mac-arm64.dmg', path: 'a.dmg', bytes: 4096 },
  { name: 'SmartSell-Worker-0.3.0-win-x64.exe', path: 'w.exe', bytes: 2048 },
  { name: 'latest-mac-arm64.json', path: 'l.json', bytes: 300 },
];
const opener = path => new Blob([new Uint8Array(files.find(file => file.path === path)?.bytes ?? 1)]);
const client = (fake, token = TOKEN) => giteeClient({ token, fetch: fake.fetch, sleep: async () => {} });
const sync = (fake, overrides = {}) => syncRelease({ client: client(fake), tag: 'worker-v0.3.0', files, name: 'SmartSell Worker 0.3.0', body: '新版 Worker。\n\n安裝到中樞。',
  commit: SHA, openBlob: opener, ...overrides });

test('a missing Gitee release is created for the tag at the GitHub commit, then every file is uploaded once', async () => {
  const fake = fakeGitee();
  const summary = await sync(fake);
  assert.equal(summary.created, true);
  assert.deepEqual(summary.uploaded, files.map(file => file.name));
  const create = fake.calls.find(call => call.method === 'POST' && call.path === '/releases');
  assert.deepEqual(create.form, { tag_name: 'worker-v0.3.0', name: 'SmartSell Worker 0.3.0', body: '新版 Worker。\n\n安裝到中樞。', target_commitish: SHA, prerelease: 'false', access_token: TOKEN });
  assert.deepEqual(fake.state.files.get(summary.release_id).map(file => [file.name, file.size]), files.map(file => [file.name, file.bytes]));
  // The documented order: look the release up by tag, create it, list its attach files, upload.
  assert.deepEqual(fake.calls.map(call => `${call.method} ${call.path.replace(/\d+/g, ':id')}`),
    ['GET /releases/tags/worker-v:id.:id.:id', 'POST /releases', 'GET /releases/:id/attach_files', ...files.map(() => 'POST /releases/:id/attach_files')]);
  assert.ok(fake.calls.every(call => call.token === TOKEN), 'every call authenticates');
});

test('a re-run fills only the gaps: same name and size is skipped, another size is replaced, notes already in CRLF are not rewritten', async () => {
  const fake = fakeGitee();
  const first = await sync(fake);
  // A broken earlier upload: the exe on Gitee has the wrong size; the json is missing.
  const stored = fake.state.files.get(first.release_id);
  fake.state.files.set(first.release_id, [stored[0], { ...stored[1], size: 99 }]);
  fake.calls.length = 0;
  const again = await sync(fake);
  assert.equal(again.created, false);
  assert.equal(again.notes_updated, false, 'Gitee returns the notes with CRLF; they are the same notes');
  assert.deepEqual([again.skipped, again.replaced, again.uploaded], [[files[0].name], [files[1].name], [files[2].name]]);
  assert.deepEqual(fake.calls.filter(call => call.method === 'DELETE').map(call => call.path), [`/releases/${first.release_id}/attach_files/${stored[1].id}`]);
  assert.deepEqual(fake.state.files.get(first.release_id).map(file => [file.name, file.size]).sort(), files.map(file => [file.name, file.bytes]).sort());
  // A third run does nothing at all.
  fake.calls.length = 0;
  const third = await sync(fake);
  assert.deepEqual([third.uploaded, third.replaced, third.skipped.length], [[], [], 3]);
  assert.ok(!fake.calls.some(call => call.method !== 'GET'), 'no writes');
});

test('changed GitHub notes or title update the Gitee release; a pre-release stays a pre-release', async () => {
  const fake = fakeGitee({ release: { id: 7, tag_name: 'worker-v0.3.0', name: 'old', body: 'old notes', target_commitish: SHA, prerelease: false } });
  const summary = await sync(fake, { prerelease: true });
  assert.equal(summary.notes_updated, true);
  const patch = fake.calls.find(call => call.method === 'PATCH');
  assert.equal(patch.path, '/releases/7');
  assert.deepEqual([patch.form.tag_name, patch.form.name, patch.form.prerelease], ['worker-v0.3.0', 'SmartSell Worker 0.3.0', 'true']);
});

test('files over Gitee\'s 100 MB limit are not uploaded; the Gitee notes link them to the GitHub release and the run warns', async () => {
  const fake = fakeGitee();
  const big = [...files, { name: 'SmartSell-Worker-0.3.0-mac-x64.zip', path: 'z.zip', bytes: 140 * MB }];
  const summary = await sync(fake, { files: big, openBlob: path => path === 'z.zip' ? assert.fail('the big file is never read') : opener(path) });
  assert.deepEqual(summary.too_large, ['SmartSell-Worker-0.3.0-mac-x64.zip']);
  assert.equal(summary.uploaded.length, 3);
  const notes = fake.state.releases[0].body.replaceAll('\r\n', '\n');
  assert.ok(notes.startsWith('新版 Worker。\n\n安裝到中樞。\n\n' + TOO_LARGE_MARK));
  assert.match(notes, /- \[SmartSell-Worker-0\.3\.0-mac-x64\.zip\]\(https:\/\/github\.com\/dp0304\/smartsell\/releases\/download\/worker-v0\.3\.0\/SmartSell-Worker-0\.3\.0-mac-x64\.zip\)（140\.0 MB）/);
  assert.match(summary.warnings.join('\n'), /超過 Gitee 的 100 MB 上限.*mac-x64\.zip/);
  // GVP projects may raise the limit; the note goes away on the next run once the file fits.
  const raised = await sync(fake, { files: big, maxFileBytes: 200 * MB, openBlob: path => path === 'z.zip' ? new Blob([new Uint8Array(1)]) : opener(path) });
  assert.equal(raised.notes_updated, true);
  assert.ok(!fake.state.releases[0].body.includes(TOO_LARGE_MARK));
  assert.equal(releaseNotes({ body: '', tag: 'worker-v1.0.0', tooLarge: [], githubRepo: 'dp0304/smartsell', maxFileMb: 100 }), 'SmartSell worker-v1.0.0', 'Gitee needs a body');
});

test('an upload whose answer is lost (502) is checked before trying again, so the file is there exactly once', async () => {
  const fake = fakeGitee({ failUploadOnce: name => name.endsWith('.exe') });
  const summary = await sync(fake);
  const stored = fake.state.files.get(summary.release_id);
  assert.equal(stored.filter(file => file.name.endsWith('.exe')).length, 1);
  assert.deepEqual(summary.uploaded, files.map(file => file.name));
});

test('errors say what happened and what to do, in Chinese and English, and never contain the token', async () => {
  const wrongToken = fakeGitee();
  await assert.rejects(syncRelease({ client: client(wrongToken, 'bad-token-456'), tag: 'worker-v0.3.0', files, commit: SHA, openBlob: opener }), error => {
    assert.ok(error instanceof GiteeError);
    assert.equal(error.status, 401);
    assert.match(error.message, /GITEE_TOKEN 無效或已過期.*私人令牌.*projects/);
    assert.match(error.message, /invalid or expired/);
    assert.ok(!error.message.includes('bad-token-456'));
    return true;
  });
  const forbidden = fakeGitee({ status: { 'POST /releases': { code: 403, message: `Forbidden for ${TOKEN}` } } });
  await assert.rejects(sync(forbidden), error => error.status === 403 && /不能寫入 yueshutech\/smartsell/.test(error.message) && !error.message.includes(TOKEN));
  const noTag = fakeGitee({ status: { 'POST /releases': { code: 400, message: 'Tag 不存在' } } });
  await assert.rejects(sync(noTag), error => /git push gitee/.test(error.message) && /Tag 不存在/.test(error.message));
  const quota = fakeGitee({ status: { 'POST /releases/:id/attach_files': { code: 400, message: '附件容量已超出限制' } } });
  await assert.rejects(sync(quota), error => /1 GB/.test(error.message) && /刪除舊版本的附件/.test(error.message));
  // 5xx is retried three times before giving up.
  const down = fakeGitee({ status: { 'GET /releases/tags/worker-v:id.:id.:id': { code: 503 } } });
  await assert.rejects(sync(down), error => error.status === 503 && /稍後重跑/.test(error.message));
  assert.equal(down.calls.length, 3);
  assert.throws(() => giteeClient({ token: '' }), /沒有 GITEE_TOKEN/);
  await assert.rejects(sync(fakeGitee(), { tag: 'worker v0.3.0; rm -rf /' }), /標籤名稱不正確/);
  await assert.rejects(sync(fakeGitee(), { files: [] }), /沒有要上傳的檔案/);
  await assert.rejects(sync(fakeGitee(), { commit: undefined }), /需要它的 commit/);
});

test('a Gitee tag on another commit than GitHub\'s is reported, not silently accepted', async () => {
  const fake = fakeGitee({ release: { id: 9, tag_name: 'worker-v0.3.0', name: 'SmartSell Worker 0.3.0', body: '新版 Worker。\n\n安裝到中樞。', target_commitish: 'b'.repeat(40), prerelease: false } });
  const summary = await sync(fake);
  assert.match(summary.warnings[0], /指向 bbbbbbbbbbbb，GitHub 的是 a39b2d7c0ffe/);
});

test('the command line: files come from --dir, the title and notes from gh release view, drafts are refused', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'smartsell-gitee-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'SmartSell-Worker-0.3.0-win-x64.exe'), Buffer.alloc(10));
  await writeFile(join(dir, 'latest-win-x64.json'), '{}');
  await writeFile(join(dir, '.DS_Store'), '');
  assert.deepEqual((await releaseFiles(dir)).map(file => [file.name, file.bytes]), [['latest-win-x64.json', 2], ['SmartSell-Worker-0.3.0-win-x64.exe', 10]]);
  const info = join(dir, '..', `${dir.split(/[\\/]/).at(-1)}-release.json`);
  t.after(() => rm(info, { force: true }));
  await writeFile(info, JSON.stringify({ name: 'SmartSell Worker 0.3.0', body: 'notes', isDraft: false, isPrerelease: false, tagName: 'worker-v0.3.0' }));
  const fake = fakeGitee();
  const lines = [];
  const summaryFile = join(dir, 'summary.md');
  const summary = await main(['--tag', 'worker-v0.3.0', '--dir', dir, '--github-release', info, '--commit', SHA],
    { GITEE_TOKEN: TOKEN, GITHUB_REPOSITORY: 'dp0304/smartsell', GITHUB_STEP_SUMMARY: summaryFile }, { fetch: fake.fetch, out: line => lines.push(line) });
  assert.deepEqual(summary.uploaded, ['latest-win-x64.json', 'SmartSell-Worker-0.3.0-win-x64.exe']);
  assert.match(lines.at(-1), /上傳 2.*https:\/\/gitee\.com\/yueshutech\/smartsell\/releases\/tag\/worker-v0\.3\.0/);
  assert.match(await readFile(summaryFile, 'utf8'), /### Gitee Release \[worker-v0\.3\.0\]/);
  assert.ok(lines.every(line => !line.includes(TOKEN)));

  await writeFile(info, JSON.stringify({ name: 'x', body: '', isDraft: true, tagName: 'worker-v0.3.0' }));
  await assert.rejects(main(['--tag', 'worker-v0.3.0', '--dir', dir, '--github-release', info, '--commit', SHA], { GITEE_TOKEN: TOKEN }, { fetch: fake.fetch, out: () => {} }),
    /還是草稿.*Publish/);
  assert.throws(() => parseArgs(['--tag', 'worker-v0.3.0']), /用法/);
  assert.throws(() => parseArgs(['--tag', 't', '--dir', '.', '--commit', 'main']), /40 字元/);
  assert.equal(parseArgs(['--tag', 't', '--dir', '.'], { GITEE_REPO: 'me/fork', GITEE_MAX_FILE_MB: '200' }).maxFileMb, 200);
  assert.equal(parseArgs(['--tag', 't', '--dir', '.'], { GITEE_REPO: 'me/fork' }).repo, 'me/fork');
});

test('workflows: the Gitee job runs only on a published worker-v release, builds nothing, skips without GITEE_TOKEN and can run by hand', async () => {
  const release = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
  const gitee = await readFile(new URL('../.github/workflows/gitee-release.yml', import.meta.url), 'utf8');
  const jobs = release.slice(release.indexOf('\njobs:\n'));
  const job = name => {
    const start = jobs.indexOf(`\n  ${name}:\n`);
    assert.ok(start >= 0, `job ${name}`);
    const next = jobs.slice(start + 1).search(/\n {2}\S[^\n]*:\n/);
    return jobs.slice(start, next < 0 ? undefined : start + 1 + next);
  };
  assert.match(release, /\n {2}release:\n {4}types: \[published\]\n/);
  assert.match(job('build'), /if: github\.event_name != 'release'/, 'publishing does not rebuild');
  assert.match(job('release'), /if: github\.event_name == 'push' && startsWith\(github\.ref, 'refs\/tags\/worker-v'\)/, 'the draft is only made on the tag push');
  const sync = job('gitee');
  assert.match(sync, /if: github\.event_name == 'release' && startsWith\(github\.event\.release\.tag_name, 'worker-v'\)/);
  assert.match(sync, /uses: \.\/\.github\/workflows\/gitee-release\.yml/);
  assert.doesNotMatch(sync, /needs:/, 'a job of its own, so it can be re-run alone');
  assert.match(sync, /GITEE_TOKEN: \$\{\{ secrets\.GITEE_TOKEN \}\}/);
  assert.match(gitee, /\n {2}workflow_call:\n/);
  assert.match(gitee, /\n {2}workflow_dispatch:\n {4}inputs:\n {6}tag:\n/);
  assert.match(gitee, /if \[ -z "\$GITEE_TOKEN" \]; then\n\s+echo "::notice title=Gitee sync skipped::/);
  assert.equal((gitee.match(/if: steps\.token\.outputs\.skip != 'true'/g) ?? []).length, 4, 'every later step is skipped without the token');
  assert.match(gitee, /gh release download "\$TAG"/);
  assert.match(gitee, /node scripts\/gitee-release\.mjs --tag "\$TAG"/);
  assert.doesNotMatch(gitee, /run:[^\n]*\$\{\{\s*inputs\./, 'the tag reaches the shell only through env');
  assert.match(gitee, /permissions:\n {2}contents: read\n/);
});
