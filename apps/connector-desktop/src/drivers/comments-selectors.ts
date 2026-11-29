// Comment selectors (phase1-design E56) are data, like the posting selectors (§8.11), in their own file so a posting table
// downloaded from the hub never needs them. Same rules: strings only, every regex at most 200 characters and compilable.
// Every entry is UNVERIFIED until the owner's live check (verified_live stays false in the file until then).
import bundled from './comments-selectors.json' with { type: 'json' };
import { regex, SelectorTableError, validateQuery, type SelectorTable, type StepSelectors } from './selectors.ts';

export interface CommentSelectorTable {
  schema: 'smartsell.comment-selectors.v1'; version: string; verified_live: boolean;
  x: { steps: Record<string, StepSelectors>; patterns: Record<string, string> };
  tiktok: { steps: Record<string, StepSelectors>; patterns: Record<string, string> };
}

export const COMMENT_REQUIRED = {
  x: { steps: ['xc.article', 'xc.author', 'xc.text', 'xc.time', 'xc.link', 'xc.replying_to', 'xc.reply_box', 'xc.reply_button', 'xc.toast'],
    patterns: ['rate_text', 'refused_text', 'restricted_text', 'deleted_text'] },
  tiktok: { steps: ['ttc.panel_toggle', 'ttc.item', 'ttc.text1', 'ttc.text2', 'ttc.reply_item', 'ttc.author_link', 'ttc.author_name', 'ttc.time', 'ttc.reply_link',
    'ttc.input', 'ttc.post', 'ttc.identity'], patterns: ['rate_text', 'refused_text', 'disabled_text', 'empty_text'] },
} as const;

const object = (value: unknown, where: string) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SelectorTableError(`${where}: expected an object`);
  return value as Record<string, unknown>;
};

export function validateCommentSelectors(input: unknown): CommentSelectorTable {
  const table = object(input, 'table');
  if (table.schema !== 'smartsell.comment-selectors.v1') throw new SelectorTableError('schema must be smartsell.comment-selectors.v1');
  if (typeof table.version !== 'string' || !/^\d{4}\.\d{1,2}\.\d{1,4}$/.test(table.version)) throw new SelectorTableError('version must look like 2026.11.1');
  const out = { schema: 'smartsell.comment-selectors.v1' as const, version: table.version, verified_live: table.verified_live === true } as CommentSelectorTable;
  for (const provider of ['x', 'tiktok'] as const) {
    const section = object(table[provider], provider);
    const steps = object(section.steps, `${provider}.steps`);
    const patterns = object(section.patterns, `${provider}.patterns`);
    const outSteps: Record<string, StepSelectors> = {};
    for (const [id, raw] of Object.entries(steps)) {
      const step = object(raw, id);
      if (!Array.isArray(step.primary) || !step.primary.length || !Array.isArray(step.fallback ?? [])) throw new SelectorTableError(`${id}: primary must be a non-empty list`);
      outSteps[id] = { primary: step.primary.map((query, index) => validateQuery(query, `${id}.primary[${index}]`)),
        fallback: ((step.fallback ?? []) as unknown[]).map((query, index) => validateQuery(query, `${id}.fallback[${index}]`)) };
    }
    const outPatterns: Record<string, string> = {};
    for (const [key, value] of Object.entries(patterns)) {
      if (typeof value !== 'string' || !value) throw new SelectorTableError(`${provider}.patterns.${key}: expected a string`);
      regex(value, `${provider}.patterns.${key}`);
      outPatterns[`c_${key}`] = value;
    }
    for (const id of COMMENT_REQUIRED[provider].steps) if (!outSteps[id]) throw new SelectorTableError(`${provider}: missing step ${id}`);
    for (const key of COMMENT_REQUIRED[provider].patterns) if (!outPatterns[`c_${key}`]) throw new SelectorTableError(`${provider}: missing pattern ${key}`);
    out[provider] = { steps: outSteps, patterns: outPatterns };
  }
  return out;
}

export function defaultCommentSelectors(): CommentSelectorTable { return validateCommentSelectors(structuredClone(bundled)); }

/**
 * The posting table (blocker detection, identity) plus the comment steps, as one table for findStep / patternOf. Comment
 * patterns are prefixed `c_` so they never shadow a posting pattern.
 */
export function withCommentSelectors(base: SelectorTable, comments: CommentSelectorTable = defaultCommentSelectors()): SelectorTable {
  return {
    ...base,
    x: { steps: { ...base.x.steps, ...comments.x.steps }, patterns: { ...base.x.patterns, ...comments.x.patterns } },
    tiktok: { steps: { ...base.tiktok.steps, ...comments.tiktok.steps }, patterns: { ...base.tiktok.patterns, ...comments.tiktok.patterns } },
  };
}
