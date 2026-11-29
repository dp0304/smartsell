// E53: post_schedule and post_update refuse captions that break a channel's platform rules, with each channel's count and
// limit, before anything is created; channels_list shows each channel's limit; post_schedule's description carries the rules.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTOMATION_NOTICE_VERSION, CAPTION_RULES_SHORT, Problem, RISK_TERMS_VERSION, type Context, type Data, type Row, type WorkerJobRecord,
} from '@smartsell/contracts';
import '../planning/index.js';
import { CHANNEL_SETTINGS, ensureChannelSettings, setWorkerEngineHooks } from '../account/channel-settings.js';
import { HUB_TOOLS } from '../../integration/mcp-hub-tools.js';
import { schedulePosts } from './schedule.js';
import { updatePost } from './update.js';
import { channelsList } from './views.js';

type Loose = Row & Record<string, any>;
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
    return { device, account, settings };
  };
  const x = channel('x', 'makemylure', 'Mac-B');
  const tiktok = channel('tiktok', 'lurelab', 'Win-C');
  const file = ctx.create('file_object', { purpose: 'asset', sha256: 'b'.repeat(64), scan_status: 'skipped', mime_type: 'video/mp4', size_bytes: 31_457_280, original_filename: 'video.mp4' });
  const asset = ctx.create('asset', { kind: 'video', brand_id: null, ownership: 'owned', origin: 'agent_upload', status: 'ready', title: 'video.mp4' });
  const version = ctx.create('asset_version', { asset_id: asset.id, file_object_id: file.id, sha256: 'b'.repeat(64), mime_type: 'video/mp4', version_no: 1 });
  ctx.update('asset', asset.id, { current_version_id: version.id });
  const restore = setWorkerEngineHooks({
    createCheckLoginJob: (scope, accountId) => scope.create('worker_job', { kind: 'check_login', status: 'queued', social_account_id: accountId, publish_target_id: null,
      not_before: scope.now, not_after: scope.now, dry_run: false, revoke: null, blocker: null, result: null }) as unknown as WorkerJobRecord,
    bumpSyncGeneration: () => 0,
  });
  const schedule = (captions: Data, channels = [x.account.id, tiktok.account.id]) =>
    schedulePosts(ctx, { media_ids: [asset.id], channel_ids: channels, when: '2026-11-25 09:00', captions });
  return { ctx, x, tiktok, schedule, restore };
}

async function problem(promise: Promise<unknown>): Promise<Problem & { details: Data }> {
  try { await promise; } catch (error) { return error as Problem & { details: Data }; }
  return assert.fail('expected a Problem');
}

test('post_schedule refuses an X caption over 280 weighted characters, names the channel and the counts, and creates nothing', async t => {
  const w = world();
  t.after(w.restore);
  const error = await problem(w.schedule({ default: { text: '中'.repeat(141) } }));
  assert.equal(error.status, 422);
  assert.equal(error.code, 'CAPTION_TOO_LONG');
  assert.match(error.message, /X @makemylure \(channel_id [0-9a-f-]+, from captions\.default\): 282 of 280 weighted characters \(CJK and emoji count 2, each URL 23\)/);
  assert.match(error.message, /Nothing was scheduled\. Do not truncate it\./);
  assert.match(error.message, /separate caption per platform in captions \{x, tiktok\}/);
  assert.match(error.message, /25,000 only on a channel the owner marked X Premium \(owner-only channel setting\)/);
  const [row, ...rest] = error.details.channels as Data[];
  assert.equal(rest.length, 0, 'the TikTok caption (141 characters) fits');
  assert.deepEqual([row!.channel_id, row!.provider, row!.handle, row!.from, row!.length, row!.limit, row!.over_by, row!.measure],
    [w.x.account.id, 'x', '@makemylure', 'captions.default', 282, 280, 2, 'x_weighted']);
  assert.match(String(error.details.owner_message), /X @makemylure 的文案有 282 個加權字元（中文與表情符號算 2，網址算 23），超過上限 280。.*這次沒有排程任何貼文。.*X Premium（25,000 字）/);
  for (const kind of ['publish_target', 'content_item', 'content_variant', 'posting_request']) assert.equal(w.ctx.list(kind).length, 0, kind);
});

test('one caption per platform in captions {x, tiktok} schedules; exactly 140 CJK characters fit X', async t => {
  const w = world();
  t.after(w.restore);
  const result = await w.schedule({ default: { text: '中'.repeat(300) }, x: { text: '中'.repeat(140) } });
  assert.equal(result.posts.length, 2);
  assert.deepEqual(result.posts.map(post => post.status), ['scheduled', 'scheduled']);
});

test('a channel the owner marked X Premium (caption_limit 25,000) takes a long post; TikTok stays at 2,200 UTF-16 units', async t => {
  const w = world();
  t.after(w.restore);
  w.ctx.update(CHANNEL_SETTINGS, w.x.settings.id, { caption_limit: 25_000 });
  w.ctx.update(CHANNEL_SETTINGS, w.tiktok.settings.id, { caption_limit: 25_000 });
  const ok = await w.schedule({ default: { text: '中'.repeat(141) } });
  assert.equal(ok.posts.length, 2);
  const error = await problem(w.schedule({ default: { text: '🎣'.repeat(1101) } }, [w.tiktok.account.id]));
  assert.equal(error.code, 'CAPTION_TOO_LONG');
  assert.match(error.message, /TikTok @lurelab \(channel_id [0-9a-f-]+, from captions\.default\): 2,202 of 2,200 characters \(UTF-16: an emoji counts 2\)/);
  assert.doesNotMatch(error.message, /X Premium/, 'no Premium hint for TikTok');
  assert.deepEqual((error.details.channels as Data[]).map(row => [row.length, row.limit, row.measure]), [[2202, 2200, 'utf16']]);
});

test('both channels over their limits are listed in one error; appended tags count', async t => {
  const w = world();
  t.after(w.restore);
  const error = await problem(w.schedule({ x: { text: 'a'.repeat(270), tags: ['fishing', 'lure'] }, tiktok: { text: '中'.repeat(2195), tags: ['fishing'] } }));
  assert.equal(error.code, 'CAPTION_TOO_LONG');
  assert.match(error.message, /^The caption is too long for 2 channels: X @makemylure .*from captions\.x\): 285 of 280 .*; TikTok @lurelab .*from captions\.tiktok\): 2,204 of 2,200/);
});

test('TikTok hashtags followed directly by other characters fail with CAPTION_HASHTAG_SPACING; X accepts the same text', async t => {
  const w = world();
  t.after(w.restore);
  const error = await problem(w.schedule({ default: { text: '新品 #lure,好用 #夜釣。' } }));
  assert.equal(error.code, 'CAPTION_HASHTAG_SPACING');
  assert.match(error.message, /TikTok @lurelab \(channel_id [0-9a-f-]+, from captions\.default\): #lure, #夜釣\. Nothing was scheduled\. Put a space after each/);
  assert.deepEqual((error.details.channels as Data[]).map(row => [row.provider, row.unspaced_hashtags]), [['tiktok', ['#lure', '#夜釣']]]);
  assert.match(String(error.details.owner_message), /TikTok 的每個標籤後面要接空格或換行/);
  const fixed = await w.schedule({ default: { text: '新品 #lure 好用 #夜釣 。' } });
  assert.equal(fixed.posts.length, 2);
  assert.equal((await w.schedule({ default: { text: '#lure,好用' } }, [w.x.account.id])).posts.length, 1);
});

test('post_update edit_caption applies the same limits and leaves the post unchanged', async t => {
  const w = world();
  t.after(w.restore);
  const { posts: [post] } = await w.schedule({ default: { text: 'New lure test' } }, [w.x.account.id]);
  const target = w.ctx.get('publish_target', post!.post_id) as Loose;
  const error = await problem(updatePost(w.ctx, post!.post_id, { action: 'edit_caption', caption: { text: `${'中'.repeat(130)} https://makemylure.com/${'p'.repeat(80)}` } }));
  assert.equal(error.code, 'CAPTION_TOO_LONG');
  assert.match(error.message, /from caption\): 284 of 280 weighted characters.*The post was not changed\..*call post_update again/);
  assert.equal((w.ctx.get('publish_target', post!.post_id) as Loose).variant_revision_id, target.variant_revision_id);
  const edited = await updatePost(w.ctx, post!.post_id, { action: 'edit_caption', caption: { text: `${'中'.repeat(128)} https://makemylure.com/${'p'.repeat(80)}` } });
  assert.deepEqual(edited.changes, ['caption'], '128 CJK + space + URL = 280');
});

test('channels_list shows each channel\'s caption limit and how it is counted; post_schedule describes the rules', async t => {
  const w = world();
  t.after(w.restore);
  w.ctx.update(CHANNEL_SETTINGS, w.x.settings.id, { caption_limit: 25_000 });
  const listed = channelsList(w.ctx, {}).channels as Data[];
  assert.deepEqual(Object.fromEntries(listed.map(row => [row.provider, row.caption])), { x: { limit: 25_000, measure: 'x_weighted' }, tiktok: { limit: 2200, measure: 'utf16' } });
  const schedule = HUB_TOOLS.find(tool => tool.name === 'post_schedule')!;
  assert.ok(schedule.description.endsWith(CAPTION_RULES_SHORT));
  assert.match(HUB_TOOLS.find(tool => tool.name === 'post_update')!.description, /CAPTION_TOO_LONG/);
});
