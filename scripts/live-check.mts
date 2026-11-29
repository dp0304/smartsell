#!/usr/bin/env node
// pnpm live-check (phase1-design E51): the owner checks every real account on its real machine without posting.
//
//   pnpm live-check -- --hub https://hub.tail1234.ts.net --user owner                 # every X and TikTok account
//   pnpm live-check -- --hub https://hub.tail1234.ts.net --user owner --channel x     # by platform, channel id or @handle
//
// For each selected channel it skips what cannot run (signed out, no machine, machine offline or paused, setup not done),
// starts the hub's existing dry run (試跑, person-only: the Worker stops before 「發布」 and discards the draft) with the
// caption marker SS-LIVE-<runId>, waits, downloads the screenshots, reads the step trace and the Worker's caption read-back
// and discard check, and writes live-check/<runId>/report.md (zh-Hant) and report.json (schema smartsell.live-check.v1).
//
// Sign-in: the owner's own username and password (asked on the terminal, never echoed), like the web page; the dry run is a
// person-only operation, so no Agent or API token can run it. --password-file <file> (mode 600) for unattended runs;
// --totp <code> when two-step sign-in is on. The session is signed out at the end.
//
// Options: --hub <url> (or SMARTSELL_HUB_URL), --user <name> (or SMARTSELL_OWNER), --password-file <path>, --totp <code>,
//          --channel <id|x|tiktok|@handle> (repeat or comma-separate), --timeout-min <n> (default 20), --media <media_id>,
//          --workspace <id>, --out <dir> (default ./live-check).
// Exit code: 0 every checked channel PASS_VERIFIED; 1 any NEEDS_ATTENTION or FAIL; 2 setup error or nothing could be checked.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  buildReport, EXIT, judgeChannel, renderMarkdown, REPORT_SCHEMA, VERDICT_TEXT, type ChannelInput, type ChannelResult, type DryRunView, type Reason, type Screenshot,
} from './live-check-report.mts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DRIVER_PROVIDERS = ['x', 'tiktok'];
/** needs_owner blockers the Worker clears by itself within seconds; live-check keeps waiting for these. */
const SELF_CLEARING = new Set(['profile_in_use', 'media_unavailable']);

export class SetupError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

export interface LiveCheckOptions {
  hub: string | null; user: string | null; passwordFile: string | null; totp: string | null; channels: string[]; timeoutMin: number;
  media: string | null; workspace: string | null; out: string; pollSec: number; evidenceWaitSec: number; help: boolean;
}

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): LiveCheckOptions {
  const options: LiveCheckOptions = { hub: env.SMARTSELL_HUB_URL ?? null, user: env.SMARTSELL_OWNER ?? null, passwordFile: null, totp: null, channels: [],
    timeoutMin: 20, media: null, workspace: null, out: 'live-check', pollSec: 3, evidenceWaitSec: 60, help: false };
  const args = argv.filter(arg => arg !== '--');
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    const [flag, inline] = arg.startsWith('--') && arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined];
    const value = () => {
      const next = inline ?? args[++index];
      if (next === undefined || (inline === undefined && next.startsWith('--'))) throw new SetupError('bad_arguments', `${flag} 後面要接一個值。`);
      return next;
    };
    const number = (min: number, max: number) => {
      const parsed = Number(value());
      if (!Number.isFinite(parsed) || parsed < min || parsed > max) throw new SetupError('bad_arguments', `${flag} 要是 ${min} 到 ${max} 之間的數字。`);
      return parsed;
    };
    switch (flag) {
      case '--hub': options.hub = value(); break;
      case '--user': options.user = value(); break;
      case '--password-file': options.passwordFile = value(); break;
      case '--totp': options.totp = value(); break;
      case '--channel': options.channels.push(...value().split(',').map(item => item.trim()).filter(Boolean)); break;
      case '--timeout-min': options.timeoutMin = number(0.1, 120); break;
      case '--media': options.media = value(); break;
      case '--workspace': options.workspace = value(); break;
      case '--out': options.out = value(); break;
      case '--poll-sec': options.pollSec = number(0.1, 60); break;
      case '--evidence-wait-sec': options.evidenceWaitSec = number(0, 600); break;
      case '--help': case '-h': options.help = true; break;
      default: throw new SetupError('bad_arguments', `不認得的參數 ${arg}。執行 pnpm live-check -- --help 看用法。`);
    }
  }
  return options;
}

export const USAGE = `用法：pnpm live-check -- --hub <中樞網址> --user <使用者名稱> [選項]

在每個帳號自己的機器上試跑一次（走到「發布」前停下並捨棄草稿，不會發出），把截圖與每一步的結果寫到 live-check/<執行編號>/。

  --hub <網址>            中樞網址，例如 https://hub.tail1234.ts.net（也可設 SMARTSELL_HUB_URL）
  --user <名稱>           主人的使用者名稱（也可設 SMARTSELL_OWNER）；密碼會在終端機詢問，不會顯示
  --password-file <檔案>  從檔案讀密碼（權限要是 600），給無人值守時用
  --totp <六位數>         有開兩步驟登入時的驗證碼（沒給就詢問）
  --channel <帳號>        只檢查這些帳號：帳號 ID、x、tiktok 或 @帳號名稱；可重複或用逗號分隔（預設全部）
  --timeout-min <分鐘>    最多等多久（預設 20）
  --media <media_id>      用這支已上傳的影片試跑（預設用 Worker 內建的測試影片）
  --workspace <id>        有多個工作區時指定一個
  --out <資料夾>          報告放在哪裡（預設 ./live-check）

結束碼：0 每個檢查的帳號都是 PASS_VERIFIED；1 有帳號要你處理（NEEDS_ATTENTION）或失敗（FAIL）；2 設定錯誤或沒有任何帳號能檢查。`;

/** Run id: local time plus 4 random hex characters, e.g. 20261129-153012-a1b2. */
export function newRunId(now = new Date()) {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${randomBytes(2).toString('hex')}`;
}
export const markerFor = (runId: string) => `SS-LIVE-${runId}`;
export const captionFor = (marker: string) => `${marker} SmartSell 試跑（不會發出）`;

type Data = Record<string, unknown>;
const object = (value: unknown): Data => value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {};
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>(done => {
  const timer = setTimeout(done, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); done(); }, { once: true });
});
const errorOf = (body: Data): { code: string; message: string } => {
  const error = object(body.error);
  return { code: String(error.code ?? body.code ?? ''), message: String(error.message ?? body.message ?? '') };
};

/** The hub as the owner's signed-in session sees it (cookie + CSRF, like the web page). */
export class HubSession {
  readonly origin: string;
  #cookie = '';
  #csrf = '';
  workspaceId = '';
  workspaces: { id: string; name?: string }[] = [];

  constructor(hub: string, readonly fetchImpl: typeof fetch = fetch) {
    let url: URL;
    try { url = new URL(hub); } catch { throw new SetupError('bad_hub', `中樞網址 ${hub} 看不懂。請用像 https://hub.tail1234.ts.net 的網址。`); }
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
      throw new SetupError('bad_hub', '中樞網址要用 https（只有本機 127.0.0.1 可以用 http），密碼才不會以明文傳出去。');
    }
    this.origin = url.origin;
  }

  async #send(method: string, url: string, body?: Data, extra: Record<string, string> = {}) {
    let response: Response;
    try {
      response = await this.fetchImpl(url, { method, redirect: 'manual', signal: AbortSignal.timeout(30_000), headers: {
        origin: this.origin, ...(this.#cookie && { cookie: this.#cookie }), ...(this.#csrf && method !== 'GET' && { 'x-csrf-token': this.#csrf }),
        ...(body && { 'content-type': 'application/json' }), ...extra,
      }, body: body ? JSON.stringify(body) : undefined });
    } catch (error) {
      throw new SetupError('hub_unreachable', `連不到中樞 ${this.origin}（${(error as Error).message}）。確認這台電腦已連上 Tailscale、中樞正在執行（在中樞執行 pnpm hub:doctor）。`);
    }
    const text = await response.text();
    let parsed: Data = {};
    try { parsed = text ? object(JSON.parse(text)) : {}; } catch { parsed = { text: text.slice(0, 500) }; }
    return { status: response.status, body: parsed, headers: response.headers };
  }

  async login(user: string, password: string, askTotp: () => Promise<string>) {
    const signedIn = (result: { status: number; body: Data; headers: Headers }) => {
      const cookie = result.headers.getSetCookie?.().map(item => item.split(';')[0]).find(item => /session=/.test(item));
      if (!cookie) return false;
      this.#cookie = cookie;
      const data = object(result.body.data ?? result.body);
      this.#csrf = typeof data.csrf_token === 'string' ? data.csrf_token : '';
      this.workspaces = (Array.isArray(data.workspaces) ? data.workspaces : []).map(object).map(row => ({ id: String(row.id), name: typeof row.name === 'string' ? row.name : undefined }));
      return true;
    };
    const first = await this.#send('POST', `${this.origin}/api/v1/session`, { username: user, password });
    if (first.status === 401 || first.status === 400 || first.status === 422) throw new SetupError('sign_in_failed', '使用者名稱或密碼不對。請用你登入 SmartSell 網頁的同一組帳號密碼。');
    if (first.status === 429) throw new SetupError('sign_in_limited', '登入失敗太多次，中樞暫時擋下了。請等 15 分鐘再試。');
    if (first.status >= 400) throw new SetupError('sign_in_failed', `中樞拒絕登入（${first.status} ${errorOf(first.body).message}）。`);
    if (!signedIn(first)) {
      const challenge = object(first.body.data ?? first.body);
      if (challenge.required !== true || typeof challenge.challenge !== 'string') throw new SetupError('sign_in_failed', '中樞沒有回傳登入工作階段。請確認網址是中樞本身。');
      const code = await askTotp();
      const second = await this.#send('POST', `${this.origin}/api/v1/auth/totp/challenge`, { challenge: challenge.challenge, totp: code });
      if (second.status >= 400 || !signedIn(second)) throw new SetupError('sign_in_failed', '兩步驟驗證碼不對或已過期。請重新執行並輸入新的驗證碼。');
    }
    if (!this.#csrf) {
      const csrf = await this.#send('GET', `${this.origin}/api/v1/session/csrf`);
      this.#csrf = typeof csrf.body.csrf_token === 'string' ? csrf.body.csrf_token : String(object(csrf.body.data).csrf_token ?? '');
    }
    if (!this.workspaces.length) {
      const session = await this.#send('GET', `${this.origin}/api/v1/session`);
      const data = object(session.body.data ?? session.body);
      this.workspaces = (Array.isArray(data.workspaces) ? data.workspaces : []).map(object).map(row => ({ id: String(row.id), name: typeof row.name === 'string' ? row.name : undefined }));
    }
  }

  useWorkspace(wanted: string | null) {
    if (wanted) {
      if (!this.workspaces.some(row => row.id === wanted)) throw new SetupError('workspace_unknown', `找不到工作區 ${wanted}。你的工作區：${this.workspaces.map(row => row.id).join('、') || '沒有'}。`);
      this.workspaceId = wanted;
    } else if (this.workspaces.length === 1) this.workspaceId = this.workspaces[0].id;
    else if (!this.workspaces.length) throw new SetupError('workspace_unknown', '這個帳號沒有工作區。');
    else throw new SetupError('workspace_unknown', `你有 ${this.workspaces.length} 個工作區，請用 --workspace 指定一個：${this.workspaces.map(row => `${row.id}（${row.name ?? ''}）`).join('、')}。`);
  }

  /** A workspace REST call; returns the status and the parsed body (its `data` when present). */
  async rest(method: string, path: string, body?: Data) {
    const result = await this.#send(method, `${this.origin}/api/v1/workspaces/${encodeURIComponent(this.workspaceId)}${path}`, body);
    if (result.status === 401) throw new SetupError('session_expired', '登入工作階段已失效。請重新執行 pnpm live-check。');
    return { status: result.status, body: result.body, data: (result.body.data ?? result.body) as unknown };
  }

  /** Bytes of an evidence screenshot through the owner's short-lived download link. */
  async download(fileId: string): Promise<Buffer> {
    const link = await this.rest('GET', `/files/${encodeURIComponent(fileId)}/download`);
    const url = String(object(link.data).url ?? '');
    if (link.status >= 400 || !url) throw new Error(`沒有下載連結（${link.status} ${errorOf(link.body).message}）`);
    const target = new URL(url, this.origin);
    if (target.origin !== this.origin) throw new Error('下載連結不在中樞上');
    const response = await this.fetchImpl(target, { headers: { origin: this.origin, cookie: this.#cookie }, signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`下載失敗（${response.status}）`);
    return Buffer.from(await response.arrayBuffer());
  }

  async logout() {
    if (!this.#cookie) return;
    await this.#send('DELETE', `${this.origin}/api/v1/session`).catch(() => undefined);
    this.#cookie = '';
  }
}

// ---------- channels ----------

interface ChannelView {
  channel_id: string; provider: string; handle: string | null; display_name?: string;
  machine: { id: string; name: string; online: boolean; paused?: boolean } | null;
  login: { state: string }; pause: { reason?: string } | null;
  blockers: { code: string; message: string }[];
}

export const channelLabel = (channel: Pick<ChannelView, 'provider' | 'handle' | 'channel_id'>) =>
  `${channel.provider === 'x' ? 'X' : channel.provider === 'tiktok' ? 'TikTok' : channel.provider} @${channel.handle ?? channel.channel_id}`;

/** --channel values: a channel id, a platform (x, tiktok) or @handle. Unknown values are a setup error. */
export function selectChannels<T extends Pick<ChannelView, 'channel_id' | 'provider' | 'handle'>>(channels: T[], wanted: string[]): T[] {
  if (!wanted.length) return channels;
  const chosen = new Set<T>();
  for (const value of wanted) {
    const key = value.toLowerCase().replace(/^@/, '');
    const found = channels.filter(channel => channel.channel_id === value || channel.provider === key || (channel.handle ?? '').toLowerCase() === key);
    if (!found.length) throw new SetupError('channel_unknown', `找不到帳號「${value}」。可用的帳號：${channels.map(channel => `${channelLabel(channel)}（${channel.channel_id}）`).join('、') || '沒有'}。`);
    for (const channel of found) chosen.add(channel);
  }
  return channels.filter(channel => chosen.has(channel));
}

/** Why a channel cannot be dry-run now, or null. */
export function preflight(channel: ChannelView): Reason | null {
  const here = channel.machine?.name ?? '';
  if (!DRIVER_PROVIDERS.includes(channel.provider)) return { code: 'no_driver', message: '這個平台目前沒有 Worker 發文，無法試跑。' };
  if (!channel.machine) return { code: 'unbound', message: '這個帳號還沒綁定機器。到要發文的那台電腦，用 SmartSell Worker 新增這個帳號。' };
  if (channel.machine.paused) return { code: 'machine_paused', message: `${here} 已暫停。到網頁的機器頁恢復後再檢查。` };
  if (!channel.machine.online) return { code: 'machine_offline', message: `${here} 離線。打開那台電腦與 SmartSell Worker，確認已連上 Tailscale 後再檢查。` };
  const login = channel.login?.state ?? 'unknown';
  if (login === 'login_required') return { code: 'signed_out', message: `這個帳號在 ${here} 沒有登入。到帳號頁按「重新登入」，在那台電腦的 Chrome 登入後再檢查。` };
  if (login === 'challenge') return { code: 'signed_out', message: `平台要求在 ${here} 完成驗證（驗證碼或二次驗證）。到那台電腦處理後，在帳號頁按「檢查登入」，再檢查一次。` };
  if (login === 'identity_mismatch') return { code: 'signed_out', message: `${here} 的 Chrome 登入的不是這個帳號。切回正確的帳號後，在帳號頁按「檢查登入」。` };
  if (login !== 'verified') return { code: 'login_unknown', message: `還不知道這個帳號在 ${here} 有沒有登入（${login}）。到帳號頁按「檢查登入」，完成後再檢查。` };
  if (channel.pause) return { code: 'paused', message: '這個帳號的發布已暫停，試跑不會執行。到網頁恢復後再檢查。' };
  const setup = channel.blockers.filter(item => ['automation_notice_missing', 'channel_defaults_missing', 'machine_binding_missing'].includes(item.code));
  if (setup.length) return { code: 'not_ready', message: setup.map(item => item.message).join(' ') };
  return null;
}

// ---------- main ----------

export interface LiveCheckDeps {
  log?: (line: string) => void;
  /** Asks on the terminal without echo. */
  askSecret?: (question: string) => Promise<string>;
  ask?: (question: string) => Promise<string>;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  fetch?: typeof fetch;
  signal?: AbortSignal;
}

async function askOnTerminal(question: string, hidden: boolean): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) throw new SetupError('no_terminal', '這裡沒有可以輸入的終端機。請在終端機執行，或用 --password-file 指定密碼檔（權限 600）。');
  process.stdout.write(question);
  return new Promise((resolve, reject) => {
    let value = '';
    const finish = () => { stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); process.stdout.write('\n'); };
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') { finish(); resolve(value); return; }
        if (char === '\u0003') { finish(); reject(new SetupError('cancelled', '已取消。')); return; }
        if (char === '\u007f' || char === '\b') { value = value.slice(0, -1); continue; }
        value += char;
        if (!hidden) process.stdout.write(char);
      }
    };
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.resume();
    stdin.on('data', onData);
  });
}

function readPasswordFile(path: string): string {
  let mode: number;
  try { mode = statSync(path).mode; } catch { throw new SetupError('password_file', `讀不到密碼檔 ${path}。`); }
  if (process.platform !== 'win32' && (mode & 0o077)) throw new SetupError('password_file', `密碼檔 ${path} 其他人也讀得到。請先執行 chmod 600 ${path}。`);
  const value = readFileSync(path, 'utf8').replace(/\r?\n$/, '');
  if (!value) throw new SetupError('password_file', `密碼檔 ${path} 是空的。`);
  return value;
}

function toolInfo() {
  let version = '0.0.0';
  try { version = String(JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version ?? version); } catch { /* keep default */ }
  const git = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' });
  return { version, git: git.status === 0 ? git.stdout.trim() || null : null };
}

const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'channel';

async function waitForDryRun(hub: HubSession, jobId: string, deadline: number, pollMs: number, signal: AbortSignal):
  Promise<{ view: DryRunView | null; ended: 'timeout' | 'interrupted' | null; error: string | null }> {
  let view: DryRunView | null = null;
  let error: string | null = null;
  while (true) {
    try {
      const result = await hub.rest('GET', `/hub/dry-runs/${encodeURIComponent(jobId)}`);
      if (result.status === 404 && errorOf(result.body).code !== 'DRY_RUN_NOT_FOUND') {
        throw new SetupError('hub_outdated', '這個中樞還沒有 live-check 需要的試跑紀錄介面。請先在中樞執行 pnpm hub:update。');
      }
      if (result.status >= 400) error = `${result.status} ${errorOf(result.body).message}`;
      else { view = result.data as DryRunView; error = null; }
    } catch (failure) {
      if (failure instanceof SetupError && failure.code !== 'hub_unreachable') throw failure;
      error = (failure as Error).message;
    }
    if (view && (view.terminal || (view.status === 'needs_owner' && view.blocker && !SELF_CLEARING.has(view.blocker.code)))) return { view, ended: null, error };
    if (signal.aborted) return { view, ended: 'interrupted', error };
    if (Date.now() >= deadline) return { view, ended: 'timeout', error };
    await sleep(Math.min(pollMs, Math.max(0, deadline - Date.now())), signal);
  }
}

/** Waits until the hub has every screenshot the Worker reported (it uploads them after its report), then downloads them. */
async function collectScreenshots(hub: HubSession, jobId: string, view: DryRunView, dir: string, outDir: string, waitMs: number, pollMs: number, signal: AbortSignal) {
  let current = view;
  const until = Date.now() + waitMs;
  while (current.evidence_missing.length && Date.now() < until && !signal.aborted) {
    await sleep(pollMs, signal);
    const again = await hub.rest('GET', `/hub/dry-runs/${encodeURIComponent(jobId)}`).catch(() => null);
    if (again && again.status < 400) current = again.data as DryRunView;
  }
  const shots: Screenshot[] = [];
  mkdirSync(dir, { recursive: true });
  let index = 0;
  for (const item of current.evidence) {
    index++;
    const name = `${String(index).padStart(2, '0')}-${slug(item.label)}.jpg`;
    try {
      const bytes = await hub.download(item.file_id);
      writeFileSync(join(dir, name), bytes);
      shots.push({ label: item.label, sha256: item.sha256, file: relative(outDir, join(dir, name)).split('\\').join('/'), bytes: bytes.length });
    } catch (error) {
      shots.push({ label: item.label, sha256: item.sha256, file: null, bytes: 0, error: (error as Error).message });
    }
  }
  return { view: current, shots };
}

export async function main(argv: string[], deps: LiveCheckDeps = {}): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const env = deps.env ?? process.env;
  const signal = deps.signal ?? new AbortController().signal;
  const startedAt = new Date();
  const runId = newRunId(startedAt);
  const marker = markerFor(runId);
  const caption = captionFor(marker);
  let options: LiveCheckOptions;
  try { options = parseArgs(argv, env); } catch (error) { log(String((error as Error).message)); log(USAGE); return EXIT.setup; }
  if (options.help) { log(USAGE); return EXIT.ok; }
  const outDir = resolve(deps.cwd ?? process.cwd(), options.out, runId);
  const info = { run_id: runId, marker, caption, hub: options.hub ?? '', workspace_id: '', started_at: startedAt.toISOString(), finished_at: '',
    tool: toolInfo(), options: { channels: options.channels, timeout_min: options.timeoutMin, media_id: options.media }, out_dir: outDir };
  const write = (results: ChannelResult[], error: Reason | null) => {
    mkdirSync(outDir, { recursive: true });
    const report = { ...buildReport({ ...info, finished_at: new Date().toISOString() }, results), ...(error && { exit_code: EXIT.setup }), error };
    writeFileSync(join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(join(outDir, 'report.md'), error ? `# SmartSell 實機試跑檢查（live-check）\n\n- 執行編號：\`${runId}\`\n- 結果：沒有執行（結束碼 2）\n\n**${error.message}**\n\n（\`${error.code}\`）這次沒有開始任何試跑，也沒有發出任何東西。\n` : renderMarkdown(report));
    return report;
  };

  const hub = options.hub ? (() => { try { return new HubSession(options.hub!, deps.fetch); } catch (error) { return error as SetupError; } })() : null;
  try {
    if (!hub) throw new SetupError('bad_arguments', '請用 --hub 指定中樞網址，例如 --hub https://hub.tail1234.ts.net（中樞安裝完成時會印出這個網址）。');
    if (hub instanceof SetupError) throw hub;
    const ask = deps.ask ?? (question => askOnTerminal(question, false));
    const askSecret = deps.askSecret ?? (question => askOnTerminal(question, true));
    const user = options.user ?? await ask('SmartSell 使用者名稱：');
    if (!user.trim()) throw new SetupError('bad_arguments', '需要主人的使用者名稱（--user）。');
    const password = options.passwordFile ? readPasswordFile(options.passwordFile) : await askSecret(`${user} 的 SmartSell 密碼（不會顯示）：`);
    await hub.login(user.trim(), password, async () => options.totp ?? await ask('兩步驟驗證碼（6 位數）：'));
    hub.useWorkspace(options.workspace);
    info.workspace_id = hub.workspaceId;

    const listed = await hub.rest('GET', '/views/channels');
    if (listed.status >= 400) throw new SetupError('hub_error', `讀不到帳號清單（${listed.status} ${errorOf(listed.body).message}）。`);
    const raw = Array.isArray(listed.data) ? listed.data : (object(listed.data).channels ?? object(listed.data).items ?? []) as unknown[];
    const all = (raw as ChannelView[]).filter(channel => DRIVER_PROVIDERS.includes(channel.provider));
    if (!all.length) throw new SetupError('no_channels', '中樞上還沒有 X 或 TikTok 帳號。先在發文的那台電腦用 SmartSell Worker 新增帳號。');
    const selected = selectChannels(all, options.channels);
    const machines = new Map<string, Data>();
    for (const id of new Set(selected.map(channel => channel.machine?.id).filter((value): value is string => !!value))) {
      const machine = await hub.rest('GET', `/views/machines/${encodeURIComponent(id)}`).catch(() => null);
      if (machine && machine.status < 400) machines.set(id, object(machine.data));
    }
    log(`SmartSell live-check ${runId}：檢查 ${selected.length} 個帳號（標記 ${marker}，只出現在撰寫視窗，不會發出）`);

    const inputs: ChannelInput[] = selected.map(channel => {
      const machine = channel.machine ? { ...channel.machine, app_version: (machines.get(channel.machine.id)?.app_version as string | undefined) ?? null,
        driver_config_version: (machines.get(channel.machine.id)?.driver_config_version as string | undefined) ?? null } : null;
      return { channel_id: channel.channel_id, provider: channel.provider, handle: channel.handle, label: channelLabel(channel), machine,
        login: channel.login?.state ?? 'unknown', skip: preflight(channel), timeout_min: options.timeoutMin };
    });
    for (const input of inputs) {
      if (input.skip) { log(`- ${input.label}：略過（${input.skip.message}）`); continue; }
      const started = await hub.rest('POST', `/hub/channels/${encodeURIComponent(input.channel_id)}/dry-run`, { caption, ...(options.media && { media_id: options.media }) });
      if (started.status === 403) throw new SetupError('not_owner', `中樞拒絕開始試跑（${errorOf(started.body).message}）。試跑只有主人本人能開始：請用主人的帳號密碼登入。`);
      if (started.status >= 400) {
        const error = errorOf(started.body);
        input.start_error = { status: started.status, code: error.code || String(started.status), message: error.message || `HTTP ${started.status}` };
        log(`- ${input.label}：沒有開始（${input.start_error.message}）`);
        continue;
      }
      const jobId = String(object(started.data).job_id ?? '');
      input.dry_run = { job_id: jobId } as DryRunView;
      log(`- ${input.label}：已送到 ${input.machine?.name ?? '機器'}（試跑 ${jobId}）`);
    }

    const deadline = Date.now() + options.timeoutMin * 60_000;
    await Promise.all(inputs.filter(input => input.dry_run).map(async input => {
      const jobId = input.dry_run!.job_id;
      const waited = await waitForDryRun(hub, jobId, deadline, options.pollSec * 1000, signal);
      input.wait_ended = waited.ended;
      if (!waited.view) { input.dry_run = null; return; }
      const dir = join(outDir, slug(`${input.provider}-${input.handle ?? input.channel_id}`));
      const collected = await collectScreenshots(hub, jobId, waited.view, dir, outDir, options.evidenceWaitSec * 1000, options.pollSec * 1000, signal);
      input.dry_run = collected.view;
      input.screenshots = collected.shots;
    }));

    const results = inputs.map(judgeChannel);
    const report = write(results, null);
    log('');
    for (const result of results) log(`${result.verdict.padEnd(15)} ${result.label}${result.machine ? `（${result.machine.name}）` : ''}${result.reasons.length ? `：${result.reasons[0].message}` : ''}`);
    const s = report.summary;
    log(''); log(`通過 ${s.PASS_VERIFIED}、要你處理 ${s.NEEDS_ATTENTION}、失敗 ${s.FAIL}、略過 ${s.SKIPPED}。報告：${join(outDir, 'report.md')}`);
    if (report.exit_code === EXIT.setup) log('沒有任何帳號完成檢查，這次不算通過。');
    return report.exit_code;
  } catch (error) {
    if (!(error instanceof SetupError)) throw error;
    log(`${VERDICT_TEXT.FAIL[0]}：${error.message}`);
    try { write([], { code: error.code, message: error.message }); log(`報告：${join(outDir, 'report.md')}`); } catch { /* the message above is enough */ }
    return EXIT.setup;
  } finally {
    if (hub && !(hub instanceof SetupError)) await hub.logout();
  }
}

export { REPORT_SCHEMA };

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const controller = new AbortController();
  let interrupts = 0;
  process.on('SIGINT', () => {
    interrupts++;
    if (interrupts > 1) process.exit(EXIT.attention);
    console.log('\n收到中斷：停止等待，寫出目前的結果（試跑會自己停在「發布」前）。再按一次 Ctrl-C 立刻結束。');
    controller.abort();
  });
  main(process.argv.slice(2), { signal: controller.signal }).then(code => { process.exitCode = code; }, error => {
    console.error(error);
    process.exitCode = EXIT.setup;
  });
}
