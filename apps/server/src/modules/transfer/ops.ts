// E57 session transfer: the owner's operations. All of them are person-only (operations.ts HUMAN_ONLY): starting one moves a
// platform sign-in between machines, and an Agent may neither do that nor watch it. Each also calls requireHuman itself.
import {
  ADMIN, DRIVER_PROVIDERS, Problem, SESSION_COOKIE_DOMAINS, SESSION_TRANSFER_TTL_MS, type Context, type Data, type DriverProvider, type Operation,
} from '@smartsell/contracts';
import { deviceConnected, locate } from '../../../../../packages/domain/src/publishing/index.js';
import { requireHuman } from '../../agent-actor.js';
import { ensureChannelSettings } from '../account/channel-settings.js';
import { channelMachine, machineName } from '../posting/model.js';
import { machineSignal } from '../machine-tasks/signal.js';
import { sealedRelay } from './relay.js';
import { auditTransfer, effective, liveTransferForChannel, pushEvent, settle, TRANSFER, transferRows, transferView, type TransferRow } from './model.js';

const invalid = (path: string, message: string) => new Problem(422, 'INVALID_ARGUMENTS', `欄位不正確：${path}`, { issues: [{ path, message }] });
const ID = /^[A-Za-z0-9_-]{1,128}$/;

function stringField(body: Data, name: string) {
  const value = body[name];
  if (typeof value !== 'string' || !ID.test(value)) throw invalid(name, '需為 id');
  return value;
}

function wakeBoth(ctx: Context, row: TransferRow) {
  machineSignal().wake(ctx.workspaceId, row.source_device_id);
  machineSignal().wake(ctx.workspaceId, row.target_device_id);
}

function start(ctx: Context, body: Data) {
  requireHuman(ctx, 'hub_session_transfers_start');
  const extra = Object.keys(body ?? {}).filter(key => key !== 'channel_id' && key !== 'source_machine_id');
  if (extra.length) throw invalid(extra[0], '不認得的欄位');
  const channelId = stringField(body, 'channel_id');
  const sourceId = stringField(body, 'source_machine_id');
  const account = locate(ctx, 'social_account', channelId);
  if (!account || account.status !== 'active' || !DRIVER_PROVIDERS.includes(account.provider as DriverProvider)) {
    throw new Problem(422, 'CHANNEL_NOT_FOUND', '找不到這個帳號，或它不是 X 或 TikTok 帳號。');
  }
  const provider = account.provider as DriverProvider;
  const { device: target } = channelMachine(ctx, account.id);
  if (!target) throw new Problem(409, 'NO_TARGET_MACHINE', '這個帳號還沒有綁定發文的機器。先在帳號頁選機器，再複製登入。');
  const source = locate(ctx, 'connector_device', sourceId);
  if (!source || source.status === 'revoked') throw new Problem(422, 'MACHINE_NOT_FOUND', '找不到來源機器，或它已撤銷。');
  if (source.id === target.id) throw new Problem(422, 'SAME_MACHINE', `來源與目標都是 ${machineName(target)}。請選另一台已登入這個帳號的機器。`);
  for (const [role, device] of [['來源', source], ['目標', target]] as const) {
    if (!deviceConnected(ctx, device)) throw new Problem(409, 'MACHINE_OFFLINE', `${role}機器 ${machineName(device)} 現在離線。打開那台電腦與 SmartSell Worker 後再試一次。`);
    if (machineSignal().capabilities(ctx.workspaceId, device.id)?.session_transfer !== true) {
      throw new Problem(409, 'WORKER_UNSUPPORTED', `${role}機器 ${machineName(device)} 的 SmartSell Worker 還不支援複製登入，或剛剛才連上。請更新 Worker 後再試一次。`);
    }
  }
  const live = liveTransferForChannel(ctx, account.id);
  if (live) throw new Problem(409, 'TRANSFER_IN_PROGRESS', '這個帳號已經有一個進行中的登入複製。等它完成或取消後再開始新的。', { transfer_id: live.id });
  const settings = ensureChannelSettings(ctx, account.id);
  const handle = typeof account.handle === 'string' && account.handle ? account.handle : null;
  const row = ctx.create(TRANSFER, {
    channel_id: account.id, provider, handle, channel_label: `${provider === 'x' ? 'X' : 'TikTok'}${handle ? ` @${handle}` : ''}`,
    profile_key: settings.chrome_profile_key, source_device_id: source.id, target_device_id: target.id,
    domains: [...SESSION_COOKIE_DOMAINS[provider]], status: 'awaiting_target', waiting: null, created_by: ctx.actorId,
    expires_at: new Date(Date.parse(ctx.now) + SESSION_TRANSFER_TTL_MS).toISOString(), finished_at: null, target_key: null,
    sealed_sha256: null, sealed_bytes: null, cookies: null, imported_at: null, check_job_id: null, error: null,
    events: [{ at: ctx.now, event: 'started', by: 'owner' }],
  }) as TransferRow;
  auditTransfer(ctx, row, 'started', { by: ctx.actorId, domains: row.domains, expires_at: row.expires_at });
  wakeBoth(ctx, row);
  return transferView(ctx, row);
}

function cancel(ctx: Context, id: string) {
  requireHuman(ctx, 'hub_session_transfers_cancel');
  const stored = transferRows(ctx).find(item => item.id === id);
  if (!stored) throw new Problem(404, 'TRANSFER_NOT_FOUND', '找不到這次登入複製。');
  const row = settle(ctx, stored);
  if (row.status === 'importing' || row.status === 'verifying') {
    throw new Problem(409, 'TRANSFER_IMPORTING', '目標機器已經在寫入，無法取消。完成後如果不要這個登入，請在那台機器的 Chrome 登出。');
  }
  if (!['awaiting_target', 'awaiting_source', 'sealed'].includes(row.status)) return transferView(ctx, row);
  sealedRelay().drop(row.id);
  const updated = ctx.update(TRANSFER, row.id, { status: 'cancelled', waiting: null, finished_at: ctx.now, events: pushEvent(row, ctx.now, 'cancelled', 'owner') }) as TransferRow;
  auditTransfer(ctx, updated, 'cancelled', { by: ctx.actorId });
  wakeBoth(ctx, updated);
  return transferView(ctx, updated);
}

function list(ctx: Context, query: Record<string, string>) {
  requireHuman(ctx, 'hub_session_transfers_list');
  const channel = query.channel_id;
  return transferRows(ctx).filter(row => !channel || row.channel_id === channel)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 20).map(row => transferView(ctx, row));
}

function get(ctx: Context, id: string) {
  requireHuman(ctx, 'hub_session_transfers_get');
  const row = transferRows(ctx).find(item => item.id === id);
  if (!row) throw new Problem(404, 'TRANSFER_NOT_FOUND', '找不到這次登入複製。');
  return { ...transferView(ctx, row), expired: effective(ctx, row).status === 'expired' };
}

const path = '/hub/session-transfers';
export const sessionTransferOperations: Operation[] = [
  {
    method: 'POST', path, name: 'hub_session_transfers_start', roles: ADMIN,
    summary: 'Copy a channel\'s platform sign-in from another of the owner\'s machines to its bound machine (person only; confirmed on the source machine)',
    contract: { bodyRequired: true, body: { type: 'object', additionalProperties: false, properties: { channel_id: { type: 'string', maxLength: 128 }, source_machine_id: { type: 'string', maxLength: 128 } } } },
    run(ctx, input) { return start(ctx, input.body); },
  },
  {
    method: 'GET', path, name: 'hub_session_transfers_list', roles: ADMIN, summary: 'Recent sign-in transfers (person only)',
    run(ctx, input) { return list(ctx, input.query); },
  },
  {
    method: 'GET', path: `${path}/:id`, name: 'hub_session_transfers_get', roles: ADMIN, summary: 'One sign-in transfer (person only)',
    run(ctx, input) { return get(ctx, input.params.id!); },
  },
  {
    method: 'POST', path: `${path}/:id/cancel`, name: 'hub_session_transfers_cancel', roles: ADMIN,
    summary: 'Cancel a sign-in transfer before the target stores it (person only)',
    run(ctx, input) { return cancel(ctx, input.params.id!); },
  },
];
