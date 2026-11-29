// E56 signed device routes over HTTP: the real account ingress with paired machines. A read requested in the web app reaches
// the machine through /comments/next, its screenshot through /comments/evidence, its comments through /comments/report, and
// the owner's page shows them. A reply the owner wrote goes through reply_clicking (go) and its outcome into the ledger.
// Unsigned requests and another machine's reports are refused.
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { AUTOMATION_NOTICE_VERSION, RISK_TERMS_VERSION, type Context, type Data } from '@smartsell/contracts';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { DeviceProtocolClient, deviceSignatureHeaders } from '../../../../connector/src/device-client.ts';
import { buildApp } from '../../app.js';
import { configuration } from '../../config.js';
import { makeContext } from '../../context.js';
import { mediaStorageFromConfig } from '../../extensions/media-files.js';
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

describe('E56 comment task routes over HTTP', { concurrency: false }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'smartsell-e56-http-'));
  const config = configuration({ SETUP_TOKEN: 'comments-http-fixture-token', SMARTSELL_DATA_FILE: join(dir, 'state.sqlite') });
  let app: FastifyInstance;
  let ws: Workspace;
  let background: ReturnType<typeof commandBackgroundStore>;
  let owner: Record<string, string> = {};
  const devices: { id: string; key: KeyObject }[] = [];
  const enrich = workspaceServices([]);
  const write = <T>(run: (ctx: Context) => T | Promise<T>) => background.transact(ws, false, (records, scope, identity) => run(enrich(makeContext(records, scope, 'owner'), identity)));
  let ids = { account: '', post: '' };

  function signed(device: { id: string; key: KeyObject }, method: 'POST' | 'PUT', url: string, action: string, body: Buffer | Data, extra: Record<string, string> = {}): InjectOptions {
    const payload = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const headers = { ...deviceSignatureHeaders(device.key, ws.id, device.id, action, payload, Date.now()), ...(!Buffer.isBuffer(body) && { 'content-type': 'application/json' }), ...extra };
    return { method, url, headers, payload };
  }
  const next = (device = devices[0]) => app.inject(signed(device, 'POST', '/api/v1/device/comments/next', 'comments.next', { busy_channel_ids: [], providers: ['x', 'tiktok'] }));
  const report = (body: Data, device = devices[0]) => app.inject(signed(device, 'POST', '/api/v1/device/comments/report', `comments.report:${String(body.task_id)}`, body));
  const ownerCall = (method: 'GET' | 'POST' | 'PATCH', path: string, payload?: Data) =>
    app.inject({ method, url: `/api/v1/workspaces/${ws.id}${path}`, headers: { ...owner, origin: config.origin }, ...(payload && { payload }) });

  before(async () => {
    configureDeviceNonces(new MemoryNonceStore());
    const store = localStore(config.statePath);
    const { operations } = await discoverOperations();
    const providers = createCommerceProviders(config);
    const storage = mediaStorageFromConfig(config);
    const publishing = createPublishHost(providers.account, undefined, undefined, { storage, driverConfigDirectory: join(dir, 'driver-config') });
    configureWorkerHost({ storage, driverConfigDirectory: join(dir, 'driver-config') });
    app = buildApp({ ...config, registry: new Map(), store, operationApi: { config, operations: operations.map(op => publishing.bindOperation(providers.bindOperation(op))), register: registerOperationRoutes } }).app;
    background = commandBackgroundStore(store);
    publishing.mount(app, background);
    const setup = await app.inject({ method: 'POST', url: '/api/v1/setup', headers: { 'x-setup-token': config.setupToken! }, payload: {
      username: 'comments-http-owner', name: 'Owner', password: 'synthetic-fixture-user-password', workspaceName: 'Comments HTTP' } });
    assert.equal(setup.statusCode, 201, setup.body);
    const workspaceId = setup.json().data.workspaces[0].id as string;
    ws = (await background.workspaces()).find(item => item.id === workspaceId)!;
    const cookie = String(setup.headers['set-cookie']).split(';')[0];
    const csrf = (await app.inject({ url: '/api/v1/session/csrf', headers: { cookie } })).json().csrf_token as string;
    owner = { cookie, 'x-csrf-token': csrf };
    for (const name of ['Mac-B', 'Win-C']) {
      const code = await app.inject({ method: 'POST', url: `/api/v1/workspaces/${ws.id}/devices/pairing-codes`, headers: { ...owner, origin: config.origin },
        payload: { owned_device_confirmed: true } });
      const pairing = code.json().data.pairing_code as string;
      const { publicKey, privateKey } = generateKeyPairSync('ed25519');
      const public_key = publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
      const proof = sign(null, Buffer.from(JSON.stringify(['smartsell.pair.v1', ws.id, pairing, public_key, 'darwin', name])), privateKey).toString('base64url');
      const paired = await app.inject({ method: 'POST', url: '/api/v1/device/pair', headers: { 'x-smartsell-workspace': ws.id }, payload: { pairing_code: pairing, public_key, platform: 'darwin', name, proof } });
      assert.equal(paired.statusCode, 200, paired.body);
      devices.push({ id: paired.json().data.device_id, key: privateKey });
    }
    ids = await write(ctx => {
      const account = ctx.create('social_account', { provider: 'x', status: 'active', brand_id: null, handle: 'lurelab', external_account_id: 'lurelab', display_name: 'Lure Lab' });
      const binding = ctx.create('account_execution_binding', { social_account_id: account.id, mode: 'connector', connector_channel: 'browser', device_id: devices[0].id, connector_mode: 'assist', paused: false });
      ctx.create('browser_session', { binding_id: binding.id, device_id: devices[0].id, social_account_id: account.id, status: 'verified' });
      const settings = ensureChannelSettings(ctx, account.id);
      ctx.update('channel_settings', settings.id, { approval_mode: 'direct', automation_notice_ack: { at: ctx.now, via: 'web', by: 'owner', version: AUTOMATION_NOTICE_VERSION },
        risk_ack: { at: ctx.now, by_user_id: 'owner', terms_version: RISK_TERMS_VERSION, text_sha256: 'f'.repeat(64) } });
      const target = ctx.create('publish_target', { social_account_id: account.id, plan_status: 'closed', scheduled_at: ctx.now, worker_job_id: null });
      const job = ctx.create('worker_job', { kind: 'publish_post', status: 'succeeded', social_account_id: account.id, device_id: devices[0].id, publish_target_id: target.id,
        result: { url: 'https://x.com/lurelab/status/1861234567890000001', external_post_id: '1861234567890000001', published_at: ctx.now, evidence_sha256: [] } });
      ctx.update('publish_target', target.id, { worker_job_id: job.id });
      return { account: account.id, post: target.id };
    });
  });

  after(async () => { await app?.close(); rmSync(dir, { recursive: true, force: true }); });

  test('a read requested in the web app: next → evidence → read_done; the owner sees comments and the screenshot', async () => {
    const idle = await next();
    assert.equal(idle.statusCode, 200, idle.body);
    assert.equal(idle.json().data.task, null);
    const asked = await ownerCall('POST', `/hub/posts/${ids.post}/comments/read`, {});
    assert.equal(asked.statusCode, 200, asked.body);
    const unsigned = await app.inject({ method: 'POST', url: '/api/v1/device/comments/next', headers: { 'content-type': 'application/json' }, payload: '{}' });
    assert.equal(unsigned.statusCode, 401);
    assert.equal((await next(devices[1])).json().data.task, null, 'another machine does not get this channel\'s task');
    const task = (await next()).json().data.task;
    assert.equal(task.kind, 'read_comments');
    assert.equal(task.payload.post.url, 'https://x.com/lurelab/status/1861234567890000001');
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(randomUUID())]);
    const upload = () => app.inject(signed(devices[0], 'PUT', `/api/v1/device/comments/evidence/${task.task_id}`, `comments.evidence:${task.task_id}:${task.lease}`, jpeg,
      { 'content-type': 'image/jpeg', 'x-smartsell-lease': String(task.lease) }));
    const stored = await upload();
    assert.equal(stored.statusCode, 200, stored.body);
    assert.equal((await upload()).json().data.duplicate, true);
    const foreign = await app.inject(signed(devices[1], 'PUT', `/api/v1/device/comments/evidence/${task.task_id}`, `comments.evidence:${task.task_id}:${task.lease}`, jpeg,
      { 'content-type': 'image/jpeg', 'x-smartsell-lease': String(task.lease) }));
    assert.equal(foreign.statusCode, 404);
    const sha = stored.json().data.sha256 as string;
    const comment = { ref: '1861234567890000101', external_id: '1861234567890000101', permalink: 'https://x.com/alice_fan/status/1861234567890000101', author_handle: 'alice_fan',
      author_name: 'Alice', text: 'Where can I buy it?', posted_at: new Date().toISOString(), time_text: null, reply_to_us: true, is_ours: false, parent_ref: null };
    assert.equal((await report({ task_id: task.task_id, lease: task.lease, event: 'read_done', comments: [comment], scrolls: 1, complete: true, evidence_sha256: [sha] }, devices[1])).statusCode, 404);
    const done = await report({ task_id: task.task_id, lease: task.lease, event: 'read_done', comments: [comment], scrolls: 1, complete: true, evidence_sha256: [sha] });
    assert.equal(done.statusCode, 200, done.body);
    const view = (await ownerCall('GET', `/views/comments/posts/${ids.post}`)).json().data;
    assert.equal(view.comments[0].text, 'Where can I buy it?');
    assert.equal(view.read.status, 'done');
    assert.equal(view.read.evidence.length, 1, 'the read screenshot is on the post page');
  });

  test('the owner\'s own reply: settings on → reply → run → reply_clicking go → sent; the ledger shows it', async () => {
    assert.equal((await ownerCall('PATCH', `/hub/channels/${ids.account}/comments`, { reply_enabled: true, max_replies_per_hour: 10 })).statusCode, 200);
    const asked = await ownerCall('POST', `/hub/posts/${ids.post}/comments/reply`, { channel_id: ids.account, comment_ref: '1861234567890000101', text: 'Next week at our shop!', confirm: true });
    assert.equal(asked.statusCode, 200, asked.body);
    const replyId = asked.json().data.reply.reply_id as string;
    assert.equal(asked.json().data.reply.status, 'queued');
    const run = (await next()).json().data.task;
    assert.equal(run.kind, 'send_reply');
    assert.equal(run.payload.replies[0].text, 'Next week at our shop!');
    const go = await report({ task_id: run.task_id, lease: run.lease, event: 'reply_clicking', reply_id: replyId });
    assert.deepEqual(go.json().data, { accepted: true, go: true });
    await report({ task_id: run.task_id, lease: run.lease, event: 'reply_outcome', reply_id: replyId, outcome: 'sent', clicked: true,
      url: 'https://x.com/lurelab/status/1861234567890000200', external_id: '1861234567890000200', evidence_sha256: [] });
    await report({ task_id: run.task_id, lease: run.lease, event: 'done' });
    const ledger = (await ownerCall('GET', `/views/comments/channels/${ids.account}`)).json().data;
    assert.equal(ledger.ledger[0].status, 'sent');
    assert.equal(ledger.ledger[0].outcome.url, 'https://x.com/lurelab/status/1861234567890000200');
    assert.equal(ledger.ledger[0].requested_by.type, 'human');
    assert.equal(ledger.settings.max_replies_per_hour, 10);
  });

  test('the Worker\'s own signed client (DeviceProtocolClient) speaks the same actions as these routes', async () => {
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const client = new DeviceProtocolClient({ origin, workspaceId: ws.id, deviceId: devices[0].id, key: devices[0].key, now: () => Date.now() });
    assert.equal((await client.commentsNext({ busy_channel_ids: [], providers: ['x'] })).data.task, null);
    assert.equal((await ownerCall('POST', `/hub/posts/${ids.post}/comments/read`, {})).statusCode, 200);
    const busy = (await client.commentsNext({ busy_channel_ids: [ids.account], providers: ['x'] })).data;
    assert.equal(busy.task, null, 'a channel the Worker says is busy posting gets no comment task');
    const task = (await client.commentsNext({ busy_channel_ids: [], providers: ['x'] })).data.task!;
    assert.equal(task.kind, 'read_comments');
    await client.uploadCommentEvidence(task.task_id, task.lease, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(randomUUID())]), 'image/jpeg');
    const answer = await client.commentsReport({ task_id: task.task_id, lease: task.lease, event: 'read_done', comments: [], scrolls: 0, complete: true, evidence_sha256: [] });
    assert.deepEqual(answer.data, { accepted: true });
  });
});
