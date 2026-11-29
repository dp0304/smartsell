// The Worker's end of comment tasks (phase1-design E56). It asks the hub for one task at a time, only when posting does
// not need the machine: a channel with a post being prepared, published or due soon is reported busy, and a run stops
// starting new replies as soon as its channel becomes busy. The task runs in the channel's own Chrome (its profile lease,
// waited for at most a few seconds, never held against a post).
//
// Replying, in order: the hub answers `reply_clicking` with go → this Worker writes "clicking" to disk (fsync) → one click
// → the outcome goes into a local outbox before it is reported. After a crash, a reply found "clicking" on disk is reported
// unknown (never sent again); the hub does the same for a run whose lease runs out.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CommentStopCode, CommentTaskEnvelope, CommentsReport, DriverProvider, ReadCommentsPayload, SendReplyPayload } from './contracts.ts';
import { writeAtomic, isLocalFinal, isPreRun, type LocalJob } from './job-store.ts';
import { HubError, type HubApi } from './protocol.ts';
import { ProfileError, type ProfileLease, type Profiles } from './profiles.ts';
import type { Timers } from './clock.ts';
import type { SelectorTable } from '../drivers/selectors.ts';
import { withCommentSelectors } from '../drivers/comments-selectors.ts';
import { XCommentsDriver } from '../drivers/comments-x.ts';
import { TikTokCommentsDriver } from '../drivers/comments-tiktok.ts';
import { DriverAbort, type DriverContext } from '../drivers/types.ts';
import { channelLabel } from '../drivers/messages.ts';
import { stopMessage, type CommentsDriver, type ReplyResult } from '../drivers/comments-types.ts';

/** Posting needs the machine from this long before a post's time (plus the prepare lead) until the post is over. */
const POST_BUSY_LEAD_MS = 10 * 60_000;
const PROFILE_WAIT_MS = 8_000;

interface LocalState {
  /** A reply the hub said go for; set before the click, cleared once its outcome is in the outbox. */
  clicking: { task_id: string; lease: number; reply_id: string; at: string } | null;
  outbox: CommentsReport[];
}

export interface CommentsAgentOptions {
  dataDir: string;
  hub: Pick<HubApi, 'commentsNext' | 'commentsReport' | 'uploadCommentEvidence'>;
  profiles: Pick<Profiles, 'acquire'>;
  selectors(): SelectorTable;
  /** The Worker's publish and login-check jobs (job-store), to yield to posting. */
  jobs(): LocalJob[];
  emergencyStopped(): boolean;
  machineName: string;
  platformUrl(provider: 'x' | 'tiktok', path: string): string;
  time: Timers;
  prepareLeadMs?: number;
  blockerPollMs?: number;
  drivers?: CommentsDriver[];
  log?(message: string, detail?: object): void;
  /** Wait between polls when the hub gives no hint (test mode shortens it). */
  pollMs?: number;
  readyTimeoutMs?: number;
}

export class CommentsAgent {
  readonly #options: CommentsAgentOptions;
  readonly #drivers: Map<DriverProvider, CommentsDriver>;
  readonly #path: string;
  #state: LocalState;
  #abort = new AbortController();
  #running?: Promise<void>;
  /** The task in progress (tests and the App's status). */
  current: { task_id: string; kind: string } | null = null;

  constructor(options: CommentsAgentOptions) {
    this.#options = options;
    this.#drivers = new Map((options.drivers ?? [new XCommentsDriver(), new TikTokCommentsDriver()]).map(driver => [driver.provider, driver]));
    mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
    this.#path = join(options.dataDir, 'comments-state.json');
    this.#state = this.#load();
  }

  #load(): LocalState {
    try {
      if (existsSync(this.#path)) {
        const value = JSON.parse(readFileSync(this.#path, 'utf8')) as Partial<LocalState>;
        return { clicking: value.clicking ?? null, outbox: Array.isArray(value.outbox) ? value.outbox : [] };
      }
    } catch { /* a damaged file: start empty (the hub settles a lost run by its lease) */ }
    return { clicking: null, outbox: [] };
  }
  #save() { writeAtomic(this.#path, JSON.stringify(this.#state)); }
  #now() { return this.#options.time.now(); }
  #log(message: string, detail?: object) { this.#options.log?.(message, detail); }

  /** Pending reports (tests). */
  get outbox() { return [...this.#state.outbox]; }

  start() {
    if (this.#running || !this.#options.hub.commentsNext || !this.#options.hub.commentsReport) return;
    this.#recover();
    this.#abort = new AbortController();
    this.#running = this.#loop(this.#abort.signal).finally(() => { this.#running = undefined; });
  }

  async stop() {
    this.#abort.abort(new DriverAbort());
    await this.#running?.catch(() => {});
  }

  /** A reply left "clicking" by a crash: it may be on the platform, so it is reported unknown and never sent again. */
  #recover() {
    const clicking = this.#state.clicking;
    if (!clicking) return;
    this.#state.outbox.push({ task_id: clicking.task_id, lease: clicking.lease, event: 'reply_outcome', reply_id: clicking.reply_id, outcome: 'unknown',
      clicked: true, reason: 'worker_restarted', evidence_sha256: [] });
    this.#state.clicking = null;
    this.#save();
  }

  /** Channels whose post is being prepared or published now, or is due soon: comment work waits for them. */
  busyChannels(): string[] {
    const now = this.#now();
    const busy = new Set<string>();
    for (const job of this.#options.jobs()) {
      if (isLocalFinal(job.state)) continue;
      const channel = job.claimed.payload.channel.social_account_id;
      if (!isPreRun(job.state) || job.state === 'blocked') { busy.add(channel); continue; }
      const lead = this.#options.prepareLeadMs ?? job.claimed.prepare_lead_min * 60_000;
      if (now >= Date.parse(job.claimed.not_before) - lead - POST_BUSY_LEAD_MS) busy.add(channel);
    }
    return [...busy];
  }

  async #flush() {
    while (this.#state.outbox.length) {
      const report = this.#state.outbox[0];
      try { await this.#options.hub.commentsReport!(report); }
      catch (error) {
        // A refusal (unknown task, malformed) will never succeed: drop it. Network and server errors: retry later.
        if (error instanceof HubError && (error.kind === 'client' || error.kind === 'fence_lost')) this.#log('comment report refused', { event: report.event, error: error.message });
        else return false;
      }
      this.#state.outbox.shift();
      this.#save();
    }
    return true;
  }

  #enqueue(report: CommentsReport) { this.#state.outbox.push(report); this.#save(); }

  async #loop(signal: AbortSignal) {
    let failures = 0;
    while (!signal.aborted) {
      let wait: number;
      try { wait = await this.tick(signal); failures = 0; }
      catch (error) {
        if (signal.aborted) break;
        failures++;
        const status = error instanceof HubError ? error.status : null;
        // A hub from before comment tasks (no route): check back rarely.
        wait = status === 404 ? 10 * 60_000 : Math.min(60_000, 2000 * 2 ** Math.min(failures, 5));
        this.#log('comment poll failed', { error: error instanceof Error ? error.message : String(error) });
      }
      if (wait > 0) await this.#options.time.sleep(wait, signal).catch(() => {});
    }
  }

  /** One cycle: send pending reports, then (unless stopped) ask for a task and run it. Returns how long to wait. */
  async tick(signal: AbortSignal = this.#abort.signal): Promise<number> {
    if (!await this.#flush() || this.#options.emergencyStopped()) return this.#options.pollMs ?? 20_000;
    const reply = await this.#options.hub.commentsNext!({ busy_channel_ids: this.busyChannels(), providers: [...this.#drivers.keys()] });
    if (!reply.task) return this.#options.pollMs ?? reply.poll_ms;
    await this.#run(reply.task, signal);
    return 0;
  }

  /** Reports a crash-interrupted click before anything else (also called by start()). */
  recover() { this.#recover(); }

  // ---------- one task ----------

  #context(task: CommentTaskEnvelope, lease: ProfileLease, signal: AbortSignal): DriverContext {
    const payload = task.payload;
    const provider = payload.provider;
    return {
      page: lease.page, platformUrl: path => this.#options.platformUrl(provider, path), expectedIdentity: payload.channel.expected_identity, signal,
      evidence: async label => {
        const bytes = await lease.page.screenshot({ quality: 70, maxWidth: 1600 });
        const sha = createHash('sha256').update(bytes).digest('hex');
        // Evidence goes up before the report that names it; a failed upload never hides the outcome.
        await this.#options.hub.uploadCommentEvidence?.(task.task_id, task.lease, bytes, 'image/jpeg')
          .catch(error => this.#log('comment evidence upload failed', { label, error: String(error) }));
        return sha;
      },
      log: (step, detail) => this.#log(`${provider} ${step}`, { task_id: task.task_id, ...detail }),
      now: () => this.#now(), sleep: ms => this.#options.time.sleep(ms, signal),
      selectors: withCommentSelectors(this.#options.selectors()), mediaPaths: [], blockerPollMs: this.#options.blockerPollMs ?? 10_000, trace: [],
      readyTimeoutMs: this.#options.readyTimeoutMs,
      messages: { machine: this.#options.machineName, channel: channelLabel(provider, payload.channel.handle, payload.channel.display_name), deadline: '' },
    };
  }

  async #run(task: CommentTaskEnvelope, signal: AbortSignal) {
    this.current = { task_id: task.task_id, kind: task.kind };
    const driver = this.#drivers.get(task.payload.provider);
    const base = { task_id: task.task_id, lease: task.lease };
    try {
      if (!driver) { this.#enqueue({ ...base, event: 'stopped', code: 'driver_outdated', message: `這個 Worker 沒有 ${task.payload.provider} 的留言驅動。`, phase: 'before_click', evidence_sha256: [] }); return; }
      let lease: ProfileLease;
      try { lease = await this.#options.profiles.acquire(task.payload.channel.profile_key, AbortSignal.any([signal, AbortSignal.timeout(PROFILE_WAIT_MS)])); }
      catch (error) {
        if (signal.aborted) return;
        // The channel's Chrome is busy (posting) or cannot start: a read reports it; a reply run gives its replies back untouched.
        const code: CommentStopCode = error instanceof ProfileError && error.code === 'chrome_unavailable' ? 'chrome_unavailable' : 'profile_in_use';
        if (task.kind === 'read_comments') {
          this.#enqueue({ ...base, event: 'stopped', code, message: stopMessage(code, { machine: this.#options.machineName, channel: channelLabel(task.payload.provider, task.payload.channel.handle, task.payload.channel.display_name), deadline: '' }), phase: 'before_click', evidence_sha256: [] });
        } else {
          for (const item of (task.payload as SendReplyPayload).replies) this.#enqueue({ ...base, event: 'reply_outcome', reply_id: item.reply_id, outcome: 'skipped', clicked: false, evidence_sha256: [] });
          this.#enqueue({ ...base, event: 'done' });
        }
        return;
      }
      try {
        const ctx = this.#context(task, lease, signal);
        if (task.kind === 'read_comments') await this.#read(task, driver, ctx);
        else await this.#replies(task, driver, ctx, signal);
      } finally { lease.release(); }
    } catch (error) {
      if (!(error instanceof DriverAbort) && !signal.aborted) {
        this.#log('comment task failed', { task_id: task.task_id, error: error instanceof Error ? error.stack ?? error.message : String(error) });
        // Whatever was clicked is already "clicking" on disk and becomes unknown; a read just ends.
        if (this.#state.clicking?.task_id === task.task_id) this.#recover();
        this.#enqueue({ ...base, event: task.kind === 'read_comments' ? 'stopped' : 'done', ...(task.kind === 'read_comments'
          ? { code: 'platform_error', message: '讀取留言時發生未預期的錯誤。', phase: 'before_click', evidence_sha256: [] } : {}) } as CommentsReport);
      }
    } finally {
      this.current = null;
      await this.#flush().catch(() => false);
    }
  }

  async #read(task: CommentTaskEnvelope, driver: CommentsDriver, ctx: DriverContext) {
    const payload = task.payload as ReadCommentsPayload;
    const base = { task_id: task.task_id, lease: task.lease };
    const result = await driver.readComments(ctx, { post: payload.post, ourHandle: payload.channel.handle, max: payload.max_comments, maxScrolls: payload.max_scrolls });
    if (result.kind === 'stopped') {
      this.#enqueue({ ...base, event: 'stopped', code: result.code, message: result.message, phase: 'before_click', ...(result.url && { url: result.url }), evidence_sha256: result.evidence_sha256 });
      return;
    }
    this.#enqueue({ ...base, event: 'read_done', comments: result.comments, scrolls: result.scrolls, complete: result.complete, evidence_sha256: result.evidence_sha256 });
  }

  async #replies(task: CommentTaskEnvelope, driver: CommentsDriver, ctx: DriverContext, signal: AbortSignal) {
    const payload = task.payload as SendReplyPayload;
    const base = { task_id: task.task_id, lease: task.lease };
    const channel = payload.channel.social_account_id;
    const ours = payload.channel.handle ?? (payload.provider === 'x' ? payload.channel.expected_identity : null);
    let failures = 0;
    for (let index = 0; index < payload.replies.length; index++) {
      const item = payload.replies[index];
      const rest = payload.replies.slice(index);
      const skipRest = () => { for (const left of rest) this.#enqueue({ ...base, event: 'reply_outcome', reply_id: left.reply_id, outcome: 'skipped', clicked: false, evidence_sha256: [] }); };
      // Yield to posting (and to the owner's emergency stop) before every reply.
      if (signal.aborted || this.#options.emergencyStopped() || this.busyChannels().includes(channel)) { skipRest(); break; }
      if (!ours) {
        this.#enqueue({ ...base, event: 'stopped', code: 'identity_mismatch', message: stopMessage('identity_mismatch', ctx.messages), phase: 'before_click', reply_id: item.reply_id, evidence_sha256: [] });
        return;
      }
      let hubSaidNo = false;
      const result: ReplyResult = await driver.sendReply(ctx, { item, ourHandle: ours, onBeforeClick: async () => {
        await this.#flush();
        const answer = await this.#options.hub.commentsReport!({ ...base, event: 'reply_clicking', reply_id: item.reply_id });
        if (!answer.accepted || answer.go !== true) { hubSaidNo = true; return false; }
        this.#state.clicking = { ...base, reply_id: item.reply_id, at: new Date(this.#now()).toISOString() };
        this.#save();
        return true;
      } });
      const clicked = this.#state.clicking?.reply_id === item.reply_id;
      const outcome = (report: CommentsReport) => { this.#state.outbox.push(report); this.#state.clicking = null; this.#save(); };
      switch (result.kind) {
        case 'sent':
          failures = 0;
          outcome({ ...base, event: 'reply_outcome', reply_id: item.reply_id, outcome: 'sent', clicked: true, url: result.url, external_id: result.external_id, evidence_sha256: result.evidence_sha256 });
          break;
        case 'failed':
          failures++;
          outcome({ ...base, event: 'reply_outcome', reply_id: item.reply_id, outcome: 'failed', clicked: result.clicked || clicked, reason: result.reason, evidence_sha256: result.evidence_sha256 });
          break;
        case 'unknown':
          failures++;
          outcome({ ...base, event: 'reply_outcome', reply_id: item.reply_id, outcome: 'unknown', clicked: true, reason: result.reason, evidence_sha256: result.evidence_sha256 });
          break;
        case 'skipped':
          // The hub said no (setting withdrawn, cap reached, lease lost): nothing was clicked; the rest of the run stops too.
          outcome({ ...base, event: 'reply_outcome', reply_id: item.reply_id, outcome: 'skipped', clicked: false, evidence_sha256: [] });
          this.#log('reply run ended by the hub', { task_id: task.task_id, hub_said_no: hubSaidNo });
          for (const left of payload.replies.slice(index + 1)) this.#enqueue({ ...base, event: 'reply_outcome', reply_id: left.reply_id, outcome: 'skipped', clicked: false, evidence_sha256: [] });
          this.#enqueue({ ...base, event: 'done' });
          return;
        case 'stopped':
          // Fail-stop: a challenge, rate-limit or suspicious-activity screen ends the whole run; the hub pauses replying.
          outcome({ ...base, event: 'stopped', code: result.code, message: result.message, phase: result.phase === 'after_click' || clicked ? 'after_click' : 'before_click',
            reply_id: item.reply_id, ...(result.url && { url: result.url }), evidence_sha256: result.evidence_sha256 });
          return;
      }
      await this.#flush();
      if (failures >= payload.stop_after_failures) {
        this.#enqueue({ ...base, event: 'stopped', code: 'consecutive_failures', message: stopMessage('consecutive_failures', ctx.messages), phase: 'before_click', evidence_sha256: [] });
        return;
      }
    }
    this.#enqueue({ ...base, event: 'done' });
  }
}
