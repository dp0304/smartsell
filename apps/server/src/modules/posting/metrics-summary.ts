import type { Context, PostMetricCounts, PostMetricKey, PostMetricsSummary, Row } from '@smartsell/contracts';
import { localText } from '../workspace/views/hub-model.js';

/**
 * The latest metrics reading of a post and its change since the previous one (E55). Kept free of the job engine so every
 * post view (views/posts.ts, Today, posts_list) can add it without an import cycle.
 */
export const SNAPSHOT_KIND = 'post_metrics_snapshot';

export function metricSnapshotsOf(ctx: Context, postId: string): Row[] {
  return ctx.list(SNAPSHOT_KIND).filter(row => row.post_id === postId)
    .sort((a, b) => String(a.read_at).localeCompare(String(b.read_at)) || String(a.created_at).localeCompare(String(b.created_at)));
}

export function metricsSummaryOf(rows: Row[], zone: string): PostMetricsSummary | null {
  const latest = rows.at(-1);
  if (!latest) return null;
  const counts = (latest.counts ?? {}) as PostMetricCounts;
  const previous = (rows.at(-2)?.counts ?? {}) as PostMetricCounts;
  const change: Partial<Record<PostMetricKey, number>> = {};
  for (const [key, value] of Object.entries(counts) as [PostMetricKey, number | null][]) {
    const before = previous[key];
    if (typeof value === 'number' && typeof before === 'number') change[key] = value - before;
  }
  return { read_at: String(latest.read_at), read_at_local: localText(latest.read_at, zone), counts,
    approximate: (Array.isArray(latest.approximate) ? latest.approximate : []) as PostMetricKey[], source: 'page', change };
}

export const latestMetrics = (ctx: Context, postId: string, zone: string) => metricsSummaryOf(metricSnapshotsOf(ctx, postId), zone);
