// #50 (plan .omc/02_plans/resolved/issue-50.md Phase 1, assumption A5): a map's title, labels and markers, derived
// in the parent from a region's stored `lines_json` (`EncodedLine[]`, recovery/types.ts). Pure and bounded: never
// throws, every list and string is capped so the `document_maps` CHECKs never fire.
import { BARE_NUM_RE, LETTER_RE } from '../recovery/features.js';
import { legendForMarkers, type LegendBudget, type LegendMarker } from './mapLegend.js';
import type { MapMarker } from '../../../shared/types/maps.js';
import { cleanAndCap } from '../../../shared/utils/mapMarkers.js';

export type { MapMarker };

export const MAP_TITLE_MAX_CHARS = 200;
export const MAP_MAX_LABELS = 200;
export const MAP_LABEL_MAX_CHARS = 120;
export const MAP_MAX_MARKERS = 500;
export const MAP_MARKER_LABEL_MAX_CHARS = 16;
/** `labels_json` / `markers_json` stay strictly below this (the `length(...) < 65536` CHECKs). */
const MAP_JSON_MAX_LENGTH = 65536;
const MIN_TITLE_LETTERS = 3;

export interface MapMeta {
  title: string;
  labels: string[];
  markers: MapMarker[];
}

interface VisibleLine {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** First `n` code points (SQLite `length()` counts characters, so a cut never splits a surrogate pair). */
function clip(s: string, n: number): string {
  const cps = Array.from(s);
  return cps.length <= n ? s : cps.slice(0, n).join('');
}

function fraction(v: number, lo: number, hi: number): number {
  const span = hi - lo;
  if (!(span > 0)) return 0;
  const f = Math.min(1, Math.max(0, (v - lo) / span));
  return Math.round(f * 10000) / 10000;
}

/** Drops trailing entries until `JSON.stringify(list).length < MAP_JSON_MAX_LENGTH`. */
export function fitJson<T>(list: T[]): T[] {
  let n = list.length;
  while (n > 0 && JSON.stringify(list.slice(0, n)).length >= MAP_JSON_MAX_LENGTH) n--;
  return n === list.length ? list : list.slice(0, n);
}

function visibleLines(linesJson: string | null): VisibleLine[] {
  if (linesJson === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(linesJson);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: VisibleLine[] = [];
  for (const l of parsed as unknown[]) {
    if (!Array.isArray(l) || l.length < 8) continue;
    const [, , hidden, x0, y0, x1, y1, text] = l as unknown[];
    if (hidden !== 0) continue; // hidden lines (any non-zero hiddenCode) never reach title, labels or markers
    if (typeof text !== 'string') continue;
    if (![x0, y0, x1, y1].every((n) => typeof n === 'number' && Number.isFinite(n))) continue;
    // Icon fonts put their glyphs in the Private Use Areas (NC2045 station labels start with U+F075): they carry no
    // text, so drop them before trimming.
    const trimmed = text.replace(PRIVATE_USE_RE, '').trim();
    if (trimmed === '') continue;
    out.push({ text: trimmed, x0: x0 as number, y0: y0 as number, x1: x1 as number, y1: y1 as number });
  }
  return out;
}

/** BMP Private Use Area and Supplementary Private Use Areas A and B. */
const PRIVATE_USE_RE = /[\u{E000}-\u{F8FF}\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/gu;

/**
 * Title, labels and markers of one map region. `bbox` is the region's `[l, t, r, b]` (tenths of a point, top-left
 * origin, the same frame as the line boxes). Malformed input yields `{ title: 'Map, PDF p.N', labels: [], markers: [] }`.
 * `budget` is the map pass's shared legend clean budget (#437; a fresh one when omitted).
 */
export function deriveMapMeta(
  linesJson: string | null, page: number, bbox: readonly [number, number, number, number], budget?: LegendBudget,
): MapMeta {
  const fallback = `Map, PDF p.${page}`;
  try {
    const [l, t, r, b] = bbox;
    const markers: MapMarker[] = [];
    // #339: marker centres (line frame) and the non-marker lines, for the legend join after the loop.
    const centres: LegendMarker[] = [];
    const textLines: VisibleLine[] = [];
    let titleLine: VisibleLine | null = null;
    const labels: string[] = [];
    const seen = new Set<string>();
    let title: string | null = null;
    let titleHeight = -Infinity;
    for (const line of visibleLines(linesJson)) {
      if (BARE_NUM_RE.test(line.text) || LETTER_RE.test(line.text)) {
        if (markers.length < MAP_MAX_MARKERS) {
          centres.push({ label: line.text, cx: (line.x0 + line.x1) / 2, cy: (line.y0 + line.y1) / 2 });
          markers.push({
            label: clip(line.text, MAP_MARKER_LABEL_MAX_CHARS),
            x: fraction((line.x0 + line.x1) / 2, l, r),
            y: fraction((line.y0 + line.y1) / 2, t, b),
          });
        }
        continue;
      }
      textLines.push(line);
      const height = line.y1 - line.y0;
      if (height > titleHeight && (line.text.match(/\p{L}/gu) ?? []).length >= MIN_TITLE_LETTERS) {
        title = line.text;
        titleLine = line;
        titleHeight = height;
      }
      const label = clip(line.text, MAP_LABEL_MAX_CHARS);
      if (labels.length < MAP_MAX_LABELS && !seen.has(label)) {
        seen.add(label);
        labels.push(label);
      }
    }
    // #430/#431: write side through the shared cleaner (a NUL-led title failed the CHECK); NFKC can lengthen, so
    // clean first, then cap.
    const clipped = title === null ? '' : cleanAndCap(title, MAP_TITLE_MAX_CHARS);
    // #339: a legend failure keeps the plain markers (never the empty fallback). Maps with no `#n` line are unchanged.
    let withLegend = markers;
    try {
      const legend = legendForMarkers(textLines, centres, bbox, titleLine, budget);
      if (legend.size > 0) withLegend = markers.map((m, i) => { const f = legend.get(i); return f ? { ...m, ...f } : m; });
    } catch {
      withLegend = markers;
    }
    return { title: clipped === '' ? fallback : clipped, labels: fitJson(labels), markers: fitJson(withLegend) };
  } catch {
    return { title: fallback, labels: [], markers: [] };
  }
}
