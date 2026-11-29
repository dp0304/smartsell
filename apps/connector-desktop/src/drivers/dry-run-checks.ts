// E51: what a dry run records for `pnpm live-check`, shared by the X and TikTok drivers. Read-only checks: nothing here
// clicks, types or navigates. Results go into ctx.diagnostics (reported with dry_run_done, blocked or failed of a dry run).
import { findStep } from './selectors.ts';
import { normalize, pollUntil, record } from './steps.ts';
import type { DriverBlocker, DriverContext, DriverProvider } from './types.ts';

/** Readback text is clipped: the hub keeps it on the job row. */
export const DIAGNOSTIC_TEXT_MAX = 300;
/** The part of the caption looked for on the page after discarding (the live-check marker is at the start). */
const MARKER_CHARS = 60;

/**
 * A dry run never clicks Post and has discarded its draft: the usual text of these blockers ("頁面已填好，請…自己按發布",
 * "可能已經發出") is about a real post and must not reach the owner for a dry run.
 */
export function dryRunBlocker(blocker: DriverBlocker, messages: { machine: string; channel: string }): DriverBlocker {
  if (blocker.phase === 'after_submit') return blocker;
  if (blocker.code === 'caption_rejected') return { ...blocker, message: `試跑時 ${messages.channel} 的文字框沒有接受程式輸入的文案；草稿已捨棄，沒有發出。` };
  if (blocker.code === 'platform_error') return { ...blocker, message: `試跑時 ${messages.channel} 顯示錯誤頁面，停在 ${messages.machine}，沒有發出。` };
  return blocker;
}

/** Visible text of the first node a step finds, or null when the step finds nothing. */
export async function readStepText(ctx: DriverContext, provider: DriverProvider, step: string): Promise<string | null> {
  const found = await findStep(ctx.page, ctx.selectors, provider, step);
  if (!found.length) return null;
  return normalize(await ctx.page.innerText(found[0].node).catch(() => ''));
}

/** The caption as typed, read back from the composer (after the driver's own correction). */
export function noteCaption(ctx: DriverContext, expected: string, readback: string | null) {
  if (!ctx.diagnostics) return;
  const want = normalize(expected);
  ctx.diagnostics.caption = {
    expected: want.slice(0, DIAGNOSTIC_TEXT_MAX),
    readback: readback === null ? null : readback.slice(0, DIAGNOSTIC_TEXT_MAX),
    matches: readback !== null && normalize(readback) === want,
  };
}

/**
 * After the draft was discarded: the caption's start is no longer visible anywhere on the page and the media step finds
 * nothing. An empty page text (it could not be read) never counts as gone. Records `<prefix>.discarded` in the trace and
 * takes an `after_discard` screenshot. Returns that screenshot's hash (or nothing).
 */
export async function confirmDiscarded(ctx: DriverContext, provider: DriverProvider, options: { caption: string; mediaStep: string; timeoutMs?: number }): Promise<string[]> {
  const marker = normalize(options.caption).slice(0, MARKER_CHARS);
  const started = ctx.now();
  let seen: { marker_visible: boolean | null; media_attached: boolean } = { marker_visible: null, media_attached: true };
  const gone = await pollUntil(ctx, async () => {
    let markerVisible: boolean | null = false;
    if (marker) {
      const text = normalize(await ctx.page.bodyText().catch(() => ''));
      markerVisible = text ? text.includes(marker) : null;
    }
    const media = (await findStep(ctx.page, ctx.selectors, provider, options.mediaStep)).length > 0;
    seen = { marker_visible: markerVisible, media_attached: media };
    return markerVisible === false && !media ? true : null;
  }, options.timeoutMs ?? 5_000);
  record(ctx, `${provider === 'x' ? 'x' : 'tt'}.discarded`, started, gone ? 'primary' : 'none');
  let shot: string | null = null;
  try { shot = await ctx.evidence('after_discard'); } catch { /* the check stands without the screenshot */ }
  if (ctx.diagnostics) ctx.diagnostics.discard = { confirmed: !!gone, ...seen, evidence_sha256: shot };
  return shot ? [shot] : [];
}
