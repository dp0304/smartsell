import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import test from 'node:test';
import { requestConnection } from '../src/connect-request.ts';
import { validateHubOrigin } from '../src/hub-connection.ts';

const sink = () => { const lines: string[] = []; return { lines, stream: new Writable({ write(chunk, _encoding, done) { lines.push(String(chunk)); done(); } }) }; };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('E64 --request asks the hub, prints the code for the owner, waits for 核准 and writes the token file with mode 600', async () => {
  const home = mkdtempSync(join(tmpdir(), 'relay-request-'));
  const out = sink();
  const calls: string[] = [];
  let polls = 0;
  const fetcher = (async (url: URL, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url.pathname}`);
    if (init?.method === 'POST') {
      assert.deepEqual(JSON.parse(String(init.body)), { client: 'codex', label: 'Codex 在 MacBook' });
      return json(201, { data: { request_id: 'r1', poll_secret: 's1', code: 'K7M2QX', approve_url: 'http://100.94.249.83:3401/' } });
    }
    assert.equal((init?.headers as Record<string, string>)['x-poll-secret'], 's1');
    polls++;
    return json(200, { data: polls < 2 ? { status: 'pending' } : { status: 'approved', token: `ss_command_${'a'.repeat(80)}` } });
  }) as typeof fetch;
  const result = await requestConnection({ hub: 'http://100.94.249.83:3401', name: 'Codex 在 MacBook', client: 'codex', stdout: out.stream, fetch: fetcher,
    homeDir: home, intervalMs: 0, sleep: async () => {} });
  const tokenFile = join(home, '.smartsell', 'token');
  assert.equal(result.tokenFile, tokenFile);
  assert.equal(readFileSync(tokenFile, 'utf8').trim(), `ss_command_${'a'.repeat(80)}`);
  if (process.platform !== 'win32') assert.equal(statSync(tokenFile).mode & 0o777, 0o600);
  assert.match(out.lines.join(''), /核准代碼 K7M2QX/);
  assert.doesNotMatch(out.lines.join(''), /ss_command_/, 'the token is never printed');
  assert.deepEqual(calls, ['POST /api/v1/agent-connect-requests', 'GET /api/v1/agent-connect-requests/r1', 'GET /api/v1/agent-connect-requests/r1']);
});

test('E64 --request stops on 拒絕, on an expired request and when nobody approves in time', async () => {
  const start = json(201, { data: { request_id: 'r1', poll_secret: 's1', code: 'K7M2QX', approve_url: 'http://127.0.0.1:3401/' } });
  const run = (poll: () => Response, waitMs = 60_000) => requestConnection({ hub: 'http://127.0.0.1:3401', stdout: sink().stream, homeDir: mkdtempSync(join(tmpdir(), 'relay-request-')),
    fetch: (async (_url: URL, init?: RequestInit) => init?.method === 'POST' ? start.clone() : poll()) as typeof fetch, intervalMs: 0, waitMs, sleep: async () => {} });
  await assert.rejects(run(() => json(200, { data: { status: 'denied' } })), /denied/);
  await assert.rejects(run(() => json(404, { error: { code: 'not_found' } })), /expired/);
  await assert.rejects(run(() => json(200, { data: { status: 'pending' } }), 0), /approved the request in time/);
});

test('E64 the relay accepts http only for this computer or a Tailscale address', () => {
  assert.equal(validateHubOrigin('http://100.94.249.83:3401'), 'http://100.94.249.83:3401');
  assert.equal(validateHubOrigin('http://127.0.0.1:3401'), 'http://127.0.0.1:3401');
  assert.throws(() => validateHubOrigin('http://192.168.1.20:3401'));
  assert.throws(() => validateHubOrigin('http://hub.tail1234.ts.net'));
});
