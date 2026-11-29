// X post metrics (E55): opens the post's own status page and reads the counts of that post only — the action bar's
// aria-label (full numbers), else each button's label. Strictly read-only: no click, no scroll into the replies, no reply
// text or replier names are read. Sign-in, captcha, 2FA or risk pages stop the read with a blocker (§8.10).
import type { ReadMetricsPayload } from '../runtime/contracts.ts';
import { detectX } from './detect.ts';
import { parseLabelledCounts, parseMetricCount, type ParsedCount } from './metrics-parse.ts';
import { STRUCTURAL_BLOCKERS, metricsBlocker, type MetricsRead } from './metrics.ts';
import { findStep, patternOf, type Found } from './selectors.ts';
import { checkAbort, pollUntil, record } from './steps.ts';
import type { DriverContext } from './types.ts';

export const X_METRICS_VERSION = 'x-metrics@2026.11.1';
const READY_TIMEOUT_MS = 30_000;
const KEYS = ['replies', 'reposts', 'likes', 'bookmarks', 'views'] as const;
type Key = typeof KEYS[number];
const BUTTONS: Record<Exclude<Key, 'views'>, string> = { replies: 'x.metric_reply', reposts: 'x.metric_repost', likes: 'x.metric_like', bookmarks: 'x.metric_bookmark' };

/** The post's own article: the first in document order that links to this status id and is by this account (not a reply). */
async function focalArticle(ctx: DriverContext, id: string, handle: string): Promise<Found | null> {
  const articles = await findStep(ctx.page, ctx.selectors, 'x', 'x.tweet');
  const own = new RegExp(`@${handle}(?![A-Za-z0-9_])`, 'i');
  for (const article of articles.slice(0, 5)) {
    const links = await findStep(ctx.page, ctx.selectors, 'x', 'x.tweet_link', article.node);
    if (!links.some(link => link.value === id)) continue;
    const author = await findStep(ctx.page, ctx.selectors, 'x', 'x.tweet_author', article.node);
    const name = author.length ? await ctx.page.innerText(author[0].node).catch(() => '') : '';
    if (own.test(name)) return article;
  }
  return null;
}

async function label(ctx: DriverContext, found: Found[]): Promise<string | null> {
  if (!found.length) return null;
  return found[0].value ?? await ctx.page.attribute(found[0].node, 'aria-label').catch(() => null);
}

export async function readXMetrics(ctx: DriverContext, payload: ReadMetricsPayload): Promise<MetricsRead> {
  const handle = (payload.channel.handle ?? payload.channel.expected_identity ?? '').replace(/^@/, '');
  const id = payload.post.external_post_id;
  if (!/^\d{1,25}$/.test(id) || !/^[A-Za-z0-9_]{1,15}$/.test(handle)) return { kind: 'unreadable', step: 'x.metric_url' };
  checkAbort(ctx);
  await ctx.page.goto(ctx.platformUrl(`/${handle}/status/${id}`));
  const table = ctx.selectors;
  const started = ctx.now();
  const seen = await pollUntil(ctx, async () => {
    const blocked = await detectX(ctx);
    const article = await focalArticle(ctx, id, handle);
    // With the post on the page, only structural blockers count: risk or error wording may be someone's reply.
    if (blocked && blocked.code !== 'platform_error' && (!article || STRUCTURAL_BLOCKERS.includes(blocked.code))) return { kind: 'blocked', blocked } as const;
    if (article) return { kind: 'article', article } as const;
    if (patternOf(table, 'x', 'metrics_unavailable_text').test(await ctx.page.bodyText())) return { kind: 'unavailable' } as const;
    // "Something went wrong" may clear on its own; keep looking until the ready timeout.
    return null;
  }, ctx.readyTimeoutMs ?? READY_TIMEOUT_MS);
  record(ctx, 'x.tweet', started, seen?.kind === 'article' ? seen.article.matched : 'none');
  if (seen?.kind === 'blocked') return { kind: 'blocked', blocker: metricsBlocker(ctx, seen.blocked.code, seen.blocked.url) };
  if (seen?.kind === 'unavailable') return { kind: 'unavailable' };
  if (seen?.kind !== 'article') return { kind: 'unreadable', step: 'x.tweet' };

  const article = seen.article.node;
  const counts: Partial<Record<Key, ParsedCount | null>> = {};
  let matched: 'primary' | 'fallback' = 'primary';
  // 1) The action bar: "12 replies, 3 reposts, 45 likes, 6 bookmarks, 7890 views". X leaves zero counts out of it, so a
  //    metric it does not name is 0 — but only when every number in the label was recognised (another language could hide one).
  const groupStarted = ctx.now();
  const group = await findStep(ctx.page, table, 'x', 'x.metric_group', article);
  record(ctx, 'x.metric_group', groupStarted, group.length ? group[0].matched : 'none');
  const text = await label(ctx, group);
  if (text !== null) {
    const patterns = Object.fromEntries(KEYS.map(key => [key, patternOf(table, 'x', `metric_${key}`)]));
    const parsed = parseLabelledCounts(text, patterns);
    for (const key of KEYS) counts[key] = parsed.counts[key] ?? (parsed.complete ? { value: 0, approximate: false } : null);
    matched = group[0].matched;
  }
  // 2) Each button's own label ("45 Likes. Like"; no number when it is 0) for anything the action bar did not give.
  for (const key of KEYS) {
    if (counts[key]) continue;
    if (key === 'views') {
      const link = await findStep(ctx.page, table, 'x', 'x.metric_views', article);
      const views = parseMetricCount(await label(ctx, link));
      if (views) { counts.views = views; matched = 'fallback'; }
      continue;
    }
    const button = await findStep(ctx.page, table, 'x', BUTTONS[key], article);
    if (!button.length) continue;
    const value = await label(ctx, button);
    counts[key] = parseMetricCount(value) ?? (value !== null ? { value: 0, approximate: false } : null);
    matched = 'fallback';
  }
  if (KEYS.every(key => !counts[key])) return { kind: 'unreadable', step: 'x.metric_group' };
  return {
    kind: 'read', matched,
    counts: Object.fromEntries(KEYS.map(key => [key, counts[key]?.value ?? null])),
    approximate: KEYS.filter(key => counts[key]?.approximate),
  };
}
