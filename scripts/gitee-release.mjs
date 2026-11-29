// node scripts/gitee-release.mjs --tag <tag> --dir <assets> [--github-release <release.json>] [--commit <sha>]
//                                [--repo yueshutech/smartsell] [--github-repo dp0304/smartsell] [--max-file-mb 100]
//
// Copies a published GitHub release to the Gitee mirror's release for the same tag, through the Gitee API v5
// (https://gitee.com/api/v5/swagger): finds the release by tag, creates it when it is missing (title, notes and
// pre-release flag from `gh release view --json name,body,isDraft,isPrerelease`), then uploads every file in --dir as an
// attach file. Run it again at any time: a file already there with the same name and size is skipped, one with another
// size (a broken earlier upload) is replaced, and the notes are brought up to date.
//
// Gitee limits: one attach file at most 100 MB (200 MB for GVP projects: --max-file-mb 200 or GITEE_MAX_FILE_MB) and
// 1 GB of attach files per repository. A file over the limit is not uploaded; the Gitee notes link it to the GitHub
// release instead, and the run ends with a warning.
//
// GITEE_TOKEN: a Gitee personal access token (私人令牌) with the `user_info` and `projects` scopes, of an account that can
// write to the repository. It goes in the request body (or the query for GET and DELETE, as the API documents) and is
// never printed. Used by .github/workflows/gitee-release.yml; see docs/hub-setup.md §4.
import { openAsBlob } from 'node:fs';
import { appendFile, readdir, readFile, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const GITEE_API = 'https://gitee.com/api/v5';
export const DEFAULT_REPO = 'yueshutech/smartsell';
export const DEFAULT_GITHUB_REPO = 'dp0304/smartsell';
/** Gitee's documented per-file limit for release attach files (GVP projects: 200 MB). */
export const DEFAULT_MAX_FILE_MB = 100;
const MB = 1024 * 1024;
const TAG = /^[0-9A-Za-z][0-9A-Za-z._/-]{0,127}$/;
const REPO = /^[0-9A-Za-z_.-]+\/[0-9A-Za-z_.-]+$/;
/** Where the notes about files that were too large start; everything after it is rewritten on every run. */
export const TOO_LARGE_MARK = '<!-- smartsell: files not on Gitee -->';

/** A failed Gitee call: `message` says what happened and what to do, in Traditional Chinese and English, without the token. */
export class GiteeError extends Error {
  constructor(message, { status = 0, detail = '' } = {}) {
    super(message);
    this.name = 'GiteeError';
    this.status = status;
    this.detail = detail;
  }
}

function hint(status, what, repo) {
  if (status === 401) return 'GITEE_TOKEN 無效或已過期：請在 Gitee「設定 → 私人令牌」重新產生（勾選 user_info 與 projects），再更新 GitHub 倉庫的 secret GITEE_TOKEN。'
    + ' / GITEE_TOKEN is invalid or expired: create a new Gitee personal access token (scopes user_info and projects) and update the GITHUB secret GITEE_TOKEN.';
  if (status === 403) return `這個權杖的帳號不能寫入 ${repo}，或權杖沒有 projects 權限：請用 ${repo} 的管理員或開發者帳號產生權杖。`
    + ` / The token's account cannot write to ${repo}, or the token lacks the projects scope.`;
  if (status === 404) return `找不到 ${repo}：確認倉庫名稱（GITEE_REPO），以及權杖的帳號看得到這個倉庫。 / ${repo} was not found: check the name (GITEE_REPO) and that the token's account can see it.`;
  if (what === 'create') return '建立 Release 失敗：Gitee 鏡像可能還沒有這個標籤或它的 commit，請先推上去（例如 git push gitee <標籤>）再重跑。'
    + ' / Creating the release failed: the Gitee mirror may not have this tag or its commit yet; push it (git push gitee <tag>) and run again.';
  if (what === 'upload') return 'Gitee 單一附件最多 100 MB（GVP 專案 200 MB），每個倉庫的附件總共最多 1 GB：請到 Gitee 的發行版頁刪除舊版本的附件後重跑。'
    + ' / Gitee allows 100 MB per attach file (200 MB for GVP projects) and 1 GB of attach files per repository: delete attach files of old releases on Gitee and run again.';
  return 'Gitee 暫時無法處理，請稍後重跑這個 job。 / Gitee could not handle the request; re-run this job later.';
}

const retryable = status => status === 0 || status === 429 || status >= 500;

/**
 * The few Gitee API v5 calls a release needs. `fetch` is injectable for tests; `sleep` spaces out retries of failures
 * that may pass (network errors, 429 and 5xx), three attempts in all.
 */
export function giteeClient({ token, repo = DEFAULT_REPO, fetch = globalThis.fetch, api = GITEE_API, sleep = ms => new Promise(done => setTimeout(done, ms)) }) {
  if (!token) throw new GiteeError('沒有 GITEE_TOKEN。 / GITEE_TOKEN is not set.');
  if (!REPO.test(repo)) throw new GiteeError(`Gitee 倉庫名稱不正確：${repo}（例如 yueshutech/smartsell）。 / Not a Gitee repository name: ${repo}.`);
  const base = `${api.replace(/\/+$/, '')}/repos/${repo}`;
  const scrub = text => String(text ?? '').replaceAll(token, '***');

  async function call(method, path, { form, query = {}, what = 'call', attempts = 3 } = {}) {
    let last;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const url = new URL(`${base}${path}`);
      let body;
      if (method === 'GET' || method === 'DELETE') {
        for (const [key, value] of Object.entries({ ...query, access_token: token })) url.searchParams.set(key, String(value));
      } else if (form instanceof FormData) {
        body = form;
        body.set('access_token', token);
      } else {
        body = new URLSearchParams({ ...form, access_token: token });
      }
      let response;
      try {
        response = await fetch(url, { method, body, headers: { accept: 'application/json', 'user-agent': 'smartsell-gitee-release' } });
      } catch (error) {
        last = new GiteeError(`Gitee ${method} ${path}：連線失敗（${scrub(error?.message ?? error)}）。${hint(0, what, repo)}`, { status: 0 });
        if (attempt < attempts) { await sleep(2000 * attempt); continue; }
        throw last;
      }
      const text = await response.text();
      if (response.ok) {
        if (!text.trim()) return null;
        try { return JSON.parse(text); } catch { return text; }
      }
      let detail = text.slice(0, 300);
      try { const parsed = JSON.parse(text); detail = parsed?.message ?? parsed?.error ?? detail; } catch { /* keep the text */ }
      last = new GiteeError(`Gitee ${method} ${path} → HTTP ${response.status}：${scrub(detail)}。${hint(response.status, what, repo)}`, { status: response.status, detail: scrub(detail) });
      if (attempt < attempts && retryable(response.status)) { await sleep(2000 * attempt); continue; }
      throw last;
    }
    throw last;
  }

  return {
    repo,
    /** The release for this tag, or null (Gitee answers 200 with `null` when there is none). */
    async releaseByTag(tag) {
      const release = await call('GET', `/releases/tags/${encodeURIComponent(tag)}`);
      return release && typeof release === 'object' && release.id ? release : null;
    },
    createRelease({ tag, name, body, commit, prerelease }) {
      return call('POST', '/releases', { what: 'create', attempts: 1,
        form: { tag_name: tag, name, body, target_commitish: commit, prerelease: String(prerelease) } });
    },
    updateRelease(id, { tag, name, body, prerelease }) {
      return call('PATCH', `/releases/${id}`, { form: { tag_name: tag, name, body, prerelease: String(prerelease) } });
    },
    async attachFiles(id) {
      const files = [];
      for (let page = 1; page <= 20; page++) {
        const batch = await call('GET', `/releases/${id}/attach_files`, { query: { page, per_page: 100 } });
        if (!Array.isArray(batch) || !batch.length) break;
        files.push(...batch);
        if (batch.length < 100) break;
      }
      return files;
    },
    uploadAttachFile(id, name, blob) {
      const form = new FormData();
      form.set('file', blob, name);
      return call('POST', `/releases/${id}/attach_files`, { form, what: 'upload', attempts: 1 });
    },
    deleteAttachFile(id, fileId) { return call('DELETE', `/releases/${id}/attach_files/${fileId}`); },
  };
}

/** Gitee hands notes back with CRLF line ends; compare them as LF. */
const lf = text => String(text ?? '').replaceAll('\r\n', '\n');

/** The Gitee notes: the GitHub notes, then (when some files were too large) where to download them on GitHub. */
export function releaseNotes({ body, tag, tooLarge, githubRepo, maxFileMb }) {
  const own = lf(body).split(TOO_LARGE_MARK)[0].trimEnd() || `SmartSell ${tag}`;
  if (!tooLarge.length) return own;
  const base = `https://github.com/${githubRepo}/releases/download/${encodeURIComponent(tag)}`;
  return [own, '', TOO_LARGE_MARK,
    `以下檔案超過 Gitee 單一附件 ${maxFileMb} MB 的上限，請從 GitHub 下載（內容相同，latest-*.json 的 SHA-256 一樣可以驗證）：`,
    `These files exceed Gitee's ${maxFileMb} MB attachment limit; download them from GitHub (same files; check them against the SHA-256 in latest-*.json):`,
    '', ...tooLarge.map(file => `- [${file.name}](${base}/${encodeURIComponent(file.name)})（${(file.bytes / MB).toFixed(1)} MB）`)].join('\n');
}

/**
 * Makes the Gitee release for `tag` match: created when missing, notes updated, every file uploaded once. Returns what
 * it did; `warnings` are for the run log (files too large, a Gitee tag on another commit).
 */
export async function syncRelease({ client, tag, files, name, body = '', commit, prerelease = false, maxFileBytes = DEFAULT_MAX_FILE_MB * MB,
  githubRepo = DEFAULT_GITHUB_REPO, openBlob = path => openAsBlob(path), log = () => {} }) {
  if (!TAG.test(tag ?? '')) throw new GiteeError(`標籤名稱不正確：${tag}。 / Not a tag name: ${tag}.`);
  if (!files.length) throw new GiteeError(`沒有要上傳的檔案：GitHub Release ${tag} 沒有附件？ / No files to upload: does the GitHub release ${tag} have assets?`);
  const maxFileMb = Math.round(maxFileBytes / MB);
  const tooLarge = files.filter(file => file.bytes > maxFileBytes);
  const fits = files.filter(file => file.bytes <= maxFileBytes);
  const title = name?.trim() || tag;
  const notes = releaseNotes({ body, tag, tooLarge, githubRepo, maxFileMb });
  const summary = { release_id: null, created: false, notes_updated: false, uploaded: [], replaced: [], skipped: [], too_large: tooLarge.map(file => file.name), warnings: [] };

  let release = await client.releaseByTag(tag);
  if (!release) {
    if (!commit) throw new GiteeError(`Gitee 還沒有 ${tag} 的 Release，建立時需要它的 commit（--commit）。 / Gitee has no release for ${tag}; creating one needs its commit (--commit).`);
    log(`在 ${client.repo} 建立 Release ${tag} / creating the Gitee release ${tag}`);
    release = await client.createRelease({ tag, name: title, body: notes, commit, prerelease });
    if (!release?.id) throw new GiteeError(`Gitee 沒有回傳新的 Release。${hint(0, 'create', client.repo)}`);
    summary.created = true;
  } else if (release.name !== title || lf(release.body) !== notes || Boolean(release.prerelease) !== Boolean(prerelease)) {
    log(`更新 Release ${tag} 的標題與說明 / updating the release title and notes`);
    release = { ...release, ...(await client.updateRelease(release.id, { tag, name: title, body: notes, prerelease })) };
    summary.notes_updated = true;
  }
  summary.release_id = release.id;
  if (commit && release.target_commitish && /^[0-9a-f]{40}$/i.test(release.target_commitish) && release.target_commitish.toLowerCase() !== commit.toLowerCase()) {
    summary.warnings.push(`Gitee 的 ${tag} 指向 ${release.target_commitish.slice(0, 12)}，GitHub 的是 ${commit.slice(0, 12)}；請確認鏡像的標籤。 / Gitee's ${tag} points to another commit than GitHub's; check the mirror's tag.`);
  }

  const existing = await client.attachFiles(release.id);
  for (const file of fits) {
    const same = existing.filter(item => item.name === file.name);
    if (same.some(item => Number(item.size) === file.bytes)) { summary.skipped.push(file.name); continue; }
    for (const stale of same) {
      log(`刪除大小不同的舊附件 ${file.name} / deleting the stale ${file.name} (${stale.size} bytes)`);
      await client.deleteAttachFile(release.id, stale.id);
    }
    log(`上傳 ${file.name}（${(file.bytes / MB).toFixed(1)} MB） / uploading ${file.name}`);
    try {
      await client.uploadAttachFile(release.id, file.name, await openBlob(file.path));
    } catch (error) {
      // The upload may have landed even though the answer did not: look before trying once more.
      if (!(error instanceof GiteeError) || !retryable(error.status)) throw error;
      const now = await client.attachFiles(release.id);
      if (!now.some(item => item.name === file.name && Number(item.size) === file.bytes)) {
        for (const partial of now.filter(item => item.name === file.name)) await client.deleteAttachFile(release.id, partial.id);
        await client.uploadAttachFile(release.id, file.name, await openBlob(file.path));
      }
    }
    (same.length ? summary.replaced : summary.uploaded).push(file.name);
  }
  if (tooLarge.length) {
    summary.warnings.push(`這些檔案超過 Gitee 的 ${maxFileMb} MB 上限，沒有上傳，Gitee 的說明改連到 GitHub：${tooLarge.map(file => file.name).join(', ')}。`
      + ` / Over Gitee's ${maxFileMb} MB limit, not uploaded (the Gitee notes link them to GitHub): ${tooLarge.map(file => file.name).join(', ')}.`);
  }
  return summary;
}

/** The files to upload: every regular, non-hidden file directly in `dir`, by name. */
export async function releaseFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries.filter(item => item.isFile() && !item.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    files.push({ name: entry.name, path, bytes: (await stat(path)).size });
  }
  return files;
}

export function parseArgs(argv, env = process.env) {
  const args = { repo: env.GITEE_REPO || DEFAULT_REPO, githubRepo: env.GITHUB_REPOSITORY || DEFAULT_GITHUB_REPO, maxFileMb: Number(env.GITEE_MAX_FILE_MB || DEFAULT_MAX_FILE_MB) };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = () => { const next = argv[++i]; if (next === undefined) throw new GiteeError(`${flag} 後面要接一個值。 / ${flag} needs a value.`); return next; };
    if (flag === '--tag') args.tag = value();
    else if (flag === '--dir') args.dir = resolve(value());
    else if (flag === '--github-release') args.githubRelease = resolve(value());
    else if (flag === '--commit') args.commit = value();
    else if (flag === '--repo') args.repo = value();
    else if (flag === '--github-repo') args.githubRepo = value();
    else if (flag === '--max-file-mb') args.maxFileMb = Number(value());
    else throw new GiteeError(`不認得的參數：${flag}。 / Unknown option: ${flag}.`);
  }
  if (!args.tag || !args.dir) throw new GiteeError('用法 / usage: node scripts/gitee-release.mjs --tag <tag> --dir <assets> [--github-release <release.json>] [--commit <sha>]');
  if (!Number.isFinite(args.maxFileMb) || args.maxFileMb <= 0) throw new GiteeError('--max-file-mb 要是正數。 / --max-file-mb must be a positive number.');
  if (args.commit && !/^[0-9a-f]{40}$/i.test(args.commit)) throw new GiteeError(`--commit 要是 40 字元的 commit SHA：${args.commit}。 / --commit must be a full commit SHA.`);
  return args;
}

export async function main(argv = process.argv.slice(2), env = process.env, deps = {}) {
  const out = deps.out ?? (line => console.log(line));
  const args = parseArgs(argv, env);
  const github = args.githubRelease ? JSON.parse(await readFile(args.githubRelease, 'utf8')) : {};
  if (github.isDraft) throw new GiteeError(`GitHub Release ${args.tag} 還是草稿：先在 GitHub 按 Publish，再同步到 Gitee。 / The GitHub release ${args.tag} is still a draft; publish it first.`);
  if (github.tagName && github.tagName !== args.tag) throw new GiteeError(`GitHub Release 的標籤是 ${github.tagName}，不是 ${args.tag}。 / The GitHub release is ${github.tagName}, not ${args.tag}.`);
  const client = deps.client ?? giteeClient({ token: env.GITEE_TOKEN, repo: args.repo, fetch: deps.fetch });
  const summary = await syncRelease({
    client, tag: args.tag, files: await releaseFiles(args.dir), name: github.name, body: github.body, commit: args.commit, prerelease: github.isPrerelease === true,
    maxFileBytes: args.maxFileMb * MB, githubRepo: args.githubRepo, log: line => out(line), openBlob: deps.openBlob,
  });
  const link = `https://gitee.com/${args.repo}/releases/tag/${encodeURIComponent(args.tag)}`;
  out(`Gitee Release ${args.tag}：${summary.created ? '已建立' : '已存在'}；上傳 ${summary.uploaded.length}、取代 ${summary.replaced.length}、已經有 ${summary.skipped.length}、太大沒傳 ${summary.too_large.length}。${link}`);
  for (const warning of summary.warnings) out(`::warning title=Gitee release::${warning}`);
  if (env.GITHUB_STEP_SUMMARY && deps.appendSummary !== false) {
    const rows = [['上傳 / uploaded', summary.uploaded], ['取代 / replaced', summary.replaced], ['已經有 / already there', summary.skipped], ['太大沒傳 / too large', summary.too_large]];
    await appendFile(env.GITHUB_STEP_SUMMARY, [`### Gitee Release [${args.tag}](${link})`, '', '| | 檔案 / files |', '|---|---|',
      ...rows.map(([label, names]) => `| ${label} | ${names.length ? names.map(item => `\`${item}\``).join(' ') : '—'} |`), '', ...summary.warnings.map(item => `> ${item}`), ''].join('\n'));
  }
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(`::error title=Gitee release::${error instanceof GiteeError ? error.message : `${basename(process.argv[1])}: ${error?.stack ?? error}`}`);
    process.exitCode = 1;
  });
}
