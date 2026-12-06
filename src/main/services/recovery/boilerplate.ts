// #273 Phase 3: book-level boilerplate (plan Phase 3 step 2; research classifier.md §3 pre-step 2). A region whose
// de-duplicated line set recurs on >= 4 distinct pages and has no high grid is a template (navigation strip, running
// furniture): its copies are suppressed. #422 ports the research rule's candidate test (research boilerplate.mjs): no
// unique-line cap, at least 3 lines and a signature of at least 20 characters (harness compose mode: 1019 -> 1269 of 1297 regions,
// 0 suppressed content words in every book). The research partial strip (template lines removed from other regions)
// is not ported. Suppression never loses a word: compose keeps the first copy of a group whose words (letter words
// and, since #422, number tokens) are not all in the output elsewhere, and counts as suppressed only the words of
// suppressed copies that are absent from the derived md (expected 0). Pure. The appendix §B.3 grep rule applies (no
// locale comparison, Intl, Date or random).
import { createHash } from 'crypto';
import { normText } from './features.js';
import type { TextLine } from './types.js';

export const TEMPLATE_MIN_PAGES = 4;
/** #422: a candidate has at least this many lines (compose passes its kept lines). */
export const TEMPLATE_MIN_LINES = 3;
/** #422: and a research signature of at least this many characters (separators included). */
export const TEMPLATE_MIN_SIGNATURE_CHARS = 20;

/**
 * #422 (security review): a template group whose region has more unique lines than this always keeps its first copy
 * (the old cap's territory: a word-level check cannot prove a large numeric block is emitted elsewhere).
 */
export const TEMPLATE_ALWAYS_KEEP_ABOVE_LINES = 12;

/** Unique non-empty normalised line texts of a region. */
export function uniqueLineCount(lines: TextLine[]): number {
  const set = new Set<string>();
  for (const l of lines) {
    const t = normText(l.text);
    if (t !== '') set.add(t);
  }
  return set.size;
}

/** Research signature: unique lines folded to [a-z0-9], empty ones dropped, de-duplicated, sorted, joined by '|'. */
export function templateSignature(texts: readonly string[]): string {
  return [...new Set(texts.map((t) => t.toLowerCase().replace(/[^a-z0-9]/g, '')).filter((t) => t !== ''))].sort().join('|');
}

/**
 * The template key of a region: a SHA-256 hex of its sorted unique normalised line texts (fixed size whatever the
 * region size), or null when it cannot be a template.
 */
export function templateKey(lines: TextLine[]): string | null {
  if (lines.length < TEMPLATE_MIN_LINES) return null;
  const set = new Set<string>();
  for (const l of lines) {
    const t = normText(l.text);
    if (t !== '') set.add(t);
  }
  if (set.size === 0) return null;
  const sorted = [...set].sort();
  if (templateSignature(sorted).length < TEMPLATE_MIN_SIGNATURE_CHARS) return null;
  return createHash('sha256').update(JSON.stringify(sorted)).digest('hex');
}

/**
 * Template groups: the member indices (ascending) of each repeated line set, groups ordered by their first member.
 * `isHighGrid(i)` is asked only for candidates (a repeated high-confidence table is content, not furniture).
 */
export function findTemplates(
  regions: Array<{ page: number; lines: TextLine[] }>,
  isHighGrid: (index: number) => boolean,
): number[][] {
  const groups = new Map<string, number[]>();
  regions.forEach((r, i) => {
    const key = templateKey(r.lines);
    if (key === null) return;
    const g = groups.get(key);
    if (g) g.push(i);
    else groups.set(key, [i]);
  });
  const out: number[][] = [];
  for (const key of [...groups.keys()].sort()) {
    const members = groups.get(key)!;
    const pages = new Set(members.map((i) => regions[i].page));
    if (pages.size < TEMPLATE_MIN_PAGES) continue;
    const kept = members.filter((i) => !isHighGrid(i));
    if (kept.length > 0) out.push(kept);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

/** Content words of a text, lowercased and unique: letter tokens of 3+ characters and (#422) any token with a digit. */
export function textWords(text: string): Set<string> {
  const words = new Set<string>();
  for (const w of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (w.length >= 3 || /\p{N}/u.test(w)) words.add(w);
  return words;
}

/** Content words of lines (see `textWords`). */
export function contentWords(lines: TextLine[]): Set<string> {
  return textWords(lines.map((l) => normText(l.text)).join('\n'));
}
