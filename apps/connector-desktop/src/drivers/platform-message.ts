// E54: the platform's own visible message when a driver stops (a blocker, an unknown outcome, a refused caption). Read-only:
// it looks only at transient UI — toasts, role=alert, role=dialog (never X's composer), aria-live regions and the validation
// text tied to the field that failed — and only at elements that are rendered, non-empty in size and inside the viewport.
// It never reads the whole page body: static navigation text would match. The result is untrusted text for display
// (「平台顯示：…」); it never decides a retry — the existing classification does.
import { PLATFORM_MESSAGE_MAX } from '../runtime/contracts.ts';
import { findEvery, findStep } from './selectors.ts';
import type { DriverContext, NodeRef } from './types.ts';

/** Bounds one capture: it runs right before a blocker is reported and must never hold it up. */
const CAPTURE_BUDGET_MS = 1500;
const MAX_CANDIDATES = 12;

/** Trims, drops control characters and invisible marks, collapses whitespace. */
export function cleanPlatformText(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200d\ufeff\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** At most PLATFORM_MESSAGE_MAX characters (code points), with an ellipsis when cut. */
export function clipPlatformText(text: string, max = PLATFORM_MESSAGE_MAX): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('').trimEnd()}…`;
}

/**
 * Joins the texts of several matches. The most specific text wins: a container (a dialog) that holds an alert already
 * kept is dropped, so 「Image too small」 is reported instead of the whole dialog with its buttons; duplicates are dropped.
 * Texts that repeat what SmartSell typed (`exclude`, e.g. the caption) are never reported as the platform's.
 */
export function combinePlatformTexts(texts: readonly string[], exclude: readonly string[] = []): string | undefined {
  const own = exclude.map(cleanPlatformText).filter(item => [...item].length >= 8);
  const kept: string[] = [];
  for (const text of [...new Set(texts.map(cleanPlatformText).filter(Boolean))].sort((a, b) => a.length - b.length)) {
    if (own.some(item => text.includes(item))) continue;
    if (kept.some(item => item.length >= 8 && text.includes(item))) continue;
    kept.push(text);
  }
  if (!kept.length) return undefined;
  return clipPlatformText(kept.join(' / '));
}

async function visibleText(ctx: DriverContext, node: NodeRef): Promise<string | null> {
  // queryCss already required a box larger than 0 × 0 and checkVisibility(); the viewport check is the last one.
  if (ctx.page.inViewport && !await ctx.page.inViewport(node).catch(() => false)) return null;
  const text = cleanPlatformText(await ctx.page.innerText(node).catch(() => ''));
  return text || null;
}

/** Validation text tied to a field: its aria-errormessage / aria-describedby targets that are visible. */
async function fieldTexts(ctx: DriverContext, field: NodeRef): Promise<string[]> {
  const ids = new Set<string>();
  for (const name of ['aria-errormessage', 'aria-describedby']) {
    const value = await ctx.page.attribute(field, name).catch(() => null);
    for (const id of (value ?? '').split(/\s+/)) if (/^[A-Za-z][\w:.-]{0,80}$/.test(id)) ids.add(id);
  }
  const out: string[] = [];
  for (const id of [...ids].slice(0, 4)) {
    for (const node of await ctx.page.queryCss(`[id="${id}"]`)) {
      const text = await visibleText(ctx, node);
      if (text) out.push(text);
    }
  }
  return out;
}

export interface CaptureOptions {
  /** A selector step of the field that failed (e.g. tt.caption): its linked and nearby validation messages count too. */
  field?: string;
  /** Text SmartSell put on the page (the caption): never reported as the platform's message. */
  exclude?: readonly string[];
}

async function capture(ctx: DriverContext, provider: 'x' | 'tiktok', options: CaptureOptions): Promise<string | undefined> {
  const table = ctx.selectors[provider].steps;
  const prefix = provider === 'x' ? 'x' : 'tt';
  const texts: string[] = [];
  const steps = [`${prefix}.platform_message`, ...(options.field ? [`${prefix}.field_message`] : [])].filter(step => table[step]);
  for (const step of steps) {
    for (const found of (await findEvery(ctx.page, ctx.selectors, provider, step)).slice(0, MAX_CANDIDATES)) {
      const text = await visibleText(ctx, found.node);
      if (text) texts.push(text);
    }
  }
  if (options.field && table[options.field]) {
    const field = (await findStep(ctx.page, ctx.selectors, provider, options.field))[0];
    if (field) texts.push(...await fieldTexts(ctx, field.node));
  }
  return combinePlatformTexts(texts, options.exclude);
}

/**
 * The platform's visible message right now, or undefined. Best effort and bounded: a failing or slow page read returns
 * undefined, never an error, so it can never hide or delay the blocker it annotates.
 */
export async function capturePlatformMessage(ctx: DriverContext, provider: 'x' | 'tiktok', options: CaptureOptions = {}): Promise<string | undefined> {
  if (ctx.signal.aborted) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), CAPTURE_BUDGET_MS); timer.unref?.(); });
  try {
    return await Promise.race([capture(ctx, provider, options).catch(() => undefined), timeout]);
  } finally { clearTimeout(timer); }
}
