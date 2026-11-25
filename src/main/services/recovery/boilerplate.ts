// #273 Phase 3: book-level boilerplate (plan Phase 3 step 2; research classifier.md §3 pre-step 2). A region whose
// de-duplicated line set recurs on >= 4 distinct pages, with at most 12 unique lines and no high grid, is a
// template (navigation strip, running furniture): its copies are suppressed. Suppression never loses a word:
// compose keeps the first copy of a group whose words are not all in the output elsewhere, and counts as
// suppressed only the words of suppressed copies that are absent from the derived md (expected 0). Pure.
// The appendix §B.3 grep rule applies (no locale comparison, Intl, Date or random).
import { normText } from './features.js';
import type { TextLine } from './types.js';

export const TEMPLATE_MIN_PAGES = 4;
export const TEMPLATE_MAX_UNIQUE_LINES = 12;

/** The template key of a region: its sorted unique normalised line texts, or null when it cannot be a template. */
export function templateKey(lines: TextLine[]): string | null {
  const set = new Set<string>();
  for (const l of lines) {
    const t = normText(l.text);
    if (t !== '') set.add(t);
  }
  if (set.size === 0 || set.size > TEMPLATE_MAX_UNIQUE_LINES) return null;
  return JSON.stringify([...set].sort());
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

/** Content words of a text: tokens with 3+ letters, lowercased, unique. */
export function textWords(text: string): Set<string> {
  const words = new Set<string>();
  for (const w of text.toLowerCase().split(/[^\p{L}]+/u)) if (w.length >= 3) words.add(w);
  return words;
}

/** Content words of lines (see `textWords`). */
export function contentWords(lines: TextLine[]): Set<string> {
  return textWords(lines.map((l) => normText(l.text)).join('\n'));
}
