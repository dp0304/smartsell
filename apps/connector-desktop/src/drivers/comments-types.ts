// Comment drivers (phase1-design E56). Reading never types, clicks a post control or changes anything on the account: it
// opens the post, opens the comment panel if the page keeps it closed, scrolls a bounded amount and reads. Replying types
// one reply and clicks Reply at most once, only after onBeforeClick() returned true (the hub said go). Every sign-in wall,
// captcha, verification, rate-limit or "suspicious activity" screen stops the task: the driver takes a screenshot, never
// interacts with that screen, and never retries.
import { createHash } from 'node:crypto';
import type { CommentPostRef, CommentStopCode, DriverProvider, ReadComment, ReplyItem } from '../runtime/contracts.ts';
import type { DriverContext } from './types.ts';
import { normalize } from './steps.ts';

export interface ReadInput { post: CommentPostRef; ourHandle: string | null; max: number; maxScrolls: number }
export type ReadResult =
  | { kind: 'read'; comments: ReadComment[]; scrolls: number; complete: boolean; evidence_sha256: string[] }
  | { kind: 'stopped'; code: CommentStopCode; message: string; url?: string; evidence_sha256: string[] };

export interface ReplyInput {
  item: ReplyItem; ourHandle: string;
  /** Asks the hub (reply_clicking); true means click now. False: nothing was clicked and the reply is left for later. */
  onBeforeClick(): Promise<boolean>;
}
export type ReplyFailure = 'comment_not_found' | 'replies_restricted' | 'text_rejected' | 'refused' | 'comments_off';
export type ReplyResult =
  | { kind: 'sent'; url: string; external_id: string | null; evidence_sha256: string[] }
  /** Before the click, or after it with proof the platform refused and our reply is not there. */
  | { kind: 'failed'; reason: ReplyFailure; clicked: boolean; message?: string; evidence_sha256: string[] }
  /** Clicked, but the reply could not be confirmed under our handle: the owner decides; never retried. */
  | { kind: 'unknown'; reason: string; evidence_sha256: string[] }
  | { kind: 'skipped' }
  | { kind: 'stopped'; code: CommentStopCode; message: string; phase: 'before_click' | 'after_click'; url?: string; evidence_sha256: string[] };

export interface CommentsDriver {
  readonly provider: DriverProvider;
  readonly version: string;
  readComments(ctx: DriverContext, input: ReadInput): Promise<ReadResult>;
  sendReply(ctx: DriverContext, input: ReplyInput): Promise<ReplyResult>;
}

/** A stable reference for a comment the page shows no id for: the same author, text and parent give the same ref. */
export function hashRef(provider: string, author: string, text: string, parent: string | null) {
  return `h-${createHash('sha256').update(JSON.stringify([provider, author.toLowerCase(), normalize(text), parent ?? ''])).digest('hex').slice(0, 24)}`;
}

/** The platform path of a post link (https://x.com/a/status/1 → /a/status/1), so test mode opens it on the fixture origin. */
export function pathOfLink(url: string) {
  try { const parsed = new URL(url); return parsed.pathname + parsed.search; } catch { return url.startsWith('/') ? url : `/${url}`; }
}

/** zh-Hant owner sentence for a stop (§8.10 style: machine, channel, what to do; SmartSell never works around it). */
export function stopMessage(code: CommentStopCode, messages: DriverContext['messages'], detail?: string) {
  const where = `${messages.machine} 的 ${messages.channel}`;
  const text: Record<CommentStopCode, string> = {
    captcha: `${where} 出現驗證碼。請到 ${messages.machine} 的 SmartSell Chrome 視窗自己完成；SmartSell 不會操作驗證碼。`,
    two_factor: `${where} 要求二次驗證。請到 ${messages.machine} 的 SmartSell Chrome 視窗自己完成。`,
    login_expired: `${where} 沒有登入（或登入過期）。請到 ${messages.machine} 重新登入。`,
    identity_mismatch: `${messages.machine} 的 Chrome 登入的不是 ${messages.channel}。請切回正確的帳號。`,
    risk_prompt: `${where} 顯示了帳號安全或可疑活動的提示。請到 ${messages.machine} 查看並自己處理。`,
    rate_limited: `${where} 顯示操作太頻繁或已達上限。先停下，過一段時間再由你決定是否恢復。`,
    platform_error: `${where} 的頁面出錯了。`,
    driver_outdated: `${where} 的留言頁面可能改版，找不到${detail ? `「${detail}」` : '需要的元素'}。`,
    chrome_unavailable: `${messages.machine} 的 Chrome 無法開啟。`,
    profile_in_use: `${messages.machine} 的這個 Chrome 設定檔正被其他視窗使用。`,
    post_unavailable: `${where} 的這則貼文打不開（可能已刪除）。`,
    consecutive_failures: `${where} 連續幾則回覆沒有成功。`,
  };
  return text[code];
}
