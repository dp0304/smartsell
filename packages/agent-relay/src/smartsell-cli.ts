import { isAbsolute, resolve } from 'node:path';
import type { Writable } from 'node:stream';
import { CONNECTION_USAGE, parseByteSize, settingsFrom, type RelaySettings } from './cli.ts';
import { createHubApi } from './hub-api.ts';
import { RelayError } from './hub-connection.ts';
import { connectHub, McpCallError, type HubClient, type ToolCallResult } from './mcp-client.ts';
import { createMediaUploadHandler } from './media-upload.ts';
import { guardSocketTypeOfService } from './socket-guard.ts';
import type { UploadTuning } from './uploader.ts';
import { RELAY_VERSION } from './version.ts';

/**
 * `smartsell`: the hub's posting tools as a command line, for tools without MCP (n8n, Dify, shell scripts) (E52).
 * It calls the same MCP tools on `<hub>/mcp` with the same token as the relay, so the hub's rules apply unchanged; `upload`
 * runs the relay's own resumable upload on this computer. `--json` prints one stable JSON object on stdout; everything else
 * (progress, notes, errors for people) goes to stderr.
 */

export const EXIT = { ok: 0, unexpected: 1, usage: 2, refused: 3, owner: 4 } as const;
type ExitCode = typeof EXIT[keyof typeof EXIT];
type Text = readonly [zh: string, en: string];
type Json = Record<string, unknown>;

/** Something the owner has to do before the work is done: exit code 4. */
export interface NeedsOwner { reason: string; message: string; post_id?: string; channel_id?: string; task_id?: string; web_url?: string }

/** The `--json` output. Every key is always present. */
export interface CliOutput {
  ok: boolean; exit_code: ExitCode; command: string | null; tool: string | null;
  result: Json | null; error: { code: string; message: string; issues?: unknown; details?: unknown } | null; needs_owner: NeedsOwner[];
}

class UsageError extends Error {
  readonly issues: Json[] | undefined;
  /** The command, when it was known before the mistake (for the --json output). */
  command: CommandSpec | undefined;
  constructor(message: string, issues?: Json[]) { super(message); this.name = 'UsageError'; this.issues = issues; }
}

interface Option { flag: string; value?: string; text: Text }
interface Positional { name: string; text: Text; optional?: boolean; choices?: readonly string[] }
interface Parsed { positionals: string[]; values: Map<string, string[]>; flags: Set<string> }
interface CommandSpec {
  name: string; tool: string; text: Text; positionals: Positional[]; options: Option[]; examples?: string[];
  build(input: Parsed): Json;
  /** Single-item commands report what waits for the owner (exit 4); lists never do. */
  owner?(result: Json): NeedsOwner[];
}

const PROVIDERS = ['x', 'tiktok', 'youtube', 'instagram', 'facebook'] as const;
const LOGIN_NEEDS_OWNER = new Set(['login_required', 'identity_mismatch', 'challenge']);
/** Tool error codes that only the owner can resolve (exit 4); every other tool error is a refusal (exit 3). */
const OWNER_ERROR_CODES: Record<string, string> = {
  POST_RESULT_UNKNOWN: 'outcome_unknown', CAPTION_DECISION_REQUIRED: 'owner_decision', HUMAN_REQUIRED: 'owner_only', REMOTE_CONTROL_OFF: 'owner_only',
};

const one = (input: Parsed, flag: string) => {
  const values = input.values.get(flag);
  if (values && values.length > 1) throw new UsageError(`${flag} 只能給一次 can be given only once.`);
  return values?.[0];
};
const list = (input: Parsed, flag: string) => (input.values.get(flag) ?? []).flatMap(value => value.split(',')).map(value => value.trim()).filter(Boolean);
const integer = (input: Parsed, flag: string) => {
  const value = one(input, flag);
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw new UsageError(`${flag} 要填整數 takes a whole number, not ${value}.`, [{ path: flag, code: 'invalid_type' }]);
  return Number(value);
};
const defined = (value: Json) => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));

/** A caption the owner gave: text, optional tags and title. Never filled in by the CLI. */
function caption(input: Parsed, textFlag: string, withExtras: boolean) {
  const text = one(input, textFlag);
  const tags = withExtras ? list(input, '--tags').map(tag => tag.replace(/^#/, '')) : [];
  const title = withExtras ? one(input, '--title') : undefined;
  if (text === undefined) {
    if (tags.length || title !== undefined) throw new UsageError(`--tags 與 --title 要和 ${textFlag} 一起用 go with ${textFlag}.`);
    return undefined;
  }
  if (!text.trim()) throw new UsageError(`${textFlag} 不能是空的 must not be empty. 不帶文字發出請用 To post without text use --no-caption.`);
  return defined({ text, tags: tags.length ? tags : undefined, title });
}

function jsonValue(text: string, flag: string): unknown {
  try { return JSON.parse(text); }
  catch { throw new UsageError(`${flag} 不是有效的 JSON is not valid JSON.`, [{ path: flag, code: 'invalid_json' }]); }
}

/** One post in a post_schedule / post_update / posts_list result: what waits for the owner. */
function postNeeds(post: Json): NeedsOwner[] {
  const ids = defined({ post_id: post.post_id as string | undefined, channel_id: post.channel_id as string | undefined, web_url: post.web_url as string | undefined }) as Partial<NeedsOwner>;
  const needs: NeedsOwner[] = [];
  if (post.status === 'unknown') needs.push({ reason: 'outcome_unknown', message: '結果不明：請主人在網頁確認這則有沒有發出，不要重發。Outcome unknown: the owner confirms on the web whether it was published; never post it again.', ...ids });
  if (post.status === 'needs_owner') needs.push({ reason: 'needs_owner', message: '這則貼文在等主人處理。This post waits for the owner.', ...ids });
  if (post.status === 'blocked') needs.push({ reason: 'blocked', message: '帳號設定還沒完成，這則不會發出。The channel setup is not finished, so this post will not go out.', ...ids });
  if (post.approval === 'awaiting_owner') {
    const deadline = typeof post.approval_deadline_local === 'string' ? `（期限 deadline ${post.approval_deadline_local}）` : '';
    needs.push({ reason: 'awaiting_approval', message: `等主人核准${deadline}。Waits for the owner's approval.`, ...ids });
  }
  const action = post.owner_action as { kind?: unknown; machine?: unknown; from_local?: unknown } | null | undefined;
  if (action?.kind === 'click_post') needs.push({ reason: 'click_post', message: `主人要在 ${String(action.machine ?? '那台機器')} 按「發布」。The owner clicks Post on ${String(action.machine ?? 'that machine')}.`, ...ids });
  return needs;
}

const COMMANDS: CommandSpec[] = [
  {
    name: 'overview', tool: 'smartsell_overview', text: ['工作區概況：時區、機器、帳號（channel_id）、待主人處理的事', 'Workspace overview: time zone, machines, channels (channel_id), what waits for the owner'],
    positionals: [], options: [], build: () => ({}),
  },
  {
    name: 'machines', tool: 'machines_list', text: ['列出機器（Worker）', 'List the machines (Workers)'], positionals: [],
    options: [{ flag: '--online-only', text: ['只列出在線的機器', 'Only machines that are online'] }],
    build: input => defined({ include_offline: input.flags.has('--online-only') ? false : undefined }),
  },
  {
    name: 'channels', tool: 'channels_list', text: ['列出帳號與擋住排程的原因', 'List channels and what stops scheduling'], positionals: [],
    options: [{ flag: '--provider', value: PROVIDERS.join('|'), text: ['只列這個平台', 'Only this platform'] },
      { flag: '--machine', value: '<machine_id>', text: ['只列這台機器的帳號', 'Only channels on this machine'] }],
    build: input => defined({ provider: one(input, '--provider'), machine_id: one(input, '--machine') }),
  },
  {
    name: 'check', tool: 'channel_check', text: ['在帳號的機器上檢查登入', "Check a channel's login on its machine"],
    positionals: [{ name: 'channel_id', text: ['帳號 ID（從 channels 讀）', 'Channel ID (from channels)'] }],
    options: [{ flag: '--wait', value: '<seconds>', text: ['最多等幾秒（0–40，預設 30）', 'Seconds to wait (0–40, default 30)'] }],
    build: input => defined({ channel_id: input.positionals[0], wait_seconds: integer(input, '--wait') }),
    owner: result => LOGIN_NEEDS_OWNER.has(String(result.login)) ? [{ reason: 'sign_in', channel_id: String(result.channel_id),
      message: `主人要在那台機器重新登入（${String(result.login)}）。The owner signs in again on that machine.`, ...(typeof result.web_url === 'string' && { web_url: result.web_url }) }] : [],
  },
  {
    name: 'upload', tool: 'media_upload', text: ['上傳影片或圖片：本機路徑或 http(s) 連結（在這台電腦下載），等到可用為止', 'Upload a video or image: a local path, or an http(s) link downloaded on this computer; waits until it is ready'],
    positionals: [{ name: 'path-or-url', text: ['檔案路徑（相對路徑以目前資料夾為準），或 http(s) 連結', 'File path (relative to the current folder), or an http(s) link'] }],
    options: [{ flag: '--title', value: '<title>', text: ['素材名稱（選填）', 'Media title (optional)'] }],
    examples: ['smartsell upload ~/Movies/lure.mp4 --json', 'smartsell upload https://example.com/clip.mp4 --json'],
    build: input => {
      const target = input.positionals[0];
      // Anything with a scheme is a link (the relay refuses all but http and https); a path may be relative to where you run it.
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) return defined({ url: target, title: one(input, '--title') });
      return defined({ path: target.startsWith('~/') || isAbsolute(target) ? target : resolve(target), title: one(input, '--title') });
    },
  },
  {
    name: 'schedule', tool: 'post_schedule', text: ['排程一則貼文到一個或多個帳號（一次呼叫）', 'Schedule one post to one or more channels in one call'],
    positionals: [],
    options: [
      { flag: '--media', value: '<media_id>', text: ['素材 ID（從 upload 讀；可重複或用逗號分隔）', 'Media ID from upload (repeat or comma-separate)'] },
      { flag: '--channel', value: '<channel_id>', text: ['帳號 ID（可重複或用逗號分隔）', 'Channel ID (repeat or comma-separate)'] },
      { flag: '--when', value: "'YYYY-MM-DD HH:mm'|now", text: ['當地時間或 now', 'Local wall-clock time, or now'] },
      { flag: '--timezone', value: '<IANA zone>', text: ['時區（預設工作區時區）', 'Time zone (default: the workspace)'] },
      { flag: '--dst-choice', value: 'earlier_occurrence|later_occurrence|shift_forward', text: ['日光節約時間的選擇', 'Daylight saving choice'] },
      { flag: '--caption', value: '<text>', text: ['主人給的文案（所有帳號）', "The owner's caption (all channels)"] },
      { flag: '--tags', value: '<a,b>', text: ['標籤，不含 #', "Hashtags without '#'"] },
      { flag: '--title', value: '<title>', text: ['標題（只有 YouTube 用）', 'Title (YouTube only)'] },
      ...PROVIDERS.map((provider): Option => ({ flag: `--caption-${provider}`, value: '<text>', text: [`只給 ${provider} 的文案`, `Caption for ${provider} only`] })),
      { flag: '--captions-json', value: '<json>', text: ['完整的 captions 物件（取代上面的文案選項）', 'The full captions object (instead of the caption options)'] },
      { flag: '--no-caption', text: ['不帶文字發出：只有主人說可以時才用', 'Post without text: only when the owner said so'] },
      { flag: '--plan-tag', value: '<tag>', text: ['計畫標籤', 'Plan tag'] },
      { flag: '--request-id', value: '<id>', text: ['重試同一個請求時帶同一個值，不會重複排程', 'Reuse to retry the same request safely'] },
    ],
    examples: [`smartsell schedule --media <media_id> --channel <x_id>,<tiktok_id> --when '2026-12-01 09:00' --caption '新路亞實測 🎣' --tags fishing,lure --json`],
    build: input => {
      const captionFlags = ['--caption', ...PROVIDERS.map(provider => `--caption-${provider}`)].filter(flag => input.values.has(flag));
      const json = one(input, '--captions-json');
      const noCaption = input.flags.has('--no-caption');
      if (json !== undefined && captionFlags.length) throw new UsageError('--captions-json 不能和其他文案選項一起用 cannot be combined with the other caption options.');
      if (noCaption && (json !== undefined || captionFlags.length)) throw new UsageError('--no-caption 不能和文案一起用 cannot be combined with a caption.');
      let captions: Json | undefined;
      if (json !== undefined) {
        const value = jsonValue(json, '--captions-json');
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new UsageError('--captions-json 要是物件 must be an object, e.g. {"default":{"text":"…"}}.');
        captions = value as Json;
      } else if (captionFlags.length) {
        captions = defined({ default: caption(input, '--caption', true), ...Object.fromEntries(PROVIDERS.map(provider => [provider, caption(input, `--caption-${provider}`, false)])) });
      } else if (input.values.has('--tags') || input.values.has('--title')) {
        throw new UsageError('--tags 與 --title 要和 --caption 一起用 go with --caption.');
      }
      return defined({
        media_ids: list(input, '--media'), channel_ids: list(input, '--channel'), when: one(input, '--when'), timezone: one(input, '--timezone'),
        dst_choice: one(input, '--dst-choice'), captions, no_caption: noCaption ? true : undefined, plan_tag: one(input, '--plan-tag'), request_id: one(input, '--request-id'),
      });
    },
    owner: result => (Array.isArray(result.posts) ? result.posts as Json[] : []).flatMap(postNeeds),
  },
  {
    name: 'update', tool: 'post_update', text: ['改一則貼文：改期、改文案或取消', 'Change one post: reschedule, edit the caption or cancel'],
    positionals: [{ name: 'post_id', text: ['貼文 ID', 'Post ID'] }, { name: 'action', text: ['動作', 'Action'], choices: ['reschedule', 'cancel', 'edit_caption'] }],
    options: [
      { flag: '--when', value: "'YYYY-MM-DD HH:mm'|now", text: ['新的當地時間（reschedule）', 'New local time (reschedule)'] },
      { flag: '--timezone', value: '<IANA zone>', text: ['時區', 'Time zone'] },
      { flag: '--dst-choice', value: 'earlier_occurrence|later_occurrence|shift_forward', text: ['日光節約時間的選擇', 'Daylight saving choice'] },
      { flag: '--caption', value: '<text>', text: ['主人給的新文案（edit_caption）', "The owner's new caption (edit_caption)"] },
      { flag: '--tags', value: '<a,b>', text: ['標籤，不含 #', "Hashtags without '#'"] },
      { flag: '--title', value: '<title>', text: ['標題（只有 YouTube 用）', 'Title (YouTube only)'] },
      { flag: '--reason', value: '<text>', text: ['取消的原因（cancel）', 'Why it is cancelled (cancel)'] },
    ],
    examples: [`smartsell update <post_id> reschedule --when '2026-12-01 10:30'`, 'smartsell update <post_id> cancel --reason "主人改變主意"'],
    build: input => defined({
      post_id: input.positionals[0], action: input.positionals[1], when: one(input, '--when'), timezone: one(input, '--timezone'),
      dst_choice: one(input, '--dst-choice'), caption: caption(input, '--caption', true), reason: one(input, '--reason'),
    }),
    owner: result => result.post && typeof result.post === 'object' ? postNeeds(result.post as Json) : [],
  },
  {
    name: 'posts', tool: 'posts_list', text: ['依當地日期列出貼文（預設今天起 7 天）', 'List posts by local date (default: today to 7 days ahead)'], positionals: [],
    options: [
      { flag: '--from', value: 'YYYY-MM-DD', text: ['起始日期', 'From date'] }, { flag: '--to', value: 'YYYY-MM-DD', text: ['結束日期', 'To date'] },
      { flag: '--status', value: '<status>', text: ['狀態（可重複或用逗號分隔）', 'Status (repeat or comma-separate)'] },
      { flag: '--channel', value: '<channel_id>', text: ['只列這個帳號', 'Only this channel'] }, { flag: '--machine', value: '<machine_id>', text: ['只列這台機器', 'Only this machine'] },
      { flag: '--limit', value: '<1-100>', text: ['最多幾則（預設 30）', 'At most this many (default 30)'] },
    ],
    build: input => {
      const status = list(input, '--status');
      return defined({ from: one(input, '--from'), to: one(input, '--to'), status: status.length ? status : undefined, channel_id: one(input, '--channel'),
        machine_id: one(input, '--machine'), limit: integer(input, '--limit') });
    },
  },
  {
    name: 'post', tool: 'post_get', text: ['讀一則貼文：狀態、時間、機器、核准、結果網址', 'Read one post: status, time, machine, approval, result URL'],
    positionals: [{ name: 'post_id', text: ['貼文 ID', 'Post ID'] }], options: [],
    build: input => ({ post_id: input.positionals[0] }),
    owner: result => {
      const post = (result.post ?? {}) as Json;
      const channel = (result.channel ?? {}) as Json;
      return postNeeds({ post_id: post.post_id, channel_id: channel.channel_id, status: post.status, approval: result.approval,
        approval_deadline_local: result.approval_deadline_local, owner_action: result.owner_action, web_url: result.web_url });
    },
  },
  {
    name: 'task', tool: 'task_get', text: ['讀一個任務（發文或登入檢查）', 'Read one task (a publish job or a login check)'],
    positionals: [{ name: 'task_id', text: ['任務 ID', 'Task ID'] }], options: [],
    build: input => ({ task_id: input.positionals[0] }),
    owner: result => {
      const ids = defined({ task_id: result.task_id as string | undefined, post_id: (result.post_id ?? undefined) as string | undefined, web_url: result.web_url as string | undefined });
      if (result.status === 'outcome_unknown') return [{ reason: 'outcome_unknown', message: '結果不明：請主人在網頁確認。Outcome unknown: the owner confirms on the web.', ...ids }];
      if (result.status === 'needs_owner') return [{ reason: 'needs_owner', message: '這個任務在等主人處理。This task waits for the owner.', ...ids }];
      return [];
    },
  },
  {
    name: 'pause', tool: 'publishing_pause', text: ['暫停發布（只能暫停；恢復由主人在網頁操作）', 'Stop publishing (stop only; the owner resumes on the web)'],
    positionals: [{ name: 'scope', text: ['範圍', 'Scope'], choices: ['all', 'channel', 'machine'] }, { name: 'id', text: ['channel 或 machine 的 ID（all 不用）', 'Channel or machine ID (not for all)'], optional: true }],
    options: [{ flag: '--reason', value: '<text>', text: ['原因（必填）', 'Reason (required)'] }],
    examples: ['smartsell pause all --reason "停電維修"', 'smartsell pause channel <channel_id> --reason "帳號被鎖"'],
    build: input => defined({ scope: input.positionals[0], id: input.positionals[1], reason: one(input, '--reason') }),
  },
];

const GLOBAL_VALUE_FLAGS = ['--hub', '--token-file', '--config', '--url-max-bytes', '--url-timeout', '--args'];
const GLOBAL_BOOL_FLAGS = ['--json', '--quiet', '--help', '-h', '--version'];

function globalHelp() {
  const width = Math.max(...COMMANDS.map(command => command.name.length)) + 2;
  return `smartsell ${RELAY_VERSION}：SmartSell 命令列，給沒有 MCP 的工具（n8n、Dify、shell 腳本）
SmartSell on the command line, for tools without MCP (n8n, Dify, shell scripts)

用法 Usage: smartsell <指令 command> [選項 options]

指令 Commands:
${COMMANDS.map(command => `  ${command.name.padEnd(width)}${command.text[0]}\n  ${''.padEnd(width)}${command.text[1]} (${command.tool})`).join('\n')}

連線（和 relay 相同）Connection (the same as the relay):
${CONNECTION_USAGE}
輸出 Output:
  --json          在 stdout 印一個固定格式的 JSON；診斷訊息一律在 stderr
                  Print one stable JSON object on stdout; diagnostics always go to stderr
  --quiet         不印進度與提示 No progress or notes on stderr
  --args <json>   直接給工具參數（蓋過選項）Tool arguments as JSON (override the options)

結束碼 Exit codes:
  0 成功 ok · 1 意外錯誤 unexpected error · 2 參數錯誤 bad arguments
  3 中樞拒絕（看 error.code）the hub refused (see error.code)
  4 需要主人處理：等核准、結果不明、要重新登入 needs the owner: awaiting approval, outcome unknown, sign-in needed

每個指令的選項：smartsell <指令> --help ・ Each command's options: smartsell <command> --help
`;
}

function commandHelp(command: CommandSpec) {
  const usage = [`smartsell ${command.name}`, ...command.positionals.map(item => item.choices ? `<${item.choices.join('|')}>` : item.optional ? `[${item.name}]` : `<${item.name}>`),
    ...(command.options.length ? ['[選項 options]'] : [])].join(' ');
  const rows = [...command.positionals.map(item => [`<${item.name}>`, item.text] as const), ...command.options.map(option => [`${option.flag}${option.value ? ` ${option.value}` : ''}`, option.text] as const)];
  const width = Math.min(34, Math.max(0, ...rows.map(([name]) => name.length)) + 2);
  const lines = rows.map(([name, text]) => name.length + 2 > width ? `  ${name}\n  ${''.padEnd(width)}${text[0]} ${text[1]}` : `  ${name.padEnd(width)}${text[0]} ${text[1]}`);
  return `smartsell ${command.name}：${command.text[0]}
${command.text[1]} (MCP ${command.tool})

用法 Usage: ${usage}
${lines.length ? `\n${lines.join('\n')}\n` : ''}${command.examples ? `\n例子 Examples:\n${command.examples.map(example => `  ${example}`).join('\n')}\n` : ''}
連線與輸出的選項見 Connection and output options: smartsell --help
`;
}

interface Invocation {
  command?: CommandSpec; parsed: Parsed; json: boolean; quiet: boolean; help: boolean; version: boolean; argsJson?: string;
  connection: { hub?: string; tokenFile?: string; config?: string; urlMaxBytes?: number; urlTimeoutMs?: number };
}

/** Parse `smartsell [global options] <command> [positionals] [options]`; global options may appear anywhere. */
export function parseCliArgs(argv: readonly string[]): Invocation {
  const invocation: Invocation = { parsed: { positionals: [], values: new Map(), flags: new Set() }, json: false, quiet: false, help: false, version: false, connection: {} };
  try { return parseInto(invocation, argv); }
  catch (error) { if (error instanceof UsageError) error.command ??= invocation.command; throw error; }
}

function parseInto(invocation: Invocation, argv: readonly string[]): Invocation {
  const words: string[] = [];
  const pending: [string, string | undefined][] = [];
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--') { words.push(...argv.slice(index + 1)); break; }
    if (!arg.startsWith('-') || arg === '-') {
      if (!invocation.command && !words.length) {
        invocation.command = COMMANDS.find(command => command.name === arg);
        if (!invocation.command) throw new UsageError(`不認得的指令 Unknown command '${arg}'. 指令 Commands: ${COMMANDS.map(command => command.name).join(', ')}.`);
        continue;
      }
      words.push(arg);
      continue;
    }
    const [flag, inline] = arg.startsWith('--') && arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined];
    if (GLOBAL_BOOL_FLAGS.includes(flag)) {
      if (inline !== undefined) throw new UsageError(`${flag} 不帶值 takes no value.`);
      if (flag === '--json') invocation.json = true;
      else if (flag === '--quiet') invocation.quiet = true;
      else if (flag === '--version') invocation.version = true;
      else invocation.help = true;
      continue;
    }
    const takesValue = GLOBAL_VALUE_FLAGS.includes(flag) || !!invocation.command?.options.find(option => option.flag === flag)?.value;
    if (takesValue) {
      let value = inline;
      if (value === undefined) {
        value = argv[++index];
        if (value === undefined || (value.startsWith('--') && value.length > 2)) throw new UsageError(`${flag} 需要一個值 needs a value.`, [{ path: flag, code: 'missing_value' }]);
      }
      pending.push([flag, value]);
      continue;
    }
    if (invocation.command?.options.some(option => option.flag === flag && !option.value)) {
      if (inline !== undefined) throw new UsageError(`${flag} 不帶值 takes no value.`);
      invocation.parsed.flags.add(flag);
      continue;
    }
    throw new UsageError(`不認得的選項 Unknown option ${flag}${invocation.command ? `（smartsell ${invocation.command.name} --help 看可用的選項 lists the options）` : '（smartsell --help）'}.`,
      [{ path: flag, code: 'unrecognized_option' }]);
  }
  for (const [flag, value] of pending) {
    switch (flag) {
      case '--hub': invocation.connection.hub = value; break;
      case '--token-file': invocation.connection.tokenFile = value; break;
      case '--config': invocation.connection.config = value; break;
      case '--url-max-bytes': {
        const bytes = parseByteSize(value!);
        if (!bytes) throw new UsageError(`--url-max-bytes 要填大小，例如 2GiB takes a size such as 2GiB, not ${value}.`);
        invocation.connection.urlMaxBytes = bytes;
        break;
      }
      case '--url-timeout':
        if (!/^\d+$/.test(value!) || Number(value) < 1 || Number(value) > 86_400) throw new UsageError(`--url-timeout 要填 1–86400 秒 takes seconds from 1 to 86400, not ${value}.`);
        invocation.connection.urlTimeoutMs = Number(value) * 1000;
        break;
      case '--args': invocation.argsJson = value; break;
      default: invocation.parsed.values.set(flag, [...invocation.parsed.values.get(flag) ?? [], value!]);
    }
  }
  invocation.parsed.positionals = words;
  return invocation;
}

function checkPositionals(command: CommandSpec, words: string[]) {
  const required = command.positionals.filter(item => !item.optional).length;
  if (words.length < required) {
    const missing = command.positionals[words.length];
    throw new UsageError(`smartsell ${command.name} 缺少 needs <${missing.name}>（${missing.text[0]} ${missing.text[1]}）.`, [{ path: missing.name, code: 'required' }]);
  }
  if (words.length > command.positionals.length) throw new UsageError(`smartsell ${command.name} 多了參數 got an extra argument '${words[command.positionals.length]}'.`);
  command.positionals.forEach((item, index) => {
    if (item.choices && words[index] !== undefined && !item.choices.includes(words[index])) {
      throw new UsageError(`<${item.name}> 要是 must be one of ${item.choices.join(', ')}, not ${words[index]}.`, [{ path: item.name, code: 'invalid_value' }]);
    }
  });
}

function toolArguments(invocation: Invocation): Json {
  const command = invocation.command!;
  checkPositionals(command, invocation.parsed.positionals);
  const built = command.build(invocation.parsed);
  if (invocation.argsJson === undefined) return built;
  const extra = jsonValue(invocation.argsJson, '--args');
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) throw new UsageError('--args 要是 JSON 物件 must be a JSON object.');
  return { ...built, ...extra as Json };
}

/** post_schedule rule (E48, §7.2.6): captions come only from the owner, and posting without text is said out loud. */
function checkCaptionDecision(command: CommandSpec, args: Json) {
  if (command.name !== 'schedule' || args.captions !== undefined || args.no_caption === true) return;
  throw new UsageError('schedule 需要主人給的文案：--caption <文字>，或在主人同意不帶文字時加上 --no-caption。SmartSell 不會替你編文案。'
    + ' schedule needs the owner\'s caption (--caption <text>), or --no-caption once the owner agreed to post without text. SmartSell never invents captions.',
  [{ path: 'captions', code: 'required' }]);
}

export interface SmartsellMainOptions {
  argv: readonly string[]; stdout: Writable; stderr: Writable;
  env?: Record<string, string | undefined>; fetch?: typeof fetch; platform?: NodeJS.Platform;
  /** Test seams for upload (part sizing, polling, home and temp directories, the download fetch). */
  upload?: { tuning?: Partial<UploadTuning>; pollMs?: number; tempDir?: string; fetch?: typeof fetch; homeDir?: string };
}

/** `smartsell …`: resolves to the exit code (0 ok, 1 unexpected, 2 bad arguments, 3 the hub refused, 4 needs the owner). */
export async function smartsellMain(options: SmartsellMainOptions): Promise<number> {
  guardSocketTypeOfService();
  const { stdout, stderr } = options;
  let invocation: Invocation | undefined;
  // Known before parsing, so a mistake on the command line still answers in the requested form.
  let json = options.argv.includes('--json');
  let quiet = options.argv.includes('--quiet');
  let command: CommandSpec | undefined;
  const say = (line: string) => { if (!quiet) stderr.write(`${line}\n`); };
  const finish = (output: CliOutput, notes: string[] = []): number => {
    if (json) stdout.write(`${JSON.stringify(output)}\n`);
    else if (output.result) stdout.write(`${JSON.stringify(output.result, null, 2)}\n`);
    if (output.error) {
      const owner = (output.error.details as { owner_message?: unknown } | undefined)?.owner_message;
      stderr.write(`smartsell: ${output.exit_code === EXIT.usage ? '參數錯誤 bad arguments' : output.exit_code === EXIT.owner ? '需要主人處理 needs the owner' : '錯誤 error'} [${output.error.code}] ${output.error.message}\n`);
      if (typeof owner === 'string') stderr.write(`${owner}\n`);
      if (Array.isArray(output.error.issues)) for (const issue of output.error.issues as Json[]) stderr.write(`  - ${String(issue.path ?? '')}: ${String(issue.message ?? issue.code ?? '')}\n`);
    }
    for (const need of output.needs_owner) say(`需要主人處理 Needs the owner [${need.reason}] ${need.message}${need.web_url ? ` ${need.web_url}` : ''}`);
    for (const note of notes) say(note);
    return output.exit_code;
  };
  const base = (): Pick<CliOutput, 'command' | 'tool'> => ({ command: command?.name ?? null, tool: command?.tool ?? null });
  const failure = (exit: ExitCode, code: string, message: string, extra: { issues?: unknown; details?: unknown } = {}): CliOutput =>
    ({ ok: false, exit_code: exit, ...base(), result: null, error: { code, message, ...extra }, needs_owner: [] });

  try {
    try { invocation = parseCliArgs(options.argv); }
    catch (error) { if (error instanceof UsageError) command = error.command; throw error; }
    ({ json, quiet, command } = invocation);
    if (invocation.version) { stdout.write(`${RELAY_VERSION}\n`); return EXIT.ok; }
    if (invocation.help || !command) {
      if (!invocation.help && !command) {
        stderr.write(globalHelp());
        return finish(failure(EXIT.usage, 'INVALID_ARGUMENTS', '請指定指令 Give a command (smartsell --help).'));
      }
      stdout.write(command ? commandHelp(command) : globalHelp());
      return EXIT.ok;
    }
    const args = toolArguments(invocation);
    checkCaptionDecision(command, args);
    let settings: RelaySettings;
    try {
      settings = await settingsFrom({ ...invocation.connection }, { env: options.env ?? {}, platform: options.platform });
    } catch (error) {
      const relay = error instanceof RelayError ? error : undefined;
      return finish(failure(EXIT.usage, 'CONNECTION_SETTINGS', (error as Error).message.split('\n')[0], relay?.ownerMessage ? { details: { owner_message: relay.ownerMessage } } : {}));
    }

    let result: ToolCallResult;
    const notes: string[] = [];
    if (command.name === 'upload') {
      const api = createHubApi({ hubOrigin: settings.hubOrigin, token: settings.token, fetch: options.fetch });
      const background = new Set<Promise<unknown>>();
      const uploads = createMediaUploadHandler({ api, policy: { homeDir: options.upload?.homeDir, platform: options.platform, denyDirs: [settings.dataDir] },
        tuning: options.upload?.tuning, pollMs: options.upload?.pollMs, tempDir: options.upload?.tempDir, fetch: options.upload?.fetch,
        urlLimits: settings.urlLimits, log: say, onBackground: work => { background.add(work); void work.finally(() => background.delete(work)); } });
      let lastPercent = -1;
      // No MCP tool timeout here: wait until the hub has the media (ready or failed), with progress on stderr.
      result = await uploads.handle(args, { progressToken: 'smartsell-cli', notify: message => {
        const params = message.params as { message?: unknown; progress?: number; total?: number } | undefined;
        const percent = params?.total ? Math.floor((params.progress ?? 0) / params.total * 100) : -1;
        if (typeof params?.message === 'string' && percent !== lastPercent) { lastPercent = percent; say(params.message); }
      } }, { waitMs: Number.MAX_SAFE_INTEGER });
      uploads.dispose();
    } else {
      const client: HubClient = await connectHub({ hubOrigin: settings.hubOrigin, token: settings.token, fetch: options.fetch });
      result = await client.call(command.tool, args);
    }
    for (const item of result.content?.slice(1) ?? []) if (item.type === 'text' && item.text) notes.push(item.text);
    const content = result.structuredContent ?? parseText(result);
    if (result.isError) {
      const error = (content?.error ?? {}) as { code?: unknown; message?: unknown; issues?: unknown; details?: unknown };
      const code = typeof error.code === 'string' ? error.code : 'TOOL_ERROR';
      const message = typeof error.message === 'string' ? error.message : 'SmartSell refused this call.';
      const extra = defined({ issues: error.issues, details: error.details });
      if (code === 'INVALID_ARGUMENTS') return finish(failure(EXIT.usage, code, message, extra), notes);
      const reason = OWNER_ERROR_CODES[code];
      if (reason) {
        const owner = (error.details as { owner_message?: unknown; web_url?: unknown } | undefined);
        return finish({ ...failure(EXIT.owner, code, message, extra),
          needs_owner: [{ reason, message: typeof owner?.owner_message === 'string' ? owner.owner_message : message, ...(typeof owner?.web_url === 'string' && { web_url: owner.web_url }) }] }, notes);
      }
      return finish(failure(EXIT.refused, code, message, extra), notes);
    }
    const value = content ?? {};
    const needs = command.owner?.(value) ?? [];
    return finish({ ok: true, exit_code: needs.length ? EXIT.owner : EXIT.ok, ...base(), result: value, error: null, needs_owner: needs }, notes);
  } catch (error) {
    if (error instanceof UsageError) return finish(failure(EXIT.usage, 'INVALID_ARGUMENTS', error.message, error.issues ? { issues: error.issues } : {}));
    if (error instanceof RelayError) {
      const details = error.ownerMessage ? { details: { owner_message: error.ownerMessage } } : {};
      if (error.status === 401) return finish(failure(EXIT.refused, 'UNAUTHENTICATED', error.message, details));
      if (error.status === 403) return finish(failure(EXIT.refused, 'PERMISSION_DENIED', error.message, details));
      return finish(failure(EXIT.unexpected, error.status ? `HTTP_${error.status}` : 'HUB_UNREACHABLE', error.message, details));
    }
    if (error instanceof McpCallError) return finish(failure(EXIT.unexpected, `JSONRPC_${error.code}`, error.message));
    return finish(failure(EXIT.unexpected, 'UNEXPECTED', (error as Error)?.message || String(error)));
  }
}

function parseText(result: ToolCallResult): Json | undefined {
  const text = result.content?.[0]?.text;
  if (!text) return undefined;
  try { const value = JSON.parse(text); return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : undefined; } catch { return undefined; }
}
