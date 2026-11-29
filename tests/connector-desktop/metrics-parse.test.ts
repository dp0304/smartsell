// E55: count parsing for post metrics ("1.2K", "3.4萬", "1,234", "1.2M") and the selector registry entries behind it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseLabelledCounts, parseMetricCount } from '../../apps/connector-desktop/src/drivers/metrics-parse.ts';
import { unverifiedSelector } from '../../apps/connector-desktop/src/drivers/metrics.ts';
import { defaultSelectors, patternOf, validateSelectorTable } from '../../apps/connector-desktop/src/drivers/selectors.ts';
import bundled from '../../apps/connector-desktop/src/drivers/selectors.json' with { type: 'json' };

test('abbreviated and grouped counts parse to integers; a unit marks the number approximate', () => {
  const cases: [string, number, boolean][] = [
    ['1,234', 1234, false], ['1.2K', 1200, true], ['1.2k', 1200, true], ['3.4萬', 34_000, true], ['12.5万', 125_000, true],
    ['1.2M', 1_200_000, true], ['2.1億', 210_000_000, true], ['5亿', 500_000_000, true], ['987', 987, false], ['0', 0, false],
    ['1 234', 1234, false], ['1 234 567', 1_234_567, false], ['1.234.567', 1_234_567, false], ['1,234,567', 1_234_567, false],
    ['‎1.2K', 1200, true], ['45 Likes. Like', 45, false], ['12 則回覆', 12, false], ['1.5 千', 1500, true], ['3W', 30_000, true],
  ];
  for (const [text, value, approximate] of cases) assert.deepEqual(parseMetricCount(text), { value, approximate }, text);
});

test('text without a count is null, never 0', () => {
  for (const text of ['', 'Like', 'Reply', '回覆', '12.5', null, undefined]) assert.equal(parseMetricCount(text as string), null, String(text));
  // A word that starts with a unit letter is not a unit: "12 bookmarks" is 12, not 12 billion.
  assert.deepEqual(parseMetricCount('12 bookmarks'), { value: 12, approximate: false });
  assert.deepEqual(parseMetricCount('7 Kudos'), { value: 7, approximate: false });
});

const table = defaultSelectors();
const xPatterns = Object.fromEntries(['replies', 'reposts', 'likes', 'bookmarks', 'views'].map(key => [key, patternOf(table, 'x', `metric_${key}`)]));

test('X action-bar labels in English and Chinese map every number to its metric', () => {
  const en = parseLabelledCounts('12 replies, 3 reposts, 1234 likes, 6 bookmarks, 45678 views', xPatterns);
  assert.equal(en.complete, true);
  assert.deepEqual(Object.fromEntries(Object.entries(en.counts).map(([key, value]) => [key, value.value])), { replies: 12, reposts: 3, likes: 1234, bookmarks: 6, views: 45678 });
  const zh = parseLabelledCounts('12 則回覆、3 次轉發、45 個喜歡、6 個書籤、7890 次觀看', xPatterns);
  assert.equal(zh.complete, true);
  assert.deepEqual(Object.fromEntries(Object.entries(zh.counts).map(([key, value]) => [key, value.value])), { replies: 12, reposts: 3, likes: 45, bookmarks: 6, views: 7890 });
  const hans = parseLabelledCounts('2 条回复、5 次转帖、9 个喜欢、120 次查看', xPatterns);
  assert.deepEqual(Object.fromEntries(Object.entries(hans.counts).map(([key, value]) => [key, value.value])), { replies: 2, reposts: 5, likes: 9, views: 120 });
});

test('X leaves zeros out of the label: complete means a missing metric is 0; an unknown word is not complete', () => {
  const some = parseLabelledCounts('1 like, 120 views', xPatterns);
  assert.equal(some.complete, true);
  assert.deepEqual(Object.keys(some.counts).sort(), ['likes', 'views']);
  const german = parseLabelledCounts('12 Antworten, 45 „Gefällt mir“-Angaben, 7890 Ansichten', xPatterns);
  assert.equal(german.complete, false, 'numbers the patterns do not recognise must not turn other metrics into 0');
  assert.deepEqual(parseLabelledCounts('', xPatterns), { counts: {}, complete: true });
});

test('the selector registry validates, carries the metric steps and marks every one of them unverified', () => {
  assert.doesNotThrow(() => validateSelectorTable(structuredClone(bundled)));
  for (const provider of ['x', 'tiktok'] as const) {
    const metricSteps = Object.keys(table[provider].steps).filter(id => /metric/.test(id));
    const metricPatterns = Object.keys(table[provider].patterns).filter(id => /^metric/.test(id));
    assert.ok(metricSteps.length >= (provider === 'x' ? 6 : 7), `${provider} metric steps`);
    for (const id of [...metricSteps, ...metricPatterns]) assert.equal(unverifiedSelector(table, provider, id), true, `${id} is marked unverified`);
    // E54's platform-message, draft and cover steps are new and unverified too; the publishing selectors verified in
    // earlier waves are not swept up by the marker.
    const e54 = (step: string) => /^(x\.platform_message$|tt\.(platform_message|field_message|toast|save_draft|draft_|cover_))/.test(step);
    for (const id of Object.keys(table[provider].steps).filter(e54)) assert.equal(unverifiedSelector(table, provider, id), true, `${id} is marked unverified`);
    for (const id of Object.keys(table[provider].steps).filter(step => !/metric/.test(step) && !e54(step))) assert.equal(unverifiedSelector(table, provider, id), false, id);
  }
});
