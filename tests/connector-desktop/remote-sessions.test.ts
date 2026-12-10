// Remote control engine (core-automation-proposal step 4) in the owner's Chrome through the SmartSell extension: the
// Agent opens an allowed page, reads elements with refs and a screenshot, types a stock value and clicks Save; the
// write is read back on the next snapshot. Sites the owner did not allow are refused, also when a link leads there.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { bridgeSocketPath, BrowserBridge } from '../../apps/connector-desktop/src/browser-bridge/bridge.ts';
import { BrowserBindings, ownChromeLauncher } from '../../apps/connector-desktop/src/browser-bridge/launcher.ts';
import type { ChromeCdpPage } from '../../apps/connector-desktop/src/drivers/cdp-page.ts';
import { RemoteError, RemoteSessions, siteAllowed, type RemoteSnapshot } from '../../apps/connector-desktop/src/remote/sessions.ts';
import { launchOwnerChrome, ownChromeUnavailable, type OwnerChrome } from './own-chrome-browser.ts';

function listen(handler: RequestListener) {
  const server = createServer(handler).listen(0, '127.0.0.1');
  return new Promise<{ server: Server; origin: string }>(resolve => server.once('listening', () => {
    const address = server.address();
    resolve({ server, origin: `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}` });
  }));
}

test('siteAllowed: exact host or subdomain, https only, loopback http only when allowed', () => {
  const sites = ['seller.shopee.tw', '*.myshopify.com'];
  assert.equal(siteAllowed(new URL('https://seller.shopee.tw/portal'), sites), true);
  assert.equal(siteAllowed(new URL('https://a.seller.shopee.tw/'), sites), true);
  assert.equal(siteAllowed(new URL('https://shop.myshopify.com/admin'), sites), true);
  assert.equal(siteAllowed(new URL('https://evilseller.shopee.tw/'), sites), false);
  assert.equal(siteAllowed(new URL('https://shopee.tw/'), sites), false);
  assert.equal(siteAllowed(new URL('http://seller.shopee.tw/'), sites), false, 'http is refused');
  assert.equal(siteAllowed(new URL('http://127.0.0.1:4100/'), ['127.0.0.1:4100']), false);
  assert.equal(siteAllowed(new URL('http://127.0.0.1:4100/'), ['127.0.0.1:4100'], { allowLoopbackHttp: true }), true);
  assert.equal(siteAllowed(new URL('http://127.0.0.1:4101/'), ['127.0.0.1:4100'], { allowLoopbackHttp: true }), false);
});

describe('remote sessions in the owner\'s Chrome', { skip: ownChromeUnavailable() ?? false, concurrency: false }, () => {
  let store: { server: Server; origin: string };
  let elsewhere: { server: Server; origin: string };
  let dataDir: string;
  let bridge: BrowserBridge;
  let owner: OwnerChrome;
  let sessions: RemoteSessions;
  let stock = 7;
  let snap: RemoteSnapshot;
  const uploads: string[] = [];

  before(async () => {
    elsewhere = await listen((_request, response) => { response.setHeader('content-type', 'text/html'); response.end('<h1>Somewhere else</h1>'); });
    store = await listen((request, response) => {
      if (request.method === 'POST') {
        let body = '';
        request.on('data', chunk => { body += chunk; });
        request.on('end', () => { stock = Number(new URLSearchParams(body).get('stock')); response.writeHead(303, { location: '/product' }); response.end(); });
        return;
      }
      response.setHeader('content-type', 'text/html; charset=utf-8');
      if (request.url === '/compose') {
        // E66: a compose window like X's: the file input inside the dialog is hidden behind a button; another one outside.
        response.end(`<!doctype html><title>Compose</title><input type="file" id="outside" style="display:none">
          <div role="dialog" aria-label="Create post"><button onclick="document.getElementById('inside').click()">Add photos or video</button>
          <input type="file" id="inside" multiple style="display:none"><p id="chosen">none</p></div>
          <script>for (const id of ['inside', 'outside']) document.getElementById(id).addEventListener('change', event =>
            { document.getElementById('chosen').textContent = id + ': ' + Array.from(event.target.files).map(file => file.name + ' ' + file.size).join(', '); });</script>`);
        return;
      }
      response.end(`<!doctype html><title>Store admin</title><h1>Lure 7cm</h1><p>Stock now: ${stock}</p>
        <form method="post" action="/product"><label>Stock <input name="stock" value="${stock}"></label><button type="submit">Save</button></form>
        <a href="${elsewhere.origin}/">Partner site</a><div style="height:3000px"></div><p>Bottom of page</p>`);
    });
    dataDir = mkdtempSync(join(tmpdir(), 'ss-remote-'));
    bridge = new BrowserBridge({ socketPath: bridgeSocketPath(dataDir) });
    await bridge.listen();
    owner = await launchOwnerChrome(dataDir);
    assert.ok(await bridge.waitForBrowser(30_000), 'extension connected');
    const sites = [new URL(store.origin).host];
    sessions = new RemoteSessions({
      sites: () => sites, allowLoopbackHttp: true, sleep: ms => new Promise(done => setTimeout(done, ms)),
      openPage: async () => {
        const launch = ownChromeLauncher({ bridge, bindings: BrowserBindings.in(dataDir), allowUrl: url => sessions.allowed(url), sleep: ms => new Promise(done => setTimeout(done, ms)), connectWaitMs: 5000 });
        return await launch(join(dataDir, 'chrome-profiles', 'remote-control')).openPage() as ChromeCdpPage;
      },
      mediaFile: async file => { uploads.push(file.grant); const path = join(dataDir, file.filename); writeFileSync(path, 'x'.repeat(file.bytes)); return path; },
    });
  });

  after(async () => {
    await sessions?.closeAll();
    await owner?.close();
    await bridge?.close();
    store?.server.close();
    elsewhere?.server.close();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  test('a site the owner did not allow is refused before any tab opens', async () => {
    await assert.rejects(sessions.handle({ op: 'open', url: `${elsewhere.origin}/` }), (error: unknown) => error instanceof RemoteError && error.code === 'SITE_NOT_ALLOWED');
    assert.equal(sessions.open, 0);
  });

  test('open: screenshot, visible text and interactive elements with refs', async () => {
    snap = await sessions.handle({ op: 'open', url: `${store.origin}/product` }) as RemoteSnapshot;
    assert.equal(snap.title, 'Store admin');
    assert.match(snap.text, /Stock now: 7/);
    assert.equal(Buffer.from(snap.screenshot.base64, 'base64').subarray(0, 2).toString('hex'), 'ffd8');
    const stockBox = snap.elements.find(element => element.role === 'textbox' && /Stock/.test(element.name));
    const save = snap.elements.find(element => element.role === 'button' && element.name === 'Save');
    assert.ok(stockBox && save, JSON.stringify(snap.elements));
    assert.equal(stockBox.value, '7');
    assert.ok(save.in_viewport && save.box && save.box[2] > 0);
  });

  test('act: select the field, type the new stock, click Save; the next snapshot reads the write back', async () => {
    const stockBox = snap.elements.find(element => element.role === 'textbox')!;
    // Typing into a field by ref replaces its text (the real-model check once got "742" from appending).
    snap = await sessions.handle({ op: 'act', session_id: snap.session_id, action: { kind: 'type', ref: stockBox.ref, text: '42' } }) as RemoteSnapshot;
    assert.equal(snap.elements.find(element => element.role === 'textbox')?.value, '42');
    const appended = await sessions.handle({ op: 'act', session_id: snap.session_id, action: { kind: 'type', ref: snap.elements.find(element => element.role === 'textbox')!.ref, text: '0', append: true } }) as RemoteSnapshot;
    assert.equal(appended.elements.find(element => element.role === 'textbox')?.value, '420', 'append keeps the text');
    snap = await sessions.handle({ op: 'act', session_id: snap.session_id, action: { kind: 'type', ref: appended.elements.find(element => element.role === 'textbox')!.ref, text: '42' } }) as RemoteSnapshot;
    const save = snap.elements.find(element => element.role === 'button' && element.name === 'Save')!;
    snap = await sessions.handle({ op: 'act', session_id: snap.session_id, action: { kind: 'click', ref: save.ref } }) as RemoteSnapshot;
    assert.equal(stock, 42, 'the store received the new stock');
    assert.match(snap.text, /Stock now: 42/, 'read back on the page');
  });

  test('a ref from an older snapshot is refused, never guessed', async () => {
    await assert.rejects(sessions.handle({ op: 'act', session_id: snap.session_id, action: { kind: 'click', ref: 'e999' } }),
      (error: unknown) => error instanceof RemoteError && error.code === 'STALE_REF');
  });

  test('scroll and back work; a click that leads off the allowed sites is stopped', async () => {
    const scrolled = await sessions.handle({ op: 'act', session_id: snap.session_id, action: { kind: 'scroll', dy: 2500 } }) as RemoteSnapshot;
    assert.ok(scrolled.elements.some(element => element.role === 'link' && !element.in_viewport), 'the link scrolled out of view');
    const top = await sessions.handle({ op: 'act', session_id: snap.session_id, action: { kind: 'scroll', dy: -5000 } }) as RemoteSnapshot;
    const link = top.elements.find(element => element.role === 'link' && element.name === 'Partner site')!;
    await assert.rejects(sessions.handle({ op: 'act', session_id: snap.session_id, action: { kind: 'click', ref: link.ref } }),
      (error: unknown) => error instanceof RemoteError && error.code === 'SITE_NOT_ALLOWED');
  });

  test('E66 upload: the hub media goes into the file input of the open dialog (hidden behind its button), not the one outside', async () => {
    const compose = await sessions.handle({ op: 'open', url: `${store.origin}/compose` }) as RemoteSnapshot;
    const file = { file_id: 'f1', sha256: 'a'.repeat(64), bytes: 1234, filename: 'lure.mp4', mime: 'video/mp4', grant: 'rg_test' };
    const after = await sessions.handle({ op: 'act', session_id: compose.session_id, action: { kind: 'upload', files: [file] } }) as RemoteSnapshot;
    assert.match(after.text, /inside: lure\.mp4 1234/);
    assert.deepEqual(uploads, ['rg_test'], 'downloaded with the hub grant');
    await assert.rejects(sessions.handle({ op: 'act', session_id: compose.session_id, action: { kind: 'upload', files: [] } }),
      (error: unknown) => error instanceof RemoteError && error.code === 'INVALID_ACTION');
    await sessions.handle({ op: 'close', session_id: compose.session_id });
  });

  test('close ends the session and its tab', async () => {
    assert.deepEqual(await sessions.handle({ op: 'close', session_id: snap.session_id }), { closed: true });
    await assert.rejects(sessions.handle({ op: 'snapshot', session_id: snap.session_id }), (error: unknown) => error instanceof RemoteError && error.code === 'SESSION_NOT_FOUND');
  });
});
