// #273 Phase 3: grid reconstruction and its self-check gate (research reconstruct.md §3.2-§3.6, §4, §6).
// Pure: fragments in, cells and a gate (`high` | `medium` | `low`) out. Every step is counted against a per-region
// operation budget (`COMPOSE_REGION_OPS`); over it, `OpsExceeded` is thrown and the caller renders the region as
// `lines_low`. The appendix §B.3 grep rule applies (no locale comparison, Intl, Date or random).
import { median, pt, visualRows, type Fragment } from './features.js';

export class OpsExceeded extends Error {
  constructor() {
    super('region operation budget exceeded');
    this.name = 'OpsExceeded';
  }
}

/** Per-region step counter (`COMPOSE_REGION_OPS`). */
export interface OpsCounter {
  n: number;
  max: number;
}

export function tick(ops: OpsCounter, k = 1): void {
  ops.n += k;
  if (ops.n > ops.max) throw new OpsExceeded();
}

export type Gate = 'high' | 'medium' | 'low';

export interface GridResult {
  gate: Gate;
  /** Leading rows with at most one cell. */
  caption: string[];
  /** Header cells, or null when no header was detected (the table then gets an empty header row). */
  header: string[] | null;
  body: string[][];
  transposed: boolean;
  /** Every visual row (caption, header and body) as its non-empty cells, top-down: the `lines_low` rendering. */
  rowTexts: string[][];
  /** Rotated fragments (side labels), emitted after the table or the rows. */
  sideLabels: string[];
}

const K_VALUES = [1.15, 1.25, 1.35, 1.45, 1.6];
const DICE_RE = /^\d*d\d+([+\-]\d+)?$/i;
const ROLL_CELL_RE = /^(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?$/;

export function isNumericCell(text: string): boolean {
  const t = text.trim();
  if (!/\d/.test(t)) return false;
  return DICE_RE.test(t) || t.replace(/eb$/i, '').replace(/[\d.,/:%×x()+\-−–\s]/g, '') === '';
}

interface Placed {
  f: Fragment;
  col: number;
  span: number;
}

interface Stack {
  items: Placed[];
  col: number;
  span: number;
  y0: number;
  y1: number;
}

/** Merges the x-intervals of `frags` with gap tolerance `tol`; returns sorted columns. */
function project(frags: Fragment[], tol: number, ops: OpsCounter): Array<[number, number]> {
  const iv = frags.map((f) => [f.x0, f.x1] as [number, number]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  tick(ops, iv.length);
  const cols: Array<[number, number]> = [];
  for (const [a, b] of iv) {
    const last = cols[cols.length - 1];
    if (last && a <= last[1] + tol) last[1] = Math.max(last[1], b);
    else cols.push([a, b]);
  }
  return cols;
}

function chooseColumns(frags: Fragment[], size: number, ops: OpsCounter): Array<[number, number]> {
  const minX = Math.min(...frags.map((f) => f.x0));
  const maxX = Math.max(...frags.map((f) => f.x1));
  const width = Math.max(1, maxX - minX);
  const tol = Math.max(pt(2.5), 0.35 * size);
  const narrow = frags.filter((f) => f.x1 - f.x0 <= 0.55 * width);
  const top = Math.min(...frags.map((f) => f.y0));
  const inBand = (f: Fragment): boolean => f.y0 < top + 2.2 * size;
  const alone = new Set<Fragment>();
  for (const row of visualRows(frags)) if (row.length === 1) alone.add(row[0]);
  const candidates = [
    narrow,
    narrow.filter((f) => !inBand(f)),
    narrow.filter((f) => !alone.has(f)),
    narrow.filter((f) => !inBand(f) && !alone.has(f)),
  ];
  let best: Array<[number, number]> | null = null;
  for (const c of candidates) {
    if (c.length === 0 || c.length < 0.5 * frags.length) continue;
    const cols = project(c, tol, ops);
    if (!best || cols.length > best.length) best = cols;
  }
  return best ?? project(frags, tol, ops);
}

function place(frags: Fragment[], cols: Array<[number, number]>, ops: OpsCounter): Placed[] {
  tick(ops, frags.length * Math.max(1, cols.length));
  return frags.map((f) => {
    let first = -1;
    let span = 0;
    for (let i = 0; i < cols.length; i++) {
      if (cols[i][0] <= f.x1 && f.x0 <= cols[i][1]) {
        if (first < 0) first = i;
        span++;
      }
    }
    if (first >= 0) return { f, col: first, span };
    let nearest = 0;
    let dist = Infinity;
    const c = (f.x0 + f.x1) / 2;
    for (let i = 0; i < cols.length; i++) {
      const d = Math.abs((cols[i][0] + cols[i][1]) / 2 - c);
      if (d < dist) {
        dist = d;
        nearest = i;
      }
    }
    return { f, col: nearest, span: 1 };
  });
}

function stacksFor(items: Placed[], size: number, k: number, ops: OpsCounter): Stack[] {
  const groups = new Map<string, Placed[]>();
  for (const it of items) {
    const key = it.span === 1 ? `c${it.col}` : 's';
    const g = groups.get(key);
    if (g) g.push(it);
    else groups.set(key, [it]);
  }
  const stacks: Stack[] = [];
  const keys = [...groups.keys()].sort();
  for (const key of keys) {
    const g = groups.get(key)!.sort((a, b) => a.f.baseline - b.f.baseline || a.f.x0 - b.f.x0 || a.f.order - b.f.order);
    tick(ops, g.length);
    let cur: Stack | null = null;
    for (const it of g) {
      const last: Placed | undefined = cur ? cur.items[cur.items.length - 1] : undefined;
      const step = last ? it.f.baseline - last.f.baseline : 0;
      if (cur && last && step >= 0.3 * size && step <= k * size && it.f.x0 <= last.f.x1 && last.f.x0 <= it.f.x1) {
        cur.items.push(it);
        cur.y0 = Math.min(cur.y0, it.f.y0);
        cur.y1 = Math.max(cur.y1, it.f.y1);
      } else {
        cur = { items: [it], col: it.col, span: it.span, y0: it.f.y0, y1: it.f.y1 };
        stacks.push(cur);
      }
    }
  }
  return stacks;
}

function rowsOf(stacks: Stack[], size: number, ops: OpsCounter): Stack[][] {
  const sorted = [...stacks].sort((a, b) => a.y0 - b.y0 || a.col - b.col || a.y1 - b.y1);
  tick(ops, sorted.length);
  const rows: Stack[][] = [];
  let y1 = -Infinity;
  for (const s of sorted) {
    const row = rows[rows.length - 1];
    if (row && Math.min(y1, s.y1) - s.y0 > 0.25 * size) {
      row.push(s);
      y1 = Math.max(y1, s.y1);
    } else {
      rows.push([s]);
      y1 = s.y1;
    }
  }
  return rows;
}

function rowConflicts(row: Stack[]): boolean {
  const used = new Set<number>();
  for (const s of row) {
    for (let c = s.col; c < s.col + s.span; c++) {
      if (used.has(c)) return true;
      used.add(c);
    }
  }
  return false;
}

function cellText(stacks: Stack[]): string {
  const items = stacks.flatMap((s) => s.items).sort((a, b) => a.f.baseline - b.f.baseline || a.f.x0 - b.f.x0 || a.f.order - b.f.order);
  return items.map((it) => it.f.text).join(' ').trim();
}

function rowIsBold(row: Stack[]): boolean {
  const items = row.flatMap((s) => s.items);
  return items.length > 0 && items.filter((it) => it.f.bold).length * 2 > items.length;
}

/** Roll-sequence check (reconstruct §4): a first column of 1..n (or contiguous ranges starting at 1) must be contiguous. */
export function rollSequenceOk(firstColumn: string[]): boolean {
  const parsed = firstColumn.map((c) => ROLL_CELL_RE.exec(c.trim()));
  if (parsed.length < 2 || parsed.some((m) => m === null)) return true;
  const ranges = parsed.map((m) => [Number(m![1]), m![2] === undefined ? Number(m![1]) : Number(m![2])]);
  if (ranges[0][0] !== 1) return true;
  for (let i = 0; i < ranges.length; i++) {
    if (ranges[i][1] < ranges[i][0]) return false;
    if (i > 0 && ranges[i][0] !== ranges[i - 1][1] + 1) return false;
  }
  return true;
}

function typeConsistency(body: string[][], nCols: number): number {
  let sum = 0;
  let n = 0;
  for (let c = 0; c < nCols; c++) {
    const cells = body.map((r) => r[c] ?? '').filter((x) => x !== '');
    if (cells.length === 0) continue;
    const num = cells.filter(isNumericCell).length;
    sum += Math.max(num, cells.length - num) / cells.length;
    n++;
  }
  return n ? sum / n : 0;
}

/**
 * Rebuilds a grid from fragments (reconstruct §3): columns from the best of four x-projections, rows from
 * per-column stacks tried at five K values (fewest conflicts, then most rows), orphan rows merged, a transposed
 * 2-4 row table rotated, the header detected, then the §6 gate. Throws `OpsExceeded` over the budget.
 */
export function reconstructGrid(fragments: Fragment[], ops: OpsCounter): GridResult {
  const sideLabels = fragments.filter((f) => f.rotated).map((f) => f.text);
  const frags = fragments.filter((f) => !f.rotated);
  const empty: GridResult = { gate: 'low', caption: [], header: null, body: [], transposed: false, rowTexts: [], sideLabels };
  if (frags.length === 0) return empty;
  const size = Math.max(1, median(frags.map((f) => f.size)));
  const cols = chooseColumns(frags, size, ops);
  const items = place(frags, cols, ops);

  // Rows: fewest conflicts, then most rows, then the smaller K.
  let rows: Stack[][] = [];
  let bestConflicts = Infinity;
  for (const k of K_VALUES) {
    const r = rowsOf(stacksFor(items, size, k, ops), size, ops);
    const conflicts = r.filter(rowConflicts).length;
    if (conflicts < bestConflicts || (conflicts === bestConflicts && r.length > rows.length)) {
      rows = r;
      bestConflicts = conflicts;
    }
  }

  // Orphan merge (reconstruct §3.4).
  const stackCount = new Array<number>(cols.length).fill(0);
  for (const row of rows) for (const s of row) if (s.span === 1) stackCount[s.col]++;
  const maxCount = Math.max(...stackCount);
  const key = Math.max(0, stackCount.findIndex((n) => n >= 0.6 * maxCount));
  const merged: Stack[][] = [];
  const tolX = Math.max(pt(2.5), 0.35 * size);
  for (const row of rows) {
    tick(ops, row.length);
    const prev = merged[merged.length - 1];
    const hasKey = row.some((s) => s.col <= key && key < s.col + s.span);
    if (prev && !hasKey) {
      const prevY1 = Math.max(...prev.map((s) => s.y1));
      const rowY0 = Math.min(...row.map((s) => s.y0));
      const targets = row.map((s) =>
        prev.find((p) => (s.span === 1 ? p.span === 1 && p.col === s.col : Math.abs(p.items[0].f.x0 - s.items[0].f.x0) <= tolX)),
      );
      if (rowY0 - prevY1 <= 1.2 * size && targets.every((t) => t !== undefined)) {
        row.forEach((s, i) => {
          const t = targets[i]!;
          t.items.push(...s.items);
          t.y1 = Math.max(t.y1, s.y1);
        });
        continue;
      }
    }
    merged.push(row);
  }
  const conflicts = merged.filter(rowConflicts).length;

  // Cells; empty columns pruned.
  let matrix = merged.map((row) =>
    cols.map((_, c) => cellText(row.filter((s) => s.col === c))),
  );
  const bold = merged.map(rowIsBold);
  const keep = cols.map((_, c) => matrix.some((r) => r[c] !== ''));
  matrix = matrix.map((r) => r.filter((_, c) => keep[c]));
  const nCols = keep.filter(Boolean).length;
  const rowTexts = matrix.map((r) => r.filter((c) => c !== ''));
  const keyIdx = keep.slice(0, key).filter(Boolean).length;
  const keyStacks = merged.map((row) => row.filter((s) => s.span === 1 && s.col === key).length);

  // Caption: leading rows with at most one cell, while two rows remain.
  let start = 0;
  while (matrix.length - start > 2 && rowTexts[start].length <= 1) start++;
  const caption = rowTexts.slice(0, start).map((r) => r.join(' '));
  const grid = matrix.slice(start);
  const gridBold = bold.slice(start);
  const gridKeyStacks = keyStacks.slice(start);

  // Transposed (reconstruct §3.6): 2-4 rows, >= 4 columns, label first cells, >= 70% filled, a >= 70% numeric row.
  const filled = grid.reduce((n, r) => n + r.filter((c) => c !== '').length, 0);
  const isLabel = (c: string): boolean => c !== '' && (!isNumericCell(c) || DICE_RE.test(c.trim()));
  const transposed =
    grid.length >= 2 && grid.length <= 4 && nCols >= 4 &&
    grid.every((r) => isLabel(r[0])) &&
    filled >= 0.7 * grid.length * nCols &&
    grid.some((r) => r.slice(1).filter(isNumericCell).length >= 0.7 * (nCols - 1));

  let header: string[] | null;
  let body: string[][];
  let rowAgree: boolean;
  if (transposed) {
    header = grid.map((r) => r[0]);
    body = [];
    for (let c = 1; c < nCols; c++) body.push(grid.map((r) => r[c]));
    rowAgree = true;
  } else {
    const first = grid[0] ?? [];
    const rest = grid.slice(1);
    const firstNonNumeric = first.some((c) => c !== '') && first.every((c) => c === '' || !isNumericCell(c));
    const boldHeader = gridBold[0] === true && gridBold.slice(1).every((b) => !b);
    let numericColumn = false;
    for (let c = 0; c < nCols; c++) {
      const cells = rest.map((r) => r[c]).filter((x) => x !== '');
      if (cells.length > 0 && cells.filter(isNumericCell).length > 0.6 * rest.length) numericColumn = true;
    }
    const hasHeader = rest.length > 0 && firstNonNumeric && (boldHeader || numericColumn);
    header = hasHeader ? first : null;
    body = hasHeader ? rest : grid;
    const bodyKeyStacks = hasHeader ? gridKeyStacks.slice(1) : gridKeyStacks;
    rowAgree = bodyKeyStacks.reduce((n, x) => n + x, 0) === body.length;
  }

  const nBody = body.length;
  const width = transposed ? grid.length : nCols;
  const totalRows = nBody + (header ? 1 : 0);
  const cells = nBody * width;
  const bodyFilled = body.reduce((n, r) => n + r.filter((c) => c !== '').length, 0);
  const occupancy = cells ? bodyFilled / cells : 0;
  const keyCol = transposed ? 0 : keyIdx;
  const keyFill = nBody ? body.filter((r) => (r[keyCol] ?? '') !== '').length / nBody : 0;
  const typeCons = typeConsistency(body, width);
  const rollOk = rollSequenceOk(body.map((r) => r[0] ?? ''));
  const continuation = body.some((r) => {
    const cs = r.filter((c) => c !== '');
    return cs.length > 0 && cs.every((c) => /^[a-z(]/.test(c));
  });
  const shape = width >= 2 && totalRows >= 2 && nBody >= 1;
  let gate: Gate = 'low';
  if (shape && conflicts === 0 && occupancy >= 0.85 && keyFill >= 0.9 && typeCons >= 0.75 &&
      (header !== null) && rowAgree && rollOk && !continuation) {
    gate = 'high';
  } else if (shape && conflicts <= 0.1 * merged.length && occupancy >= 0.6 && typeCons >= 0.6 && rollOk) {
    gate = 'medium';
  }
  return { gate, caption, header, body, transposed, rowTexts, sideLabels };
}
