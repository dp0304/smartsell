// Test harness for E57 (session transfer, machine proxy): the real app with the real account ingress and SQLite store, an
// owner session, two paired machines (Mac-B, the channel's bound machine, and Win-A) and an X channel on Mac-B. Used by the
// hub tests and the two-Worker end-to-end test.
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context, Data } from '@smartsell/contracts';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { deviceSignatureHeaders } from '../../../../connector/src/device-client.ts';
import { buildApp } from '../../app.js';
import { configuration } from '../../config.js';
import { makeContext } from '../../context.js';
import { commandBackgroundStore } from '../../integration/command-background.js';
import { createCommerceProviders } from '../../integration/commerce-providers.js';
import { createPublishHost } from '../../integration/publish-host.js';
import { workspaceServices } from '../../integration/workspace-services.js';
import { localStore } from '../../local.js';
import { registerOperationRoutes } from '../../operation-server.js';
import { discoverOperations } from '../../operations.js';
import type { Workspace } from '../../identity.js';
import { ensureChannelSettings } from '../account/channel-settings.js';
import { configureWorkerHost } from '../worker/model.js';
import { MemoryNonceStore, configureDeviceNonces } from '../worker/nonces.js';
import { MachineSignal, setMachineSignalForTests } from './signal.js';
import { SealedRelay, setSealedRelayForTests } from '../transfer/relay.js';
import { ProxySecrets, setProxySecretsForTests } from '../proxy/settings.js';

export interface TestDevice { id: string; key: KeyObject; name: string }

export async function startTestHub(label: string) {
  const dir = mkdtempSync(join(tmpdir(), `smartsell-${label}-`));
  const config = configuration({ SETUP_TOKEN: `${label}-fixture-token`, SMARTSELL_DATA_FILE: join(dir, 'state.sqlite') });
  configureDeviceNonces(new MemoryNonceStore());
  const relay = new SealedRelay();
  const secrets = new ProxySecrets();
  setMachineSignalForTests(new MachineSignal());
  setSealedRelayForTests(relay);
  setProxySecretsForTests(secrets);
  const store = localStore(config.statePath);
  const { operations } = await discoverOperations();
  const providers = createCommerceProviders(config);
  const publishing = createPublishHost(providers.account, undefined, undefined, { driverConfigDirectory: join(dir, 'driver-config') });
  configureWorkerHost({ driverConfigDirectory: join(dir, 'driver-config') });
  const app: FastifyInstance = buildApp({ ...config, registry: new Map(), store, operationApi: { config, operations: operations.map(op => publishing.bindOperation(providers.bindOperation(op))), register: registerOperationRoutes } }).app;
  const background = commandBackgroundStore(store);
  publishing.mount(app, background);
  const setup = await app.inject({ method: 'POST', url: '/api/v1/setup', headers: { 'x-setup-token': config.setupToken! }, payload: {
    username: `${label}-owner`, name: 'Owner', password: 'synthetic-fixture-user-password', workspaceName: label } });
  assert.equal(setup.statusCode, 201, setup.body);
  const workspaceId = setup.json().data.workspaces[0].id as string;
  const ws = (await background.workspaces()).find(item => item.id === workspaceId) as Workspace;
  const cookie = String(setup.headers['set-cookie']).split(';')[0];
  const csrf = (await app.inject({ url: '/api/v1/session/csrf', headers: { cookie } })).json().csrf_token as string;
  const owner = { cookie, 'x-csrf-token': csrf, origin: config.origin };
  const enrich = workspaceServices([]);
  const write = <T>(run: (ctx: Context) => T | Promise<T>) => background.transact(ws, false, (records, scope, identity) => run(enrich(makeContext(records, scope, 'owner'), identity)));
  const read = <T>(run: (ctx: Context) => T) => background.transact(ws, true, (records, scope, identity) => run(enrich(makeContext(records, scope, 'owner'), identity)));

  const devices: TestDevice[] = [];
  for (const name of ['Mac-B', 'Win-A']) {
    const code = await app.inject({ method: 'POST', url: `/api/v1/workspaces/${ws.id}/devices/pairing-codes`, headers: owner, payload: { owned_device_confirmed: true } });
    const pairing = code.json().data.pairing_code as string;
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const public_key = publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
    const proof = sign(null, Buffer.from(JSON.stringify(['smartsell.pair.v1', ws.id, pairing, public_key, 'darwin', name])), privateKey).toString('base64url');
    const paired = await app.inject({ method: 'POST', url: '/api/v1/device/pair', headers: { 'x-smartsell-workspace': ws.id }, payload: { pairing_code: pairing, public_key, platform: 'darwin', name, proof } });
    assert.equal(paired.statusCode, 200, paired.body);
    devices.push({ id: paired.json().data.device_id, key: privateKey, name });
  }
  const [macB, winA] = devices;
  const channelId = await write(ctx => {
    const account = ctx.create('social_account', { provider: 'x', status: 'active', brand_id: null, handle: 'lurelab_x', external_account_id: 'lurelab_x', display_name: 'Lure Lab' });
    const binding = ctx.create('account_execution_binding', { social_account_id: account.id, mode: 'connector', connector_channel: 'browser', device_id: macB.id, connector_mode: 'assist', paused: false });
    ctx.create('browser_session', { binding_id: binding.id, device_id: macB.id, social_account_id: account.id, status: 'login_required' });
    ensureChannelSettings(ctx, account.id);
    return account.id;
  });

  const signed = (device: TestDevice, url: string, action: string, body: Data): InjectOptions => {
    const payload = Buffer.from(JSON.stringify(body));
    return { method: 'POST', url, payload, headers: { ...deviceSignatureHeaders(device.key, ws.id, device.id, action, payload, Date.now()), 'content-type': 'application/json' } };
  };
  const heartbeat = (device: TestDevice) => app.inject(signed(device, '/api/v1/device/heartbeat', 'heartbeat',
    { client_version: '0.4.0', protocol: 2, drivers: [], jobs: [], outbox_depth: 0, worker_time: new Date().toISOString(), applied_sync_generation: 0 }));
  const poll = async (device: TestDevice, known: string | null = null, waitMs = 0) => {
    const response = await app.inject(signed(device, '/api/v1/device/machine-tasks/next', 'machine_tasks.next',
      { wait_ms: waitMs, known, capabilities: { browser_mode: 'profiles', session_transfer: true, proxy: true } }));
    assert.equal(response.statusCode, 200, response.body);
    return response.json().data;
  };
  const step = (device: TestDevice, body: Data & { transfer_id: string }) => app.inject(signed(device, '/api/v1/device/session-transfers/step', `session_transfer.step:${body.transfer_id}`, body));
  const report = (device: TestDevice, body: Data) => app.inject(signed(device, '/api/v1/device/machine-proxy/report', 'machine_proxy.report', body));
  const ownerCall = (method: 'GET' | 'POST' | 'PUT', path: string, body?: Data) => app.inject({ method, url: `/api/v1/workspaces/${ws.id}${path}`, headers: owner,
    ...(body !== undefined && { payload: body }) });
  return {
    dir, config, app, ws, owner, write, read, devices, macB, winA, channelId, relay, secrets, signed, heartbeat, poll, step, report, ownerCall,
    /** Stops the app; the database file then holds everything the hub ever stored (records, audit events, outbox). */
    async stop() { await app.close(); },
    /** The hub's stored state as text (call after stop()): records, audit and events. */
    storedText() {
      const db = new DatabaseSync(config.statePath, { readOnly: true } as never);
      try {
        const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(row => row.name);
        return tables.map(table => JSON.stringify(db.prepare(`SELECT * FROM "${table.replace(/"/g, '')}"`).all())).join('\n');
      } finally { db.close(); }
    },
    async close() { await app.close().catch(() => {}); setMachineSignalForTests(undefined); setSealedRelayForTests(undefined); setProxySecretsForTests(undefined); rmSync(dir, { recursive: true, force: true }); },
  };
}
export type TestHub = Awaited<ReturnType<typeof startTestHub>>;
