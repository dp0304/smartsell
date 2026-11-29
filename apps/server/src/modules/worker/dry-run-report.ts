import { Problem, READ, type Blocker, type Context, type Data, type Operation, type Row } from '@smartsell/contracts';
import { JOB, isTerminal, jobEvents, locate, machineName, str } from './model.js';
import { isMachineOnline } from './presence.js';

/**
 * E51 `hub_dry_run_get` (GET /hub/dry-runs/:id): one dry run as `pnpm live-check` reads it — the step trace, the caption read
 * back, the discard check, the blocker, every screenshot the Worker uploaded for it, and whether anything past the Post click
 * was ever recorded (it never should be). Read-only; the dry run itself stays person-only (hub_channels_dry_run).
 */

/** Events that only exist once the Post button was clicked. A dry run must never have any of them. */
export const POST_CLICK_EVENTS = ['submitting', 'submitted', 'result', 'outcome_unknown', 'readback_pending'] as const;

const object = (value: unknown): Data => value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {};
const shas = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

function evidenceOf(ctx: Context, job: Row, labels: Map<string, string>) {
  return ctx.list('file_object').filter(row => row.purpose === 'evidence' && row.worker_job_id === job.id && !row.deleted_at)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
    .map(row => ({
      file_id: row.id, sha256: String(row.sha256), label: labels.get(String(row.sha256)) ?? 'screenshot', mime: String(row.mime_type ?? 'image/jpeg'),
      bytes: Number(row.size_bytes) || 0, created_at: String(row.created_at), download: `/files/${encodeURIComponent(row.id)}/download`,
    }));
}

export function dryRunReport(ctx: Context, jobId: string) {
  const job = locate(ctx, JOB, jobId);
  if (!job || job.dry_run !== true) throw new Problem(404, 'DRY_RUN_NOT_FOUND', `沒有這個試跑（${jobId}）。請用 POST /hub/channels/:id/dry-run 開始一次。`);
  const account = locate(ctx, 'social_account', job.social_account_id);
  const device = locate(ctx, 'connector_device', job.device_id);
  const payload = object(job.payload);
  const result = object(job.result);
  const blocker = job.blocker as Blocker | null | undefined;
  const diagnostics = object(job.dry_run_diagnostics);
  const discard = object(diagnostics.discard);
  // Which screenshot is which: the hub only stores hashes, the report names them from where each hash was reported.
  const labels = new Map<string, string>();
  const before = shas(result.evidence_sha256);
  if (before[0]) labels.set(before[0], 'before_submit');
  for (const sha of shas(blocker?.evidence_sha256)) labels.set(sha, 'blocker');
  if (typeof discard.evidence_sha256 === 'string') labels.set(discard.evidence_sha256, 'after_discard');
  const evidence = evidenceOf(ctx, job, labels);
  const stored = new Set(evidence.map(item => item.sha256));
  const expected = [...new Set([...before, ...shas(blocker?.evidence_sha256), ...(typeof discard.evidence_sha256 === 'string' ? [discard.evidence_sha256] : [])])];
  const events = jobEvents(ctx, job.id);
  const media = (Array.isArray(payload.media) ? payload.media : []).map(object)[0];
  const caption = object(payload.caption);
  return {
    job_id: job.id, dry_run: true as const, status: String(job.status), terminal: isTerminal(job),
    channel: { id: String(job.social_account_id), provider: str(account?.provider) ?? null, handle: str(account?.handle) ?? null },
    machine: { id: String(job.device_id), name: machineName(ctx, job.device_id), online: isMachineOnline(ctx, device) },
    driver: job.driver ?? null,
    caption_sent: typeof caption.text === 'string' ? caption.text : '',
    media: media ? { bundled: typeof media.bundled === 'string', filename: str(media.filename) ?? null, bytes: Number(media.bytes) || 0 } : null,
    created_at: String(job.created_at), started_at: str(job.started_at) ?? null, finished_at: str(job.finished_at) ?? null, not_after: String(job.not_after),
    blocker: blocker ? { code: blocker.code, phase: blocker.phase, message: blocker.message, step: blocker.step ?? null, url: blocker.url ?? null,
      resumable_by: blocker.resumable_by, evidence_sha256: shas(blocker.evidence_sha256) } : null,
    failure: job.failure ?? null,
    trace: Array.isArray(job.driver_trace) ? job.driver_trace : [],
    diagnostics: Object.keys(diagnostics).length ? diagnostics : null,
    evidence, evidence_missing: expected.filter(sha => !stored.has(sha)),
    post_clicked: !!job.submitting_at || events.some(row => (POST_CLICK_EVENTS as readonly string[]).includes(String(row.event))),
    events: events.map(row => ({ event: String(row.event), at: String(row.at), actor: String(row.actor ?? 'hub') })),
  };
}

export const dryRunReportOperation: Operation = {
  method: 'GET', path: '/hub/dry-runs/:id', name: 'hub_dry_run_get', roles: READ,
  summary: 'Read one dry run: step trace, caption read back, discard check, blocker and screenshots (pnpm live-check)',
  run: (ctx, { params }) => dryRunReport(ctx, params.id!),
};
