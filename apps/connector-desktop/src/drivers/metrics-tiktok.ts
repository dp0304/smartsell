// TikTok video metrics (E55): opens the video's own page (www.tiktok.com/@handle/video/id) and reads the counts of that
// video only: likes, comments, saves and shares from its action buttons, and plays only where a link to this same video
// shows its view count (the page has no play count of its own). Strictly read-only: no click, no comment list, no names.
import type { ReadMetricsPayload } from '../runtime/contracts.ts';
import { detectTikTok } from './detect.ts';
import { parseMetricCount, type ParsedCount } from './metrics-parse.ts';
import { STRUCTURAL_BLOCKERS, metricsBlocker, type MetricsRead } from './metrics.ts';
import { findStep, patternOf } from './selectors.ts';
import { checkAbort, pollUntil, record } from './steps.ts';
import type { DriverContext } from './types.ts';

export const TIKTOK_METRICS_VERSION = 'tiktok-metrics@2026.11.1';
const READY_TIMEOUT_MS = 30_000;
const STEPS = { likes: 'tt.metric_likes', comments: 'tt.metric_comments', shares: 'tt.metric_shares', saves: 'tt.metric_saves' } as const;
type Key = keyof typeof STEPS | 'plays';
const KEYS: readonly Key[] = ['plays', 'likes', 'comments', 'shares', 'saves'];

async function count(ctx: DriverContext, step: string): Promise<{ parsed: ParsedCount | null; matched: 'primary' | 'fallback' | null }> {
  const found = await findStep(ctx.page, ctx.selectors, 'tiktok', step);
  if (!found.length) return { parsed: null, matched: null };
  return { parsed: parseMetricCount(await ctx.page.innerText(found[0].node).catch(() => '')), matched: found[0].matched };
}

/** Plays: only inside a link to this very video (another video's views next to it are never taken). */
async function plays(ctx: DriverContext, id: string): Promise<ParsedCount | null> {
  const links = await findStep(ctx.page, ctx.selectors, 'tiktok', 'tt.metric_video_link');
  for (const link of links.filter(item => item.value === id).slice(0, 5)) {
    const views = await findStep(ctx.page, ctx.selectors, 'tiktok', 'tt.metric_plays', link.node);
    const parsed = views.length ? parseMetricCount(await ctx.page.innerText(views[0].node).catch(() => '')) : null;
    if (parsed) return parsed;
  }
  return null;
}

export async function readTikTokMetrics(ctx: DriverContext, payload: ReadMetricsPayload): Promise<MetricsRead> {
  const handle = (payload.channel.handle ?? '').replace(/^@/, '');
  const id = payload.post.external_post_id;
  if (!/^\d{1,25}$/.test(id) || !/^[A-Za-z0-9_.]{1,64}$/.test(handle)) return { kind: 'unreadable', step: 'tt.metric_url' };
  checkAbort(ctx);
  await ctx.page.goto(ctx.platformUrl(`/@${handle}/video/${id}`));
  const table = ctx.selectors;
  const started = ctx.now();
  const seen = await pollUntil(ctx, async () => {
    const blocked = await detectTikTok(ctx);
    const ready = (await findStep(ctx.page, table, 'tiktok', 'tt.metric_likes')).length > 0;
    // With the video's counts on the page, only structural blockers count: risk or error wording may be someone's comment.
    if (blocked && blocked.code !== 'platform_error' && (!ready || STRUCTURAL_BLOCKERS.includes(blocked.code))) return { kind: 'blocked', code: blocked.code, url: blocked.url } as const;
    // A sign-in dialog, or the signed-out header: the channel's browser is not signed in (posting would stop here too).
    if ((await findStep(ctx.page, table, 'tiktok', 'tt.metric_login_wall')).length) return { kind: 'blocked', code: 'login_expired', url: await ctx.page.url().catch(() => '') } as const;
    if (ready) return { kind: 'ready' } as const;
    if (patternOf(table, 'tiktok', 'metrics_unavailable_text').test(await ctx.page.bodyText())) return { kind: 'unavailable' } as const;
    return null;
  }, ctx.readyTimeoutMs ?? READY_TIMEOUT_MS);
  record(ctx, 'tt.metric_likes', started, seen?.kind === 'ready' ? 'primary' : 'none');
  if (seen?.kind === 'blocked') return { kind: 'blocked', blocker: metricsBlocker(ctx, seen.code, seen.url) };
  if (seen?.kind === 'unavailable') return { kind: 'unavailable' };
  if (seen?.kind !== 'ready') return { kind: 'unreadable', step: 'tt.metric_likes' };

  const counts: Partial<Record<Key, ParsedCount | null>> = {};
  let matched: 'primary' | 'fallback' = 'primary';
  for (const [key, step] of Object.entries(STEPS) as [keyof typeof STEPS, string][]) {
    const found = await count(ctx, step);
    counts[key] = found.parsed;
    if (found.matched === 'fallback') matched = 'fallback';
  }
  counts.plays = await plays(ctx, id);
  if ((Object.keys(STEPS) as (keyof typeof STEPS)[]).every(key => !counts[key])) return { kind: 'unreadable', step: 'tt.metric_likes' };
  return {
    kind: 'read', matched,
    counts: Object.fromEntries(KEYS.map(key => [key, counts[key]?.value ?? null])),
    approximate: KEYS.filter(key => counts[key]?.approximate),
  };
}
