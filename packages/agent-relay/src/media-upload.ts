import { rm, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { driveUpload, type RunOutcome, type RunPhase } from './continue-upload.ts';
import { ToolError, toolError, toolResult, type ToolResult } from './errors.ts';
import { hashFile } from './hash.ts';
import { toolErrorFromHub, type HubApi, type UploadConfig, type UploadMedia, type UploadSessionView } from './hub-api.ts';
import type { HandoffClient } from './handoff.ts';
import type { RpcMessage } from './jsonrpc.ts';
import { detectFileType } from './media-type.ts';
import { resolveMediaPath, type PathPolicy, type ResolvedPath } from './paths.ts';
import { BACKGROUND_RETRY_MS, FOREGROUND_RETRY_MS, sleep, type UploadTuning } from './uploader.ts';
import { defaultUrlLimits, downloadUrl, pruneStaleDownloads, urlHost, urlProblem, type DownloadedFile, type UrlLimits } from './url-download.ts';

/** §7.2.5 input schema, enforced locally (additionalProperties: false). The direct form's fields go to the hub instead (relay.ts). */
export const RELAY_FIELDS = ['path', 'url', 'title', 'wait_seconds'] as const;
const FIELDS = RELAY_FIELDS;
export const DEFAULT_WAIT_SECONDS = 45;
export const MAX_WAIT_SECONDS = 50;
const ASSUMED_RATE = 2_000_000;
/** setTimeout fires at once beyond 2^31-1 ms; a longer wait is capped here (about 24 days). */
const MAX_TIMER_MS = 2_000_000_000;
const HANDOFF_RECHECK_MS = 10_000;

export interface MediaUploadOutput {
  media_id: string; status: 'ready' | 'processing' | 'uploading'; filename: string; kind: 'video' | 'image'; mime: string; bytes: number;
  sha256: string; uploaded_bytes: number; eta_seconds: number; continues_in_background: boolean;
  duration_ms: number | null; width: number | null; height: number | null; deduplicated: boolean; web_url: null;
}

/** media_upload {url} while the relay is still downloading (E52): no media_id yet; calling again with the same url joins it. */
export interface MediaDownloadingOutput {
  media_id: null; status: 'downloading'; source_host: string; downloaded_bytes: number; bytes: number | null; eta_seconds: number | null;
  continues_in_background: false;
}

export interface MediaUploadEnvironment {
  api: HubApi;
  policy?: PathPolicy;
  /** The resident laptop App; absent or unreachable means this process keeps uploading itself. */
  handoff?: HandoffClient;
  tuning?: Partial<UploadTuning>;
  pollMs?: number;
  /** While only watching an upload the App took, ask the App again after this long without new bytes (default 10 s, MCP-2). */
  handoffRecheckMs?: number;
  /** Wall clock in ms (the wait_seconds deadline). */
  now?: () => number;
  /** Called with every upload that outlives its tool call, so the process stays up until it settles. */
  onBackground?: (work: Promise<unknown>) => void;
  log?: (line: string) => void;
  /** media_upload {url}: download limits (default 4 GiB, 30 minutes, 5 redirects), temp directory and fetch (test seams). */
  urlLimits?: Partial<UrlLimits>;
  tempDir?: string;
  fetch?: typeof fetch;
}

export interface CallContext { progressToken?: string | number; notify(message: RpcMessage): void }

function invalid(message: string, issues: Record<string, unknown>[]) {
  return new ToolError('INVALID_ARGUMENTS', message, undefined, issues);
}

export function parseMediaUploadArgs(args: unknown) {
  const value = args === undefined ? {} : args;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('media_upload takes an object: {"path": "/absolute/path/video.mp4"}.', [{ path: '', code: 'invalid_type' }]);
  const input = value as Record<string, unknown>;
  const unknown = Object.keys(input).filter(key => !(FIELDS as readonly string[]).includes(key));
  if (unknown.length) {
    throw invalid(`media_upload has an unknown field '${unknown[0]}'. Allowed: ${FIELDS.join(', ')}.`,
      unknown.map(path => ({ path, code: 'unrecognized_keys', allowed: [...FIELDS] })));
  }
  const { path, url, title, wait_seconds } = input;
  if (path !== undefined && url !== undefined) throw invalid('Send either path (a file on this computer) or url (an http(s) link), not both.', [{ path: 'url', code: 'not_allowed' }]);
  let link: URL | undefined;
  if (url !== undefined) {
    if (typeof url !== 'string' || url.length > 4096) throw invalid('url must be an http:// or https:// link to the video or image.', [{ path: 'url', code: 'invalid_type' }]);
    try { link = new URL(url); } catch { throw invalid('url must be an http:// or https:// link to the video or image.', [{ path: 'url', code: 'invalid_format' }]); }
    const problem = urlProblem(link);
    if (problem) throw invalid(`url is not allowed: ${problem}.`, [{ path: 'url', code: 'invalid_format' }]);
  } else if (typeof path !== 'string' || path.length < 2 || path.length > 4096) {
    throw invalid('path is required: the absolute path (or ~/…) of the video or image. Or send url: an http(s) link the relay downloads.', [{ path: 'path', code: 'invalid_type' }]);
  }
  if (title !== undefined && (typeof title !== 'string' || title.length < 1 || title.length > 200)) throw invalid('title must be 1 to 200 characters.', [{ path: 'title', code: 'invalid_string' }]);
  if (wait_seconds !== undefined && (typeof wait_seconds !== 'number' || !Number.isInteger(wait_seconds) || wait_seconds < 0 || wait_seconds > MAX_WAIT_SECONDS)) {
    throw invalid(`wait_seconds must be an integer from 0 to ${MAX_WAIT_SECONDS}.`, [{ path: 'wait_seconds', code: 'too_big' }]);
  }
  return { path: path as string | undefined, url: link, title: title as string | undefined, wait_seconds: (wait_seconds as number | undefined) ?? DEFAULT_WAIT_SECONDS };
}

function safeFilename(path: string) {
  let name = basename(path).replace(/[\p{Cc}\p{Cf}\\/]/gu, '_') || 'media';
  while (Buffer.byteLength(name) > 255) name = name.slice(0, -1);
  return name;
}

interface Run {
  uploadId: string; path: string; promise: Promise<RunOutcome>; phase: RunPhase; uploadedBytes: number; sentBytes: number;
  /** Resolves once the run has left `runs` (never rejects). */
  settled: Promise<void>;
  startedAt: number; controller: AbortController; background: boolean; listeners: Set<(uploaded: number) => void>;
}

/** One link being downloaded (E52). Calls with the same url join it; its temp file is removed once nothing uses it. */
interface UrlJob {
  key: string; host: string; startedAt: number; received: number; total: number | null; controller: AbortController;
  download: Promise<DownloadedFile>; file?: DownloadedFile; failed: boolean;
  /** The temp file's removal, once it started. */
  removal?: Promise<void>;
  /** Calls currently waiting on or uploading from the file. */
  users: number;
  /** The upload this job started by itself when the download finished while no call was waiting. */
  started?: Promise<unknown>;
  listeners: Set<(received: number, total: number | null) => void>;
}

/** What uploadFile needs besides the resolved file. */
interface UploadRequest {
  title?: string; deadline: number; call: CallContext;
  /** URL form: the hub file name from the link, the SHA-256 computed while downloading, no hand-off (the App cannot delete the temp file). */
  filename?: string; sha256?: string; handoff?: boolean;
  /** Added to every progress value (the URL form reports the download first, so the total is twice the size). */
  progressBase?: number;
}

/** The relay's local media_upload (§6.3): validate, resolve, sniff, hash, create or resume, upload, wait, hand off. */
export function createMediaUploadHandler(env: MediaUploadEnvironment) {
  const now = env.now ?? Date.now;
  const runs = new Map<string, Run>();
  // Uploads this process handed to the App. Only a hint to ask the App first (even before any chunk arrived); never proof that
  // the App is still uploading: it may have quit, restarted for an update or given up since (MCP-2).
  const handedOff = new Set<string>();
  const hashes = new Map<string, string>();
  let config: UploadConfig | undefined;

  /** `work`'s value, or undefined at the deadline. The timer is cleared either way, so a failure leaves nothing waiting. */
  async function untilDeadline<T>(work: Promise<T>, deadline: number): Promise<T | undefined> {
    const stop = new AbortController();
    try {
      return await Promise.race([work, sleep(Math.max(0, deadline - now()), stop.signal).then(() => undefined, () => undefined)]);
    } finally { stop.abort(); }
  }

  async function uploadConfig() {
    config ??= await env.api.config();
    return config;
  }

  async function sha256Of(resolved: ResolvedPath) {
    const key = `${resolved.real}\0${resolved.stat.size}\0${resolved.stat.mtimeMs}`;
    let value = hashes.get(key);
    if (!value) { value = await hashFile(resolved.real, { size: resolved.stat.size, mtimeMs: resolved.stat.mtimeMs }); hashes.set(key, value); }
    return value;
  }

  function startRun(session: UploadSessionView, resolved: ResolvedPath, sha256: string) {
    const id = String(session.upload_id);
    const controller = new AbortController();
    const run: Run = { uploadId: id, path: resolved.real, phase: 'uploading', uploadedBytes: session.bytes_received ?? 0, sentBytes: 0, startedAt: now(), controller,
      background: false, listeners: new Set(), promise: undefined as unknown as Promise<RunOutcome>, settled: undefined as unknown as Promise<void> };
    const tuning: Partial<UploadTuning> = { ...env.tuning, retryDelaysMs: () => run.background ? BACKGROUND_RETRY_MS : (env.tuning?.retryDelaysMs?.() ?? FOREGROUND_RETRY_MS) };
    // A run that gave up after its call returned has no one to tell but the hub, which fails the media and alerts the owner (MCP-3).
    run.promise = driveUpload({ api: env.api, session, signal: controller.signal, tuning, pollMs: env.pollMs, abortOnGiveUp: () => run.background,
      target: { uploadId: id, path: resolved.real, bytes: resolved.stat.size, mtimeMs: resolved.stat.mtimeMs, sha256 },
      onPhase: phase => { run.phase = phase; },
      onProgress: progress => {
        run.uploadedBytes = progress.uploadedBytes;
        run.sentBytes = progress.sentBytes;
        for (const listener of run.listeners) listener(progress.uploadedBytes);
      } });
    run.settled = run.promise.then(outcome => { if (outcome.status === 'processing') run.phase = 'processing'; }, () => undefined)
      .finally(() => { if (runs.get(id) === run) runs.delete(id); releaseAll(); });
    runs.set(id, run);
    return run;
  }

  function eta(bytes: number, uploaded: number, rate: number | undefined) {
    const processing = Math.ceil(bytes / 200_000_000) + 2;
    const remaining = Math.max(0, bytes - uploaded);
    return Math.ceil(remaining / (rate && rate > 0 ? rate : ASSUMED_RATE)) + processing;
  }

  function readyOutput(media: UploadMedia | null | undefined, fallback: { media_id: string; filename: string; mime: string; bytes: number; sha256: string },
    deduplicated: boolean): MediaUploadOutput {
    const mime = media?.mime ?? fallback.mime;
    return { media_id: media?.media_id ?? fallback.media_id, status: 'ready', filename: fallback.filename, kind: mime.startsWith('video/') ? 'video' : 'image',
      mime, bytes: fallback.bytes, sha256: fallback.sha256, uploaded_bytes: fallback.bytes, eta_seconds: 0, continues_in_background: false,
      duration_ms: media?.duration_ms ?? null, width: media?.width ?? null, height: media?.height ?? null, deduplicated, web_url: null };
  }

  /** Upload one resolved file: sniff, hash, create or resume, upload, wait until the deadline, hand off. */
  async function uploadFile(resolved: ResolvedPath, request: UploadRequest): Promise<ToolResult> {
    const { deadline, call } = request;
    const type = await detectFileType(resolved.real);
    const settings = await uploadConfig();
    if (!type || !settings.accepted_mime.includes(type.mime)) {
      throw new ToolError('UPLOAD_TYPE_UNSUPPORTED', 'Only mp4, mov, webm, jpeg, png, webp and gif files can be uploaded (detected from the file content).',
        { accepted_mime: settings.accepted_mime, owner_message: '只支援 mp4、mov、webm、jpeg、png、webp、gif（依檔案內容判斷，不看副檔名）。' });
    }
    const bytes = resolved.stat.size;
    if (bytes < 1 || bytes > settings.max_upload_bytes) {
      throw new ToolError('UPLOAD_TOO_LARGE', `The file is ${bytes} bytes; this hub accepts 1 to ${settings.max_upload_bytes}.`,
        { max_upload_bytes: settings.max_upload_bytes, owner_message: `這個檔案超過中樞的上傳上限（${Math.floor(settings.max_upload_bytes / 1024 ** 3 * 10) / 10} GB）。` });
    }
    const sha256 = request.sha256 ?? await sha256Of(resolved);
    const filename = request.filename ?? safeFilename(resolved.lexical);
    const fallback = { filename, mime: type.mime, bytes, sha256 };
    const session = await env.api.create({ filename, bytes, sha256, mime: type.mime, ...(request.title !== undefined && { title: request.title }) });
    if (session.status === 'ready') return toolResult({ ...readyOutput(session.media, { ...fallback, media_id: session.media_id }, session.deduplicated === true) });
    if (session.status === 'failed') throw new ToolError(session.error?.code ?? 'MEDIA_FAILED', session.error?.message ?? 'The upload failed on the hub.');
    const id = String(session.upload_id);
    const base = { media_id: session.media_id, filename, kind: type.kind, mime: type.mime, bytes, sha256, duration_ms: null, width: null, height: null,
      deduplicated: false, web_url: null };

    // Progress notifications every 5 % while this call is open (§6.3 step 7).
    let step = -1;
    const progressBase = request.progressBase ?? 0;
    const progress = (uploaded: number) => {
      if (call.progressToken === undefined) return;
      const next = Math.floor(uploaded / bytes * 20);
      if (next <= step) return;
      step = next;
      call.notify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: call.progressToken, progress: progressBase + uploaded,
        total: progressBase + bytes, message: `Uploading ${filename}: ${Math.floor(uploaded / bytes * 100)}%` } });
    };

    const message = { type: 'handoff' as const, upload_id: id, path: resolved.real, sha256, bytes, mtime_ms: resolved.stat.mtimeMs };
    // Asks the App whether it is uploading this session. It says yes without a second upload while its run is alive, and starts
    // the run again when it stopped (§6.3 step 9). No, or no App listening: this process uploads the rest itself.
    const appUploads = async () => {
      if (!env.handoff || request.handoff === false) return false;
      const yes = await env.handoff.handoff(message);
      if (yes) handedOff.add(id); else handedOff.delete(id);
      return yes;
    };

    // A resumed upload may already be running in the App; ask it every time (never trust an earlier answer) so the two do
    // not race and nothing is left waiting for an App that is gone (§6.3 step 9, MCP-2).
    let run = runs.get(id);
    // Without a hand-off there is no await between this check and startRun, so two calls for one file never start two runs.
    const askApp = !run && request.handoff !== false && session.status === 'receiving' && (session.received.length > 0 || handedOff.has(id));
    if (!run && !(askApp && await appUploads())) run = startRun(session, resolved, sha256);

    if (!run) {
      // The App is uploading: watch the hub until the deadline. When no bytes arrive for a while, ask the App again and take
      // the upload over if it no longer has it.
      let last = session;
      let lastAt = now();
      let rate: number | undefined;
      let movedAt = now();
      while (now() < deadline && !run) {
        await sleep(Math.min(env.pollMs ?? 1000, Math.max(0, deadline - now())));
        const current = await env.api.status(id);
        const elapsed = (now() - lastAt) / 1000;
        if (elapsed > 0 && current.bytes_received !== undefined && last.bytes_received !== undefined) rate = (current.bytes_received - last.bytes_received) / elapsed || rate;
        if ((current.bytes_received ?? 0) !== (last.bytes_received ?? 0) || current.status !== last.status) movedAt = now();
        last = current;
        lastAt = now();
        progress(current.bytes_received ?? 0);
        if (current.status === 'ready') { handedOff.delete(id); return toolResult({ ...readyOutput(current.media, { ...fallback, media_id: current.media_id }, false) }); }
        if (current.status === 'failed') { handedOff.delete(id); throw new ToolError(current.error?.code ?? 'MEDIA_FAILED', current.error?.message ?? 'The upload failed on the hub.'); }
        if (current.status === 'receiving' && now() - movedAt >= (env.handoffRecheckMs ?? HANDOFF_RECHECK_MS)) {
          movedAt = now();
          if (!(await appUploads())) run = startRun(current, resolved, sha256);
        }
      }
      if (!run) {
        const processing = last.status === 'assembling' || last.status === 'processing';
        return toolResult({ ...base, status: processing ? 'processing' : 'uploading', uploaded_bytes: last.bytes_received ?? 0,
          eta_seconds: eta(bytes, last.bytes_received ?? 0, rate), continues_in_background: true } satisfies MediaUploadOutput,
        'The SmartSell app continues this upload in the background. Tell the owner to keep this computer awake. post_schedule accepts this media_id now.');
      }
    }

    const active = run;
    active.listeners.add(progress);
    progress(active.uploadedBytes);
    let outcome: RunOutcome | undefined;
    try {
      outcome = await untilDeadline(active.promise, deadline);
    } finally { active.listeners.delete(progress); }
    if (outcome?.status === 'ready') return toolResult({ ...readyOutput(outcome.session?.media, { ...fallback, media_id: session.media_id }, false) });
    if (outcome?.status === 'failed') throw new ToolError(outcome.error ?? 'MEDIA_FAILED', outcome.message ?? 'The upload failed.');

    // Deadline: hand the rest to the resident App when there is one, otherwise keep uploading in this process.
    let handed = false;
    if (active.phase === 'uploading' && env.handoff && request.handoff !== false) {
      handed = await appUploads();
      if (handed) {
        // The App has it now; a call that arrives before this run has unwound must ask the App, not join a stopped run.
        if (runs.get(id) === active) runs.delete(id);
        active.controller.abort(new Error('handed off to the SmartSell app'));
      }
    }
    active.background = true;
    if (!handed) env.onBackground?.(active.promise.catch(error => env.log?.(`SmartSell relay: background upload stopped: ${(error as Error).message}`)));
    const processing = active.phase === 'processing';
    const rate = active.sentBytes > 0 ? active.sentBytes / Math.max(0.001, (now() - active.startedAt) / 1000) : undefined;
    const output: MediaUploadOutput = { ...base, status: processing ? 'processing' : 'uploading', uploaded_bytes: processing ? bytes : active.uploadedBytes,
      eta_seconds: eta(bytes, processing ? bytes : active.uploadedBytes, rate), continues_in_background: handed || processing };
    const note = processing ? 'All bytes reached the hub; it is still processing. post_schedule accepts this media_id now.'
      : handed ? 'The SmartSell app continues this upload in the background. Tell the owner to keep this computer awake. post_schedule accepts this media_id now.'
        : 'The upload continues only while this conversation stays open. Tell the owner not to close it and to keep the computer awake until it finishes. post_schedule accepts this media_id now.';
    return toolResult({ ...output }, note);
  }

  // ---------- media_upload {url} (E52) ----------

  const urlJobs = new Map<string, UrlJob>();
  const removals = new Set<Promise<void>>();
  const urlLimits: UrlLimits = { ...defaultUrlLimits(), ...env.urlLimits };
  let pruned: Promise<unknown> | undefined;

  /** The temp file is removed once the download failed, or no call uses it and no upload run reads it any more. */
  function release(job: UrlJob): Promise<void> {
    if (job.removal) return job.removal;
    if (job.users > 0 || job.started) return Promise.resolve();
    if (!job.failed && !job.file) return Promise.resolve();
    if (job.file && [...runs.values()].some(run => run.path === job.file!.path)) return Promise.resolve();
    if (urlJobs.get(job.key) === job) urlJobs.delete(job.key);
    if (!job.file) return Promise.resolve();
    const path = job.file.path;
    job.file = undefined;
    const removal = rm(path, { force: true }).catch(() => undefined);
    job.removal = removal;
    removals.add(removal);
    void removal.finally(() => removals.delete(removal));
    return removal;
  }
  const releaseAll = () => { for (const job of [...urlJobs.values()]) void release(job); };

  function startDownload(url: URL, title: string | undefined, settings: UploadConfig): UrlJob {
    const key = url.href;
    const controller = new AbortController();
    const job: UrlJob = { key, host: urlHost(url), startedAt: now(), received: 0, total: null, controller, failed: false, users: 0, listeners: new Set(),
      download: undefined as unknown as Promise<DownloadedFile> };
    job.download = downloadUrl({ url, limits: urlLimits, hubMaxBytes: settings.max_upload_bytes, accepted: settings.accepted_mime, tempDir: env.tempDir,
      fetch: env.fetch, signal: controller.signal, onProgress: (received, total) => {
        job.received = received;
        job.total = total;
        for (const listener of job.listeners) listener(received, total);
      } });
    job.download.then(file => {
      job.file = file;
      // Nobody is waiting: start the upload now, so a later call finds it under way (and the temp file is removed when it ends).
      if (job.users === 0) {
        job.started = uploadFromJob(job, { title, deadline: now(), call: { notify: () => undefined } })
          .then(result => { if (result.isError) env.log?.(`SmartSell relay: upload of a downloaded link failed: ${result.content[0]?.text ?? ''}`); },
            error => env.log?.(`SmartSell relay: upload of a downloaded link failed: ${(error as Error).message}`))
          .finally(() => { job.started = undefined; release(job); });
        env.onBackground?.(job.started);
      }
    }, () => { job.failed = true; if (urlJobs.get(key) === job) urlJobs.delete(key); });
    urlJobs.set(key, job);
    return job;
  }

  async function uploadFromJob(job: UrlJob, request: UploadRequest) {
    const file = job.file!;
    job.users++;
    let ready = false;
    try {
      const info = await stat(file.path);
      const result = await uploadFile({ lexical: file.path, real: file.path, stat: info }, { ...request, filename: file.filename, sha256: file.sha256, handoff: false,
        progressBase: file.bytes });
      ready = result.structuredContent.status === 'ready';
      return result;
    } finally {
      job.users--;
      // Ready: the run is over, so the temp file goes before this call answers.
      if (ready) await Promise.all([...runs.values()].filter(run => run.path === file.path).map(run => run.settled));
      await release(job);
    }
  }

  async function handleUrl(url: URL, title: string | undefined, deadline: number, outer: CallContext): Promise<ToolResult> {
    pruned ??= pruneStaleDownloads(env.tempDir).catch(() => undefined);
    // MCP progress must increase: the download reports 0..size, then the upload size..2×size; drop anything not above the last.
    let last = -1;
    const call: CallContext = { progressToken: outer.progressToken, notify: message => {
      const value = message.method === 'notifications/progress' ? (message.params as { progress?: number } | undefined)?.progress : undefined;
      if (value !== undefined) { if (value <= last) return; last = value; }
      outer.notify(message);
    } };
    const settings = await uploadConfig();
    let job = urlJobs.get(url.href);
    if (!job) job = startDownload(url, title, settings);
    job.users++;
    let step = -1;
    const progress = (received: number, total: number | null) => {
      if (call.progressToken === undefined) return;
      const next = total ? Math.floor(received / total * 20) : Math.floor(received / (8 * 1024 * 1024));
      if (next <= step) return;
      step = next;
      call.notify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: call.progressToken, progress: received,
        ...(total && { total: total * 2 }), message: `Downloading from ${job!.host}: ${total ? `${Math.floor(received / total * 100)}%` : `${Math.floor(received / 1024 ** 2)} MB`}` } });
    };
    job.listeners.add(progress);
    try {
      progress(job.received, job.total);
      // A failed download rejects here and becomes this call's tool error.
      const file = await untilDeadline(job.download, deadline);
      if (!file) {
        env.onBackground?.(job.download.catch(() => undefined));
        const elapsed = Math.max(0.001, (now() - job.startedAt) / 1000);
        const rate = job.received / elapsed;
        const output: MediaDownloadingOutput = { media_id: null, status: 'downloading', source_host: job.host, downloaded_bytes: job.received, bytes: job.total,
          eta_seconds: job.total && rate > 0 ? Math.ceil((job.total - job.received) / rate) + eta(job.total, 0, undefined) : null, continues_in_background: false };
        return toolResult({ ...output }, 'The relay is still downloading this link on this computer, so there is no media_id yet. Call media_upload again with the same url to keep waiting: it joins this download (nothing is downloaded twice) and uploads it when the download is done. Tell the owner to keep this conversation open.');
      }
      // When the job already started the upload by itself, this call joins its run (create answers with the same session).
      return await uploadFromJob(job, { title, deadline, call });
    } finally {
      job.listeners.delete(progress);
      job.users--;
      await release(job);
    }
  }

  /** `waitMs` replaces wait_seconds for callers without an MCP tool timeout (the `smartsell` CLI waits until the media is ready). */
  async function handle(args: unknown, call: CallContext, options: { waitMs?: number } = {}): Promise<ToolResult> {
    try {
      const input = parseMediaUploadArgs(args);
      const deadline = now() + Math.min(options.waitMs ?? input.wait_seconds * 1000, MAX_TIMER_MS);
      if (input.url) return await handleUrl(input.url, input.title, deadline, call);
      const resolved = await resolveMediaPath(input.path!, env.policy);
      return await uploadFile(resolved, { title: input.title, deadline, call });
    } catch (error) {
      return toolError(toolErrorFromHub(error));
    }
  }

  /** Stop downloads nobody waits for and remove their temp files (the relay is exiting). Uploads clean up as they end. */
  function dispose() {
    for (const job of [...urlJobs.values()]) {
      if (!job.file) job.controller.abort(new Error('relay stopped'));
      void release(job);
    }
  }

  return { handle, runs, urlJobs, dispose, idle: async () => {
    for (;;) {
      const pending = [...[...runs.values()].map(run => run.settled), ...removals,
        ...[...urlJobs.values()].flatMap(job => job.started ? [job.started] : job.file || job.failed ? [] : [job.download])];
      if (!pending.length) return;
      await Promise.allSettled(pending);
    }
  } };
}
