// Comments on posts SmartSell published (phase1-design E56). Reading is read-only; replying writes in public and is
// guarded like posting: dry run by default, the channel's click-Post risk confirmation, its approval mode, hub-enforced
// rate limits, a ledger of every attempt, fail-stop on any challenge, and an unknown outcome that is never retried.
//
// The Worker runs these as comment tasks on their own signed device routes (/api/v1/device/comments/*), not through the
// publish job engine: they are short, never scheduled, need no go/offline-go/lateness rules, and must yield to posting.
// Their kinds are the names §3.5 reserved for them (RESERVED_JOB_KINDS).
import type { DriverProvider, JobChannel } from './phase1.js';

export const COMMENT_TASK_KINDS = ['read_comments', 'send_reply'] as const;
export type CommentTaskKind = typeof COMMENT_TASK_KINDS[number];

/** Per-channel owner settings. Reading is on by default; replying is off until the owner turns it on. */
export interface CommentSettings {
  read_enabled: boolean;
  reply_enabled: boolean;
  /** Most replies the Worker sends for one channel in one run. */
  max_replies_per_run: number;
  /** Most replies (clicked or waiting) for one channel in any 60 minutes. */
  max_replies_per_hour: number;
  /** Most comments one read keeps (it scrolls a bounded amount to get them). */
  max_comments_per_read: number;
  /** Set by fail-stop; only the owner clears it (hub_comments_resume_replies). */
  reply_paused: null | { code: CommentStopCode; message: string; at: string };
  consecutive_failures: number;
  updated_at: string | null;
}
export const COMMENT_SETTINGS_DEFAULT: Omit<CommentSettings, 'updated_at'> = {
  read_enabled: true, reply_enabled: false, max_replies_per_run: 5, max_replies_per_hour: 20, max_comments_per_read: 50,
  reply_paused: null, consecutive_failures: 0,
};
/** Inclusive bounds the owner may set. */
export const COMMENT_SETTINGS_BOUNDS = {
  max_replies_per_run: [1, 10], max_replies_per_hour: [1, 60], max_comments_per_read: [10, 100],
} as const satisfies Record<string, readonly [number, number]>;

/** A new reply run for a channel starts at least this long after its previous run ended. */
export const REPLY_RUN_GAP_MS = 10 * 60_000;
/** Fail-stop: this many failed or unknown replies in a row stop the run and pause replying on the channel. */
export const REPLY_FAILSTOP_CONSECUTIVE = 3;
/** An agent-requested reply waiting for the owner's approval lapses after this long. */
export const REPLY_APPROVAL_TTL_MS = 24 * 3_600_000;
/** A read scrolls at most this many times (each scroll one viewport). */
export const COMMENT_READ_MAX_SCROLLS = 8;
/** Reply length: X counts weighted characters (xWeightedLength), TikTok plain characters. */
export const REPLY_MAX_LENGTH: Record<DriverProvider, number> = { x: 280, tiktok: 150 };
export const COMMENT_TEXT_MAX = 2000;

/** Why a comment task stopped. All of them stop the whole run; a reply run also pauses replying until the owner resumes. */
export type CommentStopCode = 'captcha' | 'two_factor' | 'login_expired' | 'identity_mismatch' | 'risk_prompt' | 'rate_limited'
  | 'platform_error' | 'driver_outdated' | 'chrome_unavailable' | 'profile_in_use' | 'post_unavailable' | 'consecutive_failures';
export const COMMENT_STOP_CODES: readonly CommentStopCode[] = ['captcha', 'two_factor', 'login_expired', 'identity_mismatch', 'risk_prompt',
  'rate_limited', 'platform_error', 'driver_outdated', 'chrome_unavailable', 'profile_in_use', 'post_unavailable', 'consecutive_failures'];

export interface CommentPostRef { post_id: string; url: string; external_post_id: string | null }
/** What the Worker knows about the comment it replies to (from the last read). */
export interface CommentTarget {
  ref: string; external_id: string | null; permalink: string | null; author_handle: string; text: string; posted_at: string | null;
}
export interface ReadCommentsPayload {
  schema: 'smartsell.worker.read_comments.v1'; provider: DriverProvider; channel: JobChannel; post: CommentPostRef;
  max_comments: number; max_scrolls: number;
}
export interface ReplyItem { reply_id: string; post: CommentPostRef; comment: CommentTarget; text: string }
export interface SendReplyPayload {
  schema: 'smartsell.worker.send_reply.v1'; provider: DriverProvider; channel: JobChannel; replies: ReplyItem[];
  /** REPLY_FAILSTOP_CONSECUTIVE minus the channel's failures already in a row. */
  stop_after_failures: number;
}
export interface CommentTaskEnvelope {
  task_id: string; kind: CommentTaskKind; lease: number; lease_expires_at: string; payload: ReadCommentsPayload | SendReplyPayload;
}

export interface CommentsNextRequest {
  /** Channels whose post is being prepared or published on this machine right now (the Worker yields to posting). */
  busy_channel_ids: string[];
  /** Providers this Worker has comment drivers for. */
  providers: DriverProvider[];
}
export interface CommentsNextResponse { task: CommentTaskEnvelope | null; poll_ms: number; server_time: string }

/** One comment as read on the page. `ref` is the platform id when the page shows one, else a stable hash. */
export interface ReadComment {
  ref: string; external_id: string | null; permalink: string | null; author_handle: string; author_name: string | null; text: string;
  posted_at: string | null; time_text: string | null; reply_to_us: boolean; is_ours: boolean; parent_ref: string | null;
}

export type ReplyOutcomeKind = 'sent' | 'failed' | 'unknown' | 'skipped';
export type CommentsReport =
  | { task_id: string; lease: number; event: 'read_done'; comments: ReadComment[]; scrolls: number; complete: boolean; evidence_sha256: string[] }
  /** Asked before the click; the Worker clicks only after the hub answered go: true (the hub then knows a click may follow). */
  | { task_id: string; lease: number; event: 'reply_clicking'; reply_id: string }
  | { task_id: string; lease: number; event: 'reply_outcome'; reply_id: string; outcome: ReplyOutcomeKind; clicked: boolean; reason?: string;
    url?: string | null; external_id?: string | null; evidence_sha256: string[] }
  | { task_id: string; lease: number; event: 'stopped'; code: CommentStopCode; message: string; phase: 'before_click' | 'after_click'; reply_id?: string;
    url?: string; evidence_sha256: string[] }
  | { task_id: string; lease: number; event: 'done' };
export type CommentsReportAnswer = { accepted: true; go?: boolean; reason?: string } | { accepted: false; reason: string };

/** Ledger status of one reply. `unknown` waits for the owner (confirm sent / not sent) and is never sent again automatically. */
export type ReplyStatus = 'awaiting_approval' | 'queued' | 'sending' | 'sent' | 'failed' | 'unknown' | 'rejected' | 'expired' | 'stopped' | 'cancelled';
export const REPLY_FINAL_STATUSES: readonly ReplyStatus[] = ['sent', 'failed', 'rejected', 'expired', 'stopped', 'cancelled'];
