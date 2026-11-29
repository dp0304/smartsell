// Post metrics drivers (E55). Kept apart from the publish drivers (x.ts, tiktok.ts): a metrics read never clicks, never
// types and never reads anyone else's content; it opens the post's own page and reads that post's counts.
import type { BlockerCode, ReadMetricsPayload } from '../runtime/contracts.ts';
import { readTikTokMetrics, TIKTOK_METRICS_VERSION } from './metrics-tiktok.ts';
import { readXMetrics, X_METRICS_VERSION } from './metrics-x.ts';
import { SelectorTableError, type SelectorTable } from './selectors.ts';
import { blockerMessage } from './messages.ts';
import type { DriverBlocker, DriverContext } from './types.ts';

export type MetricsRead =
  | { kind: 'read'; counts: Record<string, number | null>; approximate: string[]; matched: 'primary' | 'fallback' }
  /** The post is gone (deleted, made private): no more reads for it. */
  | { kind: 'unavailable' }
  /** The page loaded but the counts were not where the selectors look (page changed): `step` names the selector step. */
  | { kind: 'unreadable'; step: string }
  /** Sign-in, captcha, verification or a risk prompt: stop, record it, never solve or retry around it. */
  | { kind: 'blocked'; blocker: DriverBlocker };

/**
 * A metrics read's blocker, without a screenshot: a post page can show other people's replies and names, and a metrics
 * read never keeps anyone else's data. The blocker still names the machine, the account and what to do (§8.10).
 */
export function metricsBlocker(ctx: DriverContext, code: BlockerCode, url?: string): DriverBlocker {
  return { code, phase: 'prepare', message: blockerMessage(code, ctx.messages, 'prepare'), ...(url && { url }), evidence_sha256: [] };
}

/**
 * Blockers a metrics read believes once the post itself is on the page: the structural ones (a captcha frame, a sign-in
 * page or button, a verification flow). Text-only signals (risk or error wording) could come from someone's reply, so they
 * count only while the post is not on the page.
 */
export const STRUCTURAL_BLOCKERS: readonly BlockerCode[] = ['captcha', 'login_expired', 'two_factor'];

export const METRICS_DRIVER_VERSIONS: Record<'x' | 'tiktok', string> = { x: X_METRICS_VERSION, tiktok: TIKTOK_METRICS_VERSION };

export async function readPostMetrics(ctx: DriverContext, payload: ReadMetricsPayload): Promise<MetricsRead> {
  try {
    if (payload.provider === 'x') return await readXMetrics(ctx, payload);
    if (payload.provider === 'tiktok') return await readTikTokMetrics(ctx, payload);
    return { kind: 'unreadable', step: 'provider' };
  } catch (error) {
    // A selector table without the metric steps (an older hub-shipped table): the page cannot be read, nothing else breaks.
    if (error instanceof SelectorTableError) return { kind: 'unreadable', step: 'selectors' };
    throw error;
  }
}

/**
 * Selector steps and patterns not yet checked on the live site, by the table's own `unverified` pattern (E55). Every
 * metric selector is listed until the owner's live check (owner checklist) confirms it.
 */
export function unverifiedSelector(table: SelectorTable, provider: 'x' | 'tiktok', id: string): boolean {
  const source = table[provider].patterns.unverified;
  return !!source && new RegExp(source).test(id);
}
