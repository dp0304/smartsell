// The machine's side of comment tasks (phase1-design E56), called from the signed routes in comments-http.ts inside one
// short transaction each. The hub hands a machine one task at a time:
// - a read it was asked for, unless the channel is busy posting (the Worker yields to posting, and so does the hub);
// - or one reply run for one channel: at most max_replies_per_run queued replies, only while replying is on, not paused by
//   fail-stop, the risk confirmation is current, the hourly cap has room, and REPLY_RUN_GAP_MS has passed since its last run.
// A reply is clicked only after the hub answered `reply_clicking` with go: true, so the hub always knows when a click may
// have happened. A run whose lease runs out turns every reply it may have clicked into `unknown` (never sent again) and
// puts the others back in the queue.
import {
  COMMENT_STOP_CODES, COMMENT_TEXT_MAX, DRIVER_PROVIDERS, REPLY_FAILSTOP_CONSECUTIVE, REPLY_RUN_GAP_MS,
  type CommentStopCode, type CommentTaskEnvelope, type CommentsNextResponse, type CommentsReportAnswer, type Context, type Data, type DriverProvider,
  type ReadComment, type Row, Problem,
} from '@smartsell/contracts';
import { activePause, locate, time } from '../../../../../packages/domain/src/publishing/index.js';
import { createOwnerAlert } from '../alerts/raise.js';
import { ensureChannelSettings } from '../account/channel-settings.js';
import { jobChannel } from '../worker/dispatch.js';
import { workerHost } from '../worker/model.js';
import { localText, webUrl } from './model.js';
import {
  COMMENT, COMMENT_TASK, REPLY, channelLabel, channelZone, clickedLastHour, commentSettings, expireApprovals, isDriverProvider, publishedPost,
  riskConfirmed, writeCommentSettings,
} from './comments-model.js';

const READ_LEASE_MS = 10 * 60_000;
const REPLY_LEASE_BASE_MS = 5 * 60_000;
const REPLY_LEASE_PER_ITEM_MS = 3 * 60_000;
/** A task whose machine keeps losing it is not handed out a fourth time. */
const MAX_DISPATCHES = 3;
/** Posting is "busy" from this long before a post's time until it ends (the hub's half of yielding to posting). */
const POST_BUSY_LEAD_MS = 20 * 60_000;
const POLL_IDLE_MS = 20_000;
const POLL_NOTHING_ENABLED_MS = 60_000;

/** Timing the end-to-end tests shorten (never set in production). */
let timing = { runGapMs: REPLY_RUN_GAP_MS, pollIdleMs: POLL_IDLE_MS };
export function configureCommentTiming(next: Partial<typeof timing>) { timing = { ...timing, ...next }; }
export function resetCommentTiming() { timing = { runGapMs: REPLY_RUN_GAP_MS, pollIdleMs: POLL_IDLE_MS }; }

const bad = (message: string) => new Problem(422, 'INVALID_DEVICE_BODY', message);
const str = (value: unknown) => typeof value === 'string' && value ? value : undefined;
const clip = (value: unknown, max: number) => typeof value === 'string' ? value.slice(0, max) : '';
const iso = (ms: number) => new Date(ms).toISOString();

// ---------- Yielding to posting ----------

/** Whether a post of this channel is being prepared or published, or is due within POST_BUSY_LEAD_MS. */
export function postingBusy(ctx: Context, accountId: string): boolean {
  const now = Date.parse(ctx.now);
  return ctx.list('worker_job').some(job => {
    if (job.social_account_id !== accountId || job.kind !== 'publish_post') return false;
    const status = String(job.status);
    if (['running', 'submitting', 'result_pending'].includes(status)) return true;
    if (status === 'needs_owner' && job.started_at) return true;
    if (!['queued', 'claimed', 'ready', 'needs_owner'].includes(status)) return false;
    const notBefore = time(job.not_before), notAfter = time(job.not_after);
    return Number.isFinite(notBefore) && notBefore - POST_BUSY_LEAD_MS <= now && (!Number.isFinite(notAfter) || now <= notAfter);
  });
}

// ---------- Leases ----------

function stopAlert(ctx: Context, account: Row, code: CommentStopCode, message: string, kind: 'read' | 'reply', postId?: string) {
  try {
    const day = (ctx.now ?? '').slice(0, 10);
    createOwnerAlert(ctx, {
      kind: 'worker_blocker', severity: kind === 'reply' ? 'urgent' : 'normal', dedupe_key: `comments:${kind}:${account.id}:${code}:${day}`,
      social_account_id: account.id, ...(postId && { post_id: postId }),
      title: kind === 'reply' ? `${channelLabel(account)} 的留言回覆已停止` : `${channelLabel(account)} 讀取留言時被擋下`,
      body: kind === 'reply' ? `${message} SmartSell 停下這一輪回覆並暫停這個帳號的回覆，不會自己繞過。處理好之後，到帳號頁按「恢復回覆」。` : `${message} 這次讀取已停止，SmartSell 不會自己繞過。`,
      web_url: postId ? webUrl(ctx, 'post', postId) : webUrl(ctx, 'channel', account.id), code: kind === 'reply' ? 'comments_reply_stopped' : 'comments_read_blocked',
      params: { channel: channelLabel(account), reason: code },
    });
  } catch { /* alerts never fail a device report */ }
}

function unknownAlert(ctx: Context, reply: Row) {
  try {
    const account = locate(ctx, 'social_account', reply.social_account_id);
    createOwnerAlert(ctx, {
      kind: 'unknown', severity: 'urgent', dedupe_key: `comment_reply_unknown:${reply.id}`, social_account_id: String(reply.social_account_id), post_id: String(reply.post_id),
      title: `${channelLabel(account)} 的一則留言回覆結果不明`,
      body: `已按下「回覆」，但讀不回結果。SmartSell 絕不自動重送。請到平台看一眼，再到貼文頁按「確認已回覆」或「確認沒有回覆」。`,
      code: 'comment_reply_unknown', params: { channel: channelLabel(account) },
    });
  } catch { /* alerts never fail a device report */ }
}

/** Ends what a lost task left behind. Clicked replies become unknown; the rest go back to the queue (they were never clicked). */
function expireTask(ctx: Context, task: Row) {
  if (task.kind === 'read_comments') {
    ctx.update(COMMENT_TASK, task.id, { status: 'failed', finished_at: ctx.now, stop: { code: 'lease_expired', message: '機器沒有在時限內回報這次讀取。' } });
    return;
  }
  for (const reply of ctx.list(REPLY).filter(row => row.task_id === task.id && row.status === 'sending')) settleUnfinished(ctx, reply, 'lease_expired');
  ctx.update(COMMENT_TASK, task.id, { status: 'failed', finished_at: ctx.now, stop: { code: 'lease_expired', message: '機器沒有在時限內回報這一輪回覆。' } });
}

/** A reply of a run that ended without its outcome: unknown when it may have been clicked, else queued again. */
function settleUnfinished(ctx: Context, reply: Row, reason: string, status: 'queued' | 'stopped' = 'queued') {
  if (reply.clicked_at) {
    ctx.update(REPLY, reply.id, { status: 'unknown', finished_at: ctx.now, attempt: { ...(reply.attempt as Data ?? {}), reason } });
    unknownAlert(ctx, reply);
    return;
  }
  ctx.update(REPLY, reply.id, status === 'queued' ? { status: 'queued', task_id: null } : { status: 'stopped', finished_at: ctx.now, attempt: { reason } });
}

/** Lapsed approvals and expired leases (every poll runs it first). */
export function commentLifecycle(ctx: Context) {
  expireApprovals(ctx);
  const now = Date.parse(ctx.now);
  for (const task of ctx.list(COMMENT_TASK)) {
    if (task.status === 'claimed' && Number.isFinite(time(task.lease_expires_at)) && time(task.lease_expires_at) < now) expireTask(ctx, task);
    // A queued read whose post or machine went away, or that waited a day, ends.
    if (task.status === 'queued' && task.kind === 'read_comments' && time(task.created_at) < now - 24 * 3_600_000) {
      ctx.update(COMMENT_TASK, task.id, { status: 'failed', finished_at: ctx.now, stop: { code: 'not_claimed', message: '機器一天內沒有領取這次讀取。' } });
    }
  }
}

// ---------- jobs: next ----------

function lease(ctx: Context, task: Row, ms: number): CommentTaskEnvelope {
  const next = ctx.update(COMMENT_TASK, task.id, { status: 'claimed', lease: Number(task.lease ?? 0) + 1, lease_expires_at: iso(Date.parse(ctx.now) + ms),
    claimed_at: ctx.now, dispatch_count: Number(task.dispatch_count ?? 0) + 1 });
  return { task_id: next.id, kind: next.kind as CommentTaskEnvelope['kind'], lease: Number(next.lease), lease_expires_at: String(next.lease_expires_at), payload: next.payload as CommentTaskEnvelope['payload'] };
}

function boundChannels(ctx: Context, device: Row) {
  return ctx.list('account_execution_binding').filter(row => row.device_id === device.id && row.connector_channel === 'browser')
    .map(row => locate(ctx, 'social_account', row.social_account_id)).filter((row): row is Row => !!row && row.status === 'active' && isDriverProvider(row.provider));
}

/** Why a reply run for this channel cannot start now, or null. */
function replyHold(ctx: Context, account: Row, busy: Set<string>): string | null {
  const settings = commentSettings(ctx, account.id);
  if (!settings.reply_enabled) return 'reply_off';
  if (settings.reply_paused) return 'reply_paused';
  if (!riskConfirmed(ctx, account)) return 'risk_ack_required';
  if (activePause(ctx, { brand_id: account.brand_id, social_account_id: account.id })) return 'paused';
  if (busy.has(account.id) || postingBusy(ctx, account.id)) return 'posting';
  if (ctx.list(COMMENT_TASK).some(row => row.kind === 'send_reply' && row.social_account_id === account.id && row.status === 'claimed')) return 'running';
  const last = ctx.list(COMMENT_TASK).filter(row => row.kind === 'send_reply' && row.social_account_id === account.id)
    .map(row => time(row.finished_at ?? row.claimed_at)).filter(Number.isFinite).sort((a, b) => b - a)[0];
  if (last !== undefined && Date.parse(ctx.now) - last < timing.runGapMs) return 'run_gap';
  if (clickedLastHour(ctx, account.id) >= settings.max_replies_per_hour) return 'hourly_limit';
  return null;
}

function replyRun(ctx: Context, device: Row, account: Row): CommentTaskEnvelope | null {
  const settings = commentSettings(ctx, account.id);
  const room = Math.min(settings.max_replies_per_run, settings.max_replies_per_hour - clickedLastHour(ctx, account.id));
  const queued = ctx.list(REPLY).filter(row => row.social_account_id === account.id && row.status === 'queued')
    .sort((a, b) => String(a.requested_at).localeCompare(String(b.requested_at)));
  const items = [];
  for (const reply of queued) {
    if (items.length >= room) break;
    let post;
    try { post = publishedPost(ctx, String(reply.post_id)); } catch {
      ctx.update(REPLY, reply.id, { status: 'cancelled', finished_at: ctx.now, attempt: { reason: 'post_unavailable' } });
      continue;
    }
    const comment = reply.comment as Data;
    items.push({ reply, item: { reply_id: reply.id, post: { post_id: post.target.id, url: post.url, external_post_id: post.external_post_id },
      comment: { ref: String(comment.ref), external_id: str(comment.external_id) ?? null, permalink: str(comment.permalink) ?? null,
        author_handle: String(comment.author_handle ?? ''), text: clip(comment.text, COMMENT_TEXT_MAX), posted_at: str(comment.posted_at) ?? null },
      text: String(reply.text) } });
  }
  if (!items.length) return null;
  const channelSettings = ensureChannelSettings(ctx, account.id);
  const task = ctx.create(COMMENT_TASK, {
    kind: 'send_reply', status: 'queued', social_account_id: account.id, device_id: device.id, post_id: null, lease: 0, lease_expires_at: null,
    requested_by: { type: 'hub', id: 'reply_queue' }, dispatch_count: 0, claimed_at: null, finished_at: null, stop: null, result: null,
    reply_ids: items.map(entry => entry.reply.id),
    payload: { schema: 'smartsell.worker.send_reply.v1', provider: account.provider as DriverProvider, channel: jobChannel(account, channelSettings),
      replies: items.map(entry => entry.item), stop_after_failures: Math.max(1, REPLY_FAILSTOP_CONSECUTIVE - settings.consecutive_failures) },
  });
  for (const entry of items) ctx.update(REPLY, entry.reply.id, { status: 'sending', task_id: task.id });
  return lease(ctx, task, REPLY_LEASE_BASE_MS + items.length * REPLY_LEASE_PER_ITEM_MS);
}

/** POST /api/v1/device/comments/next */
export function commentsNext(ctx: Context, device: Row, body: Data): CommentsNextResponse {
  const busy = new Set(Array.isArray(body.busy_channel_ids) ? (body.busy_channel_ids as unknown[]).filter((id): id is string => typeof id === 'string').slice(0, 200) : []);
  const providers = new Set(((Array.isArray(body.providers) ? body.providers : DRIVER_PROVIDERS) as unknown[]).filter(isDriverProvider));
  const serverTime = new Date().toISOString();
  commentLifecycle(ctx);
  const channels = boundChannels(ctx, device).filter(account => providers.has(account.provider as DriverProvider));
  const anything = channels.some(account => { const settings = commentSettings(ctx, account.id); return settings.read_enabled || settings.reply_enabled; });
  const answer = (task: CommentTaskEnvelope | null): CommentsNextResponse => ({ task, poll_ms: anything ? timing.pollIdleMs : Math.max(timing.pollIdleMs, POLL_NOTHING_ENABLED_MS), server_time: serverTime });
  if (device.paused === true || device.status !== 'active') return answer(null);
  // One task per machine at a time.
  if (ctx.list(COMMENT_TASK).some(row => row.device_id === device.id && row.status === 'claimed')) return answer(null);
  const reads = ctx.list(COMMENT_TASK).filter(row => row.kind === 'read_comments' && row.status === 'queued' && row.device_id === device.id)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  for (const task of reads) {
    const accountId = String(task.social_account_id);
    if (busy.has(accountId) || postingBusy(ctx, accountId)) continue;
    if (!channels.some(account => account.id === accountId)) {
      ctx.update(COMMENT_TASK, task.id, { status: 'failed', finished_at: ctx.now, stop: { code: 'machine_changed', message: '這個帳號已不在這台機器上。' } });
      continue;
    }
    if (!commentSettings(ctx, accountId).read_enabled) {
      ctx.update(COMMENT_TASK, task.id, { status: 'cancelled', finished_at: ctx.now, stop: { code: 'read_off', message: '主人關閉了讀取留言。' } });
      continue;
    }
    if (Number(task.dispatch_count ?? 0) >= MAX_DISPATCHES) {
      ctx.update(COMMENT_TASK, task.id, { status: 'failed', finished_at: ctx.now, stop: { code: 'too_many_attempts', message: '機器多次沒有完成這次讀取。' } });
      continue;
    }
    return answer(lease(ctx, task, READ_LEASE_MS));
  }
  for (const account of channels) {
    if (replyHold(ctx, account, busy)) continue;
    const run = replyRun(ctx, device, account);
    if (run) return answer(run);
  }
  return answer(null);
}

// ---------- jobs: report ----------

function taskFor(ctx: Context, device: Row, body: Data) {
  const taskId = typeof body.task_id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(body.task_id) ? body.task_id : undefined;
  if (!taskId) throw bad('Invalid task_id');
  const task = locate(ctx, COMMENT_TASK, taskId);
  if (!task || task.device_id !== device.id) throw new Problem(404, 'COMMENT_TASK_NOT_FOUND', 'Unknown comment task');
  const leaseNo = typeof body.lease === 'number' && Number.isSafeInteger(body.lease) ? body.lease : -1;
  return { task, current: task.status === 'claimed' && Number(task.lease) === leaseNo && time(task.lease_expires_at) >= Date.parse(ctx.now) };
}

const shaList = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && /^[a-f0-9]{64}$/.test(item)).slice(0, 20) : [];
const isoOrNull = (value: unknown) => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;

/** A comment from the page, bounded and typed. Anything malformed is dropped, not stored. */
export function cleanComment(value: unknown): ReadComment | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Data;
  const ref = typeof row.ref === 'string' && /^[A-Za-z0-9_:.-]{1,100}$/.test(row.ref) ? row.ref : null;
  const handle = typeof row.author_handle === 'string' ? row.author_handle.replace(/^@/, '').trim().slice(0, 64) : '';
  if (!ref || !handle) return null;
  const link = typeof row.permalink === 'string' && row.permalink.length <= 2048 && /^https?:\/\//.test(row.permalink) ? row.permalink : null;
  return {
    ref, external_id: typeof row.external_id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(row.external_id) ? row.external_id : null, permalink: link,
    author_handle: handle, author_name: typeof row.author_name === 'string' ? row.author_name.slice(0, 100) : null, text: clip(row.text, COMMENT_TEXT_MAX),
    posted_at: isoOrNull(row.posted_at), time_text: typeof row.time_text === 'string' ? row.time_text.slice(0, 40) : null,
    reply_to_us: row.reply_to_us === true, is_ours: row.is_ours === true, parent_ref: typeof row.parent_ref === 'string' && /^[A-Za-z0-9_:.-]{1,100}$/.test(row.parent_ref) ? row.parent_ref : null,
  };
}

function readDone(ctx: Context, task: Row, body: Data) {
  const max = Math.min(100, Number((task.payload as Data).max_comments) || 50);
  const comments = (Array.isArray(body.comments) ? body.comments : []).slice(0, max).map(cleanComment).filter((row): row is ReadComment => !!row);
  const existing = new Map(ctx.list(COMMENT).filter(row => row.post_id === task.post_id).map(row => [String(row.ref), row]));
  for (const comment of comments) {
    const known = existing.get(comment.ref);
    const fields = { ...comment, social_account_id: task.social_account_id, post_id: task.post_id, last_seen_at: ctx.now, read_task_id: task.id };
    if (known) ctx.update(COMMENT, known.id, fields);
    else { const row = ctx.create(COMMENT, { ...fields, first_seen_at: ctx.now }); existing.set(comment.ref, row); }
  }
  ctx.update(COMMENT_TASK, task.id, { status: 'done', finished_at: ctx.now,
    result: { count: comments.length, complete: body.complete === true, scrolls: Number(body.scrolls) || 0, evidence_sha256: shaList(body.evidence_sha256) } });
  ctx.emit('comments.read.done', { task_id: task.id, post_id: task.post_id, count: comments.length });
}

function account(ctx: Context, task: Row) { return ctx.get('social_account', String(task.social_account_id)); }

/** Fail-stop bookkeeping on the channel after one reply's outcome. */
function countOutcome(ctx: Context, task: Row, outcome: 'sent' | 'failed' | 'unknown') {
  const owner = account(ctx, task);
  const settings = commentSettings(ctx, owner.id);
  if (outcome === 'sent') { if (settings.consecutive_failures) writeCommentSettings(ctx, owner.id, { consecutive_failures: 0 }); return; }
  const failures = settings.consecutive_failures + 1;
  if (failures >= REPLY_FAILSTOP_CONSECUTIVE && !settings.reply_paused) {
    const message = `連續 ${failures} 則回覆沒有成功。`;
    writeCommentSettings(ctx, owner.id, { consecutive_failures: failures, reply_paused: { code: 'consecutive_failures', message, at: ctx.now } });
    stopAlert(ctx, owner, 'consecutive_failures', message, 'reply');
  } else writeCommentSettings(ctx, owner.id, { consecutive_failures: failures });
}

function replyOf(ctx: Context, task: Row, replyId: unknown) {
  const reply = typeof replyId === 'string' ? locate(ctx, REPLY, replyId) : undefined;
  if (!reply || reply.task_id !== task.id) throw new Problem(404, 'REPLY_NOT_FOUND', 'That reply is not part of this run');
  return reply;
}

/** Re-checked just before the click: only the hub's yes lets the Worker click Reply. */
function clicking(ctx: Context, task: Row, current: boolean, body: Data): CommentsReportAnswer {
  const reply = replyOf(ctx, task, body.reply_id);
  if (!current) return { accepted: true, go: false, reason: 'lease_lost' };
  if (reply.status !== 'sending' || reply.clicked_at) return { accepted: true, go: false, reason: 'invalid_state' };
  const owner = account(ctx, task);
  const settings = commentSettings(ctx, owner.id);
  const reason = !settings.reply_enabled ? 'reply_off' : settings.reply_paused ? 'reply_paused' : !riskConfirmed(ctx, owner) ? 'risk_ack_required'
    : activePause(ctx, { brand_id: owner.brand_id, social_account_id: owner.id }) ? 'paused'
      : clickedLastHour(ctx, owner.id) >= settings.max_replies_per_hour ? 'hourly_limit' : null;
  if (reason) {
    // Not clicked and never will be by this run: a withdrawn setting cancels it; a pause or the cap puts it back in the queue.
    ctx.update(REPLY, reply.id, reason === 'reply_off' ? { status: 'cancelled', finished_at: ctx.now, attempt: { reason } } : { status: 'queued', task_id: null });
    return { accepted: true, go: false, reason };
  }
  ctx.update(REPLY, reply.id, { clicked_at: ctx.now });
  return { accepted: true, go: true };
}

function outcome(ctx: Context, task: Row, body: Data): CommentsReportAnswer {
  const reply = replyOf(ctx, task, body.reply_id);
  const kind = body.outcome;
  if (!['sent', 'failed', 'unknown', 'skipped'].includes(String(kind))) throw bad('Invalid outcome');
  const evidence = shaList(body.evidence_sha256);
  const reason = typeof body.reason === 'string' ? body.reason.slice(0, 80) : undefined;
  const message = typeof body.message === 'string' ? body.message.slice(0, 300) : undefined;
  // A fact: accepted whatever the lease, from the machine that ran the task. A sent reply always wins over unknown.
  if (kind === 'skipped') {
    if (reply.status === 'sending' && !reply.clicked_at) ctx.update(REPLY, reply.id, { status: 'queued', task_id: null });
    return { accepted: true };
  }
  if (['sent', 'failed', 'rejected', 'expired', 'cancelled', 'stopped'].includes(String(reply.status)) && !(reply.status !== 'sent' && kind === 'sent')) return { accepted: true };
  const clicked = body.clicked === true || !!reply.clicked_at;
  // A failure after the click without proof that nothing was posted is unknown, never failed.
  const final = kind === 'sent' ? 'sent' : kind === 'failed' && (!clicked || reason === 'refused') ? 'failed' : 'unknown';
  const link = final === 'sent' ? replyResultUrl(String(account(ctx, task).provider), body.url) : null;
  ctx.update(REPLY, reply.id, { status: final, finished_at: ctx.now, ...(clicked && !reply.clicked_at && { clicked_at: ctx.now }),
    attempt: { reason: reason ?? null, message: message ?? null, url: link, external_id: final === 'sent' && typeof body.external_id === 'string' && /^\d{1,25}$/.test(body.external_id) ? body.external_id : null,
      evidence_sha256: evidence, clicked } });
  if (final === 'unknown') unknownAlert(ctx, reply);
  if (reply.status === 'unknown' && final === 'sent') return { accepted: true };
  countOutcome(ctx, task, final);
  return { accepted: true };
}

/** The reply's own link, on the channel's platform (in test mode also the loopback fixture origin, §8.14). */
function replyResultUrl(provider: string, value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  const fixture = workerHost().testTiming?.platformOrigins?.[provider as 'x' | 'tiktok'];
  if (fixture && url.origin === fixture) return url.href;
  const hosts = provider === 'x' ? ['x.com', 'twitter.com'] : ['www.tiktok.com', 'tiktok.com'];
  return url.protocol === 'https:' && !url.username && !url.password && !url.port && hosts.includes(url.hostname) ? url.href : null;
}

function stopped(ctx: Context, task: Row, body: Data): CommentsReportAnswer {
  const code = COMMENT_STOP_CODES.includes(body.code as CommentStopCode) ? body.code as CommentStopCode : 'platform_error';
  const message = clip(body.message, 300) || '平台顯示了需要你處理的畫面。';
  const owner = account(ctx, task);
  const evidence = shaList(body.evidence_sha256);
  if (task.kind === 'read_comments') {
    if (task.status === 'claimed') ctx.update(COMMENT_TASK, task.id, { status: 'stopped', finished_at: ctx.now, stop: { code, message, evidence_sha256: evidence } });
    stopAlert(ctx, owner, code, message, 'read', String(task.post_id));
    return { accepted: true };
  }
  // The reply the stop happened on: after the click its outcome is unknown, before it the reply was never sent.
  if (typeof body.reply_id === 'string') {
    const reply = locate(ctx, REPLY, body.reply_id);
    if (reply && reply.task_id === task.id && reply.status === 'sending') {
      if (body.phase === 'after_click' || reply.clicked_at) {
        ctx.update(REPLY, reply.id, { status: 'unknown', finished_at: ctx.now, clicked_at: reply.clicked_at ?? ctx.now, attempt: { reason: code, message, evidence_sha256: evidence, clicked: true } });
        unknownAlert(ctx, reply);
      } else ctx.update(REPLY, reply.id, { status: 'stopped', finished_at: ctx.now, attempt: { reason: code, message, evidence_sha256: evidence, clicked: false } });
    }
  }
  for (const reply of ctx.list(REPLY).filter(row => row.task_id === task.id && row.status === 'sending')) settleUnfinished(ctx, reply, code, 'stopped');
  ctx.update(COMMENT_TASK, task.id, { status: 'stopped', finished_at: ctx.now, stop: { code, message, evidence_sha256: evidence } });
  writeCommentSettings(ctx, owner.id, { reply_paused: { code, message, at: ctx.now } });
  stopAlert(ctx, owner, code, message, 'reply');
  return { accepted: true };
}

function done(ctx: Context, task: Row): CommentsReportAnswer {
  if (task.kind === 'send_reply') for (const reply of ctx.list(REPLY).filter(row => row.task_id === task.id && row.status === 'sending')) settleUnfinished(ctx, reply, 'run_ended');
  if (task.status === 'claimed') ctx.update(COMMENT_TASK, task.id, { status: 'done', finished_at: ctx.now });
  return { accepted: true };
}

/** POST /api/v1/device/comments/report */
export function commentsReport(ctx: Context, device: Row, body: Data): CommentsReportAnswer {
  const { task, current } = taskFor(ctx, device, body);
  switch (body.event) {
    case 'read_done':
      if (!current || task.kind !== 'read_comments') return { accepted: false, reason: 'lease_lost' };
      readDone(ctx, task, body);
      return { accepted: true };
    case 'reply_clicking': return task.kind === 'send_reply' ? clicking(ctx, task, current, body) : { accepted: false, reason: 'invalid_kind' };
    case 'reply_outcome': return task.kind === 'send_reply' ? outcome(ctx, task, body) : { accepted: false, reason: 'invalid_kind' };
    case 'stopped': return stopped(ctx, task, body);
    case 'done': return done(ctx, task);
    default: throw bad('Unknown event');
  }
}

export { localText, channelZone };
