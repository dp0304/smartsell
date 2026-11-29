// E57 session transfer on the hub: the record (also the audit trail: who, when, from where, to where, which platform; never
// a cookie value), its effective status, the owner's view and what each of the two Workers is told on its poll.
import {
  SESSION_TRANSFER_TERMINAL, type Context, type Row, type SessionTransferStatus, type SessionTransferTask, type SessionTransferView,
  type SessionTransferWaiting, type WorkerJobRecord, type DriverProvider,
} from '@smartsell/contracts';
import { locate } from '../../../../../packages/domain/src/publishing/index.js';
import { audit } from '../account/input.js';
import { bindingFor, sessionFor } from '../account/device-control.js';
import { isLiveJob, loginSummary, machineName } from '../posting/model.js';

const WORKER_JOB = 'worker_job';
import { sealedRelay } from './relay.js';

export const TRANSFER = 'session_transfer';
export const LIVE: readonly SessionTransferStatus[] = ['awaiting_target', 'awaiting_source', 'sealed', 'importing'];

export interface TransferRow extends Row {
  channel_id: string; provider: DriverProvider; handle: string | null; channel_label: string; profile_key: string;
  source_device_id: string; target_device_id: string; domains: string[];
  status: SessionTransferStatus; waiting: SessionTransferWaiting | null;
  created_by: string | null; expires_at: string; finished_at: string | null;
  target_key: { public_key: string; signature: string } | null;
  sealed_sha256: string | null; sealed_bytes: number | null; cookies: number | null; imported_at: string | null;
  check_job_id: string | null; error: { code: string; message: string } | null;
  events: { at: string; event: string; by: 'owner' | 'source' | 'target' | 'hub' }[];
}

const ms = (value: string) => Date.parse(value);
export const terminal = (status: SessionTransferStatus) => SESSION_TRANSFER_TERMINAL.includes(status);

/** Audit event without any payload: ids, machines, platform, counts. */
export function auditTransfer(ctx: Context, row: TransferRow, event: string, extra: Record<string, unknown> = {}) {
  audit(ctx, `hub.session_transfer.${event}`, {
    transfer_id: row.id, channel_id: row.channel_id, provider: row.provider, source_device_id: row.source_device_id,
    target_device_id: row.target_device_id, ...extra,
  });
}

export function transferRows(ctx: Context) { return ctx.list(TRANSFER) as TransferRow[]; }

function checkJob(ctx: Context, row: TransferRow) {
  return row.check_job_id ? locate(ctx, WORKER_JOB, row.check_job_id) as unknown as WorkerJobRecord | undefined : undefined;
}

/** The status as of now: a live transfer past its expiry is expired; a verifying one ends with its check_login job. */
export function effective(ctx: Context, row: TransferRow): { status: SessionTransferStatus; error: TransferRow['error'] } {
  if (terminal(row.status)) return { status: row.status, error: row.error };
  if (LIVE.includes(row.status) && ms(ctx.now) >= ms(row.expires_at)) return { status: 'expired', error: null };
  if (row.status === 'verifying') {
    const job = checkJob(ctx, row);
    if (!job) return { status: 'failed', error: { code: 'CHECK_FAILED', message: 'check_login job missing' } };
    if (isLiveJob(job)) return { status: 'verifying', error: null };
    // The session record says what this very check observed (device-jobs.ts updateSession sets last_check_job_id).
    const binding = bindingFor(ctx, row.channel_id);
    const session = binding ? sessionFor(ctx, binding) : undefined;
    if (session?.last_check_job_id === job.id) {
      if (session.status === 'verified') return { status: 'completed', error: null };
      return { status: 'session_rejected', error: { code: `LOGIN_${String(session.status).toUpperCase()}`.replace(/[^A-Z0-9_]/g, '_'), message: String(session.status) } };
    }
    return { status: 'failed', error: { code: 'CHECK_FAILED', message: job.blocker?.message ?? String(job.status) } };
  }
  return { status: row.status, error: row.error };
}

export function pushEvent(row: TransferRow, at: string, event: string, by: TransferRow['events'][number]['by']) {
  return [...(row.events ?? []), { at, event, by }].slice(-40);
}

/** Writes the effective status when it changed (in write transactions: device steps, polls, owner actions). */
export function settle(ctx: Context, row: TransferRow): TransferRow {
  const now = effective(ctx, row);
  if (now.status === row.status) return row;
  sealedRelay().drop(row.id);
  const updated = ctx.update(TRANSFER, row.id, { status: now.status, error: now.error, waiting: null, finished_at: ctx.now,
    events: pushEvent(row, ctx.now, now.status, 'hub') }) as TransferRow;
  auditTransfer(ctx, updated, now.status, now.error ? { code: now.error.code } : {});
  return updated;
}

export function liveTransferForChannel(ctx: Context, channelId: string) {
  return transferRows(ctx).find(row => row.channel_id === channelId && !terminal(effective(ctx, row).status));
}

const device = (ctx: Context, id: string) => locate(ctx, 'connector_device', id);
const machine = (ctx: Context, id: string) => ({ id, name: machineName(device(ctx, id)) });

/** Known Worker failure codes: [zh-Hant, English]. The Worker's own text is kept as detail. */
const FAILURES: Record<string, [string, string]> = {
  NO_SESSION: ['來源機器的 Chrome 裡沒有這個平台的登入 Cookie。請先在那台機器的 Chrome 登入，再試一次。', 'The source machine\'s Chrome has no sign-in cookies for this platform. Sign in there first, then try again.'],
  SOURCE_PROFILE_MISSING: ['來源機器沒有這個帳號的 SmartSell Chrome 設定檔。請改選有登入這個帳號的機器。', 'The source machine has no SmartSell Chrome profile for this account. Pick a machine that is signed in.'],
  CHROME_NOT_CONNECTED: ['那台機器的 Chrome 沒有連上 SmartSell（擴充功能沒開或 Chrome 沒開）。打開 Chrome 後再試一次。', 'That machine\'s Chrome is not connected to SmartSell (extension or Chrome closed). Open Chrome and try again.'],
  PERMISSION_DENIED: ['Chrome 的權限要求被拒絕，沒有讀取或寫入任何 Cookie。要複製時請在 Chrome 的提示按「允許」。', 'Chrome\'s permission request was declined; no cookie was read or written. Press Allow in Chrome\'s prompt to copy.'],
  BAD_TARGET_KEY: ['目標機器的加密金鑰簽章不對，來源機器拒絕送出。請重新開始；一直發生請回報。', 'The target machine\'s encryption key was not signed by it, so the source refused to send. Start again; report it if it keeps happening.'],
  BAD_SEAL: ['收到的資料不是來源機器簽章的，目標機器拒絕寫入。請重新開始；一直發生請回報。', 'The payload was not signed by the source machine, so the target refused it. Start again; report it if it keeps happening.'],
  DECRYPT_FAILED: ['目標機器無法解開收到的資料（可能 Worker 重新啟動過）。請重新開始。', 'The target could not decrypt the payload (its Worker may have restarted). Start again.'],
  PAYLOAD_LOST: ['中樞在轉交前重新啟動，加密資料已經不在了（中樞只把它放在記憶體）。請重新開始。', 'The hub restarted before handing over the encrypted payload (it is kept in memory only). Start again.'],
  WORKER_RESTARTED: ['目標機器的 SmartSell Worker 重新啟動過，一次性的金鑰已經不在了。請重新開始。', 'The target Worker restarted and its one-time key is gone. Start again.'],
  IMPORT_FAILED: ['目標機器的 Chrome 沒能寫入登入資料。請到那台機器的 Chrome 自己登入一次。', 'The target Chrome could not store the sign-in. Sign in on that machine\'s Chrome instead.'],
  CHROME_PROFILE_AMBIGUOUS: ['目標機器有多個 Chrome 設定檔連上 SmartSell，還不知道這個帳號用哪一個。請先在那台機器的 Worker 為帳號選設定檔。', 'Several Chrome profiles are connected on the target and this account has none chosen yet. Choose one in that Worker first.'],
  COOKIE_REJECTED: ['收到的資料裡有不在允許清單的 Cookie，目標機器整批拒絕，沒有寫入。請回報這個問題。', 'The payload had a cookie outside the allowlist; the target refused all of it. Please report this.'],
  EXTENSION_OUTDATED: ['那台機器的 Chrome 還在用舊版的 SmartSell 擴充功能。請到那台的 chrome://extensions 按 SmartSell Worker 的「重新載入」，再試一次。', 'That machine\'s Chrome still runs the old SmartSell extension. Reload SmartSell Worker in chrome://extensions there, then try again.'],
  PROFILE_IN_USE: ['目標機器的 Chrome 設定檔正在發文或被占用。等它結束後再試一次。', 'The target Chrome profile is busy (posting or open elsewhere). Try again when it is free.'],
  CHECK_FAILED: ['登入資料已寫入，但檢查登入沒有完成。請到帳號頁按「檢查登入」。', 'The sign-in was stored but the login check did not finish. Press “Check login” on the account page.'],
};

export function failureText(error: { code: string; message: string } | null): [string, string] {
  if (!error) return ['發生錯誤。請重新開始。', 'Something went wrong. Start again.'];
  return FAILURES[error.code] ?? [error.message, error.message];
}

function message(row: TransferRow, status: SessionTransferStatus, error: TransferRow['error'], names: { source: string; target: string }): [string, string] {
  const platform = row.provider === 'x' ? 'X' : 'TikTok';
  const account = row.handle ? `${platform} @${row.handle}` : platform;
  switch (status) {
    case 'awaiting_target':
      return row.waiting === 'target_chrome'
        ? [`請到 ${names.target} 的 Chrome，在 SmartSell 開的分頁按「允許」，讓擴充功能可以寫入 ${platform} 的 Cookie。`, `On ${names.target}, press Allow on the page SmartSell opened in Chrome so the extension may store ${platform} cookies.`]
        : [`等待 ${names.target} 的 SmartSell Worker 準備接收（產生一次性的加密金鑰）。`, `Waiting for the SmartSell Worker on ${names.target} to get ready (it makes a one-time encryption key).`];
    case 'awaiting_source':
      return row.waiting === 'source_chrome'
        ? [`請到 ${names.source} 的 Chrome，在 SmartSell 開的分頁按「從這個 Chrome 複製」，並在 Chrome 的權限提示按「允許」。有多個設定檔時，在登入 ${account} 的那一個按。`, `On ${names.source}, press “Copy from this Chrome” on the page SmartSell opened, then Allow in Chrome's prompt — in the profile signed in to ${account}.`]
        : [`請到 ${names.source} 的 SmartSell Worker 確認複製 ${account} 的登入到 ${names.target}。`, `Confirm in the SmartSell Worker on ${names.source} to copy the ${account} sign-in to ${names.target}.`];
    case 'sealed': case 'importing':
      return [`已加密送出，${names.target} 正在寫入登入資料。`, `Encrypted and sent; ${names.target} is storing the sign-in.`];
    case 'verifying':
      return [`已寫入 ${names.target}，正在檢查 ${platform} 是否接受這個登入。`, `Stored on ${names.target}; checking whether ${platform} accepts the sign-in.`];
    case 'completed':
      return [`完成：${names.target} 已用這個登入連上 ${account}。${platform} 可能會通知你有新裝置登入，或要你再驗證一次，這是正常的。`,
        `Done: ${names.target} is signed in to ${account}. ${platform} may tell you about a new device or ask you to verify again; that is expected.`];
    case 'session_rejected':
      return [`${platform} 沒有接受複製過去的登入。請到 ${names.target} 的 Chrome 自己登入一次，再按「檢查登入」。`,
        `${platform} did not accept the copied sign-in. Sign in yourself in ${names.target}'s Chrome, then press “Check login”.`];
    case 'declined':
      return [`你在 ${names.source} 選了「不要」，沒有複製任何資料。`, `You declined on ${names.source}; nothing was copied.`];
    case 'cancelled':
      return ['已取消，沒有複製任何資料。', 'Cancelled; nothing was copied.'];
    case 'expired':
      return ['10 分鐘內沒有完成，這次複製已失效，沒有寫入任何資料。要再試請重新開始。', 'Not finished within 10 minutes; this transfer has expired and nothing was stored. Start again to retry.'];
    case 'failed': return failureText(error);
  }
}

export function transferView(ctx: Context, row: TransferRow): SessionTransferView {
  const { status, error } = effective(ctx, row);
  const source = machine(ctx, row.source_device_id), target = machine(ctx, row.target_device_id);
  const job = checkJob(ctx, row);
  const login = job ? loginSummary(ctx, row.channel_id) : null;
  return {
    transfer_id: row.id, status, waiting: LIVE.includes(status) ? row.waiting ?? null : null,
    channel: { id: row.channel_id, provider: row.provider, handle: row.handle }, source, target, domains: row.domains,
    created_at: String(row.created_at), created_by: row.created_by, expires_at: row.expires_at, finished_at: row.finished_at ?? null,
    cookies: row.cookies ?? null, error, check: job && login ? { task_id: job.id, login: login.state, checked_at: login.checked_at } : null,
    message: message(row, status, error, { source: source.name, target: target.name }),
  };
}

/** What one Worker is told about its live transfers. */
export function transferTasks(ctx: Context, deviceId: string): SessionTransferTask[] {
  const tasks: SessionTransferTask[] = [];
  for (const stored of transferRows(ctx)) {
    if (stored.source_device_id !== deviceId && stored.target_device_id !== deviceId) continue;
    const row = settle(ctx, stored);
    if (!LIVE.includes(row.status)) continue;
    const source = device(ctx, row.source_device_id), target = device(ctx, row.target_device_id);
    if (!source || !target) continue;
    tasks.push({
      transfer_id: row.id, role: row.source_device_id === deviceId ? 'source' : 'target', status: row.status,
      provider: row.provider, handle: row.handle, channel_label: row.channel_label, profile_key: row.profile_key,
      source: { id: source.id, name: machineName(source), public_key: String(source.public_key) },
      target: { id: target.id, name: machineName(target), public_key: String(target.public_key) },
      domains: row.domains, created_at: String(row.created_at), expires_at: row.expires_at, target_key: row.target_key ?? null,
    });
  }
  return tasks.sort((a, b) => a.created_at.localeCompare(b.created_at));
}
