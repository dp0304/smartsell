import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { createHandoffClient, handoffSocketPath } from './handoff.ts';
import { requestConnection } from './connect-request.ts';
import { RelayError, validateHubOrigin } from './hub-connection.ts';
import { runRelay, type RunRelayOptions } from './relay.ts';
import { guardSocketTypeOfService } from './socket-guard.ts';
import type { UrlLimits } from './url-download.ts';
import { RELAY_VERSION } from './version.ts';

export interface RelaySettings { hubOrigin: string; token: string; dataDir: string; configPath?: string; tokenFile?: string; urlLimits: Partial<UrlLimits> }

/**
 * Environment variables read by `smartsell-relay`, `npx smartsell-mcp` and the `smartsell` CLI when no flag or config.json
 * gives the value. E53: hosts that hand a connector's settings to a stdio server as environment variables (WorkBuddy's
 * token form, or an `env` block in any MCP config) set the hub address and the token itself; E52: a token file also works.
 */
export const RELAY_ENV = { hub: 'SMARTSELL_HUB_URL', token: 'SMARTSELL_TOKEN' } as const;
/** E52 names: SMARTSELL_HUB is the same as SMARTSELL_HUB_URL; SMARTSELL_TOKEN_FILE names a file (mode 600) holding the token. */
export const ENV_HUB = 'SMARTSELL_HUB';
export const ENV_TOKEN_FILE = 'SMARTSELL_TOKEN_FILE';
const TOKEN_PATTERN = /^ss_command_[A-Za-z0-9_-]{60,500}$/;

export const CONNECTION_USAGE = `  --hub           SmartSell 中樞位址 SmartSell hub origin, e.g. https://hub.tail1234.ts.net（或環境變數 or env ${RELAY_ENV.hub}）
  --token-file    Agent 連線權杖檔（權限 600）The agent connection token file, mode 0600（或 or env ${ENV_TOKEN_FILE}；權杖本身 the token itself: ${RELAY_ENV.token}）
  --config        SmartSell App 寫的 config.json（權杖讀旁邊的 credential）config.json written by the SmartSell app
  --url-max-bytes media_upload {url} 的下載上限 Download limit for links, e.g. 2GiB (default 4GiB)
  --url-timeout   下載連結的總時限（秒）Total download time for a link, in seconds (default 1800)
`;

const USAGE = `SmartSell relay ${RELAY_VERSION}
Usage: smartsell-relay [--mcp-relay] [--config <config.json>] [--hub <https origin>] [--token-file <path>] [--url-max-bytes <size>] [--url-timeout <seconds>]
       smartsell-relay --request --hub <origin> [--name <名稱>] [--client codex|claude_code|other] [--token-file <path>]   向中樞要求連線，等主人在網頁核准 (E64)
${CONNECTION_USAGE}`;

/** `4294967296`, `4GiB`, `500MiB`, `500MB`: bytes. */
export function parseByteSize(value: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?)\s*(B|KB|KiB|MB|MiB|GB|GiB)?$/i.exec(value.trim());
  if (!match) return undefined;
  const unit = (match[2] ?? 'B').toLowerCase();
  const scale: Record<string, number> = { b: 1, kb: 1e3, kib: 1024, mb: 1e6, mib: 1024 ** 2, gb: 1e9, gib: 1024 ** 3 };
  const bytes = Math.floor(Number(match[1]) * scale[unit]);
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : undefined;
}

export function parseRelayArgs(argv: readonly string[]) {
  const options: { config?: string; hub?: string; tokenFile?: string; help?: boolean; version?: boolean; urlMaxBytes?: number; urlTimeoutMs?: number;
    request?: boolean; name?: string; client?: string } = {};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    const value = () => {
      const next = argv[++index];
      if (next === undefined || next.startsWith('--')) throw new RelayError(`${arg} needs a value.\n${USAGE}`);
      return next;
    };
    const [flag, inline] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined];
    switch (flag) {
      case '--mcp-relay': break;
      case '--config': options.config = inline ?? value(); break;
      case '--hub': options.hub = inline ?? value(); break;
      case '--token-file': options.tokenFile = inline ?? value(); break;
      case '--request': options.request = true; break;
      case '--name': options.name = inline ?? value(); break;
      case '--client': options.client = inline ?? value(); break;
      case '--url-max-bytes': {
        const text = inline ?? value();
        options.urlMaxBytes = parseByteSize(text);
        if (options.urlMaxBytes === undefined) throw new RelayError(`--url-max-bytes takes a size such as 2GiB or 500MiB, not ${text}.`, `--url-max-bytes 要填大小，例如 2GiB 或 500MiB。`);
        break;
      }
      case '--url-timeout': {
        const text = inline ?? value();
        const seconds = Number(text);
        if (!/^\d+$/.test(text) || seconds < 1 || seconds > 86_400) throw new RelayError(`--url-timeout takes whole seconds from 1 to 86400, not ${text}.`, `--url-timeout 要填 1 到 86400 的秒數。`);
        options.urlTimeoutMs = seconds * 1000;
        break;
      }
      case '--help': case '-h': options.help = true; break;
      case '--version': options.version = true; break;
      default: throw new RelayError(`Unknown option ${arg}.\n${USAGE}`);
    }
  }
  return options;
}

/** Read a small relay file without following links; `secret` files must be owner-only on POSIX (0600). */
async function readRelayFile(path: string, limit: number, secret: boolean, platform: NodeJS.Platform) {
  const info = await lstat(path).catch(() => undefined);
  if (!info?.isFile()) throw new RelayError(`The relay file ${path} is missing or not a regular file.`, `找不到 relay 的設定或權杖檔（${path}）。用 SmartSell App 連接的，請在 App 重新按「連接 Codex／Claude Code」；自己安裝 relay 的，請在網頁 Agent 頁重新「建立連線並下載權杖檔」，存成 ~/.smartsell/token（權限 600）。`);
  if (secret && platform !== 'win32' && ((info.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && info.uid !== process.getuid()))) {
    throw new RelayError(`${path} must belong to you and be readable only by you (chmod 600).`, `${path} 的權限必須只有自己可讀（chmod 600）。`);
  }
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const buffer = Buffer.alloc(limit + 1);
    const { bytesRead } = await file.read(buffer, 0, limit + 1, 0);
    if (bytesRead > limit) throw new RelayError(`${path} is too large.`);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally { await file.close(); }
}

export interface SettingsOptions {
  defaultConfigPath?: string; platform?: NodeJS.Platform;
  /**
   * The process environment fills what flags and config.json leave out (E52, E53): SMARTSELL_HUB_URL (or SMARTSELL_HUB),
   * then SMARTSELL_TOKEN_FILE or SMARTSELL_TOKEN. App mode passes none, so only its config.json counts.
   */
  env?: Record<string, string | undefined>;
  /** Where a relay started with SMARTSELL_TOKEN keeps its upload state (default ~/.smartsell). */
  homeDir?: string;
}

/** Resolve hub origin, token and data directory from the command line (§6.2 relay command line), then the environment (E52). */
export async function loadRelaySettings(argv: readonly string[], options: SettingsOptions = {}): Promise<RelaySettings> {
  return settingsFrom(parseRelayArgs(argv), options);
}

export async function settingsFrom(parsed: ReturnType<typeof parseRelayArgs>, { defaultConfigPath, platform = process.platform, env, homeDir }: SettingsOptions = {}): Promise<RelaySettings> {
  const args = { ...parsed };
  const configPath = args.config ? resolve(args.config) : !args.hub && defaultConfigPath ? resolve(defaultConfigPath) : undefined;
  // Flags and config.json win; the environment only fills what they leave out, and never when a config.json is used (E52, E53).
  const fromEnv = (name: string) => configPath || !env ? undefined : env[name]?.trim() || undefined;
  const envHub = (fromEnv(RELAY_ENV.hub) ?? fromEnv(ENV_HUB))?.replace(/\/+$/, '').replace(/\/mcp$/, '');
  const envToken = fromEnv(RELAY_ENV.token);
  let envTokenFile = fromEnv(ENV_TOKEN_FILE);
  if (envTokenFile?.startsWith('~/')) envTokenFile = resolve(env?.HOME ?? env?.USERPROFILE ?? homeDir ?? homedir(), envTokenFile.slice(2));
  let hub = args.hub ?? envHub;
  if (configPath) {
    let parsed: unknown;
    try { parsed = JSON.parse(await readRelayFile(configPath, 64 * 1024, false, platform)); }
    catch (error) { if (error instanceof RelayError) throw error; throw new RelayError(`${configPath} is not valid JSON.`, `relay 設定檔 ${configPath} 格式錯誤。請在 SmartSell App 重新連接。`); }
    const origin = (parsed as { hub_origin?: unknown } | null)?.hub_origin;
    if (!hub && typeof origin !== 'string') throw new RelayError(`${configPath} has no hub_origin.`, `relay 設定檔缺少中樞位址。請在 SmartSell App 重新連接。`);
    hub ??= origin as string;
  }
  if (!hub && (envToken || envTokenFile)) {
    throw new RelayError(`${RELAY_ENV.hub} is missing.`, `缺少 SmartSell 中樞位址（${RELAY_ENV.hub}）。請在連接器設定填入中樞網址，例如 https://<中樞>.ts.net。`);
  }
  if (!hub) throw new RelayError(`Pass --config, or --hub with --token-file, or set ${RELAY_ENV.hub} and ${RELAY_ENV.token} (or ${ENV_HUB} and ${ENV_TOKEN_FILE}).\n${USAGE}`,
    `沒有中樞位址：請加上 --hub https://<中樞> --token-file ~/.smartsell/token，或設定環境變數 ${RELAY_ENV.hub} 與 ${RELAY_ENV.token}。`);
  // Refuse to start for anything but https or loopback http (§6.2).
  const hubOrigin = validateHubOrigin(hub);
  const urlLimits: Partial<UrlLimits> = { ...(args.urlMaxBytes && { maxBytes: args.urlMaxBytes }), ...(args.urlTimeoutMs && { timeoutMs: args.urlTimeoutMs }) };
  const named = args.tokenFile ?? envTokenFile;
  const tokenFile = named ? resolve(named) : configPath ? resolve(dirname(configPath), 'credential') : undefined;
  if (!tokenFile && envToken) {
    if (!TOKEN_PATTERN.test(envToken)) {
      throw new RelayError(`${RELAY_ENV.token} does not hold a SmartSell agent token.`, `${RELAY_ENV.token} 不是 SmartSell 的 Agent 權杖（應以 ss_command_ 開頭）。請在網頁 Agent 頁重新「建立連線並下載權杖檔」，把檔案內容整段貼到連接器設定。`);
    }
    return { hubOrigin, token: envToken, dataDir: join(homeDir ?? homedir(), '.smartsell'), urlLimits };
  }
  if (!tokenFile) throw new RelayError(`--hub needs --token-file (or ${ENV_TOKEN_FILE}), or set ${RELAY_ENV.token}.\n${USAGE}`,
    `缺少 Agent 權杖：請加上 --token-file ~/.smartsell/token，或在連接器設定填入 ${RELAY_ENV.token}。`);
  const token = (await readRelayFile(tokenFile, 1024, true, platform)).trim();
  if (!TOKEN_PATTERN.test(token)) throw new RelayError(`${tokenFile} does not hold a SmartSell agent token.`, `憑證檔格式錯誤。請在 SmartSell 重新建立連線。`);
  return { hubOrigin, token, tokenFile, configPath, dataDir: dirname(configPath ?? tokenFile), urlLimits };
}

export interface RelayMainOptions {
  argv: readonly string[]; stdin: Readable; stdout: Writable; stderr: Writable;
  /** App mode: `<userData>/agent-relay/config.json` (§6.2). */
  defaultConfigPath?: string;
  fetch?: typeof fetch;
  platform?: NodeJS.Platform;
  relay?: Partial<RunRelayOptions>;
  /** The process environment (`node smartsell-relay.mjs`, npx); App mode leaves it out, so only its config.json counts. */
  env?: Record<string, string | undefined>;
}

/** CLI entry shared by `node smartsell-relay.mjs` and the App's `--mcp-relay` mode. Resolves to the exit code. */
export async function relayMain(options: RelayMainOptions): Promise<number> {
  // Before any hub request: a hub that resets a connection must fail that request, not crash the relay (socket-guard.ts).
  guardSocketTypeOfService();
  try {
    const args = parseRelayArgs(options.argv);
    if (args.help) { options.stderr.write(USAGE); return 0; }
    if (args.version) { options.stdout.write(`${RELAY_VERSION}\n`); return 0; }
    if (args.request) {
      if (!args.hub) throw new RelayError('--request needs --hub.', '--request 需要 --hub <中樞位址>。');
      await requestConnection({ hub: args.hub, name: args.name, client: args.client, tokenFile: args.tokenFile, stdout: options.stdout, fetch: options.fetch, platform: options.platform });
      return 0;
    }
    const settings = await loadRelaySettings(options.argv, { defaultConfigPath: options.defaultConfigPath, platform: options.platform, env: options.env });
    const handoff = createHandoffClient(handoffSocketPath(settings.dataDir, options.platform));
    await runRelay({ hubOrigin: settings.hubOrigin, token: settings.token, stdin: options.stdin, stdout: options.stdout, stderr: options.stderr,
      fetch: options.fetch, handoff, dataDir: settings.dataDir, platform: options.platform, urlLimits: settings.urlLimits, ...options.relay });
    return 0;
  } catch (error) {
    const relay = error instanceof RelayError ? error : undefined;
    options.stderr.write(`SmartSell relay: ${(error as Error).message}\n${relay?.ownerMessage ? `${relay.ownerMessage}\n` : ''}`);
    return 2;
  }
}
