// read_metrics on the Worker (E55): when a metrics read may use the browser. Posting always takes priority: a machine that is
// preparing, holding, posting or reading back a post — or has one due soon — reads no metrics, and a running read is
// abandoned the moment a post needs the browser (job-runner.ts #session).
import { isLocalFinal, type LocalJob, type LocalState } from './job-store.ts';

/** A post due within this time (prepare lead 30 min plus a margin) keeps metrics reads off the machine. */
export const METRICS_BUSY_LEAD_MS = 45 * 60_000;
/** How long a metrics job waits before it looks again while the machine is busy with a post. */
export const METRICS_BUSY_RETRY_MS = 60_000;
/** States in which a publish job has (or is about to have) the browser. */
const POSTING_STATES: readonly LocalState[] = ['preflighting', 'preparing', 'ready', 'blocked', 'waiting_go', 'running', 'submitting', 'result_pending'];

export function machineBusyWithPost(jobs: readonly LocalJob[], now: number, leadMs = METRICS_BUSY_LEAD_MS): boolean {
  return jobs.some(job => job.claimed.kind === 'publish_post' && !isLocalFinal(job.state) &&
    (POSTING_STATES.includes(job.state) || Date.parse(job.claimed.not_before) - leadMs <= now));
}
