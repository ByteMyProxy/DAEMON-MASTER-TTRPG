// #273 Phase 3: the class-independent line pre-steps of compose (plan Phase 3 steps 1, 3, 4; research
// classifier.md §3 pre-steps 1, 3, 4): line ownership, hidden-line removal, position-aware shadow dedup, and the
// overlay (different text drawn at one spot) detector. Pure. The appendix §B.3 grep rule applies.
import { compareLines, normText, pt } from './features.js';
import { tick, type OpsCounter } from './grid.js';
import type { Bbox, RegionRecord, TextLine } from './types.js';

function area(b: Bbox): number {
  return Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
}

function contains(b: Bbox, x: number, y: number): boolean {
  return x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];
}

function sameLine(a: TextLine, b: TextLine): boolean {
  const tol = pt(1);
  return a.text === b.text &&
    Math.abs(a.bbox[0] - b.bbox[0]) <= tol && Math.abs(a.bbox[1] - b.bbox[1]) <= tol &&
    Math.abs(a.bbox[2] - b.bbox[2]) <= tol && Math.abs(a.bbox[3] - b.bbox[3]) <= tol;
}

/**
 * Step 1, ownership: a line belongs to the smallest region on its page that contains its centre. A line is removed
 * from a region only when a smaller region (ties: earlier in canonical order) contains its centre and holds the same
 * line, so no text is ever lost. `regions` must be in canonical order; returns the kept lines per region index.
 */
export function ownLines(regions: RegionRecord[], lines: TextLine[][]): TextLine[][] {
  const byPage = new Map<number, number[]>();
  regions.forEach((r, i) => {
    const list = byPage.get(r.page);
    if (list) list.push(i);
    else byPage.set(r.page, [i]);
  });
  const byText = lines.map((ls) => {
    const m = new Map<string, TextLine[]>();
    for (const l of ls) {
      const list = m.get(l.text);
      if (list) list.push(l);
      else m.set(l.text, [l]);
    }
    return m;
  });
  return regions.map((r, i) => {
    const others = (byPage.get(r.page) ?? []).filter((j) => {
      if (j === i) return false;
      const a = area(regions[j].bbox);
      const mine = area(r.bbox);
      return a < mine || (a === mine && j < i);
    });
    if (others.length === 0) return lines[i];
    return lines[i].filter((line) => {
      const cx = (line.bbox[0] + line.bbox[2]) / 2;
      const cy = (line.bbox[1] + line.bbox[3]) / 2;
      return !others.some((j) => contains(regions[j].bbox, cx, cy) && (byText[j].get(line.text) ?? []).some((o) => sameLine(o, line)));
    });
  });
}

/** Step 3: hidden lines (any non-zero code) are not rendered. */
export function visibleLines(lines: TextLine[]): TextLine[] {
  return lines.filter((l) => l.hidden === 0);
}

/** Overlap of two boxes as a share of the smaller one (degenerate boxes count as 1 unit thick). */
function overlapShare(a: Bbox, b: Bbox): number {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w < 0 || h < 0) return 0;
  const aa = Math.max(1, a[2] - a[0]) * Math.max(1, a[3] - a[1]);
  const bb = Math.max(1, b[2] - b[0]) * Math.max(1, b[3] - b[1]);
  return (Math.max(1, w) * Math.max(1, h)) / Math.min(aa, bb);
}

/** Pairs of lines whose boxes overlap, found by a sweep over y (lines in canonical order). */
function overlappingPairs(lines: TextLine[], ops: OpsCounter, visit: (a: TextLine, b: TextLine) => void): void {
  const idx = lines.map((_, i) => i).sort((a, b) => lines[a].bbox[1] - lines[b].bbox[1] || a - b);
  for (let p = 0; p < idx.length; p++) {
    const a = lines[idx[p]];
    for (let q = p + 1; q < idx.length; q++) {
      const b = lines[idx[q]];
      tick(ops);
      if (b.bbox[1] > a.bbox[3]) break;
      if (idx[p] < idx[q]) visit(a, b);
      else visit(b, a);
    }
  }
}

/**
 * Step 4, shadow dedup: a line whose normalised text equals an earlier line it overlaps by >= 50% is dropped.
 * Never by text alone (the same word at several places is kept).
 */
export function dedupShadows(lines: TextLine[], ops: OpsCounter): TextLine[] {
  const sorted = [...lines].sort(compareLines);
  const drop = new Set<TextLine>();
  overlappingPairs(sorted, ops, (first, later) => {
    if (drop.has(first) || drop.has(later)) return;
    if (normText(first.text) === normText(later.text) && overlapShare(first.bbox, later.bbox) >= 0.5) drop.add(later);
  });
  return sorted.filter((l) => !drop.has(l));
}

/**
 * Overlay detector (classifier.md pre-step 3): >= 2 overlapping (>= 60%) pairs with different text and >= 3 with
 * the same text means two layers drawn at one spot; a stat block is then not laid out as one.
 */
export function hasOverlayConflict(lines: TextLine[], ops: OpsCounter): boolean {
  let different = 0;
  let same = 0;
  overlappingPairs([...lines].sort(compareLines), ops, (a, b) => {
    if (overlapShare(a.bbox, b.bbox) < 0.6) return;
    if (normText(a.text) === normText(b.text)) same++;
    else different++;
  });
  return different >= 2 && same >= 3;
}
