// #332 (plan .omc/02_plans/resolved/issue-332.md Phase 1, S4; prototype guard design .omc/research-273/dm273-out/
// agents/llmassist.md §3): accepts an LLM answer only when it is a single GFM table built from the region's own input
// lines, unchanged and in geometric order. The returned cells are the ORIGINAL input line texts; the model's strings
// are discarded, so the model can place no string of its own in the md. Pure: no DB or fs; ordinal comparison only.
// #397 (plan .omc/02_plans/resolved/issue-397.md Phase 2): gap segments (S1 integrity 5b), source-level row bands
// (check 9), reading order and header column binding (check 10), and up to 2 caption lines above the table (5a).
import { LLM_ASSIST_ANSWER_MAX_CHARS, LLM_ASSIST_CAPTION_LINES_MAX, LLM_ASSIST_CAPTION_MARGIN_PT } from '../caps.js';
import { foldNorm, foldText } from './fold.js';
import { ANSWER_CLASSES, type PromptLine } from './prompt.js';

export { foldText } from './fold.js';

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

/** `captions`: whole unused input lines above the table (original texts, sorted by `(y, x)`), at most 2 (#397). */
export type GuardResult = { ok: true; header: string[]; rows: string[][]; captions: string[] } | { ok: false; reason: GuardReason };

/** Matching steps across all cells of one answer; over it the answer is `cell_not_whole_lines`. */
export const GUARD_OPS_MAX = 100_000;

/** A GFM delimiter row. */
const DELIM_ROW_RE = /^\|(\s*:?-+:?\s*\|)+$/;
/** Header `Roll` or a die expression (`d6`, `1d10`). */
const ROLL_HEADER_RE = /^(roll|\d*d\d+)$/i;
/** Characters the table syntax itself may add. */
const SYNTAX_CHARS: ReadonlySet<string> = new Set(['|', '-', ':', ' ', '\n']);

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

/** #397: every token of `a` is in `b`, counted with multiplicity (a sub-multiset). */
function subMultiset(a: string[], b: string[]): boolean {
  if (a.length > b.length) return false;
  const left = new Map<string, number>();
  for (const t of b) left.set(t, (left.get(t) ?? 0) + 1);
  for (const t of a) {
    const n = left.get(t) ?? 0;
    if (n === 0) return false;
    left.set(t, n - 1);
  }
  return true;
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

type Fail = { ok: false; reason: GuardReason };
const fail = (reason: GuardReason): Fail => ({ ok: false, reason });

/**
 * #397 5a (S2, A2, A3, R4): the unused input lines, grouped by encoded line. A line with some segments used and some
 * unused fails. Fully unused lines are captions when there is a used line, a non-empty header cell and a non-empty
 * body cell, at most `LLM_ASSIST_CAPTION_LINES_MAX` of them with distinct `y`, each unsplit and fully above every
 * non-rotated used line with a margin over `LLM_ASSIST_CAPTION_MARGIN_PT` (none non-rotated -> no captions).
 * Returns the caption texts sorted by `(y, x)`, or null (`tokens_changed`).
 */
function captionsOf(input: PromptLine[], used: boolean[], sources: number[][][]): string[] | null {
  const byIndex = new Map<number, { used: number; unused: number[] }>();
  input.forEach((l, i) => {
    const g = byIndex.get(l.index) ?? { used: 0, unused: [] };
    if (used[i]) g.used++;
    else g.unused.push(i);
    byIndex.set(l.index, g);
  });
  const candidates: number[] = [];
  for (const g of byIndex.values()) {
    if (g.unused.length === 0) continue;
    if (g.used > 0) return null;
    if (g.unused.length !== 1) return null; // A3: a caption is one unsplit line
    candidates.push(g.unused[0]);
  }
  if (candidates.length === 0) return [];
  if (candidates.length > LLM_ASSIST_CAPTION_LINES_MAX) return null;
  if (!used.some(Boolean)) return null;
  if (!sources[0].some((c) => c.length > 0)) return null;
  if (!sources.slice(1).some((row) => row.some((c) => c.length > 0))) return null;
  if (new Set(candidates.map((i) => input[i].y)).size !== candidates.length) return null;
  let top = Number.POSITIVE_INFINITY;
  input.forEach((l, i) => {
    if (used[i] && !l.rotated && l.y < top) top = l.y;
  });
  if (top === Number.POSITIVE_INFINITY) return null;
  for (const i of candidates) {
    if (!(input[i].y + input[i].h + LLM_ASSIST_CAPTION_MARGIN_PT < top)) return null;
  }
  candidates.sort((a, b) => input[a].y - input[b].y || input[a].x - input[b].x || a - b);
  return candidates.map((i) => input[i].text);
}

/**
 * #397 5b (S1): (a) every segment of one encoded line in one row (`row_order`); (b) per line, the seg numbers in
 * row-major reading order are 0, 1, 2, ... (`cell_order`); (c) inside a cell, sources of one line ascend by seg.
 */
function integrityFail(input: PromptLine[], sources: number[][][]): Fail | null {
  const rowOf = new Map<number, number>();
  for (let r = 0; r < sources.length; r++) {
    for (const cell of sources[r]) {
      for (const i of cell) {
        const seen = rowOf.get(input[i].index);
        if (seen === undefined) rowOf.set(input[i].index, r);
        else if (seen !== r) return fail('row_order');
      }
    }
  }
  const lastSeg = new Map<number, number>();
  for (const row of sources) {
    for (const cell of row) {
      const inCell = new Map<number, number>();
      for (const i of cell) {
        const { index, seg } = input[i];
        if (seg !== (lastSeg.get(index) ?? -1) + 1) return fail('cell_order');
        lastSeg.set(index, seg);
        const prev = inCell.get(index);
        if (prev !== undefined && seg <= prev) return fail('cell_order');
        inCell.set(index, seg);
      }
    }
  }
  return null;
}

/**
 * #397 check 9 (S1 d, S4): source-level row bands. A row's top is the min `y` of its non-rotated sources (none -> no
 * top, skipped); tops strictly increase; every non-rotated source lies in `[top(row), nextTop[row])`.
 */
function rowBandsOk(input: PromptLine[], sources: number[][][]): boolean {
  const tops = sources.map((row) => {
    let top: number | null = null;
    for (const cell of row) for (const i of cell) if (!input[i].rotated && (top === null || input[i].y < top)) top = input[i].y;
    return top;
  });
  const nextTop = new Array<number>(sources.length);
  let next = Number.POSITIVE_INFINITY;
  for (let r = sources.length - 1; r >= 0; r--) {
    nextTop[r] = next;
    const t = tops[r];
    if (t !== null) {
      if (t >= next) return false;
      next = t;
    }
  }
  for (let r = 0; r < sources.length; r++) {
    const t = tops[r];
    if (t === null) continue;
    for (const cell of sources[r]) {
      for (const i of cell) {
        const l = input[i];
        if (!l.rotated && (l.y < t || l.y >= nextTop[r])) return false;
      }
    }
  }
  return true;
}

/** Check 10 visual lines (S7): `l` joins the visual line started by `anchor` (same y, or above half the anchor height). */
function joinsLine(l: PromptLine, anchor: PromptLine): boolean {
  return l.y === anchor.y || l.y < anchor.y + Math.max(anchor.h, 1) / 2;
}

/**
 * The lines of the lowest visual line among `lines` (same `(y, x)` sweep as rule (a); the group with the greatest
 * anchor y), so a spanning title or group heading stacked above a column's own header never widens its span.
 */
function lowestVisualLine(lines: PromptLine[]): PromptLine[] {
  const sorted = [...lines].sort((a, b) => a.y - b.y || a.x - b.x);
  let group: PromptLine[] = [];
  let anchor: PromptLine | null = null;
  for (const l of sorted) {
    if (anchor === null || !joinsLine(l, anchor)) {
      anchor = l;
      group = [];
    }
    group.push(l);
  }
  return group;
}

/**
 * Rule (f) (owner decision 2026-12-20): no non-rotated header source of one column strictly overlaps one of another
 * column horizontally (`a.x < b.x + b.w && b.x < a.x + a.w`; touching is allowed). A title, group heading or units
 * line spanning several columns is a caption or nothing, never part of one header cell. Sorted sweep over groups of
 * equal x, O(n log n): against earlier groups only the largest end of another column matters; inside a group two
 * columns overlap when both widths are > 0.
 */
function headerLinesApart(input: PromptLine[], header: number[][], flat: (cell: number[]) => number[]): boolean {
  const items: Array<{ x: number; end: number; w: number; col: number }> = [];
  header.forEach((cell, col) => {
    for (const i of flat(cell)) items.push({ x: input[i].x, end: input[i].x + input[i].w, w: input[i].w, col });
  });
  items.sort((a, b) => a.x - b.x);
  // the largest end so far (end1, col1) and the largest end of any other column (end2)
  let end1 = Number.NEGATIVE_INFINITY;
  let col1 = -1;
  let end2 = Number.NEGATIVE_INFINITY;
  for (let g = 0; g < items.length;) {
    let h = g;
    while (h < items.length && items[h].x === items[g].x) h++;
    const wide = new Set<number>();
    for (let k = g; k < h; k++) {
      const it = items[k];
      if (it.x < (it.col === col1 ? end2 : end1)) return false;
      if (it.w > 0) wide.add(it.col);
    }
    if (wide.size > 1) return false;
    for (let k = g; k < h; k++) {
      const { end, col } = items[k];
      if (col === col1) end1 = Math.max(end1, end);
      else if (end > end1) {
        end2 = end1;
        end1 = end;
        col1 = col;
      } else if (end > end2) end2 = end;
    }
    g = h;
  }
  return true;
}

/** Horizontal gap between a line's `[x, x + w]` and a header span; 0 when they overlap or touch. */
function spanGap(l: PromptLine, s: { lo: number; hi: number }): number {
  return Math.max(0, s.lo - (l.x + l.w), l.x - s.hi);
}

/**
 * #397 check 10 (S6, S7, S8), over non-rotated sources only. Visual lines: the row's sources sorted by `(y, x)` and
 * swept; a source joins the current line when `y === anchor.y || y < anchor.y + max(anchor.h, 1) / 2`. (a) x strictly
 * ascends within a visual line in reading order; (b) inside a cell, visual-line numbers never descend; (c) across
 * filled cells, min left-x of a cell > max left-x of the filled cell before; (d) every filled body cell in column c has
 * min left-x > `HMax[c]` and max left-x < `HMin[c]` (prefix max / suffix min of the header cells' left-x); (e) a filled
 * body cell's first source (leftmost x, then y) overlaps its header cell's own span; (e2) every body source is at
 * least as near to its own span as to any other column's full span; when it overlaps both, the column whose own-span
 * centre is nearer the source's centre wins (equal distances pass); (f, checked before (e)) no header line overlaps
 * another column's header line (`headerLinesApart`). A column's own span is
 * `[min x, max(x + w)]` over the lowest visual line of its header cell; its full span is over every header line.
 */
function readingOrderOk(input: PromptLine[], sources: number[][][]): boolean {
  const flat = (cell: number[]): number[] => cell.filter((i) => !input[i].rotated);
  for (const row of sources) {
    const seq: Array<{ i: number; cell: number }> = [];
    row.forEach((cell, c) => {
      for (const i of flat(cell)) seq.push({ i, cell: c });
    });
    const sorted = seq.map((_, k) => k).sort((a, b) => input[seq[a].i].y - input[seq[b].i].y || input[seq[a].i].x - input[seq[b].i].x || a - b);
    const vline = new Array<number>(seq.length);
    let n = -1;
    let anchor: PromptLine | null = null;
    for (const k of sorted) {
      const l = input[seq[k].i];
      if (anchor === null || !joinsLine(l, anchor)) {
        anchor = l;
        n++;
      }
      vline[k] = n;
    }
    const lastX = new Map<number, number>();
    const lastLineInCell = new Map<number, number>();
    for (let k = 0; k < seq.length; k++) {
      const x = input[seq[k].i].x;
      const prevX = lastX.get(vline[k]);
      if (prevX !== undefined && x <= prevX) return false; // (a)
      lastX.set(vline[k], x);
      const prevLine = lastLineInCell.get(seq[k].cell);
      if (prevLine !== undefined && vline[k] < prevLine) return false; // (b)
      lastLineInCell.set(seq[k].cell, vline[k]);
    }
    let prevMax = Number.NEGATIVE_INFINITY; // (c)
    for (const cell of row) {
      const xs = flat(cell).map((i) => input[i].x);
      if (xs.length === 0) continue;
      if (Math.min(...xs) <= prevMax) return false;
      prevMax = Math.max(...xs);
    }
  }
  // (d) header column binding
  const header = sources[0];
  const width = header.length;
  const hMin: number[] = [];
  const hMax: number[] = [];
  header.forEach((cell, c) => {
    const xs = flat(cell).map((i) => input[i].x);
    hMin[c] = xs.length > 0 ? Math.min(...xs) : Number.POSITIVE_INFINITY;
    hMax[c] = xs.length > 0 ? Math.max(...xs) : Number.NEGATIVE_INFINITY;
  });
  const before = new Array<number>(width);
  const after = new Array<number>(width);
  let acc = Number.NEGATIVE_INFINITY;
  for (let c = 0; c < width; c++) {
    before[c] = acc;
    acc = Math.max(acc, hMax[c]);
  }
  acc = Number.POSITIVE_INFINITY;
  for (let c = width - 1; c >= 0; c--) {
    after[c] = acc;
    acc = Math.min(acc, hMin[c]);
  }
  // #397 live check: a spanning note row (prompt rule: "a line that spans several columns under an entry goes into
  // its own row, in the first cell") binds to no column, so (d)/(e)/(e2) skip it. Only when the first cell is the
  // row's only filled cell, its first source overlaps 2+ header lines of different columns, and every other source
  // starts at that source's x (a wrapped continuation), or, when the note starts inside a later column's header span,
  // every source spans 2+ columns itself (run-7). Row bands (check 9) still pin it to its own visual line.
  const headerLines = header.map((cell) => flat(cell).map((i) => input[i]));
  const spansColumns = (l: PromptLine): boolean =>
    headerLines.filter((hs) => hs.some((h) => l.x < h.x + h.w && h.x < l.x + l.w)).length >= 2;
  const spanningNoteRow = (row: number[][]): boolean => {
    if (row.slice(1).some((cell) => flat(cell).length > 0)) return false;
    const src = flat(row[0] ?? []);
    if (src.length === 0) return false;
    const first = input[src[0]];
    if (!spansColumns(first)) return false;
    // run-7: a note starting inside a later column's header span could absorb that column's value printed below it
    // at the same x, so there every line must span 2+ columns itself; a note starting in column 0 or a gutter keeps
    // the same-x wrapped-continuation rule.
    const inLaterColumn = headerLines.slice(1).some((hs) => hs.length > 0 &&
      first.x >= Math.min(...hs.map((h) => h.x)) && first.x <= Math.max(...hs.map((h) => h.x + h.w)));
    return inLaterColumn ? src.every((i) => spansColumns(input[i])) : src.every((i) => input[i].x === first.x);
  };
  for (const row of sources.slice(1)) {
    if (spanningNoteRow(row)) continue;
    for (let c = 0; c < row.length; c++) {
      const xs = flat(row[c]).map((i) => input[i].x);
      if (xs.length === 0) continue;
      if (!(Math.min(...xs) > before[c]) || !(Math.max(...xs) < after[c])) return false;
    }
  }
  // (e) #397 security fix: a filled body cell's first non-rotated source (leftmost x, then y) overlaps its header
  // cell's span [min x, max(x + w)] horizontally (touching counts); header cells without non-rotated sources bind nothing.
  if (!headerLinesApart(input, header, flat)) return false;
  const spanOf = (ls: PromptLine[]): { lo: number; hi: number } | null =>
    ls.length === 0 ? null : { lo: Math.min(...ls.map((l) => l.x)), hi: Math.max(...ls.map((l) => l.x + l.w)) };
  // full spans: a column as a competitor in (e2); own spans: the lowest visual line of the header cell only
  const span = header.map((cell) => spanOf(flat(cell).map((i) => input[i])));
  const ownSpan = header.map((cell) => spanOf(lowestVisualLine(flat(cell).map((i) => input[i]))));
  // wiped-run check: a first line that misses its own span still binds when it is strictly nearer its own span than
  // any other column's full span (side-aligned values under a centred header). A tie, or any line overlapping another
  // column, stays refused, so the run-1 shift (a value inside a neighbour's span) is still caught.
  const strictlyNearest = (l: PromptLine, c: number, own: { lo: number; hi: number }): boolean => {
    const gap = spanGap(l, own);
    return span.every((o, k) => k === c || o === null || spanGap(l, o) > gap);
  };
  for (const row of sources.slice(1)) {
    if (spanningNoteRow(row)) continue;
    for (let c = 0; c < row.length; c++) {
      const sp = ownSpan[c];
      if (!sp) continue;
      let first: PromptLine | null = null;
      for (const i of flat(row[c])) {
        const l = input[i];
        if (first === null || l.x < first.x || (l.x === first.x && l.y < first.y)) first = l;
      }
      if (first !== null && !(first.x <= sp.hi && first.x + first.w >= sp.lo) && !strictlyNearest(first, c, sp)) return false;
      // (e2) every non-rotated source is at least as near (horizontal gap, 0 when overlapping) to its own header
      // span as to any other column's span; ties pass. O(columns) per source.
      for (const i of flat(row[c])) {
        const own = spanGap(input[i], sp);
        for (let k = 0; k < span.length; k++) {
          const o = span[k];
          if (k === c || o === null) continue;
          const g = spanGap(input[i], o);
          if (g < own) return false;
          // run-4: overlapping both, the nearer own-span centre wins (ties pass), so a units or sub-header line
          // joined into one header cell cannot pull a neighbour value into that column.
          const other = ownSpan[k];
          if (g === 0 && own === 0 && other) {
            const mid = input[i].x + input[i].w / 2;
            if (Math.abs(mid - (other.lo + other.hi) / 2) < Math.abs(mid - (sp.lo + sp.hi) / 2)) return false;
          }
        }
      }
    }
  }
  return true;
}

/**
 * Checks, first failure wins: 1 `bad_shape`, 2 `not_single_table`, 3 `alphabet`, 4 `tokens_changed` (cell tokens a
 * sub-multiset of the input tokens), 5 `cell_not_whole_lines`, 5a `tokens_changed` (unused lines: captions only),
 * 5b `row_order`/`cell_order` (segment integrity), 6 `cell_order`, 7 `row_order`, 8 `roll_empty_first_cell`,
 * 9 `row_order` (row bands), 10 `cell_order` (reading order, column binding).
 */
export function guardAnswer(parsed: unknown, input: PromptLine[]): GuardResult {
  // 1. shape: one object, a known class (then discarded), a bounded markdown string
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fail('bad_shape');
  const p = parsed as Record<string, unknown>;
  if (typeof p.class !== 'string' || !(ANSWER_CLASSES as readonly string[]).includes(p.class)) return fail('bad_shape');
  if (typeof p.markdown !== 'string' || p.markdown.length === 0 || p.markdown.length > LLM_ASSIST_ANSWER_MAX_CHARS) {
    return fail('bad_shape');
  }
  const markdown = p.markdown;

  // 2. exactly one GFM table and nothing else
  const table = parseSingleTable(markdown);
  if (!table) return fail('not_single_table');
  const rows = [table.header, ...table.body];

  // 3. every character is an input character or table syntax (no markup)
  if (!alphabetOk(markdown, input)) return fail('alphabet');

  // 4. #397: no token added or changed (dropped lines are decided at 5a)
  if (!subMultiset(rows.flat().flatMap(tokens), input.flatMap((l) => tokens(l.text)))) return fail('tokens_changed');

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
        if (!match) return fail('cell_not_whole_lines');
        for (const i of match) used[i] = true;
        rowSources.push(match);
      }
      sources.push(rowSources);
    }
  } catch (err) {
    // RangeError: `matchCell` recursion past the stack (a cell of very many lines) fails closed too.
    if (err instanceof OpsExceeded || err instanceof RangeError) return fail('cell_not_whole_lines');
    throw err;
  }

  // 5a. #397: unused lines are only valid captions
  const captions = captionsOf(input, used, sources);
  if (captions === null) return fail('tokens_changed');

  // 5b. #397: segment integrity
  const broken = integrityFail(input, sources);
  if (broken) return broken;

  const minOf = (idx: number[], key: 'x' | 'y'): number => Math.min(...idx.map((i) => input[i][key]));

  // 6. within a row, filled cells go strictly left to right (min x of their lines)
  for (const rowSources of sources) {
    let prev = Number.NEGATIVE_INFINITY;
    for (const src of rowSources) {
      if (src.length === 0) continue;
      const x = minOf(src, 'x');
      if (x <= prev) return fail('cell_order');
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
      if (y <= prev) return fail('row_order');
      prev = y;
    }
  }

  // 8. a roll table has no body row with an empty first cell
  if (ROLL_HEADER_RE.test(foldNorm(table.header[0] ?? ''))) {
    if (table.body.some((r) => foldNorm(r[0] ?? '') === '')) return fail('roll_empty_first_cell');
  }

  // 9. #397: source-level row bands (rotated sources exempt)
  if (!rowBandsOk(input, sources)) return fail('row_order');

  // 10. #397: reading order within a row and header column binding (rotated sources exempt)
  if (!readingOrderOk(input, sources)) return fail('cell_order');

  // S4: the stored cells are the original input line texts, never the model's strings
  const toText = (src: number[]): string => src.map((i) => input[i].text).join(' ');
  return { ok: true, header: sources[0].map(toText), rows: sources.slice(1).map((r) => r.map(toText)), captions };
}
