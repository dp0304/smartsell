// E54: TikTok Studio steps beyond Post — the owner's custom cover (cover editor → Upload cover → Confirm, read back from the
// preview) and draft mode (「Save draft」 instead of Post). Every selector and text here is data in selectors.json and is
// UNVERIFIED on the live site until the owner runs a live check; the fixture pages only model what public uploader code
// describes. The driver never clicks Post in draft mode, clicks Save draft at most once and only after onBeforeClick, and
// confirms a draft only from TikTok's own visible signal: a new toast, or a new row in the drafts list.
import { detectTikTok, toBlocker } from './detect.ts';
import { normalizeCover } from './cover-image.ts';
import { cleanPlatformText, clipPlatformText } from './platform-message.ts';
import { findEvery, findStep, pathOf, patternOf } from './selectors.ts';
import { enabled, normalize, pollUntil, waitStep } from './steps.ts';
import type { DriverBlocker, DriverContext, PublishOptions, PublishOutcome } from './types.ts';

const COVER_EDITOR_MS = 8_000;
const COVER_APPLY_MS = 15_000;
const DRAFT_SIGNAL_MS = 20_000;
const DRAFT_LIST_MS = 10_000;

export type CoverStep = { status: 'set' | 'skipped' | 'none' } | { status: 'failed'; blocker: DriverBlocker };

async function coverFailed(ctx: DriverContext, step: string): Promise<CoverStep> {
  const blocker = await toBlocker(ctx, 'cover_failed', 'before_submit', { step, field: 'tt.cover_editor' });
  // Close the editor without choosing anything (Escape only); the filled form stays for the owner to look at.
  await ctx.page.press('Escape').catch(() => {});
  return { status: 'failed', blocker };
}

/**
 * The cover step, after the video finished uploading and before anything is posted. 'failed' stops the post before Post
 * (cover_failed, owner resume with or without the cover): a post never goes out silently without the requested cover.
 * Public reports say TikTok may still discard an uploaded cover on its servers; the page read-back cannot see that.
 */
export async function setTikTokCover(ctx: DriverContext): Promise<CoverStep> {
  if (!ctx.coverPath) return { status: 'none' };
  if (ctx.skipCover) { ctx.log('tt.cover', { skipped: 'owner_resumed_without_cover' }); return { status: 'skipped' }; }
  const normalized = await normalizeCover(ctx.page, ctx.coverPath);
  ctx.log('tt.cover_normalize', normalized.ok ? { crop: normalized.crop, source: normalized.source, bytes: normalized.bytes } : { fallback: 'original', reason: normalized.reason });
  const previewOf = async () => (await findStep(ctx.page, ctx.selectors, 'tiktok', 'tt.cover_preview'))[0]?.value ?? null;
  const before = await previewOf();
  const edit = await waitStep(ctx, 'tiktok', 'tt.cover_edit', 10_000);
  if (!edit.length) return coverFailed(ctx, 'tt.cover_edit');
  await ctx.page.click(edit[0].node).catch(() => {});
  if (!(await waitStep(ctx, 'tiktok', 'tt.cover_editor', COVER_EDITOR_MS)).length) return coverFailed(ctx, 'tt.cover_editor');
  let input = await findStep(ctx.page, ctx.selectors, 'tiktok', 'tt.cover_file_input');
  if (!input.length) {
    const tab = await waitStep(ctx, 'tiktok', 'tt.cover_upload_tab', 5_000);
    if (!tab.length) return coverFailed(ctx, 'tt.cover_upload_tab');
    await ctx.page.click(tab[0].node).catch(() => {});
    input = await waitStep(ctx, 'tiktok', 'tt.cover_file_input', 5_000);
  }
  if (!input.length) return coverFailed(ctx, 'tt.cover_file_input');
  await ctx.page.setFiles(input[0].node, [normalized.path]);
  const confirm = await waitStep(ctx, 'tiktok', 'tt.cover_confirm', COVER_EDITOR_MS, { accept: async found => {
    const usable = [];
    for (const item of found) if (await enabled(ctx, item.node)) usable.push(item);
    return usable;
  } });
  if (!confirm.length) return coverFailed(ctx, 'tt.cover_confirm');
  await ctx.page.click(confirm[0].node).catch(() => {});
  // Set only when the editor closed and the form's cover preview changed to a new image.
  const applied = await pollUntil(ctx, async () => {
    if ((await findStep(ctx.page, ctx.selectors, 'tiktok', 'tt.cover_editor')).length) return null;
    const now = await previewOf();
    return now && now !== before ? now : null;
  }, COVER_APPLY_MS);
  if (!applied) return coverFailed(ctx, 'tt.cover_preview');
  return { status: 'set' };
}

/** What the drafts list shows before this draft exists: row count and row texts (no stable ids are known for drafts). */
export interface DraftSnapshot { total: number; texts: string[] }

async function readDraftRows(ctx: DriverContext): Promise<DraftSnapshot | undefined> {
  let count = -1;
  const seen = await pollUntil(ctx, async () => {
    const rows = await findStep(ctx.page, ctx.selectors, 'tiktok', 'tt.draft_row');
    if (rows.length) {
      // The list renders progressively: take it once two reads agree.
      if (rows.length !== count) { count = rows.length; return null; }
      return { rows };
    }
    return (await findStep(ctx.page, ctx.selectors, 'tiktok', 'tt.draft_empty')).length ? { rows: [] } : null;
  }, DRAFT_LIST_MS, 500);
  if (!seen) return undefined;
  const texts: string[] = [];
  for (const row of seen.rows) texts.push(normalize(await ctx.page.innerText(row.node).catch(() => '')));
  return { total: texts.length, texts };
}

/** Before the upload (draft mode): the drafts list as it is. undefined when it cannot be read — then only a toast counts. */
export async function draftSnapshot(ctx: DriverContext): Promise<DraftSnapshot | undefined> {
  try { await ctx.page.goto(ctx.platformUrl(pathOf(ctx.selectors, 'tiktok', 'drafts_path'))); }
  catch (error) { ctx.log('tt.draft_snapshot', { error: String(error) }); return undefined; }
  return readDraftRows(ctx);
}

/** A new draft: more rows carrying the caption than before (or, without a caption, more rows than before). */
export function newDraftSeen(before: DraftSnapshot, after: DraftSnapshot, captionPrefix: string): boolean {
  const prefix = normalize(captionPrefix);
  if (!prefix) return after.total > before.total;
  const matching = (snapshot: DraftSnapshot) => snapshot.texts.filter(text => text.includes(prefix)).length;
  return matching(after) > matching(before);
}

export interface DraftHooks {
  discard(): Promise<void>;
  outdated(step: string): Promise<DriverBlocker>;
}

/**
 * Draft mode (E54): the form is filled exactly as for posting; Save draft is clicked once, after onBeforeClick (which writes
 * `submitting`). Success needs TikTok's own signal: a toast that appeared after the click and says the draft was saved, or,
 * when no toast came, one more matching row in the drafts list than before the upload. The navigation to that list is the
 * check itself and never counts as a signal. No signal → draft_unconfirmed; a failure toast → draft_failed. Both happen after
 * the click, so the hub records the outcome as unknown and nothing is retried.
 */
export async function saveTikTokDraft(ctx: DriverContext, opts: PublishOptions, hooks: DraftHooks, input: {
  before: string; drafts: DraftSnapshot | undefined; captionPrefix: string; cover: 'set' | 'skipped' | 'none';
}): Promise<PublishOutcome> {
  const button = (await waitStep(ctx, 'tiktok', 'tt.save_draft', 10_000, { accept: async found => {
    const usable = [];
    for (const item of found) if (await enabled(ctx, item.node)) usable.push(item);
    return usable;
  } }))[0];
  if (!button || !await ctx.page.clickable(button.node)) return { kind: 'blocked', blocker: await hooks.outdated('tt.save_draft') };
  // A toast counts only if it appeared after the click, or a toast container that was already there now says something new.
  const known = new Map<number, string>();
  for (const item of await findEvery(ctx.page, ctx.selectors, 'tiktok', 'tt.toast')) {
    known.set(item.node.backendNodeId, cleanPlatformText(await ctx.page.innerText(item.node).catch(() => '')));
  }
  if (!await opts.onBeforeClick()) { await hooks.discard(); return { kind: 'aborted' }; }
  try { await ctx.page.click(button.node); }
  catch { return { kind: 'blocked', blocker: await toBlocker(ctx, 'draft_unconfirmed', 'after_submit') }; }
  const saved = patternOf(ctx.selectors, 'tiktok', 'draft_saved_text');
  const failed = patternOf(ctx.selectors, 'tiktok', 'draft_failed_text');
  const errorText = patternOf(ctx.selectors, 'tiktok', 'error_text');
  const signal = await pollUntil(ctx, async () => {
    for (const toast of await findEvery(ctx.page, ctx.selectors, 'tiktok', 'tt.toast')) {
      if (ctx.page.inViewport && !await ctx.page.inViewport(toast.node).catch(() => false)) continue;
      const text = cleanPlatformText(await ctx.page.innerText(toast.node).catch(() => ''));
      if (!text || known.get(toast.node.backendNodeId) === text) continue;
      if (saved.test(text)) return { kind: 'saved' as const, text };
      if (failed.test(text) || errorText.test(text)) return { kind: 'failed' as const, text };
    }
    const blocked = await detectTikTok(ctx);
    if (blocked && blocked.code !== 'platform_error') return { kind: 'blocked' as const, code: blocked.code, url: blocked.url };
    return null;
  }, DRAFT_SIGNAL_MS);
  if (signal?.kind === 'saved') {
    return { kind: 'draft_saved', signal: 'toast', cover: input.cover, platform_message: clipPlatformText(signal.text),
      evidence_sha256: [input.before, await ctx.evidence('draft_saved')] };
  }
  if (signal?.kind === 'failed') {
    return { kind: 'blocked', blocker: await toBlocker(ctx, 'draft_failed', 'after_submit', { platform_message: signal.text }) };
  }
  if (signal?.kind === 'blocked') return { kind: 'blocked', blocker: await toBlocker(ctx, signal.code, 'after_submit', { url: signal.url }) };
  // No toast: the drafts list may still show it. Only a row that was not there before the upload counts.
  const evidence = await ctx.evidence('draft_no_toast').catch(() => null);
  const unconfirmed = await toBlocker(ctx, 'draft_unconfirmed', 'after_submit');
  if (input.drafts) {
    const after = await draftSnapshot(ctx);
    if (after && newDraftSeen(input.drafts, after, input.captionPrefix)) {
      return { kind: 'draft_saved', signal: 'drafts_list', cover: input.cover,
        evidence_sha256: [input.before, ...(evidence ? [evidence] : []), await ctx.evidence('draft_list')] };
    }
  }
  return { kind: 'blocked', blocker: unconfirmed };
}
