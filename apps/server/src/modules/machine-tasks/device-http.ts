// E57 signed device routes: the machine-tasks long poll (session transfers and the machine proxy), the session transfer
// steps, and the proxy report. Each verifies the device signature and reads or writes in one short transaction; the wait
// happens between transactions (§0 rule 8).
import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Problem, SESSION_TRANSFER_MAX_SEALED_BYTES, type Context, type MachineTasksRequest, type MachineTasksResponse, type Row } from '@smartsell/contracts';
import type { SignedDeviceRequest } from '../account/device-control.js';
import type { SignedGateway } from '../worker/device-http.js';
import { applyProxyReport, proxyTask } from '../proxy/settings.js';
import { applyTransferStep } from '../transfer/steps.js';
import { transferTasks } from '../transfer/model.js';
import { machineSignal } from './signal.js';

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
const json = (bytes: Buffer) => {
  try { return JSON.parse(bytes.toString('utf8')) as Record<string, unknown>; } catch { throw new Problem(422, 'INVALID_DEVICE_REQUEST', 'Body must be JSON'); }
};

export function parseMachineCapabilities(value: unknown): MachineTasksRequest['capabilities'] {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return { browser_mode: record.browser_mode === 'own_chrome' ? 'own_chrome' : 'profiles', session_transfer: record.session_transfer === true, proxy: record.proxy === true };
}

/** Everything this machine should know now, and a token that changes when any of it changes. */
export function machineTasks(ctx: Context, device: Row): MachineTasksResponse {
  const transfers = transferTasks(ctx, String(device.id));
  const proxy = proxyTask(ctx, device);
  // The password itself is not hashed into the token, only which generation waits.
  const token = createHash('sha256').update(JSON.stringify({ transfers, proxy: { ...proxy, password: proxy.password?.generation ?? null } })).digest('base64url').slice(0, 32);
  return { token, transfers, proxy, server_time: new Date().toISOString() };
}

export function mountMachineTaskRoutes(ingress: FastifyInstance, gateway: SignedGateway) {
  ingress.post('/api/v1/device/machine-tasks/next', { bodyLimit: 16_384 }, async (request, reply) => {
    const bytes = bodyOf(request);
    const body = json(bytes);
    const waitMs = typeof body.wait_ms === 'number' && Number.isFinite(body.wait_ms) ? Math.max(0, Math.min(25_000, body.wait_ms)) : 25_000;
    const known = typeof body.known === 'string' ? body.known.slice(0, 64) : null;
    const capabilities = parseMachineCapabilities(body.capabilities);
    const workspace = header(request, 'x-smartsell-workspace');
    const first = await gateway.signed('machine_tasks.next', bytes, signedFrom(request), workspace, 16_384,
      (ctx, device) => ({ workspaceId: ctx.workspaceId, deviceId: String(device.id), tasks: machineTasks(ctx, device) }));
    machineSignal().polled(first.workspaceId, first.deviceId, capabilities);
    if (first.tasks.token !== known || waitMs === 0) return { data: first.tasks };
    const abort = new AbortController();
    reply.raw.once('close', () => { if (!reply.raw.writableEnded) abort.abort(); });
    await machineSignal().wait(first.workspaceId, first.deviceId, waitMs, abort.signal);
    if (abort.signal.aborted) return { data: first.tasks };
    return { data: await gateway.continued(first.deviceId, workspace, (ctx, device) => machineTasks(ctx, device)) };
  });

  ingress.post('/api/v1/device/session-transfers/step', { bodyLimit: SESSION_TRANSFER_MAX_SEALED_BYTES * 2 + 16_384 }, async request => {
    const bytes = bodyOf(request);
    const body = json(bytes);
    if (typeof body.transfer_id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(body.transfer_id)) throw new Problem(422, 'INVALID_DEVICE_REQUEST', 'transfer_id is required');
    const data = await gateway.signed(`session_transfer.step:${body.transfer_id}`, bytes, signedFrom(request), header(request, 'x-smartsell-workspace'),
      SESSION_TRANSFER_MAX_SEALED_BYTES * 2 + 16_384, (ctx, device) => applyTransferStep(ctx, device, body));
    return { data };
  });

  ingress.post('/api/v1/device/machine-proxy/report', { bodyLimit: 32_768 }, async request => {
    const bytes = bodyOf(request);
    const body = json(bytes);
    const data = await gateway.signed('machine_proxy.report', bytes, signedFrom(request), header(request, 'x-smartsell-workspace'), 32_768,
      (ctx, device) => { const view = applyProxyReport(ctx, device, body); return { settings: view.settings, applied: view.applied }; });
    return { data };
  });
}
