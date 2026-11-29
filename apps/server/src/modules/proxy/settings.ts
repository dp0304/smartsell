// E57 machine proxy on the hub. One proxy per machine, for platform traffic only (connectivity: networks that cannot reach X or
// TikTok directly, or must use a company proxy). Not per account, no rotation: nothing here makes accounts look unrelated.
//
// The hub keeps the non-secret settings on the machine's record. A password typed on the web is write-only: it is held in
// this process's memory until that machine's Worker takes it on its signed poll and stores it in its own vault, then
// forgotten. It never reaches the database, the audit trail, a log or any read.
import { randomUUID } from 'node:crypto';
import {
  ADMIN, MACHINE_PROXY_OFF, Problem, PROXY_PLATFORM_HOSTS, normaliseProxyHost, validProxyPort, type Context, type Data, type MachineProxyReport,
  type MachineProxySettings, type MachineProxyStatus, type MachineProxyTask, type Operation, type ProxyScheme, type ProxyTestResult, type Row,
} from '@smartsell/contracts';
import { deviceConnected } from '../../../../../packages/domain/src/publishing/index.js';
import { requireHuman } from '../../agent-actor.js';
import { audit } from '../account/input.js';
import { machineSignal } from '../machine-tasks/signal.js';

const invalid = (path: string, message: string) => new Problem(422, 'INVALID_ARGUMENTS', `欄位不正確：${path}`, { issues: [{ path, message }] });
const SCHEMES: readonly ProxyScheme[] = ['http', 'https', 'socks5'];
const CONTROL = /[\u0000-\u001f\u007f]/;
const PASSWORD_TTL_MS = 30 * 60_000;
const TEST_TTL_MS = 2 * 60_000;

interface Pending { generation: number; value: string | null; expiresAt: number }
/** Passwords waiting for their machine's Worker, in memory only. */
export class ProxySecrets {
  readonly #pending = new Map<string, Pending>();
  constructor(private readonly now: () => number = Date.now) {}
  set(workspaceId: string, deviceId: string, generation: number, value: string | null) {
    this.#pending.set(`${workspaceId}:${deviceId}`, { generation, value, expiresAt: this.now() + PASSWORD_TTL_MS });
  }
  get(workspaceId: string, deviceId: string) {
    const key = `${workspaceId}:${deviceId}`;
    const entry = this.#pending.get(key);
    if (entry && entry.expiresAt <= this.now()) { this.#pending.delete(key); return undefined; }
    return entry;
  }
  ack(workspaceId: string, deviceId: string, generation: number) {
    const key = `${workspaceId}:${deviceId}`;
    const entry = this.#pending.get(key);
    if (entry && entry.generation <= generation) { this.#pending.delete(key); return true; }
    return false;
  }
  /** Test seam: does any pending value equal this string? */
  holds(value: string) { return [...this.#pending.values()].some(entry => entry.value === value); }
}
let secrets: ProxySecrets | undefined;
export function proxySecrets() { return (secrets ??= new ProxySecrets()); }
export function setProxySecretsForTests(value: ProxySecrets | undefined) { secrets = value; }

interface PasswordState { pending_generation: number | null; stored_generation: number | null; at: string | null }
interface TestState { test_id: string; requested_at: string; requested_by: string | null; result: ProxyTestResult | null }

export function proxySettings(device: Row): MachineProxySettings {
  const value = device.machine_proxy as Partial<MachineProxySettings> | undefined;
  if (!value || typeof value !== 'object') return MACHINE_PROXY_OFF;
  return {
    enabled: value.enabled === true, scheme: SCHEMES.includes(value.scheme as ProxyScheme) ? value.scheme as ProxyScheme : 'http',
    host: typeof value.host === 'string' ? value.host : '', port: typeof value.port === 'number' ? value.port : 0,
    username: typeof value.username === 'string' ? value.username : null, generation: typeof value.generation === 'number' ? value.generation : 0,
    updated_at: typeof value.updated_at === 'string' ? value.updated_at : null,
  };
}
const statusOf = (device: Row) => (device.machine_proxy_status ?? null) as MachineProxyStatus | null;
const passwordOf = (device: Row): PasswordState => ({ pending_generation: null, stored_generation: null, at: null, ...(device.machine_proxy_password as object ?? {}) });
const testOf = (device: Row) => (device.machine_proxy_test ?? null) as TestState | null;

function machine(ctx: Context, id: string) {
  const device = ctx.get('connector_device', id);
  if (device.status === 'revoked') throw new Problem(409, 'DEVICE_INACTIVE', '這台機器已撤銷');
  return device;
}

function credentialText(value: unknown, path: string) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || CONTROL.test(value) || Buffer.byteLength(value) > 255) throw invalid(path, '需為最多 255 個位元組、不含換行的文字');
  return value;
}

export interface ProxyInput { enabled: boolean; scheme: ProxyScheme; host: string; port: number; username: string | null; password?: string | null }

export function parseProxyInput(body: Data, allowPassword: boolean): ProxyInput {
  const allowed = ['enabled', 'scheme', 'host', 'port', 'username', ...(allowPassword ? ['password'] : [])];
  const extra = Object.keys(body ?? {}).filter(key => !allowed.includes(key));
  if (extra.length) throw invalid(extra[0], '不認得的欄位');
  if (typeof body.enabled !== 'boolean') throw invalid('enabled', '需為 true 或 false');
  const scheme = body.scheme ?? 'http';
  if (!SCHEMES.includes(scheme as ProxyScheme)) throw invalid('scheme', '需為 http、https 或 socks5');
  const host = body.host === undefined || body.host === '' ? '' : normaliseProxyHost(body.host);
  if (host === null) throw invalid('host', '需為代理伺服器的主機名稱或 IP，例如 proxy.example.com 或 10.0.0.2（不含 http:// 與路徑）');
  const port = body.port === undefined || body.port === null ? 0 : body.port;
  if (port !== 0 && !validProxyPort(port)) throw invalid('port', '需為 1–65535 的連接埠');
  if (body.enabled && (!host || !port)) throw invalid(!host ? 'host' : 'port', '開啟代理時要填主機與連接埠');
  const username = credentialText(body.username, 'username');
  const input: ProxyInput = { enabled: body.enabled, scheme: scheme as ProxyScheme, host, port: port as number, username };
  if (allowPassword && Object.hasOwn(body, 'password')) input.password = credentialText(body.password, 'password');
  return input;
}

/** Saves settings (from the web, or the Worker App through the machine's signed report) and wakes the Worker. */
export function saveProxy(ctx: Context, device: Row, input: ProxyInput, via: 'web' | 'worker_app') {
  const current = proxySettings(device);
  const generation = current.generation + 1;
  const settings: MachineProxySettings = { enabled: input.enabled, scheme: input.scheme, host: input.host, port: input.port, username: input.username,
    generation, updated_at: ctx.now };
  const values: Data = { machine_proxy: settings };
  // Without a username a password means nothing: the Worker clears it.
  const password = input.username === null ? (current.username !== null || passwordOf(device).stored_generation !== null ? null : undefined) : input.password;
  const passwordChanged = password !== undefined && via === 'web';
  if (passwordChanged) {
    proxySecrets().set(ctx.workspaceId, device.id, generation, password ?? null);
    values.machine_proxy_password = { ...passwordOf(device), pending_generation: generation, at: ctx.now };
  }
  ctx.update('connector_device', device.id, values);
  audit(ctx, 'account.device.proxy', { device_id: device.id, via, enabled: settings.enabled, scheme: settings.scheme, host: settings.host, port: settings.port,
    username_set: settings.username !== null, password_changed: passwordChanged || via === 'worker_app' && input.password !== undefined, generation });
  ctx.emit('account.device.updated', { device_id: device.id, fields: ['machine_proxy'] });
  machineSignal().wake(ctx.workspaceId, device.id);
  return settings;
}

export function proxyView(ctx: Context, device: Row) {
  const settings = proxySettings(device);
  const status = statusOf(device);
  const password = passwordOf(device);
  const pending = password.pending_generation !== null;
  const held = pending && proxySecrets().get(ctx.workspaceId, device.id) !== undefined;
  const test = testOf(device);
  const capabilities = machineSignal().capabilities(ctx.workspaceId, device.id);
  return {
    machine_id: device.id, settings,
    password: { set: status?.password_set === true, pending: pending && held, lost: pending && !held },
    status, applied: status !== null && status.generation === settings.generation && status.applied,
    test: test ? { test_id: test.test_id, requested_at: test.requested_at, result: test.result, pending: !test.result && Date.parse(ctx.now) - Date.parse(test.requested_at) < TEST_TTL_MS } : null,
    worker: { connected: deviceConnected(ctx, device), supports_proxy: capabilities?.proxy === true, browser_mode: capabilities?.browser_mode ?? null },
    platform_hosts: [...PROXY_PLATFORM_HOSTS],
  };
}

/** What the machine's Worker gets on its poll: settings, a password waiting for it, a connection test to run. */
export function proxyTask(ctx: Context, device: Row): MachineProxyTask {
  const settings = proxySettings(device);
  const task: MachineProxyTask = { settings };
  const password = passwordOf(device);
  const pending = password.pending_generation !== null ? proxySecrets().get(ctx.workspaceId, device.id) : undefined;
  if (pending) task.password = { generation: pending.generation, value: pending.value };
  const test = testOf(device);
  if (test && !test.result && Date.parse(ctx.now) - Date.parse(test.requested_at) < TEST_TTL_MS) task.test = { test_id: test.test_id };
  return task;
}

const REPORT_KEYS = ['status', 'password_ack', 'test', 'local_update'];
/** The Worker's report. Anything that looks like a password is refused, so a buggy Worker cannot leak one into the records. */
export function applyProxyReport(ctx: Context, device: Row, body: Data) {
  const extra = Object.keys(body ?? {}).filter(key => !REPORT_KEYS.includes(key));
  if (extra.length) throw new Problem(422, 'INVALID_DEVICE_REQUEST', `Unknown field ${extra[0]}`);
  if (/"password"\s*:/.test(JSON.stringify(body))) throw new Problem(422, 'INVALID_DEVICE_REQUEST', 'A proxy report never carries a password');
  const values: Data = {};
  const status = body.status as MachineProxyReport['status'] | undefined;
  if (status) {
    if (typeof status !== 'object' || typeof status.generation !== 'number' || typeof status.applied !== 'boolean' || typeof status.password_set !== 'boolean') {
      throw new Problem(422, 'INVALID_DEVICE_REQUEST', 'status needs generation, applied and password_set');
    }
    const error = status.error && typeof status.error === 'object'
      ? { code: String(status.error.code).replace(/[^a-z0-9_]/gi, '').slice(0, 40), message: String(status.error.message).slice(0, 500) } : null;
    const route = ['pac_direct', 'pac_auth_provider', 'local_forwarder'].includes(String(status.route)) ? status.route : null;
    values.machine_proxy_status = { generation: status.generation, applied: status.applied, password_set: status.password_set, route, error, reported_at: ctx.now } satisfies MachineProxyStatus;
  }
  if (typeof body.password_ack === 'number' && proxySecrets().ack(ctx.workspaceId, device.id, body.password_ack)) {
    values.machine_proxy_password = { ...passwordOf(device), pending_generation: null, stored_generation: body.password_ack, at: ctx.now };
  }
  const test = body.test as ProxyTestResult | undefined;
  const current = testOf(device);
  if (test && current && test.test_id === current.test_id && Array.isArray(test.results)) {
    const results = test.results.slice(0, 4).map(item => ({ provider: item.provider === 'tiktok' ? 'tiktok' as const : 'x' as const, host: String(item.host).slice(0, 100),
      ok: item.ok === true, code: String(item.code).replace(/[^a-z_]/g, '').slice(0, 40) as ProxyTestResult['results'][number]['code'],
      message: String(item.message).slice(0, 500), ms: Number(item.ms) || 0 }));
    values.machine_proxy_test = { ...current, result: { test_id: test.test_id, at: ctx.now, generation: Number(test.generation) || 0, results } };
  }
  if (Object.keys(values).length) ctx.update('connector_device', device.id, values);
  if (body.local_update) {
    const local = body.local_update as Data;
    const input = parseProxyInput({ enabled: local.enabled, scheme: local.scheme, host: local.host, port: local.port, username: local.username }, false);
    saveProxy(ctx, ctx.get('connector_device', device.id), input, 'worker_app');
  }
  return proxyView(ctx, ctx.get('connector_device', device.id));
}

function update(ctx: Context, id: string, body: Data) {
  requireHuman(ctx, 'hub_machines_proxy_update');
  const input = parseProxyInput(body, true);
  const device = machine(ctx, id);
  saveProxy(ctx, device, input, 'web');
  return proxyView(ctx, ctx.get('connector_device', device.id));
}

function test(ctx: Context, id: string) {
  requireHuman(ctx, 'hub_machines_proxy_test');
  const device = machine(ctx, id);
  if (!proxySettings(device).enabled) throw new Problem(409, 'PROXY_OFF', '這台機器沒有開啟代理。先填好並儲存代理設定，再測試連線。');
  if (!deviceConnected(ctx, device)) throw new Problem(409, 'MACHINE_OFFLINE', '這台機器現在離線，無法測試。打開那台電腦與 SmartSell Worker 後再試。');
  if (machineSignal().capabilities(ctx.workspaceId, device.id)?.proxy !== true) {
    throw new Problem(409, 'WORKER_UNSUPPORTED', '這台機器的 SmartSell Worker 還不支援代理設定，或剛剛才連上。請更新 Worker 後再試。');
  }
  const state: TestState = { test_id: randomUUID(), requested_at: ctx.now, requested_by: ctx.actorId, result: null };
  ctx.update('connector_device', device.id, { machine_proxy_test: state });
  machineSignal().wake(ctx.workspaceId, device.id);
  return { test_id: state.test_id };
}

const path = '/hub/machines/:id/proxy';
export const machineProxyOperations: Operation[] = [
  {
    method: 'GET', path, name: 'hub_machines_proxy_get', roles: ADMIN, summary: 'This machine\'s proxy for platform traffic (person only; the password is never returned)',
    run(ctx, input) { requireHuman(ctx, 'hub_machines_proxy_get'); return proxyView(ctx, machine(ctx, input.params.id!)); },
  },
  {
    method: 'PUT', path, name: 'hub_machines_proxy_update', roles: ADMIN,
    summary: 'Set this machine\'s proxy for platform traffic (person only). The password is write-only and is stored only on that machine',
    contract: { bodyRequired: true, body: { type: 'object', additionalProperties: false, properties: {
      enabled: { type: 'boolean' }, scheme: { type: 'string', enum: [...SCHEMES] }, host: { type: 'string', maxLength: 255 }, port: { type: 'integer', minimum: 0, maximum: 65535 },
      username: { type: ['string', 'null'], maxLength: 255 }, password: { type: ['string', 'null'], maxLength: 255 },
    } } },
    run(ctx, input) { return update(ctx, input.params.id!, input.body); },
  },
  {
    method: 'POST', path: `${path}/test`, name: 'hub_machines_proxy_test', roles: ADMIN, summary: 'Ask this machine to test reaching the platforms through its proxy (person only)',
    run(ctx, input) { return test(ctx, input.params.id!); },
  },
];
