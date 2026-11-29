// Test helper: a stand-in for the owner's own Chrome — Playwright's Chromium with the real SmartSell extension
// (apps/connector-desktop/extension) loaded and the native messaging host registered in its user-data folder, pointing
// at one Worker data directory's bridge socket. Nothing is written into the user's real Chrome folders.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgeSocketPath } from '../../apps/connector-desktop/src/browser-bridge/bridge.ts';
import { registerNativeHost } from '../../apps/connector-desktop/src/browser-bridge/native-host.ts';

const require = createRequire(import.meta.url);
export const extensionDir = fileURLToPath(new URL('../../apps/connector-desktop/extension/', import.meta.url));

type Context = { close(): Promise<void>; newPage(): Promise<{ goto(url: string): Promise<unknown>; close(): Promise<void> }>; pages(): unknown[];
  addCookies?(cookies: object[]): Promise<void>; cookies?(urls?: string | string[]): Promise<{ name: string; value: string; domain: string }[]>;
  waitForEvent?(event: 'page', options?: { timeout?: number; predicate?(page: { url(): string }): boolean }): Promise<{ url(): string; click(selector: string): Promise<void>; waitForLoadState(): Promise<void> }> };

export interface OwnerChrome { context: Context; userDataDir: string; close(): Promise<void> }

/** Why the own-Chrome tests cannot run here, or undefined. */
export function ownChromeUnavailable(): string | undefined {
  if (process.platform === 'win32') return 'the test relay uses nc -U (macOS / Linux)';
  try {
    const { chromium } = require('@playwright/test') as { chromium: { executablePath(): string } };
    const path = chromium.executablePath();
    if (!path || !require('node:fs').existsSync(path)) return 'Playwright Chromium is not installed (pnpm exec playwright install chromium)';
  } catch { return '@playwright/test is not installed'; }
  return undefined;
}

/**
 * E57: a copy of the extension whose optional permissions (cookies, webRequest, the platform hosts) are granted at install,
 * so a stand-in can exercise the code behind chrome.permissions.request without Chrome's permission bubble (which only a
 * person can press in real Chrome). Remove the folder when done.
 */
export function extensionWithOptionalGranted(extraHosts: string[] = []): string {
  const dir = mkdtempSync(join(tmpdir(), 'ss-extension-granted-'));
  cpSync(extensionDir, dir, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as Record<string, string[] | undefined>;
  manifest.permissions = [...manifest.permissions ?? [], ...manifest.optional_permissions ?? []];
  manifest.host_permissions = [...manifest.optional_host_permissions ?? [], ...extraHosts];
  delete manifest.optional_permissions;
  delete manifest.optional_host_permissions;
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return dir;
}

export async function launchOwnerChrome(workerDataDir: string, options: { headless?: boolean; extensionPath?: string } = {}): Promise<OwnerChrome> {
  const extension = options.extensionPath ?? extensionDir;
  const { chromium } = require('@playwright/test') as { chromium: { launchPersistentContext(dir: string, options: object): Promise<Context> } };
  const userDataDir = mkdtempSync(join(tmpdir(), 'ss-owner-chrome-'));
  await registerNativeHost({ dataDir: workerDataDir, socketPath: bridgeSocketPath(workerDataDir), hostDirs: [join(userDataDir, 'NativeMessagingHosts')] });
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium', headless: options.headless ?? true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  return {
    context, userDataDir,
    async close() {
      await context.close().catch(() => {});
      rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}
