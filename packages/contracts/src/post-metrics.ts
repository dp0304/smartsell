// Post performance metrics (design E55). A read_metrics Worker job opens a published post's own public page in a SmartSell
// tab of the channel's browser and reads the counts the page shows; the hub keeps every reading as a snapshot. No imports:
// the web references this file directly (types only), like phase1.ts.

/** Every count SmartSell reads, under the platform's own name. */
export const POST_METRIC_KEYS = ['views', 'plays', 'likes', 'replies', 'comments', 'reposts', 'shares', 'bookmarks', 'saves'] as const;
export type PostMetricKey = typeof POST_METRIC_KEYS[number];

/**
 * The counts each platform shows on a post's public page (E55 research, 2026-11): X's action bar carries replies, reposts,
 * likes, bookmarks and views; a TikTok video page shows likes, comments, saves and shares, and plays only where a link to
 * the same video shows its view count (the profile grid, the creator's video list), never as its own number on the page.
 */
export const PROVIDER_METRIC_KEYS = {
  x: ['views', 'likes', 'replies', 'reposts', 'bookmarks'],
  tiktok: ['plays', 'likes', 'comments', 'shares', 'saves'],
} as const satisfies Record<'x' | 'tiktok', readonly PostMetricKey[]>;

/** A count is a non-negative integer, or null when the page did not show it (unknown is never 0). */
export type PostMetricCounts = Partial<Record<PostMetricKey, number | null>>;
export type MetricsSlot = '1h' | '24h' | '3d' | '7d' | 'on_demand';

/** One reading of a post's page (record kind post_metrics_snapshot). */
export interface PostMetricsSnapshot {
  snapshot_id: string; post_id: string; channel_id: string; machine_id: string | null; job_id: string | null;
  read_at: string; slot: MetricsSlot; source: 'page';
  counts: PostMetricCounts;
  /** Keys whose page text was rounded (1.2K, 3.4萬): the number is approximate. */
  approximate: PostMetricKey[];
}

/** The latest reading, as post lists and post_get carry it. */
export interface PostMetricsSummary {
  read_at: string; read_at_local: string | null; counts: PostMetricCounts; approximate: PostMetricKey[]; source: 'page';
  /** Change since the previous reading, per key (only keys known in both). */
  change: Partial<Record<PostMetricKey, number>>;
}

export type PostMetricsState = 'collecting' | 'off' | 'not_available' | 'blocked' | 'paused' | 'done';

/** GET /views/posts/:id/metrics and the post_metrics MCP tool. */
export interface PostMetricsView {
  post_id: string; channel_id: string; provider: 'x' | 'tiktok' | string; keys: PostMetricKey[];
  state: PostMetricsState;
  /** Why there are no readings (or no more), for the owner: off, not published by SmartSell, a sign-in wall… */
  state_reason: string | null;
  latest: PostMetricsSummary | null;
  history: PostMetricsSnapshot[];
  next_read_at: string | null; next_read_local: string | null;
  refresh: { allowed: boolean; available_at: string | null; available_local: string | null; reason: string | null };
  /** The newest read_metrics job: what the machine is doing or why the last read stopped. */
  last_task: { task_id: string; status: string; slot: MetricsSlot; blocker: { code: string; message: string } | null; failure: string | null } | null;
  timezone: string;
}
