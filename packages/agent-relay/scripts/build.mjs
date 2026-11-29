// The shebangs come from src/main.ts and src/smartsell-main.ts. Bundle the relay and the `smartsell` CLI into zero-dependency
// ESM files (Node 20+): dist/smartsell-relay.mjs (also served at GET /agent/relay.mjs) and dist/smartsell.mjs.
//   node scripts/build.mjs                    both bundles into dist/
//   node scripts/build.mjs --outfile <path>   only the relay bundle, to <path>
//   node scripts/build.mjs --npm [dir]        the npm package smartsell-mcp (E52): <dir>/dist/*.mjs and <dir>/LICENSE.md (default npm/)
import { copyFile, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repo = resolve(root, '../..');
const args = process.argv.slice(2);
const option = name => {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const value = args[index + 1];
  return value === undefined || value.startsWith('--') ? '' : value;
};

async function loadEsbuild() {
  try { return await import('esbuild'); }
  catch {
    // This package has no dependencies; esbuild is pinned by the Worker app (apps/connector-desktop), which bundles the relay too.
    const require = createRequire(resolve(root, '../../apps/connector-desktop/package.json'));
    return import(pathToFileURL(require.resolve('esbuild')).href);
  }
}

const esbuild = await loadEsbuild();
const bundle = (entry, outfile) => esbuild.build({
  entryPoints: [resolve(root, entry)],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  // No source maps: the published files are the whole program, and a map would only copy the sources in again.
  sourcemap: false,
  legalComments: 'none',
  absWorkingDir: repo,
  logLevel: 'warning',
});

const outfile = option('--outfile');
const npm = option('--npm');
if (outfile) {
  await bundle('src/main.ts', resolve(outfile));
  console.log(resolve(outfile));
} else {
  const dir = npm !== undefined ? resolve(npm || resolve(root, 'npm')) : root;
  const outputs = [resolve(dir, 'dist/smartsell-relay.mjs'), resolve(dir, 'dist/smartsell.mjs')];
  await bundle('src/main.ts', outputs[0]);
  await bundle('src/smartsell-main.ts', outputs[1]);
  if (npm !== undefined) {
    // npm ships the license next to package.json; keep the one copy at the repository root as the source.
    await copyFile(resolve(repo, 'LICENSE.md'), resolve(dir, 'LICENSE.md'));
    const manifest = JSON.parse(await readFile(resolve(dir, 'package.json'), 'utf8'));
    const version = /RELAY_VERSION = '([^']+)'/.exec(await readFile(resolve(root, 'src/version.ts'), 'utf8'))?.[1];
    if (manifest.version !== version) throw new Error(`${resolve(dir, 'package.json')} has version ${manifest.version}; src/version.ts has ${version}. Make them equal before publishing.`);
    outputs.push(resolve(dir, 'LICENSE.md'));
  }
  console.log(outputs.join('\n'));
}
