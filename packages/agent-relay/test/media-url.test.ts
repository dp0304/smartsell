import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { createHubApi } from '../src/hub-api.ts';
import { createMediaUploadHandler, parseMediaUploadArgs, RELAY_FIELDS } from '../src/media-upload.ts';
import { runRelay } from '../src/relay.ts';
import { downloadFilename, pruneStaleDownloads, URL_TEMP_PREFIX } from '../src/url-download.ts';
import { fakeMp4, sha256, startHub, type Hub } from './fixtures/hub.ts';
import { toolInputSchema } from '../../../apps/server/src/modules/posting/schemas.ts';

type Json = Record<string, any>;
const MiB = 1024 * 1024;
const noProbe = async () => ({ width: 1080, height: 1920, duration_seconds: 12.5, video_codec: 'h264' });
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const call = { notify: () => undefined };
const PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(200, 7)]);

/** A local file host; `routes` decides each answer. Records every request path. */
async function fileHost(t: TestContext, routes: Record<string, (request: IncomingMessage, response: ServerResponse) => void>) {
  const seen: string[] = [];
  const server = createServer((request, response) => {
    const path = new URL(request.url!, 'http://x').pathname;
    seen.push(path);
    const route = routes[path];
    if (!route) { response.writeHead(404, { 'content-type': 'text/html' }); return response.end('<html>not found</html>'); }
    route(request, response);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { origin, seen, url: (path: string) => `${origin}${path}` };
}

const send = (body: Buffer, headers: Record<string, string | number> = { 'content-type': 'video/mp4' }) => (_request: IncomingMessage, response: ServerResponse) => {
  response.writeHead(200, { 'content-length': body.length, ...headers });
  response.end(body);
};

async function tempDir(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'smartsell-url-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const leftovers = async (dir: string) => (await readdir(dir)).filter(name => name.startsWith(URL_TEMP_PREFIX));

function handler(hub: Hub, dir: string, extra: Partial<Parameters<typeof createMediaUploadHandler>[0]> = {}) {
  const background: Promise<unknown>[] = [];
  const uploads = createMediaUploadHandler({ api: createHubApi({ hubOrigin: hub.origin, token: hub.token }), pollMs: 20, tempDir: dir,
    tuning: { initialChunksPerPart: 2, concurrency: 2, fastMs: 0 }, onBackground: work => background.push(work), ...extra });
  return { ...uploads, background };
}
const error = (result: { isError?: boolean; structuredContent: Json }) => {
  assert.equal(result.isError, true, JSON.stringify(result.structuredContent));
  return result.structuredContent.error as { code: string; message: string; details?: Json };
};

async function storedSha(hub: Hub) {
  const [file] = await hub.rows('file_object');
  const { stream } = await hub.storage.read(String(file.storage_key));
  const parts: Buffer[] = [];
  for await (const chunk of stream) parts.push(chunk as Buffer);
  return sha256(Buffer.concat(parts));
}

test('url arguments: http(s) only, no user:password@, never together with path; the relay fields are hub schema fields', () => {
  assert.equal(parseMediaUploadArgs({ url: 'https://cdn.example.com/a.mp4' }).url?.href, 'https://cdn.example.com/a.mp4');
  for (const [args, pattern] of [
    [{ url: 'ftp://example.com/a.mp4' }, /only http/], [{ url: 'file:///etc/passwd' }, /only http/], [{ url: 'https://me:secret@example.com/a.mp4' }, /user name or password/],
    [{ url: 'not a link' }, /http:\/\/ or https:\/\//], [{ url: 'https://example.com/a.mp4', path: '/tmp/a.mp4' }, /either path .* or url/], [{}, /path is required/],
  ] as const) {
    assert.throws(() => parseMediaUploadArgs(args), (thrown: Json) => thrown.code === 'INVALID_ARGUMENTS' && pattern.test(thrown.message), JSON.stringify(args));
  }
  // The relay checks its own form against the hub's media_upload schema (§6.3 step 1).
  const properties = Object.keys((toolInputSchema('media_upload') as { properties: Json }).properties);
  for (const field of RELAY_FIELDS) assert.ok(properties.includes(field), field);
});

test('success: the relay downloads the link on this computer, uploads it in hashed parts, and removes the temp file', async t => {
  const hub = await startHub(t, { prepare: { probe: noProbe } });
  const bytes = fakeMp4(5 * MiB + 321, 3);
  const host = await fileHost(t, {
    '/clips/lure%20test.mp4': send(bytes),
    // octet-stream passes only because the magic number is a supported type; the file name comes from Content-Disposition.
    '/download': send(PNG, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="cover.png"' }),
  });
  const dir = await tempDir(t);
  const uploads = handler(hub, dir);
  const notices: Json[] = [];
  const result = await uploads.handle({ url: host.url('/clips/lure%20test.mp4'), title: 'Lure', wait_seconds: 40 }, { progressToken: 'p', notify: notice => notices.push(notice) });
  assert.equal(result.isError, undefined, JSON.stringify(result.structuredContent));
  const output = result.structuredContent as Json;
  assert.deepEqual([output.status, output.filename, output.bytes, output.sha256, output.kind], ['ready', 'lure test.mp4', bytes.length, sha256(bytes), 'video']);
  assert.equal(await storedSha(hub), sha256(bytes), 'the hub stored exactly the downloaded bytes');
  // Progress: download first, then upload, always increasing, over twice the size once the size is known.
  const values = notices.map(notice => notice.params.progress as number);
  assert.ok(values.length >= 4 && values.every((value, index) => index === 0 || value > values[index - 1]), JSON.stringify(values));
  assert.ok(notices.some(notice => /^Downloading from 127\.0\.0\.1:\d+: \d+%$/.test(notice.params.message)));
  assert.ok(notices.some(notice => notice.params.total === bytes.length * 2 && /^Uploading lure test\.mp4/.test(notice.params.message)));
  assert.deepEqual(await leftovers(dir), [], 'temp file removed after the upload');

  const image = await uploads.handle({ url: host.url('/download') }, call);
  assert.deepEqual([image.structuredContent.status, image.structuredContent.filename, image.structuredContent.mime], ['ready', 'cover.png', 'image/png']);
  assert.deepEqual(await leftovers(dir), []);
  assert.equal(downloadFilename(new URL('https://x.example/watch'), null, { mime: 'video/mp4', kind: 'video' }), 'watch.mp4');
  assert.equal(downloadFilename(new URL('https://x.example/'), "attachment; filename*=UTF-8''%E8%B7%AF%E4%BA%9E.mov", { mime: 'video/quicktime', kind: 'video' }), '路亞.mov');
});

test('wrong type: web pages, JSON, text and unsupported files are refused with a clear message and leave no temp file', async t => {
  const hub = await startHub(t);
  const html = Buffer.from('<!doctype html><html><body>Please sign in</body></html>');
  const host = await fileHost(t, {
    '/page': send(html, { 'content-type': 'text/html; charset=utf-8' }),
    '/api': send(Buffer.from('{"error":"expired"}'), { 'content-type': 'application/json' }),
    '/text': send(Buffer.from('Access denied'), { 'content-type': 'text/plain' }),
    '/disguised': send(html, { 'content-type': 'application/octet-stream' }),
    '/zip': send(Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), Buffer.alloc(100)]), { 'content-type': 'application/octet-stream' }),
    '/liar': send(Buffer.from('this is not a video at all, only words. '.repeat(4)), { 'content-type': 'video/mp4' }),
    '/pdf': send(Buffer.from('%PDF-1.7'), { 'content-type': 'application/pdf' }),
    '/empty': send(Buffer.alloc(0), { 'content-type': 'video/mp4' }),
    '/gone': (_request, response) => { response.writeHead(403, { 'content-type': 'text/html' }); response.end('<html>forbidden</html>'); },
  });
  const dir = await tempDir(t);
  const uploads = handler(hub, dir);
  const cases: [string, string, RegExp][] = [
    ['/page', 'URL_NOT_MEDIA', /web page \(text\/html\), often a sign-in, preview or error page/],
    ['/api', 'URL_NOT_MEDIA', /JSON \(application\/json\), often an error from an API/],
    ['/text', 'URL_NOT_MEDIA', /text \(text\/plain\)/],
    ['/disguised', 'URL_NOT_MEDIA', /web page/],
    ['/zip', 'UPLOAD_TYPE_UNSUPPORTED', /not an mp4, mov, webm, jpeg, png, webp or gif/],
    ['/liar', 'UPLOAD_TYPE_UNSUPPORTED', /detected from its content/],
    ['/pdf', 'URL_NOT_MEDIA', /application\/pdf, not a video or image/],
    ['/empty', 'URL_NOT_MEDIA', /not a video or image/],
    ['/gone', 'URL_HTTP_ERROR', /HTTP 403/],
  ];
  for (const [path, code, message] of cases) {
    const failure = error(await uploads.handle({ url: host.url(path) }, call));
    assert.equal(failure.code, code, path);
    assert.match(failure.message, message, path);
    assert.ok(typeof failure.details?.owner_message === 'string' && /[一-鿿]/.test(failure.details.owner_message), `${path}: zh-Hant owner message`);
  }
  assert.deepEqual(await leftovers(dir), []);
  assert.equal((await hub.rows('media_upload_session')).length, 0, 'nothing reached the hub');
});

test('size cap: Content-Length over the cap stops before the body; a body without length is counted while streaming; the hub limit applies when lower', async t => {
  const hub = await startHub(t, { maxUploadBytes: 3 * MiB });
  let streamed = 0;
  const host = await fileHost(t, {
    '/big': (_request, response) => {
      response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': 10 * MiB });
      response.write(fakeMp4(64 * 1024));
      // Never finishes on its own: the relay must stop without reading the rest.
    },
    '/chunked': (_request, response) => {
      response.writeHead(200, { 'content-type': 'video/mp4' });
      const piece = fakeMp4(256 * 1024);
      void (async () => {
        // No Content-Length (chunked): only counting while streaming can stop it.
        while (streamed < 8 * MiB && !response.destroyed) {
          streamed += piece.length;
          if (!response.write(piece)) await new Promise(resolve => { response.once('drain', resolve); response.once('close', resolve); });
        }
        response.end();
      })();
    },
    '/hub-limit': send(fakeMp4(3 * MiB + 1)),
  });
  const dir = await tempDir(t);
  const uploads = handler(hub, dir, { urlLimits: { maxBytes: 2 * MiB } });
  const declared = error(await uploads.handle({ url: host.url('/big') }, call));
  assert.equal(declared.code, 'URL_TOO_LARGE');
  assert.match(declared.message, /--url-max-bytes/);
  assert.equal(declared.details?.max_download_bytes, 2 * MiB);
  const counted = error(await uploads.handle({ url: host.url('/chunked') }, call));
  assert.equal(counted.code, 'URL_TOO_LARGE');
  assert.ok(streamed < 8 * MiB, `stopped early (${streamed} bytes sent)`);
  // The relay allows 4 GiB by default, but this hub accepts only 3 MiB.
  const hubLimited = error(await handler(hub, dir).handle({ url: host.url('/hub-limit') }, call));
  assert.deepEqual([hubLimited.code, hubLimited.details?.max_upload_bytes], ['UPLOAD_TOO_LARGE', 3 * MiB]);
  assert.deepEqual(await leftovers(dir), []);
});

test('redirects: up to 5 are followed, each one checked again; a 6th, a non-http target or user:password@ is refused', async t => {
  const hub = await startHub(t, { prepare: { probe: noProbe } });
  const bytes = fakeMp4(MiB + 5, 9);
  const hop = (to: string, status = 302) => (_request: IncomingMessage, response: ServerResponse) => { response.writeHead(status, { location: to }); response.end(); };
  const host = await fileHost(t, {
    '/file.mp4': send(bytes),
    '/r1': hop('/r2', 301), '/r2': hop('/r3', 307), '/r3': hop('/r4', 308), '/r4': hop('/r5', 303), '/r5': hop('/file.mp4'),
    '/r0': hop('/r1'),
    '/to-ftp': hop('ftp://127.0.0.1/file.mp4'),
    '/to-secret': hop('http://user:pass@127.0.0.1/file.mp4'),
    '/nowhere': (_request, response) => { response.writeHead(302); response.end(); },
  });
  const dir = await tempDir(t);
  const uploads = handler(hub, dir);
  const five = await uploads.handle({ url: host.url('/r1') }, call);
  assert.deepEqual([five.structuredContent.status, five.structuredContent.filename], ['ready', 'file.mp4'], JSON.stringify(five.structuredContent));
  assert.deepEqual(host.seen, ['/r1', '/r2', '/r3', '/r4', '/r5', '/file.mp4']);
  const six = error(await uploads.handle({ url: host.url('/r0') }, call));
  assert.equal(six.code, 'URL_TOO_MANY_REDIRECTS');
  assert.equal(host.seen.filter(path => path === '/file.mp4').length, 1, 'the sixth redirect is not followed');
  assert.equal(error(await uploads.handle({ url: host.url('/to-ftp') }, call)).code, 'URL_NOT_ALLOWED');
  const secret = error(await uploads.handle({ url: host.url('/to-secret') }, call));
  assert.equal(secret.code, 'URL_NOT_ALLOWED');
  assert.match(secret.message, /user name or password/);
  assert.equal(error(await uploads.handle({ url: host.url('/nowhere') }, call)).code, 'URL_HTTP_ERROR');
  assert.deepEqual(await leftovers(dir), []);
});

test('timeout: a download that stalls past the total time is stopped and its partial temp file removed', async t => {
  const hub = await startHub(t);
  const host = await fileHost(t, {
    '/stall': (_request, response) => { response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': 4 * MiB }); response.write(fakeMp4(128 * 1024)); },
    '/silent': () => undefined,
  });
  const dir = await tempDir(t);
  const uploads = handler(hub, dir, { urlLimits: { timeoutMs: 400 } });
  const started = Date.now();
  const stalled = error(await uploads.handle({ url: host.url('/stall'), wait_seconds: 10 }, call));
  assert.equal(stalled.code, 'URL_TIMEOUT');
  assert.ok(Date.now() - started < 5000);
  assert.match(stalled.message, /did not finish within 0 seconds|did not finish within/);
  assert.equal(error(await uploads.handle({ url: host.url('/silent'), wait_seconds: 10 }, call)).code, 'URL_TIMEOUT', 'no headers at all');
  assert.deepEqual(await leftovers(dir), []);
});

test('downloading past wait_seconds: no media_id yet, a second call joins the same download, the background upload cleans up', async t => {
  const hub = await startHub(t, { prepare: { probe: noProbe } });
  const bytes = fakeMp4(2 * MiB + 9, 21);
  const host = await fileHost(t, {
    '/slow.mp4': (_request, response) => {
      response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': bytes.length });
      let offset = 0;
      const timer = setInterval(() => {
        response.write(bytes.subarray(offset, offset + 256 * 1024));
        offset += 256 * 1024;
        if (offset >= bytes.length) { clearInterval(timer); response.end(); }
      }, 150);
      response.on('close', () => clearInterval(timer));
    },
  });
  const dir = await tempDir(t);
  const uploads = handler(hub, dir);
  const first = await uploads.handle({ url: host.url('/slow.mp4'), wait_seconds: 0 }, call);
  const early = first.structuredContent as Json;
  assert.deepEqual([early.status, early.media_id, early.continues_in_background, early.source_host], ['downloading', null, false, new URL(host.origin).host]);
  assert.ok(early.bytes === null || early.bytes === bytes.length, 'the size once Content-Length arrived');
  assert.match(first.content[1].text, /Call media_upload again with the same url/);
  const second = await uploads.handle({ url: host.url('/slow.mp4'), wait_seconds: 30 }, call);
  assert.equal(second.structuredContent.status, 'ready', JSON.stringify(second.structuredContent));
  assert.deepEqual(host.seen, ['/slow.mp4'], 'downloaded once');
  assert.deepEqual(await leftovers(dir), []);

  // Nobody calls again: when the download finishes, the relay starts the upload itself, and removes the file when it is done.
  const other = fakeMp4(MiB + 3, 22);
  const lone = await fileHost(t, { '/lone.mp4': (_request, response) => { response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': other.length });
    setTimeout(() => response.end(other), 300); } });
  const alone = await uploads.handle({ url: lone.url('/lone.mp4'), wait_seconds: 0 }, call);
  assert.equal(alone.structuredContent.status, 'downloading');
  await uploads.idle();
  assert.deepEqual(await leftovers(dir), []);
  const sessions = await hub.rows('media_upload_session');
  assert.ok(sessions.some(row => row.sha256 === sha256(other) && row.status === 'ready'), 'uploaded without a second call');
  const again = await uploads.handle({ url: lone.url('/lone.mp4') }, call);
  assert.deepEqual([again.structuredContent.status, again.structuredContent.deduplicated], ['ready', true]);
});

test('stale temp files older than 24 hours are pruned on the next url upload; fresh ones and other files stay', async t => {
  const dir = await tempDir(t);
  const old = join(dir, `${URL_TEMP_PREFIX}old`);
  const fresh = join(dir, `${URL_TEMP_PREFIX}fresh`);
  const other = join(dir, 'unrelated-old');
  for (const path of [old, fresh, other]) await writeFile(path, 'x');
  const dayAgo = new Date(Date.now() - 25 * 3_600_000);
  await utimes(old, dayAgo, dayAgo);
  await utimes(other, dayAgo, dayAgo);
  assert.deepEqual(await pruneStaleDownloads(dir), [old]);
  assert.deepEqual((await readdir(dir)).sort(), [`${URL_TEMP_PREFIX}fresh`, 'unrelated-old']);
  assert.deepEqual(await pruneStaleDownloads(join(dir, 'missing')), [], 'never throws');

  // The handler prunes on its first url call.
  const hub = await startHub(t);
  await utimes(fresh, dayAgo, dayAgo);
  const host = await fileHost(t, { '/page': send(Buffer.from('<html></html>'), { 'content-type': 'text/html' }) });
  await handler(hub, dir).handle({ url: host.url('/page') }, call);
  await sleep(50);
  assert.deepEqual(await readdir(dir), ['unrelated-old']);
});

test('through the stdio relay: {url} is handled on this computer, never forwarded to the hub', async t => {
  const hub = await startHub(t, { prepare: { probe: noProbe } });
  const bytes = fakeMp4(MiB + 11, 31);
  const host = await fileHost(t, { '/v.mp4': send(bytes) });
  const forwarded: string[] = [];
  const counting: typeof fetch = (input, init) => { forwarded.push(new URL(String(input instanceof Request ? input.url : input)).pathname); return fetch(input, init); };
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const output: Json[] = [];
  let buffer = '';
  stdout.on('data', chunk => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) !== -1) { output.push(JSON.parse(buffer.slice(0, index))); buffer = buffer.slice(index + 1); }
  });
  const dir = await tempDir(t);
  const done = runRelay({ hubOrigin: hub.origin, token: hub.token, stdin, stdout, stderr: new PassThrough(), fetch: counting, pollMs: 20, tempDir: dir });
  stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'media_upload', arguments: { url: host.url('/v.mp4') } } })}\n`);
  while (!output.some(item => item.id === 1)) await sleep(20);
  stdin.end();
  await done;
  const reply = output.find(item => item.id === 1)!;
  assert.equal(reply.result.structuredContent.status, 'ready', JSON.stringify(reply));
  assert.ok(!forwarded.includes('/mcp'), 'the url form never reaches /mcp');
  assert.ok(forwarded.includes('/api/v1/agent/uploads'), 'it uses the upload API');
  assert.deepEqual(await leftovers(dir), []);
});
