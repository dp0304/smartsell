import { mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { expect, test as base } from '@playwright/test';
import { HUB, docsWorkspace, replaceOrigin, standInMainProcess, workerScenes, workerState } from './docs-fixture.mjs';
import { localDev } from './local-dev.mjs';

// Screenshots for the owner's manual (docs/user-guide.md), taken from the real web app and the real Worker App screen
// (apps/connector-desktop/ui) with made-up data. Skipped unless asked for:
//   SMARTSELL_DOCS_SCREENSHOTS=1 pnpm exec playwright test tests/web-e2e/docs-screenshots.spec.mjs
// The images land in docs/images/. Only fixture names appear in them (Mac-B, Win-C, @lurelab_x; docs-fixture.mjs, shared
// with the tutorial video's docs-video.spec.mjs); no real paths or hosts.
const test = base.extend({ dev: localDev });
test.skip(process.env.SMARTSELL_DOCS_SCREENSHOTS !== '1', 'set SMARTSELL_DOCS_SCREENSHOTS=1 to refresh the manual\'s screenshots');
test.use({ viewport: { width: 1280, height: 800 }, timezoneId: 'Asia/Taipei', locale: 'zh-TW' });
test.setTimeout(120_000);

const out = new URL('../../docs/images/', import.meta.url);
/** The dev server's loopback origin is shown as the tailnet address a real hub has; focus rings from page load are dropped. */
const shot = async (target, name, options = {}) => {
  await mkdir(out, { recursive: true });
  if (target.evaluate) {
    await target.evaluate(() => document.activeElement?.blur?.());
    const origin = new URL(target.url()).origin;
    if (origin.startsWith('http')) await target.evaluate(replaceOrigin, [origin, HUB]);   // file:// pages (the Worker App) have none
  }
  await target.screenshot({ path: new URL(name, out).pathname, ...options });
};

test('web app: today, post, account, machine, calendar, agent and setup pages', async ({ page, dev }) => {
  await page.context().addInitScript(() => localStorage.setItem('smartsell-language', 'zh-Hant'));
  const fixture = await docsWorkspace(page, dev);
  const { ws, post } = fixture;

  await page.goto(ws.app);
  await expect(page.getByRole('main')).toContainText('lurelab_x');
  await shot(page, 'web-today.png', { fullPage: true });

  await page.goto(`${ws.app}/posts/${post.post_id}`);
  await expect(page.getByRole('main')).toContainText('新路亞實測');
  await shot(page, 'web-post.png', { fullPage: true });

  await page.goto(`${ws.app}/channels/${fixture.channelId}`);
  await expect(page.getByRole('heading', { level: 2, name: '代按發布', exact: true })).toBeVisible();
  await shot(page, 'web-channel.png', { fullPage: true });

  await page.goto(`${ws.app}/machines/${fixture.machine.id}`);
  await expect(page.getByRole('form', { name: /遙控/ })).toBeVisible();
  await shot(page, 'web-machine.png', { fullPage: true });

  await page.goto(`${ws.app}/calendar`);
  await expect(page.getByRole('main')).toContainText('lurelab');
  await shot(page, 'web-calendar.png');

  await page.goto(`${ws.app}/agent`);
  await expect(page.getByRole('main')).toBeVisible();
  await shot(page, 'web-agent.png', { fullPage: true });

  await page.goto(`${ws.app}/get-started`);
  await expect(page.getByRole('main')).toBeVisible();
  await shot(page, 'web-setup.png', { fullPage: true });

  // The English README shows the same page in English.
  await page.context().addInitScript(() => localStorage.setItem('smartsell-language', 'en'));
  await page.goto(ws.app);
  await expect(page.getByRole('main')).toContainText('lurelab_x');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Today');
  await shot(page, 'web-today-en.png', { fullPage: true });
});

test('Worker App: choosing the role, pairing, installing the extension, running, laptop mode', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 900, height: 780 } });
  const index = pathToFileURL(new URL('../../apps/connector-desktop/ui/index.html', import.meta.url).pathname).href;
  for (const [name, scene] of Object.entries(workerScenes)) {
    await page.addInitScript(standInMainProcess, workerState(scene));
    await page.goto(index);
    await expect(page.locator('#app .card').first()).toBeVisible();
    await shot(page, name, { fullPage: true });
  }
  await page.close();
});
