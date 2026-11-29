// E57 end to end: a real hub over HTTP and two stand-in Workers — Win-A, where the owner is signed in, and Mac-B, the
// channel's bound machine — each with the real SmartSell extension in a stand-in for the owner's Chrome (Playwright
// Chromium, fake cookies on x.com/twitter.com and on other sites; no page of any real site is ever opened). The owner starts
// the transfer on the web, confirms on Win-A and presses the button on the extension's page; Mac-B ends up with exactly
// the platform's cookies and the hub runs the channel's sign-in check. Also: the owner declining, and a dedicated profile's
// cookie store.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { DeviceProtocolClient } from '../../apps/connector/src/device-client.ts';
import { bridgeSocketPath, BrowserBridge } from '../../apps/connector-desktop/src/browser-bridge/bridge.ts';
import { BrowserBindings } from '../../apps/connector-desktop/src/browser-bridge/launcher.ts';
import { MachineTasksPoller } from '../../apps/connector-desktop/src/machine-tasks/poller.ts';
import { HubClock, systemSource } from '../../apps/connector-desktop/src/runtime/clock.ts';
import { chromeLauncher, Profiles } from '../../apps/connector-desktop/src/runtime/profiles.ts';
import { HubProtocol } from '../../apps/connector-desktop/src/runtime/protocol.ts';
import { TransferAgent, type TransferPrompt } from '../../apps/connector-desktop/src/session-transfer/agent.ts';
import { OwnChromeCookies, ProfileCookies } from '../../apps/connector-desktop/src/session-transfer/stores.ts';
import type { SessionTransferTask, TransferCookie } from '../../packages/contracts/src/index.ts';
import { startTestHub, type TestDevice, type TestHub } from '../../apps/server/src/modules/machine-tasks/test-hub.ts';
import { extensionWithOptionalGranted, launchOwnerChrome, ownChromeUnavailable, type OwnerChrome } from './own-chrome-browser.ts';

const require = createRequire(import.meta.url);
const VALUE = 'fixture-x-session-3b9d';
const OTHER = 'fixture-other-site-5e21';
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>(resolve => { const timer = setTimeout(resolve, ms); signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true }); });

interface StandIn { device: TestDevice; dataDir: string; bridge: BrowserBridge; chrome: OwnerChrome; poller: MachineTasksPoller; agent: TransferAgent; prompts: TransferPrompt[]; notes: string[] }

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    const info = statSync(path, { throwIfNoEntry: false });
    return !info ? [] : info.isDirectory() ? filesUnder(path) : info.isFile() ? [path] : [];
  });
}

describe('session transfer between two stand-in Workers', { skip: ownChromeUnavailable() ?? false, concurrency: false, timeout: 180_000 }, () => {
  let hub: TestHub;
  let extension: string;
  let answer = true;
  const machines: StandIn[] = [];

  before(async () => {
    hub = await startTestHub('transfer-e2e');
    await hub.app.listen({ port: 0, host: '127.0.0.1' });
    const origin = `http://127.0.0.1:${(hub.app.server.address() as { port: number }).port}`;
    extension = extensionWithOptionalGranted();
    for (const device of [hub.macB, hub.winA]) {
      const dataDir = mkdtempSync(join(tmpdir(), `ss-transfer-${device.name}-`));
      const bridge = new BrowserBridge({ socketPath: bridgeSocketPath(dataDir) });
      await bridge.listen();
      const chrome = await launchOwnerChrome(dataDir, { extensionPath: extension });
      assert.ok(await bridge.waitForBrowser(30_000), `${device.name}'s stand-in Chrome connected`);
      const clock = new HubClock(systemSource);
      const protocol = new HubProtocol(new DeviceProtocolClient({ origin, workspaceId: hub.ws.id, deviceId: device.id, key: device.key, now: () => Date.now() }), clock);
      const prompts: TransferPrompt[] = [], notes: string[] = [];
      const agent = new TransferAgent({
        workspaceId: hub.ws.id, deviceId: device.id, deviceKey: device.key, hub: protocol,
        store: () => new OwnChromeCookies({ bridge, bindings: BrowserBindings.in(dataDir), sleep: ms => sleep(ms) }),
        confirm: async prompt => { prompts.push(prompt); return answer; }, notify: note => notes.push(note.body),
      });
      const poller = new MachineTasksPoller({ hub: protocol, sleep, onTasks: reply => agent.update(reply.transfers),
        capabilities: () => ({ browser_mode: 'own_chrome', session_transfer: true, proxy: true }) });
      assert.equal((await hub.heartbeat(device)).statusCode, 200);
      poller.start();
      machines.push({ device, dataDir, bridge, chrome, poller, agent, prompts, notes });
    }
    // The owner is signed in to X on Win-A (fake cookies), and has cookies of other sites there too.
    const expires = Math.floor(Date.now() / 1000) + 86_400;
    await machines[1].chrome.context.addCookies!([
      { name: 'auth_token', value: VALUE, domain: '.x.com', path: '/', secure: true, httpOnly: true, sameSite: 'None', expires },
      { name: 'ct0', value: 'fixture-ct0-value', domain: '.x.com', path: '/', secure: true, httpOnly: false, sameSite: 'Lax', expires },
      { name: 'guest_id', value: 'fixture-guest', domain: '.twitter.com', path: '/', secure: true, httpOnly: false, sameSite: 'None', expires },
      { name: 'SID', value: OTHER, domain: '.google.com', path: '/', secure: true, httpOnly: true, sameSite: 'Lax', expires },
      { name: 'trap', value: OTHER, domain: 'x.com.evil.example', path: '/', secure: true, httpOnly: false, sameSite: 'Lax', expires },
    ]);
  });

  after(async () => {
    for (const machine of machines) {
      await machine.poller.stop();
      await machine.agent.stop();
      await machine.chrome.close();
      await machine.bridge.close();
      rmSync(machine.dataDir, { recursive: true, force: true });
    }
    await hub?.close();
    if (extension) rmSync(extension, { recursive: true, force: true });
  });

  const waitFor = async (id: string, statuses: string[], timeoutMs = 60_000) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const view = (await hub.ownerCall('GET', `/hub/session-transfers/${id}`)).json().data;
      if (statuses.includes(view.status)) return view;
      if (Date.now() > deadline) throw new Error(`transfer stayed ${view.status}: ${view.message?.[0]}`);
      await sleep(250);
    }
  };

  test('Win-A → Mac-B: confirmed on Win-A, approved on the extension page, and Mac-B gets exactly the X cookies', async () => {
    const [macB, winA] = machines;
    answer = true;
    const started = await hub.ownerCall('POST', '/hub/session-transfers', { channel_id: hub.channelId, source_machine_id: winA.device.id });
    assert.equal(started.statusCode, 200, started.body);
    const id = started.json().data.transfer_id as string;
    // The extension's page on Win-A: the owner presses 「從這個 Chrome 複製」.
    const page = await winA.chrome.context.waitForEvent!('page', { timeout: 60_000, predicate: candidate => candidate.url().includes('transfer.html') });
    await page.waitForLoadState();
    await page.click('#allow');
    const view = await waitFor(id, ['verifying', 'failed', 'session_rejected', 'completed']);
    assert.equal(view.status, 'verifying', view.message?.[0]);
    assert.equal(view.cookies, 3);
    assert.ok(view.check?.task_id, 'the sign-in check runs on Mac-B');

    // The local prompt named the account, the target machine and the domains, with the same safety code Mac-B showed.
    const [prompt] = winA.prompts;
    assert.equal(prompt.channel_label, 'X @lurelab_x');
    assert.equal(prompt.target, 'Mac-B');
    assert.deepEqual(prompt.domains, ['x.com', 'twitter.com']);
    assert.ok(macB.notes.some(note => note.includes(prompt.safety_code)), `Mac-B showed ${prompt.safety_code}`);

    const received = await macB.chrome.context.cookies!();
    const byName = Object.fromEntries(received.map(cookie => [cookie.name, cookie]));
    assert.equal(byName.auth_token?.value, VALUE);
    assert.equal(byName.auth_token?.domain, '.x.com');
    assert.equal(byName.ct0?.value, 'fixture-ct0-value');
    assert.equal(byName.guest_id?.domain, '.twitter.com');
    assert.equal(byName.SID, undefined, 'another site\'s cookie was never copied');
    assert.equal(byName.trap, undefined, 'a look-alike domain was never copied');
    assert.ok(!received.some(cookie => cookie.value === OTHER));
  });

  test('declined on Win-A: nothing is read and the owner is told', async () => {
    answer = false;
    // The first transfer is still verifying on the hub (no Worker runs its check here): end it so a new one may start.
    await hub.write(ctx => { for (const row of ctx.list('session_transfer')) ctx.update('session_transfer', row.id, { status: 'completed' }); });
    const started = await hub.ownerCall('POST', '/hub/session-transfers', { channel_id: hub.channelId, source_machine_id: machines[1].device.id });
    assert.equal(started.statusCode, 200, started.body);
    const view = await waitFor(started.json().data.transfer_id, ['declined', 'failed']);
    assert.equal(view.status, 'declined');
    assert.match(view.message[0], /Win-A 選了「不要」/);
  });

  test('no cookie value was written to disk by either Worker, nor stored by the hub', () => {
    for (const machine of machines) {
      for (const file of filesUnder(machine.dataDir)) {
        if (file.endsWith('.sock')) continue;
        assert.ok(!readFileSync(file).includes(VALUE), `${file} has no cookie value`);
      }
    }
    assert.equal(hub.relay.entries().length, 0);
  });

  test('a dedicated profile\'s cookie store (CDP): written on the target, read back on a source, only the platform\'s cookies', async () => {
    // CI points SMARTSELL_CHROME_PATH at the runner's Google Chrome: Playwright's Chromium has no usable sandbox there.
    const { chromium } = require('@playwright/test') as { chromium: { executablePath(): string } };
    const root = mkdtempSync(join(tmpdir(), 'ss-transfer-profiles-'));
    const profiles = new Profiles({ root, launch: chromeLauncher({ headless: true, allowUrl: () => false, sleep: ms => sleep(ms), executable: async () => process.env.SMARTSELL_CHROME_PATH || chromium.executablePath() }) });
    try {
      const task = { transfer_id: 'tr-local', provider: 'x', profile_key: 'ch-transfer-e2e', expires_at: new Date(Date.now() + 600_000).toISOString() } as SessionTransferTask;
      const store = new ProfileCookies(profiles);
      const signal = new AbortController().signal;
      await assert.rejects(store.read(task, signal), /沒有這個帳號的 SmartSell Chrome 設定檔/, 'a missing profile is never created to look for a sign-in');
      const cookie: TransferCookie = { name: 'auth_token', value: VALUE, domain: '.x.com', host_only: false, path: '/', secure: true, http_only: true, same_site: 'no_restriction',
        expires: Math.floor(Date.now() / 1000) + 3600 };
      profiles.ensure(task.profile_key);
      assert.equal(await store.write(task, [cookie, { ...cookie, name: 'gt', host_only: true, domain: 'x.com', http_only: false, same_site: 'lax', expires: null }], signal), 2);
      await profiles.withBrowserPipe(task.profile_key, pipe => pipe.send('Storage.setCookies', { cookies: [{ name: 'SID', value: OTHER, domain: '.google.com', path: '/', secure: true }] }));
      const read = await store.read(task, signal);
      assert.deepEqual(read.map(item => `${item.name}@${item.domain}`).sort(), ['auth_token@.x.com', 'gt@x.com'], 'only the platform\'s cookies are read');
      assert.equal(read.find(item => item.name === 'auth_token')?.value, VALUE);
    } finally { profiles.closeAll(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  });
});
