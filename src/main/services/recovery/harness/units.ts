// #336: research points -> production tenths, and research lines -> production `TextLine`s with synthetic glyphs
// (plan assumption A2). Pure. The appendix §B.3 grep rule applies (no locale comparison, Intl, Date or random).
import { UNITS_PER_PT } from '../features.js';
import type { Bbox, CharRun, TextLine } from '../types.js';
import type { ResearchLine } from './types.js';

/** Points -> integer tenths (`Math.round(points * UNITS_PER_PT)`). */
export function toTenths(points: number): number {
  return Math.round(points * UNITS_PER_PT);
}

/** A research `{x0,x1,y0,y1}` box in points (top-left origin) -> `[l, t, r, b]` in tenths. */
export function researchBboxToTenths(b: { x0: number; x1: number; y0: number; y1: number }): Bbox {
  return [toTenths(b.x0), toTenths(b.y0), toTenths(b.x1), toTenths(b.y1)];
}

/** A research region's page size `{W, H}` in points -> `[width, height]` in tenths (A2: keeps `areaRatio`). */
export function researchPageSize(r: { W: number; H: number }): [number, number] {
  return [toTenths(r.W), toTenths(r.H)];
}

/**
 * A research line -> `TextLine` (A2). One `CharRun` per character, spaces included (so `buildFragments` keeps word
 * breaks); run k of n spans `x0 + round(k*(x1-x0)/n)` to the start of run k+1. `size` is the font size in tenths,
 * `baseline` the box bottom, bold from `weight === 'bold'`; `dir` 0 for `wmode` 0 (or absent) else 1; `hidden` 0.
 */
export function researchLineToTextLine(l: ResearchLine, seq: number): TextLine {
  const bbox: Bbox = [toTenths(l.x), toTenths(l.y), toTenths(l.x + l.w), toTenths(l.y + l.h)];
  const [x0, , x1, y1] = bbox;
  const glyphs = [...l.t];
  const n = glyphs.length;
  const size = toTenths(l.size);
  const flags = l.weight === 'bold' ? 1 : 0;
  const edge = (k: number): number => x0 + Math.round((k * (x1 - x0)) / n);
  const chars: CharRun[] = glyphs.map((c, k) => ({ c, x0: edge(k), x1: edge(k + 1), baseline: y1, size, flags }));
  return {
    seq,
    dir: (l.wmode ?? 0) === 0 ? 0 : 1,
    hidden: 0,
    bbox,
    text: l.t,
    chars: n > 0 ? chars : null,
  };
}
