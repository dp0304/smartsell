// E53: WorkBuddy's connector token form passes the hub address and the agent token to the stdio relay as environment
// variables (SMARTSELL_HUB_URL, SMARTSELL_TOKEN); flags and config.json still win.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RELAY_ENV, loadRelaySettings } from '../src/cli.ts';

const token = `ss_command_${'c'.repeat(64)}`;
const other = `ss_command_${'d'.repeat(64)}`;
const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const home = '/home/owner';

async function tempDir(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'smartsell-relay-env-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('without flags the relay takes the hub and the token from SMARTSELL_HUB_URL and SMARTSELL_TOKEN', async () => {
  assert.deepEqual(RELAY_ENV, { hub: 'SMARTSELL_HUB_URL', token: 'SMARTSELL_TOKEN' });
  const settings = await loadRelaySettings([], { env: { SMARTSELL_HUB_URL: ' https://hub.tail1234.ts.net/ ', SMARTSELL_TOKEN: `${token}\n` }, homeDir: home });
  assert.deepEqual(settings, { hubOrigin: 'https://hub.tail1234.ts.net', token, dataDir: join(home, '.smartsell'), urlLimits: {} });
  // The MCP address from the Agent page works too.
  assert.equal((await loadRelaySettings([], { env: { SMARTSELL_HUB_URL: 'https://hub.tail1234.ts.net/mcp', SMARTSELL_TOKEN: token }, homeDir: home })).hubOrigin,
    'https://hub.tail1234.ts.net');
});

test('the environment never overrides flags or config.json, and bad values fail with an owner message', async t => {
  const dir = await tempDir(t);
  const file = join(dir, 'token');
  await writeFile(file, `${other}\n`, { mode: 0o600 });
  await chmod(file, 0o600);
  const env = { SMARTSELL_HUB_URL: 'https://env.tail1234.ts.net', SMARTSELL_TOKEN: token };
  const flags = await loadRelaySettings(['--hub', 'https://flag.tail1234.ts.net', '--token-file', file], { env });
  assert.deepEqual([flags.hubOrigin, flags.token], ['https://flag.tail1234.ts.net', other]);
  const hubFlagOnly = await loadRelaySettings(['--hub', 'https://flag.tail1234.ts.net'], { env, homeDir: home });
  assert.deepEqual([hubFlagOnly.hubOrigin, hubFlagOnly.token], ['https://flag.tail1234.ts.net', token], 'a missing --token-file falls back to SMARTSELL_TOKEN');
  await writeFile(join(dir, 'config.json'), JSON.stringify({ hub_origin: 'https://app.tail1234.ts.net' }));
  await writeFile(join(dir, 'credential'), `${other}\n`, { mode: 0o600 });
  await chmod(join(dir, 'credential'), 0o600);
  const app = await loadRelaySettings([], { defaultConfigPath: join(dir, 'config.json'), env });
  assert.deepEqual([app.hubOrigin, app.token], ['https://app.tail1234.ts.net', other], 'App mode keeps its own config');

  await assert.rejects(loadRelaySettings([], { env: { SMARTSELL_TOKEN: token } }), (error: Error & { ownerMessage?: string }) =>
    /SMARTSELL_HUB_URL is missing/.test(error.message) && /缺少 SmartSell 中樞位址/.test(error.ownerMessage ?? ''));
  await assert.rejects(loadRelaySettings([], { env: { SMARTSELL_HUB_URL: 'https://hub.tail1234.ts.net', SMARTSELL_TOKEN: 'paste-here' } }),
    (error: Error & { ownerMessage?: string }) => /does not hold a SmartSell agent token/.test(error.message) && /ss_command_/.test(error.ownerMessage ?? ''));
  await assert.rejects(loadRelaySettings([], { env: { SMARTSELL_HUB_URL: 'https://hub.tail1234.ts.net' } }), /SMARTSELL_TOKEN/);
  await assert.rejects(loadRelaySettings([], { env: { SMARTSELL_HUB_URL: 'http://hub.tail1234.ts.net', SMARTSELL_TOKEN: token } }), /https/);
  await assert.rejects(loadRelaySettings([], { env: {} }), /SMARTSELL_HUB_URL and SMARTSELL_TOKEN/);
});

test('npx-style start: the relay process with only the two variables forwards initialize to the hub with the token', async t => {
  let authorization = '';
  const server = createServer(async (request, response) => {
    authorization = String(request.headers.authorization ?? '');
    let body = '';
    for await (const chunk of request) body += chunk;
    const message = JSON.parse(body);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-11-25', serverInfo: { name: 'smartsell', version: '0.1.0' }, capabilities: {} } }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const dir = await tempDir(t);
  const child = spawn(process.execPath, [join(packageRoot, 'src', 'main.ts')], {
    // HOME points at a temporary folder: the relay only derives its data folder from it and writes nothing there.
    env: { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, [RELAY_ENV.hub]: `http://127.0.0.1:${(server.address() as { port: number }).port}`, [RELAY_ENV.token]: token },
  });
  let out = '';
  let errors = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => { out += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { errors += chunk; });
  child.stdin.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', clientInfo: { name: 'workbuddy', version: '1' }, capabilities: {} } })}\n`);
  const code = await new Promise(resolve => child.once('exit', resolve));
  assert.equal(code, 0, errors);
  assert.equal(JSON.parse(out.trim()).result.serverInfo.name, 'smartsell');
  assert.equal(authorization, `Bearer ${token}`);
});
