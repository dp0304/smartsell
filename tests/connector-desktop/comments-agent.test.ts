// E56: the Worker's comment agent with a fake hub, a fake driver and a fake profile pool. It yields to posting, clicks only
// after the hub's go with "clicking" on disk first, reports a crash-interrupted click as unknown (never again), ends a run
// on any stop or on consecutive failures, gives replies back when the channel's Chrome is busy, and keeps reports that
// could not be sent in a durable outbox.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { CommentsAgent } from '../../apps/connector-desktop/src/runtime/comments-agent.ts';
import { defaultSelectors } from '../../apps/connector-desktop/src/drivers/selectors.ts';
import type { CommentsDriver, ReadResult, ReplyResult } from '../../apps/connector-desktop/src/drivers/comments-types.ts';
import { ProfileError } from '../../apps/connector-desktop/src/runtime/profiles.ts';
import { HubError } from '../../apps/connector-desktop/src/runtime/protocol.ts';
import type { LocalJob } from '../../apps/connector-desktop/src/runtime/job-store.ts';
import type { CommentTaskEnvelope, CommentsReport, ReplyItem } from '../../apps/connector-desktop/src/runtime/contracts.ts';

const channel = { social_account_id: 'acct-x', handle: 'lurelab', display_name: 'Lure Lab', profile_key: 'ch-aaaaaaaaaaaa', expected_identity: 'lurelab' };
const post = { post_id: 'post-1', url: 'https://x.com/lurelab/status/1', external_post_id: '1' };
const item = (id: string): ReplyItem => ({ reply_id: id, post, comment: { ref: `c-${id}`, external_id: null, permalink: null, author_handle: 'fan', text: 'Hi', posted_at: null }, text: `Reply ${id}` });
const readTask = (): CommentTaskEnvelope => ({ task_id: 'task-read', kind: 'read_comments', lease: 1, lease_expires_at: new Date(Date.now() + 600_000).toISOString(),
  payload: { schema: 'smartsell.worker.read_comments.v1', provider: 'x', channel, post, max_comments: 50, max_scrolls: 8 } });
const replyTask = (ids: string[], stopAfter = 3): CommentTaskEnvelope => ({ task_id: 'task-run', kind: 'send_reply', lease: 1, lease_expires_at: new Date(Date.now() + 600_000).toISOString(),
  payload: { schema: 'smartsell.worker.send_reply.v1', provider: 'x', channel, replies: ids.map(item), stop_after_failures: stopAfter } });

type Script = (input: { item: ReplyItem; onBeforeClick(): Promise<boolean> }) => Promise<ReplyResult>;

function harness(t: TestContext, options: { tasks: CommentTaskEnvelope[]; replies?: Script[]; read?: ReadResult; jobs?: LocalJob[]; go?: (id: string) => boolean;
  acquire?: () => Promise<never>; dir?: string; failReports?: number; onReplyDone?: () => void } ) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), 'ss-comments-agent-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const reports: CommentsReport[] = [];
  const clicks: string[] = [];
  const released: string[] = [];
  let failReports = options.failReports ?? 0;
  let jobs = options.jobs ?? [];
  const replies = [...(options.replies ?? [])];
  const driver: CommentsDriver = {
    provider: 'x', version: 'test',
    async readComments() { return options.read ?? { kind: 'read', comments: [], scrolls: 0, complete: true, evidence_sha256: [] }; },
    async sendReply(_ctx, input) {
      const script = replies.shift() ?? (async ({ onBeforeClick }) => (await onBeforeClick()) ? { kind: 'sent', url: 'https://x.com/lurelab/status/9', external_id: '9', evidence_sha256: [] } : { kind: 'skipped' });
      const result = await script({ item: input.item, onBeforeClick: async () => { const go = await input.onBeforeClick(); if (go) clicks.push(input.item.reply_id); return go; } });
      options.onReplyDone?.();
      return result;
    },
  };
  const tasks = [...options.tasks];
  const agent = new CommentsAgent({
    dataDir: dir, drivers: [driver], machineName: 'Mac-B', selectors: () => defaultSelectors(), jobs: () => jobs, emergencyStopped: () => false,
    platformUrl: (_provider, path) => `http://127.0.0.1:1/x${path}`, time: { now: () => Date.now(), sleep: async () => {} }, pollMs: 5,
    profiles: { acquire: options.acquire ?? (async (key: string) => ({ profileKey: key, dir, page: { screenshot: async () => Buffer.from('jpeg') } as never, pin() {}, release() { released.push(key); } })) },
    hub: {
      async commentsNext() { return { task: tasks.shift() ?? null, poll_ms: 5, server_time: new Date().toISOString() }; },
      async commentsReport(report) {
        if (failReports > 0) { failReports--; throw new HubError('network', 'offline'); }
        reports.push(report);
        if (report.event === 'reply_clicking') return { accepted: true, go: options.go ? options.go(report.reply_id) : true };
        return { accepted: true };
      },
      async uploadCommentEvidence() {},
    },
  });
  return { agent, reports, clicks, released, dir, setJobs(next: LocalJob[]) { jobs = next; }, events: () => reports.map(report => `${report.event}${'reply_id' in report && report.reply_id ? `:${report.reply_id}` : ''}${report.event === 'reply_outcome' ? `:${report.outcome}` : ''}${report.event === 'stopped' ? `:${report.code}` : ''}`) };
}

const publishJob = (state: LocalJob['state'], notBeforeInMs: number): LocalJob => ({
  state, claimed: { kind: 'publish_post', not_before: new Date(Date.now() + notBeforeInMs).toISOString(), prepare_lead_min: 30, payload: { channel } },
} as unknown as LocalJob);

test('yields to posting: a post being published, or due within its prepare lead plus 10 minutes, makes the channel busy', t => {
  const h = harness(t, { tasks: [] });
  h.setJobs([publishJob('running', -60_000)]);
  assert.deepEqual(h.agent.busyChannels(), ['acct-x']);
  h.setJobs([publishJob('claimed', 35 * 60_000)]);
  assert.deepEqual(h.agent.busyChannels(), ['acct-x'], 'due in 35 minutes: within 30 min lead + 10 min');
  h.setJobs([publishJob('claimed', 3 * 3_600_000)]);
  assert.deepEqual(h.agent.busyChannels(), []);
  h.setJobs([publishJob('done', -60_000)]);
  assert.deepEqual(h.agent.busyChannels(), []);
});

test('a read: the channel\'s Chrome is leased, comments are reported, the lease is released', async t => {
  const h = harness(t, { tasks: [readTask()], read: { kind: 'read', comments: [{ ref: '5', external_id: '5', permalink: null, author_handle: 'fan', author_name: null, text: 'hi',
    posted_at: null, time_text: null, reply_to_us: true, is_ours: false, parent_ref: null }], scrolls: 1, complete: true, evidence_sha256: ['a'.repeat(64)] } });
  assert.equal(await h.agent.tick(), 0);
  assert.deepEqual(h.events(), ['read_done']);
  assert.deepEqual(h.released, ['ch-aaaaaaaaaaaa']);
});

test('a reply run: go → click → sent for each, then done; "clicking" is on disk before every click', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ss-comments-run-'));
  const onDisk = () => (JSON.parse(readFileSync(join(dir, 'comments-state.json'), 'utf8')) as { clicking: { reply_id: string } | null }).clicking?.reply_id ?? null;
  const h = harness(t, { dir, tasks: [replyTask(['r1', 'r2'])], replies: [
    async ({ onBeforeClick }) => { assert.ok(await onBeforeClick()); assert.equal(onDisk(), 'r1', 'written before the click'); return { kind: 'sent', url: 'https://x.com/lurelab/status/91', external_id: '91', evidence_sha256: [] }; },
    async ({ onBeforeClick }) => { assert.ok(await onBeforeClick()); assert.equal(onDisk(), 'r2'); return { kind: 'sent', url: 'https://x.com/lurelab/status/92', external_id: '92', evidence_sha256: [] }; },
  ] });
  await h.agent.tick();
  assert.deepEqual(h.events(), ['reply_clicking:r1', 'reply_outcome:r1:sent', 'reply_clicking:r2', 'reply_outcome:r2:sent', 'done']);
  assert.deepEqual(h.clicks, ['r1', 'r2']);
  assert.deepEqual(h.agent.outbox, []);
  assert.equal(onDisk(), null, 'cleared once the outcome is in the outbox');
});

test('the hub says no at the click: nothing is clicked, this and the rest are given back, the run ends', async t => {
  const h = harness(t, { tasks: [replyTask(['r1', 'r2', 'r3'])], go: () => false });
  await h.agent.tick();
  assert.deepEqual(h.clicks, []);
  assert.deepEqual(h.events(), ['reply_clicking:r1', 'reply_outcome:r1:skipped', 'reply_outcome:r2:skipped', 'reply_outcome:r3:skipped', 'done']);
});

test('fail-stop: a stop screen ends the whole run at once', async t => {
  const h = harness(t, { tasks: [replyTask(['r1', 'r2'])], replies: [
    async ({ onBeforeClick }) => { await onBeforeClick(); return { kind: 'stopped', code: 'rate_limited', message: 'too fast', phase: 'after_click', evidence_sha256: [] }; },
  ] });
  await h.agent.tick();
  assert.deepEqual(h.events(), ['reply_clicking:r1', 'stopped:r1:rate_limited']);
  const stop = h.reports.at(-1) as Extract<CommentsReport, { event: 'stopped' }>;
  assert.equal(stop.phase, 'after_click');
  assert.deepEqual(h.clicks, ['r1'], 'r2 never clicked');
});

test('fail-stop: consecutive failures (failed or unknown) up to the hub\'s limit stop the run', async t => {
  const h = harness(t, { tasks: [replyTask(['r1', 'r2', 'r3'], 2)], replies: [
    async ({ onBeforeClick }) => { await onBeforeClick(); return { kind: 'failed', reason: 'refused', clicked: true, evidence_sha256: [] }; },
    async ({ onBeforeClick }) => { await onBeforeClick(); return { kind: 'unknown', reason: 'not_confirmed', evidence_sha256: [] }; },
  ] });
  await h.agent.tick();
  assert.deepEqual(h.events(), ['reply_clicking:r1', 'reply_outcome:r1:failed', 'reply_clicking:r2', 'reply_outcome:r2:unknown', 'stopped:consecutive_failures']);
});

test('yields mid-run: once a post needs the machine, the rest of the run is given back untouched', async t => {
  let h!: ReturnType<typeof harness>;
  h = harness(t, { tasks: [replyTask(['r1', 'r2', 'r3'])], onReplyDone: () => h.setJobs([publishJob('ready', 60_000)]) });
  await h.agent.tick();
  assert.deepEqual(h.events(), ['reply_clicking:r1', 'reply_outcome:r1:sent', 'reply_outcome:r2:skipped', 'reply_outcome:r3:skipped', 'done']);
});

test('the channel\'s Chrome is busy: a read reports it, a reply run gives its replies back (never a pause)', async t => {
  const busy = async () => { throw new ProfileError('profile_in_use', 'busy'); };
  const read = harness(t, { tasks: [readTask()], acquire: busy });
  await read.agent.tick();
  assert.deepEqual(read.events(), ['stopped:profile_in_use']);
  const run = harness(t, { tasks: [replyTask(['r1', 'r2'])], acquire: busy });
  await run.agent.tick();
  assert.deepEqual(run.events(), ['reply_outcome:r1:skipped', 'reply_outcome:r2:skipped', 'done']);
});

test('a crash after the click: the reply found "clicking" on disk is reported unknown, never clicked again', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ss-comments-crash-'));
  writeFileSync(join(dir, 'comments-state.json'), JSON.stringify({ clicking: { task_id: 'task-run', lease: 1, reply_id: 'r1', at: new Date().toISOString() }, outbox: [] }));
  const h = harness(t, { tasks: [], dir });
  h.agent.recover();
  await h.agent.tick();
  assert.deepEqual(h.events(), ['reply_outcome:r1:unknown']);
  assert.equal((h.reports[0] as Extract<CommentsReport, { event: 'reply_outcome' }>).reason, 'worker_restarted');
  assert.deepEqual(h.clicks, []);
});

test('reports that cannot be sent stay in the durable outbox and go out later, in order', async t => {
  const h = harness(t, { tasks: [readTask()], failReports: 1 });
  await h.agent.tick();
  assert.equal(h.agent.outbox.length, 1, 'kept on disk');
  assert.deepEqual(h.events(), []);
  await h.agent.tick();
  assert.deepEqual(h.events(), ['read_done']);
  assert.equal(h.agent.outbox.length, 0);
});
