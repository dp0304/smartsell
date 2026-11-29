import { Problem, X_CAPTION_LIMIT, X_LONG_POST_LIMIT, X_URL_WEIGHT, checkCaption, type CaptionCheck, type Context, type Row } from '@smartsell/contracts';
import { channelSettingsOrDefault } from '../account/channel-settings.js';
import { mcpProvider, webUrl } from './model.js';

/**
 * E53: post_schedule and post_update refuse a caption that breaks a channel's platform rules (length, TikTok hashtag spacing)
 * before anything is created, with each channel's count and limit, instead of scheduling a post that is blocked or that the
 * owner must finish by hand. The counts are the ones the precheck and the drivers use (packages/contracts caption-limits.ts).
 */

export interface CaptionEntry { account: Row; caption: string; /** The argument the text came from, e.g. captions.default. */ source: string }
interface Failure { entry: CaptionEntry; check: CaptionCheck }

const thousands = (value: number) => value.toLocaleString('en-US');
const platformName = (provider: unknown) => mcpProvider(provider) === 'x' ? 'X' : mcpProvider(provider) === 'tiktok' ? 'TikTok' : String(provider);
const handleOf = (account: Row) => typeof account.handle === 'string' && account.handle ? `@${account.handle.replace(/^@/, '')}` : null;
const label = (account: Row) => [platformName(account.provider), handleOf(account)].filter(Boolean).join(' ');
const unit = (check: CaptionCheck) => check.measure === 'x_weighted'
  ? `weighted characters (CJK and emoji count 2, each URL ${X_URL_WEIGHT})` : 'characters (UTF-16: an emoji counts 2)';
const unitZh = (check: CaptionCheck) => check.measure === 'x_weighted' ? `個加權字元（中文與表情符號算 2，網址算 ${X_URL_WEIGHT}）` : '個字元（表情符號算 2）';

function detail(ctx: Context, { entry, check }: Failure) {
  return {
    channel_id: entry.account.id, provider: mcpProvider(entry.account.provider), handle: handleOf(entry.account), from: entry.source,
    length: check.length, limit: check.limit, over_by: check.over_by, measure: check.measure,
    ...(check.unspaced_hashtags.length > 0 && { unspaced_hashtags: check.unspaced_hashtags }),
    web_url: webUrl(ctx, 'channel', String(entry.account.id)),
  };
}

/** Throws CAPTION_TOO_LONG or CAPTION_HASHTAG_SPACING (422) when any rendered caption breaks its channel's rules. */
export function assertCaptionsFit(ctx: Context, entries: readonly CaptionEntry[], tool: 'post_schedule' | 'post_update') {
  const failures: Failure[] = [];
  for (const entry of entries) {
    if (!entry.caption) continue;
    const settings = channelSettingsOrDefault(ctx, String(entry.account.id));
    const check = checkCaption(mcpProvider(entry.account.provider), entry.caption, settings.caption_limit);
    if (check && (check.over_by > 0 || check.unspaced_hashtags.length)) failures.push({ entry, check });
  }
  if (!failures.length) return;
  const tooLong = failures.filter(row => row.check.over_by > 0);
  const channels = failures.map(row => detail(ctx, row));
  const nothing = tool === 'post_schedule' ? 'Nothing was scheduled.' : 'The post was not changed.';
  if (tooLong.length) {
    const counts = tooLong.map(({ entry, check }) => `${label(entry.account)} (channel_id ${String(entry.account.id)}, from ${entry.source}): ${thousands(check.length)} of ${thousands(check.limit)} ${unit(check)}`);
    const next = tool === 'post_schedule'
      ? 'Shorten or split it: send a separate caption per platform in captions {x, tiktok} built from the owner\'s words, and schedule a shortened version only after the owner approved it.'
      : 'Shorten it, using a version the owner approved, and call post_update again.';
    const standardX = tooLong.some(({ entry, check }) => mcpProvider(entry.account.provider) === 'x' && check.limit <= X_CAPTION_LIMIT);
    const premium = standardX ? ` X allows ${thousands(X_LONG_POST_LIMIT)} only on a channel the owner marked X Premium (owner-only channel setting); do not assume it.` : '';
    throw new Problem(422, 'CAPTION_TOO_LONG', `The caption is too long for ${counts.length === 1 ? 'this channel' : `${counts.length} channels`}: ${counts.join('; ')}. ${nothing} Do not truncate it. ${next}${premium}`, {
      channels,
      owner_message: tooLong.map(({ entry, check }) => `${label(entry.account)} 的文案有 ${thousands(check.length)} ${unitZh(check)}，超過上限 ${thousands(check.limit)}。`).join('')
        + `請給一段較短的文案，或為每個平台各寫一段${tool === 'post_schedule' ? '；這次沒有排程任何貼文' : '；貼文沒有修改'}。`
        + (standardX ? `若這個 X 帳號有 Premium，可以在帳號頁把文字上限改成 X Premium（${thousands(X_LONG_POST_LIMIT)} 字）。` : ''),
    });
  }
  const tags = failures.map(({ entry, check }) => `${label(entry.account)} (channel_id ${String(entry.account.id)}, from ${entry.source}): ${check.unspaced_hashtags.join(', ')}`);
  throw new Problem(422, 'CAPTION_HASHTAG_SPACING', `TikTok ends a hashtag at a space or line break, and SmartSell types each hashtag on its own, so each hashtag must be followed by a space, a line break or the end of the caption: ${tags.join('; ')}. ${nothing} Put a space after each of these hashtags (for example "#lure 新品", not "#lure,新品"); this changes no words. Then call ${tool} again.`, {
    channels,
    owner_message: `TikTok 的每個標籤後面要接空格或換行（例如「#lure 新品」，不是「#lure,新品」）：${failures.flatMap(row => row.check.unspaced_hashtags).join('、')}。${tool === 'post_schedule' ? '這次沒有排程任何貼文。' : '貼文沒有修改。'}`,
  });
}
