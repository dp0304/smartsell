// Signed device routes of comment tasks (phase1-design E56, Appendix B.2 additions). Each checks the device signature and
// does its work in one short transaction; evidence bytes are stored between two transactions, like §8.13.
//   POST /api/v1/device/comments/next              action comments.next
//   POST /api/v1/device/comments/report            action comments.report:<task_id>
//   PUT  /api/v1/device/comments/evidence/:task_id action comments.evidence:<task_id>:<lease>  (raw JPEG/PNG, x-smartsell-lease)
import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Problem, type Context, type Data, type Row } from '@smartsell/contracts';
import type { SignedDeviceRequest } from '../account/device-control.js';
import type { SignedGateway } from '../worker/device-http.js';
import { EVIDENCE_MAX_BYTES } from '../worker/media.js';
import { sha256, workerHost } from '../worker/model.js';
import { COMMENT_TASK } from './comments-model.js';
import { commentsNext, commentsReport } from './comments-device.js';

const EVIDENCE_PER_TASK = 20;
const header = (request: FastifyRequest, name: string) => {
  const value = request.headers[name];
  return typeof value === 'string' ? value : undefined;
};
const required = (request: FastifyRequest, name: string) => {
  const value = header(request, name);
  if (!value || value.length > 512) throw new Problem(401, 'INVALID_DEVICE_PROOF', `Missing ${name}`);
  return value;
};
const signedFrom = (request: FastifyRequest): SignedDeviceRequest => ({ device_id: required(request, 'x-smartsell-device'), timestamp: required(request, 'x-smartsell-timestamp'),
  nonce: required(request, 'x-smartsell-nonce'), signature: required(request, 'x-smartsell-signature') });
const bodyOf = (request: FastifyRequest) => Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
const json = (bytes: Buffer): Data => {
  try {
    const value = JSON.parse(bytes.toString('utf8')) as unknown;
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Data;
  } catch { /* below */ }
  throw new Problem(422, 'INVALID_DEVICE_REQUEST', 'Body must be a JSON object');
};
const opaque = (value: unknown, name: string) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new Problem(422, 'INVALID_DEVICE_REQUEST', `Invalid ${name}`);
  return value;
};

interface Upload { taskId: string; sha256: string; mime: string; size: number }

/** The machine ran (or runs) the task; JPEG/PNG; at most 4 MiB and 20 per task; a hash already stored is a duplicate. */
export function authorizeCommentEvidence(ctx: Context, device: Row, input: Upload) {
  const task = ctx.list(COMMENT_TASK).find(row => row.id === input.taskId);
  if (!task || task.device_id !== device.id) throw new Problem(404, 'COMMENT_TASK_NOT_FOUND', 'Unknown comment task');
  if (!['image/jpeg', 'image/png'].includes(input.mime)) throw new Problem(415, 'EVIDENCE_TYPE_UNSUPPORTED', 'Evidence must be JPEG or PNG');
  if (input.size < 1 || input.size > EVIDENCE_MAX_BYTES) throw new Problem(413, 'EVIDENCE_TOO_LARGE', 'Evidence must be at most 4 MiB');
  const stored = ctx.list('file_object').filter(row => row.purpose === 'evidence' && row.comment_task_id === task.id && !row.deleted_at);
  const duplicate = stored.find(row => row.sha256 === input.sha256);
  if (!duplicate && stored.length >= EVIDENCE_PER_TASK) throw new Problem(409, 'EVIDENCE_LIMIT', 'A comment task keeps at most 20 screenshots');
  return { task, duplicate };
}

export function recordCommentEvidence(ctx: Context, device: Row, input: Upload & { storage_key: string; object_nonce: string; bucket: string }) {
  const { task, duplicate } = authorizeCommentEvidence(ctx, device, input);
  if (duplicate) return { file_object_id: duplicate.id, duplicate: true as const, orphan: input.storage_key };
  const file = ctx.create('file_object', {
    tenant_id: ctx.tenantId, workspace_id: ctx.workspaceId, created_by_id: `device:${device.id}`, storage_key: input.storage_key, object_nonce: input.object_nonce,
    bucket: input.bucket, mime_type: input.mime, size_bytes: input.size, sha256: input.sha256,
    original_filename: `comments-${task.id}-${input.sha256.slice(0, 12)}.${input.mime === 'image/png' ? 'png' : 'jpg'}`,
    scan_status: 'skipped', purpose: 'evidence', retention_until: null, deleted_at: null, comment_task_id: task.id, device_id: device.id,
  });
  ctx.create('evidence', { kind: 'screenshot', file_object_id: file.id, captured_at: ctx.now, linked_resource_type: 'comment_task', linked_resource_id: task.id,
    captured_by: `device:${device.id}`, sha256: input.sha256 } as Data);
  return { file_object_id: file.id };
}

export function mountCommentDeviceRoutes(ingress: FastifyInstance, gateway: SignedGateway) {
  ingress.post('/api/v1/device/comments/next', { bodyLimit: 16_384 }, async request => {
    const bytes = bodyOf(request);
    const body = json(bytes);
    const data = await gateway.signed('comments.next', bytes, signedFrom(request), header(request, 'x-smartsell-workspace'), 16_384,
      (ctx, device) => commentsNext(ctx, device, body));
    return { data };
  });

  ingress.post('/api/v1/device/comments/report', { bodyLimit: 512 * 1024 }, async request => {
    const bytes = bodyOf(request);
    const body = json(bytes);
    const taskId = opaque(body.task_id, 'task_id');
    const data = await gateway.signed(`comments.report:${taskId}`, bytes, signedFrom(request), header(request, 'x-smartsell-workspace'), 512 * 1024,
      (ctx, device) => commentsReport(ctx, device, body));
    return { data };
  });

  ingress.put<{ Params: { task_id: string } }>('/api/v1/device/comments/evidence/:task_id', { bodyLimit: EVIDENCE_MAX_BYTES + 1024 }, async request => {
    const bytes = bodyOf(request);
    const taskId = opaque(request.params.task_id, 'task_id');
    const lease = Number(header(request, 'x-smartsell-lease'));
    if (!Number.isSafeInteger(lease) || lease < 0) throw new Problem(422, 'INVALID_DEVICE_REQUEST', 'Invalid x-smartsell-lease');
    const mime = (header(request, 'content-type') ?? '').split(';')[0].trim().toLowerCase();
    const upload = { taskId, sha256: sha256(bytes), mime, size: bytes.byteLength };
    const first = await gateway.signed(`comments.evidence:${taskId}:${lease}`, bytes, signedFrom(request), header(request, 'x-smartsell-workspace'), EVIDENCE_MAX_BYTES,
      (ctx, device) => ({ device_id: device.id, duplicate: authorizeCommentEvidence(ctx, device, upload).duplicate?.id, tenant: ctx.tenantId, workspace: ctx.workspaceId }));
    if (first.duplicate) return { data: { sha256: upload.sha256, file_object_id: first.duplicate, duplicate: true } };
    const storage = workerHost().storage;
    if (!storage) throw new Problem(503, 'MEDIA_UNAVAILABLE', 'Media storage is not configured on this hub');
    const nonce = randomUUID();
    const key = `t/${first.tenant}/w/${first.workspace}/objects/${nonce}`;
    const temp = join(tmpdir(), `smartsell-comment-evidence-${nonce}`);
    try {
      await writeFile(temp, bytes, { mode: 0o600 });
      await storage.write(key, { path: temp, size: bytes.byteLength, sha256: upload.sha256, mime });
    } finally { await rm(temp, { force: true }); }
    const recorded = await gateway.continued(first.device_id, header(request, 'x-smartsell-workspace'),
      (ctx, device) => recordCommentEvidence(ctx, device, { ...upload, storage_key: key, object_nonce: nonce, bucket: storage.bucket }));
    if ('orphan' in recorded) await storage.remove(key).catch(() => {});
    return { data: { sha256: upload.sha256, file_object_id: recorded.file_object_id } };
  });
}
