// E51: what a dry run records for pnpm live-check (hub_dry_run_get), and that a real post never gets dry-run fields.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Problem, Row } from '@smartsell/contracts';
import { boundedDiagnostics } from './device-jobs.js';
import { createDryRunJob } from './dispatch.js';
import { hubFixture } from './fixtures.js';
import { configureWorkerHost } from './model.js';

const HOUR = 3_600_000;
const sha = (char: string) => char.repeat(64);
const code = (expected: string) => (error: unknown) => { assert.equal((error as Problem).code, expected); return true; };
type Report = {
  status: string; terminal: boolean; caption_sent: string; post_clicked: boolean; trace: Row[]; diagnostics: Row | null; evidence_missing: string[];
  evidence: { sha256: string; label: string; download: string }[]; blocker: { code: string; step: string | null; message: string } | null; media: { bundled: boolean } | null;
  machine: { name: string }; channel: { provider: string; handle: string };
};

function startedDryRun(caption = 'SS-LIVE-20270101-abcd 試跑') {
  const f = hubFixture();
  configureWorkerHost({ bundledClip: { sha256: sha('d'), bytes: 1234 } });
  const dry = createDryRunJob(f.ctx, f.account.id, { caption });
  f.claim();
  assert.equal(f.go(dry.id).go, true);
  f.report(dry.id, 'started', { go: 'hub', mode: 'auto' });
  const evidence = (hash: string) => f.ctx.create('file_object', { purpose: 'evidence', worker_job_id: dry.id, sha256: hash, mime_type: 'image/jpeg', size_bytes: 2048,
    scan_status: 'skipped', original_filename: `${dry.id}.jpg` });
  return { f, dry, evidence, report: () => f.run('hub_dry_run_get', {}, { id: dry.id }) as Report };
}

const TRACE = [{ step: 'x.ready', ms: 120, matched: 'primary' }, { step: 'x.upload_done', ms: 900, matched: 'primary' }, { step: 'x.textbox', ms: 30, matched: 'fallback' },
  { step: 'x.post_button', ms: 40, matched: 'primary' }, { step: 'x.discarded', ms: 300, matched: 'primary' }];

test('E51: a finished dry run reports its trace, caption read back, discard check and labelled screenshots; nothing past Post', () => {
  const { f, dry, evidence, report } = startedDryRun();
  evidence(sha('a'));
  f.report(dry.id, 'dry_run_done', { evidence_sha256: [sha('a')], trace: TRACE, diagnostics: {
    caption: { expected: 'SS-LIVE-20270101-abcd 試跑', readback: 'SS-LIVE-20270101-abcd 試跑', matches: true },
    discard: { confirmed: true, marker_visible: false, media_attached: false, evidence_sha256: sha('b') },
  } });
  let seen = report();
  assert.equal(seen.status, 'succeeded');
  assert.equal(seen.terminal, true);
  assert.equal(seen.caption_sent, 'SS-LIVE-20270101-abcd 試跑');
  assert.equal(seen.media?.bundled, true);
  assert.equal(seen.channel.provider, 'x');
  assert.equal(seen.machine.name, 'Mac-B');
  assert.deepEqual(seen.trace.map(step => [step.step, step.matched]), TRACE.map(step => [step.step, step.matched]));
  assert.deepEqual((seen.diagnostics!.caption as Row).matches, true);
  assert.equal((seen.diagnostics!.discard as Row).confirmed, true);
  assert.equal(seen.post_clicked, false);
  assert.deepEqual(seen.evidence.map(item => item.label), ['before_submit']);
  assert.match(seen.evidence[0].download, /^\/files\/[^/]+\/download$/);
  // The after-discard screenshot was reported but has not been uploaded yet.
  assert.deepEqual(seen.evidence_missing, [sha('b')]);
  evidence(sha('b'));
  seen = report();
  assert.deepEqual(seen.evidence.map(item => item.label), ['before_submit', 'after_discard']);
  assert.deepEqual(seen.evidence_missing, []);
  // The event row keeps neither the trace nor the diagnostics (they live on the job row).
  const done = f.ctx.list('worker_job_event').find(row => row.job_id === dry.id && row.event === 'dry_run_done')!;
  assert.equal('trace' in (done.detail as Row), false);
  assert.equal('diagnostics' in (done.detail as Row), false);
});

test('E51: a dry run that stopped keeps how far it got; a real post that stops never gets dry-run fields', async () => {
  const { f, dry, report } = startedDryRun();
  f.report(dry.id, 'blocked', { blocker: { code: 'driver_outdated', phase: 'before_submit', message: '', step: 'x.attached', at: f.ctx.now, evidence_sha256: [sha('c')] },
    trace: TRACE.slice(0, 1).concat([{ step: 'x.attached', ms: 30_000, matched: 'none' }]), diagnostics: {} });
  const seen = report();
  assert.equal(seen.status, 'needs_owner');
  assert.equal(seen.terminal, false);
  assert.equal(seen.blocker?.code, 'driver_outdated');
  assert.equal(seen.blocker?.step, 'x.attached');
  assert.ok(seen.blocker?.message, 'the hub fills in the owner message');
  assert.deepEqual(seen.trace.map(step => step.matched), ['primary', 'none']);
  assert.equal(seen.diagnostics, null);
  assert.deepEqual(seen.evidence_missing, [sha('c')]);

  const g = hubFixture();
  const job = g.jobOf((await g.schedule(HOUR)).id);
  g.prepare(job.id);
  g.at(String(job.not_before));
  g.go(job.id);
  g.report(job.id, 'started', { go: 'hub', mode: 'auto' });
  g.report(job.id, 'blocked', { blocker: { code: 'driver_outdated', phase: 'before_submit', message: '', at: g.ctx.now }, trace: TRACE,
    diagnostics: { caption: { expected: 'x', readback: 'x', matches: true } } });
  assert.equal(g.job(job.id).status, 'needs_owner');
  assert.equal(g.job(job.id).dry_run_diagnostics, undefined);
  assert.equal(g.job(job.id).driver_trace, undefined);
  assert.throws(() => g.run('hub_dry_run_get', {}, { id: job.id }), code('DRY_RUN_NOT_FOUND'));
});

test('E51: a dry run\'s blocker text never asks the owner to click Post or says it may have posted; a real post keeps its text', async () => {
  for (const blockerCode of ['caption_rejected', 'platform_error']) {
    const { f, dry, report } = startedDryRun();
    f.report(dry.id, 'blocked', { blocker: { code: blockerCode, phase: 'before_submit', message: '', at: f.ctx.now }, trace: TRACE.slice(0, 1) });
    const message = report().blocker!.message;
    assert.match(message, /^試跑時 /, message);
    assert.doesNotMatch(message, /自己按發布|可能已經發出/, message);
  }
  const g = hubFixture();
  const job = g.jobOf((await g.schedule(HOUR)).id);
  g.prepare(job.id);
  g.at(String(job.not_before));
  g.go(job.id);
  g.report(job.id, 'started', { go: 'hub', mode: 'auto' });
  g.report(job.id, 'blocked', { blocker: { code: 'caption_rejected', phase: 'before_submit', message: '', at: g.ctx.now } });
  assert.match(String((g.job(job.id).blocker as Row).message), /自己按發布/, 'a real post still asks the owner to check and click');
});

test('E51: a failed dry run keeps its trace; any event past the Post click is reported as post_clicked', () => {
  const { f, dry, report } = startedDryRun();
  f.report(dry.id, 'failed', { code: 'upload_rejected', message: 'X 在時限內沒有完成影片處理。', evidence_sha256: [], trace: TRACE.slice(0, 2), diagnostics: {} });
  const seen = report();
  assert.equal(seen.status, 'failed');
  assert.equal(seen.trace.length, 2);
  assert.equal(seen.post_clicked, false);
  // A dry run must never click Post. If a Worker ever reported it, live-check must see it.
  f.ctx.create('worker_job_event', { job_id: dry.id, at: f.ctx.now, event: 'submitting', actor: 'device', detail: {} });
  assert.equal(report().post_clicked, true);
});

test('E51: diagnostics are bounded — known fields only, text clipped, a bad hash dropped', () => {
  assert.equal(boundedDiagnostics(null), null);
  assert.equal(boundedDiagnostics(['x']), null);
  assert.equal(boundedDiagnostics({ other: 1 }), null);
  const out = boundedDiagnostics({
    caption: { expected: 'e'.repeat(5000), readback: 'r'.repeat(5000), matches: 'yes', extra: 1 },
    discard: { confirmed: 1, marker_visible: 'no', media_attached: true, evidence_sha256: 'not-a-hash' }, extra: { a: 1 },
  })!;
  assert.deepEqual(Object.keys(out).sort(), ['caption', 'discard']);
  assert.deepEqual(out.caption, { expected: 'e'.repeat(300), readback: 'r'.repeat(300), matches: false });
  assert.deepEqual(out.discard, { confirmed: false, marker_visible: null, media_attached: true, evidence_sha256: null });
});
