// #336: label/region matching, confusion matrix with per-class precision/recall, per-book accuracy (plan Phase 1).
// Pure. The appendix §B.3 grep rule applies (no locale comparison, Intl, Date or random).
import { cmpStr } from '../features.js';
import type { ClassStats, Confusion, Located, MatchPair, MatchReport } from './types.js';

/** Max absolute edge difference of two boxes. */
function edgeDelta(a: Located, b: Located): number {
  return Math.max(...a.bbox.map((v, i) => Math.abs(v - b.bbox[i])));
}

/**
 * One-to-one matching (A7): pairs on the same page with max edge delta <= `tolTenths`, taken greedily by smallest
 * delta (ties by labelled id, then produced id). Unmatched ids are listed in ordinal order.
 */
export function matchRegions(labelled: Located[], produced: Located[], tolTenths: number): MatchReport {
  const byPage = new Map<number, Located[]>();
  for (const p of produced) {
    const list = byPage.get(p.page);
    if (list) list.push(p);
    else byPage.set(p.page, [p]);
  }
  const candidates: MatchPair[] = [];
  for (const l of labelled) {
    for (const p of byPage.get(l.page) ?? []) {
      const delta = edgeDelta(l, p);
      if (delta <= tolTenths) candidates.push({ labelled: l.id, produced: p.id, delta });
    }
  }
  candidates.sort((a, b) => a.delta - b.delta || cmpStr(a.labelled, b.labelled) || cmpStr(a.produced, b.produced));
  const usedL = new Set<string>();
  const usedP = new Set<string>();
  const pairs: MatchPair[] = [];
  for (const c of candidates) {
    if (usedL.has(c.labelled) || usedP.has(c.produced)) continue;
    usedL.add(c.labelled);
    usedP.add(c.produced);
    pairs.push(c);
  }
  pairs.sort((a, b) => cmpStr(a.labelled, b.labelled));
  return {
    pairs,
    unmatchedLabels: labelled.map((l) => l.id).filter((id) => !usedL.has(id)).sort(cmpStr),
    unmatchedRegions: produced.map((p) => p.id).filter((id) => !usedP.has(id)).sort(cmpStr),
  };
}

/** Confusion matrix, accuracy and per-class precision/recall (a class never predicted has precision 0). */
export function confusion(rows: Array<{ gold: string; pred: string }>): Confusion {
  const matrix: Record<string, Record<string, number>> = Object.create(null);
  const classSet = new Set<string>();
  let correct = 0;
  for (const { gold, pred } of rows) {
    classSet.add(gold);
    classSet.add(pred);
    const row = matrix[gold] ?? (matrix[gold] = Object.create(null) as Record<string, number>);
    row[pred] = (row[pred] ?? 0) + 1;
    if (gold === pred) correct++;
  }
  const classes = [...classSet].sort(cmpStr);
  const perClass: Record<string, ClassStats> = Object.create(null);
  for (const c of classes) {
    const tp = matrix[c]?.[c] ?? 0;
    let fp = 0;
    let fn = 0;
    for (const g of classes) if (g !== c) fp += matrix[g]?.[c] ?? 0;
    for (const p of classes) if (p !== c) fn += matrix[c]?.[p] ?? 0;
    perClass[c] = { tp, fp, fn, n: tp + fn, precision: tp / Math.max(tp + fp, 1), recall: tp / Math.max(tp + fn, 1) };
  }
  return { classes, matrix, n: rows.length, correct, accuracy: rows.length ? correct / rows.length : 0, perClass };
}

/** Correct and total rows per book. */
export function perBook(rows: Array<{ book: string; gold: string; pred: string }>): Record<string, { ok: number; n: number }> {
  const out: Record<string, { ok: number; n: number }> = {};
  for (const book of [...new Set(rows.map((r) => r.book))].sort(cmpStr)) out[book] = { ok: 0, n: 0 };
  for (const r of rows) {
    const b = out[r.book];
    b.n++;
    if (r.gold === r.pred) b.ok++;
  }
  return out;
}
