// E57 machine proxy on the Worker: only platform hosts are proxied (PAC), the launch flags of a dedicated profile's Chrome,
// the tunnel and 「測試連線」 against local HTTP CONNECT and SOCKS5 proxies (with and without the right password), the
// local forwarder for passwords Chrome cannot use, and the manager — which never sends the password to the hub.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { after, before, describe, test } from 'node:test';
import { MACHINE_PROXY_OFF, PROXY_PLATFORM_HOSTS, type MachineProxyReport, type MachineProxySettings } from '../../packages/contracts/src/index.ts';
import { proxyFlags } from '../../apps/connector-desktop/src/chrome.ts';
import { LocalForwarder, platformHostAllowed } from '../../apps/connector-desktop/src/proxy/forwarder.ts';
import { ProxyManager } from '../../apps/connector-desktop/src/proxy/manager.ts';
import { chromeProxyArgs, pacDirective, pacScript, proxyPlan } from '../../apps/connector-desktop/src/proxy/pac.ts';
import { probeProxy, type ProbeTarget } from '../../apps/connector-desktop/src/proxy/probe.ts';
import { memorySecrets } from '../../apps/connector-desktop/src/proxy/secrets.ts';
import { openTunnel, ProxyError } from '../../apps/connector-desktop/src/proxy/tunnel.ts';
import { chromeLauncher } from '../../apps/connector-desktop/src/runtime/profiles.ts';
import { fixtureCertificate, startHttpProxy, startSocks5Proxy, startTlsTarget, type FakeProxy } from './fakes/proxies.ts';

/** Evaluates a PAC script the way Chrome does (FindProxyForURL with dnsDomainIs). */
function pac(script: string) {
  const sandbox: Record<string, unknown> = { dnsDomainIs: (host: string, domain: string) => host.length >= domain.length && host.endsWith(domain) };
  runInNewContext(script, sandbox);
  return (host: string) => (sandbox.FindProxyForURL as (url: string, host: string) => string)(`https://${host}/`, host);
}

test('PAC: only the platform hosts and their subdomains go through the proxy; the hub, the tailnet and every other site go DIRECT', () => {
  const find = pac(pacScript(pacDirective('http', 'proxy.corp.example', 3128)));
  for (const host of ['x.com', 'api.x.com', 'upload.x.com', 'twitter.com', 'pbs.twimg.com', 'video.twimg.com', 't.co', 'www.tiktok.com', 'webcast.tiktok.com',
    'mcs-sg.tiktokv.com', 'sf16-website-login.neutral.ttwstatic.com', 'lf16-cdn-tos.tiktokcdn-us.com', 'tos-alisg-v.byteoversea.com', 'X.COM']) {
    assert.equal(find(host), 'PROXY proxy.corp.example:3128', host);
  }
  for (const host of ['hub.tail1234.ts.net', '100.64.0.7', 'google.com', 'accounts.google.com', 'evilx.com', 'x.com.evil.example', 'nottiktok.com', 'github.com', 'localhost']) {
    assert.equal(find(host), 'DIRECT', host);
  }
  assert.equal(pac(pacScript(pacDirective('socks5', '10.0.0.2', 1080)))('x.com'), 'SOCKS5 10.0.0.2:1080');
  assert.equal(pac(pacScript(pacDirective('https', 'fd00::1', 443)))('x.com'), 'HTTPS [fd00::1]:443');
});

test('PAC is built from validated values only: no script can be injected through the host, port or host list', () => {
  for (const host of ["x.com'); alert(1); //", 'http://proxy.example', 'proxy.example/path', 'a b', '', '*.example.com']) {
    assert.throws(() => pacDirective('http', host, 8080), TypeError, host);
  }
  for (const port of [0, 65_536, 80.5, Number.NaN]) assert.throws(() => pacDirective('http', 'proxy.example', port), TypeError, String(port));
  assert.throws(() => pacScript('PROXY a:1; DIRECT'), TypeError);
  assert.throws(() => pacScript('PROXY a:1', ["x.com\"];alert(1);//"]), TypeError);
  assert.deepEqual([...PROXY_PLATFORM_HOSTS].sort(), ['byteoversea.com', 'ibytedtos.com', 'ibyteimg.com', 'muscdn.com', 't.co', 'tiktok.com', 'tiktokcdn-eu.com',
    'tiktokcdn-us.com', 'tiktokcdn.com', 'tiktokv.com', 'tiktokv.us', 'tiktokw.us', 'ttwstatic.com', 'twimg.com', 'twitter.com', 'x.com']);
});

test('route: no password → the PAC points at the proxy; a password Chrome can answer → the extension; SOCKS5 or a dedicated profile → the local forwarder', () => {
  const http = { scheme: 'http' as const, host: 'proxy.example', port: 3128, username: 'ann' };
  assert.deepEqual(proxyPlan({ ...http, username: null }, 'own_chrome', false, () => 1), { directive: 'PROXY proxy.example:3128', route: 'pac_direct' });
  assert.deepEqual(proxyPlan(http, 'own_chrome', true, () => 1), { directive: 'PROXY proxy.example:3128', route: 'pac_auth_provider' });
  assert.deepEqual(proxyPlan({ ...http, scheme: 'socks5' }, 'own_chrome', true, () => 4567), { directive: 'PROXY 127.0.0.1:4567', route: 'local_forwarder' });
  assert.deepEqual(proxyPlan(http, 'profiles', true, () => 4567), { directive: 'PROXY 127.0.0.1:4567', route: 'local_forwarder' });
  assert.deepEqual(proxyPlan({ ...http, scheme: 'socks5', username: null }, 'profiles', false, () => 1), { directive: 'SOCKS5 proxy.example:3128', route: 'pac_direct' });
});

test('launch flags: a dedicated profile\'s Chrome gets only --proxy-pac-url with the PAC; nothing else can be added that way', async () => {
  const args = chromeProxyArgs({ directive: 'PROXY proxy.example:3128', route: 'pac_direct' });
  assert.equal(args.length, 1);
  const [flag] = args;
  assert.match(flag, /^--proxy-pac-url=data:application\/x-ns-proxy-autoconfig;base64,/);
  const script = Buffer.from(flag.split('base64,')[1], 'base64').toString('utf8');
  assert.equal(pac(script)('x.com'), 'PROXY proxy.example:3128');
  assert.equal(pac(script)('example.org'), 'DIRECT');
  assert.deepEqual(chromeProxyArgs(null), []);
  assert.deepEqual(proxyFlags([flag, '--disable-blink-features=AutomationControlled', '--user-agent=x', '--proxy-server=evil:1']), [flag]);

  // The real launcher: a stand-in "Chrome" records the arguments it was started with.
  const dir = mkdtempSync(join(tmpdir(), 'ss-proxy-launch-'));
  try {
    const record = join(dir, 'argv.txt');
    const fake = join(dir, 'chrome.sh');
    writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$@" > '${record}'\nexit 1\n`);
    chmodSync(fake, 0o755);
    const handle = chromeLauncher({ allowUrl: () => true, sleep: async () => {}, executable: async () => fake, proxyArgs: () => [flag, '--no-sandbox'] })(join(dir, 'profile'));
    await assert.rejects(handle.openPage());
    const argv = readFileSync(record, 'utf8').trim().split('\n');
    assert.ok(argv.includes(flag), 'the PAC flag is passed');
    assert.ok(!argv.includes('--no-sandbox'), 'other flags are dropped');
    assert.ok(argv.every(arg => !/webdriver|AutomationControlled|user-agent/i.test(arg)));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

describe('through local proxies', { concurrency: false }, () => {
  const certificate = fixtureCertificate();
  const auth = { username: 'ann', password: 'fixture-proxy-secret' };
  let tls: Awaited<ReturnType<typeof startTlsTarget>> | undefined;
  let http: FakeProxy, socks: FakeProxy, open: FakeProxy;
  let targets: ProbeTarget[];
  let routes: Map<string, number>;

  before(async () => {
    if (certificate) tls = await startTlsTarget(certificate);
    routes = new Map([['x.com', tls?.port ?? 1], ['www.tiktok.com', tls?.port ?? 1]]);
    http = await startHttpProxy(routes, auth);
    socks = await startSocks5Proxy(routes, auth);
    open = await startHttpProxy(routes);
    targets = [{ provider: 'x', host: 'x.com', port: 443 }, { provider: 'tiktok', host: 'www.tiktok.com', port: 443 }];
  });
  after(async () => { await Promise.all([http?.close(), socks?.close(), open?.close(), tls?.close()]); });

  test('HTTP CONNECT and SOCKS5 tunnels send the credentials only to the proxy', async () => {
    for (const [proxy, scheme] of [[http, 'http'], [socks, 'socks5']] as const) {
      const socket = await openTunnel({ scheme, host: '127.0.0.1', port: proxy.port, ...auth }, 'x.com', 443);
      socket.destroy();
      assert.ok(proxy.connects.at(-1)?.startsWith('x.com:443'), scheme);
    }
    assert.equal(http.authorizations.at(-1), `Basic ${Buffer.from('ann:fixture-proxy-secret').toString('base64')}`);
    assert.equal(socks.authorizations.at(-1), 'ann:fixture-proxy-secret');
  });

  test('test connection: reachable through the proxy; clear messages for a wrong password, a missing password, an unreachable proxy and a refused site',
    { skip: certificate ? false : 'openssl is not installed' }, async () => {
      const ca = [certificate!.cert];
      const ok = await probeProxy({ scheme: 'http', host: '127.0.0.1', port: http.port, ...auth }, 't-1', 3, { targets, ca });
      assert.deepEqual(ok.results.map(result => [result.provider, result.ok, result.code]), [['x', true, 'ok'], ['tiktok', true, 'ok']]);
      assert.match(ok.results[0].message, /透過代理連得到 x\.com（HTTP 200）/);
      const viaSocks = await probeProxy({ scheme: 'socks5', host: '127.0.0.1', port: socks.port, ...auth }, 't-2', 3, { targets, ca });
      assert.ok(viaSocks.results.every(result => result.ok), JSON.stringify(viaSocks.results));

      const wrong = await probeProxy({ scheme: 'http', host: '127.0.0.1', port: http.port, username: 'ann', password: 'nope' }, 't-3', 3, { targets: [targets[0]], ca });
      assert.equal(wrong.results[0].code, 'proxy_auth_failed');
      assert.match(wrong.results[0].message, /拒絕了使用者名稱或密碼/);
      const missing = await probeProxy({ scheme: 'http', host: '127.0.0.1', port: http.port }, 't-4', 3, { targets: [targets[0]], ca });
      assert.equal(missing.results[0].code, 'proxy_auth_required');
      const socksWrong = await probeProxy({ scheme: 'socks5', host: '127.0.0.1', port: socks.port, username: 'ann', password: 'nope' }, 't-5', 3, { targets: [targets[0]], ca });
      assert.equal(socksWrong.results[0].code, 'proxy_auth_failed');

      const closed = await new Promise<number>(resolve => { const server = createServer().listen(0, '127.0.0.1', () => { const { port } = server.address() as { port: number }; server.close(() => resolve(port)); }); });
      const unreachable = await probeProxy({ scheme: 'http', host: '127.0.0.1', port: closed }, 't-6', 3, { targets: [targets[0]], ca });
      assert.equal(unreachable.results[0].code, 'proxy_unreachable');
      assert.match(unreachable.results[0].message, /連不到代理伺服器 127\.0\.0\.1:\d+/);
      const refused = await probeProxy({ scheme: 'http', host: '127.0.0.1', port: open.port }, 't-7', 3, { targets: [{ provider: 'x', host: 'blocked.x.com', port: 443 }], ca });
      assert.equal(refused.results[0].code, 'proxy_refused');
      assert.match(refused.results[0].message, /代理伺服器連不到 blocked\.x\.com/);

      // A proxy that inspects TLS with its own certificate: the check never skips verification.
      const untrusted = await probeProxy({ scheme: 'http', host: '127.0.0.1', port: open.port }, 't-8', 3, { targets: [targets[0]] });
      assert.equal(untrusted.results[0].code, 'tls_failed');
      assert.match(untrusted.results[0].message, /SmartSell 不會略過憑證檢查/);
    });

  test('the local forwarder tunnels platform hosts through a SOCKS5 proxy with a password; other hosts, ports and methods are refused', async () => {
    const forwarder = new LocalForwarder({ upstream: () => ({ scheme: 'socks5', host: '127.0.0.1', port: socks.port, ...auth }) });
    const port = await forwarder.listen();
    try {
      const status = (head: string) => new Promise<string>((resolve, reject) => {
        const socket = connect({ host: '127.0.0.1', port }, () => socket.write(head));
        socket.once('data', chunk => { resolve(chunk.toString('latin1').split('\r\n')[0]); socket.destroy(); });
        socket.once('error', reject);
      });
      assert.equal(await status('CONNECT x.com:443 HTTP/1.1\r\nHost: x.com:443\r\n\r\n'), 'HTTP/1.1 200 Connection Established');
      assert.equal(socks.connects.at(-1), 'x.com:443');
      assert.equal(await status('CONNECT evil.example:443 HTTP/1.1\r\n\r\n'), 'HTTP/1.1 403 Forbidden');
      assert.equal(await status('CONNECT x.com.evil.example:443 HTTP/1.1\r\n\r\n'), 'HTTP/1.1 403 Forbidden');
      assert.equal(await status('CONNECT x.com:22 HTTP/1.1\r\n\r\n'), 'HTTP/1.1 403 Forbidden');
      assert.equal(await status('GET http://x.com/ HTTP/1.1\r\nHost: x.com\r\n\r\n'), 'HTTP/1.1 405 Method Not Allowed');
      assert.equal(platformHostAllowed('pbs.twimg.com'), true);
      assert.equal(platformHostAllowed('hub.tail1234.ts.net'), false);
      // It listens on loopback only.
      const address = await new Promise<string>(resolve => { const request = httpRequest({ host: '127.0.0.1', port, method: 'GET', path: '/' }, response => { resolve(String(response.statusCode)); response.resume(); }); request.end(); });
      assert.equal(address, '405');
    } finally { await forwarder.close(); }
  });
});

describe('the manager', () => {
  const settings = (patch: Partial<MachineProxySettings>): MachineProxySettings => ({ ...MACHINE_PROXY_OFF, enabled: true, scheme: 'http', host: 'proxy.example',
    port: 3128, username: 'ann', generation: 1, updated_at: '2026-11-29T00:00:00Z', ...patch });
  function harness(mode: 'own_chrome' | 'profiles') {
    const reports: MachineProxyReport[] = [];
    const requests: { op: string; args: Record<string, unknown> }[] = [];
    const browser = { request: async (op: string, args: Record<string, unknown> = {}) => { requests.push({ op, args }); return {}; } };
    const secrets = memorySecrets();
    const manager = new ProxyManager({ mode, secrets, hub: { machineProxyReport: async body => { reports.push(JSON.parse(JSON.stringify(body))); return {}; } },
      bridge: mode === 'own_chrome' ? { browsers: () => [browser as never], onChange: () => () => {} } : undefined });
    return { manager, reports, requests, secrets };
  }
  const SECRET = 'fixture-proxy-secret';

  test('a password from the web is stored in the vault, acknowledged, and never sent back to the hub', async () => {
    const { manager, reports, requests, secrets } = harness('own_chrome');
    await manager.update({ settings: settings({}), password: { generation: 1, value: SECRET } });
    assert.deepEqual(secrets.get(), { generation: 1, value: SECRET });
    assert.equal(reports.length, 1);
    assert.equal(reports[0].password_ack, 1);
    assert.equal(reports[0].status?.password_set, true);
    assert.equal(reports[0].status?.route, 'pac_auth_provider');
    for (const report of reports) assert.ok(!JSON.stringify(report).includes(SECRET), 'no password in any report');
    // In the owner's Chrome the extension answers the proxy's 407 with it (on this machine only).
    const apply = requests.find(item => item.op === 'proxy.apply')!;
    assert.deepEqual(apply.args.auth, { host: 'proxy.example', port: 3128, username: 'ann', password: SECRET });
    assert.equal(apply.args.directive, 'PROXY proxy.example:3128');
    // The owner turns it off: the setting is removed from Chrome.
    await manager.update({ settings: settings({ enabled: false, generation: 2 }) });
    assert.equal(requests.at(-1)?.op, 'proxy.clear');
    await manager.stop();
  });

  test('SOCKS5 with a password goes through the local forwarder (the password never reaches Chrome); a test result is reported', async () => {
    const { manager, reports, requests } = harness('own_chrome');
    await manager.update({ settings: settings({ scheme: 'socks5', port: 1080 }), password: { generation: 1, value: SECRET } });
    const apply = requests.find(item => item.op === 'proxy.apply')!;
    assert.match(String(apply.args.directive), /^PROXY 127\.0\.0\.1:\d+$/);
    assert.equal(apply.args.auth, null);
    assert.equal(apply.args.forwarder, true);
    assert.ok(!JSON.stringify(requests).includes(SECRET));
    await manager.update({ settings: settings({ scheme: 'socks5', port: 1080 }), test: { test_id: 'test-1' } });
    const tested = reports.find(report => report.test)!;
    assert.equal(tested.test?.test_id, 'test-1');
    assert.ok(!JSON.stringify(reports).includes(SECRET));
    await manager.stop();
  });

  test('dedicated profiles: Chrome is launched with the PAC; off means no flags; the hub connection is never proxied', async () => {
    const before = { HTTP_PROXY: process.env.HTTP_PROXY, HTTPS_PROXY: process.env.HTTPS_PROXY, ALL_PROXY: process.env.ALL_PROXY };
    const { manager } = harness('profiles');
    assert.deepEqual(manager.chromeArgs(), []);
    await manager.update({ settings: settings({ username: null }) });
    const [flag] = manager.chromeArgs();
    const find = pac(Buffer.from(flag.split('base64,')[1], 'base64').toString('utf8'));
    assert.equal(find('x.com'), 'PROXY proxy.example:3128');
    assert.equal(find('hub.tail1234.ts.net'), 'DIRECT');
    await manager.update({ settings: settings({ username: null, enabled: false, generation: 2 }) });
    assert.deepEqual(manager.chromeArgs(), []);
    assert.deepEqual({ HTTP_PROXY: process.env.HTTP_PROXY, HTTPS_PROXY: process.env.HTTPS_PROXY, ALL_PROXY: process.env.ALL_PROXY }, before, 'no process-wide proxy');
    await manager.stop();
  });

  test('the Worker App sets a proxy locally: the password stays in the vault, the hub gets only password_set', async () => {
    const { manager, reports, secrets } = harness('profiles');
    await manager.setLocal({ enabled: true, scheme: 'http', host: 'proxy.example', port: 3128, username: 'ann', password: SECRET });
    assert.equal(secrets.get()?.value, SECRET);
    assert.deepEqual(reports, [{ local_update: { enabled: true, scheme: 'http', host: 'proxy.example', port: 3128, username: 'ann', password_set: true } }]);
    await manager.stop();
  });

  test('after a restart the last settings apply before the hub answers; the cache file never holds the password', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ss-proxy-cache-'));
    try {
      const cacheFile = join(dir, 'proxy-settings.json');
      const secrets = memorySecrets();
      const first = new ProxyManager({ mode: 'profiles', secrets, cacheFile, hub: { machineProxyReport: async () => ({}) } });
      await first.update({ settings: settings({ username: null, generation: 7 }), password: { generation: 7, value: SECRET } });
      await first.stop();
      assert.ok(!readFileSync(cacheFile, 'utf8').includes(SECRET));
      const second = new ProxyManager({ mode: 'profiles', secrets, cacheFile, hub: {} });
      await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(second.settings.generation, 7);
      assert.match(second.chromeArgs()[0] ?? '', /^--proxy-pac-url=data:/);
      await second.stop();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('a tunnel error is a ProxyError with a code', async () => {
    await assert.rejects(openTunnel({ scheme: 'http', host: '127.0.0.1', port: 9 }, 'x.com', 443, { timeoutMs: 2000 }),
      (error: unknown) => error instanceof ProxyError && ['proxy_unreachable', 'timeout'].includes(error.code));
  });
});
