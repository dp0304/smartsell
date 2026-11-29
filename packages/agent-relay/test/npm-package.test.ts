import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { RELAY_NPM_PACKAGE, RELAY_NPM_PUBLISHED, RELAY_NPX_ARGS } from '../src/npm-package.ts';
import { RELAY_VERSION } from '../src/version.ts';

/**
 * E52: the relay and the `smartsell` CLI are published to npm as smartsell-mcp from packages/agent-relay/npm. The package is
 * the two bundles, the README and the license; nothing else (no sources, maps, tests or secrets). The workspace package
 * @smartsell/agent-relay stays private and keeps serving the App, the hub's GET /agent/relay.mjs and the tests.
 */

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = resolve(packageRoot, '../..');
const manifest = JSON.parse(readFileSync(join(packageRoot, 'npm', 'package.json'), 'utf8'));
const workspace = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
const PACKED = ['LICENSE.md', 'README.md', 'dist/smartsell-relay.mjs', 'dist/smartsell.mjs', 'package.json'];

/** npm from the Node installation running this test (no network: --dry-run only reads the folder). */
function npm(args: string[], cwd: string, cache: string) {
  const bin = dirname(process.execPath);
  const cli = [join(bin, '../lib/node_modules/npm/bin/npm-cli.js'), join(bin, 'node_modules/npm/bin/npm-cli.js')].find(path => existsSync(path));
  const env = { PATH: process.env.PATH, HOME: cache, USERPROFILE: cache, SystemRoot: process.env.SystemRoot, npm_config_cache: join(cache, 'npm-cache'),
    npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false', npm_config_userconfig: join(cache, 'npmrc') };
  return cli ? spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8' })
    : spawnSync('npm', args, { cwd, env, encoding: 'utf8', shell: process.platform === 'win32' });
}

test('the npm manifest: smartsell-mcp, the three bins, only the bundles, README and license, Node 20+, PolyForm Noncommercial', () => {
  assert.equal(manifest.name, RELAY_NPM_PACKAGE);
  assert.equal(manifest.version, RELAY_VERSION, 'bump npm/package.json together with src/version.ts');
  assert.equal(manifest.private, undefined);
  assert.equal(manifest.type, 'module');
  assert.equal(manifest.license, 'PolyForm-Noncommercial-1.0.0');
  assert.equal(manifest.license, workspace.license);
  assert.deepEqual(manifest.engines, { node: '>=20' });
  assert.deepEqual(manifest.engines, workspace.engines);
  // npx runs the bin named like the package, so `npx -y smartsell-mcp@latest` starts the relay.
  assert.deepEqual(manifest.bin, { 'smartsell-mcp': 'dist/smartsell-relay.mjs', 'smartsell-relay': 'dist/smartsell-relay.mjs', smartsell: 'dist/smartsell.mjs' });
  assert.deepEqual(manifest.files, ['dist/smartsell-relay.mjs', 'dist/smartsell.mjs', 'README.md', 'LICENSE.md']);
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'exports', 'main']) assert.equal(manifest[field], undefined, field);
  assert.deepEqual(RELAY_NPX_ARGS, ['-y', 'smartsell-mcp@latest']);
  assert.equal(typeof RELAY_NPM_PUBLISHED, 'boolean');
  // The workspace package keeps working as before: private, sources for the App and the tests, both bins from bin/.
  assert.equal(workspace.name, '@smartsell/agent-relay');
  assert.equal(workspace.private, true);
  assert.deepEqual(workspace.exports, { '.': './src/index.ts' });
  assert.deepEqual(workspace.bin, { 'smartsell-relay': 'bin/smartsell-relay.mjs', smartsell: 'bin/smartsell.mjs' });
});

test('npm pack --dry-run: exactly the intended files; self-contained bundles without source maps, local paths, secrets or tests', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'smartsell-npm-pack-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stage = join(dir, 'package');
  const cache = join(dir, 'home');
  // Stage a copy (the build writes dist/ and LICENSE.md next to package.json), so the test never touches the source tree.
  await mkdir(stage, { recursive: true });
  await mkdir(cache, { recursive: true });
  for (const name of ['package.json', 'README.md']) await copyFile(join(packageRoot, 'npm', name), join(stage, name));
  const build = spawnSync(process.execPath, [join(packageRoot, 'scripts', 'build.mjs'), '--npm', stage], { encoding: 'utf8' });
  assert.equal(build.status, 0, build.stderr);

  const packed = npm(['pack', '--dry-run', '--json', '--ignore-scripts'], stage, cache);
  assert.equal(packed.status, 0, packed.stderr);
  const [report] = JSON.parse(packed.stdout) as { name: string; version: string; files: { path: string; mode: number }[] }[];
  assert.deepEqual([report.name, report.version], ['smartsell-mcp', RELAY_VERSION]);
  assert.deepEqual(report.files.map(file => file.path).sort(), PACKED);
  for (const file of report.files.filter(item => item.path.startsWith('dist/'))) assert.ok((file.mode & 0o111) !== 0, `${file.path} is executable`);

  assert.equal(await readFile(join(stage, 'LICENSE.md'), 'utf8'), await readFile(join(repoRoot, 'LICENSE.md'), 'utf8'), 'the license ships unchanged');
  assert.match(await readFile(join(stage, 'LICENSE.md'), 'utf8'), /^Required Notice: Copyright 2026 SmartSell/);
  const secretLike = [/ss_command_[A-Za-z0-9_-]{40,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bgh[pousr]_[A-Za-z0-9]{30,}/, /\bnpm_[A-Za-z0-9]{30,}/];
  for (const name of ['dist/smartsell-relay.mjs', 'dist/smartsell.mjs']) {
    const source = await readFile(join(stage, name), 'utf8');
    assert.ok(source.startsWith('#!/usr/bin/env node\n'), `${name} has a shebang`);
    const imports = [...source.matchAll(/^import\s[^;]*?from\s+"([^"]+)"/gm), ...source.matchAll(/\bimport\("([^"]+)"\)/g), ...source.matchAll(/\brequire\("([^"]+)"\)/g)].map(match => match[1]);
    assert.ok(imports.length > 0 && imports.every(item => item.startsWith('node:')), `${name}: non-builtin imports ${imports.filter(item => !item.startsWith('node:'))}`);
    assert.doesNotMatch(source, /sourceMappingURL|sourcesContent/, `${name}: no source map`);
    assert.ok(!source.includes(repoRoot) && !source.includes(homedir()), `${name}: no path from the machine that built it`);
    for (const pattern of secretLike) assert.doesNotMatch(source, pattern, `${name}: ${pattern}`);
    assert.doesNotMatch(source, /node:test|\/test\/fixtures\//, `${name}: no tests`);
  }

  // The packed bins run on their own.
  const version = (file: string) => spawnSync(process.execPath, [join(stage, file), '--version'], { encoding: 'utf8' }).stdout.trim();
  assert.equal(version('dist/smartsell-relay.mjs'), RELAY_VERSION);
  assert.equal(version('dist/smartsell.mjs'), RELAY_VERSION);
  const help = spawnSync(process.execPath, [join(stage, 'dist/smartsell.mjs'), 'upload', '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /http\(s\)/);

  // A version mismatch between the manifest and src/version.ts stops the build.
  const wrong = join(dir, 'wrong');
  await mkdir(wrong);
  await writeFile(join(wrong, 'package.json'), JSON.stringify({ ...manifest, version: '9.9.9' }));
  const refused = spawnSync(process.execPath, [join(packageRoot, 'scripts', 'build.mjs'), '--npm', wrong], { encoding: 'utf8' });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /Make them equal before publishing/);
});

test('the npm README documents both connection forms, the environment variables, the url rules, the CLI and its exit codes', async () => {
  const readme = await readFile(join(packageRoot, 'npm', 'README.md'), 'utf8');
  for (const text of ['npx -y smartsell-mcp@latest', 'SMARTSELL_HUB', 'SMARTSELL_TOKEN_FILE', '--token-file', '--url-max-bytes', '--url-timeout', '/agent/relay.mjs',
    'codex mcp add smartsell', 'claude mcp add --scope user smartsell', 'WorkBuddy', 'cmd /c', 'smartsell schedule', '--no-caption', '--json', 'needs_owner',
    'PolyForm Noncommercial', 'SSRF']) {
    assert.ok(readme.includes(text), text);
  }
  for (const code of ['| 0 |', '| 1 |', '| 2 |', '| 3 |', '| 4 |']) assert.ok(readme.includes(code), code);
  assert.match(readme, /[一-鿿]/, 'Traditional Chinese');
  assert.match(readme, /The command line/, 'English alongside');
});
