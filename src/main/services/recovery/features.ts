// #273 Phase 3: geometry helpers, fragments, visual rows and the classifier features (plan Phase 3; research
// classifier.md §3, reconstruct.md §3.1). Pure functions of a region's lines.
//
// Units: in-memory coordinates are integer tenths of a point (Phase 0 contract). Every absolute threshold ported
// from the research prototypes (which measured in points) goes through `pt()`; size-relative thresholds need no
// scaling. The appendix §B.3 grep rule applies (no locale comparison, Intl, Date or random).
import { replaceControlChars, type TextLine } from './types.js';

/** In-memory coordinate units per PDF point. */
export const UNITS_PER_PT = 10;

/** Points -> in-memory units. */
export function pt(points: number): number {
  return points * UNITS_PER_PT;
}

/** Ordinal string comparison (no locale). */
export function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Control characters to spaces, whitespace runs collapsed, trimmed. */
export function normText(text: string): string {
  return replaceControlChars(text).replace(/\s+/g, ' ').trim();
}

/** Non-space characters of `text`. */
export function inkOf(text: string): string {
  return text.replace(/\s+/g, '');
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Canonical line order (appendix §B.3): seq, y0, x0, then the remaining fields so equal keys never depend on input order. */
export function compareLines(a: TextLine, b: TextLine): number {
  return (
    a.seq - b.seq || a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0] || a.bbox[2] - b.bbox[2] || a.bbox[3] - b.bbox[3] ||
    a.dir - b.dir || a.hidden - b.hidden || cmpStr(a.text, b.text)
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Fragments (reconstruct §3.1): a line split at ink gaps, using its chars when they match its text
// ---------------------------------------------------------------------------------------------------------------

export interface Fragment {
  /** Control characters as spaces, trimmed. */
  text: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  baseline: number;
  /** Font size in units (the line height when there are no chars). */
  size: number;
  bold: boolean;
  /** `dir !== 0`: a side label, kept out of the grid and emitted last. */
  rotated: boolean;
  /** Position in canonical order (ties broken by it). */
  order: number;
}

/** Splits every line into fragments, in canonical line order. Never loses a non-space character of a line's text. */
export function buildFragments(lines: TextLine[]): Fragment[] {
  const out: Fragment[] = [];
  for (const line of lines) {
    const text = replaceControlChars(line.text);
    const [x0, y0, x1, y1] = line.bbox;
    const height = Math.max(1, y1 - y0);
    const rotated = line.dir !== 0;
    const chars = line.chars;
    const usable = !rotated && chars !== null && chars.length > 0 &&
      inkOf(replaceControlChars(chars.map((c) => c.c).join(''))) === inkOf(text);
    if (!usable) {
      const t = text.trim();
      if (t !== '') {
        const bold = chars !== null && chars.length > 0 && chars.filter((c) => (c.flags & 1) === 1).length * 2 > chars.length;
        out.push({ text: t, x0, x1, y0, y1, baseline: y1, size: height, bold, rotated, order: out.length });
      }
      continue;
    }
    const parts: Run[] = [];
    let pendingSpace = false;
    for (const ch of chars!) {
      const c = replaceControlChars(ch.c);
      if (c.trim() === '') {
        pendingSpace = true;
        continue;
      }
      const cur = parts[parts.length - 1];
      const size = Math.max(cur ? cur.size : 0, ch.size, 1);
      if (!cur || ch.x0 - cur.x1 > 0.75 * size || Math.abs(ch.baseline - cur.baseline) > 1.2 * size) {
        parts.push({ text: c, x0: ch.x0, x1: ch.x1, baseline: ch.baseline, size: ch.size, bold: ch.flags & 1, n: 1 });
      } else {
        cur.text += (pendingSpace ? ' ' : '') + c;
        cur.x0 = Math.min(cur.x0, ch.x0);
        cur.x1 = Math.max(cur.x1, ch.x1);
        cur.size = Math.max(cur.size, ch.size);
        cur.bold += ch.flags & 1;
        cur.n += 1;
      }
      pendingSpace = false;
    }
    for (const p of parts) {
      out.push({
        text: p.text, x0: p.x0, x1: p.x1, y0, y1, baseline: p.baseline,
        size: Math.max(1, p.size), bold: p.bold * 2 > p.n, rotated: false, order: out.length,
      });
    }
  }
  return out;
}

interface Run {
  text: string;
  x0: number;
  x1: number;
  baseline: number;
  size: number;
  bold: number;
  n: number;
}

/** Vertical centre. */
export function midY(f: { y0: number; y1: number }): number {
  return (f.y0 + f.y1) / 2;
}

/** Visual rows: fragments clustered by vertical centre at 0.45 x the median height; rows top-down, cells left-right. */
export function visualRows(frags: Fragment[]): Fragment[][] {
  if (frags.length === 0) return [];
  const tol = 0.45 * Math.max(1, median(frags.map((f) => f.y1 - f.y0)));
  const sorted = [...frags].sort((a, b) => midY(a) - midY(b) || a.x0 - b.x0 || a.order - b.order);
  const rows: Fragment[][] = [];
  let row: Fragment[] = [sorted[0]];
  let last = midY(sorted[0]);
  for (let i = 1; i < sorted.length; i++) {
    const m = midY(sorted[i]);
    if (m - last > tol) {
      rows.push(row);
      row = [];
    }
    row.push(sorted[i]);
    last = m;
  }
  rows.push(row);
  return rows.map((r) => r.sort((a, b) => a.x0 - b.x0 || a.order - b.order));
}

// ---------------------------------------------------------------------------------------------------------------
// Classifier features (classifier.md §3)
// ---------------------------------------------------------------------------------------------------------------

/** A type alias (not an interface) so it is assignable to `Record<string, number>`. */
export type RegionFeatures = {
  nLines: number;
  chars: number;
  areaRatio: number;
  h: number;
  digitShare: number;
  bareNum: number;
  letter: number;
  nMarkers: number;
  markerColMax: number;
  markerRowMax: number;
  legend: number;
  pageRefs: number;
  spacedShare: number;
  dupShare: number;
  shortShare: number;
  longShare: number;
  leaders: number;
  medSize: number;
  maxSize: number;
  statSig: number;
  gridScore: number;
  gridCols: number;
  gridRows: number;
  maxCellsRow: number;
  multiRowShare: number;
  repeatHeader: number;
  arrowHeads: number;
};

export const BARE_NUM_RE = /^\d{1,3}[a-z]?$/;
export const LETTER_RE = /^[A-Z]$/;
const LEGEND_RE = /^(#\d{1,3}[a-z]?\s+\S|(\d{1,2}[a-z]?|[A-Z])\s*[.:)]\s*[A-Za-z])/;
const PAGE_REF_RE = /\(page \d+\)/gi;
const SPACED_RE = /^(\S )+\S$/;
const LEADERS_RE = /\.{6,}/;
const HEADER_WORDS = ['roll', 'name', 'type', 'level', 'skill', 'cost'];

/** Stat-block signature 0-4 (classifier.md §3): HP; INIT|MOVE; COM #|Seriously|Death save|REP|STATS; stat pairs or skill bases. */
export function statSignature(joined: string): number {
  let sig = 0;
  if (/\bHP\b/.test(joined)) sig++;
  if (/\b(INIT|MOVE)\b/.test(joined)) sig++;
  if (/COM #|\bSeriously\b|\bDeath save\b|\bREP\b|\bSTATS\b/i.test(joined)) sig++;
  if (/\bINT\b[\s\S]{0,12}\bREF\b|\bREF\b[\s\S]{0,12}\bDEX\b|\bBODY\b[\s\S]{0,12}\bEMP\b|skill bases/i.test(joined)) sig++;
  return sig;
}

/** Share of the fullest cluster of `values` at tolerance `tol` (values sorted, greedy). */
function maxClusterShare(values: number[], tol: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  let best = 1;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    while (s[i] - s[start] > tol) start++;
    best = Math.max(best, i - start + 1);
  }
  return best / s.length;
}

/**
 * gridScore (classifier.md §3): share of fragments that sit in a row of 2+ cells whose column (left, centre or right
 * edge clustered at 4 pt) is shared by 2+ such rows; best of the three edge keys. Also the grid's columns and rows.
 */
function gridMetrics(rows: Fragment[][], total: number): { gridScore: number; gridCols: number; gridRows: number } {
  const multi = rows.map((r, i) => ({ r, i })).filter(({ r }) => r.length >= 2);
  if (multi.length === 0 || total === 0) return { gridScore: 0, gridCols: 0, gridRows: 0 };
  const tol = pt(4);
  const keys: Array<(f: Fragment) => number> = [(f) => f.x0, (f) => (f.x0 + f.x1) / 2, (f) => f.x1];
  let best = { gridScore: 0, gridCols: 0, gridRows: 0 };
  for (const key of keys) {
    const items = multi.flatMap(({ r, i }) => r.map((f) => ({ x: key(f), row: i })));
    items.sort((a, b) => a.x - b.x || a.row - b.row);
    // Cluster edges, then keep clusters used by 2+ distinct rows.
    const clusters: Array<Array<{ x: number; row: number }>> = [];
    for (const it of items) {
      const c = clusters[clusters.length - 1];
      if (c && it.x - c[c.length - 1].x <= tol) c.push(it);
      else clusters.push([it]);
    }
    let inGrid = 0;
    const gridRowSet = new Set<number>();
    let cols = 0;
    for (const c of clusters) {
      const rowSet = new Set(c.map((it) => it.row));
      if (rowSet.size >= 2) {
        cols++;
        inGrid += c.length;
        for (const r of rowSet) gridRowSet.add(r);
      }
    }
    const score = inGrid / total;
    if (score > best.gridScore) best = { gridScore: score, gridCols: cols, gridRows: gridRowSet.size };
  }
  return best;
}

/** The features of one region's visible lines (after ownership, hidden-line removal and shadow dedup). */
export function computeFeatures(
  lines: TextLine[],
  regionBbox: [number, number, number, number],
  pageSize: [number, number],
): RegionFeatures {
  const texts = lines.map((l) => normText(l.text)).filter((t) => t !== '');
  const nLines = texts.length;
  const chars = texts.reduce((n, t) => n + inkOf(t).length, 0);
  const frags = buildFragments(lines);
  const rows = visualRows(frags.filter((f) => !f.rotated));
  const [l, t, r, b] = regionBbox;
  const pageArea = Math.max(1, pageSize[0] * pageSize[1]);
  const areaRatio = ((r - l) * (b - t)) / pageArea;
  const allInk = texts.join('');
  const digits = (allInk.match(/\d/g) ?? []).length;
  const ink = inkOf(allInk).length;
  const markerFrags = frags.filter((f) => BARE_NUM_RE.test(f.text) || LETTER_RE.test(f.text));
  const bareNum = nLines ? texts.filter((x) => BARE_NUM_RE.test(x)).length / nLines : 0;
  const letter = nLines ? texts.filter((x) => LETTER_RE.test(x)).length / nLines : 0;
  const counts = new Map<string, number>();
  for (const x of texts) counts.set(x, (counts.get(x) ?? 0) + 1);
  const dup = texts.filter((x) => (counts.get(x) ?? 0) > 1).length;
  const sizes = frags.map((f) => f.size);
  const joined = texts.join(' ');
  const lower = joined.toLowerCase();
  let repeatHeader = 0;
  for (const w of HEADER_WORDS) {
    const n = (lower.match(new RegExp(`\\b${w}\\b`, 'g')) ?? []).length;
    repeatHeader = Math.max(repeatHeader, n);
  }
  const grid = gridMetrics(rows, frags.filter((f) => !f.rotated).length);
  const multiRowFrags = rows.filter((row) => row.length >= 2).reduce((n, row) => n + row.length, 0);
  const nonRot = frags.filter((f) => !f.rotated).length;
  return {
    nLines,
    chars,
    areaRatio,
    h: (b - t) / UNITS_PER_PT,
    digitShare: ink ? digits / ink : 0,
    bareNum,
    letter,
    nMarkers: markerFrags.length,
    markerColMax: maxClusterShare(markerFrags.map((f) => (f.x0 + f.x1) / 2), pt(4)),
    markerRowMax: maxClusterShare(markerFrags.map((f) => midY(f)), pt(4)),
    legend: texts.filter((x) => LEGEND_RE.test(x)).length,
    pageRefs: (joined.match(PAGE_REF_RE) ?? []).length,
    spacedShare: nLines ? texts.filter((x) => SPACED_RE.test(x)).length / nLines : 0,
    dupShare: nLines ? dup / nLines : 0,
    shortShare: nLines ? texts.filter((x) => inkOf(x).length <= 2).length / nLines : 0,
    longShare: nLines ? texts.filter((x) => x.length >= 40).length / nLines : 0,
    leaders: texts.filter((x) => LEADERS_RE.test(x)).length,
    medSize: median(sizes) / UNITS_PER_PT,
    maxSize: (sizes.length ? Math.max(...sizes) : 0) / UNITS_PER_PT,
    statSig: statSignature(joined),
    gridScore: grid.gridScore,
    gridCols: grid.gridCols,
    gridRows: grid.gridRows,
    maxCellsRow: rows.reduce((m, row) => Math.max(m, row.length), 0),
    multiRowShare: nonRot ? multiRowFrags / nonRot : 0,
    repeatHeader,
    arrowHeads: (joined.match(/▶/g) ?? []).length,
  };
}
