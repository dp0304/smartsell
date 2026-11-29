// E57 machine proxy on the hub: the owner's settings flow, the write-only password (held in memory until that machine's Worker
// takes it, never stored, never read back), 「測試連線」 relayed to the Worker, the Worker App's local change, and no Agent access.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { Records } from '../../../../../packages/db/src/index.ts';
import { configuration } from '../../config.js';
import { agentCallable, discoverOperations, runScopedOperation } from '../../operations.js';
import { startTestHub, type TestHub } from '../machine-tasks/test-hub.ts';
import { ProxySecrets, setProxySecretsForTests } from './settings.js';

const SECRET = 'fixture-proxy-password-41d2';

describe('machine proxy on the hub', { concurrency: false }, () => {
  let hub: TestHub;
  const path = () => `/hub/machines/${hub.macB.id}/proxy`;
  const get = async () => { const response = await hub.ownerCall('GET', path()); assert.equal(response.statusCode, 200, response.body); return response.json().data; };

  before(async () => {
    hub = await startTestHub('machine-proxy');
    for (const device of hub.devices) { await hub.heartbeat(device); await hub.poll(device); }
  });
  after(async () => { await hub?.close(); });

  test('an Agent can neither read, change nor test a machine\'s proxy', async () => {
    const { operations } = await discoverOperations();
    const config = configuration({ NODE_ENV: 'test' });
    for (const name of ['hub_machines_proxy_get', 'hub_machines_proxy_update', 'hub_machines_proxy_test']) {
      const op = operations.find(item => item.name === name)!;
      assert.equal(agentCallable(op), false, name);
      const scope = { workspaceId: randomUUID(), tenantId: randomUUID(), actorId: randomUUID() };
      await assert.rejects(runScopedOperation(new Records(new Map(), false), scope as never, { actorId: scope.actorId, grantId: 'agent-1' }, 'owner', 'req-1',
        { ...op, run: () => ({}) } as never, { params: { id: hub.macB.id }, query: {}, body: { enabled: true, host: 'evil.example', port: 1 } } as never, 'mcp', config),
      (error: { status?: number; code?: string }) => error.status === 403 && error.code === 'HUMAN_REQUIRED', name);
    }
  });

  test('settings are validated with a message that says what to type', async () => {
    for (const [body, field] of [
      [{ enabled: true, scheme: 'http', host: 'http://proxy.example', port: 3128 }, 'host'],
      [{ enabled: true, scheme: 'http', host: 'proxy.example/path', port: 3128 }, 'host'],
      [{ enabled: true, scheme: 'http', host: 'proxy.example', port: 70_000 }, 'port'],
      [{ enabled: true, scheme: 'ftp', host: 'proxy.example', port: 21 }, 'scheme'],
      [{ enabled: true, scheme: 'http', host: '', port: 3128 }, 'host'],
      [{ enabled: true, scheme: 'http', host: 'proxy.example', port: 3128, username: 'a\nb' }, 'username'],
    ] as const) {
      const response = await hub.ownerCall('PUT', path(), body as never);
      assert.equal(response.statusCode, 422, `${field}: ${response.body}`);
      assert.match(response.body, new RegExp(field));
    }
  });

  test('the password is write-only: never returned, delivered once to that machine only, then forgotten by the hub', async () => {
    const saved = await hub.ownerCall('PUT', path(), { enabled: true, scheme: 'http', host: 'proxy.corp.example', port: 3128, username: 'ann', password: SECRET });
    assert.equal(saved.statusCode, 200, saved.body);
    assert.ok(!saved.body.includes(SECRET), 'the answer does not echo it');
    let view = await get();
    assert.deepEqual(view.settings, { ...view.settings, enabled: true, scheme: 'http', host: 'proxy.corp.example', port: 3128, username: 'ann', generation: 1 });
    assert.deepEqual(view.password, { set: false, pending: true, lost: false });
    assert.ok(!JSON.stringify(view).includes(SECRET));
    assert.ok(view.platform_hosts.includes('x.com'));

    const other = await hub.poll(hub.winA);
    assert.equal(other.proxy.password, undefined, 'another machine never sees it');
    const task = await hub.poll(hub.macB);
    assert.deepEqual(task.proxy.password, { generation: 1, value: SECRET });
    assert.equal(task.proxy.settings.generation, 1);

    // A report that carries the password is refused outright.
    const leaky = await hub.report(hub.macB, { status: { generation: 1, applied: true, password_set: true, route: 'pac_auth_provider', error: null, password: SECRET } });
    assert.equal(leaky.statusCode, 422);
    const acked = await hub.report(hub.macB, { status: { generation: 1, applied: true, password_set: true, route: 'pac_auth_provider', error: null }, password_ack: 1 });
    assert.equal(acked.statusCode, 200, acked.body);
    assert.equal(hub.secrets.holds(SECRET), false, 'the hub forgot it');
    view = await get();
    assert.deepEqual(view.password, { set: true, pending: false, lost: false });
    assert.equal(view.applied, true);
    assert.equal((await hub.poll(hub.macB)).proxy.password, undefined);

    // Changing the host keeps the stored password (no password field); clearing the username clears it on the machine.
    await hub.ownerCall('PUT', path(), { enabled: true, scheme: 'http', host: 'proxy2.corp.example', port: 3128, username: 'ann' });
    assert.equal((await hub.poll(hub.macB)).proxy.password, undefined);
    await hub.ownerCall('PUT', path(), { enabled: true, scheme: 'socks5', host: 'proxy2.corp.example', port: 1080, username: null });
    assert.deepEqual((await hub.poll(hub.macB)).proxy.password, { generation: 3, value: null });
  });

  test('a password the hub lost before delivery (restart) is reported as lost, so the owner types it again', async () => {
    await hub.ownerCall('PUT', path(), { enabled: true, scheme: 'http', host: 'proxy.corp.example', port: 3128, username: 'ann', password: SECRET });
    setProxySecretsForTests(new ProxySecrets());
    assert.deepEqual((await get()).password.lost, true);
    setProxySecretsForTests(hub.secrets);
  });

  test('test connection: the request reaches the machine; its result comes back to the web', async () => {
    const asked = await hub.ownerCall('POST', `${path()}/test`, {});
    assert.equal(asked.statusCode, 200, asked.body);
    const { test_id } = asked.json().data;
    assert.equal((await get()).test.pending, true);
    const task = await hub.poll(hub.macB);
    assert.deepEqual(task.proxy.test, { test_id });
    const result = { test_id, at: new Date().toISOString(), generation: 4, results: [
      { provider: 'x', host: 'x.com', ok: true, code: 'ok', message: '透過代理連得到 x.com（HTTP 200）。', ms: 120 },
      { provider: 'tiktok', host: 'www.tiktok.com', ok: false, code: 'proxy_refused', message: '代理伺服器連不到 www.tiktok.com。', ms: 80 } ] };
    assert.equal((await hub.report(hub.macB, { test: result })).statusCode, 200);
    const view = await get();
    assert.equal(view.test.pending, false);
    assert.deepEqual(view.test.result.results.map((item: { code: string }) => item.code), ['ok', 'proxy_refused']);
    assert.equal((await hub.poll(hub.macB)).proxy.test, undefined, 'asked once');
  });

  test('the Worker App changes the proxy locally: the hub gets the settings and password_set, never the password', async () => {
    const response = await hub.report(hub.macB, { local_update: { enabled: true, scheme: 'socks5', host: '10.0.0.2', port: 1080, username: 'bob', password_set: true } });
    assert.equal(response.statusCode, 200, response.body);
    const view = await get();
    assert.equal(view.settings.host, '10.0.0.2');
    assert.equal(view.settings.scheme, 'socks5');
    assert.equal((await hub.poll(hub.macB)).proxy.settings.generation, view.settings.generation);
  });

  test('turning it off is one save; the hub never stored a password anywhere', async () => {
    const off = await hub.ownerCall('PUT', path(), { enabled: false, scheme: 'http', host: '', port: 0, username: null });
    assert.equal(off.statusCode, 200, off.body);
    assert.equal((await hub.poll(hub.macB)).proxy.settings.enabled, false);
    await hub.stop();
    const stored = hub.storedText();
    assert.ok(!stored.includes(SECRET), 'not in records, audit or events');
    assert.ok(stored.includes('account.device.proxy'), 'changes are audited (without the password)');
  });
});
