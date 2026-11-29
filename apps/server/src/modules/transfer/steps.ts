// E57 session transfer: what the two Workers report (signed device requests). The hub checks who may take each step and
// in which state, verifies both device signatures, and relays the ciphertext once. It never sees a cookie value: the
// payload is sealed to a key only the target Worker holds. Errors here are never 403 (a Worker reads 403 as "revoked").
import { createHash, createPublicKey, verify } from 'node:crypto';
import {
  Problem, SESSION_TRANSFER_ALG, SESSION_TRANSFER_MAX_COOKIES, SESSION_TRANSFER_MAX_SEALED_BYTES, cookieDomainAllowed, sealedDigestInput,
  transferKeyStatement, transferSealStatement, type Context, type Row, type SealedSession, type SessionTransferBinding, type SessionTransferStepResponse,
  type SessionTransferWaiting,
} from '@smartsell/contracts';
import { locate } from '../../../../../packages/domain/src/publishing/index.js';
import { workerEngine } from '../account/channel-settings.js';
import { liveCheckLoginJob } from '../posting/model.js';
import { machineSignal } from '../machine-tasks/signal.js';
import { sealedRelay } from './relay.js';
import { auditTransfer, LIVE, pushEvent, settle, TRANSFER, transferRows, type TransferRow } from './model.js';

const bad = (message: string) => new Problem(422, 'INVALID_DEVICE_REQUEST', message);
const B64 = /^[A-Za-z0-9_-]{1,700000}$/;
const CODE = /^[A-Z][A-Z0-9_]{1,63}$/;

export function bindingOf(ctx: Context, row: TransferRow): SessionTransferBinding {
  return { workspace_id: ctx.workspaceId, transfer_id: row.id, source_device_id: row.source_device_id, target_device_id: row.target_device_id,
    provider: row.provider, expires_at: row.expires_at };
}

function deviceKey(device: Row | undefined) {
  if (!device || typeof device.public_key !== 'string') return undefined;
  try { return createPublicKey({ key: Buffer.from(device.public_key, 'base64url'), format: 'der', type: 'spki' }); } catch { return undefined; }
}
const verified = (device: Row | undefined, statement: string, signature: unknown) => {
  const key = deviceKey(device);
  return !!key && typeof signature === 'string' && B64.test(signature) && verify(null, Buffer.from(statement), key, Buffer.from(signature, 'base64url'));
};

function parseSealed(value: unknown): SealedSession {
  const sealed = value as SealedSession;
  if (!sealed || typeof sealed !== 'object' || sealed.v !== 1 || sealed.alg !== SESSION_TRANSFER_ALG) throw bad('sealed must be a v1 envelope');
  for (const field of ['source_public_key', 'iv', 'ciphertext', 'tag', 'signature'] as const) {
    if (typeof sealed[field] !== 'string' || !B64.test(sealed[field])) throw bad(`sealed.${field} is invalid`);
  }
  if (sealed.ciphertext.length > SESSION_TRANSFER_MAX_SEALED_BYTES) throw new Problem(413, 'PAYLOAD_TOO_LARGE', 'The sealed sign-in is too large');
  return { v: 1, alg: SESSION_TRANSFER_ALG, source_public_key: sealed.source_public_key, iv: sealed.iv, ciphertext: sealed.ciphertext, tag: sealed.tag, signature: sealed.signature };
}

const WAITING: Record<'source' | 'target', SessionTransferWaiting[]> = { source: ['source_confirm', 'source_chrome'], target: ['target_chrome'] };

export function applyTransferStep(ctx: Context, device: Row, body: Record<string, unknown>): SessionTransferStepResponse {
  const id = body.transfer_id;
  const stored = typeof id === 'string' ? transferRows(ctx).find(row => row.id === id) : undefined;
  const role = stored?.source_device_id === device.id ? 'source' : stored?.target_device_id === device.id ? 'target' : null;
  if (!stored || !role) throw new Problem(404, 'TRANSFER_NOT_FOUND', 'No such transfer for this machine');
  const row = settle(ctx, stored);
  if (!LIVE.includes(row.status)) throw new Problem(409, 'TRANSFER_ENDED', `This transfer is ${row.status}`, { status: row.status });
  const step = body.step;
  const wakeOther = () => machineSignal().wake(ctx.workspaceId, role === 'source' ? row.target_device_id : row.source_device_id);
  const save = (values: Partial<TransferRow>, event: string) =>
    ctx.update(TRANSFER, row.id, { ...values, events: pushEvent(row, ctx.now, event, role) }) as TransferRow;
  const answer = (updated: TransferRow, extra: Partial<SessionTransferStepResponse> = {}) => ({ transfer_id: updated.id, status: updated.status, ...extra });
  const expect = (who: 'source' | 'target', ...statuses: TransferRow['status'][]) => {
    if (role !== who) throw new Problem(409, 'WRONG_SIDE', `Only the ${who} machine takes this step`);
    if (!statuses.includes(row.status)) throw new Problem(409, 'TRANSFER_STATE', `This transfer is ${row.status}`, { status: row.status });
  };
  const binding = bindingOf(ctx, row);

  switch (step) {
    case 'waiting': {
      const waiting = body.waiting as SessionTransferWaiting;
      if (!WAITING[role].includes(waiting)) throw bad('Unknown waiting state');
      if (row.waiting === waiting) return answer(row);
      return answer(save({ waiting }, `waiting:${waiting}`));
    }
    case 'key': {
      expect('target', 'awaiting_target');
      const publicKey = body.public_key;
      if (typeof publicKey !== 'string' || !B64.test(publicKey) || publicKey.length > 200) throw bad('public_key is invalid');
      if (!verified(device, transferKeyStatement(binding, publicKey), body.signature)) throw new Problem(422, 'BAD_TARGET_KEY', 'The key is not signed by this machine');
      const updated = save({ status: 'awaiting_source', waiting: 'source_confirm', target_key: { public_key: publicKey, signature: String(body.signature) } }, 'key');
      auditTransfer(ctx, updated, 'target_ready');
      wakeOther();
      return answer(updated);
    }
    case 'declined': {
      expect('source', 'awaiting_source');
      const updated = save({ status: 'declined', waiting: null, finished_at: ctx.now }, 'declined');
      auditTransfer(ctx, updated, 'declined');
      wakeOther();
      return answer(updated);
    }
    case 'seal': {
      expect('source', 'awaiting_source');
      const sealed = parseSealed(body.sealed);
      const digest = createHash('sha256').update(sealedDigestInput(sealed)).digest('hex');
      if (!verified(device, transferSealStatement(binding, digest), sealed.signature)) throw new Problem(422, 'BAD_SEAL', 'The payload is not signed by this machine');
      const cookies = body.cookies, domains = body.domains;
      if (typeof cookies !== 'number' || !Number.isInteger(cookies) || cookies < 1 || cookies > SESSION_TRANSFER_MAX_COOKIES) throw bad('cookies must be a count');
      if (!Array.isArray(domains) || domains.length > 20 || !domains.every(domain => cookieDomainAllowed(row.provider, domain))) throw bad('domains must be on the allowlist');
      if (!sealedRelay().put(row.id, sealed, Date.parse(row.expires_at))) throw new Problem(409, 'TRANSFER_STATE', 'This transfer is already sealed');
      const updated = save({ status: 'sealed', waiting: null, sealed_sha256: digest, sealed_bytes: sealed.ciphertext.length, cookies, domains: [...new Set(domains as string[])].sort() }, 'sealed');
      auditTransfer(ctx, updated, 'sealed', { cookies, domains: updated.domains, bytes: updated.sealed_bytes });
      wakeOther();
      return answer(updated);
    }
    case 'fetch': {
      expect('target', 'sealed');
      const sealed = sealedRelay().take(row.id);
      if (!sealed) {
        const failed = save({ status: 'failed', error: { code: 'PAYLOAD_LOST', message: 'The hub no longer holds the sealed payload' }, finished_at: ctx.now }, 'failed');
        auditTransfer(ctx, failed, 'failed', { code: 'PAYLOAD_LOST' });
        wakeOther();
        throw new Problem(410, 'PAYLOAD_LOST', 'The hub no longer holds the sealed payload (it restarted); start again');
      }
      const updated = save({ status: 'importing' }, 'delivered');
      auditTransfer(ctx, updated, 'delivered');
      const source = locate(ctx, 'connector_device', row.source_device_id);
      return answer(updated, { sealed, source_public_key: String(source?.public_key ?? '') });
    }
    case 'imported': {
      expect('target', 'importing');
      const cookies = body.cookies;
      if (typeof cookies !== 'number' || !Number.isInteger(cookies) || cookies < 1 || cookies > SESSION_TRANSFER_MAX_COOKIES) throw bad('cookies must be a count');
      // The existing sign-in check (§5.12) on the target machine decides whether the platform accepts the session.
      const job = liveCheckLoginJob(ctx, row.channel_id) ?? workerEngine().createCheckLoginJob(ctx, row.channel_id, { openLoginWindow: false });
      const updated = save({ status: 'verifying', waiting: null, cookies, imported_at: ctx.now, check_job_id: job.id }, 'imported');
      auditTransfer(ctx, updated, 'imported', { cookies, check_task_id: job.id });
      return answer(updated);
    }
    case 'failed': {
      const code = typeof body.code === 'string' && CODE.test(body.code) ? body.code : 'WORKER_FAILED';
      const message = typeof body.message === 'string' ? body.message.slice(0, 500) : '';
      sealedRelay().drop(row.id);
      const updated = save({ status: 'failed', waiting: null, error: { code, message }, finished_at: ctx.now }, `failed:${code}`);
      auditTransfer(ctx, updated, 'failed', { code, by: role });
      wakeOther();
      return answer(updated);
    }
    default: throw bad('Unknown step');
  }
}
