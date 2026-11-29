import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test as base } from '@playwright/test';
import { buildWebsite } from '../../scripts/website.mjs';
import { HUB, docsWorkspace, standInMainProcess, workerScenes, workerState } from './docs-fixture.mjs';
import { localDev } from './local-dev.mjs';
import { VIDEO_SCENES } from './docs-video-scenes.mjs';

// Records the screen parts of the tutorial video (docs/video-script.md) from the real web app, the real Worker App screen
// and the website, with the same made-up data as the manual's screenshots (docs-fixture.mjs). Skipped unless asked for:
//   SMARTSELL_DOCS_VIDEO=1 pnpm exec playwright test tests/web-e2e/docs-video.spec.mjs
// One .webm per scene (docs-video-scenes.mjs) lands in .local/docs-video/, which git ignores (SMARTSELL_DOCS_VIDEO_DIR
// picks another folder; SMARTSELL_DOCS_VIDEO_PACE=2 makes every pause twice as long, default 1.6). Never commit the videos. The terminal and the AI assistant's chat are recorded by hand (see the
// script). Everything runs against the local dev hub in Playwright's own browser: no real accounts, sites or Chrome.
const test = base.extend({ dev: localDev });
test.skip(process.env.SMARTSELL_DOCS_VIDEO !== '1', 'set SMARTSELL_DOCS_VIDEO=1 to record the tutorial video\'s screen scenes');
test.setTimeout(600_000);

const SIZE = { width: 1280, height: 800 };
/** How long the pauses are, relative to the base timings below; slower suits a narrator. */
const PACE = Math.max(0.5, Number(process.env.SMARTSELL_DOCS_VIDEO_PACE) || 1.6);
const out = process.env.SMARTSELL_DOCS_VIDEO_DIR ? resolve(process.env.SMARTSELL_DOCS_VIDEO_DIR) : fileURLToPath(new URL('../../.local/docs-video/', import.meta.url));
const workerApp = pathToFileURL(fileURLToPath(new URL('../../apps/connector-desktop/ui/index.html', import.meta.url))).href;

/** A visible pointer for the recording (Playwright's videos have none) that follows the mouse and darkens on press. */
function pointer() {
  const install = () => {
    if (document.getElementById('docs-video-pointer')) return;
    const dot = document.createElement('div');
    dot.id = 'docs-video-pointer';
    dot.setAttribute('aria-hidden', 'true');
    Object.assign(dot.style, { position: 'fixed', left: '0', top: '0', width: '24px', height: '24px', margin: '-12px 0 0 -12px', borderRadius: '50%',
      background: 'rgba(67, 56, 202, 0.28)', border: '2px solid rgba(67, 56, 202, 0.9)', zIndex: '2147483647', pointerEvents: 'none',
      transform: 'translate(-100px, -100px)' });
    document.documentElement.appendChild(dot);
    addEventListener('mousemove', event => { dot.style.transform = `translate(${event.clientX}px, ${event.clientY}px)`; }, true);
    addEventListener('mousedown', () => { dot.style.background = 'rgba(67, 56, 202, 0.7)'; }, true);
    addEventListener('mouseup', () => { dot.style.background = 'rgba(67, 56, 202, 0.28)'; }, true);
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', install); else install();
}

/**
 * From the first paint on, the dev server's loopback origin reads as the tailnet address a real hub has (the same rule as
 * docs-fixture.mjs replaceOrigin, kept self-contained: init scripts cannot import, and the web app's CSP forbids eval).
 */
function maskOrigin([origin, hub]) {
  const fix = () => {
    if (!document.body) return;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(origin)) node.nodeValue = node.nodeValue.replaceAll(origin, hub);
    for (const input of document.body.querySelectorAll('input, textarea')) if (input.value.includes(origin)) input.value = input.value.replaceAll(origin, hub);
  };
  const watch = () => { fix(); new MutationObserver(fix).observe(document.documentElement, { subtree: true, childList: true, characterData: true }); };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', watch); else watch();
}

const beat = (page, ms = 1200) => page.waitForTimeout(Math.round(ms * PACE));
/** Moves the pointer to the middle of `target` in small steps, as a person would, then rests on it. */
async function glide(page, target, rest = 900) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (box) await page.mouse.move(box.x + Math.min(box.width / 2, 160), box.y + box.height / 2, { steps: 30 });
  await beat(page, rest);
}
/** Scrolls smoothly until `target` sits just below the sticky top bar. */
async function smoothScroll(page, target, rest = 1500) {
  await target.evaluate(element => window.scrollTo({ top: element.getBoundingClientRect().top + window.scrollY - 96, behavior: 'smooth' }));
  await beat(page, rest);
}
async function scrollBy(page, dy, rest = 1500) {
  await page.evaluate(by => window.scrollBy({ top: by, behavior: 'smooth' }), dy);
  await beat(page, rest);
}

test('tutorial video: the screen scenes of docs/video-script.md, one .webm each', async ({ page, browser, dev }) => {
  await mkdir(out, { recursive: true });
  const raw = await mkdtemp(join(tmpdir(), 'smartsell-docs-video-'));
  const site = await mkdtemp(join(tmpdir(), 'smartsell-docs-video-site-'));
  let alive;
  try {
    await page.context().addInitScript(() => localStorage.setItem('smartsell-language', 'zh-Hant'));
    const fixture = await docsWorkspace(page, dev, { schedule: false });
    const { ws } = fixture;
    // Both machines stay online and take every settings change, as running Workers do (a heartbeat echoes the generation).
    const heartbeat = () => Promise.all([fixture.machine.heartbeat(), fixture.winC.heartbeat()]);
    await heartbeat();
    await heartbeat();
    alive = setInterval(() => { void heartbeat().catch(() => {}); }, 10_000);
    const session = await page.context().storageState();
    await buildWebsite({ out: site });
    let post = null;

    /** Records one scene in a fresh window of the same size and saves it as <id>.webm. */
    const record = async (id, run) => {
      expect(VIDEO_SCENES.map(scene => scene.id)).toContain(id);
      const context = await browser.newContext({ viewport: SIZE, timezoneId: 'Asia/Taipei', locale: 'zh-TW', colorScheme: 'light',
        storageState: session, recordVideo: { dir: raw, size: SIZE } });
      await context.addInitScript(() => localStorage.setItem('smartsell-language', 'zh-Hant'));
      await context.addInitScript(pointer);
      await context.addInitScript(maskOrigin, [dev.origin, HUB]);
      const scene = await context.newPage();
      try { await run(scene); await beat(scene, 1000); } finally {
        const video = scene.video();
        await context.close();
        await video?.saveAs(join(out, `${id}.webm`));
        await video?.delete();
      }
    };
    const worker = async (scene, name) => {
      await scene.addInitScript(standInMainProcess, workerState(workerScenes[name]));
      await scene.goto(workerApp);
      await expect(scene.locator('#app .card').first()).toBeVisible();
    };

    await record('00-intro', async scene => {
      await scene.goto(pathToFileURL(join(site, 'index.html')).href);
      await beat(scene, 2500);
      await glide(scene, scene.getByRole('heading', { level: 1 }), 2000);
      await smoothScroll(scene, scene.locator('#how'), 3000);
      await smoothScroll(scene, scene.locator('#rules'), 3500);
    });

    await record('01-setup-wizard', async scene => {
      await scene.goto(`${ws.app}/get-started`);
      await expect(scene.getByRole('main')).toBeVisible();
      await beat(scene, 2000);
      await glide(scene, scene.getByRole('main').getByText('連接機器').first(), 1500);
      await scrollBy(scene, 500, 2500);
      await scrollBy(scene, -500, 1500);
    });

    await record('02-pair-worker', async scene => {
      await worker(scene, 'worker-role.png');
      await beat(scene, 1500);
      await glide(scene, scene.locator('#app .card').first(), 1500);
      await worker(scene, 'worker-pair.png');
      await beat(scene, 1500);
      await glide(scene, scene.locator('#app input').first(), 2500);
      await scene.goto(`${ws.app}/machines`);
      await expect(scene.getByRole('main')).toContainText('Mac-B');
      await glide(scene, scene.getByRole('main').getByText('Mac-B').first(), 2500);
    });

    await record('03-own-chrome', async scene => {
      await worker(scene, 'worker-chrome-setup.png');
      await beat(scene, 1500);
      await scrollBy(scene, 400, 3000);
      await worker(scene, 'worker-running.png');
      await beat(scene, 1500);
      await glide(scene, scene.getByText('已連上你的 Chrome').first(), 2500);
      await glide(scene, scene.getByText('navigator.webdriver').first(), 2500);
    });

    await record('04-readiness', async scene => {
      await scene.goto(`${ws.app}/channels/${fixture.channelId}`);
      await expect(scene.getByRole('heading', { level: 2, name: '代按發布', exact: true })).toBeVisible();
      await beat(scene, 1500);
      await glide(scene, scene.getByText('就緒清單').first(), 2500);
      await smoothScroll(scene, scene.getByRole('heading', { level: 2, name: '代按發布', exact: true }), 3500);
      await glide(scene, scene.getByText('試跑').first(), 2500);
      await scrollBy(scene, 600, 2500);
    });

    await record('05-connect-agent', async scene => {
      await worker(scene, 'worker-laptop.png');
      await beat(scene, 2500);
      await scene.goto(`${ws.app}/agent`);
      await expect(scene.getByRole('main')).toBeVisible();
      await beat(scene, 2000);
      await scrollBy(scene, 500, 3000);
      await smoothScroll(scene, scene.getByText('活動紀錄').first(), 3000);
    });

    await record('06-ask-to-post', async scene => {
      await scene.goto(ws.app);
      await expect(scene.getByRole('main')).toContainText('lurelab_x');
      await beat(scene, 2500);
      // What the AI assistant does when the owner asks it to post (the chat itself is recorded by hand).
      post = await fixture.schedulePost();
      await Promise.all([fixture.machine.heartbeat(), fixture.winC.heartbeat()]);
      await scene.reload();
      await expect(scene.getByRole('main')).toContainText('新路亞實測');
      await smoothScroll(scene, scene.getByText('接下來 48 小時').first(), 2000);
      await glide(scene, scene.getByText('剛由 Codex 排程').first(), 3000);
    });

    await record('07-review', async scene => {
      await scene.goto(ws.app);
      await expect(scene.getByRole('main')).toContainText('要你處理');
      await beat(scene, 1500);
      await glide(scene, scene.getByText('要你處理').first(), 2000);
      await scene.goto(`${ws.app}/posts/${post.post_id}`);
      await expect(scene.getByRole('main')).toContainText('新路亞實測');
      await beat(scene, 2000);
      await glide(scene, scene.getByRole('main').getByText('Mac-B').first(), 2000);
      await scrollBy(scene, 500, 3000);
      await scene.goto(`${ws.app}/calendar`);
      await expect(scene.getByRole('main')).toContainText('lurelab');
      await beat(scene, 3000);
    });
  } finally {
    clearInterval(alive);
    await rm(raw, { recursive: true, force: true });
    await rm(site, { recursive: true, force: true });
  }
});
