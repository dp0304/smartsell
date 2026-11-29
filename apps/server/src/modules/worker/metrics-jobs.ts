import { createHash } from 'node:crypto';
import {
  DRIVER_PROVIDERS, POST_METRIC_KEYS, PROVIDER_METRIC_KEYS, Problem,
  type BlockerCode, type Context, type Data, type MetricsSlot, type PostMetricKey, type ReadMetricsPayload, type Row,
} from '@smartsell/contracts';
import { activePause, deviceOnline, digest } from '../../../../../packages/domain/src/publishing/index.js';
import { ensureChannelSettings } from '../account/channel-settings.js';
import { baseJob, bindingOf, jobChannel } from './dispatch.js';
import { JOB, addEvent, bumpSyncGeneration, isTerminal, iso, jobs, liveJobs, locate, now, setJob, str, time } from './model.js';
import { requestRevoke } from './revoke.js';
import { externalIdFromUrl } from './sync.js';

/**
 * read_metrics jobs on the hub (design E55): when a published post's public counts are read, on which machine, and what a
 * reading stores. The Worker opens the post's own page in a SmartSell tab of the channel's browser (the same browser mode as
 * posting) and reports the counts; nothing here ever clicks anything on a platform.
 *
 * Rules: only posts SmartSell published (a platform_post written from a Worker job), only on the channel's bound machine,
 * only while the owner's per-channel switch is on (default on). Never while publishing is paused (workspace, brand, channel
 * or machine) or the machine is busy with a post; never more than METRICS_MAX_LOADS_PER_CHANNEL_HOUR page loads per channel
 * per hour; on demand at most once per post per 15 minutes. A sign-in, captcha or verification page ends the read with a
 * blocker and stops reads for the channel until the owner signs in again (a later verified login) — never retried around.
 */

export const SNAPSHOT = 'post_metrics_snapshot';
export const METRICS_SETTING = 'channel_metrics_setting';

/** After publishing: about 1 h, 24 h, 3 d and 7 d, each moved by a per-post jitter of up to ± `jitter_ms`. */
export const METRICS_SLOTS: readonly { slot: Exclude<MetricsSlot, 'on_demand'>; after_ms: number; jitter_ms: number }[] = [
  { slot: '1h', after_ms: 3_600_000, jitter_ms: 10 * 60_000 },
  { slot: '24h', after_ms: 24 * 3_600_000, jitter_ms: 2 * 3_600_000 },
  { slot: '3d', after_ms: 72 * 3_600_000, jitter_ms: 4 * 3_600_000 },
  { slot: '7d', after_ms: 168 * 3_600_000, jitter_ms: 6 * 3_600_000 },
];
/** The 7-day read is still made up to this long after it was due (machine off); after that the post is done. */
export const METRICS_LAST_SLOT_GRACE_MS = 3 * 86_400_000;
export const METRICS_JOB_WINDOW_MS = 30 * 60_000;
export const METRICS_REFRESH_MIN_MS = 15 * 60_000;
export const METRICS_MAX_LOADS_PER_CHANNEL_HOUR = 3;
/** A slot whose read missed (machine off) or could not read the page is tried once more, METRICS_RETRY_AFTER_MS later. */
export const METRICS_SLOT_ATTEMPTS = 2;
export const METRICS_RETRY_AFTER_MS = 30 * 60_000;
/** A post due on the machine within this time keeps metrics reads off it (prepare lead 30 min plus a margin). */
export const METRICS_POST_BUSY_LEAD_MS = 45 * 60_000;
/** Blockers that stop reads for the channel until the owner signs in again. */
export const METRICS_STOP_CODES: readonly BlockerCode[] = ['login_expired', 'captcha', 'two_factor', 'identity_mismatch', 'risk_prompt'];

const isDriverProvider = (provider: unknown): provider is 'x' | 'tiktok' => (DRIVER_PROVIDERS as readonly unknown[]).includes(provider);
const metricsJobs = (ctx: Context) => jobs(ctx).filter(job => job.kind === 'read_metrics');
const newestFirst = (a: Row, b: Row) => String(b.created_at).localeCompare(String(a.created_at)) || b.id.localeCompare(a.id);

// ---------- Owner switch ----------

/** The owner's per-channel switch (default on). */
export function metricsEnabled(ctx: Context, accountId: unknown): boolean {
  return ctx.list(METRICS_SETTING).find(row => row.social_account_id === accountId)?.enabled !== false;
}

/** Turns reads on or off for one channel; turning off withdraws a read that has not finished. Person only (caller checks). */
export function setMetricsEnabled(ctx: Context, accountId: string, enabled: boolean) {
  const row = ctx.list(METRICS_SETTING).find(item => item.social_account_id === accountId);
  const patch = { enabled, updated_by: ctx.actorId ?? null, changed_at: ctx.now };
  const saved = row ? ctx.update(METRICS_SETTING, row.id, patch) : ctx.create(METRICS_SETTING, { social_account_id: accountId, ...patch });
  if (!enabled) {
    for (const job of liveJobs(ctx, item => item.kind === 'read_metrics' && item.social_account_id === accountId)) {
      try { requestRevoke(ctx, job, 'cancelled'); } catch { /* a read has no click to protect; it ends on its own window */ }
    }
  }
  return saved;
}

// ---------- Which posts ----------

export interface MetricsPost { target: Row; platform: Row; account: Row; provider: 'x' | 'tiktok'; external_post_id: string; published_at: number; url: string | null }
export type Availability = { ok: true; post: MetricsPost } | { ok: false; code: 'not_published_by_smartsell' | 'no_driver' | 'post_unavailable'; message: string };

/** A post SmartSell published (its platform_post came from a Worker job), on a channel with a metrics driver. */
export function metricsPost(ctx: Context, targetId: string): Availability {
  const target = locate(ctx, 'publish_target', targetId);
  const account = locate(ctx, 'social_account', target?.social_account_id);
  if (!target || !account) return { ok: false, code: 'not_published_by_smartsell', message: 'This post is not a SmartSell post.' };
  if (!isDriverProvider(account.provider)) return { ok: false, code: 'no_driver', message: 'SmartSell reads metrics on X and TikTok only.' };
  const platform = ctx.list('platform_post').find(row => row.publish_target_id === target.id && ['system_verified', 'manual_confirmed'].includes(String(row.verification)));
  const url = str(platform?.permalink) ?? str(platform?.url) ?? null;
  const externalId = str(platform?.external_post_id) ?? externalIdFromUrl(url);
  if (!platform || !platform.worker_job_id || !externalId) {
    return { ok: false, code: 'not_published_by_smartsell', message: 'Metrics are read only for posts SmartSell published, once their URL is known.' };
  }
  if (metricsJobs(ctx).some(job => job.metrics_post_id === target.id && (job.failure as Data | undefined)?.code === 'post_unavailable')) {
    return { ok: false, code: 'post_unavailable', message: 'The post page says the post is no longer available, so SmartSell stopped reading it.' };
  }
  const published = time(platform.published_at ?? platform.created_at);
  return { ok: true, post: { target, platform, account, provider: account.provider, external_post_id: externalId, url,
    published_at: Number.isFinite(published) ? published : time(platform.created_at) } };
}

// ---------- Schedule ----------

/** Deterministic per-post jitter in [-1, 1): every pass and every restart agrees on the same time. */
export function jitterFraction(postId: string, slot: string): number {
  const hash = createHash('sha256').update(`${postId}:${slot}`).digest();
  return hash.readUInt32BE(0) / 0x1_0000_0000 * 2 - 1;
}
export function slotDueAt(publishedAt: number, postId: string, slot: typeof METRICS_SLOTS[number]): number {
  return publishedAt + slot.after_ms + Math.round(jitterFraction(postId, slot.slot) * slot.jitter_ms);
}

type SlotState = 'open' | 'live' | 'done' | 'wait';
/** Whether a slot still needs a read: done once read, blocked, unavailable or tried METRICS_SLOT_ATTEMPTS times. */
function slotState(slotJobs: Row[], at: number): SlotState {
  if (slotJobs.some(job => !isTerminal(job))) return 'live';
  if (slotJobs.some(job => job.status === 'succeeded')) return 'done';
  if (slotJobs.some(job => METRICS_STOP_CODES.includes((job.blocker as Data | null)?.code as BlockerCode))) return 'done';
  if (slotJobs.length >= METRICS_SLOT_ATTEMPTS) return 'done';
  const last = slotJobs.sort(newestFirst)[0];
  if (last && at - time(last.finished_at ?? last.updated_at) < METRICS_RETRY_AFTER_MS) return 'wait';
  return 'open';
}

/** The slot to read now: the latest one that is due (older ones a machine missed are skipped, not made up). */
export function dueSlot(ctx: Context, post: MetricsPost, at: number, postJobs = metricsJobs(ctx).filter(job => job.metrics_post_id === post.target.id)) {
  for (let index = METRICS_SLOTS.length - 1; index >= 0; index--) {
    const slot = METRICS_SLOTS[index];
    const due = slotDueAt(post.published_at, post.target.id, slot);
    if (at < due) continue;
    if (index === METRICS_SLOTS.length - 1 && at > due + METRICS_LAST_SLOT_GRACE_MS) return null;
    return slotState(postJobs.filter(job => job.metrics_slot === slot.slot), at) === 'open' ? slot.slot : null;
  }
  return null;
}

/** When the next read of a post is expected (for the owner): now while one is due or running, else the next open slot. */
export function nextSlotAt(ctx: Context, post: MetricsPost, at: number): number | null {
  const postJobs = metricsJobs(ctx).filter(job => job.metrics_post_id === post.target.id);
  if (postJobs.some(job => !isTerminal(job)) || dueSlot(ctx, post, at, postJobs)) return at;
  for (const slot of METRICS_SLOTS) {
    const due = slotDueAt(post.published_at, post.target.id, slot);
    if (due > at && slotState(postJobs.filter(job => job.metrics_slot === slot.slot), at) !== 'done') return due;
  }
  return null;
}

// ---------- Where and when a read may run ----------

export interface MetricsRoute { device: Row; binding: Row }
export type Gate = { ok: true; route: MetricsRoute } | { ok: false; code: string; message: string; retry_at?: number };

/** The newest read of this channel that stopped on a sign-in, captcha, verification or risk page and was not cleared since. */
export function channelMetricsBlocker(ctx: Context, accountId: string): Row | undefined {
  const binding = bindingOf(ctx, accountId);
  const session = binding ? ctx.list('browser_session').find(row => row.binding_id === binding.id && row.status !== 'revoked') : undefined;
  const stopped = metricsJobs(ctx).filter(job => job.social_account_id === accountId && isTerminal(job) &&
    METRICS_STOP_CODES.includes((job.blocker as Data | null)?.code as BlockerCode)).sort(newestFirst)[0];
  if (!stopped) return undefined;
  // Cleared only by a later verified login on the machine (a login check, a post's prepare), never by retrying the read.
  return time(session?.verified_at) > time(stopped.finished_at ?? stopped.updated_at) && session?.status === 'verified' ? undefined : stopped;
}

/** Whether the machine is busy with a post: one running or reading back, or one due within METRICS_POST_BUSY_LEAD_MS. */
export function machineBusyWithPost(ctx: Context, deviceId: string, at: number): boolean {
  return jobs(ctx).some(job => job.kind === 'publish_post' && job.device_id === deviceId && !isTerminal(job) &&
    !['outcome_unknown', 'unreported'].includes(String(job.status)) &&
    (['running', 'submitting', 'result_pending'].includes(String(job.status)) || time(job.not_before) - METRICS_POST_BUSY_LEAD_MS <= at));
}

/** Every rule that keeps a read off the machine right now; `onDemand` skips only the machine-busy rule (the Worker waits). */
export function metricsGate(ctx: Context, post: MetricsPost, at: number, opts: { onDemand?: boolean } = {}): Gate {
  const { account } = post;
  if (!metricsEnabled(ctx, account.id)) return { ok: false, code: 'METRICS_OFF', message: 'The owner turned metrics off for this channel.' };
  const binding = bindingOf(ctx, account.id);
  const device = locate(ctx, 'connector_device', binding?.device_id);
  if (!binding || binding.connector_channel !== 'browser' || !device || device.status !== 'active') {
    return { ok: false, code: 'MACHINE_BINDING_REQUIRED', message: 'This channel has no machine that can read its posts.' };
  }
  if (device.paused === true || activePause(ctx, { brand_id: account.brand_id, social_account_id: account.id })) {
    return { ok: false, code: 'METRICS_PAUSED', message: 'Publishing is paused; metrics are read again after the owner resumes.' };
  }
  const stopped = channelMetricsBlocker(ctx, account.id);
  if (stopped) {
    return { ok: false, code: 'METRICS_BLOCKED', message: (stopped.blocker as Data | null)?.message as string ?? 'The last read stopped on a sign-in or verification page; the owner signs in on that machine first.' };
  }
  const loads = metricsJobs(ctx).filter(job => job.social_account_id === account.id && at - time(job.created_at) < 3_600_000).sort(newestFirst);
  if (loads.length >= METRICS_MAX_LOADS_PER_CHANNEL_HOUR) {
    return { ok: false, code: 'METRICS_RATE_LIMITED', message: `At most ${METRICS_MAX_LOADS_PER_CHANNEL_HOUR} metrics page loads per channel per hour.`,
      retry_at: time(loads.at(-1)!.created_at) + 3_600_000 };
  }
  if (!opts.onDemand && (!deviceOnline(ctx, device) || machineBusyWithPost(ctx, device.id, at))) {
    return { ok: false, code: 'MACHINE_BUSY', message: 'The machine is offline or busy with a post; posting comes first.' };
  }
  return { ok: true, route: { device, binding } };
}

// ---------- Jobs ----------

export function createReadMetricsJob(ctx: Context, post: MetricsPost, route: MetricsRoute, slot: MetricsSlot, actor: 'hub' | 'human' | 'agent' = 'hub'): Row {
  const { account, target } = post;
  const settings = ensureChannelSettings(ctx, account.id);
  const payload: ReadMetricsPayload = {
    schema: 'smartsell.worker.read_metrics.v1', provider: post.provider, channel: jobChannel(account, settings),
    post: { post_id: target.id, external_post_id: post.external_post_id, url: post.url }, slot,
  };
  const start = now(ctx);
  const job = ctx.create(JOB, {
    ...baseJob(ctx, { kind: 'read_metrics', account, binding: route.binding, device: route.device, settings, mode: 'auto', not_before: start,
      not_after: start + METRICS_JOB_WINDOW_MS, prepare_lead_min: 0 }),
    // Not publish_target_id: a read is not a publish attempt, so no post status, timeline or retry ever counts it.
    metrics_post_id: target.id, metrics_slot: slot, payload, payload_hash: digest(payload),
  });
  addEvent(ctx, job, 'dispatched', { kind: 'read_metrics', slot, post_id: target.id }, { actor });
  bumpSyncGeneration(ctx, [route.device.id], 'read_metrics_requested');
  ctx.emit('worker.job.dispatched', { job_id: job.id, publish_target_id: null, social_account_id: account.id, device_id: route.device.id, not_before: job.not_before });
  return job;
}

/** Posts SmartSell published in the last 11 days (the 7-day slot plus its jitter and grace), by platform_post. */
function recentPosts(ctx: Context, at: number): MetricsPost[] {
  const horizon = METRICS_SLOTS.at(-1)!.after_ms + METRICS_SLOTS.at(-1)!.jitter_ms + METRICS_LAST_SLOT_GRACE_MS;
  const out: MetricsPost[] = [];
  for (const platform of ctx.list('platform_post')) {
    if (!platform.worker_job_id || typeof platform.publish_target_id !== 'string') continue;
    const published = time(platform.published_at ?? platform.created_at);
    if (!Number.isFinite(published) || at - published > horizon) continue;
    const available = metricsPost(ctx, platform.publish_target_id);
    if (available.ok) out.push(available.post);
  }
  return out.sort((a, b) => a.published_at - b.published_at);
}

/**
 * One scheduling pass (from the Worker lifecycle, every 15 s): at most one new read per channel, oldest post first, only when
 * every gate is open. Cheap when nothing is due: no write at all.
 */
export function scheduleMetricsReads(ctx: Context) {
  const at = now(ctx);
  const all = metricsJobs(ctx);
  const busyChannels = new Set(all.filter(job => !isTerminal(job)).map(job => String(job.social_account_id)));
  const byPost = new Map<string, Row[]>();
  for (const job of all) if (typeof job.metrics_post_id === 'string') byPost.set(job.metrics_post_id, [...(byPost.get(job.metrics_post_id) ?? []), job]);
  for (const post of recentPosts(ctx, at)) {
    if (busyChannels.has(post.account.id)) continue;
    // A metrics problem never stops the job lifecycle around it (it runs in the same pass).
    try {
      const slot = dueSlot(ctx, post, at, byPost.get(post.target.id) ?? []);
      if (!slot) continue;
      const gate = metricsGate(ctx, post, at);
      if (!gate.ok) continue;
      // Old Workers never claim read_metrics; their machines get no jobs that could only expire.
      if (gate.route.device.claims_read_metrics !== true) continue;
      createReadMetricsJob(ctx, post, gate.route, slot);
      busyChannels.add(post.account.id);
    } catch { /* the next pass tries again */ }
  }
}

/**
 * hub_posts_metrics_refresh: one read now, from the web or post_metrics {refresh: true}. A read already queued or running for
 * the post is returned; a read started less than 15 minutes ago is refused with when the next one may start.
 */
export function requestMetricsRefresh(ctx: Context, targetId: string, actor: 'human' | 'agent') {
  const available = metricsPost(ctx, targetId);
  if (!available.ok) throw new Problem(409, available.code === 'post_unavailable' ? 'POST_UNAVAILABLE' : 'METRICS_NOT_AVAILABLE', available.message, { post_id: targetId });
  const at = now(ctx);
  if (!metricsEnabled(ctx, available.post.account.id)) throw new Problem(409, 'METRICS_OFF', 'The owner turned metrics off for this channel.', { post_id: targetId });
  const postJobs = metricsJobs(ctx).filter(job => job.metrics_post_id === targetId).sort(newestFirst);
  // A read being withdrawn (revoke set) is not reused.
  const live = postJobs.find(job => !isTerminal(job) && !job.revoke);
  if (live) return { status: 'already_queued' as const, task_id: live.id, job: live };
  const last = postJobs[0];
  if (last && at - time(last.created_at) < METRICS_REFRESH_MIN_MS) {
    const retry = time(last.created_at) + METRICS_REFRESH_MIN_MS;
    throw new Problem(429, 'METRICS_RATE_LIMITED', `Metrics for this post were read less than 15 minutes ago. Try again after ${iso(retry)}.`, { post_id: targetId, retry_after: iso(retry) });
  }
  const gate = metricsGate(ctx, available.post, at, { onDemand: true });
  if (!gate.ok) {
    const status = gate.code === 'METRICS_RATE_LIMITED' ? 429 : 409;
    throw new Problem(status, gate.code, gate.message, { post_id: targetId, ...(gate.retry_at && { retry_after: iso(gate.retry_at) }) });
  }
  const job = createReadMetricsJob(ctx, available.post, gate.route, 'on_demand', actor);
  return { status: 'queued' as const, task_id: job.id, job };
}

/** §5.13 for read_metrics: a lease that ran out without a report ends the read as failed (the next slot tries again). */
export function metricsJobLifecycle(ctx: Context, job: Row, at: number): void {
  const status = String(job.status);
  if (status === 'releasing' && at > time(job.not_after)) {
    addEvent(ctx, job, 'lease_expired', { via: 'lifecycle', kind: 'read_metrics' });
    setJob(ctx, job, { status: (job.revoke as Data | null)?.reason === 'superseded' ? 'superseded' : 'cancelled', finished_at: ctx.now, blocker: null });
    return;
  }
  if (['claimed', 'ready', 'needs_owner', 'running'].includes(status) && Number.isFinite(time(job.lease_expires_at)) && at > time(job.lease_expires_at)) {
    addEvent(ctx, job, 'unreported', { kind: 'read_metrics' });
    setJob(ctx, job, { status: 'failed', finished_at: ctx.now, failure: { code: 'unreported', message: null } });
  }
}

// ---------- Reports ----------

const COUNT_MAX = 1e13;
/** The counts of the job's platform only, each a non-negative integer or null (unknown is never 0). */
export function cleanCounts(provider: 'x' | 'tiktok', raw: unknown): Partial<Record<PostMetricKey, number | null>> {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Data : {};
  const out: Partial<Record<PostMetricKey, number | null>> = {};
  for (const key of PROVIDER_METRIC_KEYS[provider]) {
    const value = input[key];
    out[key] = typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < COUNT_MAX ? value : null;
  }
  return out;
}

/**
 * The `metrics` report (lease report, §5.4.3): `read` stores a snapshot (source page) and ends the job succeeded;
 * `unavailable` (the post is gone) and `unreadable` (the page changed) end it failed. Emits post.metrics.recorded, the seam
 * for the analytics module.
 */
export function applyMetricsReport(ctx: Context, job: Row, data: Data): Data {
  if (job.kind !== 'read_metrics' || !['claimed', 'ready', 'needs_owner', 'running'].includes(String(job.status))) return { applied: false };
  const payload = job.payload as ReadMetricsPayload;
  const provider = payload.provider;
  const driver = data.driver && typeof data.driver === 'object' ? { provider: String((data.driver as Data).provider ?? '').slice(0, 40), version: String((data.driver as Data).version ?? '').slice(0, 60) } : null;
  if (data.outcome === 'read') {
    const counts = cleanCounts(provider, data.counts);
    if (Object.values(counts).every(value => value === null)) {
      setJob(ctx, job, { status: 'failed', finished_at: ctx.now, failure: { code: 'metrics_unreadable', message: 'no counts' }, driver });
      return { outcome: 'unreadable' };
    }
    const approximate = (Array.isArray(data.approximate) ? data.approximate : []).filter((key): key is PostMetricKey =>
      (POST_METRIC_KEYS as readonly unknown[]).includes(key) && counts[key as PostMetricKey] !== undefined && counts[key as PostMetricKey] !== null);
    const readAt = typeof data.read_at === 'string' && Math.abs(time(data.read_at) - now(ctx)) < 3_600_000 ? data.read_at : ctx.now;
    const snapshot = ctx.create(SNAPSHOT, {
      post_id: payload.post.post_id, platform_post_id: locate(ctx, 'publish_target', payload.post.post_id)?.platform_post_id ?? null,
      social_account_id: job.social_account_id, device_id: job.device_id, job_id: job.id, read_at: readAt, slot: payload.slot,
      source: 'page', counts, approximate, provider,
    });
    setJob(ctx, job, { status: 'succeeded', finished_at: ctx.now, blocker: null, driver,
      result: { url: payload.post.url, external_post_id: payload.post.external_post_id, published_at: null, evidence_sha256: [], late_by_sec: 0, metrics_snapshot_id: snapshot.id } });
    ctx.emit('post.metrics.recorded', { post_id: payload.post.post_id, snapshot_id: snapshot.id, social_account_id: job.social_account_id, provider, read_at: readAt });
    return { outcome: 'read', snapshot_id: snapshot.id };
  }
  const code = data.outcome === 'unavailable' ? 'post_unavailable' : 'metrics_unreadable';
  setJob(ctx, job, { status: 'failed', finished_at: ctx.now, driver, failure: { code, message: typeof data.step === 'string' ? data.step.slice(0, 120) : null } });
  return { outcome: data.outcome === 'unavailable' ? 'unavailable' : 'unreadable' };
}

/** A machine whose Worker claims read_metrics is marked once (no write per claim), so old Workers get no reads. */
export function noteMetricsClaimer(ctx: Context, device: Row, kinds: readonly string[]) {
  if (kinds.includes('read_metrics') && device.claims_read_metrics !== true) ctx.update('connector_device', device.id, { claims_read_metrics: true });
}
