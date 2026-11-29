// The in-process hub that mcp-hub-tools.test.ts runs the relay against: the real app with its Operation routes, /mcp, the
// agent upload routes and a real agent connection. Used by the `smartsell` CLI tests (E52), which call the same MCP tools.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { AUTOMATION_NOTICE_VERSION, RISK_TERMS_VERSION, type Context, type WorkerJobRecord } from '../../../contracts/src/index.ts';
import { buildApp } from '../../../../apps/server/src/app.ts';
import { configuration } from '../../../../apps/server/src/config.ts';
import { makeContext } from '../../../../apps/server/src/context.ts';
import { MemoryStore } from '../../../../apps/server/src/memory.ts';
import { registerOperationRoutes } from '../../../../apps/server/src/operation-server.ts';
import { discoverOperations } from '../../../../apps/server/src/operations.ts';
import { discover } from '../../../../apps/server/src/registry.ts';
import { ensureChannelSettings, setWorkerEngineHooks } from '../../../../apps/server/src/modules/account/channel-settings.ts';
import { operationRecords } from '../../../../apps/server/src/integration/operation-records.ts';

type Json = Record<string, any>;
export const ZONE = 'Asia/Shanghai';
const tiktokDefaults = { privacy_level: 'SELF_ONLY', allow_comment: true, allow_duet: false, allow_stitch: false, commercial_disclosure: 'none', ai_generated: false };

/** The §7.6 world: X on Mac-B (direct, risk accepted, auto) and TikTok on Win-C (needs approval, assist), Asia/Shanghai. */
export async function startMcpHub(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'smartsell-cli-hub-'));
  const config = configuration({ SETUP_TOKEN: 'smartsell-cli-setup-token', MEDIA_DIRECTORY: join(dir, 'media') });
  const store = new MemoryStore();
  const [{ operations }, discovered] = await Promise.all([discoverOperations(), discover()]);
  const { app } = buildApp({ ...config, ...discovered, store, operationApi: { config, operations, register: registerOperationRoutes } });
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  async function request(path: string, { method = 'GET', body, headers = {}, status = 200 }: { method?: string; body?: unknown; headers?: Json; status?: number } = {}) {
    const response = await fetch(base + path, { method, headers: { ...headers, ...body !== undefined && { 'content-type': 'application/json' } },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const raw = await response.text();
    assert.equal(response.status, status, `${method} ${path}: ${raw}`);
    return raw ? JSON.parse(raw) : undefined;
  }
  const setup = await fetch(`${base}/api/v1/setup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-setup-token': config.setupToken! },
    body: JSON.stringify({ email: 'cli-owner@example.test', name: 'Owner', workspaceName: 'MakeMyLure', password: 'acceptance-only-1234' }) });
  assert.equal(setup.status, 201);
  const { data: { workspaces: [{ id: wid }] } } = await setup.json();
  const cookie = setup.headers.get('set-cookie')!.split(';')[0]!;
  const session = createHash('sha256').update(decodeURIComponent(cookie.split('=')[1]!)).digest('hex');
  const { csrf_token } = await request('/api/v1/session/csrf', { headers: { cookie } });
  const owner = { cookie, 'x-csrf-token': csrf_token };
  const root = `/api/v1/workspaces/${wid}`;
  const write = <T>(fn: (ctx: Context) => T) => store.workspace(session, wid, unit => unit.command({ module: 'test', action: 'seed', key: `test/${randomUUID()}`, fingerprint: '' }, async () => {
    const { records, flush } = await operationRecords(unit.context, false);
    const result = fn(makeContext(records, unit.context, unit.context.role));
    await flush();
    return result;
  })) as Promise<T>;

  await request(root, { method: 'PATCH', body: { default_timezone: ZONE }, headers: owner });
  const brand = (await request(`${root}/brands`, { method: 'POST', body: { name: 'MakeMyLure', slug: 'makemylure' }, headers: owner })).data;
  const now = Date.now();
  const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
  const seeded = await write(ctx => {
    const channel = (provider: string, handle: string, machine: string, checkedHoursAgo: number) => {
      const device = ctx.create('connector_device', { name: `${machine.toLowerCase()}.local`, display_name: machine, status: 'active', platform: 'darwin',
        last_seen_at: ctx.now, owner_id: ctx.actorId });
      const account = ctx.create('social_account', { provider, status: 'active', brand_id: brand.id, external_account_id: handle, handle, display_name: handle, default_timezone: ZONE });
      const binding = ctx.create('account_execution_binding', { social_account_id: account.id, mode: 'connector', connector_channel: 'browser', device_id: device.id,
        mobile_device_id: null, mobile_app: null, connector_mode: 'assist', paused: false });
      ctx.create('browser_session', { social_account_id: account.id, binding_id: binding.id, device_id: device.id, status: 'verified',
        verified_at: ago(checkedHoursAgo), checked_at: ago(checkedHoursAgo) });
      ensureChannelSettings(ctx, account.id);
      return { device: device.id, account: account.id };
    };
    return { x: channel('x', 'makemylure', 'Mac-B', 3), tiktok: channel('tiktok', 'lurelab', 'Win-C', 13) };
  });
  const hubChannel = `${root}/hub/channels`;
  await request(`${hubChannel}/${seeded.x.account}/settings`, { method: 'PATCH', body: { approval_mode: 'direct' }, headers: { ...owner, 'if-match': '1' } });
  await request(`${hubChannel}/${seeded.x.account}/automation-notice`, { method: 'POST', body: { version: AUTOMATION_NOTICE_VERSION }, headers: owner });
  await request(`${hubChannel}/${seeded.x.account}/risk-ack`, { method: 'POST', body: { terms_version: RISK_TERMS_VERSION, typed_handle: '@makemylure' }, headers: owner });
  await request(`${hubChannel}/${seeded.tiktok.account}/settings`, { method: 'PATCH', body: { approval_mode: 'needs_approval', platform_defaults: { tiktok: tiktokDefaults } },
    headers: { ...owner, 'if-match': '1' } });
  await request(`${hubChannel}/${seeded.tiktok.account}/automation-notice`, { method: 'POST', body: { version: AUTOMATION_NOTICE_VERSION }, headers: owner });
  const connection = (await request(`${root}/agent-connections`, { method: 'POST', status: 201, body: { label: 'n8n', client: 'codex' }, headers: owner })).data;

  // A stand-in for the S3 job engine's check_login creation (C3).
  const checks: string[] = [];
  const restore = setWorkerEngineHooks({
    createCheckLoginJob(ctx, accountId) {
      checks.push(accountId);
      const device = ctx.list('account_execution_binding').find(row => row.social_account_id === accountId)!.device_id;
      return ctx.create('worker_job', { kind: 'check_login', status: 'queued', social_account_id: accountId, device_id: device, publish_target_id: null,
        not_before: ctx.now, not_after: new Date(Date.parse(ctx.now) + 600_000).toISOString(), dry_run: false, revoke: null, blocker: null, result: null }) as unknown as WorkerJobRecord;
    },
  });
  t.after(restore);

  // The token file the relay and the CLI read (0600), outside any denied directory for media.
  const tokenDir = mkdtempSync(join(tmpdir(), 'smartsell-cli-token-'));
  t.after(() => rmSync(tokenDir, { recursive: true, force: true }));
  const tokenFile = join(tokenDir, 'token');
  writeFileSync(tokenFile, `${connection.token}\n`, { mode: 0o600 });
  return { base, store, request, write, owner, root, wid, seeded, connection, checks, dir, tokenFile, token: connection.token as string };
}
export type McpHub = Awaited<ReturnType<typeof startMcpHub>>;
