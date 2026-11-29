// Operations of comments on published posts (phase1-design E56). Full hub_* / views_* names (§4.6). Agent-callable: the
// two reads, asking for a read, and asking for a reply (dry run unless confirm). Person only (HUMAN_ONLY, and requireHuman
// inside each as defence in depth): settings, approve / reject, the outcome of an unknown reply, resuming after fail-stop.
import { ADMIN, READ, WRITE, type Operation } from '@smartsell/contracts';
import { channelCommentsView, postCommentsView } from './comments-model.js';
import { approveReply, confirmReplySent, markReplyNotSent, rejectReply, requestRead, requestReply, resumeReplies, updateCommentSettings, type ReplyArgs } from './comments.js';
import { parseToolArgs } from './schemas.js';

export const commentOperations: Operation[] = [
  { method: 'GET', path: '/views/comments/posts/:id', name: 'views_post_comments', roles: READ,
    summary: 'Read the comments SmartSell read on one published post, the last read and the replies to them',
    run: (ctx, input) => postCommentsView(ctx, input.params.id!) },
  { method: 'GET', path: '/views/comments/channels/:id', name: 'views_channel_comments', roles: READ,
    summary: "Read a channel's comment settings, reply limits and its reply ledger",
    run: (ctx, input) => channelCommentsView(ctx, input.params.id!) },
  { method: 'POST', path: '/hub/posts/:id/comments/read', name: 'hub_comments_read', roles: WRITE,
    summary: "Ask the channel's machine to read the visible comments of a published post (read-only)",
    run: (ctx, input) => requestRead(ctx, input.params.id!, input.body) },
  { method: 'POST', path: '/hub/posts/:id/comments/reply', name: 'hub_comments_reply', roles: WRITE,
    summary: 'Reply to one comment: a dry run unless confirm is true; confirmed replies follow the channel risk confirmation, approval mode and limits',
    run: (ctx, input) => requestReply(ctx, parseToolArgs('comment_reply', { ...input.body, post_id: input.params.id }) as ReplyArgs) },
  { method: 'PATCH', path: '/hub/channels/:id/comments', name: 'hub_comments_settings', roles: ADMIN,
    summary: 'Turn comment reading and replying on or off for a channel and set its reply limits (person only)',
    run: (ctx, input) => updateCommentSettings(ctx, input.params.id!, input.body) },
  { method: 'POST', path: '/hub/channels/:id/comments/resume', name: 'hub_comments_resume_replies', roles: ADMIN,
    summary: 'Resume replying on a channel after a fail-stop (person only)',
    run: (ctx, input) => resumeReplies(ctx, input.params.id!) },
  { method: 'POST', path: '/hub/comment-replies/:id/approve', name: 'hub_comment_replies_approve', roles: ADMIN,
    summary: 'Approve a reply an Agent asked to send (person only)',
    run: (ctx, input) => approveReply(ctx, input.params.id!) },
  { method: 'POST', path: '/hub/comment-replies/:id/reject', name: 'hub_comment_replies_reject', roles: ADMIN,
    summary: 'Reject a reply waiting for approval (person only)',
    run: (ctx, input) => rejectReply(ctx, input.params.id!, input.body) },
  { method: 'POST', path: '/hub/comment-replies/:id/confirm-sent', name: 'hub_comment_replies_confirm_sent', roles: ADMIN,
    summary: 'Confirm that a reply whose result was unknown did go out, with its link (person only)',
    run: (ctx, input) => confirmReplySent(ctx, input.params.id!, input.body) },
  { method: 'POST', path: '/hub/comment-replies/:id/not-sent', name: 'hub_comment_replies_mark_not_sent', roles: ADMIN,
    summary: 'Confirm that a reply whose result was unknown did not go out (person only)',
    run: (ctx, input) => markReplyNotSent(ctx, input.params.id!) },
];

/** The person-only names (operations.ts HUMAN_ONLY lists the same). */
export const COMMENT_HUMAN_ONLY = ['hub_comments_settings', 'hub_comments_resume_replies', 'hub_comment_replies_approve', 'hub_comment_replies_reject',
  'hub_comment_replies_confirm_sent', 'hub_comment_replies_mark_not_sent'] as const;
