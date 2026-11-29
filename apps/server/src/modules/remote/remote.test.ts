// E50 remote control on the hub: the broker pairs an Agent's command with the machine's long poll, only that machine
// can answer it, and the owner's settings are validated strictly.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Problem, type Context, type Data, type Row } from '@smartsell/contracts';
import { PHONE_OWNER_MESSAGES, withPhoneOwnerMessage } from '../../integration/mcp-hub-tools.js';
import { RemoteBroker } from './broker.js';
import { parseCapabilities } from './device-http.js';
import { normaliseSite, remoteOperations, remoteSettings } from './settings.js';

const caps = { browser: true, phones: [] };

test('a command reaches the machine\'s waiting poll; its answer resolves the Agent\'s call and remembers the session', async () => {
  const broker = new RemoteBroker();
  const poll = broker.next('ws', 'mac-b', caps, 5000);
  assert.equal(broker.listening('ws', 'mac-b'), true);
  const call = broker.submit('ws', 'mac-b', 'browser', { op: 'open', url: 'https://seller.example.com/' });
  const envelope = await poll;
  assert.ok(envelope);
  assert.deepEqual(envelope.command, { op: 'open', url: 'https://seller.example.com/' });
  assert.equal(broker.resolve('ws', 'win-c', { command_id: envelope.command_id, ok: true, result: {} }), false, 'another machine cannot answer');
  assert.equal(broker.resolve('ws', 'mac-b', { command_id: envelope.command_id, ok: true, result: { session_id: 's-1', title: 'x' } }), true);
  assert.deepEqual(await call, { session_id: 's-1', title: 'x' });
  assert.deepEqual(broker.sessionMachine('s-1'), { workspaceId: 'ws', deviceId: 'mac-b' });
});

test('a command waits in the queue for the next poll; a refusal becomes a Problem with the Worker\'s code', async () => {
  const broker = new RemoteBroker();
  await broker.next('ws', 'mac-b', caps, 0);
  const call = broker.submit('ws', 'mac-b', 'browser', { op: 'snapshot', session_id: 's' });
  const envelope = await broker.next('ws', 'mac-b', caps, 1000);
  broker.resolve('ws', 'mac-b', { command_id: envelope!.command_id, ok: false, error: { code: 'SITE_NOT_ALLOWED', message: 'not allowed' } });
  await assert.rejects(call, (error: unknown) => error instanceof Problem && error.code === 'SITE_NOT_ALLOWED');
});

test('no Worker listening: refused at once; no answer: MACHINE_TIMEOUT', async () => {
  const broker = new RemoteBroker();
  await assert.rejects(broker.submit('ws', 'gone', 'browser', { op: 'snapshot' }), (error: unknown) => error instanceof Problem && error.code === 'MACHINE_NOT_LISTENING');
  await broker.next('ws', 'mac-b', caps, 0);
  await assert.rejects(broker.submit('ws', 'mac-b', 'browser', { op: 'snapshot' }, { timeoutMs: 50 }), (error: unknown) => error instanceof Problem && error.code === 'MACHINE_TIMEOUT');
});

test('a poll ends with null after its wait, or at once when the Worker disconnects', async () => {
  const broker = new RemoteBroker();
  assert.equal(await broker.next('ws', 'mac-b', caps, 20), null);
  const abort = new AbortController();
  const pending = broker.next('ws', 'mac-b', caps, 20_000, abort.signal);
  abort.abort();
  assert.equal(await pending, null);
});

test('settings: sites normalised to hosts; bad sites, apps and fields refused; off when never set', () => {
  assert.equal(normaliseSite('https://Seller.Shopee.tw/portal/x', 0), 'seller.shopee.tw');
  assert.equal(normaliseSite('*.myshopify.com', 0), '*.myshopify.com');
  assert.equal(normaliseSite('127.0.0.1:4100', 0), '127.0.0.1:4100');
  for (const bad of ['*', '*.com', 'javascript:alert(1)', 'a b.com', '', 42]) assert.throws(() => normaliseSite(bad, 0), Problem, String(bad));
  assert.deepEqual(remoteSettings({ id: 'd' } as never), { browser: { enabled: false, sites: [] }, phone: { enabled: false, apps: [], adb_keyboard: false }, updated_at: null });
});

test('capabilities from the Worker are bounded and validated', () => {
  assert.deepEqual(parseCapabilities({ browser: true, phones: [{ serial: 'R5CT1', model: 'SM A546E', state: 'device' }, { serial: 'bad serial!' }] }),
    { browser: true, phones: [{ serial: 'R5CT1', model: 'SM A546E', state: 'device' }] });
  assert.deepEqual(parseCapabilities('nonsense'), { browser: false, phones: [] });
});

/** One machine in memory, enough for the settings operation (it only reads and updates connector_device). */
function machine(remote_control?: Data) {
  const device = { id: 'mac-b', status: 'active', display_name: 'Mac-B', version: 1, ...(remote_control && { remote_control }) } as unknown as Row;
  const events: string[] = [];
  const ctx = {
    actorId: 'owner', role: 'owner', tenantId: 't', workspaceId: 'ws', now: '2026-11-29T01:00:00.000Z',
    list: () => [device], get: () => device,
    update: (_kind: string, _id: string, data: Data) => Object.assign(device, data),
    emit: (type: string) => { events.push(type); },
  } as unknown as Context;
  const run = (body: Data) => remoteOperations[0].run(ctx, { body, params: { id: 'mac-b' }, query: {} }) as { remote_control: { phone: Data } };
  return { device, ctx, run, events };
}

test('E58: phone.adb_keyboard is off unless a person turns it on; it is stored, read back and validated like the other fields', () => {
  // Settings saved before E58 have no adb_keyboard: off.
  assert.equal(remoteSettings({ id: 'd', remote_control: { phone: { enabled: true, apps: ['com.xingin.xhs'] } } } as never).phone.adb_keyboard, false);
  const { run, device, events } = machine();
  assert.equal(run({ phone: { enabled: true, apps: ['com.xingin.xhs'] } }).remote_control.phone.adb_keyboard, false, 'not sent: off');
  assert.deepEqual(run({ phone: { enabled: true, apps: ['com.xingin.xhs'], adb_keyboard: true } }).remote_control.phone,
    { enabled: true, apps: ['com.xingin.xhs'], adb_keyboard: true });
  assert.equal(remoteSettings(device).phone.adb_keyboard, true);
  assert.ok(events.includes('account.audit.recorded'), 'the change is audited');
  assert.throws(() => run({ phone: { enabled: true, apps: ['com.xingin.xhs'], adb_keyboard: 'yes' } }),
    (error: Problem) => error.code === 'INVALID_ARGUMENTS' && (error.details!.issues as { path: string }[])[0].path === 'phone.adb_keyboard');
  // The JSON schema the REST layer checks lists it too (additionalProperties: false would refuse it otherwise).
  const phoneSchema = (remoteOperations[0].contract as { body: { properties: { phone: { properties: Data } } } }).body.properties.phone.properties;
  assert.deepEqual(phoneSchema.adb_keyboard, { type: 'boolean' });
});

test('E58: the phone codes the owner has to act on carry an owner_message in Traditional Chinese', () => {
  assert.deepEqual(Object.keys(PHONE_OWNER_MESSAGES).sort(), ['ADB_KEYBOARD_FAILED', 'ADB_KEYBOARD_MISSING', 'TEXT_NOT_SUPPORTED']);
  assert.match(PHONE_OWNER_MESSAGES.ADB_KEYBOARD_MISSING, /安裝/);
  assert.match(PHONE_OWNER_MESSAGES.ADB_KEYBOARD_MISSING, /英文、數字仍然可以/);
  assert.match(PHONE_OWNER_MESSAGES.TEXT_NOT_SUPPORTED, /允許暫時切換到 ADBKeyboard 輸入中文/);
  // The broker turns the Worker's refusal into a Problem; phone_act adds the owner's message and keeps the Agent's.
  const broker = new RemoteBroker();
  void broker.next('ws', 'mac-b', caps, 1000).then(envelope => broker.resolve('ws', 'mac-b', { command_id: envelope!.command_id, ok: false, error: { code: 'ADB_KEYBOARD_MISSING', message: 'ADBKeyboard is not installed on this phone.' } }));
  const refused = broker.submit('ws', 'mac-b', 'phone', { op: 'act', action: { kind: 'type', text: '新魚餌' } }).catch(withPhoneOwnerMessage);
  return refused.then(error => {
    assert.ok(error instanceof Problem);
    assert.equal(error.code, 'ADB_KEYBOARD_MISSING');
    assert.equal(error.message, 'ADBKeyboard is not installed on this phone.');
    assert.equal(error.details?.owner_message, PHONE_OWNER_MESSAGES.ADB_KEYBOARD_MISSING);
    const other = withPhoneOwnerMessage(new Problem(422, 'STALE_REF', 'p9 is not on the last snapshot'));
    assert.equal((other as Problem).details, undefined, 'other codes are left alone');
  });
});
