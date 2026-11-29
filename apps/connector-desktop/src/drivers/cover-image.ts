// E54: the owner's custom TikTok cover, normalized before it is uploaded in TikTok Studio's cover editor. TikTok shows covers
// in the vertical 9:16 frame of the video; the image is centre-cropped to 9:16 (never stretched) and drawn at 1080 × 1920
// as a JPEG. Decoding and encoding run in the Worker's own Chrome tab (CdpPage.transcodeImage): no native image library.
// When anything fails the original image is used, and the cover step on the page decides whether the cover was set.
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { COVER_TARGET } from '../runtime/contracts.ts';
import type { CdpPage, ImageCrop } from './types.ts';

export const COVER_JPEG_QUALITY = 0.9;
/** Larger inputs are not normalized (the original goes to TikTok, which accepts it or says why not). */
export const COVER_MAX_INPUT_BYTES = 20 * 1024 * 1024;

/**
 * The largest centred rectangle of the target aspect ratio inside a `width` × `height` image, drawn at the target size.
 * The scale is uniform: a 9:16 crop is drawn into 1080 × 1920, never stretched. Coordinates are whole pixels; the crop is
 * at least 1 × 1. A source already exactly at the target is returned unchanged.
 */
export function coverCrop(width: number, height: number, target: { width: number; height: number } = COVER_TARGET): ImageCrop {
  if (!(width >= 1 && height >= 1 && Number.isFinite(width) && Number.isFinite(height))) throw new RangeError('Image size must be positive');
  const w = Math.floor(width), h = Math.floor(height);
  const ratio = target.width / target.height;
  let sw: number, sh: number;
  if (w / h > ratio) { sh = h; sw = Math.max(1, Math.min(w, Math.round(h * ratio))); }   // too wide: cut the sides
  else { sw = w; sh = Math.max(1, Math.min(h, Math.round(w / ratio))); }                  // too tall: cut top and bottom
  return { sx: Math.floor((w - sw) / 2), sy: Math.floor((h - sh) / 2), sw, sh, out_width: target.width, out_height: target.height };
}

/** Where the normalized copy is written: next to the staged original, `<name>.cover-1080x1920.jpg`. */
export function normalizedCoverPath(original: string, target: { width: number; height: number } = COVER_TARGET) {
  const name = basename(original, extname(original));
  return join(dirname(original), `${name}.cover-${target.width}x${target.height}.jpg`);
}

export type CoverNormalization =
  | { ok: true; path: string; source: { width: number; height: number }; crop: ImageCrop; bytes: number }
  | { ok: false; path: string; reason: string };

/** Normalizes the cover at `path`; on any failure returns the original path with the reason (logged, never fatal). */
export async function normalizeCover(page: Pick<CdpPage, 'transcodeImage'>, path: string, target: { width: number; height: number } = COVER_TARGET): Promise<CoverNormalization> {
  if (!page.transcodeImage) return { ok: false, path, reason: 'transcode_unavailable' };
  let input: Buffer;
  try { input = readFileSync(path); } catch { return { ok: false, path, reason: 'unreadable' }; }
  if (input.length > COVER_MAX_INPUT_BYTES) return { ok: false, path, reason: 'too_large' };
  let source = { width: 0, height: 0 };
  let crop: ImageCrop | undefined;
  try {
    const output = await page.transcodeImage(input, size => { source = size; crop = coverCrop(size.width, size.height, target); return crop; }, COVER_JPEG_QUALITY);
    // A JPEG starts with FF D8 FF; anything else is not what we asked for.
    if (output.length < 4 || output[0] !== 0xff || output[1] !== 0xd8 || output[2] !== 0xff || !crop) return { ok: false, path, reason: 'not_jpeg' };
    const out = normalizedCoverPath(path, target);
    writeFileSync(out, output, { mode: 0o600 });
    return { ok: true, path: out, source, crop, bytes: output.length };
  } catch (error) {
    return { ok: false, path, reason: error instanceof Error ? error.message.slice(0, 120) : 'transcode_failed' };
  }
}
