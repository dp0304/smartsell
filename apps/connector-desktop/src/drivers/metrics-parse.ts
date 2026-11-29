// Count parsing for post metrics (E55). Platform pages show counts as "1,234", "1.2K", "3.4萬", "12.5万", "1.2M" or
// "1 234"; aria-labels usually carry the full number. Pure functions, no DOM.

export interface ParsedCount { value: number; approximate: boolean }

const MULTIPLIER: Record<string, number> = {
  k: 1e3, '千': 1e3, m: 1e6, b: 1e9, w: 1e4, '萬': 1e4, '万': 1e4, '億': 1e8, '亿': 1e8,
};
// A number (with thousands separators or a decimal part) and an optional unit right after it.
const TOKEN = /(\d+(?:[.,   ' ]\d+)*)\s*([KkMmBbWw千萬万億亿](?![A-Za-z]))?/;

/** Removes the zero-width and direction marks pages put around numbers. */
const clean = (text: string) => text.replace(/[​-‏⁦-⁩﻿]/g, '');

function plainNumber(raw: string, hasUnit: boolean): number | null {
  const digits = raw.replace(/[   ' ]/g, '');
  if (hasUnit) {
    // "1.2K", "1,2 K" (comma as decimal mark before a unit).
    const value = Number(digits.replace(',', '.'));
    return Number.isFinite(value) ? value : null;
  }
  // "1,234" / "1.234" / "1,234,567": groups of three after the first are thousands separators.
  if (/^\d{1,3}(?:[.,]\d{3})+$/.test(digits)) return Number(digits.replace(/[.,]/g, ''));
  if (/^\d+$/.test(digits)) return Number(digits);
  // "12.5" without a unit is not a count.
  return null;
}

/** The first count in `text`, or null when there is none. A unit means the page rounded it (approximate). */
export function parseMetricCount(text: string | null | undefined): ParsedCount | null {
  if (typeof text !== 'string') return null;
  const match = TOKEN.exec(clean(text));
  if (!match) return null;
  const unit = match[2]?.toLowerCase();
  const base = plainNumber(match[1], !!unit);
  if (base === null) return null;
  const value = Math.round(base * (unit ? MULTIPLIER[unit] ?? 1 : 1));
  if (!Number.isSafeInteger(value) || value < 0) return null;
  return { value, approximate: !!unit };
}

/**
 * X's action-bar label ("12 replies, 3 reposts, 45 likes, 6 bookmarks, 7890 views"; zh-Hant "12 則回覆、3 次轉發…"): each
 * part is a number and a word. `patterns` maps a metric to a regex with one capture group for its number. Returns the counts
 * found and whether every numbered part was recognised; only then may a metric X left out (X omits zeros) be read as 0.
 */
export function parseLabelledCounts(label: string, patterns: Record<string, RegExp>): { counts: Record<string, ParsedCount>; complete: boolean } {
  const text = clean(label);
  const counts: Record<string, ParsedCount> = {};
  const used: [number, number][] = [];
  for (const [key, pattern] of Object.entries(patterns)) {
    const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
    for (const match of text.matchAll(new RegExp(pattern.source, flags))) {
      const parsed = parseMetricCount(match[1] ?? match[0]);
      if (!parsed || counts[key]) continue;
      counts[key] = parsed;
      used.push([match.index ?? 0, (match.index ?? 0) + match[0].length]);
    }
  }
  // Every number in the label must belong to a recognised part; otherwise a label in another language could hide a count.
  let complete = true;
  for (const match of text.matchAll(/\d+(?:[.,   ' ]\d+)*/g)) {
    const at = match.index ?? 0;
    if (!used.some(([start, end]) => at >= start && at < end)) { complete = false; break; }
  }
  return { counts, complete };
}
