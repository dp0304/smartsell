import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { RELAY_NPM_PACKAGE, RELAY_NPM_PUBLISHED } from '../../../../../packages/agent-relay/src/npm-package';

registerHooks({ load: (url, context, next) => url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context) });
// The page modules read these at import time (as in setup-page.test.tsx).
const globals = globalThis as unknown as { localStorage?: unknown; document?: unknown; window?: unknown };
const storage = new Map<string, string>();
globals.localStorage ??= { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) };
globals.document ??= { documentElement: {} };
globals.window ??= { location: { origin: 'https://workbench.example.test' } };

// E52: the relay on npm (smartsell-mcp). The Agent page shows the npx form only once RELAY_NPM_PUBLISHED is true; until then
// the download-from-the-hub command (O5) stays.
const hub = 'https://hub.example.ts.net';

test('until smartsell-mcp is published the Agent page keeps the download command; the npx form is ready behind the switch', async () => {
  const { relayCommands } = await import('./setup-hub');
  assert.equal(RELAY_NPM_PACKAGE, 'smartsell-mcp');
  assert.deepEqual(relayCommands(hub, 'unix', '/Users/me'), relayCommands(hub, 'unix', '/Users/me', RELAY_NPM_PUBLISHED), 'the default follows the switch');
  const today = relayCommands(hub, 'unix', '/Users/me', false);
  assert.match(today.install, /curl -fsSL https:\/\/hub\.example\.ts\.net\/agent\/relay\.mjs/);
  assert.match(today.codex, /-- node ~\/\.smartsell\/relay\.mjs/);

  const unix = relayCommands(hub, 'unix', '/Users/me', true);
  assert.equal(unix.install, 'mkdir -p ~/.smartsell && mv ~/Downloads/token ~/.smartsell/token && chmod 600 ~/.smartsell/token');
  assert.equal(unix.codex, `codex mcp add smartsell -- npx -y smartsell-mcp@latest --hub ${hub} --token-file ~/.smartsell/token`);
  assert.equal(unix.claude, `claude mcp add --scope user smartsell -- npx -y smartsell-mcp@latest --hub ${hub} --token-file ~/.smartsell/token`);
  assert.deepEqual(JSON.parse(unix.workbuddy), { smartsell: { command: 'npx', args: ['-y', 'smartsell-mcp@latest', '--hub', hub, '--token-file', '/Users/me/.smartsell/token'] } });

  // Windows: npx is a .cmd script, so every client starts it through cmd /c; PowerShell gets no curl, chmod or ~.
  const win = relayCommands(hub, 'windows', 'C:\\Users\\me', true);
  assert.equal(win.install, 'New-Item -ItemType Directory -Force "$HOME\\.smartsell" | Out-Null\nMove-Item -Force "$HOME\\Downloads\\token" "$HOME\\.smartsell\\token"');
  assert.equal(win.codex, `codex mcp add smartsell '--' cmd /c npx -y smartsell-mcp@latest --hub ${hub} --token-file "$HOME\\.smartsell\\token"`);
  assert.equal(win.claude, `claude mcp add --scope user smartsell '--' cmd /c npx -y smartsell-mcp@latest --hub ${hub} --token-file "$HOME\\.smartsell\\token"`);
  assert.deepEqual(JSON.parse(win.workbuddy), { smartsell: { command: 'cmd', args: ['/c', 'npx', '-y', 'smartsell-mcp@latest', '--hub', hub, '--token-file', 'C:\\Users\\me\\.smartsell\\token'] } });
  assert.doesNotMatch(Object.values(win).join('\n'), /chmod|curl|~\//);
});
