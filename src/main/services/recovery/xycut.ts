// #273 Phase 3: recursive XY-cut for composite regions (research reconstruct.md §3.7). Pure; counted against the
// region operation budget. The appendix §B.3 grep rule applies (no locale comparison, Intl, Date or random).
import { median, type Fragment } from './features.js';
import { tick, type OpsCounter } from './grid.js';

interface Gap {
  axis: 'x' | 'y';
  at: number;
  /** Gap divided by its threshold (larger is a cleaner cut). */
  score: number;
}

/** The widest gap in the projection of `frags` on one axis, if it reaches `min`. */
function widestGap(frags: Fragment[], axis: 'x' | 'y', min: number): Gap | null {
  const iv = frags
    .map((f) => (axis === 'x' ? [f.x0, f.x1] : [f.y0, f.y1]) as [number, number])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let reach = iv[0][1];
  let best: Gap | null = null;
  for (let i = 1; i < iv.length; i++) {
    const gap = iv[i][0] - reach;
    if (gap >= min && (!best || gap / min > best.score)) best = { axis, at: reach + gap / 2, score: gap / min };
    reach = Math.max(reach, iv[i][1]);
  }
  return best;
}

/** True when the two sides of an x cut share baselines for >= 50% of the smaller side (one table: never cut). */
function sharesBaselines(left: Fragment[], right: Fragment[], tol: number): boolean {
  const small = left.length <= right.length ? left : right;
  const other = small === left ? right : left;
  const bases = other.map((f) => f.baseline).sort((a, b) => a - b);
  let shared = 0;
  for (const f of small) {
    let lo = 0;
    let hi = bases.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (bases[mid] < f.baseline - tol) lo = mid + 1;
      else hi = mid;
    }
    if (lo < bases.length && bases[lo] <= f.baseline + tol) shared++;
  }
  return shared >= 0.5 * small.length;
}

/**
 * Splits `frags` recursively on the cleanest gap (x gap >= 1.5 x size, y gap >= 1.8 x size), never in x between
 * sides that share baselines. Returns the blocks in cut order (top before bottom, left before right).
 */
export function xyCut(frags: Fragment[], ops: OpsCounter, depth = 0): Fragment[][] {
  tick(ops, frags.length);
  if (frags.length < 2 || depth > 32) return [frags];
  const size = Math.max(1, median(frags.map((f) => f.size)));
  const candidates: Gap[] = [];
  const gx = widestGap(frags, 'x', 1.5 * size);
  if (gx) {
    const left = frags.filter((f) => (f.x0 + f.x1) / 2 < gx.at);
    const right = frags.filter((f) => (f.x0 + f.x1) / 2 >= gx.at);
    if (left.length > 0 && right.length > 0 && !sharesBaselines(left, right, 0.2 * size)) candidates.push(gx);
  }
  const gy = widestGap(frags, 'y', 1.8 * size);
  if (gy) candidates.push(gy);
  if (candidates.length === 0) return [frags];
  candidates.sort((a, b) => b.score - a.score || (a.axis === 'y' ? -1 : 1));
  const cut = candidates[0];
  const centre = (f: Fragment): number => (cut.axis === 'x' ? (f.x0 + f.x1) / 2 : (f.y0 + f.y1) / 2);
  const a = frags.filter((f) => centre(f) < cut.at);
  const b = frags.filter((f) => centre(f) >= cut.at);
  if (a.length === 0 || b.length === 0) return [frags];
  return [...xyCut(a, ops, depth + 1), ...xyCut(b, ops, depth + 1)];
}
