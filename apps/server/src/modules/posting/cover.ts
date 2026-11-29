import { COVER_PROVIDERS, Problem, type Context, type Row } from '@smartsell/contracts';
import { mcpProvider } from './model.js';
import { resolveMedia } from './schedule.js';

/**
 * E54: the optional custom cover of a TikTok video post (post_schedule cover_media_id, post_update set_cover). It is an image
 * from media_upload, stored in the post's revision as a media item with role 'cover' (so approval covers it like the caption)
 * and handed to the Worker as payload.cover. X has no custom video cover on the web: a cover for an X channel is refused.
 */

/** Formats TikTok Studio's cover upload takes (its file input accepts PNG and JPEG); the Worker re-encodes to JPEG. */
const COVER_MIME = ['image/jpeg', 'image/png'];

export interface CoverMedia { asset_id: string; asset_version_id: string }

/** Refuses a cover for any channel whose platform has no custom cover on the web (X). */
export function assertCoverChannels(accounts: readonly Row[]) {
  const refused = accounts.filter(account => !(COVER_PROVIDERS as readonly unknown[]).includes(account.provider));
  if (!refused.length) return;
  throw new Problem(422, 'COVER_NOT_SUPPORTED',
    `cover_media_id is for TikTok only: ${refused.map(account => mcpProvider(account.provider)).join(', ')} has no custom video cover on the web. ` +
    'Schedule those channels in a separate post_schedule call without cover_media_id, or drop the cover.',
    { channels: refused.map(account => ({ channel_id: account.id, provider: mcpProvider(account.provider) })),
      owner_message: 'X 網頁版不能自訂影片封面；封面只用在 TikTok。請把 X 分開排程且不帶封面。' });
}

/** The cover image: an uploaded JPEG or PNG (still uploading is fine, like the video). */
export function resolveCover(ctx: Context, mediaId: string): CoverMedia {
  const [media] = resolveMedia(ctx, [mediaId]);
  const mime = String(media!.version.mime_type ?? '');
  if (media!.kind !== 'image' || (mime && !COVER_MIME.includes(mime))) {
    throw new Problem(422, 'COVER_NOT_IMAGE', `cover_media_id ${mediaId} must be a JPEG or PNG image uploaded with media_upload (got ${mime || media!.kind}).`,
      { media_id: mediaId, mime: mime || null, owner_message: '封面要是用 media_upload 上傳的 JPEG 或 PNG 圖片。' });
  }
  return { asset_id: media!.asset.id, asset_version_id: media!.version.id };
}

/** The revision media item for a cover. */
export const coverItem = (cover: CoverMedia) => ({ asset_id: cover.asset_id, asset_version_id: cover.asset_version_id, role: 'cover' });
