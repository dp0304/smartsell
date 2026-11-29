// E55: read_metrics on the hub — when reads are scheduled (1 h, 24 h, 3 d, 7 d with jitter), the rate limits, posting
// priority and pauses, the owner's per-channel switch, the sign-in wall, and what a reading stores.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Problem, Row } from '@smartsell/contracts';
import { postDetail as agentPostDetail, listAgentPosts } from '../posting/posts.js';
import { operations as postingOperations } from '../posting/index.js';
import { postMetricsView } from '../posting/metrics.js';
import { hubFixture, type HubFixture } from './fixtures.js';
import { createCheckLoginJob } from './dispatch.js';
import {
  METRICS_MAX_LOADS_PER_CHANNEL_HOUR, METRICS_SLOTS, SNAPSHOT, cleanCounts, jitterFraction, requestMetricsRefresh, slotDueAt,
} from './metrics-jobs.js';
import { claimJobs } from './device-jobs.js';

const HOUR = 3_600_000;
const MIN = 60_000;
const code = (expected: string) => (error: unknown) => { assert.equal((error as Problem).code, expected, (error as Error).message); return true; };
const agent = { role: 'owner' as const, agentCredentialId: 'agent-credential' };

/** A post published through the Worker, on a machine whose Worker claims read_metrics and is online. */
async function published(f: HubFixture, text = 'New lure test', id?: string) {
  const target = await f.schedule(0, text);
  f.publishNow(f.jobOf(target.id).id, id ?? String(1861234567890123000n + BigInt(f.ctx.list('platform_post').length + 1)));
  online(f);
  return f.ctx.get('publish_target', target.id);
}
function online(f: HubFixture) {
  f.ctx.update('connector_device', f.device.id, { last_seen_at: f.ctx.now });
}
function claimsMetrics(f: HubFixture) {
  claimJobs(f.ctx, f.ctx.get('connector_device', f.device.id), { kinds: ['publish_post', 'check_login', 'read_metrics'], horizon_minutes: 1440, max: 10, held_job_ids: [] });
}
const metricsJobs = (f: HubFixture) => f.ctx.list('worker_job').filter(job => job.kind === 'read_metrics');
const platformOf = (f: HubFixture, target: Row) => f.ctx.list('platform_post').find(row => row.publish_target_id === target.id)!;
function at(f: HubFixture, ms: number) { f.at(new Date(ms).toISOString()); online(f); }
/** The Worker's side: claim the job and report what it read. */
function readBack(f: HubFixture, job: Row, counts: Record<string, number | null>, approximate: string[] = []) {
  claimsMetrics(f);
  return f.report(job.id, 'metrics', { outcome: 'read', counts, approximate, read_at: f.ctx.now, driver: { provider: 'x', version: 'x-metrics@2026.11.1' } });
}
const xCounts = (likes: number, views: number) => ({ replies: 1, reposts: 2, likes, bookmarks: 0, views });

test('schedule: about 1 h after publishing (with a stable per-post jitter), then 24 h, 3 d and 7 d; never for an old Worker', async () => {
  const f = hubFixture();
  const target = await published(f);
  const publishedAt = Date.parse(String(platformOf(f, target).published_at));
  const due = METRICS_SLOTS.map(slot => slotDueAt(publishedAt, target.id, slot));
  for (const [index, slot] of METRICS_SLOTS.entries()) {
    assert.ok(Math.abs(due[index] - publishedAt - slot.after_ms) <= slot.jitter_ms, `${slot.slot} within its jitter`);
    assert.equal(jitterFraction(target.id, slot.slot), jitterFraction(target.id, slot.slot), 'the same time on every pass and restart');
  }
  // An old Worker (never claimed read_metrics) gets nothing, even when a read is due.
  at(f, due[0] + MIN);
  f.lifecycle();
  assert.equal(metricsJobs(f).length, 0);
  claimsMetrics(f);
  at(f, due[0] - MIN);
  f.lifecycle();
  assert.equal(metricsJobs(f).length, 0, 'not before the 1 h read is due');
  at(f, due[0] + MIN);
  f.lifecycle();
  const [first] = metricsJobs(f);
  assert.equal(first?.metrics_slot, '1h');
  assert.equal(first.publish_target_id, null, 'a read is never a publish attempt of the post');
  assert.equal(first.metrics_post_id, target.id);
  assert.equal(first.device_id, f.device.id, 'the bound machine');
  assert.equal(Date.parse(String(first.not_after)) - Date.parse(String(first.not_before)), 30 * MIN);
  assert.deepEqual((first.payload as Row).post, { post_id: target.id, external_post_id: platformOf(f, target).external_post_id, url: platformOf(f, target).permalink });
  f.lifecycle();
  assert.equal(metricsJobs(f).length, 1, 'one read at a time per channel');
  assert.equal(postMetricsView(f.ctx, target.id).state, 'collecting');
  // The post keeps its published status: no view counts the read as a job of the post.
  assert.equal(agentPostDetail(f.ctx, target).post.status, 'published');

  readBack(f, first, xCounts(10, 300));
  for (const [index, slot] of [[1, '24h'], [2, '3d'], [3, '7d']] as const) {
    at(f, due[index] + MIN);
    f.lifecycle();
    const latest = metricsJobs(f).at(-1)!;
    assert.equal(latest.metrics_slot, slot);
    readBack(f, latest, xCounts(10 * (index + 1), 300 * (index + 1)));
  }
  assert.equal(f.ctx.list(SNAPSHOT).length, 4);
  at(f, due[3] + 4 * 86_400_000);
  f.lifecycle();
  assert.equal(metricsJobs(f).length, 4, 'no read after the 7-day one');
  assert.equal(postMetricsView(f.ctx, target.id).state, 'done');
});

test('a slot the machine missed is not made up: after a long outage only the latest due slot is read', async () => {
  const f = hubFixture();
  const target = await published(f);
  claimsMetrics(f);
  const publishedAt = Date.parse(String(platformOf(f, target).published_at));
  at(f, slotDueAt(publishedAt, target.id, METRICS_SLOTS[2]) + HOUR);
  f.lifecycle();
  assert.deepEqual(metricsJobs(f).map(job => job.metrics_slot), ['3d']);
});

test('a reading stores a snapshot (source page) with its history; post_get, posts_list and the post view carry the latest counts', async () => {
  const f = hubFixture();
  const target = await published(f);
  claimsMetrics(f);
  const refresh = requestMetricsRefresh(f.ctx, target.id, 'human');
  assert.equal(refresh.status, 'queued');
  readBack(f, refresh.job, { replies: 4, reposts: 1, likes: 1200, bookmarks: -3, views: 45_000, plays: 9, junk: 5 } as never, ['views', 'plays', 'junk']);
  const job = f.job(refresh.job.id);
  assert.equal(job.status, 'succeeded');
  const [snapshot] = f.ctx.list(SNAPSHOT);
  assert.equal(snapshot.source, 'page');
  assert.equal(snapshot.post_id, target.id);
  assert.equal(snapshot.slot, 'on_demand');
  assert.deepEqual(snapshot.counts, { views: 45_000, likes: 1200, replies: 4, reposts: 1, bookmarks: null }, "only X's keys; a bad count is null, never 0");
  assert.deepEqual(snapshot.approximate, ['views']);
  assert.ok(f.events.some(event => event.type === 'post.metrics.recorded' && event.payload.snapshot_id === snapshot.id), 'the analytics seam');

  f.advance(20 * MIN);
  online(f);
  const again = requestMetricsRefresh(f.ctx, target.id, 'agent');
  readBack(f, again.job, xCounts(1500, 60_000));
  const view = postMetricsView(f.ctx, target.id);
  assert.equal(view.history.length, 2);
  assert.deepEqual(view.latest?.change, { views: 15_000, likes: 300, replies: -3, reposts: 1 });
  assert.deepEqual(view.keys, ['views', 'likes', 'replies', 'reposts', 'bookmarks']);
  const agentPost = agentPostDetail(f.ctx, target);
  assert.deepEqual(agentPost.metrics?.counts, xCounts(1500, 60_000));
  assert.equal(agentPost.metrics?.source, 'page');
  const day = String(target.scheduled_at).slice(0, 10);
  const listed = listAgentPosts(f.ctx, { from: day, to: day, limit: 10 }).posts.find(post => post.post_id === target.id);
  assert.deepEqual(listed?.metrics?.counts, xCounts(1500, 60_000));
});

test('on demand: at most once per post per 15 minutes; a queued read is reused; at most a few page loads per channel per hour', async () => {
  const f = hubFixture();
  const posts = [await published(f, 'one'), await published(f, 'two'), await published(f, 'three'), await published(f, 'four')];
  claimsMetrics(f);
  const first = requestMetricsRefresh(f.ctx, posts[0].id, 'human');
  assert.equal(requestMetricsRefresh(f.ctx, posts[0].id, 'agent').status, 'already_queued');
  readBack(f, first.job, xCounts(1, 2));
  f.advance(5 * MIN);
  online(f);
  assert.throws(() => requestMetricsRefresh(f.ctx, posts[0].id, 'human'), (error: unknown) => {
    assert.equal((error as Problem).status, 429);
    assert.equal((error as Problem).code, 'METRICS_RATE_LIMITED');
    assert.equal(((error as Problem).details as Row).retry_after, new Date(Date.parse(String(first.job.created_at)) + 15 * MIN).toISOString());
    return true;
  });
  const view = postMetricsView(f.ctx, posts[0].id);
  assert.equal(view.refresh.allowed, false);
  assert.ok(view.refresh.available_local);
  for (const post of posts.slice(1, METRICS_MAX_LOADS_PER_CHANNEL_HOUR)) readBack(f, requestMetricsRefresh(f.ctx, post.id, 'human').job, xCounts(1, 2));
  assert.throws(() => requestMetricsRefresh(f.ctx, posts[3].id, 'human'), code('METRICS_RATE_LIMITED'), `at most ${METRICS_MAX_LOADS_PER_CHANNEL_HOUR} per channel per hour`);
  f.advance(61 * MIN);
  online(f);
  assert.equal(requestMetricsRefresh(f.ctx, posts[3].id, 'human').status, 'queued');
});

test('posting first: no scheduled read while the machine has a post due within 45 minutes, or is offline', async () => {
  const f = hubFixture();
  const target = await published(f);
  claimsMetrics(f);
  const due = slotDueAt(Date.parse(String(platformOf(f, target).published_at)), target.id, METRICS_SLOTS[0]);
  at(f, due + MIN);
  const upcoming = await f.schedule(30 * MIN, 'Next post');
  online(f);
  f.lifecycle();
  assert.equal(metricsJobs(f).length, 0, 'a post is due on this machine soon');
  // The post is cancelled (its job ends); the machine is free again.
  f.ctx.update('worker_job', f.jobOf(upcoming.id).id, { status: 'cancelled', finished_at: f.ctx.now });
  f.ctx.update('connector_device', f.device.id, { last_seen_at: new Date(Date.parse(f.ctx.now) - 10 * MIN).toISOString() });
  f.lifecycle();
  assert.equal(metricsJobs(f).length, 0, 'an offline machine gets no read that could only expire');
  online(f);
  f.lifecycle();
  assert.equal(metricsJobs(f).length, 1);
});

test('paused: no read while publishing is paused (channel, workspace or machine); a refresh is refused', async () => {
  const f = hubFixture();
  const target = await published(f);
  claimsMetrics(f);
  const pause = f.ctx.create('pause_switch', { scope_type: 'social_account', scope_id: f.account.id, reason: 'Holiday', activated_at: f.ctx.now, released_at: null });
  at(f, slotDueAt(Date.parse(String(platformOf(f, target).published_at)), target.id, METRICS_SLOTS[0]) + MIN);
  f.lifecycle();
  assert.equal(metricsJobs(f).length, 0);
  assert.throws(() => requestMetricsRefresh(f.ctx, target.id, 'human'), code('METRICS_PAUSED'));
  assert.equal(postMetricsView(f.ctx, target.id).state, 'paused');
  f.ctx.update('pause_switch', pause.id, { released_at: f.ctx.now });
  f.ctx.update('connector_device', f.device.id, { paused: true });
  f.lifecycle();
  assert.equal(metricsJobs(f).length, 0, 'machine paused');
  f.ctx.update('connector_device', f.device.id, { paused: false });
  f.lifecycle();
  assert.equal(metricsJobs(f).length, 1);
});

test('the owner turns metrics off per channel (person only); a read in progress is withdrawn', async () => {
  const f = hubFixture();
  const target = await published(f);
  claimsMetrics(f);
  const queued = requestMetricsRefresh(f.ctx, target.id, 'human');
  claimsMetrics(f);
  assert.equal(f.job(queued.job.id).status, 'claimed');
  const op = postingOperations.find(item => item.name === 'hub_channels_metrics')!;
  assert.throws(() => op.run(Object.assign(Object.create(f.ctx), agent), { body: { enabled: false }, params: { id: f.account.id }, query: {}, expectedVersion: undefined }),
    code('HUMAN_REQUIRED'));
  const off = op.run(f.ctx, { body: { enabled: false }, params: { id: f.account.id }, query: {}, expectedVersion: undefined }) as Row;
  assert.equal(off.enabled, false);
  assert.equal(f.job(queued.job.id).status, 'releasing', 'the machine is told to drop it');
  assert.equal(postMetricsView(f.ctx, target.id).state, 'off');
  assert.throws(() => requestMetricsRefresh(f.ctx, target.id, 'human'), code('METRICS_OFF'));
  at(f, Date.parse(f.ctx.now) + 2 * HOUR);
  f.lifecycle();
  assert.equal(metricsJobs(f).filter(job => !['cancelled', 'superseded'].includes(String(job.status))).length, 0);
  assert.equal((op.run(f.ctx, { body: { enabled: true }, params: { id: f.account.id }, query: {}, expectedVersion: undefined }) as Row).enabled, true);
});

test('a sign-in wall ends the read with a blocker like posting does and stops reads for the channel until the owner signs in again', async () => {
  const f = hubFixture();
  const target = await published(f);
  claimsMetrics(f);
  const job = requestMetricsRefresh(f.ctx, target.id, 'human').job;
  claimsMetrics(f);
  f.report(job.id, 'prepare_blocked', { stage: 'preflight', blocker: { code: 'login_expired', phase: 'prepare', message: '', at: f.ctx.now } });
  const ended = f.job(job.id);
  assert.equal(ended.status, 'failed');
  assert.equal((ended.blocker as Row).code, 'login_expired');
  assert.match(String((ended.blocker as Row).message), /Mac-B/);
  assert.equal(f.ctx.list('browser_session').find(row => row.social_account_id === f.account.id)?.status, 'login_required', 'the channel shows it is signed out');
  const view = postMetricsView(f.ctx, target.id);
  assert.equal(view.state, 'blocked');
  assert.equal(view.last_task?.blocker?.code, 'login_expired');
  at(f, Date.parse(f.ctx.now) + 2 * HOUR);
  f.lifecycle();
  assert.equal(metricsJobs(f).length, 1, 'no read is scheduled around the wall');
  assert.throws(() => requestMetricsRefresh(f.ctx, target.id, 'human'), code('METRICS_BLOCKED'));
  // The owner signs in on the machine; a login check verifies it.
  const check = createCheckLoginJob(f.ctx, f.account.id, { openLoginWindow: false });
  claimsMetrics(f);
  f.advance(1000);
  f.report(check.id, 'login_state', { state: 'verified', identity: 'lurelab', handle: 'lurelab', evidence_sha256: [] });
  online(f);
  assert.equal(postMetricsView(f.ctx, target.id).state, 'collecting');
  assert.equal(requestMetricsRefresh(f.ctx, target.id, 'human').status, 'queued');
});

test('only posts SmartSell published; a removed post stops being read; unreported leases end as failed', async () => {
  const f = hubFixture();
  const target = await published(f);
  claimsMetrics(f);
  // A post registered by hand (no Worker job behind its platform_post) is not read.
  f.ctx.update('platform_post', platformOf(f, target).id, { worker_job_id: null });
  assert.throws(() => requestMetricsRefresh(f.ctx, target.id, 'human'), code('METRICS_NOT_AVAILABLE'));
  assert.equal(postMetricsView(f.ctx, target.id).state, 'not_available');
  f.ctx.update('platform_post', platformOf(f, target).id, { worker_job_id: f.jobOf(target.id).id });

  const job = requestMetricsRefresh(f.ctx, target.id, 'human').job;
  claimsMetrics(f);
  f.report(job.id, 'metrics', { outcome: 'unavailable', counts: {}, approximate: [], read_at: f.ctx.now, driver: { provider: 'x', version: 'x' } });
  assert.equal((f.job(job.id).failure as Row).code, 'post_unavailable');
  assert.equal(f.ctx.list(SNAPSHOT).length, 0, 'no zeros are stored for a page without counts');
  f.advance(20 * MIN);
  assert.throws(() => requestMetricsRefresh(f.ctx, target.id, 'human'), code('POST_UNAVAILABLE'));

  const g = hubFixture();
  const other = await published(g);
  claimsMetrics(g);
  const lost = requestMetricsRefresh(g.ctx, other.id, 'human').job;
  claimsMetrics(g);
  g.at(new Date(Date.parse(String(g.job(lost.id).lease_expires_at)) + 1000).toISOString());
  g.lifecycle();
  assert.equal(g.job(lost.id).status, 'failed');
  assert.equal((g.job(lost.id).failure as Row).code, 'unreported');
});

test('counts are cleaned per platform: TikTok keeps its own keys only', () => {
  assert.deepEqual(cleanCounts('tiktok', { likes: 5, plays: 1.5, comments: '3', shares: 0, saves: 9, views: 100 }),
    { plays: null, likes: 5, comments: null, shares: 0, saves: 9 });
});
