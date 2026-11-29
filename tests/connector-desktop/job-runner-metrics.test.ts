// E55: read_metrics in the Worker's job runner — a read reports the counts, a sign-in page ends it with a blocker (never
// retried), a pause or emergency stop skips it, and posting always takes priority: a machine busy with a post reads no
// metrics, and a read in progress is abandoned the moment a post needs the browser.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MetricsRead } from '../../apps/connector-desktop/src/drivers/metrics.ts';
import type { DriverContext } from '../../apps/connector-desktop/src/drivers/types.ts';
import type { ClaimedJob, ReadMetricsPayload } from '../../apps/connector-desktop/src/runtime/contracts.ts';
import { machineBusyWithPost } from '../../apps/connector-desktop/src/runtime/metrics-jobs.ts';
import { MIN, runnerHarness, ScriptedDriver, T0 } from './fakes/runner-harness.ts';

const iso = (ms: number) => new Date(ms).toISOString();

function metricsJob(overrides: Partial<ClaimedJob> = {}, at = T0): ClaimedJob {
  const payload: ReadMetricsPayload = {
    schema: 'smartsell.worker.read_metrics.v1', provider: 'x',
    channel: { social_account_id: 'acct-x', handle: 'fixture_x', display_name: 'Fixture X', profile_key: 'ch-aaaaaaaaaaaa', expected_identity: 'fixture_x' },
    post: { post_id: 'post-1', external_post_id: '1861234567890123456', url: 'https://x.com/fixture_x/status/1861234567890123456' }, slot: '1h',
  };
  return {
    job_id: `metrics-${Math.random().toString(16).slice(2, 10)}`, kind: 'read_metrics', fencing_token: 1, mode: 'auto', dry_run: false,
    not_before: iso(at), not_after: iso(at + 30 * MIN), lease_expires_at: iso(at + 45 * MIN), prepare_lead_min: 0, offline_go_max_staleness_min: 30,
    payload_hash: 'hash', payload, ...overrides,
  };
}

type Script = (ctx: DriverContext, payload: ReadMetricsPayload) => Promise<MetricsRead>;
function scripted(impl: Script) {
  const calls: { at: number; aborted: () => boolean }[] = [];
  const fn: Script = async (ctx, payload) => { calls.push({ at: ctx.now(), aborted: () => ctx.signal.aborted }); return impl(ctx, payload); };
  return { fn, calls };
}
const READ: MetricsRead = { kind: 'read', counts: { replies: 1, reposts: 2, likes: 3, bookmarks: 0, views: 1200 }, approximate: ['views'], matched: 'primary' };

test('a read reports the counts once (lease report, never a fact) and never touches the publish driver', async () => {
  const read = scripted(async () => READ);
  const h = runnerHarness({ readMetrics: read.fn });
  try {
    const job = metricsJob();
    h.runner.start();
    h.runner.addClaimed([job]);
    await h.time.advance(1000);
    assert.deepEqual(h.events_(job.job_id), ['metrics']);
    const data = h.reports(job.job_id)[0].data;
    assert.equal(data.event === 'metrics' && data.outcome, 'read');
    assert.deepEqual(data.event === 'metrics' && data.counts, READ.kind === 'read' && READ.counts);
    assert.deepEqual(data.event === 'metrics' && data.approximate, ['views']);
    assert.equal(data.event === 'metrics' && data.driver.version, 'x-metrics@2026.11.1');
    assert.equal(h.store.get(job.job_id)?.state, 'done');
    assert.equal(read.calls.length, 1);
    assert.deepEqual((h.driver as ScriptedDriver).calls, [], 'no login check, prepare, publish or read-back');
  } finally { await h.cleanup(); }
});

test('a sign-in page ends the read with a blocker (prepare_blocked, like a login check) and is never retried', async () => {
  const read = scripted(async () => ({ kind: 'blocked', blocker: { code: 'login_expired', phase: 'prepare', message: '', evidence_sha256: ['a'.repeat(64)] } }));
  const h = runnerHarness({ readMetrics: read.fn });
  try {
    const job = metricsJob();
    h.runner.start();
    h.runner.addClaimed([job]);
    await h.time.advance(1000);
    await h.time.advance(30 * MIN);
    assert.deepEqual(h.events_(job.job_id), ['prepare_blocked']);
    const data = h.reports(job.job_id)[0].data;
    assert.equal(data.event === 'prepare_blocked' && data.blocker.code, 'login_expired');
    assert.match(data.event === 'prepare_blocked' ? data.blocker.message : '', /Mac-B/);
    assert.equal(read.calls.length, 1, 'one page load; the wall is never retried around');
    assert.equal(h.alerts.length, 1);
  } finally { await h.cleanup(); }
});

test('unavailable and unreadable pages are reported as such (no counts, never zeros)', async () => {
  for (const outcome of [{ kind: 'unavailable' }, { kind: 'unreadable', step: 'x.metric_group' }] as MetricsRead[]) {
    const h = runnerHarness({ readMetrics: async () => outcome });
    try {
      const job = metricsJob();
      h.runner.start();
      h.runner.addClaimed([job]);
      await h.time.advance(1000);
      const data = h.reports(job.job_id)[0].data;
      assert.equal(data.event === 'metrics' && data.outcome, outcome.kind);
      assert.deepEqual(data.event === 'metrics' && data.counts, {});
      if (outcome.kind === 'unreadable') assert.equal(data.event === 'metrics' && data.step, 'x.metric_group');
    } finally { await h.cleanup(); }
  }
});

test('while stopped or paused the read is skipped (missed, reason paused) without opening a page', async () => {
  const read = scripted(async () => READ);
  const h = runnerHarness({ readMetrics: read.fn });
  try {
    h.runner.start();
    h.runner.emergencyStop();
    const stopped = metricsJob();
    h.runner.addClaimed([stopped]);
    await h.time.advance(1000);
    assert.deepEqual(h.reports(stopped.job_id).map(report => report.data), [{ event: 'missed', reason: 'paused' }]);
    h.runner.resumeAfterStop();
    const held = metricsJob();
    h.store.updateState(state => { state.machine = { paused: true, pause_all: false, synced_at: iso(T0) }; });
    h.runner.addClaimed([held]);
    await h.time.advance(1000);
    assert.deepEqual(h.reports(held.job_id).map(report => report.data), [{ event: 'missed', reason: 'paused' }]);
    assert.equal(read.calls.length, 0);
  } finally { await h.cleanup(); }
});

test('busy with a post: a post due within 45 minutes keeps the read off the browser until that post is done', async () => {
  const read = scripted(async () => READ);
  const h = runnerHarness({ readMetrics: read.fn });
  try {
    h.synced();
    h.runner.start();
    const post = h.job({ not_before: iso(T0 + 20 * MIN), not_after: iso(T0 + 50 * MIN), lease_expires_at: iso(T0 + 65 * MIN) });
    h.runner.addClaimed([post]);
    const job = metricsJob();
    h.runner.addClaimed([job]);
    await h.time.advance(1000);
    assert.equal(machineBusyWithPost(h.store.jobs(), h.time.now()), true);
    await h.time.until(() => h.store.get(post.job_id)?.state === 'done', 40 * MIN);
    const posted = h.time.now();
    assert.equal(h.events_(post.job_id).at(-1), 'result', 'the post went out first');
    await h.time.advance(2 * MIN);
    assert.equal(read.calls.length, 1, 'the read ran once the post was done');
    assert.ok(read.calls[0].at >= posted - 1000, 'never while the post was being prepared or posted');
    assert.deepEqual(h.events_(job.job_id), ['metrics']);
  } finally { await h.cleanup(); }
});

test('busy until the window ends: the read is missed (late), never forced in', async () => {
  const read = scripted(async () => READ);
  const h = runnerHarness({ readMetrics: read.fn });
  try {
    h.synced();
    h.runner.start();
    // A post owned by the owner's click (assist) holds the browser for its whole window.
    h.setGo([], { go: true, mode: 'assist', server_time: iso(T0) });
    const post = h.job({ mode: 'assist', not_before: iso(T0 + 10 * MIN), not_after: iso(T0 + 70 * MIN), lease_expires_at: iso(T0 + 85 * MIN) });
    h.runner.addClaimed([post]);
    const job = metricsJob();
    h.runner.addClaimed([job]);
    await h.time.advance(31 * MIN);
    assert.equal(read.calls.length, 0);
    assert.deepEqual(h.reports(job.job_id).map(report => report.data), [{ event: 'missed', reason: 'late' }]);
  } finally { await h.cleanup(); }
});

test('posting takes priority: a post that needs the browser aborts the read in progress; the read runs again afterwards', async () => {
  let reads = 0;
  const read = scripted(async ctx => {
    reads += 1;
    if (reads === 1) await ctx.sleep(10 * MIN);   // a slow page; aborted when the post starts preparing
    return READ;
  });
  const h = runnerHarness({ readMetrics: read.fn });
  try {
    h.synced();
    h.runner.start();
    const job = metricsJob();
    h.runner.addClaimed([job]);
    await h.time.advance(1000);
    assert.equal(read.calls.length, 1);
    // A post for later today arrives: its preflight needs the browser now.
    const post = h.job({ not_before: iso(T0 + 3 * 3600_000), not_after: iso(T0 + 3 * 3600_000 + 30 * MIN), lease_expires_at: iso(T0 + 4 * 3600_000) });
    h.runner.addClaimed([post]);
    await h.time.advance(2000);
    assert.equal(read.calls[0].aborted(), true, 'the read was abandoned');
    assert.deepEqual(h.events_(post.job_id), ['prepared'], 'the post prepared first');
    assert.deepEqual(h.events_(job.job_id), [], 'nothing was reported for the abandoned read');
    await h.time.until(() => h.events_(job.job_id).length > 0, 5 * MIN);
    assert.deepEqual(h.events_(job.job_id), ['metrics']);
    assert.equal(read.calls.length, 2);
    const order = h.store.outbox().map(entry => entry.report.event);
    assert.ok(order.indexOf('prepared') < order.indexOf('metrics'));
  } finally { await h.cleanup(); }
});

test('a read past its window is missed; a revoked read is released', async () => {
  const read = scripted(async () => READ);
  const h = runnerHarness({ readMetrics: read.fn });
  try {
    h.runner.start();
    const late = metricsJob({}, T0 - 31 * MIN);
    h.runner.addClaimed([late]);
    await h.time.advance(1000);
    assert.equal(h.reports(late.job_id)[0]?.data.event, 'missed');
    const revoked = metricsJob();
    h.runner.addClaimed([revoked]);
    h.store.update(revoked.job_id, value => { value.revoked = true; });
    await h.time.advance(1000);
    assert.equal(h.store.get(revoked.job_id)?.state, 'released');
    assert.equal(read.calls.length, 0);
  } finally { await h.cleanup(); }
});
