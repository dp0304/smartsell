// SmartSell Worker extension (Manifest V3, core-automation-proposal §3.2).
//
// It talks to one peer only: the native messaging host com.smartsell.worker, which the SmartSell Worker App registered
// on this computer and which relays bytes to the running Worker. The Worker asks it to open tabs and to run Chrome
// DevTools Protocol commands in them through chrome.debugger (trusted input events, isolated-world reads).
//
// Boundaries, enforced here and not only in the Worker:
// - It works only in tabs it opened itself, in its own "SmartSell" window; it never lists, reads or attaches to the
//   owner's other tabs.
// - Only the CDP domains the drivers use are allowed, and navigation only to http(s) and about:blank.
// - The debugger is attached only while the Worker is connected; when the Worker goes away every attachment is dropped
//   (Chrome's "started debugging this browser" bar disappears) and the tabs stay for the owner.
// - It changes nothing about the browser's identity: no navigator/webdriver/fingerprint overrides of any kind.
// - E57: it reads or writes cookies only for one platform's own domains (x.com, twitter.com; tiktok.com), only during a
//   transfer the owner confirmed in the Worker App, and only after the owner presses a button on the extension's own page
//   (chrome.permissions.request, optional permissions). The export side gives the permission back right after reading.
// - E57: the machine proxy is a PAC for the platform hosts only (everything else DIRECT). The proxy password is kept in
//   chrome.storage.session (memory) and answered only to that proxy's own 407 (webRequestAuthProvider).

const HOST = 'com.smartsell.worker';
const DOMAINS = ['Page.', 'DOM.', 'Runtime.', 'Input.', 'Network.', 'Accessibility.', 'Emulation.setFocusEmulationEnabled'];
const RETRY_MS = [1000, 2000, 5000, 10000, 30000];

let port = null;
let retries = 0;
let retryTimer = null;
let lastError = null;
const attached = new Set();

// ---------- state that survives a service-worker restart (this browser session only) ----------

async function session() {
  const { owned = [], windowId = null } = await chrome.storage.session.get(['owned', 'windowId']);
  return { owned, windowId };
}
async function setSession(value) { await chrome.storage.session.set(value); }
async function owns(tabId) { return (await session()).owned.includes(tabId); }

async function installId() {
  const { install_id: existing } = await chrome.storage.local.get('install_id');
  if (existing) return existing;
  const id = crypto.randomUUID();
  await chrome.storage.local.set({ install_id: id });
  return id;
}

// ---------- connection to the Worker ----------

function post(message) {
  try { port?.postMessage(message); } catch { /* the port closed; onDisconnect handles it */ }
}

async function hello() {
  post({
    type: 'hello', install_id: await installId(), version: chrome.runtime.getManifest().version,
    chrome: /Chrome\/([\d.]+)/.exec(navigator.userAgent)?.[1] ?? null,
    file_access: await chrome.extension.isAllowedFileSchemeAccess(),
  });
}

function connect() {
  if (port) return;
  clearTimeout(retryTimer);
  retryTimer = null;
  try { port = chrome.runtime.connectNative(HOST); }
  catch (error) { lastError = String(error?.message ?? error); schedule(); return; }
  port.onMessage.addListener(message => { retries = 0; lastError = null; void handle(message); });
  port.onDisconnect.addListener(() => {
    lastError = chrome.runtime.lastError?.message ?? 'disconnected';
    port = null;
    void detachAll();
    void endTransfers('The SmartSell Worker disconnected');
    // A proxy through the Worker's local forwarder stops working with the Worker: go back to Chrome's own setting.
    void clearForwarderProxy();
    schedule();
  });
  void hello();
}

function schedule() {
  if (retryTimer) return;
  const delay = RETRY_MS[Math.min(retries++, RETRY_MS.length - 1)];
  retryTimer = setTimeout(() => { retryTimer = null; connect(); }, delay);
}

async function detachAll() {
  for (const tabId of [...attached]) {
    attached.delete(tabId);
    await chrome.debugger.detach({ tabId }).catch(() => {});
  }
}

// ---------- requests from the Worker ----------

function allowedUrl(value) {
  if (value === 'about:blank') return true;
  try { const url = new URL(value); return url.protocol === 'https:' || url.protocol === 'http:'; } catch { return false; }
}

async function smartsellWindow() {
  const { windowId } = await session();
  if (windowId !== null) {
    const window = await chrome.windows.get(windowId).catch(() => null);
    if (window) return window.id;
  }
  return null;
}

async function open(url) {
  if (!allowedUrl(url)) throw new Error('URL not allowed');
  let windowId = await smartsellWindow();
  let tab;
  if (windowId === null) {
    // A window of its own keeps SmartSell's work out of the owner's tab strip; unfocused so it does not take the screen.
    const window = await chrome.windows.create({ url, focused: false, type: 'normal' });
    windowId = window.id;
    tab = window.tabs[0];
  } else {
    tab = await chrome.tabs.create({ windowId, url, active: true });
  }
  const { owned } = await session();
  await setSession({ owned: [...owned, tab.id], windowId });
  return { tabId: tab.id };
}

async function requireOwned(tabId) {
  if (!Number.isInteger(tabId) || !await owns(tabId)) throw new Error('Not a SmartSell tab');
}

async function attach(tabId) {
  await requireOwned(tabId);
  if (attached.has(tabId)) return {};
  await chrome.debugger.attach({ tabId }, '1.3');
  attached.add(tabId);
  return {};
}

async function command(tabId, method, params) {
  await requireOwned(tabId);
  if (!attached.has(tabId)) throw new Error('Not attached');
  if (typeof method !== 'string' || !DOMAINS.some(prefix => method === prefix || method.startsWith(prefix))) throw new Error(`${method} is not allowed`);
  if (method === 'Page.navigate' && !allowedUrl(params?.url)) throw new Error('URL not allowed');
  return await chrome.debugger.sendCommand({ tabId }, method, params ?? {}) ?? {};
}

async function close(tabId) {
  await requireOwned(tabId);
  if (attached.delete(tabId)) await chrome.debugger.detach({ tabId }).catch(() => {});
  await chrome.tabs.remove(tabId).catch(() => {});
  const { owned } = await session();
  await setSession({ owned: owned.filter(id => id !== tabId) });
  return {};
}

async function activate(tabId) {
  await requireOwned(tabId);
  const tab = await chrome.tabs.update(tabId, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
  return {};
}

async function tabs() {
  const { owned } = await session();
  const found = [];
  for (const tabId of owned) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab) found.push({ tabId, url: tab.url ?? tab.pendingUrl ?? '', attached: attached.has(tabId) });
  }
  return { tabs: found };
}


// ---------- E57: session transfer (cookies of one platform, at the moment of use) ----------

// Must equal packages/contracts SESSION_COOKIE_DOMAINS and PROXY_PLATFORM_HOSTS (tests/connector-desktop/extension-permissions.test.ts).
const SESSION_DOMAINS = { x: ['x.com', 'twitter.com'], tiktok: ['tiktok.com'] };
const PROXY_HOSTS = ['x.com', 'twitter.com', 'twimg.com', 't.co', 'tiktok.com', 'tiktokv.com', 'tiktokv.us', 'tiktokw.us', 'tiktokcdn.com', 'tiktokcdn-us.com',
  'tiktokcdn-eu.com', 'ttwstatic.com', 'byteoversea.com', 'ibytedtos.com', 'ibyteimg.com', 'muscdn.com'];
const patternsFor = domains => domains.flatMap(domain => [`https://${domain}/*`, `https://*.${domain}/*`]);
const HOST_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

function sessionDomains(provider) {
  const domains = SESSION_DOMAINS[provider];
  if (!domains) throw new Error('Unknown platform');
  return domains;
}
function cookieDomainAllowed(provider, domain) {
  const bare = String(domain ?? '').toLowerCase().replace(/^\./, '');
  return HOST_NAME.test(bare) && sessionDomains(provider).some(allowed => bare === allowed || bare.endsWith(`.${allowed}`));
}
function sessionOrigins(provider, origins) {
  const allowed = patternsFor(sessionDomains(provider));
  if (!Array.isArray(origins) || !origins.length || origins.some(origin => !allowed.includes(origin))) throw new Error('Origins outside the platform allowlist');
  return [...origins];
}

/** transfer_id → the extension page waiting for the owner. */
const pages = new Map();

async function openTransferPage(params) {
  const url = chrome.runtime.getURL(`transfer.html?${new URLSearchParams(params)}`);
  let windowId = await smartsellWindow();
  let tab;
  if (windowId === null) {
    const created = await chrome.windows.create({ url, focused: true, type: 'normal' });
    windowId = created.id;
    tab = created.tabs[0];
    await setSession({ windowId });
  } else {
    tab = await chrome.tabs.create({ windowId, url, active: true });
    await chrome.windows.update(windowId, { focused: true }).catch(() => {});
  }
  return tab.id;
}

/** Opens the page and resolves when the owner pressed its button and Chrome granted the permission. */
async function askOwner(transferId, params) {
  if (pages.has(transferId)) throw new Error('A page for this transfer is already open');
  const tabId = await openTransferPage({ ...params, t: transferId });
  return await new Promise((resolve, reject) => { pages.set(transferId, { tabId, resolve, reject }); });
}

function settlePage(transferId, outcome, value) {
  const page = pages.get(transferId);
  if (!page) return false;
  pages.delete(transferId);
  if (outcome === 'resolve') page.resolve(value); else page.reject(value);
  return true;
}

async function endTransfers(reason) {
  for (const [transferId, page] of [...pages]) {
    settlePage(transferId, 'reject', new Error(reason));
    await chrome.tabs.remove(page.tabId).catch(() => {});
  }
}

async function keepsCookiePermission() { return (await chrome.storage.local.get('keep_session_permission')).keep_session_permission === true; }

/** Gives the cookies permission back (and the host permissions, unless the proxy sign-in still needs them). */
async function dropCookiePermission(provider) {
  if (await keepsCookiePermission()) return;
  const { proxy_auth: auth } = await chrome.storage.session.get('proxy_auth');
  await chrome.permissions.remove({ permissions: ['cookies'], ...(auth ? {} : { origins: patternsFor(sessionDomains(provider)) }) }).catch(() => {});
}

async function exportSession(message) {
  const provider = String(message.provider);
  const origins = sessionOrigins(provider, message.origins);
  await askOwner(String(message.transfer_id), { mode: 'export', p: provider, h: String(message.handle ?? ''), m: String(message.target ?? ''),
    d: sessionDomains(provider).join(','), o: origins.join(' ') });
  try {
    const seen = new Map();
    for (const domain of sessionDomains(provider)) {
      for (const cookie of await chrome.cookies.getAll({ domain })) {
        if (!cookieDomainAllowed(provider, cookie.domain) || cookie.partitionKey) continue;
        seen.set(`${cookie.name}|${cookie.domain}|${cookie.path}`, {
          name: cookie.name, value: cookie.value, domain: cookie.domain, hostOnly: cookie.hostOnly, path: cookie.path, secure: cookie.secure,
          httpOnly: cookie.httpOnly, sameSite: cookie.sameSite, session: cookie.session, expirationDate: cookie.expirationDate,
        });
      }
    }
    return { cookies: [...seen.values()] };
  } finally { await dropCookiePermission(provider); }
}

async function sessionPermission(message) {
  const provider = Object.keys(SESSION_DOMAINS).find(name => patternsFor(SESSION_DOMAINS[name]).includes(message.origins?.[0]));
  if (!provider) throw new Error('Origins outside the platform allowlist');
  const origins = sessionOrigins(provider, message.origins);
  return { granted: await chrome.permissions.contains({ permissions: ['cookies'], origins }) };
}

async function prepareImport(message) {
  const provider = String(message.provider);
  const origins = sessionOrigins(provider, message.origins);
  if (await chrome.permissions.contains({ permissions: ['cookies'], origins })) return { ready: true };
  await askOwner(String(message.transfer_id), { mode: 'import', p: provider, h: String(message.handle ?? ''), m: String(message.source ?? ''),
    d: sessionDomains(provider).join(','), o: origins.join(' ') });
  return { ready: true };
}

async function importSession(message) {
  const provider = String(message.provider);
  const origins = sessionOrigins(provider, message.origins);
  if (!await chrome.permissions.contains({ permissions: ['cookies'], origins })) throw new Error('PERMISSION_DENIED: the cookies permission is not granted');
  if (!Array.isArray(message.cookies) || message.cookies.length > 300) throw new Error('Invalid cookie list');
  // Every cookie must be on the allowlist, or nothing is written.
  for (const cookie of message.cookies) {
    const host = (() => { try { return new URL(cookie.url).hostname; } catch { return ''; } })();
    if (!cookieDomainAllowed(provider, host) || (cookie.domain !== undefined && !cookieDomainAllowed(provider, cookie.domain)) || !String(cookie.url).startsWith('https://')) {
      throw new Error('A cookie outside the platform allowlist');
    }
  }
  let written = 0;
  try {
    for (const cookie of message.cookies) {
      const details = { url: cookie.url, name: cookie.name, value: cookie.value, path: cookie.path, secure: cookie.secure, httpOnly: cookie.httpOnly, sameSite: cookie.sameSite };
      if (cookie.domain !== undefined) details.domain = cookie.domain;
      if (cookie.expirationDate !== undefined) details.expirationDate = cookie.expirationDate;
      if (await chrome.cookies.set(details)) written++;
    }
  } finally { await dropCookiePermission(provider); }
  return { written };
}

async function cancelSession(message) {
  const transferId = String(message.transfer_id);
  const page = pages.get(transferId);
  if (settlePage(transferId, 'reject', new Error('cancelled'))) await chrome.tabs.remove(page.tabId).catch(() => {});
  return {};
}

// Messages from the extension's own transfer page (never from web pages: there is no externally_connectable).
function fromTransferPage(sender) {
  return sender.id === chrome.runtime.id && typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL('transfer.html'));
}

// ---------- E57: the machine proxy (platform hosts only) ----------

const DIRECTIVE = /^(PROXY|HTTPS|SOCKS5) (\[[0-9a-f:]+\]|[a-z0-9.-]+):\d{1,5}$/;

function pacScript(directive, hosts) {
  return [
    "// SmartSell Worker (E57): only the platforms SmartSell operates go through this machine's proxy.",
    'function FindProxyForURL(url, host) {',
    '  host = host.toLowerCase();',
    `  var hosts = ${JSON.stringify(hosts)};`,
    '  for (var i = 0; i < hosts.length; i++) {',
    `    if (host === hosts[i] || dnsDomainIs(host, '.' + hosts[i])) return ${JSON.stringify(directive)};`,
    '  }',
    "  return 'DIRECT';",
    '}',
  ].join('\n');
}

const AUTH_PERMISSIONS = () => ({ permissions: ['webRequest', 'webRequestAuthProvider'], origins: patternsFor(PROXY_HOSTS) });
async function hasAuthPermission() { return await chrome.permissions.contains(AUTH_PERMISSIONS()); }

async function proxyApply(message) {
  const directive = String(message.directive ?? '');
  if (!DIRECTIVE.test(directive)) throw new Error('Invalid proxy directive');
  const hosts = Array.isArray(message.hosts) ? message.hosts.map(host => String(host).toLowerCase()) : [];
  if (!hosts.length || hosts.length > 64 || hosts.some(host => !HOST_NAME.test(host))) throw new Error('Invalid proxy hosts');
  const current = await chrome.proxy.settings.get({ incognito: false });
  if (current.levelOfControl === 'not_controllable' || current.levelOfControl === 'controlled_by_other_extensions') {
    throw new Error(`NOT_CONTROLLABLE: ${current.levelOfControl}`);
  }
  await chrome.proxy.settings.set({ value: { mode: 'pac_script', pacScript: { data: pacScript(directive, hosts), mandatory: true } }, scope: 'regular' });
  await chrome.storage.local.set({ proxy: { directive, hosts, forwarder: message.forwarder === true } });
  const auth = message.auth;
  if (!auth) { await chrome.storage.session.remove('proxy_auth'); return { ok: true }; }
  if (typeof auth.host !== 'string' || !Number.isInteger(auth.port) || typeof auth.username !== 'string' || typeof auth.password !== 'string') throw new Error('Invalid proxy sign-in');
  await chrome.storage.session.set({ proxy_auth: { host: auth.host.toLowerCase().replace(/^\[|\]$/g, ''), port: auth.port, username: auth.username, password: auth.password } });
  if (!await hasAuthPermission()) return { ok: true, needs_permission: true };
  listenForAuth();
  return { ok: true };
}

async function proxyClear() {
  await chrome.proxy.settings.clear({ scope: 'regular' });
  await chrome.storage.local.remove('proxy');
  await chrome.storage.session.remove('proxy_auth');
  return {};
}

async function clearForwarderProxy() {
  const { proxy } = await chrome.storage.local.get('proxy');
  if (proxy?.forwarder) await proxyClear().catch(() => {});
}

async function proxyStatus() {
  const current = await chrome.proxy.settings.get({ incognito: false });
  const { proxy } = await chrome.storage.local.get('proxy');
  const { proxy_auth: auth } = await chrome.storage.session.get('proxy_auth');
  return { level: current.levelOfControl, mode: current.value?.mode ?? null, configured: !!proxy, auth: !!auth, auth_permission: await hasAuthPermission() };
}

const attempts = new Map();
function onAuthRequired(details, callback) {
  (async () => {
    if (!details.isProxy) return {};
    const { proxy_auth: auth } = await chrome.storage.session.get('proxy_auth');
    const challenger = details.challenger ?? {};
    if (!auth || String(challenger.host ?? '').toLowerCase().replace(/^\[|\]$/g, '') !== auth.host || challenger.port !== auth.port) return {};
    const count = (attempts.get(details.requestId) ?? 0) + 1;
    attempts.set(details.requestId, count);
    if (attempts.size > 500) attempts.delete(attempts.keys().next().value);
    // A second 407 for the same request means the stored password is wrong: stop instead of looping.
    if (count > 1) return { cancel: true };
    return { authCredentials: { username: auth.username, password: auth.password } };
  })().then(callback, () => callback({}));
}
let authListening = false;
function listenForAuth() {
  if (authListening || !chrome.webRequest?.onAuthRequired) return;
  chrome.webRequest.onAuthRequired.addListener(onAuthRequired, { urls: ['<all_urls>'] }, ['asyncBlocking']);
  authListening = true;
}
// Registered at start-up so Chrome can wake this service worker for a proxy's 407 (only once the owner allowed it).
listenForAuth();
chrome.permissions.onAdded.addListener(listenForAuth);

const operations = {
  open: message => open(String(message.url ?? 'about:blank')),
  attach: message => attach(message.tabId),
  cdp: message => command(message.tabId, message.method, message.params),
  close: message => close(message.tabId),
  activate: message => activate(message.tabId),
  tabs: () => tabs(),
  'session.permission': message => sessionPermission(message),
  'session.export': message => exportSession(message),
  'session.import.prepare': message => prepareImport(message),
  'session.import': message => importSession(message),
  'session.cancel': message => cancelSession(message),
  'proxy.apply': message => proxyApply(message),
  'proxy.clear': () => proxyClear(),
  'proxy.status': () => proxyStatus(),
};

async function handle(message) {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'ping') { post({ type: 'pong' }); return; }
  const operation = operations[message.op];
  if (typeof message.id !== 'number') return;
  if (!operation) { post({ id: message.id, error: `Unknown operation ${String(message.op)}` }); return; }
  try { post({ id: message.id, result: await operation(message) }); }
  catch (error) { post({ id: message.id, error: String(error?.message ?? error) }); }
}

// ---------- events back to the Worker ----------

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (source.tabId !== undefined && attached.has(source.tabId)) post({ type: 'event', tabId: source.tabId, method, params: params ?? {} });
});
chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId === undefined || !attached.delete(source.tabId)) return;
  // reason "canceled_by_user": the owner pressed Cancel on Chrome's debugging bar. The Worker stops that job.
  post({ type: 'detached', tabId: source.tabId, reason });
});
chrome.tabs.onRemoved.addListener(tabId => {
  for (const [transferId, page] of pages) if (page.tabId === tabId) settlePage(transferId, 'reject', new Error('PERMISSION_DENIED: the page was closed'));
  void session().then(({ owned }) => {
    if (!owned.includes(tabId)) return;
    attached.delete(tabId);
    post({ type: 'closed', tabId });
    return setSession({ owned: owned.filter(id => id !== tabId) });
  });
});

// ---------- popup status ----------

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (fromTransferPage(sender) && (message?.type === 'transfer-approved' || message?.type === 'transfer-declined')) {
    const ok = message.type === 'transfer-approved';
    const settled = settlePage(String(message.transfer_id), ok ? 'resolve' : 'reject', ok ? {} : new Error('PERMISSION_DENIED: the owner declined'));
    void (ok && message.keep === true ? chrome.storage.local.set({ keep_session_permission: true }) : Promise.resolve()).then(() => reply({ ok: settled }));
    return true;
  }
  if (sender.id === chrome.runtime.id && message?.type === 'forget-session-permission') {
    void chrome.storage.local.remove('keep_session_permission')
      .then(() => chrome.permissions.remove({ permissions: ['cookies'] }).catch(() => false)).then(() => reply({ ok: true }));
    return true;
  }
  if (sender.id !== chrome.runtime.id || message?.type !== 'status') return false;
  void Promise.all([installId(), chrome.extension.isAllowedFileSchemeAccess(), proxyStatus().catch(() => null), keepsCookiePermission()]).then(([id, fileAccess, proxy, keep]) => reply({
    connected: !!port && !lastError, error: lastError, install_id: id, file_access: fileAccess, tabs: attached.size, proxy, keep_session_permission: keep,
  }));
  return true;
});

// ---------- start ----------

// An open native port keeps this service worker alive; the alarm brings it back after Chrome stopped it while the Worker
// App was not running.
chrome.alarms.create('smartsell-reconnect', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === 'smartsell-reconnect') connect(); });
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
// A forwarder proxy left from an earlier Worker run points at a port that is gone; the Worker applies it again on connect.
void clearForwarderProxy().finally(connect);
