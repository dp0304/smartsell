import { createHash, randomBytes } from 'node:crypto';
import { lstat, open, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ToolError } from './errors.ts';
import { detectType, type DetectedType } from './media-type.ts';

/**
 * media_upload {url} (E52): the relay downloads an http(s) link on this computer into a temp file, then uploads it like a
 * local file. The hub never fetches links: it sits on the owner's tailnet, so a hub-side fetch would be SSRF.
 */

/** Every temp file this module writes starts with this prefix (pruneStaleDownloads removes old ones). */
export const URL_TEMP_PREFIX = 'smartsell-url-';
export const DEFAULT_URL_MAX_BYTES = 4 * 1024 ** 3;
export const DEFAULT_URL_TIMEOUT_MS = 30 * 60_000;
export const MAX_URL_REDIRECTS = 5;
export const STALE_DOWNLOAD_MS = 24 * 3_600_000;

export interface UrlLimits {
  /** Largest download accepted (default 4 GiB); the hub's max_upload_bytes applies too when it is lower. */
  maxBytes: number;
  /** Total time for the download, redirects included (default 30 minutes). */
  timeoutMs: number;
  /** Redirects followed, each one checked again (default 5). */
  maxRedirects: number;
}
export const defaultUrlLimits = (): UrlLimits => ({ maxBytes: DEFAULT_URL_MAX_BYTES, timeoutMs: DEFAULT_URL_TIMEOUT_MS, maxRedirects: MAX_URL_REDIRECTS });

const EXTENSIONS: Record<string, string> = {
  'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif',
};

/** Why a link is refused, or undefined when it may be fetched: http or https, no user:password@ (§6.3, E52). */
export function urlProblem(url: URL): string | undefined {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'only http:// and https:// links can be downloaded';
  if (url.username || url.password) return 'the link must not contain a user name or password (user:password@); use a link that works without them';
  if (!url.hostname) return 'the link has no host';
  return undefined;
}

/** Only the host goes into messages and logs: a signed link's path and query can be a secret. */
export const urlHost = (url: URL) => url.host;

const fail = (code: string, message: string, ownerMessage: string, details: Record<string, unknown> = {}) =>
  new ToolError(code, message, { ...details, owner_message: ownerMessage });

const gib = (bytes: number) => `${Math.floor(bytes / 1024 ** 3 * 10) / 10} GB`;

function tooLarge(bytes: number, limit: number, hubLimited: boolean) {
  return hubLimited
    ? fail('UPLOAD_TOO_LARGE', `The file at this link is ${bytes} bytes; this hub accepts up to ${limit}.`, `連結裡的檔案超過中樞的上傳上限（${gib(limit)}）。`, { max_upload_bytes: limit })
    : fail('URL_TOO_LARGE', `The file at this link is larger than the relay's download limit (${limit} bytes). The owner can raise it with --url-max-bytes.`,
      `連結裡的檔案超過 relay 的下載上限（${gib(limit)}）。需要的話，可以在 relay 指令加上 --url-max-bytes 調高。`, { max_download_bytes: limit });
}

/** A Content-Type that is never a media file: say what came back instead (usually a sign-in, preview or error page). */
function notMedia(contentType: string, host: string) {
  const what = contentType === 'text/html' || contentType === 'application/xhtml+xml'
    ? 'a web page (text/html), often a sign-in, preview or error page'
    : contentType.includes('json') ? `JSON (${contentType}), often an error from an API`
      : contentType.startsWith('text/') ? `text (${contentType}), often an error message` : contentType;
  return fail('URL_NOT_MEDIA', `${host} returned ${what}, not a video or image. Use a direct download link to the file itself.`,
    `連結回傳的不是影片或圖片（${contentType}），通常是登入頁、預覽頁或錯誤頁。請改用檔案本身的直接下載連結。`, { content_type: contentType });
}

const unsupported = (accepted: readonly string[]) => fail('UPLOAD_TYPE_UNSUPPORTED',
  'The file at this link is not an mp4, mov, webm, jpeg, png, webp or gif (detected from its content).',
  '連結裡的檔案不是 mp4、mov、webm、jpeg、png、webp 或 gif（依檔案內容判斷）。', { accepted_mime: accepted });

/** A file name for the hub: Content-Disposition, else the last path segment, with the extension of the detected type. */
export function downloadFilename(url: URL, disposition: string | null, type: DetectedType) {
  let name = '';
  const star = disposition?.match(/filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/);
  const plain = disposition?.match(/filename\s*=\s*"([^"]*)"|filename\s*=\s*([^;\s]+)/);
  try { name = star ? decodeURIComponent(star[1].trim()) : plain ? (plain[1] ?? plain[2] ?? '') : decodeURIComponent(url.pathname.split('/').pop() ?? ''); }
  catch { name = url.pathname.split('/').pop() ?? ''; }
  name = name.replace(/[\p{Cc}\p{Cf}\\/:*?"<>|]/gu, '_').replace(/^\.+/, '').trim();
  const extension = EXTENSIONS[type.mime];
  const current = /\.[A-Za-z0-9]{1,5}$/.exec(name)?.[0].toLowerCase();
  const same = current === extension || (type.mime === 'image/jpeg' && current === '.jpeg');
  if (!name) name = type.kind === 'video' ? 'video' : 'image';
  if (!same) name += extension;
  while (Buffer.byteLength(name) > 255) name = name.slice(0, -extension.length - 1) + extension;
  return name;
}

export interface DownloadOptions {
  url: URL;
  limits: UrlLimits;
  /** The hub's max_upload_bytes; the lower of the two limits applies. */
  hubMaxBytes?: number;
  /** The hub's accepted_mime. */
  accepted: readonly string[];
  /** Default: the OS temp directory. */
  tempDir?: string;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  onProgress?(received: number, total: number | null): void;
}

export interface DownloadedFile {
  path: string; bytes: number; sha256: string; mtimeMs: number; type: DetectedType; filename: string; host: string;
}

/**
 * Download one link into `<tmp>/smartsell-url-<random>` (0600): follow at most `maxRedirects` redirects (each checked like the
 * first link), refuse a Content-Type that is not media, check Content-Length and count bytes against the limit while streaming,
 * sniff the magic number from the first bytes, and hash as the bytes arrive. Any failure removes the temp file.
 */
export async function downloadUrl(options: DownloadOptions): Promise<DownloadedFile> {
  const { limits, accepted } = options;
  const request = options.fetch ?? fetch;
  const timeout = AbortSignal.timeout(limits.timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const hubLimited = options.hubMaxBytes !== undefined && options.hubMaxBytes < limits.maxBytes;
  const limit = hubLimited ? options.hubMaxBytes! : limits.maxBytes;
  let current = options.url;
  const host = urlHost(options.url);
  const timedOut = () => fail('URL_TIMEOUT', `Downloading from ${host} did not finish within ${Math.round(limits.timeoutMs / 1000)} seconds.`,
    `從 ${host} 下載超過 ${Math.round(limits.timeoutMs / 60_000)} 分鐘還沒完成。請確認網路，或請 relay 加上 --url-timeout 調長。`);
  const stopped = (error: unknown) => {
    if (timeout.aborted) return timedOut();
    if (options.signal?.aborted) return options.signal.reason ?? error;
    return error;
  };

  let response: Response;
  for (let hop = 0; ; hop++) {
    try {
      response = await request(current, { redirect: 'manual', signal, headers: { accept: 'video/*, image/*, application/octet-stream;q=0.5' } });
    } catch (error) {
      if (signal.aborted) throw stopped(error);
      throw fail('URL_UNREACHABLE', `Could not connect to ${urlHost(current)}. Check the link and this computer's network.`,
        `連不上 ${urlHost(current)}。請確認連結與這台電腦的網路。`);
    }
    if (response.status < 300 || response.status >= 400 || response.status === 304) break;
    await response.body?.cancel().catch(() => undefined);
    const location = response.headers.get('location');
    if (!location) throw fail('URL_HTTP_ERROR', `${urlHost(current)} answered HTTP ${response.status} without a location.`, `連結回傳 HTTP ${response.status}。`, { http_status: response.status });
    if (hop >= limits.maxRedirects) {
      throw fail('URL_TOO_MANY_REDIRECTS', `The link redirected more than ${limits.maxRedirects} times. Use the final download link.`,
        `連結轉址超過 ${limits.maxRedirects} 次。請改用最終的下載連結。`);
    }
    let next: URL;
    try { next = new URL(location, current); } catch { throw fail('URL_NOT_ALLOWED', 'The link redirected to an invalid address.', '連結轉址到無效的位址。'); }
    const problem = urlProblem(next);
    if (problem) throw fail('URL_NOT_ALLOWED', `The link redirected to an address that is not allowed: ${problem}.`, '連結轉址到不允許的位址（只接受 http／https，且不能帶帳號密碼）。');
    current = next;
  }

  if (!response.ok || response.status === 204 || response.status === 206 || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    throw fail('URL_HTTP_ERROR', `${urlHost(current)} answered HTTP ${response.status}. Check that the link opens the file without signing in.`,
      `下載連結回傳 HTTP ${response.status}。請確認連結不需要登入就能下載檔案。`, { http_status: response.status });
  }
  const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  // video/* and image/* pass here; octet-stream (or no type at all) passes only when the magic number matches below.
  if (contentType && !/^(video|image)\//.test(contentType) && contentType !== 'application/octet-stream' && contentType !== 'binary/octet-stream') {
    await response.body.cancel().catch(() => undefined);
    throw notMedia(contentType, urlHost(current));
  }
  const declared = response.headers.get('content-length');
  const total = declared !== null && /^\d+$/.test(declared) ? Number(declared) : null;
  if (total !== null && total > limit) { await response.body.cancel().catch(() => undefined); throw tooLarge(total, limit, hubLimited); }

  const path = join(options.tempDir ?? tmpdir(), `${URL_TEMP_PREFIX}${randomBytes(12).toString('hex')}`);
  const file = await open(path, 'wx', 0o600);
  const hash = createHash('sha256');
  const reader = response.body.getReader();
  let received = 0;
  let head = Buffer.alloc(0);
  let type: DetectedType | undefined;
  let closed = false;
  const sniff = () => {
    type = detectType(head);
    if (!type) {
      // A page or an API error sent as octet-stream (or without a type) still gets the clearer message.
      const start = head.toString('latin1').trimStart()[0];
      throw start === '<' ? notMedia('text/html', urlHost(current)) : start === '{' || start === '[' ? notMedia('application/json', urlHost(current)) : unsupported(accepted);
    }
    if (!accepted.includes(type.mime)) throw unsupported(accepted);
  };
  try {
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try { chunk = await reader.read(); }
      catch (error) {
        if (signal.aborted) throw stopped(error);
        throw fail('URL_DOWNLOAD_FAILED', `The download from ${urlHost(current)} broke off. Retry media_upload with the same url.`, '下載中斷了。請 Agent 用同一個連結重試。');
      }
      if (chunk.done) break;
      const bytes = chunk.value;
      received += bytes.length;
      if (received > limit) throw tooLarge(received, limit, hubLimited);
      if (!type && head.length < 64) {
        head = Buffer.concat([head, Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, 64 - head.length))]);
        if (head.length >= 64) sniff();
      }
      hash.update(bytes);
      for (let offset = 0; offset < bytes.length;) offset += (await file.write(bytes, offset, bytes.length - offset)).bytesWritten;
      options.onProgress?.(received, total);
    }
    if (received === 0) throw notMedia(contentType || 'an empty body', urlHost(current));
    if (!type) sniff();
    if (total !== null && received !== total) {
      throw fail('URL_DOWNLOAD_FAILED', `The download from ${urlHost(current)} ended early (${received} of ${total} bytes). Retry media_upload with the same url.`, '下載沒有完整結束。請 Agent 用同一個連結重試。');
    }
    await file.sync().catch(() => undefined);
    await file.close();
    closed = true;
    const info = await lstat(path);
    return { path, bytes: received, sha256: hash.digest('hex'), mtimeMs: info.mtimeMs, type: type!, host: urlHost(current),
      filename: downloadFilename(current, response.headers.get('content-disposition'), type!) };
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (!closed) await file.close().catch(() => undefined);
    await rm(path, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** Remove this module's temp files older than 24 hours (left behind by a relay that was killed). Never throws. */
export async function pruneStaleDownloads(dir = tmpdir(), now = Date.now(), maxAgeMs = STALE_DOWNLOAD_MS) {
  const removed: string[] = [];
  let names: string[];
  try { names = await readdir(dir); } catch { return removed; }
  for (const name of names) {
    if (!name.startsWith(URL_TEMP_PREFIX)) continue;
    const path = join(dir, name);
    try {
      const info = await lstat(path);
      if (info.isFile() && now - info.mtimeMs > maxAgeMs) { await rm(path, { force: true }); removed.push(path); }
    } catch { /* gone already */ }
  }
  return removed;
}
