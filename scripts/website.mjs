// node scripts/website.mjs [--out dist/website]
//
// Builds the static website (GitHub Pages): copies website/ as it is and the manual's screenshots (docs/images/*.png)
// to <out>/images/, so the site shows the same pictures as the docs without keeping a second copy in git. No framework,
// no bundler, no network. Open <out>/index.html to preview; .github/workflows/deploy-website.yml publishes the same
// folder, and scripts/website.test.mjs checks that every link and image in it resolves.
import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
/** Whether `child` is `parent` or inside it. */
const within = (parent, child) => { const path = relative(resolve(parent), resolve(child)); return path === '' || (!path.startsWith('..') && !isAbsolute(path)); };

/** Builds the site into `out` (emptied first) and returns the files written, relative to `out`. */
export async function buildWebsite({ out = join(ROOT, 'dist', 'website'), root = ROOT } = {}) {
  const target = resolve(out);
  // The output folder is emptied first: never the repository (or a folder above it), nor the sources it copies.
  if (within(target, root) || within(join(root, 'website'), target) || within(join(root, 'docs'), target)) {
    throw new Error(`拒絕清空 ${target}：輸出資料夾不能是原始碼根目錄、它的上層，或 website/、docs/。 / Refusing to empty ${target}: pick a separate output folder such as dist/website.`);
  }
  await rm(target, { recursive: true, force: true });
  await mkdir(join(target, 'images'), { recursive: true });
  await cp(join(root, 'website'), target, { recursive: true, filter: source => !/(^|[\\/])\.[^\\/]+$/.test(source) || source === join(root, 'website') });
  for (const name of (await readdir(join(root, 'docs', 'images'))).filter(item => item.endsWith('.png'))) {
    await cp(join(root, 'docs', 'images', name), join(target, 'images', name));
  }
  const files = [];
  const walk = async dir => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path); else files.push(relative(target, path).replaceAll('\\', '/'));
    }
  };
  await walk(target);
  return files.sort();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--out');
  const out = at >= 0 ? resolve(args[at + 1] ?? '') : join(ROOT, 'dist', 'website');
  buildWebsite({ out }).then(files => {
    console.log(`網站已建置（${files.length} 個檔案）：${join(out, 'index.html')}\nWebsite built (${files.length} files): open ${join(out, 'index.html')}`);
  }, error => { console.error(error.message); process.exitCode = 1; });
}
