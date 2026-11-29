// E54: the optional TikTok cover on post_schedule (cover_media_id) and post_update (set_cover); refused for X.
import assert from 'node:assert/strict';
import test from 'node:test';
import { AUTOMATION_NOTICE_VERSION, Problem, RISK_TERMS_VERSION, type Context, type Data, type Row, type WorkerJobRecord } from '@smartsell/contracts';
import '../planning/index.js';
import { CHANNEL_SETTINGS, ensureChannelSettings, setWorkerEngineHooks } from '../account/channel-settings.js';
import { schedulePosts } from './schedule.js';
import { parseToolArgs, toolInputSchema } from './schemas.js';
import { updatePost } from './update.js';

const NOW = '2026-11-24T12:00:00.000Z';

function world() {
  const rows = new Map<string, Row[]>();
  let serial = 0;
  const id = () => `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`;
  const ctx: Context & { agentCredentialId?: string } = {
    actorId: 'owner', role: 'owner', tenantId: 'tenant', workspaceId: 'd4a7c9e1-6f5b-4d8c-9e0a-9b8c7f6e5d43', now: NOW, agentCredentialId: 'credential-a',
    list: (kind: string) => rows.get(kind) ?? [],
    get(kind: string, key: string) {
      const row = ctx.list(kind).find(item => item.id === key);
      if (!row) throw new Problem(404, 'NOT_FOUND', `${kind}: ${key}`);
      return row;
    },
    create(kind: string, data: Data) {
      const row = { ...structuredClone(data), id: id(), version: 1, created_at: ctx.now, updated_at: ctx.now } as Row;
      rows.set(kind, [...ctx.list(kind), row]);
      return row;
    },
    update(kind: string, key: string, data: Data) {
      const row = ctx.get(kind, key);
      const updated = { ...row, ...structuredClone(data), id: key, version: row.version + 1, updated_at: ctx.now } as Row;
      rows.set(kind, ctx.list(kind).map(item => item.id === key ? updated : item));
      return updated;
    },
    remove(kind: string, key: string) { rows.set(kind, ctx.list(kind).filter(row => row.id !== key)); },
    emit() {},
  };
  ctx.create('workspace', { default_timezone: 'Asia/Shanghai', name: 'MakeMyLure' });
  const brand = ctx.create('brand', { name: 'MakeMyLure', slug: 'makemylure', status: 'active' });
  const channel = (provider: 'x' | 'tiktok', handle: string, machine: string) => {
    const device = ctx.create('connector_device', { name: `${machine.toLowerCase()}.local`, display_name: machine, status: 'active', last_seen_at: NOW, platform: 'darwin' });
    const account = ctx.create('social_account', { provider, status: 'active', brand_id: brand.id, external_account_id: handle, handle, display_name: handle, default_timezone: 'Asia/Shanghai' });
    const binding = ctx.create('account_execution_binding', { social_account_id: account.id, mode: 'connector', connector_channel: 'browser', device_id: device.id, connector_mode: 'assist', paused: false });
    ctx.create('browser_session', { social_account_id: account.id, binding_id: binding.id, device_id: device.id, status: 'verified', verified_at: NOW, checked_at: NOW });
    const settings = ensureChannelSettings(ctx, account.id);
    ctx.update(CHANNEL_SETTINGS, settings.id, { approval_mode: 'direct', automation_notice_ack: { at: NOW, via: 'web', by: 'owner', version: AUTOMATION_NOTICE_VERSION },
      risk_ack: { at: NOW, by_user_id: 'owner', terms_version: RISK_TERMS_VERSION, text_sha256: 'a'.repeat(64) },
      ...(provider === 'tiktok' && { platform_defaults: { tiktok: { privacy_level: 'SELF_ONLY', allow_comment: true, allow_duet: false, allow_stitch: false, commercial_disclosure: 'none', ai_generated: false } } }) });
    return account;
  };
  const x = channel('x', 'makemylure', 'Mac-B');
  const tiktok = channel('tiktok', 'lurelab', 'Win-C');
  const media = (kind: 'video' | 'image', mime: string) => {
    const sha = `${kind === 'video' ? 'b' : 'c'}${String(++serial).padStart(63, '0')}`;
    const file = ctx.create('file_object', { purpose: 'asset', sha256: sha, scan_status: 'skipped', mime_type: mime, size_bytes: 300_000, original_filename: `${kind}.${mime.split('/')[1]}` });
    const asset = ctx.create('asset', { kind, brand_id: null, ownership: 'owned', origin: 'agent_upload', status: 'ready', title: file.original_filename });
    const version = ctx.create('asset_version', { asset_id: asset.id, file_object_id: file.id, sha256: sha, mime_type: mime, version_no: 1 });
    ctx.update('asset', asset.id, { current_version_id: version.id });
    return ctx.get('asset', asset.id);
  };
  const restore = setWorkerEngineHooks({
    createCheckLoginJob: (scope, accountId) => scope.create('worker_job', { kind: 'check_login', status: 'queued', social_account_id: accountId, device_id: 'd', publish_target_id: null,
      not_before: scope.now, not_after: scope.now, dry_run: false, revoke: null, blocker: null, result: null }) as unknown as WorkerJobRecord,
    bumpSyncGeneration: () => 0,
  });
  return { ctx, x, tiktok, video: media('video', 'video/mp4'), cover: media('image', 'image/png'), media, restore };
}

const problemOf = async (promise: Promise<unknown>) => {
  try { await promise; } catch (error) { return error as Problem; }
  return assert.fail('expected a Problem');
};
const coverOf = (w: ReturnType<typeof world>, postId: string) => {
  const target = w.ctx.get('publish_target', postId);
  const revision = w.ctx.get('content_revision', String(target.variant_revision_id));
  return (revision.media as Data[]).filter(item => item.role === 'cover').map(item => item.asset_id);
};

test('E54 post_schedule: cover_media_id puts the image on the TikTok post as its cover (not a second media item)', async t => {
  const w = world();
  t.after(w.restore);
  const result = await schedulePosts(w.ctx, { media_ids: [w.video.id], channel_ids: [w.tiktok.id], when: '2026-11-25 09:00', no_caption: true, cover_media_id: w.cover.id });
  const post = result.posts[0]!;
  assert.deepEqual(coverOf(w, post.post_id), [w.cover.id]);
  assert.notEqual(post.status, 'blocked', 'the cover does not break the "exactly one video" rule');
  assert.deepEqual((post as unknown as { cover?: unknown }).cover, { media_id: w.cover.id, skipped: false });
});

test('E54 post_schedule: a cover is refused for X (no custom video cover on the web) and for anything but a JPEG or PNG image', async t => {
  const w = world();
  t.after(w.restore);
  const mixed = await problemOf(schedulePosts(w.ctx, { media_ids: [w.video.id], channel_ids: [w.x.id, w.tiktok.id], when: '2026-11-25 09:00', no_caption: true, cover_media_id: w.cover.id }));
  assert.deepEqual([mixed.status, mixed.code], [422, 'COVER_NOT_SUPPORTED']);
  assert.match(mixed.message, /TikTok only: x has no custom video cover/);
  assert.deepEqual((mixed.details!.channels as Data[]).map(item => item.provider), ['x']);
  assert.equal(w.ctx.list('publish_target').length, 0, 'nothing was scheduled');
  for (const bad of [w.video, w.media('image', 'image/gif')]) {
    const refused = await problemOf(schedulePosts(w.ctx, { media_ids: [w.video.id], channel_ids: [w.tiktok.id], when: '2026-11-25 09:00', no_caption: true, cover_media_id: bad.id }));
    assert.equal(refused.code, 'COVER_NOT_IMAGE');
  }
});

test('E54 post_update set_cover: sets, replaces and removes (null) the cover as a new revision; X is refused', async t => {
  const w = world();
  t.after(w.restore);
  const [tiktok] = (await schedulePosts(w.ctx, { media_ids: [w.video.id], channel_ids: [w.tiktok.id], when: '2026-11-25 09:00', no_caption: true })).posts;
  const first = await updatePost(w.ctx, tiktok!.post_id, { action: 'set_cover', cover_media_id: w.cover.id });
  assert.deepEqual([first.changes, coverOf(w, tiktok!.post_id)], [['cover'], [w.cover.id]]);
  const again = await updatePost(w.ctx, tiktok!.post_id, { action: 'set_cover', cover_media_id: w.cover.id });
  assert.deepEqual(again.changes, [], 'the same cover is no change');
  const other = w.media('image', 'image/jpeg');
  await updatePost(w.ctx, tiktok!.post_id, { action: 'set_cover', cover_media_id: other.id });
  assert.deepEqual(coverOf(w, tiktok!.post_id), [other.id], 'replaced, never two covers');
  const removed = await updatePost(w.ctx, tiktok!.post_id, { action: 'set_cover', cover_media_id: null });
  assert.deepEqual([removed.changes, coverOf(w, tiktok!.post_id)], [['cover_removed'], []]);
  const target = w.ctx.get('publish_target', tiktok!.post_id);
  const revision = w.ctx.get('content_revision', String(target.variant_revision_id));
  assert.deepEqual((revision.media as Data[]).map(item => [item.asset_id, item.role]), [[w.video.id, 'primary']], 'the video stays');
  const [x] = (await schedulePosts(w.ctx, { media_ids: [w.video.id], channel_ids: [w.x.id], when: '2026-11-25 10:00', no_caption: true })).posts;
  assert.equal((await problemOf(updatePost(w.ctx, x!.post_id, { action: 'set_cover', cover_media_id: w.cover.id }))).code, 'COVER_NOT_SUPPORTED');
});

test('E54 schemas: cover_media_id is a UUID, set_cover needs it (null allowed) and no other action takes it; still under 4 KB', () => {
  const post = '0b8e6c2a-1f7d-4c39-9a51-6f0c2d7e8a11';
  const refused = (name: 'post_update' | 'post_schedule', args: Data) => assert.throws(() => parseToolArgs(name, args), (error: unknown) => (error as Problem).code === 'INVALID_ARGUMENTS');
  assert.equal(parseToolArgs('post_update', { post_id: post, action: 'set_cover', cover_media_id: null }).cover_media_id, null);
  refused('post_update', { post_id: post, action: 'set_cover' });
  refused('post_update', { post_id: post, action: 'cancel', cover_media_id: '0b8e6c2a-1f7d-4c39-9a51-6f0c2d7e8a12' });
  refused('post_update', { post_id: post, action: 'set_cover', cover_media_id: null, when: '2026-11-25 09:00' });
  refused('post_schedule', { media_ids: [post], channel_ids: ['0b8e6c2a-1f7d-4c39-9a51-6f0c2d7e8a12'], when: 'now', no_caption: true, cover_media_id: 'cover.png' });
  for (const name of ['post_schedule', 'post_update'] as const) assert.ok(Buffer.byteLength(JSON.stringify(toolInputSchema(name))) < 4096, name);
});
