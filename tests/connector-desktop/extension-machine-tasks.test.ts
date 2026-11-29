// E57 in the SmartSell extension: the manifest asks for as little as possible (cookies, webRequest and the platform hosts
// are optional and requested at the moment of use; "proxy" cannot be optional in Chrome), its built-in allowlists equal the
// shared ones, and in a stand-in for the owner's Chrome: the PAC proxies only platform hosts and answers the proxy's 407 with
// the stored password, turning it off removes it, and cookie operations without the owner's permission are refused.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { PROXY_PLATFORM_HOSTS, SESSION_COOKIE_DOMAINS, sessionHostPatterns } from '../../packages/contracts/src/index.ts';
import { bridgeSocketPath, BrowserBridge, type BridgeBrowser } from '../../apps/connector-desktop/src/browser-bridge/bridge.ts';
import { pacDirective } from '../../apps/connector-desktop/src/proxy/pac.ts';
import { extensionDir, extensionWithOptionalGranted, launchOwnerChrome, ownChromeUnavailable, type OwnerChrome } from './own-chrome-browser.ts';
import { startHttpProxy, type FakeProxy } from './fakes/proxies.ts';

const manifest = JSON.parse(readFileSync(join(extensionDir, 'manifest.json'), 'utf8')) as Record<string, unknown>;
const background = readFileSync(join(extensionDir, 'background.js'), 'utf8');
const popup = readFileSync(join(extensionDir, 'popup.js'), 'utf8');
const patterns = (hosts: readonly string[]) => hosts.flatMap(host => [`https://${host}/*`, `https://*.${host}/*`]);

test('manifest: proxy is the only new required permission; cookies, webRequest and hosts are optional, limited to the platform domains', () => {
  assert.deepEqual(manifest.permissions, ['debugger', 'nativeMessaging', 'tabs', 'storage', 'alarms', 'proxy']);
  assert.equal(manifest.host_permissions, undefined, 'no host access at install');
  assert.deepEqual(manifest.optional_permissions, ['cookies', 'webRequest', 'webRequestAuthProvider']);
  const hosts = manifest.optional_host_permissions as string[];
  assert.deepEqual(new Set(hosts), new Set([...sessionHostPatterns('x'), ...sessionHostPatterns('tiktok'), ...patterns(PROXY_PLATFORM_HOSTS)]));
  assert.ok(hosts.every(pattern => /^https:\/\/(\*\.)?[a-z0-9.-]+\/\*$/.test(pattern)), 'https only, no <all_urls>, no wildcard host');
  assert.equal(manifest.externally_connectable, undefined, 'no web page can message the extension');
  assert.equal(manifest.version, '0.4.0');
});

test('the extension\'s own allowlists equal the shared ones (contracts)', () => {
  const domains = JSON.parse(/const SESSION_DOMAINS = (\{[^}]+\});/.exec(background)![1].replace(/(\w+):/g, '"$1":').replace(/'/g, '"'));
  assert.deepEqual(domains, SESSION_COOKIE_DOMAINS);
  for (const source of [background, popup]) {
    const list = JSON.parse(/const PROXY_HOSTS = (\[[^\]]+\]);/.exec(source)![1].replace(/'/g, '"').replace(/,\s*\]/, ']'));
    assert.deepEqual(list, [...PROXY_PLATFORM_HOSTS]);
  }
  const packaged = readFileSync(new URL('../../apps/connector-desktop/scripts/package-config.mjs', import.meta.url), 'utf8');
  assert.match(packaged, /'transfer\.html', 'transfer\.js'/, 'the permission page ships with the App');
});

describe('in a stand-in for the owner\'s Chrome', { skip: ownChromeUnavailable() ?? false, concurrency: false, timeout: 120_000 }, () => {
  const auth = { username: 'ann', password: 'fixture-proxy-secret' };
  let dataDir: string, granted: string;
  let bridge: BrowserBridge, chrome: OwnerChrome, browser: BridgeBrowser, proxy: FakeProxy;
  let plainDir: string, plainBridge: BrowserBridge, plainChrome: OwnerChrome, plain: BridgeBrowser;

  before(async () => {
    proxy = await startHttpProxy(new Map(), auth);
    dataDir = mkdtempSync(join(tmpdir(), 'ss-ext-e57-'));
    // The owner already allowed proxy sign-in (the popup's button) — plus the fixture host this test loads.
    granted = extensionWithOptionalGranted(['http://platform.test/*', 'http://other.test/*']);
    bridge = new BrowserBridge({ socketPath: bridgeSocketPath(dataDir) });
    await bridge.listen();
    chrome = await launchOwnerChrome(dataDir, { extensionPath: granted });
    browser = (await bridge.waitForBrowser(30_000))!;
    // The extension as shipped: nothing optional granted.
    plainDir = mkdtempSync(join(tmpdir(), 'ss-ext-e57-plain-'));
    plainBridge = new BrowserBridge({ socketPath: bridgeSocketPath(plainDir) });
    await plainBridge.listen();
    plainChrome = await launchOwnerChrome(plainDir);
    plain = (await plainBridge.waitForBrowser(30_000))!;
  });
  after(async () => {
    await chrome?.close(); await plainChrome?.close(); await bridge?.close(); await plainBridge?.close(); await proxy?.close();
    for (const dir of [dataDir, plainDir, granted]) if (dir) rmSync(dir, { recursive: true, force: true });
  });

  test('PAC: a platform host goes through the proxy, which gets the password from the extension; another site goes DIRECT; off removes it', async () => {
    const reply = await browser.request<{ ok: boolean; needs_permission?: boolean }>('proxy.apply', {
      directive: pacDirective('http', '127.0.0.1', proxy.port), hosts: ['platform.test'], auth: { host: '127.0.0.1', port: proxy.port, ...auth }, forwarder: false });
    assert.deepEqual(reply, { ok: true });
    const status = await browser.request<{ level: string; mode: string }>('proxy.status');
    assert.equal(status.level, 'controlled_by_this_extension');
    assert.equal(status.mode, 'pac_script');
    const page = await chrome.context.newPage() as unknown as { goto(url: string): Promise<unknown>; content(): Promise<string>; close(): Promise<void> };
    await page.goto('http://platform.test/');
    assert.match(await page.content(), /proxied-ok/);
    assert.equal(proxy.authorizations.at(-1), `Basic ${Buffer.from('ann:fixture-proxy-secret').toString('base64')}`, 'answered the proxy\'s 407');
    const seen = proxy.connects.length;
    await page.goto('http://other.test/').catch(() => {});
    assert.equal(proxy.connects.length, seen, 'a host outside the list never reaches the proxy');
    await page.close();
    await browser.request('proxy.clear');
    assert.notEqual((await browser.request<{ mode: string | null }>('proxy.status')).mode, 'pac_script', 'turned off: Chrome\'s own setting again');
  });

  test('a bad directive or host list is refused before anything changes', async () => {
    await assert.rejects(browser.request('proxy.apply', { directive: 'PROXY a:1; DIRECT', hosts: ['x.com'] }), /Invalid proxy directive/);
    await assert.rejects(browser.request('proxy.apply', { directive: 'PROXY a.example:1', hosts: ['x.com";alert(1)//'] }), /Invalid proxy hosts/);
  });

  test('cookies: without the owner\'s permission nothing is read or written; origins outside the platform are refused', async () => {
    assert.deepEqual(await plain.request('session.permission', { origins: sessionHostPatterns('x') }), { granted: false });
    await assert.rejects(plain.request('session.import', { transfer_id: 't-1', provider: 'x', origins: sessionHostPatterns('x'),
      cookies: [{ url: 'https://x.com/', name: 'auth_token', value: 'v', path: '/', secure: true, httpOnly: true, sameSite: 'no_restriction' }] }), /PERMISSION_DENIED/);
    await assert.rejects(plain.request('session.permission', { origins: ['https://google.com/*'] }), /outside the platform allowlist/);
    await assert.rejects(plain.request('session.export', { transfer_id: 't-2', provider: 'x', origins: ['https://*/*'] }), /outside the platform allowlist/);
  });

  test('cookies: with permission, an import with one cookie outside the allowlist writes nothing', async () => {
    await assert.rejects(browser.request('session.import', { transfer_id: 't-3', provider: 'x', origins: sessionHostPatterns('x'), cookies: [
      { url: 'https://x.com/', name: 'auth_token', value: 'fixture-a', path: '/', secure: true, httpOnly: true, sameSite: 'no_restriction', domain: '.x.com' },
      { url: 'https://google.com/', name: 'SID', value: 'fixture-b', path: '/', secure: true, httpOnly: true, sameSite: 'lax', domain: '.google.com' }] }), /outside the platform allowlist/);
    const cookies = await chrome.context.cookies!();
    assert.ok(!cookies.some(cookie => cookie.value === 'fixture-a' || cookie.value === 'fixture-b'), 'all or nothing');
  });

  test('the owner closes or refuses the extension\'s page: the export is refused and no cookie is read', async () => {
    const pending = plain.request('session.export', { transfer_id: 't-4', provider: 'x', handle: 'lurelab_x', target: 'Mac-B', domains: ['x.com', 'twitter.com'],
      origins: sessionHostPatterns('x') }, 30_000).then(() => null, (error: Error) => error);
    const page = await plainChrome.context.waitForEvent!('page', { timeout: 20_000, predicate: candidate => candidate.url().includes('transfer.html') });
    await page.waitForLoadState();
    await page.click('#deny');
    assert.match(String((await pending)?.message), /PERMISSION_DENIED/);
  });
});
