// E54 on the hub: the platform's own message, draft mode (「存成平台草稿，你自己發」) and the TikTok cover.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { WORKER_FEATURES, type Problem, type Row } from '@smartsell/contracts';
import { parseSettingsPatch } from '../account/channel-ops.js';
import { channelReadiness, effectiveMode } from '../account/channel-settings.js';
import { alertJobStatus } from '../alerts/index.js';
import { postStatus } from '../workspace/views/hub-model.js';
import { postActions, postDetail, postSummaryOf } from '../workspace/views/posts.js';
import { buildToday } from '../workspace/views/today.js';
import { taskDetail } from '../posting/views.js';
import { hubFixture, type HubFixture } from './fixtures.js';
import { platformText } from './device-jobs.js';
import { authorizeMediaRead } from './media.js';

const HOUR = 3_600_000;
const FEATURES = { features: [...WORKER_FEATURES] };
const code = (expected: string) => (error: unknown) => { assert.equal((error as Problem).code, expected); return true; };
const target = (f: HubFixture, id: string) => f.ctx.get('publish_target', id);
const attempts = (f: HubFixture, targetId: string) => f.ctx.list('execution_attempt').filter(row => row.task_id === f.task(targetId).id);

function draftChannel() {
  const f = hubFixture({ provider: 'tiktok', riskAck: false });
  f.ctx.update('channel_settings', f.settings().id, { execution_mode: 'browser_draft' });
  return f;
}

/** claim + prepared (preflight, final) + go + started + submitting, as a Worker in draft mode reports them. */
function untilSaveDraft(f: HubFixture, jobId: string) {
  f.heartbeat([], FEATURES);
  f.prepare(jobId);
  f.at(String(f.job(jobId).not_before));
  const answer = f.go(jobId);
  assert.ok(answer.go, JSON.stringify(answer));
  assert.equal(answer.go && answer.mode, 'draft');
  f.report(jobId, 'started', { go: 'hub', mode: 'draft' });
  f.report(jobId, 'submitting');
}

// ---------- Draft mode ----------

test('E54 draft mode: no click-Post risk acknowledgement needed; the readiness item counts it like 「我自己按發布」', () => {
  const f = draftChannel();
  assert.equal(effectiveMode(f.ctx, f.account.id), 'draft');
  assert.equal(channelReadiness(f.ctx, f.account.id).risk_ack_or_assist, true);
  // Without draft mode and without the acknowledgement the item stays open (unchanged behaviour).
  f.ctx.update('channel_settings', f.settings().id, { execution_mode: 'browser_auto' });
  assert.equal(channelReadiness(f.ctx, f.account.id).risk_ack_or_assist, false);
});

test('E54 draft mode is TikTok only: an X channel cannot choose it (DRAFT_MODE_UNSUPPORTED)', () => {
  assert.throws(() => parseSettingsPatch({ execution_mode: 'browser_draft' }, 'x'), code('DRAFT_MODE_UNSUPPORTED'));
  assert.deepEqual(parseSettingsPatch({ execution_mode: 'browser_draft' }, 'tiktok'), { execution_mode: 'browser_draft' });
});

test('E54 an older Worker (no platform_draft feature) is told assist, never draft: it would click Post for any other mode', async () => {
  const f = draftChannel();
  const post = await f.schedule(HOUR);
  const job = f.jobOf(post.id);
  const claimed = f.claim();
  assert.equal(claimed.jobs[0]?.mode, 'assist', 'no features listed');
  assert.equal(f.heartbeat([job.id]).jobs[0]?.mode, 'assist');
  assert.equal(f.heartbeat([job.id], FEATURES).jobs[0]?.mode, 'draft', 'the same machine after updating');
  assert.deepEqual(f.ctx.get('connector_device', f.device.id).worker_features, [...WORKER_FEATURES].sort());
});

test('E54 draft saved: final saved_as_draft, nothing posted, no side effect; the owner pastes the URL and it is published', async () => {
  const f = draftChannel();
  const post = await f.schedule(HOUR);
  const job = f.jobOf(post.id);
  untilSaveDraft(f, job.id);
  f.report(job.id, 'draft_saved', { signal: 'toast', evidence_sha256: [], cover: 'none', platform_message: '  Saved to drafts\n' });
  assert.equal(f.job(job.id).status, 'draft_saved');
  assert.equal(postStatus(f.ctx, target(f, post.id)), 'saved_as_draft');
  assert.deepEqual([f.task(post.id).status, f.task(post.id).sub_status], ['blocked', 'saved_as_draft']);
  assert.deepEqual(attempts(f, post.id).map(row => [row.status, row.side_effect_possible]), [['abandoned', false]]);
  assert.equal(f.ctx.list('platform_post').length, 0, 'a draft is not a platform post');
  const summary = postSummaryOf(f.ctx, target(f, post.id));
  assert.equal(summary.platform_message, 'Saved to drafts');
  assert.equal(summary.owner_action?.kind, 'post_draft');
  assert.deepEqual(postActions(f.ctx, target(f, post.id), summary, f.job(job.id) as never), ['confirm_result']);
  // Today: a draft_saved card with 「貼上網址」; the count of drafts waiting.
  const today = buildToday(f.ctx);
  const card = today.attention.find(item => item.id === `post:${post.id}`)!;
  assert.equal(card.kind, 'draft_saved');
  assert.deepEqual(card.actions.map(action => action.kind), ['confirm_result', 'open']);
  assert.match(card.detail, /存成草稿/);
  assert.equal(today.counts.saved_as_draft, 1);
  // The owner is told (normal severity, not an emergency).
  const alert = f.ctx.list('owner_alert').find(row => row.kind === 'draft_saved');
  assert.deepEqual([alert?.severity, alert?.code], ['normal', 'draft_saved']);
  assert.match(String(alert?.body), /存成草稿/);
  assert.equal(alertJobStatus(f.ctx, { job_id: job.id, from: 'submitting', to: 'draft_saved', publish_target_id: post.id }), undefined, 'raised once');
  // Final: nothing re-dispatches it; the owner posts it on TikTok and pastes the URL.
  f.lifecycle();
  assert.equal(f.jobsOf(post.id).length, 1);
  f.run('hub_posts_confirm_result', { url: 'https://www.tiktok.com/@lurelab/video/7300000000000000001' }, { id: post.id });
  assert.deepEqual([f.job(job.id).status, f.task(post.id).status, postStatus(f.ctx, target(f, post.id))], ['succeeded', 'published', 'published']);
  assert.equal(f.job(job.id).submitted_by, 'owner');
});

test('E54 Save draft without a signal, or a failure toast: outcome unknown (never retried), the owner checks the drafts', async () => {
  for (const blocker of ['draft_unconfirmed', 'draft_failed'] as const) {
    const f = draftChannel();
    const post = await f.schedule(HOUR);
    const job = f.jobOf(post.id);
    untilSaveDraft(f, job.id);
    f.report(job.id, 'blocked', { blocker: { code: blocker, phase: 'after_submit', message: '', at: f.ctx.now,
      ...(blocker === 'draft_failed' && { platform_message: "Couldn't save draft. Try again later." }) } });
    assert.equal(f.job(job.id).status, 'outcome_unknown', blocker);
    assert.equal(postStatus(f.ctx, target(f, post.id)), 'unknown');
    assert.match(String((f.job(job.id).blocker as Row).message), /存草稿/);
    f.lifecycle();
    assert.equal(f.jobsOf(post.id).length, 1, 'no second job: never retried');
    const card = buildToday(f.ctx).attention.find(item => item.id === `post:${post.id}`)!;
    assert.equal(card.params?.variant, 'draft');
    if (blocker === 'draft_failed') {
      assert.equal(postSummaryOf(f.ctx, target(f, post.id)).platform_message, "Couldn't save draft. Try again later.");
      assert.match(card.detail, /平台顯示：「Couldn't save draft/);
    }
  }
});

// ---------- The platform's own message ----------

test('E54 platform_message: kept on the blocker cleaned and cut to 300, shown on the post and task; the Worker sentence is not it', async () => {
  const f = hubFixture({ provider: 'tiktok' });
  const post = await f.schedule(HOUR);
  const job = f.jobOf(post.id);
  f.prepare(job.id);
  const long = `\u0007Something went wrong.​ ${'x'.repeat(400)}`;
  f.report(job.id, 'blocked', { blocker: { code: 'platform_error', phase: 'before_submit', message: 'Worker sentence', at: f.ctx.now, platform_message: long } });
  const stored = (f.job(job.id).blocker as Row).platform_message as string;
  assert.equal([...stored].length, 300);
  assert.ok(stored.startsWith('Something went wrong. x'), stored.slice(0, 40));
  assert.equal(postSummaryOf(f.ctx, target(f, post.id)).platform_message, stored);
  assert.equal(postDetail(f.ctx, post.id).post.platform_message, stored);
  const task = taskDetail(f.ctx, job.id) as Record<string, unknown>;
  assert.deepEqual((task.platform_message as Record<string, unknown>).text, stored);
  assert.equal((task.platform_message as Record<string, unknown>).source, 'platform');
  // The Worker's own sentence (message) is not reported as the platform's text.
  const g = hubFixture();
  const other = await g.schedule(HOUR);
  const otherJob = g.jobOf(other.id);
  g.prepare(otherJob.id);
  g.report(otherJob.id, 'blocked', { blocker: { code: 'risk_prompt', phase: 'before_submit', message: 'X @lurelab 出現平台風控提示', at: g.ctx.now } });
  assert.equal((g.job(otherJob.id).blocker as Row).platform_message, undefined);
  assert.equal(postSummaryOf(g.ctx, target(g, other.id)).platform_message, null);
  assert.equal(platformText('  a\u0000b  '), 'a b');
  assert.equal(platformText(42), undefined);
});

test('E54 an unknown outcome keeps the platform text it was reported with; it never changes the status or starts a retry', async () => {
  const f = hubFixture();
  const post = await f.schedule(HOUR);
  const job = f.jobOf(post.id);
  f.prepare(job.id);
  f.at(String(f.job(job.id).not_before));
  f.go(job.id);
  f.report(job.id, 'started', { go: 'hub', mode: 'auto' });
  f.report(job.id, 'submitting');
  f.report(job.id, 'submitted', {});
  f.report(job.id, 'outcome_unknown', { reason: 'readback_exhausted', evidence_sha256: [], platform_message: 'Your post was sent.' });
  assert.equal(f.job(job.id).status, 'outcome_unknown');
  assert.equal(f.job(job.id).platform_message, 'Your post was sent.');
  assert.equal(postStatus(f.ctx, target(f, post.id)), 'unknown', 'a success-sounding text does not make it published');
  assert.equal(postSummaryOf(f.ctx, target(f, post.id)).platform_message, 'Your post was sent.');
  f.lifecycle();
  assert.equal(f.jobsOf(post.id).length, 1);
});

// ---------- The TikTok cover ----------

async function coverPost(f: HubFixture) {
  const file = f.ctx.create('file_object', { purpose: 'asset', sha256: 'd'.repeat(64), scan_status: 'skipped', mime_type: 'image/png', size_bytes: 200_000,
    storage_key: `t/tenant/w/${f.ctx.workspaceId}/objects/${randomUUID()}`, original_filename: 'cover.png' });
  const asset = f.ctx.create('asset', { kind: 'image', brand_id: null, ownership: 'owned', origin: 'agent_upload', status: 'ready', title: 'cover.png' });
  const version = f.ctx.create('asset_version', { asset_id: asset.id, file_object_id: file.id, sha256: 'd'.repeat(64), mime_type: 'image/png', meta: { width: 1200, height: 1600 } });
  f.ctx.update('asset', asset.id, { current_version_id: version.id });
  const clip = await f.variant('Cover test', [{ asset_id: f.asset.id, asset_version_id: f.version.id, role: 'primary' }, { asset_id: asset.id, asset_version_id: version.id, role: 'cover' }]);
  const created = f.run('publishing_create_target', { social_account_id: f.account.id, content_variant_id: clip.id, late_policy: 'skip', grace_minutes: 30,
    scheduled_at: new Date(Date.parse(f.ctx.now) + HOUR).toISOString() }) as Row;
  f.run('publishing_request_approval', {}, { id: created.id });
  return { post: target(f, created.id), cover: { asset, version, file } };
}

test('E54 cover: in the payload, readable by the job, and only claimed by a Worker that supports it', async () => {
  const f = hubFixture({ provider: 'tiktok' });
  const { post, cover } = await coverPost(f);
  const job = f.jobOf(post.id);
  const payload = job.payload as { cover?: { file_id: string; mime: string; kind: string }; media: unknown[] };
  assert.deepEqual([payload.cover?.file_id, payload.cover?.kind, payload.media.length], [cover.file.id, 'image', 1], 'the cover is not a second media item');
  assert.equal(postSummaryOf(f.ctx, post).cover?.media_id, cover.asset.id);
  // An older Worker would drop the cover silently: it is not handed the job.
  assert.equal(f.claim().jobs.length, 0);
  assert.ok(f.timeline(job.id).includes('needs_newer_worker'));
  f.claim();
  assert.equal(f.timeline(job.id).filter(event => event === 'needs_newer_worker').length, 1, 'recorded once');
  const claimed = f.claim([], FEATURES);
  assert.equal(claimed.jobs[0]?.job_id, job.id);
  const read = authorizeMediaRead(f.ctx, f.ctx.get('connector_device', f.device.id), { fileId: cover.file.id, jobId: job.id, fence: Number(f.job(job.id).fencing_token) });
  assert.equal(read.mime, 'image/png');
});

test('E54 cover_failed stops before Post; the owner resumes with the cover, or without it (only for cover_failed)', async () => {
  const f = hubFixture({ provider: 'tiktok' });
  const { post } = await coverPost(f);
  const job = f.jobOf(post.id);
  f.heartbeat([], FEATURES);
  f.prepare(job.id);
  f.at(String(f.job(job.id).not_before));
  f.go(job.id);
  f.report(job.id, 'started', { go: 'hub', mode: 'auto' });
  f.report(job.id, 'blocked', { blocker: { code: 'cover_failed', phase: 'before_submit', message: '', step: 'tt.cover_preview', at: f.ctx.now, platform_message: 'Image too small' } });
  assert.equal(f.job(job.id).status, 'needs_owner');
  const blocker = f.job(job.id).blocker as Row;
  assert.deepEqual([blocker.resumable_by, blocker.platform_message], ['owner', 'Image too small']);
  assert.match(String(blocker.message), /封面/);
  const summary = postSummaryOf(f.ctx, target(f, post.id));
  assert.deepEqual(postActions(f.ctx, target(f, post.id), summary, f.job(job.id) as never), ['resume', 'resume_without_cover', 'cancel']);
  const card = buildToday(f.ctx).attention.find(item => item.id === `post:${post.id}`)!;
  assert.deepEqual(card.actions.map(action => [action.kind, action.body ?? null]), [['resume', {}], ['resume_without_cover', { without_cover: true }], ['open', null]]);
  f.run('hub_jobs_resume', { without_cover: true }, { id: job.id });
  assert.equal(f.job(job.id).skip_cover, true);
  assert.equal(f.heartbeat([job.id], FEATURES).jobs[0]?.skip_cover, true);
  assert.equal(postSummaryOf(f.ctx, target(f, post.id)).cover?.skipped, true);
  // 「不用封面繼續」 is refused for any other blocker.
  const g = hubFixture({ provider: 'tiktok' });
  const other = await g.schedule(HOUR);
  const otherJob = g.jobOf(other.id);
  g.prepare(otherJob.id);
  g.report(otherJob.id, 'blocked', { blocker: { code: 'platform_error', phase: 'before_submit', message: '', at: g.ctx.now } });
  assert.throws(() => g.run('hub_jobs_resume', { without_cover: true }, { id: otherJob.id }), code('RESUME_NOT_ALLOWED'));
});
