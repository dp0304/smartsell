// The website (website/, built by scripts/website.mjs): every link and image resolves without the network — files in
// the built site, anchors on the pages, and documents (and their headings) in this repository for GitHub and Gitee
// links — and the pages keep the basics: language, alt text, image sizes, both languages linked, light and dark mode.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { test } from 'node:test';
import { buildWebsite, ROOT } from './website.mjs';

const GITHUB = 'https://github.com/dp0304/smartsell';
const GITEE = 'https://gitee.com/yueshutech/smartsell';
const PAGES = 'https://dp0304.github.io/smartsell/';

/** GitHub's heading anchors: lower case, punctuation (including full-width) dropped, spaces to hyphens. */
export function githubSlug(heading) {
  const text = heading.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, '').trim().toLowerCase();
  return text.replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '').replace(/ /g, '-');
}

/** The anchors GitHub gives a Markdown file's headings (repeats get -1, -2…). */
function markdownAnchors(path) {
  const seen = new Map();
  const anchors = new Set();
  let fenced = false;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const heading = !fenced && /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (!heading) continue;
    const base = githubSlug(heading[1]);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    anchors.add(count ? `${base}-${count}` : base);
  }
  return anchors;
}

const attributes = (html, name) => [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, 'g'))].map(match => match[1].replaceAll('&amp;', '&'));
const ids = html => attributes(html, 'id');
const pngSize = path => { const png = readFileSync(path); return [png.readUInt32BE(16), png.readUInt32BE(20)]; };

let site;
let pages;
test.before(async () => {
  site = await mkdtemp(join(tmpdir(), 'smartsell-website-'));
  const files = await buildWebsite({ out: site });
  pages = Object.fromEntries(await Promise.all(files.filter(file => file.endsWith('.html')).map(async file => [file, await readFile(join(site, file), 'utf8')])));
});
test.after(() => rm(site, { recursive: true, force: true }));

test('the build copies website/ and every screenshot in docs/images, and nothing hidden', async () => {
  assert.deepEqual(Object.keys(pages).sort(), ['en/index.html', 'index.html']);
  const shots = (await readdir(join(ROOT, 'docs', 'images'))).filter(name => name.endsWith('.png')).sort();
  assert.ok(shots.length >= 10);
  assert.deepEqual((await readdir(join(site, 'images'))).sort(), shots);
  assert.ok(existsSync(join(site, 'style.css')) && existsSync(join(site, 'favicon.svg')));
  await assert.rejects(buildWebsite({ out: ROOT }), /拒絕清空/, 'never empties the repository');
  await assert.rejects(buildWebsite({ out: join(ROOT, 'website') }), /拒絕清空/);
});

test('every link and image resolves: site files and anchors, and repository documents and headings for GitHub and Gitee links', () => {
  const checked = { local: 0, repo: 0, anchors: 0 };
  for (const [page, html] of Object.entries(pages)) {
    const base = new URL(page, 'site:/');
    for (const raw of [...attributes(html, 'href'), ...attributes(html, 'src')]) {
      const where = `${page}: ${raw}`;
      if (raw.startsWith('#')) { assert.ok(ids(html).includes(decodeURIComponent(raw.slice(1))), `${where} — no such id`); checked.anchors++; continue; }
      if (raw.startsWith(PAGES)) {
        const path = raw.slice(PAGES.length).replace(/#.*$/, '') || 'index.html';
        assert.ok(existsSync(join(site, path.endsWith('/') ? `${path}index.html` : path)), `${where} — not in the built site`);
        continue;
      }
      if (/^[a-z]+:/i.test(raw)) {
        const url = new URL(raw);
        assert.equal(url.protocol, 'https:', `${where} — https only`);
        assert.ok(['github.com', 'gitee.com'].includes(url.hostname), `${where} — only GitHub and Gitee; the site loads nothing from elsewhere`);
        const blob = /^\/(?:dp0304|yueshutech)\/smartsell\/blob\/(?:main|master)\/(.+)$/.exec(url.pathname);
        if (blob) {
          assert.ok((url.hostname === 'github.com') === url.pathname.includes('/blob/main/'), `${where} — GitHub is main, Gitee is master`);
          const file = join(ROOT, decodeURIComponent(blob[1]));
          assert.ok(existsSync(file), `${where} — ${blob[1]} is not in the repository`);
          if (url.hash) {
            assert.equal(url.hostname, 'github.com', `${where} — Gitee makes other heading anchors; link Gitee to the file only`);
            assert.ok(markdownAnchors(file).has(decodeURIComponent(url.hash.slice(1))), `${where} — no such heading in ${blob[1]}`);
            checked.anchors++;
          }
          checked.repo++;
        } else {
          assert.match(url.pathname, /^\/(dp0304|yueshutech)\/smartsell(\/issues(\/new)?)?\/?$/, `${where} — an unexpected page`);
        }
        continue;
      }
      const target = new URL(raw, base);
      const path = decodeURIComponent(target.pathname.slice(1));
      const file = join(site, path === '' || path.endsWith('/') ? `${path}index.html` : path);
      assert.ok(existsSync(file), `${where} — ${posix.normalize(path)} is not in the built site`);
      if (target.hash && file.endsWith('.html')) assert.ok(ids(readFileSync(file, 'utf8')).includes(decodeURIComponent(target.hash.slice(1))), `${where} — no such id`);
      checked.local++;
    }
  }
  assert.ok(checked.local > 30 && checked.repo > 20 && checked.anchors > 10, JSON.stringify(checked));
  // The manual's own anchors follow GitHub's rule (the README links the same ones).
  assert.ok(markdownAnchors(join(ROOT, 'docs', 'user-guide.md')).has('4-每台發文的電腦安裝並配對-worker'));
});

test('images: alt text on every one, width and height match the PNG, and every screenshot appears on both pages', () => {
  for (const [page, html] of Object.entries(pages)) {
    const images = [...html.matchAll(/<img\b[^>]*>/g)].map(match => match[0]);
    assert.ok(images.length >= 12, page);
    for (const tag of images) {
      const src = /\ssrc="([^"]+)"/.exec(tag)[1];
      const alt = /\salt="([^"]*)"/.exec(tag)?.[1] ?? '';
      assert.ok(alt.trim().length >= 10, `${page}: ${src} needs a real alt text`);
      const file = join(site, new URL(src, new URL(page, 'site:/')).pathname.slice(1));
      assert.deepEqual([Number(/\swidth="(\d+)"/.exec(tag)?.[1]), Number(/\sheight="(\d+)"/.exec(tag)?.[1])], pngSize(file), `${page}: ${src} width/height`);
    }
    const used = new Set(images.map(tag => /\ssrc="(?:\.\.\/)?images\/([^"]+)"/.exec(tag)?.[1]));
    // Every screenshot, with the Today page in the page's own language.
    const other = page === 'index.html' ? 'web-today-en.png' : 'web-today.png';
    const expected = readdirSync(join(ROOT, 'docs', 'images')).filter(name => name.endsWith('.png') && name !== other).sort();
    assert.deepEqual([...used].sort(), expected, `${page} shows every screenshot (in its language where there is one)`);
  }
});

test('accessibility and languages: lang, one h1, unique ids, a skip link, both languages linked, no scripts, light and dark', () => {
  const zh = pages['index.html'], en = pages['en/index.html'];
  assert.match(zh, /<html lang="zh-Hant-TW">/);
  assert.match(en, /<html lang="en">/);
  for (const [page, html] of Object.entries(pages)) {
    assert.equal((html.match(/<h1\b/g) ?? []).length, 1, `${page}: one h1`);
    const all = ids(html);
    assert.equal(new Set(all).size, all.length, `${page}: unique ids`);
    assert.match(html, /<a class="skip-link" href="#main">/);
    assert.match(html, /<main id="main">/);
    assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
    assert.doesNotMatch(html, /<script\b/i, `${page}: no scripts`);
    assert.doesNotMatch(html, /style="/, `${page}: styles live in style.css`);
    for (const lang of ['zh-Hant', 'en', 'x-default']) assert.match(html, new RegExp(`<link rel="alternate" hreflang="${lang}"`));
    for (const section of ['who', 'features', 'screenshots', 'start', 'rules', 'docs', 'license', 'get']) assert.ok(all.includes(section), `${page}: #${section}`);
  }
  assert.match(zh, /<a class="lang" href="en\/" hreflang="en" lang="en">English<\/a>/);
  assert.match(en, /<a class="lang" href="\.\.\/" hreflang="zh-Hant" lang="zh-Hant">繁體中文<\/a>/);
  const css = readFileSync(join(site, 'style.css'), 'utf8');
  assert.match(css, /@media \(prefers-color-scheme: dark\)/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.doesNotMatch(css, /@import|url\(\s*["']?https?:/, 'no web fonts or remote files (they may not load in mainland China)');
});

test('content: the platform-rules warning, the license summary with the 「商用授權」 issue, and both places to get it', () => {
  const zh = pages['index.html'], en = pages['en/index.html'];
  assert.match(zh, /請先了解平台規則/);
  assert.match(en, /Know the platform rules/);
  assert.match(zh, /非商業用途：免費/);
  assert.match(zh, /標題寫「商用授權」的 issue/);
  assert.match(zh, /issues\/new\?title=%E5%95%86%E7%94%A8%E6%8E%88%E6%AC%8A"/, 'the GitHub link fills in the title 商用授權');
  assert.match(en, /titled <span lang="zh-Hant">「商用授權」<\/span>/);
  for (const html of [zh, en]) {
    assert.ok(html.includes(`href="${GITHUB}"`) && html.includes(`href="${GITEE}"`));
    assert.match(html, /PolyForm Noncommercial/);
    assert.match(html, /bash scripts\/install-hub\.sh/);
  }
});

test('deploy-website.yml: GitHub Pages actions, on pushes to main that change website/ or docs/images, after this test', () => {
  const workflow = readFileSync(join(ROOT, '.github', 'workflows', 'deploy-website.yml'), 'utf8');
  assert.match(workflow, /\n {2}push:\n {4}branches: \[main\]\n {4}paths:\n/);
  for (const path of ['website/**', 'docs/images/**']) assert.ok(workflow.includes(`- '${path}'`), path);
  for (const action of ['actions/configure-pages@v5', 'actions/upload-pages-artifact@v3', 'actions/deploy-pages@v4']) assert.ok(workflow.includes(`uses: ${action}`), action);
  assert.match(workflow, /node scripts\/website\.mjs --out _site/);
  assert.match(workflow, /node --test scripts\/website\.test\.mjs/);
  assert.match(workflow, /pages: write/);
  assert.match(workflow, /id-token: write/);
  assert.match(workflow, /name: github-pages/);
});
