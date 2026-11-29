// E53: the per-platform caption rules shared by post_schedule / post_update, the precheck and the drivers. X uses the
// twitter-text v3 weighted length (light ranges 0–4351, 8192–8205, 8208–8223, 8242–8247 weigh 1, everything else 2, each
// URL 23, limit 280); TikTok counts UTF-16 code units up to 2,200 (Content Posting API: "2200 in UTF-16 runes").
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CAPTION_RULES_MARKDOWN, CAPTION_RULES_SHORT, TIKTOK_CAPTION_LIMIT, X_CAPTION_LIMIT, X_LONG_POST_LIMIT,
  captionLength, captionLimitFor, checkCaption, renderCaption, unspacedHashtags, xWeightedLength,
} from '../../packages/contracts/src/index.ts';

const x = (text: string, limit: number | null = null) => checkCaption('x', text, limit)!;
const tiktok = (text: string, limit: number | null = null) => checkCaption('tiktok', text, limit)!;

test('X counter: ASCII weighs 1 and the limit is exactly 280', () => {
  assert.deepEqual([x('a'.repeat(280)).length, x('a'.repeat(280)).over_by], [280, 0]);
  assert.deepEqual([x('a'.repeat(281)).length, x('a'.repeat(281)).over_by], [281, 1]);
  assert.equal(x('Hello, world! 123').length, 17);
});

test('X counter: CJK weighs 2, so a non-Premium account fits exactly 140 Chinese characters', () => {
  assert.equal(x('中'.repeat(140)).over_by, 0);
  assert.deepEqual([x('中'.repeat(141)).length, x('中'.repeat(141)).over_by], [282, 2]);
  assert.equal(x('新路亞實測').length, 10);
  assert.equal(x('アイウ한국어').length, 12, 'kana and hangul are outside the light ranges');
  assert.equal(x('，。！').length, 6, 'full-width punctuation weighs 2');
});

test('X counter: the light ranges 0–4351, 8192–8205, 8208–8223 and 8242–8247 weigh 1 and their neighbours 2', () => {
  const weight = (code: number) => xWeightedLength(String.fromCodePoint(code));
  for (const code of [0x41, 4351, 8192, 8205, 8208, 8223, 8242, 8247]) assert.equal(weight(code), 1, code.toString());
  for (const code of [4352, 8206, 8207, 8224, 8241, 8248]) assert.equal(weight(code), 2, code.toString());
  assert.equal(xWeightedLength('—’'), 2, 'em dash (8212) and right quote (8217) are light');
  assert.equal(xWeightedLength('…'), 2, 'the ellipsis (8230) is not');
});

test('X counter: an emoji weighs 2 whatever its code points; 140 emoji fill 280', () => {
  assert.equal(x('🎣').length, 2);
  assert.equal(x('👨‍👩‍👧‍👦').length, 2, 'a ZWJ family is one emoji');
  assert.equal(x('🎣'.repeat(140)).over_by, 0);
  assert.equal(x('🎣'.repeat(141)).over_by, 2);
  assert.equal(x('新品🎣').length, 6);
});

test('X counter: every URL weighs 23, however long, and the exact boundary holds with one', () => {
  const url = `https://makemylure.com/${'p'.repeat(300)}`;
  assert.equal(x(url).length, 23);
  assert.equal(x(`${'a'.repeat(256)} ${url}`).over_by, 0, '256 + 1 + 23 = 280');
  assert.equal(x(`${'a'.repeat(257)} ${url}`).over_by, 1);
  assert.equal(x(`${'中'.repeat(128)} ${url}`).length, 256 + 1 + 23 - 0, '128 CJK + space + URL');
  assert.equal(x('看 makemylure.com 🎣').length, 2 + 1 + 23 + 1 + 2, 'a bare domain is a URL too');
});

test('X limit: 280 by default, the channel caption_limit (X Premium 25,000) raises it, never above 25,000', () => {
  assert.deepEqual(captionLimitFor('x'), { limit: X_CAPTION_LIMIT, measure: 'x_weighted' });
  assert.deepEqual(captionLimitFor('x', null), { limit: 280, measure: 'x_weighted' });
  assert.deepEqual(captionLimitFor('x', 25_000), { limit: X_LONG_POST_LIMIT, measure: 'x_weighted' });
  assert.equal(captionLimitFor('x', 99_999)!.limit, 25_000);
  assert.equal(captionLimitFor('x', 0)!.limit, 280, 'an invalid stored value falls back to the default');
  assert.equal(x('中'.repeat(141), 25_000).over_by, 0);
  assert.equal(x('中'.repeat(12_501), 25_000).over_by, 2);
});

test('TikTok counter: UTF-16 code units (CJK 1, emoji 2) up to exactly 2,200, and caption_limit cannot raise it', () => {
  assert.deepEqual(captionLimitFor('tiktok'), { limit: TIKTOK_CAPTION_LIMIT, measure: 'utf16' });
  assert.equal(tiktok('中'.repeat(2200)).over_by, 0);
  assert.deepEqual([tiktok('中'.repeat(2201)).length, tiktok('中'.repeat(2201)).over_by], [2201, 1]);
  assert.equal(tiktok('🎣').length, 2);
  assert.equal(tiktok('🎣'.repeat(1100)).over_by, 0);
  assert.equal(tiktok('🎣'.repeat(1101)).over_by, 2);
  assert.equal(tiktok(`https://makemylure.com/${'p'.repeat(77)}`).length, 100, 'TikTok does not shorten URLs');
  assert.equal(captionLimitFor('tiktok', 25_000)!.limit, 2200, 'the driver and TikTok refuse anything longer');
  assert.equal(captionLimitFor('tiktok', 500)!.limit, 500);
  assert.equal(captionLength('utf16', '新🎣'), 3);
});

test('tags are appended as hashtags and count toward the limit', () => {
  const rendered = renderCaption('a'.repeat(270), ['fishing', 'lure']);
  assert.equal(rendered.length, 270 + ' #fishing #lure'.length);
  assert.equal(x(rendered).over_by, 5);
});

test('TikTok hashtags must end at a space, a line break or the end of the caption', () => {
  assert.deepEqual(unspacedHashtags('#lure 新品 #fishing\n夜釣 #night'), []);
  assert.deepEqual(unspacedHashtags('#lure,新品 #夜釣。好用'), ['#lure', '#夜釣']);
  assert.deepEqual(unspacedHashtags('#हिन्दी'), ['#ह'], 'a combining mark (U+093F) ends the hashtag the driver types');
  assert.deepEqual(unspacedHashtags('# not a tag, C# too'), []);
  assert.deepEqual(tiktok('#lure,新品').unspaced_hashtags, ['#lure']);
  assert.deepEqual(x('#lure,新品').unspaced_hashtags, [], 'X has no such rule');
  assert.equal(checkCaption('youtube', 'x'.repeat(9000)), null, 'SmartSell does not post to YouTube itself');
});

test('the rule texts state the numbers the code enforces', () => {
  for (const text of [CAPTION_RULES_SHORT, CAPTION_RULES_MARKDOWN]) {
    for (const fact of ['280', '25,000', '2,200', '23', 'CAPTION_TOO_LONG', 'captions {x, tiktok}', 'UTF-16']) assert.ok(text.includes(fact), fact);
  }
  assert.ok(Buffer.byteLength(CAPTION_RULES_SHORT) < 700, 'short enough for a tool description');
});
