// #332 (plan .omc/02_plans/resolved/issue-332.md Phase 1, S4; prototype guard design .omc/research-273/dm273-out/
// agents/llmassist.md §3): accepts an LLM answer only when it is a single GFM table built from the region's own input
// lines, unchanged and in geometric order. The returned cells are the ORIGINAL input line texts; the model's strings
// are discarded, so the model can place no string of its own in the md. Pure: no DB or fs; ordinal comparison only.
import { LLM_ASSIST_ANSWER_MAX_CHARS } from '../caps.js';
import { cmpStr } from '../features.js';
import { ANSWER_CLASSES, type PromptLine } from './prompt.js';

/** Fixed failure reasons, in check order (first failure wins). */
export type GuardReason =
  | 'bad_shape'
  | 'not_single_table'
  | 'alphabet'
  | 'tokens_changed'
  | 'cell_not_whole_lines'
  | 'cell_order'
  | 'row_order'
  | 'roll_empty_first_cell';

export type GuardResult = { ok: true; header: string[]; rows: string[][] } | { ok: false; reason: GuardReason };

/** Matching steps across all cells of one answer; over it the answer is `cell_not_whole_lines`. */
export const GUARD_OPS_MAX = 100_000;

const ZERO_WIDTH_RE = /[\u200B-\u200D\u2060\uFEFF]/g;
const PRIVATE_USE_RE = /\p{Co}/gu;
/** A GFM delimiter row. */
const DELIM_ROW_RE = /^\|(\s*:?-+:?\s*\|)+$/;
/** Header `Roll` or a die expression (`d6`, `1d10`). */
const ROLL_HEADER_RE = /^(roll|\d*d\d+)$/i;
/** Characters the table syntax itself may add. */
const SYNTAX_CHARS: ReadonlySet<string> = new Set(['|', '-', ':', ' ', '\n']);

/** Both sides: NFKC, private-use and zero-width characters removed, U+FF20 -> `@`. */
export function foldText(text: string): string {
  return text.normalize('NFKC').replace(PRIVATE_USE_RE, '').replace(ZERO_WIDTH_RE, '').replace(/\uFF20/g, '@');
}

function foldNorm(text: string): string {
  return foldText(text).replace(/\s+/g, ' ').trim();
}

function tokens(text: string): string[] {
  const t = foldNorm(text);
  return t === '' ? [] : t.split(' ');
}

/** Splits a `|`-delimited row into trimmed cells; `\|` is a literal pipe. Null when the row is not delimited. */
function splitRow(line: string): string[] | null {
  if (!line.startsWith('|') || !line.endsWith('|') || line.endsWith('\\|') || line.length < 2) return null;
  const inner = line.slice(1, -1);
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (c === '\\' && inner[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (c === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += c;
    }
  }
  cells.push(cur.trim());
  return cells;
}

/** Header and body cells of the one table, or null when the markdown is anything else. */
function parseSingleTable(markdown: string): { header: string[]; body: string[][] } | null {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim());
  while (lines.length > 0 && lines[0] === '') lines.shift();
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  if (lines.length < 2 || !DELIM_ROW_RE.test(lines[1])) return null;
  const header = splitRow(lines[0]);
  const delim = splitRow(lines[1]);
  if (!header || !delim || header.length !== delim.length) return null;
  const body: string[][] = [];
  for (const line of lines.slice(2)) {
    if (line === '' || DELIM_ROW_RE.test(line)) return null;
    const cells = splitRow(line);
    if (!cells || cells.length > header.length) return null;
    body.push(cells);
  }
  return { header, body };
}

function alphabetOk(markdown: string, input: PromptLine[]): boolean {
  const allowed = new Set<string>();
  for (const l of input) for (const c of foldText(l.text)) allowed.add(c);
  const out = [...foldText(markdown.replace(/\r\n?/g, '\n'))];
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    if (c === '\\' && out[i + 1] === '|') continue;
    if (!allowed.has(c) && !SYNTAX_CHARS.has(c)) return false;
  }
  return true;
}

function sameMultiset(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const x = [...a].sort(cmpStr);
  const y = [...b].sort(cmpStr);
  return x.every((t, i) => t === y[i]);
}

class OpsExceeded extends Error {}

/**
 * Input line indices (into `input`) whose folded texts joined by one space equal `target`, each line unused before;
 * candidates are tried top-to-bottom, left-to-right. Null when no cover exists.
 */
function matchCell(
  target: string,
  folded: string[],
  order: number[],
  used: boolean[],
  ops: { n: number },
): number[] | null {
  for (const i of order) {
    if (used[i]) continue;
    const t = folded[i];
    if (t === '') continue;
    if (++ops.n > GUARD_OPS_MAX) throw new OpsExceeded();
    if (target === t) return [i];
    if (target.startsWith(t + ' ')) {
      used[i] = true;
      const rest = matchCell(target.slice(t.length + 1), folded, order, used, ops);
      used[i] = false;
      if (rest) return [i, ...rest];
    }
  }
  return null;
}

/**
 * Checks, first failure wins: 1 `bad_shape`, 2 `not_single_table`, 3 `alphabet`, 4 `tokens_changed`,
 * 5 `cell_not_whole_lines`, 6 `cell_order`, 7 `row_order`, 8 `roll_empty_first_cell`.
 */
export function guardAnswer(parsed: unknown, input: PromptLine[]): GuardResult {
  // 1. shape: one object, a known class (then discarded), a bounded markdown string
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, reason: 'bad_shape' };
  const p = parsed as Record<string, unknown>;
  if (typeof p.class !== 'string' || !(ANSWER_CLASSES as readonly string[]).includes(p.class)) return { ok: false, reason: 'bad_shape' };
  if (typeof p.markdown !== 'string' || p.markdown.length === 0 || p.markdown.length > LLM_ASSIST_ANSWER_MAX_CHARS) {
    return { ok: false, reason: 'bad_shape' };
  }
  const markdown = p.markdown;

  // 2. exactly one GFM table and nothing else
  const table = parseSingleTable(markdown);
  if (!table) return { ok: false, reason: 'not_single_table' };
  const rows = [table.header, ...table.body];

  // 3. every character is an input character or table syntax (no markup)
  if (!alphabetOk(markdown, input)) return { ok: false, reason: 'alphabet' };

  // 4. the whitespace-token multiset is unchanged
  if (!sameMultiset(rows.flat().flatMap(tokens), input.flatMap((l) => tokens(l.text)))) return { ok: false, reason: 'tokens_changed' };

  // 5. every cell is whole, unused input lines
  const folded = input.map((l) => foldNorm(l.text));
  const order = input.map((_, i) => i).sort((a, b) => input[a].y - input[b].y || input[a].x - input[b].x || a - b);
  const used = input.map(() => false);
  const ops = { n: 0 };
  const sources: number[][][] = [];
  try {
    for (const row of rows) {
      const rowSources: number[][] = [];
      for (const cell of row) {
        const target = foldNorm(cell);
        if (target === '') {
          rowSources.push([]);
          continue;
        }
        const match = matchCell(target, folded, order, used, ops);
        if (!match) return { ok: false, reason: 'cell_not_whole_lines' };
        for (const i of match) used[i] = true;
        rowSources.push(match);
      }
      sources.push(rowSources);
    }
  } catch (err) {
    if (err instanceof OpsExceeded) return { ok: false, reason: 'cell_not_whole_lines' };
    throw err;
  }

  const minOf = (idx: number[], key: 'x' | 'y'): number => Math.min(...idx.map((i) => input[i][key]));

  // 6. within a row, filled cells go strictly left to right (min x of their lines)
  for (const rowSources of sources) {
    let prev = Number.NEGATIVE_INFINITY;
    for (const src of rowSources) {
      if (src.length === 0) continue;
      const x = minOf(src, 'x');
      if (x <= prev) return { ok: false, reason: 'cell_order' };
      prev = x;
    }
  }

  // 7. within a column, filled cells go strictly top to bottom (min y of their lines)
  const width = Math.max(...sources.map((r) => r.length));
  for (let c = 0; c < width; c++) {
    let prev = Number.NEGATIVE_INFINITY;
    for (const rowSources of sources) {
      const src = rowSources[c];
      if (!src || src.length === 0) continue;
      const y = minOf(src, 'y');
      if (y <= prev) return { ok: false, reason: 'row_order' };
      prev = y;
    }
  }

  // 8. a roll table has no body row with an empty first cell
  if (ROLL_HEADER_RE.test(foldNorm(table.header[0] ?? ''))) {
    if (table.body.some((r) => foldNorm(r[0] ?? '') === '')) return { ok: false, reason: 'roll_empty_first_cell' };
  }

  // S4: the stored cells are the original input line texts, never the model's strings
  const toText = (src: number[]): string => src.map((i) => input[i].text).join(' ');
  return { ok: true, header: sources[0].map(toText), rows: sources.slice(1).map((r) => r.map(toText)) };
}
