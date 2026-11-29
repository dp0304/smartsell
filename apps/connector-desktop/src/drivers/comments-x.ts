// X comments (phase1-design E56; selectors UNVERIFIED until the owner's live check). Reading opens the post's conversation
// page and reads the visible replies below it (bounded scrolling, no clicks). Replying opens the comment's own page, checks
// it is the comment the owner chose and that this Chrome is our account, types into the inline reply box, and clicks Reply
// once after the hub's go. It then confirms our reply exists under our handle and reads back its link.
import type { CommentStopCode, ReadComment } from '../runtime/contracts.ts';
import { detectX, type Detection } from './detect.ts';
import { findStep, patternOf } from './selectors.ts';
import { checkAbort, enabled, insertLines, normalize, parseJson, pollUntil, waitStep } from './steps.ts';
import type { DriverContext, NodeRef, ResponseWatcher } from './types.ts';
import { pathOfLink, stopMessage, type CommentsDriver, type ReadInput, type ReadResult, type ReplyInput, type ReplyResult } from './comments-types.ts';

export const X_COMMENTS_VERSION = 'x-comments@2026.11.1';
const READY_MS = 20_000;
const CONFIRM_MS = 20_000;
const SCROLL_PX = 1200;

interface ArticleInfo { node: NodeRef; handle: string | null; name: string | null; text: string; postedAt: string | null; path: string | null; id: string | null; replyingTo: string | null }
type Stop = Extract<ReadResult, { kind: 'stopped' }>;

const STOP_CODES: Record<string, CommentStopCode> = { captcha: 'captcha', two_factor: 'two_factor', login_expired: 'login_expired', risk_prompt: 'risk_prompt',
  platform_error: 'platform_error', identity_mismatch: 'identity_mismatch' };
const canonical = (path: string) => `https://x.com/${path.replace(/^\//, '')}`;
const prefix = (text: string) => normalize(text).slice(0, 30);

export class XCommentsDriver implements CommentsDriver {
  readonly provider = 'x' as const;
  readonly version = X_COMMENTS_VERSION;

  async #stop(ctx: DriverContext, code: CommentStopCode, detail?: string): Promise<Stop> {
    let evidence: string[] = [];
    try { evidence = [await ctx.evidence(`comments_stop_${code}`)]; } catch { /* the stop is reported without a screenshot */ }
    return { kind: 'stopped', code, message: stopMessage(code, ctx.messages, detail), url: await ctx.page.url().catch(() => undefined), evidence_sha256: evidence };
  }

  /** A blocker or a rate-limit / suspicious-activity notice on the page, as a stop code; never touches it. */
  async #blocked(ctx: DriverContext): Promise<CommentStopCode | null> {
    const found: Detection | null = await detectX(ctx);
    if (found) return STOP_CODES[found.code] ?? 'platform_error';
    if (patternOf(ctx.selectors, 'x', 'c_rate_text').test(await ctx.page.bodyText())) return 'rate_limited';
    return null;
  }

  /** Opens a conversation page: articles, a deleted post, or a stop. */
  async #open(ctx: DriverContext, path: string): Promise<{ kind: 'ready' } | { kind: 'deleted' } | Stop> {
    checkAbort(ctx);
    await ctx.page.goto(ctx.platformUrl(path));
    const seen = await pollUntil(ctx, async () => {
      const code = await this.#blocked(ctx);
      if (code) return { kind: 'blocked' as const, code };
      if ((await findStep(ctx.page, ctx.selectors, 'x', 'xc.article')).length) return { kind: 'ready' as const };
      if (patternOf(ctx.selectors, 'x', 'c_deleted_text').test(await ctx.page.bodyText())) return { kind: 'deleted' as const };
      return null;
    }, ctx.readyTimeoutMs ?? READY_MS);
    if (!seen) return this.#stop(ctx, 'driver_outdated', 'xc.article');
    if (seen.kind === 'blocked') return this.#stop(ctx, seen.code);
    return seen;
  }

  async #info(ctx: DriverContext, node: NodeRef): Promise<ArticleInfo> {
    const one = async (step: string) => (await findStep(ctx.page, ctx.selectors, 'x', step, node))[0];
    const author = await one('xc.author');
    const authorText = author ? await ctx.page.innerText(author.node).catch(() => '') : '';
    const handle = /@([A-Za-z0-9_]{1,15})/.exec(authorText)?.[1] ?? null;
    const name = authorText.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('@')) ?? null;
    const body = await one('xc.text');
    const text = body ? await ctx.page.innerText(body.node).catch(() => '') : '';
    const time = await one('xc.time');
    const link = await one('xc.link');
    const path = link?.value ?? null;
    const replying = await one('xc.replying_to');
    return { node, handle, name, text, postedAt: time?.value && Number.isFinite(Date.parse(time.value)) ? new Date(time.value).toISOString() : null,
      path, id: path ? /\/status\/(\d{1,25})$/.exec(path)?.[1] ?? null : null,
      replyingTo: replying ? await ctx.page.innerText(replying.node).catch(() => null) : null };
  }

  async #articles(ctx: DriverContext) {
    const out: ArticleInfo[] = [];
    for (const found of await findStep(ctx.page, ctx.selectors, 'x', 'xc.article')) out.push(await this.#info(ctx, found.node));
    return out;
  }

  async #scroll(ctx: DriverContext) {
    const page = ctx.page as typeof ctx.page & { scrollBy?(dx: number, dy: number): Promise<void> };
    if (page.scrollBy) await page.scrollBy(0, SCROLL_PX);
    else await page.press('PageDown');
  }

  async readComments(ctx: DriverContext, input: ReadInput): Promise<ReadResult> {
    const opened = await this.#open(ctx, pathOfLink(input.post.url));
    if (opened.kind === 'stopped') return opened;
    if (opened.kind === 'deleted') return this.#stop(ctx, 'post_unavailable');
    const focal = input.post.external_post_id ?? /\/status\/(\d{1,25})/.exec(input.post.url)?.[1] ?? null;
    const ours = input.ourHandle?.replace(/^@/, '').toLowerCase() ?? null;
    const seen = new Map<string, ReadComment>();
    let scrolls = 0;
    let complete = false;
    while (true) {
      checkAbort(ctx);
      const before = seen.size;
      for (const article of await this.#articles(ctx)) {
        if (!article.id || !article.handle || article.id === focal || seen.has(article.id)) continue;
        const replying = article.replyingTo ? normalize(article.replyingTo).toLowerCase() : null;
        seen.set(article.id, {
          ref: article.id, external_id: article.id, permalink: article.path ? canonical(article.path) : null, author_handle: article.handle,
          author_name: article.name, text: normalize(article.text), posted_at: article.postedAt, time_text: null,
          is_ours: !!ours && article.handle.toLowerCase() === ours,
          // A reply in our post's conversation answers us unless X labels it as replying to someone else.
          reply_to_us: replying === null || (!!ours && replying.includes(`@${ours}`)), parent_ref: null,
        });
        if (seen.size >= input.max) break;
      }
      if (seen.size >= input.max) break;
      if (scrolls > 0 && seen.size === before) { complete = true; break; }
      if (scrolls >= input.maxScrolls) break;
      const count = (await findStep(ctx.page, ctx.selectors, 'x', 'xc.article')).length;
      await this.#scroll(ctx);
      scrolls++;
      // State-based wait: new articles, or the same page after 2 s (the end of the conversation).
      await pollUntil(ctx, async () => (await findStep(ctx.page, ctx.selectors, 'x', 'xc.article')).length !== count || null, 2000);
      const code = await this.#blocked(ctx);
      if (code) return this.#stop(ctx, code);
    }
    let evidence: string[] = [];
    try { evidence = [await ctx.evidence('comments_read')]; } catch { /* reading is still reported */ }
    return { kind: 'read', comments: [...seen.values()].slice(0, input.max), scrolls, complete, evidence_sha256: evidence };
  }

  // ---------- replying ----------

  #restId(creates: ResponseWatcher, since: number): { id?: string; refused?: string } {
    let refused: string | undefined;
    for (const response of creates.responses().filter(item => item.at >= since)) {
      const body = parseJson(response.body);
      const id = (body?.data as { create_tweet?: { tweet_results?: { result?: { rest_id?: string } } } } | undefined)?.create_tweet?.tweet_results?.result?.rest_id;
      if (id) return { id };
      const errors = Array.isArray(body?.errors) ? body!.errors as { message?: string }[] : [];
      if (errors.length) refused ??= String(errors[0]?.message ?? 'refused');
    }
    return refused ? { refused } : {};
  }

  /** Our reply on the page: an article by us whose text matches, other than the comment itself. */
  async #ourReply(ctx: DriverContext, ours: string, text: string, exclude: string | null) {
    for (const article of await this.#articles(ctx)) {
      if (article.id && article.id !== exclude && article.handle?.toLowerCase() === ours && normalize(article.text).startsWith(prefix(text))) return article;
    }
    return null;
  }

  async sendReply(ctx: DriverContext, input: ReplyInput): Promise<ReplyResult> {
    const { item } = input;
    const ours = input.ourHandle.replace(/^@/, '').toLowerCase();
    const commentId = item.comment.external_id ?? (/^\d{1,25}$/.test(item.comment.ref) ? item.comment.ref : null);
    const commentPath = item.comment.permalink ? pathOfLink(item.comment.permalink) : commentId ? `/${item.comment.author_handle}/status/${commentId}` : null;
    const noEvidence: string[] = [];
    if (!commentPath) return { kind: 'failed', reason: 'comment_not_found', clicked: false, evidence_sha256: noEvidence };
    const opened = await this.#open(ctx, commentPath);
    if (opened.kind === 'stopped') return { ...opened, phase: 'before_click' };
    if (opened.kind === 'deleted') return { kind: 'failed', reason: 'comment_not_found', clicked: false, evidence_sha256: [await ctx.evidence('reply_comment_missing')] };
    // The comment the owner chose: same id, same author, same text.
    const focal = await pollUntil(ctx, async () => (await this.#articles(ctx)).find(article => article.id === commentId) ?? null, 8000);
    if (!focal || focal.handle?.toLowerCase() !== item.comment.author_handle.toLowerCase() || !normalize(focal.text).startsWith(prefix(item.comment.text))) {
      return { kind: 'failed', reason: 'comment_not_found', clicked: false, evidence_sha256: [await ctx.evidence('reply_comment_mismatch')] };
    }
    // This Chrome must be signed in as our account.
    const identity = (await waitStep(ctx, 'x', 'x.identity', 5000))[0]?.value?.toLowerCase();
    if (!identity) return { ...await this.#stop(ctx, 'driver_outdated', 'x.identity'), phase: 'before_click' };
    if (identity !== ours) return { ...await this.#stop(ctx, 'identity_mismatch'), phase: 'before_click' };
    const box = (await waitStep(ctx, 'x', 'xc.reply_box', 8000))[0];
    if (!box) {
      if (patternOf(ctx.selectors, 'x', 'c_restricted_text').test(await ctx.page.bodyText())) {
        return { kind: 'failed', reason: 'replies_restricted', clicked: false, evidence_sha256: [await ctx.evidence('reply_restricted')] };
      }
      return { ...await this.#stop(ctx, 'driver_outdated', 'xc.reply_box'), phase: 'before_click' };
    }
    await ctx.page.click(box.node);
    await insertLines(ctx, item.text);
    const typed = (await findStep(ctx.page, ctx.selectors, 'x', 'xc.reply_box'))[0];
    if (!typed || normalize(await ctx.page.innerText(typed.node).catch(() => '')) !== normalize(item.text)) {
      return { kind: 'failed', reason: 'text_rejected', clicked: false, evidence_sha256: [await ctx.evidence('reply_text_rejected')] };
    }
    const button = (await waitStep(ctx, 'x', 'xc.reply_button', 5000, { accept: async found => {
      const usable = [];
      for (const entry of found) if (await enabled(ctx, entry.node)) usable.push(entry);
      return usable;
    } }))[0];
    if (!button || !await ctx.page.clickable(button.node)) return { ...await this.#stop(ctx, 'driver_outdated', 'xc.reply_button'), phase: 'before_click' };
    const before = await ctx.evidence('reply_before_click');
    const creates = ctx.page.watchResponses(patternOf(ctx.selectors, 'x', 'create_tweet_url'));
    try {
      const known = (await findStep(ctx.page, ctx.selectors, 'x', 'xc.toast')).map(entry => entry.node.backendNodeId);
      if (!await input.onBeforeClick()) return { kind: 'skipped' };
      const clickedAt = ctx.now();
      try { await ctx.page.click(button.node); }
      catch { return { kind: 'unknown', reason: 'click_error', evidence_sha256: [before] }; }
      const seen = await pollUntil(ctx, async () => {
        const answer = this.#restId(creates, clickedAt);
        if (answer.id) return { kind: 'posted' as const, id: answer.id };
        const toast = (await findStep(ctx.page, ctx.selectors, 'x', 'xc.toast')).find(entry => !known.includes(entry.node.backendNodeId));
        if (toast) return { kind: 'posted' as const, id: toast.matched === 'primary' ? toast.value ?? undefined : undefined };
        const code = await this.#blocked(ctx);
        if (code) return { kind: 'blocked' as const, code };
        if (answer.refused) return { kind: 'refused' as const, message: answer.refused };
        if (patternOf(ctx.selectors, 'x', 'c_refused_text').test(await ctx.page.bodyText())) return { kind: 'refused' as const, message: 'refused' };
        return null;
      }, ctx.readyTimeoutMs ?? CONFIRM_MS);
      if (seen?.kind === 'blocked') return { ...await this.#stop(ctx, seen.code), phase: 'after_click' };
      const after = await ctx.evidence('reply_after_click').catch(() => null);
      const evidence = [before, ...(after ? [after] : [])];
      const id = seen?.kind === 'posted' ? seen.id ?? this.#restId(creates, clickedAt).id : undefined;
      // Confirmation: the reply exists under our handle. By its id when X named it, else on the comment's page.
      if (id) {
        await ctx.page.goto(ctx.platformUrl(`/${ours}/status/${id}`));
        const mine = await pollUntil(ctx, async () => (await this.#articles(ctx)).find(article => article.id === id && article.handle?.toLowerCase() === ours
          && normalize(article.text).startsWith(prefix(item.text))) ?? null, 10_000);
        if (mine) return { kind: 'sent', url: canonical(`${ours}/status/${id}`), external_id: id, evidence_sha256: evidence };
      }
      await ctx.page.goto(ctx.platformUrl(commentPath));
      const code = await pollUntil(ctx, async () => (await this.#blocked(ctx)) ?? ((await findStep(ctx.page, ctx.selectors, 'x', 'xc.article')).length ? 'ready' : null), 10_000);
      if (code && code !== 'ready') return { ...await this.#stop(ctx, code), phase: 'after_click' };
      const mine = await pollUntil(ctx, () => this.#ourReply(ctx, ours, item.text, commentId), 5000);
      if (mine?.id) return { kind: 'sent', url: canonical(`${ours}/status/${mine.id}`), external_id: mine.id, evidence_sha256: evidence };
      if (seen?.kind === 'refused') return { kind: 'failed', reason: 'refused', clicked: true, message: seen.message.slice(0, 200), evidence_sha256: evidence };
      return { kind: 'unknown', reason: 'not_confirmed', evidence_sha256: evidence };
    } finally {
      creates.stop();
    }
  }
}
