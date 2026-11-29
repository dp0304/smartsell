// Side-effect module: import it before stack.ts. The stack's Chrome (SMARTSELL_CHROME_PATH, read when stack.ts loads) becomes
// Playwright's Chromium, so a test never starts the Google Chrome installed on the machine (the owner's browser).
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
try {
  const { chromium } = require('@playwright/test') as { chromium: { executablePath(): string } };
  const path = chromium.executablePath();
  if (path && existsSync(path)) process.env.SMARTSELL_CHROME_PATH = path;
} catch { /* ownChromeUnavailable() reports why the test is skipped */ }
