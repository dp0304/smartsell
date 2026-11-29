// TikTok comments (phase1-design E56; selectors UNVERIFIED until the owner's live check). Reading opens the video page,
// opens the comment panel when the page keeps it closed (a view toggle, nothing on the account changes), and reads the
// visible comments and their shown replies with bounded scrolling. TikTok shows no comment ids or links, so a comment's
// ref is a hash of its author, text and parent. Replying finds that comment again, presses its Reply link, types, and
// clicks Post once after the hub's go; it then confirms our reply appears under the comment with our handle.
import type { CommentStopCode, ReadComment } from '../runtime/contracts.ts';
import { detectTikTok } from './detect.ts';
import { findStep, patternOf } from './selectors.ts';
import { checkAbort, enabled, insertLines, normalize, pollUntil, waitStep } from './steps.ts';
import type { DriverContext, NodeRef } from './types.ts';
import { hashRef, pathOfLink, stopMessage, type CommentsDriver, type ReadInput, type ReadResult, type ReplyInput, type ReplyResult } from './comments-types.ts';

export const TIKTOK_COMMENTS_VERSION = 'tiktok-comments@2026.11.1';
const READY_MS = 20_000;
const CONFIRM_MS = 15_000;
const SCROLL_PX = 1000;

type Stop = Extract<ReadResult, { kind: 'stopped' }>;
interface Entry { node: NodeRef; handle: string | null; name: string | null; text: string; timeText: string | null; ref: string | null; parentRef: string | null; top: NodeRef }

const STOP_CODES: Record<string, CommentStopCode> = { captcha: 'captcha', two_factor: 'two_factor', login_expired: 'login_expired', risk_prompt: 'risk_prompt',
  platform_error: 'platform_error', identity_mismatch: 'identity_mismatch' };
const prefix = (text: string) => normalize(text).slice(0, 30);

export class TikTokCommentsDriver implements CommentsDriver {
  readonly provider = 'tiktok' as const;
  readonly version = TIKTOK_COMMENTS_VERSION;

  async #stop(ctx: DriverContext, code: CommentStopCode, detail?: string): Promise<Stop> {
    let evidence: string[] = [];
    try { evidence = [await ctx.evidence(`comments_stop_${code}`)]; } catch { /* the stop is reported without a screenshot */ }
    return { kind: 'stopped', code, message: stopMessage(code, ctx.messages, detail), url: await ctx.page.url().catch(() => undefined), evidence_sha256: evidence };
  }

  async #blocked(ctx: DriverContext): Promise<CommentStopCode | null> {
    const found = await detectTikTok(ctx);
    if (found) return STOP_CODES[found.code] ?? 'platform_error';
    if (patternOf(ctx.selectors, 'tiktok', 'c_rate_text').test(await ctx.page.bodyText())) return 'rate_limited';
    return null;
  }

  async #has(ctx: DriverContext, step: string, within?: NodeRef) { return (await findStep(ctx.page, ctx.selectors, 'tiktok', step, within)).length > 0; }

  /** Opens the video and its comment panel: comments, an empty or switched-off list, or a stop. */
  async #open(ctx: DriverContext, path: string): Promise<{ kind: 'ready' | 'empty' | 'off' } | Stop> {
    checkAbort(ctx);
    await ctx.page.goto(ctx.platformUrl(path));
    let toggled = false;
    const seen = await pollUntil(ctx, async () => {
      const code = await this.#blocked(ctx);
      if (code) return { kind: 'blocked' as const, code };
      if (await this.#has(ctx, 'ttc.item')) return { kind: 'ready' as const };
      const text = await ctx.page.bodyText();
      if (patternOf(ctx.selectors, 'tiktok', 'c_disabled_text').test(text)) return { kind: 'off' as const };
      if (patternOf(ctx.selectors, 'tiktok', 'c_empty_text').test(text) && await this.#has(ctx, 'ttc.input')) return { kind: 'empty' as const };
      // The comment panel is closed on some layouts: open it once (a view toggle; it changes nothing on the account).
      if (!toggled) {
        const toggle = (await findStep(ctx.page, ctx.selectors, 'tiktok', 'ttc.panel_toggle'))[0];
        if (toggle) { toggled = true; await ctx.page.click(toggle.node).catch(() => {}); }
      }
      return null;
    }, ctx.readyTimeoutMs ?? READY_MS);
    if (!seen) return this.#stop(ctx, 'driver_outdated', 'ttc.item');
    if (seen.kind === 'blocked') return this.#stop(ctx, seen.code);
    return seen;
  }

  async #fields(ctx: DriverContext, node: NodeRef, textStep: 'ttc.text1' | 'ttc.text2') {
    const one = async (step: string) => (await findStep(ctx.page, ctx.selectors, 'tiktok', step, node))[0];
    const link = await one('ttc.author_link');
    const name = await one('ttc.author_name');
    const body = await one(textStep);
    const time = await one('ttc.time');
    return { handle: link?.value ?? null, name: name ? normalize(await ctx.page.innerText(name.node).catch(() => '')) || null : null,
      text: body ? await ctx.page.innerText(body.node).catch(() => '') : '', timeText: time ? normalize(await ctx.page.innerText(time.node).catch(() => '')) || null : null };
  }

  /** Every visible comment and shown reply, top-level first, each with its ref. */
  async #entries(ctx: DriverContext): Promise<Entry[]> {
    const out: Entry[] = [];
    for (const item of await findStep(ctx.page, ctx.selectors, 'tiktok', 'ttc.item')) {
      const top = await this.#fields(ctx, item.node, 'ttc.text1');
      const topRef = top.handle ? hashRef('tiktok', top.handle, top.text, null) : null;
      out.push({ node: item.node, ...top, ref: topRef, parentRef: null, top: item.node });
      for (const reply of await findStep(ctx.page, ctx.selectors, 'tiktok', 'ttc.reply_item', item.node)) {
        const fields = await this.#fields(ctx, reply.node, 'ttc.text2');
        out.push({ node: reply.node, ...fields, ref: fields.handle && topRef ? hashRef('tiktok', fields.handle, fields.text, topRef) : null, parentRef: topRef, top: item.node });
      }
    }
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
    const ours = input.ourHandle?.replace(/^@/, '').toLowerCase() ?? null;
    const seen = new Map<string, ReadComment>();
    let scrolls = 0;
    let complete = opened.kind !== 'ready';
    while (opened.kind === 'ready') {
      checkAbort(ctx);
      const before = seen.size;
      const entries = await this.#entries(ctx);
      const owner = new Map(entries.filter(entry => !entry.parentRef && entry.ref).map(entry => [entry.ref!, entry.handle?.toLowerCase() === ours]));
      for (const entry of entries) {
        if (!entry.ref || !entry.handle || seen.has(entry.ref)) continue;
        seen.set(entry.ref, {
          ref: entry.ref, external_id: null, permalink: null, author_handle: entry.handle, author_name: entry.name, text: normalize(entry.text),
          posted_at: null, time_text: entry.timeText, is_ours: !!ours && entry.handle.toLowerCase() === ours,
          // Top-level comments answer our video; a reply answers us when it is under one of our comments.
          reply_to_us: entry.parentRef === null || owner.get(entry.parentRef) === true, parent_ref: entry.parentRef,
        });
        if (seen.size >= input.max) break;
      }
      if (seen.size >= input.max) break;
      if (scrolls > 0 && seen.size === before) { complete = true; break; }
      if (scrolls >= input.maxScrolls) break;
      const count = (await findStep(ctx.page, ctx.selectors, 'tiktok', 'ttc.item')).length;
      await this.#scroll(ctx);
      scrolls++;
      await pollUntil(ctx, async () => (await findStep(ctx.page, ctx.selectors, 'tiktok', 'ttc.item')).length !== count || null, 2000);
      const code = await this.#blocked(ctx);
      if (code) return this.#stop(ctx, code);
    }
    let evidence: string[] = [];
    try { evidence = [await ctx.evidence('comments_read')]; } catch { /* reading is still reported */ }
    return { kind: 'read', comments: [...seen.values()].slice(0, input.max), scrolls, complete, evidence_sha256: evidence };
  }

  // ---------- replying ----------

  /** The comment the owner chose, found again by author and text (bounded scrolling). */
  async #find(ctx: DriverContext, author: string, text: string): Promise<Entry | null> {
    for (let scroll = 0; scroll <= 8; scroll++) {
      const match = (await this.#entries(ctx)).find(entry => entry.handle?.toLowerCase() === author.toLowerCase() && normalize(entry.text).startsWith(prefix(text)));
      if (match) return match;
      await this.#scroll(ctx);
      await ctx.sleep(400).catch(() => {});
    }
    return null;
  }

  async #ourReply(ctx: DriverContext, top: NodeRef, ours: string, text: string) {
    for (const reply of await findStep(ctx.page, ctx.selectors, 'tiktok', 'ttc.reply_item', top)) {
      const fields = await this.#fields(ctx, reply.node, 'ttc.text2');
      if (fields.handle?.toLowerCase() === ours && normalize(fields.text).startsWith(prefix(text))) return reply;
    }
    return null;
  }

  async sendReply(ctx: DriverContext, input: ReplyInput): Promise<ReplyResult> {
    const { item } = input;
    const ours = input.ourHandle.replace(/^@/, '').toLowerCase();
    const path = pathOfLink(item.post.url);
    const opened = await this.#open(ctx, path);
    if (opened.kind === 'stopped') return { ...opened, phase: 'before_click' };
    if (opened.kind === 'off') return { kind: 'failed', reason: 'comments_off', clicked: false, evidence_sha256: [await ctx.evidence('reply_comments_off')] };
    const identity = (await waitStep(ctx, 'tiktok', 'ttc.identity', 5000))[0]?.value?.toLowerCase();
    if (!identity) return { ...await this.#stop(ctx, 'driver_outdated', 'ttc.identity'), phase: 'before_click' };
    if (identity !== ours) return { ...await this.#stop(ctx, 'identity_mismatch'), phase: 'before_click' };
    const target = opened.kind === 'ready' ? await this.#find(ctx, item.comment.author_handle, item.comment.text) : null;
    if (!target) return { kind: 'failed', reason: 'comment_not_found', clicked: false, evidence_sha256: [await ctx.evidence('reply_comment_missing')] };
    const link = (await findStep(ctx.page, ctx.selectors, 'tiktok', 'ttc.reply_link', target.node))[0];
    if (!link) return { ...await this.#stop(ctx, 'driver_outdated', 'ttc.reply_link'), phase: 'before_click' };
    await ctx.page.click(link.node);
    const box = (await waitStep(ctx, 'tiktok', 'ttc.input', 5000))[0];
    if (!box) return { ...await this.#stop(ctx, 'driver_outdated', 'ttc.input'), phase: 'before_click' };
    await ctx.page.click(box.node);
    await insertLines(ctx, item.text);
    const typed = (await findStep(ctx.page, ctx.selectors, 'tiktok', 'ttc.input'))[0];
    if (!typed || normalize(await ctx.page.innerText(typed.node).catch(() => '')) !== normalize(item.text)) {
      return { kind: 'failed', reason: 'text_rejected', clicked: false, evidence_sha256: [await ctx.evidence('reply_text_rejected')] };
    }
    const post = (await waitStep(ctx, 'tiktok', 'ttc.post', 5000, { accept: async found => {
      const usable = [];
      for (const entry of found) if (await enabled(ctx, entry.node)) usable.push(entry);
      return usable;
    } }))[0];
    if (!post || !await ctx.page.clickable(post.node)) return { ...await this.#stop(ctx, 'driver_outdated', 'ttc.post'), phase: 'before_click' };
    const before = await ctx.evidence('reply_before_click');
    if (!await input.onBeforeClick()) return { kind: 'skipped' };
    try { await ctx.page.click(post.node); }
    catch { return { kind: 'unknown', reason: 'click_error', evidence_sha256: [before] }; }
    const seen = await pollUntil(ctx, async () => {
      const code = await this.#blocked(ctx);
      if (code) return { kind: 'blocked' as const, code };
      if (await this.#ourReply(ctx, target.top, ours, item.text)) return { kind: 'posted' as const };
      if (patternOf(ctx.selectors, 'tiktok', 'c_refused_text').test(await ctx.page.bodyText())) return { kind: 'refused' as const };
      return null;
    }, ctx.readyTimeoutMs ?? CONFIRM_MS);
    if (seen?.kind === 'blocked') return { ...await this.#stop(ctx, seen.code), phase: 'after_click' };
    const after = await ctx.evidence('reply_after_click').catch(() => null);
    const evidence = [before, ...(after ? [after] : [])];
    const url = `https://www.tiktok.com${path}`;
    if (seen?.kind === 'posted') return { kind: 'sent', url, external_id: null, evidence_sha256: evidence };
    // Look once more on a fresh copy of the page before deciding (the list may re-render after posting).
    const again = await this.#open(ctx, path);
    if (again.kind === 'stopped') return { ...again, phase: 'after_click' };
    const found = again.kind === 'ready' ? await this.#find(ctx, item.comment.author_handle, item.comment.text) : null;
    if (found && await this.#ourReply(ctx, found.top, ours, item.text)) return { kind: 'sent', url, external_id: null, evidence_sha256: evidence };
    if (seen?.kind === 'refused') return { kind: 'failed', reason: 'refused', clicked: true, evidence_sha256: evidence };
    return { kind: 'unknown', reason: 'not_confirmed', evidence_sha256: evidence };
  }
}
