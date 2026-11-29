// E57 session transfer on the hub, over the real signed device routes: only a person starts it (an Agent token is refused),
// the steps follow the state machine with both device signatures checked, the ciphertext is relayed once, a transfer
// expires after 10 minutes and can be cancelled, and the hub stores no cookie value anywhere — only an audit trail of who,
// when, from where, to where and which platform.
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { SESSION_TRANSFER_TTL_MS, type SessionTransferBinding, type SessionTransferTask } from '@smartsell/contracts';
import { seal, TargetKey } from '../../../../connector-desktop/src/session-transfer/crypto.ts';
import { Records } from '../../../../../packages/db/src/index.ts';
import { configuration } from '../../config.js';
import { agentCallable, discoverOperations, runScopedOperation } from '../../operations.js';
import { startTestHub, type TestDevice, type TestHub } from '../machine-tasks/test-hub.ts';

const VALUE = 'fixture-session-value-7c1f9e';
const cookies = [{ name: 'auth_token', value: VALUE, domain: '.x.com', host_only: false, path: '/', secure: true, http_only: true, same_site: 'no_restriction' as const, expires: 1_900_000_000 }];

describe('session transfer on the hub', { concurrency: false }, () => {
  let hub: TestHub;
  const bindingOf = (task: SessionTransferTask): SessionTransferBinding => ({ workspace_id: hub.ws.id, transfer_id: task.transfer_id, source_device_id: task.source.id,
    target_device_id: task.target.id, provider: task.provider, expires_at: task.expires_at });
  const tasksOf = async (device: TestDevice) => (await hub.poll(device)).transfers as SessionTransferTask[];
  const start = async () => {
    const response = await hub.ownerCall('POST', '/hub/session-transfers', { channel_id: hub.channelId, source_machine_id: hub.winA.id });
    assert.equal(response.statusCode, 200, response.body);
    return response.json().data as { transfer_id: string; status: string; message: [string, string] };
  };
  const view = async (id: string) => (await hub.ownerCall('GET', `/hub/session-transfers/${id}`)).json().data as { status: string; message: [string, string]; cookies: number | null; check: { task_id: string } | null };

  before(async () => {
    hub = await startTestHub('session-transfer');
    for (const device of hub.devices) { assert.equal((await hub.heartbeat(device)).statusCode, 200); await hub.poll(device); }
  });
  after(async () => { await hub?.close(); });

  test('an Agent can neither start, list, read nor cancel a transfer (403 HUMAN_REQUIRED, before the operation runs)', async () => {
    const { operations } = await discoverOperations();
    const config = configuration({ NODE_ENV: 'test' });
    for (const name of ['hub_session_transfers_start', 'hub_session_transfers_list', 'hub_session_transfers_get', 'hub_session_transfers_cancel']) {
      const op = operations.find(item => item.name === name);
      assert.ok(op, name);
      assert.equal(agentCallable(op), false, `${name} is not offered to an Agent`);
      let ran = false;
      const scope = { workspaceId: randomUUID(), tenantId: randomUUID(), actorId: randomUUID() };
      await assert.rejects(runScopedOperation(new Records(new Map(), false), scope as never, { actorId: scope.actorId, grantId: 'agent-connection-1' }, 'owner', 'req-1',
        { ...op, run: () => { ran = true; return {}; } } as never, { params: { id: randomUUID() }, query: {}, body: { channel_id: hub.channelId, source_machine_id: hub.winA.id } } as never, 'mcp', config),
      (error: { status?: number; code?: string }) => error.status === 403 && error.code === 'HUMAN_REQUIRED', name);
      assert.equal(ran, false, `${name} never ran`);
    }
    assert.equal((await hub.read(ctx => ctx.list('session_transfer'))).length, 0, 'nothing was created');
  });

  test('refused with a clear reason: same machine, unknown channel, a second live transfer', async () => {
    const same = await hub.ownerCall('POST', '/hub/session-transfers', { channel_id: hub.channelId, source_machine_id: hub.macB.id });
    assert.equal(same.statusCode, 422);
    assert.match(same.body, /SAME_MACHINE/);
    const unknown = await hub.ownerCall('POST', '/hub/session-transfers', { channel_id: 'nope', source_machine_id: hub.winA.id });
    assert.match(unknown.body, /CHANNEL_NOT_FOUND/);
  });

  test('the whole relay: target key → owner confirms on the source → sealed → fetched once → imported → check_login', async () => {
    const started = await start();
    assert.equal(started.status, 'awaiting_target');
    assert.match(started.message[0], /Mac-B/);
    const again = await hub.ownerCall('POST', '/hub/session-transfers', { channel_id: hub.channelId, source_machine_id: hub.winA.id });
    assert.equal(again.statusCode, 409);
    assert.match(again.body, /TRANSFER_IN_PROGRESS/);

    const [targetTask] = await tasksOf(hub.macB);
    assert.equal(targetTask.role, 'target');
    assert.deepEqual(targetTask.domains, ['x.com', 'twitter.com']);
    assert.equal(targetTask.target_key, null);
    assert.equal((await tasksOf(hub.winA))[0].role, 'source');
    const binding = bindingOf(targetTask);

    // The target's one-time key must carry the target's own device signature.
    const key = TargetKey.create(binding);
    const { privateKey: stranger } = generateKeyPairSync('ed25519');
    const forged = await hub.step(hub.macB, { transfer_id: targetTask.transfer_id, step: 'key', public_key: key.publicKey, signature: key.signature(stranger) });
    assert.equal(forged.statusCode, 422);
    assert.match(forged.body, /BAD_TARGET_KEY/);
    const wrongSide = await hub.step(hub.winA, { transfer_id: targetTask.transfer_id, step: 'key', public_key: key.publicKey, signature: key.signature(hub.winA.key) });
    assert.equal(wrongSide.statusCode, 409);
    const keyed = await hub.step(hub.macB, { transfer_id: targetTask.transfer_id, step: 'key', public_key: key.publicKey, signature: key.signature(hub.macB.key) });
    assert.equal(keyed.statusCode, 200, keyed.body);
    assert.equal((await view(targetTask.transfer_id)).status, 'awaiting_source');

    const [sourceTask] = await tasksOf(hub.winA);
    assert.equal(sourceTask.target_key?.public_key, key.publicKey);
    const sealed = seal(binding, { v: 1, transfer_id: binding.transfer_id, provider: 'x', exported_at: new Date().toISOString(), cookies }, key.publicKey, hub.winA.key);
    const badDomains = await hub.step(hub.winA, { transfer_id: sourceTask.transfer_id, step: 'seal', sealed, cookies: 1, domains: ['google.com'] });
    assert.equal(badDomains.statusCode, 422, 'domains outside the allowlist are refused');
    const fromHub = seal(binding, { v: 1, transfer_id: binding.transfer_id, provider: 'x', exported_at: '', cookies }, key.publicKey, stranger);
    const notSource = await hub.step(hub.winA, { transfer_id: sourceTask.transfer_id, step: 'seal', sealed: fromHub, cookies: 1, domains: ['x.com'] });
    assert.equal(notSource.statusCode, 422, 'an envelope not signed by the source machine is refused');
    const sealedStep = await hub.step(hub.winA, { transfer_id: sourceTask.transfer_id, step: 'seal', sealed, cookies: 1, domains: ['x.com'] });
    assert.equal(sealedStep.statusCode, 200, sealedStep.body);
    const twice = await hub.step(hub.winA, { transfer_id: sourceTask.transfer_id, step: 'seal', sealed, cookies: 1, domains: ['x.com'] });
    assert.equal(twice.statusCode, 409, 'sealed once');

    // The hub holds only ciphertext, in memory.
    assert.equal(hub.relay.entries().length, 1);
    assert.ok(!JSON.stringify(hub.relay.entries()).includes(VALUE));

    const fetched = await hub.step(hub.macB, { transfer_id: targetTask.transfer_id, step: 'fetch' });
    assert.equal(fetched.statusCode, 200, fetched.body);
    assert.equal(hub.relay.entries().length, 0, 'handed over and forgotten');
    const fetchAgain = await hub.step(hub.macB, { transfer_id: targetTask.transfer_id, step: 'fetch' });
    assert.equal(fetchAgain.statusCode, 409, 'the ciphertext is delivered once');
    const opened = key.open(fetched.json().data.sealed, fetched.json().data.source_public_key);
    assert.equal(opened.cookies[0].value, VALUE);

    const imported = await hub.step(hub.macB, { transfer_id: targetTask.transfer_id, step: 'imported', cookies: 1, domains: ['x.com'] });
    assert.equal(imported.statusCode, 200, imported.body);
    const verifying = await view(targetTask.transfer_id);
    assert.equal(verifying.status, 'verifying');
    assert.ok(verifying.check?.task_id, 'the channel\'s check_login job was created');
    assert.equal(verifying.cookies, 1);
    assert.deepEqual(await tasksOf(hub.macB), [], 'nothing left for the Workers');

    // The platform refuses the session: the check observed login_required.
    await hub.write(ctx => {
      ctx.update('worker_job', verifying.check!.task_id, { status: 'succeeded' });
      const session = ctx.list('browser_session').find(row => row.social_account_id === hub.channelId)!;
      ctx.update('browser_session', session.id, { status: 'login_required', last_check_job_id: verifying.check!.task_id, checked_at: ctx.now });
    });
    const rejected = await view(targetTask.transfer_id);
    assert.equal(rejected.status, 'session_rejected');
    assert.match(rejected.message[0], /沒有接受複製過去的登入。請到 Mac-B 的 Chrome 自己登入一次/);
  });

  test('a check that saw the platform accept the session completes the transfer', async () => {
    const started = await start();
    const [task] = await tasksOf(hub.macB);
    const key = TargetKey.create(bindingOf(task));
    await hub.step(hub.macB, { transfer_id: task.transfer_id, step: 'key', public_key: key.publicKey, signature: key.signature(hub.macB.key) });
    const sealed = seal(bindingOf(task), { v: 1, transfer_id: task.transfer_id, provider: 'x', exported_at: '', cookies }, key.publicKey, hub.winA.key);
    await hub.step(hub.winA, { transfer_id: task.transfer_id, step: 'seal', sealed, cookies: 1, domains: ['x.com'] });
    await hub.step(hub.macB, { transfer_id: task.transfer_id, step: 'fetch' });
    await hub.step(hub.macB, { transfer_id: task.transfer_id, step: 'imported', cookies: 1, domains: ['x.com'] });
    const check = (await view(started.transfer_id)).check!.task_id;
    await hub.write(ctx => {
      ctx.update('worker_job', check, { status: 'succeeded' });
      const session = ctx.list('browser_session').find(row => row.social_account_id === hub.channelId)!;
      ctx.update('browser_session', session.id, { status: 'verified', last_check_job_id: check, checked_at: ctx.now });
    });
    const done = await view(started.transfer_id);
    assert.equal(done.status, 'completed');
    assert.match(done.message[0], /可能會通知你有新裝置登入，或要你再驗證一次，這是正常的/);
  });

  test('single use and expiry: after 10 minutes nothing can be keyed, sealed or fetched', async () => {
    const started = await start();
    const row = await hub.read(ctx => ctx.list('session_transfer').find(item => item.id === started.transfer_id)!);
    assert.equal(Date.parse(String(row.expires_at)) - Date.parse(String(row.created_at)), SESSION_TRANSFER_TTL_MS);
    const [task] = await tasksOf(hub.macB);
    const key = TargetKey.create(bindingOf(task));
    await hub.write(ctx => ctx.update('session_transfer', started.transfer_id, { expires_at: new Date(Date.now() - 1000).toISOString() }));
    const late = await hub.step(hub.macB, { transfer_id: task.transfer_id, step: 'key', public_key: key.publicKey, signature: key.signature(hub.macB.key) });
    assert.equal(late.statusCode, 409);
    assert.match(late.body, /TRANSFER_ENDED/);
    assert.equal((await view(started.transfer_id)).status, 'expired');
    assert.deepEqual(await tasksOf(hub.macB), []);
    assert.deepEqual(await tasksOf(hub.winA), []);
  });

  test('cancel: the owner stops it before the target stores anything; both Workers stop seeing it', async () => {
    const started = await start();
    const [task] = await tasksOf(hub.macB);
    const key = TargetKey.create(bindingOf(task));
    await hub.step(hub.macB, { transfer_id: task.transfer_id, step: 'key', public_key: key.publicKey, signature: key.signature(hub.macB.key) });
    const cancelled = await hub.ownerCall('POST', `/hub/session-transfers/${started.transfer_id}/cancel`, {});
    assert.equal(cancelled.statusCode, 200, cancelled.body);
    assert.equal(cancelled.json().data.status, 'cancelled');
    assert.deepEqual(await tasksOf(hub.winA), []);
    const sealed = seal(bindingOf(task), { v: 1, transfer_id: task.transfer_id, provider: 'x', exported_at: '', cookies }, key.publicKey, hub.winA.key);
    const tooLate = await hub.step(hub.winA, { transfer_id: task.transfer_id, step: 'seal', sealed, cookies: 1, domains: ['x.com'] });
    assert.equal(tooLate.statusCode, 409);
    assert.equal(hub.relay.entries().length, 0);
  });

  test('declined on the source machine, and a failure reported by a Worker, end the transfer with a message for the owner', async () => {
    const first = await start();
    let [task] = await tasksOf(hub.macB);
    const key = TargetKey.create(bindingOf(task));
    await hub.step(hub.macB, { transfer_id: task.transfer_id, step: 'key', public_key: key.publicKey, signature: key.signature(hub.macB.key) });
    assert.equal((await hub.step(hub.winA, { transfer_id: task.transfer_id, step: 'waiting', waiting: 'source_chrome' })).statusCode, 200);
    assert.match((await view(first.transfer_id)).message[0], /從這個 Chrome 複製/);
    assert.equal((await hub.step(hub.winA, { transfer_id: task.transfer_id, step: 'declined' })).statusCode, 200);
    assert.equal((await view(first.transfer_id)).status, 'declined');
    const second = await start();
    [task] = await tasksOf(hub.winA);
    assert.equal((await hub.step(hub.winA, { transfer_id: task.transfer_id, step: 'failed', code: 'NO_SESSION', message: 'no cookies' })).statusCode, 200);
    const failed = await view(second.transfer_id);
    assert.equal(failed.status, 'failed');
    assert.match(failed.message[0], /沒有這個平台的登入 Cookie/);
    const stranger = await hub.step(hub.winA, { transfer_id: 'does-not-exist', step: 'fetch' });
    assert.equal(stranger.statusCode, 404, 'never 403 (a Worker reads 403 as revoked)');
  });

  test('the hub stored no cookie value anywhere; the audit names who, when, from where, to where and the platform', async () => {
    await hub.stop();
    const stored = hub.storedText();
    assert.ok(!stored.includes(VALUE), 'no cookie value in records, audit or events');
    assert.ok(!stored.includes('auth_token'), 'not even cookie names');
    for (const action of ['hub.session_transfer.started', 'hub.session_transfer.target_ready', 'hub.session_transfer.sealed', 'hub.session_transfer.delivered',
      'hub.session_transfer.imported', 'hub.session_transfer.cancelled', 'hub.session_transfer.declined', 'hub.session_transfer.failed', 'hub.session_transfer.expired']) {
      assert.ok(stored.includes(action), action);
    }
    assert.ok(stored.includes(hub.macB.id) && stored.includes(hub.winA.id));
  });
});
