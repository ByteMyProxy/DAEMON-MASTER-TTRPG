// #336: label vocabulary, rule word -> fine class, and the labels.jsonl parser (plan Phase 1). Errors carry fixed
// text and line numbers only, never row content. The appendix §B.3 grep rule applies (no locale comparison, Intl,
// Date or random).
import { KEY_DENY } from '../../../../shared/data/catalogGuards.js';
import type { RegionClass } from '../types.js';
import type { FineClass, GoldLabel, PredBucket } from './types.js';

/** The research merged heading and caption into label (eval.mjs). */
export const RESEARCH_LABEL_MERGE = { heading: 'label', caption: 'label' } as const;

export const FINE_CLASSES: readonly FineClass[] = [
  'prose', 'label', 'form', 'furniture', 'table', 'stat_block', 'map', 'composite', 'art', 'unknown',
];
const FINE_SET: ReadonlySet<string> = new Set(FINE_CLASSES);

/** Every rule word `classifyRegion` returns, with its fine class (the production `text` class split by rule). */
const RULE_FINE: ReadonlyMap<string, FineClass> = new Map<string, FineClass>([
  ['boilerplate', 'furniture'],
  ['no_text', 'art'],
  ['stat_sig', 'stat_block'],
  ['markers_only', 'furniture'],
  ['shadow_banner', 'label'],
  ['page_composite', 'composite'],
  ['form', 'form'],
  ['legend_markers', 'map'],
  ['grid', 'table'],
  ['shadow_large', 'label'],
  ['long_lines', 'prose'],
  ['short', 'label'],
  ['fallthrough', 'unknown'],
]);

export const RULE_WORDS: readonly string[] = [...RULE_FINE.keys()];

/** The fine class of a production rule word; throws on a word `classify.ts` does not return. */
export function fineClassOfRule(rule: string): FineClass {
  const c = RULE_FINE.get(rule);
  if (c === undefined) throw new Error('harness: unknown rule word');
  return c;
}

/** The bucket of a compose report without features: `no_text` -> art, `error` -> error; anything else throws. */
export function nullFeaturesBucket(outcome: string): PredBucket {
  if (outcome === 'no_text') return 'art';
  if (outcome === 'error') return 'error';
  throw new Error('harness: features missing for a rendered region');
}

/** A gold label word -> fine class (heading/caption -> label); throws on a word outside the vocabulary. */
export function mergeGoldLabel(label: string): FineClass {
  const merged: string = label === 'heading' || label === 'caption' ? RESEARCH_LABEL_MERGE[label] : label;
  if (!FINE_SET.has(merged)) throw new Error('harness: unknown label word');
  return merged as FineClass;
}

/** Fine class -> production `RegionClass` (prose, label and form are all `text`). */
export function coarseOf(c: FineClass): RegionClass {
  return c === 'prose' || c === 'label' || c === 'form' ? 'text' : c;
}

/** Max bytes of one JSONL line the harness accepts. */
export const JSONL_LINE_MAX_BYTES = 1_048_576;

/**
 * Parses JSONL objects with a per-line size cap; a row that is not a plain object, or holds a prototype-named key,
 * is refused. `what` names the file in the fixed error text (with the line number, never the content).
 */
export function parseJsonlObjects(text: string, what: string): Array<{ line: number; row: Record<string, unknown> }> {
  const out: Array<{ line: number; row: Record<string, unknown> }> = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (raw.trim() === '') continue;
    const where = `${what} line ${i + 1}`;
    if (Buffer.byteLength(raw) > JSONL_LINE_MAX_BYTES) throw new Error(`harness: ${where}: line too long`);
    let v: unknown;
    try {
      v = JSON.parse(raw);
    } catch {
      throw new Error(`harness: ${where}: invalid JSON`);
    }
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error(`harness: ${where}: not an object`);
    if (Object.keys(v).some((k) => KEY_DENY.has(k))) throw new Error(`harness: ${where}: forbidden key`);
    out.push({ line: i + 1, row: v as Record<string, unknown> });
  }
  return out;
}

/**
 * `labels.jsonl` rows `{id, label}` (other keys ignored): `id` and `label` must be strings, ids unique, label words
 * in the vocabulary (merged). Throws fixed text naming the line number only.
 */
export function parseLabelsJsonl(text: string): GoldLabel[] {
  const seen = new Set<string>();
  const out: GoldLabel[] = [];
  for (const { line, row } of parseJsonlObjects(text, 'labels.jsonl')) {
    const where = `labels.jsonl line ${line}`;
    if (typeof row.id !== 'string' || typeof row.label !== 'string') throw new Error(`harness: ${where}: id and label must be strings`);
    if (seen.has(row.id)) throw new Error(`harness: ${where}: duplicate id`);
    let label: FineClass;
    try {
      label = mergeGoldLabel(row.label);
    } catch {
      throw new Error(`harness: ${where}: unknown label word`);
    }
    seen.add(row.id);
    out.push({ id: row.id, label });
  }
  return out;
}
