// The made-up data behind the manual's screenshots (docs-screenshots.spec.mjs) and the tutorial video's recordings
// (docs-video.spec.mjs), so both show the same shop, machines and post: workspace "Lure Lab 釣具", owner 店長, Mac-B with
// X @lurelab_x, Win-C with TikTok @lurelab_tt, a video scheduled to both, and a hub at a tailnet address. No real paths,
// hosts or accounts appear.
import { agentConnection, mcpClient, ownerWorkspace, pairMachine, schedulePost, uploadMedia } from './phase1-fixture.mjs';

/** The address shown instead of the dev server's loopback origin. */
export const HUB = 'https://hub.tail1234.ts.net';
export const CAPTION = '新路亞實測 🎣 #fishing #lure';

/**
 * Builds the workspace in the running dev hub: Mac-B (X), Win-C (TikTok), Codex connected over MCP, a video uploaded and,
 * unless `schedule` is false, one post to both accounts tomorrow at 09:00. Remote control is on for Mac-B's Chrome.
 * `schedulePost()` schedules the post later (the video's "ask it to post" scene).
 */
export async function docsWorkspace(page, dev, { schedule = true } = {}) {
  const ws = await ownerWorkspace(page, dev, { workspaceName: 'Lure Lab 釣具', name: '店長' });
  await ws.rest('PUT', '/hub/alerts/channels', { preferences: { daily_summary: false } });
  const machine = await pairMachine(dev, ws, 'Mac-B');
  await machine.heartbeat();
  const channelId = await machine.addChannel('x', 'lurelab_x');
  await machine.heartbeat();
  const connection = await agentConnection(ws, '筆電的 Codex');
  const agent = mcpClient(connection.mcp_url, connection.token);
  await agent.initialize();
  const fixture = { ws, machine, channelId, agent, media: await uploadMedia(dev, connection.token) };
  const winC = await pairMachine(dev, ws, 'Win-C', { platform: 'win32' });
  await winC.heartbeat();
  const tiktok = await winC.addChannel('tiktok', 'lurelab_tt', '7301234567890123456');   // TikTok's identity is the numeric user id
  await winC.heartbeat();
  const post = async () => (await schedulePost(fixture, { caption: CAPTION, channels: [fixture.channelId, tiktok] })).post;
  const scheduled = schedule ? await post() : null;
  await ws.rest('PUT', `/hub/machines/${fixture.machine.id}/remote-control`,
    { browser: { enabled: true, sites: ['seller.example.com'] }, phone: { enabled: false, apps: [] } });
  return { ...fixture, winC, tiktok, connection, post: scheduled, schedulePost: post };
}

/** For page.evaluate or an init script: shows `hub` wherever the page has the dev server's `origin`. */
export function replaceOrigin([origin, hub]) {
  const fix = root => {
    if (!root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(origin)) node.nodeValue = node.nodeValue.replaceAll(origin, hub);
    for (const input of root.querySelectorAll?.('input, textarea') ?? []) if (input.value.includes(origin)) input.value = input.value.replaceAll(origin, hub);
  };
  fix(document.body);
  return fix;
}

// The Worker App's own screen with a stand-in for its main process (preload's window.smartsell).
export const workerBase = {
  hub_origin: HUB, machine_name: 'Mac-B', connection: 'online', clock_offset_ms: 120, clock_warning: false,
  machine_paused: false, pause_all: false, outbox_depth: 0, posture: { os: 'darwin' }, posture_advice: [], update: null, autostart: true,
  emergency_stop: false, phase: 'running', enrollment: null, remote: null,
};
const extensionDir = '/Users/you/Documents/SmartSell Worker/chrome-extension';
const channel = { social_account_id: 'c1', provider: 'x', handle: 'lurelab_x', profile_key: 'ch-1', blocked: false, paused: false,
  effective_mode: 'auto', last_login_check_at: '2026-11-26T01:10:00Z' };

/** The Worker App screens, by the manual's screenshot file names. */
export const workerScenes = {
  'worker-role.png': { settings: { role: null } },
  'worker-pair.png': { settings: { role: 'worker' }, worker: { ...workerBase, phase: 'unpaired' } },
  'worker-chrome-setup.png': { settings: { role: 'worker' }, worker: { ...workerBase, channels: [], jobs: [],
    browser: { mode: 'own_chrome', chosen: true, extension_dir: extensionDir, host_registered: true, connected: [], bindings: {} } } },
  'worker-running.png': { settings: { role: 'worker' }, worker: { ...workerBase, channels: [channel],
    browser: { mode: 'own_chrome', chosen: true, extension_dir: extensionDir, host_registered: true, bindings: {},
      connected: [{ install_id: 'a1b2c3d4e5f6', version: '0.3.0', chrome: '142.0.7444.60', file_access: true, webdriver: false, connected_at: '2026-11-26T01:00:00Z' }] },
    remote: { browser: { enabled: true, sites: ['seller.example.com'] }, phone: { enabled: false, apps: [] } },
    jobs: [{ job_id: 'j1', kind: 'publish_post', dry_run: false, state: 'claimed', not_before: '2026-11-27T01:00:00Z', channel_label: 'X @lurelab_x', needs_owner: false }] } },
  'worker-laptop.png': { settings: { role: 'agent' }, agent: { hub_origin: HUB, alerts_state: 'open', connected_client: 'claude_code',
    uploads: [{ filename: 'video.mp4', status: 'uploading', received: 61_000_000, bytes: 96_000_000 }],
    alerts: [{ severity: 'warning', title: 'X @lurelab_x 要你核准', body: '明天 09:00 的貼文在等你核准。', at: '2026-11-26T01:20:00Z', web_url: `${HUB}/` }] } },
};

/** The whole state the Worker App's renderer receives for one scene. */
export function workerState(scene) {
  return { product: 'SmartSell Worker', version: '0.3.0', platform: 'darwin', default_machine_name: 'Mac-B', now: new Date().toISOString(),
    notifications: [], power: { blocking_sleep: false, reasons: [] }, worker: null, agent: null, ...scene,
    settings: { autostart: true, legacy_lines: false, ...scene.settings } };
}

/** For page.addInitScript before the Worker App's index.html loads: answers the renderer's calls with `state`. */
export function standInMainProcess(state) {
  window.smartsell = { call: async () => ({ state }), onChange() {} };
}
