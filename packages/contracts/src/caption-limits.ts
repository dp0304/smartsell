import { xWeightedLength } from './phase1.js';

/**
 * Per-platform caption rules (phase1-design E53). One source for the hub's post_schedule / post_update check, the precheck,
 * the drivers' last-moment guard, the post_schedule tool description, the Skills and the WorkBuddy packages.
 *
 * - X: twitter-text v3 weighted length (xWeightedLength: CJK and emoji 2, each URL 23), at most 280; a channel the owner
 *   marked X Premium (channel_settings.caption_limit = 25,000, E7, owner-only) takes long posts.
 * - TikTok: at most 2,200 UTF-16 code units ("The maximum length is 2200 in UTF-16 runes", TikTok Content Posting API,
 *   developers.tiktok.com/doc/content-posting-api-reference-direct-post); the TikTok driver measures the same way.
 *   Hashtags are delimited by spaces or line breaks; the driver types each hashtag, picks the suggestion and presses space,
 *   so a hashtag followed directly by another character would not read back as the owner's text.
 */
export const X_CAPTION_LIMIT = 280;
export const X_LONG_POST_LIMIT = 25_000;
export const X_URL_WEIGHT = 23;
export const TIKTOK_CAPTION_LIMIT = 2_200;
/** What the TikTok driver and TikTok treat as one hashtag: '#' and then letters, digits or _ in any script. */
export const CAPTION_HASHTAG = /#[\p{L}\p{N}_]+/gu;

export type CaptionMeasure = 'x_weighted' | 'utf16';
export interface CaptionLimit { limit: number; measure: CaptionMeasure }

/** The limit SmartSell enforces for a channel, or null for providers SmartSell does not post to itself. */
export function captionLimitFor(provider: unknown, captionLimit?: number | null): CaptionLimit | null {
  const configured = typeof captionLimit === 'number' && Number.isInteger(captionLimit) && captionLimit > 0 ? captionLimit : null;
  if (provider === 'x') return { limit: Math.min(configured ?? X_CAPTION_LIMIT, X_LONG_POST_LIMIT), measure: 'x_weighted' };
  // A caption_limit above TikTok's own maximum cannot raise it: the driver and TikTok refuse anything longer.
  if (provider === 'tiktok') return { limit: Math.min(configured ?? TIKTOK_CAPTION_LIMIT, TIKTOK_CAPTION_LIMIT), measure: 'utf16' };
  return null;
}

export function captionLength(measure: CaptionMeasure, text: string): number {
  return measure === 'x_weighted' ? xWeightedLength(text) : text.length;
}

/** TikTok hashtags that end in something other than a space, a line break or the end of the caption ("#lure," → "#lure"). */
export function unspacedHashtags(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(CAPTION_HASHTAG)) {
    const next = text[match.index + match[0].length];
    if (next !== undefined && !/\s/u.test(next)) found.push(match[0]);
  }
  return found;
}

export interface CaptionCheck {
  limit: number; measure: CaptionMeasure; length: number; over_by: number;
  /** TikTok only: hashtags the driver could not type as written. */
  unspaced_hashtags: string[];
}

/** Checks a rendered caption (text plus appended hashtags, renderCaption) against a channel's rules; null when SmartSell does not post there. */
export function checkCaption(provider: unknown, text: string, captionLimit?: number | null): CaptionCheck | null {
  const rule = captionLimitFor(provider, captionLimit);
  if (!rule) return null;
  const length = captionLength(rule.measure, text);
  return { ...rule, length, over_by: Math.max(0, length - rule.limit), unspaced_hashtags: provider === 'tiktok' ? unspacedHashtags(text) : [] };
}

const thousands = (value: number) => value.toLocaleString('en-US');

/** One paragraph for tool descriptions (post_schedule). */
export const CAPTION_RULES_SHORT = `Caption limits: X ${X_CAPTION_LIMIT} weighted characters (CJK and emoji count 2, each URL ${X_URL_WEIGHT}: about 140 Chinese characters), `
  + `${thousands(X_LONG_POST_LIMIT)} only on a channel the owner marked X Premium; TikTok ${thousands(TIKTOK_CAPTION_LIMIT)} characters (UTF-16, an emoji counts 2), `
  + 'each hashtag followed by a space or line break. tags are appended as hashtags and count too. '
  + 'Too long fails with CAPTION_TOO_LONG: never truncate; write a separate caption per platform in captions {x, tiktok} from the owner\'s text, '
  + 'and schedule a shortened version only after the owner approved it.';

/** The Markdown section the Skills and the WorkBuddy packages carry (tests keep the shipped Skills in sync with it). */
export const CAPTION_RULES_MARKDOWN = `## Caption limits per platform

- **X:** ${X_CAPTION_LIMIT} weighted characters. CJK characters and emoji count 2, each URL counts ${X_URL_WEIGHT}, Latin letters, digits and spaces count 1, so about 140 Chinese characters fit. ${thousands(X_LONG_POST_LIMIT)} only on a channel the owner marked X Premium on its channel page. \`channels_list\` shows each channel's \`caption\` limit.
- **TikTok:** ${thousands(TIKTOK_CAPTION_LIMIT)} characters, counted in UTF-16 (an emoji counts 2). End each hashtag with a space or a line break: \`#lure 新品\`, not \`#lure,新品\`.
- Tags in \`tags\` are appended to the text as hashtags and count toward the limit.
- Over a limit, \`post_schedule\` and \`post_update\` fail with \`CAPTION_TOO_LONG\` (or \`CAPTION_HASHTAG_SPACING\`) and show each channel's count and limit; nothing is scheduled. Never truncate. Write a separate caption per platform in \`captions {x, tiktok}\` from the owner's words, and schedule a shortened version only after the owner approved it.`;
