// Comments on posts SmartSell published (phase1-design E56): reading on request, replying under the posting safeguards.
// Hub rules enforced here, whoever asks (the Agent over MCP or the owner in the web app):
// - a reply is a dry run unless confirm: true; a dry run records nothing and returns what would be sent;
// - confirm needs the channel's click-Post risk confirmation (§4.5), replying turned on, no fail-stop pause, the hourly cap;
// - the channel's approval mode decides whether an Agent's reply waits for the owner (needs_approval) or goes (direct);
// - every attempt is a ledger row (who, text, target, time, outcome, screenshots); an unknown outcome waits for the owner and
//   is never sent again automatically; a comment with a reply that is waiting, sent or unknown is not replied to again.
import {
  COMMENT_SETTINGS_BOUNDS, COMMENT_TEXT_MAX, Problem, REPLY_MAX_LENGTH, xWeightedLength,
  type CommentSettings, type Context, type Data, type Row,
} from '@smartsell/contracts';
import { requireHuman } from '../../agent-actor.js';
import { createOwnerAlert } from '../alerts/raise.js';
import { activePause, locate } from '../../../../../packages/domain/src/publishing/index.js';
import { bindingOf } from '../worker/dispatch.js';
import { jobChannel } from '../worker/dispatch.js';
import { ensureChannelSettings } from '../account/channel-settings.js';
import { agentCredential, fromAgent, localText, webUrl } from './model.js';
import {
  COMMENT, COMMENT_TASK, REPLY, approvalDeadline, approvalMode, channelLabel, channelZone, commentSettings, hourUsage, isFinalReply,
  publishedPost, replyBlockers, replyView, riskConfirmed, writeCommentSettings, postCommentsView,
} from './comments-model.js';

const invalid = (path: string, message: string) => new Problem(422, 'INVALID_ARGUMENTS', message, { issues: [{ path, message }] });
function only(body: Data, allowed: string[]) {
  const extra = Object.keys(body).find(key => !allowed.includes(key));
  if (extra) throw invalid(extra, `Unknown field ${extra}. Allowed: ${allowed.join(', ') || 'none'}`);
}

function requester(ctx: Context) {
  if (fromAgent(ctx)) {
    const id = agentCredential(ctx) ?? ctx.actorId;
    const connection = ctx.list('agent_connection').find(row => row.id === id || row.credential_id === id || row.token_id === id);
    return { type: 'agent' as const, id: String(id), label: String(connection?.label ?? 'Agent') };
  }
  const user = ctx.list('user').find(row => row.id === ctx.actorId);
  return { type: 'human' as const, id: ctx.actorId, label: String(user?.name ?? user?.username ?? '主人') };
}

// ---------- Reading ----------

/** The machine a channel's comment tasks run on: its current browser binding (like a login check, §5.12). */
function channelDevice(ctx: Context, accountId: string) {
  const binding = bindingOf(ctx, accountId);
  const device = locate(ctx, 'connector_device', binding?.device_id);
  if (!binding || !device || binding.connector_channel !== 'browser') {
    throw new Problem(409, 'MACHINE_BINDING_REQUIRED', 'This channel has no machine. The owner binds one on the channel page.', { web_url: webUrl(ctx, 'channel', accountId) });
  }
  if (device.status !== 'active') throw new Problem(409, 'DEVICE_INACTIVE', 'The channel\'s machine is disabled or retired.');
  return device;
}

/** hub_comments_read: queue (or reuse) one read of the post's visible comments on the channel's machine. */
export function requestRead(ctx: Context, postId: string, body: Data = {}) {
  only(body, []);
  const post = publishedPost(ctx, postId);
  const settings = commentSettings(ctx, post.account.id);
  if (!settings.read_enabled) {
    throw new Problem(403, 'COMMENTS_READ_OFF', 'The owner turned comment reading off for this channel. Only the owner turns it on (channel page in the web app).', {
      owner_message: `${channelLabel(post.account)} 關閉了「讀取留言」。要讓 Agent 讀取，請到網頁的帳號頁開啟。`, web_url: webUrl(ctx, 'channel', post.account.id),
    });
  }
  const live = ctx.list(COMMENT_TASK).find(row => row.kind === 'read_comments' && row.post_id === postId && ['queued', 'claimed'].includes(String(row.status)));
  if (live) return { task_id: live.id, status: 'pending' as const, reused: true };
  const device = channelDevice(ctx, post.account.id);
  const channelSettings = ensureChannelSettings(ctx, post.account.id);
  const task = ctx.create(COMMENT_TASK, {
    kind: 'read_comments', status: 'queued', social_account_id: post.account.id, device_id: device.id, post_id: postId, lease: 0, lease_expires_at: null,
    requested_by: requester(ctx), dispatch_count: 0, claimed_at: null, finished_at: null, stop: null, result: null,
    payload: { schema: 'smartsell.worker.read_comments.v1', provider: post.provider, channel: jobChannel(post.account, channelSettings),
      post: { post_id: postId, url: post.url, external_post_id: post.external_post_id }, max_comments: settings.max_comments_per_read, max_scrolls: 8 },
  });
  ctx.emit('comments.read.requested', { task_id: task.id, post_id: postId, social_account_id: post.account.id });
  return { task_id: task.id, status: 'pending' as const, reused: false };
}

/** The read task's state as comments_list reports it while it waits. */
export function readStatus(ctx: Context, taskId: string) {
  const task = locate(ctx, COMMENT_TASK, taskId);
  if (!task) return { status: 'unknown' as const };
  if (['queued', 'claimed'].includes(String(task.status))) return { status: 'pending' as const };
  return { status: task.status === 'done' ? 'done' as const : 'stopped' as const, stop: task.stop ?? null };
}

// ---------- Replying ----------

export interface ReplyArgs { channel_id: string; post_id: string; comment_ref: string; text: string; confirm?: boolean; text_source?: string; request_id?: string }

function lengthOf(provider: 'x' | 'tiktok', text: string) { return provider === 'x' ? xWeightedLength(text) : [...text].length; }

/** Every check a reply must pass, in order; the first failure of a confirmed reply is thrown as its own Problem. */
function replyChecks(ctx: Context, args: ReplyArgs) {
  const post = publishedPost(ctx, args.post_id);
  const account = post.account;
  if (args.channel_id !== account.id) {
    throw new Problem(422, 'CHANNEL_MISMATCH', `post_id ${args.post_id} belongs to channel ${account.id}, not ${args.channel_id}.`);
  }
  const settings = commentSettings(ctx, account.id);
  const channelUrl = webUrl(ctx, 'channel', account.id);
  const checks: { check: string; ok: boolean; problem?: Problem }[] = [];
  const add = (check: string, ok: boolean, problem: () => Problem) => checks.push({ check, ok, ...(!ok && { problem: problem() }) });
  const comment = ctx.list(COMMENT).find(row => row.post_id === args.post_id && row.ref === args.comment_ref);
  add('comment_exists', !!comment, () => new Problem(404, 'COMMENT_NOT_FOUND',
    `No comment ${args.comment_ref} on this post. Read the comments with comments_list (refresh: true) and use a comment_ref from it.`));
  add('not_our_comment', !comment || comment.is_ours !== true, () => new Problem(422, 'COMMENT_IS_OURS', 'This comment is the channel\'s own; it is not replied to.'));
  const text = args.text.trim();
  const max = REPLY_MAX_LENGTH[post.provider];
  const length = lengthOf(post.provider, text);
  add('text_length', length >= 1 && length <= max, () => invalid('text', `text must be 1-${max} characters for ${post.provider === 'x' ? 'X (weighted)' : 'TikTok'}; it is ${length}.`));
  const earlier = ctx.list(REPLY).filter(row => row.post_id === args.post_id && (row.comment as Data | undefined)?.ref === args.comment_ref);
  const unknown = earlier.find(row => row.status === 'unknown');
  const open = earlier.find(row => row.status === 'sent' || !isFinalReply(row));
  add('not_replied', !unknown && !open, () => unknown
    ? new Problem(409, 'REPLY_RESULT_UNKNOWN', 'An earlier reply to this comment may have been sent; SmartSell never sends it again by itself. The owner confirms it on the post page first.', {
      owner_message: '先前對這則留言的回覆結果不明，SmartSell 不會自動再送。請到貼文頁確認有沒有回覆出去。', web_url: webUrl(ctx, 'post', args.post_id), reply_id: unknown.id })
    : new Problem(409, 'ALREADY_REPLIED', `This comment already has a reply (${String(open!.status)}): ${open!.id}.`, { reply_id: open!.id }));
  add('reply_enabled', settings.reply_enabled, () => new Problem(403, 'COMMENT_REPLY_OFF', 'Replying to comments is off for this channel. Only the owner turns it on (channel page in the web app); tell them.', {
    owner_message: `${channelLabel(account)} 還沒有開啟「回覆留言」。要讓 Agent 回覆，請到網頁的帳號頁開啟。`, web_url: channelUrl }));
  add('not_paused', !settings.reply_paused && !activePause(ctx, { brand_id: account.brand_id, social_account_id: account.id }), () => new Problem(409, 'REPLIES_PAUSED',
    settings.reply_paused ? `Replying on this channel stopped (${settings.reply_paused.code}): ${settings.reply_paused.message} Only the owner resumes it in the web app.` : 'Publishing on this channel is paused; the owner resumes it in the web app.',
    { owner_message: settings.reply_paused ? `回覆留言已暫停：${settings.reply_paused.message}` : '這個帳號暫停發布中。', web_url: channelUrl }));
  const usage = hourUsage(ctx, account.id);
  add('hourly_limit', usage.used < settings.max_replies_per_hour, () => new Problem(429, 'REPLY_RATE_LIMITED',
    `This channel is at its limit of ${settings.max_replies_per_hour} replies per hour. Try again after ${localText(usage.frees_at, channelZone(ctx, account.id)) ?? 'an hour'} (owner's limit).`,
    { retry_after_local: localText(usage.frees_at, channelZone(ctx, account.id)), max_replies_per_hour: settings.max_replies_per_hour }));
  add('risk_confirmed', riskConfirmed(ctx, account), () => new Problem(403, 'REPLY_RISK_ACK_REQUIRED',
    'A reply is a public post. This channel has no click-Post risk confirmation from the owner, so SmartSell cannot reply on it. Tell the owner to confirm it on the channel page in the web app (代按發布).',
    { owner_message: `回覆留言等於公開發文。${channelLabel(account)} 還沒有確認「代按發布」的風險，請到網頁的帳號頁確認後再試。`, web_url: channelUrl }));
  return { post, account, settings, comment, text, checks, usage, length, max };
}

/** hub_comments_reply: a dry run without confirm; with confirm, a ledger row waiting for approval or queued for the machine. */
export function requestReply(ctx: Context, args: ReplyArgs) {
  if (args.request_id) {
    const same = ctx.list(REPLY).find(row => row.request_id === args.request_id && row.social_account_id === args.channel_id);
    if (same) return { dry_run: false, reply: replyView(ctx, same), reused: true };
  }
  const { post, account, settings, comment, text, checks, usage, length, max } = replyChecks(ctx, args);
  const agent = fromAgent(ctx);
  const mode = approvalMode(ctx, account.id);
  const needsOwner = agent && mode === 'needs_approval';
  if (args.confirm !== true) {
    return {
      dry_run: true, ok: checks.every(item => item.ok),
      would_send: { channel_id: account.id, channel: channelLabel(account), post_id: post.target.id, post_url: post.url,
        comment: comment ? { comment_ref: comment.ref, author_handle: comment.author_handle, text: String(comment.text ?? '').slice(0, 300) } : null,
        text, length, max_length: max },
      checks: checks.map(item => ({ check: item.check, ok: item.ok, ...(item.problem && { code: item.problem.code, message: item.problem.message }) })),
      approval: needsOwner ? 'owner_approval' : 'none',
      rate: { used_this_hour: usage.used, max_per_hour: settings.max_replies_per_hour, max_per_run: settings.max_replies_per_run },
      next: 'Nothing was sent or recorded. Show the owner this exact text; only after the owner agrees call comment_reply again with confirm: true and text_source.',
    };
  }
  if (agent && args.text_source !== 'owner_wrote' && args.text_source !== 'owner_approved_draft') {
    throw new Problem(422, 'REPLY_TEXT_SOURCE_REQUIRED',
      'Never invent replies. Send only text the owner wrote or a draft the owner approved: show the owner the draft first, then set text_source to owner_wrote or owner_approved_draft.');
  }
  const failed = checks.find(item => !item.ok);
  if (failed) throw failed.problem!;
  const who = requester(ctx);
  const row = ctx.create(REPLY, {
    social_account_id: account.id, post_id: post.target.id, request_id: args.request_id ?? null,
    comment: { ref: comment!.ref, external_id: comment!.external_id ?? null, permalink: comment!.permalink ?? null, author_handle: comment!.author_handle,
      author_name: comment!.author_name ?? null, text: String(comment!.text ?? '').slice(0, COMMENT_TEXT_MAX), posted_at: comment!.posted_at ?? null },
    text, text_source: agent ? args.text_source : 'owner_wrote', requested_by: who, requested_at: ctx.now,
    approval: needsOwner ? { mode, status: 'pending' } : { mode, status: agent ? 'approved' : 'not_needed', ...(agent && { approved_via: 'channel_policy' }),
      ...(!agent && { decided_by: who.id, decided_at: ctx.now, approved_via: 'requester' }) },
    status: needsOwner ? 'awaiting_approval' : 'queued', task_id: null, clicked_at: null, finished_at: null, attempt: null, owner_resolution: null,
  });
  ctx.emit('comments.reply.requested', { reply_id: row.id, social_account_id: account.id, post_id: post.target.id, status: row.status });
  if (needsOwner) {
    try {
      createOwnerAlert(ctx, { kind: 'approval_due', severity: 'normal', dedupe_key: `comment_reply:${row.id}`, post_id: post.target.id, social_account_id: account.id,
        title: `${channelLabel(account)} 有一則留言回覆等你核准`, body: `Agent 想回覆 @${String(comment!.author_handle)} 的留言：「${text.slice(0, 120)}」。到貼文頁核准或駁回；${localText(approvalDeadline(row), channelZone(ctx, account.id))} 前沒核准就不會送出。`,
        code: 'comment_reply_approval', params: { channel: channelLabel(account), author: comment!.author_handle, deadline: localText(approvalDeadline(row), channelZone(ctx, account.id)) } });
    } catch { /* an alert problem never fails the request */ }
  }
  return { dry_run: false, reply: replyView(ctx, row), reused: false };
}

// ---------- Owner decisions (person only) ----------

function replyRow(ctx: Context, id: string) {
  const row = locate(ctx, REPLY, id);
  if (!row) throw new Problem(404, 'REPLY_NOT_FOUND', `Unknown reply ${id}`);
  return row;
}

export function approveReply(ctx: Context, id: string) {
  requireHuman(ctx, 'hub_comment_replies_approve');
  const row = replyRow(ctx, id);
  if (row.status !== 'awaiting_approval') throw new Problem(409, 'REPLY_NOT_AWAITING', '這則回覆目前不需要核准');
  if (Date.parse(approvalDeadline(row)) < Date.parse(ctx.now)) {
    ctx.update(REPLY, row.id, { status: 'expired', finished_at: ctx.now, approval: { ...(row.approval as Data), status: 'expired' } });
    throw new Problem(409, 'REPLY_APPROVAL_EXPIRED', '這則回覆已過了核准期限，不會送出');
  }
  const next = ctx.update(REPLY, row.id, { status: 'queued', approval: { ...(row.approval as Data), status: 'approved', decided_by: ctx.actorId, decided_at: ctx.now } });
  return replyView(ctx, next);
}

export function rejectReply(ctx: Context, id: string, body: Data = {}) {
  requireHuman(ctx, 'hub_comment_replies_reject');
  only(body, ['reason']);
  const row = replyRow(ctx, id);
  if (row.status !== 'awaiting_approval' && row.status !== 'queued') throw new Problem(409, 'REPLY_NOT_AWAITING', '這則回覆已經在送出或已結束，不能駁回');
  const next = ctx.update(REPLY, row.id, { status: 'rejected', finished_at: ctx.now,
    approval: { ...(row.approval as Data), status: 'rejected', decided_by: ctx.actorId, decided_at: ctx.now, reason: typeof body.reason === 'string' ? body.reason.slice(0, 500) : null } });
  return replyView(ctx, next);
}

/** The reply link the owner pastes for an unknown outcome: our own reply on that platform. */
function replyLink(provider: string, raw: unknown, handle: string) {
  if (typeof raw !== 'string' || raw.length > 2048) throw invalid('url', '請貼上回覆的網址');
  let url: URL;
  try { url = new URL(raw.trim()); } catch { throw invalid('url', '這不是有效的網址'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) throw invalid('url', '請貼上 https 的網址');
  if (provider === 'x') {
    if (!['x.com', 'www.x.com', 'twitter.com', 'mobile.x.com'].includes(url.hostname)) throw invalid('url', '這不是 X 的網址');
    const match = /^\/([A-Za-z0-9_]{1,15})\/status\/(\d{1,25})/.exec(url.pathname);
    if (!match) throw invalid('url', '網址裡找不到回覆編號（/status/…）');
    if (match[1].toLowerCase() !== handle.toLowerCase()) throw invalid('url', `這則回覆不是 @${handle} 發的`);
    return { url: `https://x.com/${match[1]}/status/${match[2]}`, external_id: match[2] };
  }
  if (!['www.tiktok.com', 'tiktok.com', 'm.tiktok.com'].includes(url.hostname) || !/\/video\/\d{1,25}/.test(url.pathname)) throw invalid('url', '請貼上這則 TikTok 影片的網址');
  return { url: `https://www.tiktok.com${url.pathname}`, external_id: null };
}

export function confirmReplySent(ctx: Context, id: string, body: Data) {
  requireHuman(ctx, 'hub_comment_replies_confirm_sent');
  only(body, ['url']);
  const row = replyRow(ctx, id);
  if (row.status !== 'unknown') throw new Problem(409, 'REPLY_NOT_UNKNOWN', '只有結果不明的回覆需要確認');
  const account = ctx.get('social_account', String(row.social_account_id));
  const link = replyLink(String(account.provider), body.url, String(account.handle ?? account.external_account_id ?? ''));
  const next = ctx.update(REPLY, row.id, { status: 'sent', finished_at: row.finished_at ?? ctx.now,
    owner_resolution: { outcome: 'sent', by: ctx.actorId, at: ctx.now, url: link.url },
    attempt: { ...(row.attempt as Data ?? {}), url: link.url, external_id: link.external_id } });
  return replyView(ctx, next);
}

export function markReplyNotSent(ctx: Context, id: string) {
  requireHuman(ctx, 'hub_comment_replies_mark_not_sent');
  const row = replyRow(ctx, id);
  if (row.status !== 'unknown') throw new Problem(409, 'REPLY_NOT_UNKNOWN', '只有結果不明的回覆需要確認');
  const next = ctx.update(REPLY, row.id, { status: 'failed', owner_resolution: { outcome: 'not_sent', by: ctx.actorId, at: ctx.now },
    attempt: { ...(row.attempt as Data ?? {}), reason: 'owner_marked_not_sent' } });
  return replyView(ctx, next);
}

// ---------- Settings (person only) ----------

const SETTING_FIELDS = ['read_enabled', 'reply_enabled', 'max_replies_per_run', 'max_replies_per_hour', 'max_comments_per_read'] as const;

export function updateCommentSettings(ctx: Context, channelId: string, body: Data) {
  requireHuman(ctx, 'hub_comments_settings');
  only(body, [...SETTING_FIELDS]);
  const account = ctx.get('social_account', channelId);
  const patch: Partial<CommentSettings> & Data = {};
  for (const key of ['read_enabled', 'reply_enabled'] as const) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== 'boolean') throw invalid(key, `${key} must be true or false`);
    patch[key] = body[key] as boolean;
  }
  for (const key of ['max_replies_per_run', 'max_replies_per_hour', 'max_comments_per_read'] as const) {
    if (body[key] === undefined) continue;
    const [min, max] = COMMENT_SETTINGS_BOUNDS[key];
    if (typeof body[key] !== 'number' || !Number.isSafeInteger(body[key]) || (body[key] as number) < min || (body[key] as number) > max) {
      throw invalid(key, `${key} 需為 ${min} 到 ${max} 的整數`);
    }
    patch[key] = body[key] as number;
  }
  const before = commentSettings(ctx, account.id);
  const settings = writeCommentSettings(ctx, account.id, { ...patch, updated_at: ctx.now, updated_by: ctx.actorId });
  // Turning replying off withdraws every reply that has not reached the machine yet.
  if (before.reply_enabled && !settings.reply_enabled) {
    for (const row of ctx.list(REPLY).filter(item => item.social_account_id === account.id && ['awaiting_approval', 'queued'].includes(String(item.status)))) {
      ctx.update(REPLY, row.id, { status: 'cancelled', finished_at: ctx.now, attempt: { reason: 'reply_turned_off' } });
    }
  }
  ctx.emit('comments.settings.updated', { social_account_id: account.id, fields: Object.keys(patch) });
  return { channel_id: account.id, settings };
}

/** Clears the fail-stop pause: the owner looked at what stopped replying and resumes it. */
export function resumeReplies(ctx: Context, channelId: string) {
  requireHuman(ctx, 'hub_comments_resume_replies');
  const account = ctx.get('social_account', channelId);
  const settings = writeCommentSettings(ctx, account.id, { reply_paused: null, consecutive_failures: 0, updated_at: ctx.now, updated_by: ctx.actorId });
  return { channel_id: account.id, settings, blockers: replyBlockers(ctx, account) };
}

export { postCommentsView };
