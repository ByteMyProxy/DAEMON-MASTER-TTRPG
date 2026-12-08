// #339 (plan .omc/02_plans/resolved/issue-339.md Phase 1, A3-A8): legend data per marker, from the `#<n> <name>
// (page <p>)` lines inside the same map region. Pure, never throws, and every loop is bounded by the caps below, so a
// hostile `lines_json` costs linear work on the main thread (CWE-1333).
import {
  MAP_LEGEND_NAME_MAX, MAP_MAX_LEGEND, MAP_NEAR_MAX, cleanAndCap, cleanMapText, type MapArea,
} from '../../../shared/utils/mapMarkers.js';

/** A visible line in the region frame (tenths of a point, top-left origin). */
export interface LegendLine {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A marker centre in the same frame as the lines. */
export interface LegendMarker {
  label: string;
  cx: number;
  cy: number;
}

export interface LegendFields {
  name: string;
  ref_page?: number;
  near?: string;
  area?: MapArea;
}

export interface LegendEntry {
  number: string;
  name: string;
  ref_page?: number;
}

/** A3 step 3: a longer cleaned line is not a legend line. */
const LEGEND_LINE_MAX = 120;
/**
 * #339 security run-1 hardening: `cleanMapText` (NFKC) can expand a character 18x (U+FDFA), and the raw line can be
 * 2000 chars, so a raw line longer than this many UTF-16 units is rejected before it is cleaned. Generous: a real
 * legend line is at most `LEGEND_LINE_MAX` code points after cleaning.
 */
export const RAW_LINE_FACTOR = 4;
/** A3: entries collected before the join (2 x MAP_MAX_LEGEND). */
const MAX_ENTRIES = 2 * MAP_MAX_LEGEND;
/** A4: page-ref lines collected before the join. */
const MAX_REF_LINES = 300;
/** A7: near candidates considered, in line order. */
const MAX_NEAR_CANDIDATES = 200;
/**
 * #339 security run-2 hardening: per-region budget of raw UTF-16 units handed to `cleanMapText` (NFKC), charged for
 * accepted and rejected lines alike, so near-limit lines cannot repeat the clean thousands of times per region.
 * A real legend region cleans a few hundred short lines.
 */
export const MAX_CLEAN_UNITS_PER_REGION = 64 * 1024;
/**
 * #437: one budget of raw units for a whole map pass (up to `MAX_MAPS_PER_BOOK` regions), shared through
 * `createLegendBudget()`; both this and the per-region budget are charged, and each line is charged once.
 */
export const MAX_CLEAN_UNITS_PER_PASS = 16 * MAX_CLEAN_UNITS_PER_REGION;

/** #437: the clean budget of one map pass; `pass` counts down. */
export interface LegendBudget {
  pass: number;
}

/** A fresh pass budget (one per `runMapPass`; the default of a single `legendForMarkers` call). */
export function createLegendBudget(): LegendBudget {
  return { pass: MAX_CLEAN_UNITS_PER_PASS };
}
const MAX_NEAR_WORDS = 5;
const MIN_NEAR_LETTERS = 3;
/** A4: a wrapped ref sits at most this many entry line heights below the entry. */
const WRAP_GAP_FACTOR = 1.5;
/** A6: an axis whose marker span is below this share of the region is degenerate. */
const DEGENERATE_SHARE = 0.05;
/** A7: T = NEAR_FACTOR x max(diag(E), NEAR_REGION_SHARE x diag(region)). */
const NEAR_FACTOR = 0.2;
const NEAR_REGION_SHARE = 0.25;

const LEGEND_GATE_RE = /^\s{0,8}#\d/;
const LEGEND_RE = /^#(\d{1,3}[a-z]?) (.+)$/i;
const PAGE_SUFFIX_RE = /^\(page (\d{1,4})\)$/i;
const PAGE_SUFFIX_MAX = 12;
const LETTER_RE = /\p{L}/gu;

function codePointLength(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

/** A3 step 5: a trailing `(page N)` (N 1..9999) found with `lastIndexOf`, never a backtracking regex over the line. */
function splitPageSuffix(rest: string): { lead: string; ref_page?: number } {
  const open = rest.lastIndexOf('(');
  if (open < 0 || rest.length - open > PAGE_SUFFIX_MAX) return { lead: rest };
  const m = PAGE_SUFFIX_RE.exec(rest.slice(open));
  if (!m) return { lead: rest };
  const page = Number(m[1]);
  if (!(page >= 1 && page <= 9999)) return { lead: rest };
  return { lead: rest.slice(0, open).trim(), ref_page: page };
}

/** A3: one legend line, or null (fast on the gate). The number is folded to lowercase. */
export function parseLegendLine(text: string): LegendEntry | null {
  if (!LEGEND_GATE_RE.test(text)) return null;
  if (text.length > RAW_LINE_FACTOR * LEGEND_LINE_MAX) return null;
  return legendFromCleaned(cleanMapText(text));
}

/** `parseLegendLine` after the gate and raw checks, on the already cleaned text. */
function legendFromCleaned(cleaned: string): LegendEntry | null {
  if (cleaned.length > 2 * LEGEND_LINE_MAX || codePointLength(cleaned) > LEGEND_LINE_MAX) return null;
  const m = LEGEND_RE.exec(cleaned);
  if (!m) return null;
  const { lead, ref_page: refPage } = splitPageSuffix(m[2]);
  const name = cleanAndCap(lead, MAP_LEGEND_NAME_MAX);
  if (name === '') return null;
  return refPage === undefined ? { number: m[1].toLowerCase(), name } : { number: m[1].toLowerCase(), name, ref_page: refPage };
}

/** A4: a line with no leading `#` that ends with a valid `(page N)`; `lead` is the cleaned text before it. */
export function parsePageRef(text: string): { lead: string; ref_page: number } | null {
  if (text.lastIndexOf('(') < 0) return null;
  if (text.length > RAW_LINE_FACTOR * LEGEND_LINE_MAX) return null;
  return pageRefFromCleaned(cleanMapText(text));
}

/** `parsePageRef` after the `(` and raw checks, on the already cleaned text. */
function pageRefFromCleaned(cleaned: string): { lead: string; ref_page: number } | null {
  if (cleaned.startsWith('#')) return null;
  if (cleaned.length > 2 * LEGEND_LINE_MAX || codePointLength(cleaned) > LEGEND_LINE_MAX) return null;
  const { lead, ref_page: refPage } = splitPageSuffix(cleaned);
  return refPage === undefined ? null : { lead, ref_page: refPage };
}

interface CollectedEntry extends LegendEntry {
  line: LegendLine;
}

interface RefLine {
  line: LegendLine;
  lead: string;
  ref_page: number;
}

/**
 * A4: attaches each page-ref line (in line order) to the closest entry above it with no page ref yet, horizontal
 * overlap and a gap of at most 1.5 x the entry's line height. Ties: smaller gap, then earlier entry. Returns the
 * consumed lines. Mutates `entries` (name, ref_page). Inputs are pre-capped (200 x 300).
 */
export function joinWrappedRefs(entries: CollectedEntry[], refs: readonly RefLine[]): Set<LegendLine> {
  const used = new Set<LegendLine>();
  for (const ref of refs) {
    let best = -1;
    let bestGap = Infinity;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e.ref_page !== undefined) continue;
      const height = e.line.y1 - e.line.y0;
      if (!(height > 0) || !(e.line.y0 < ref.line.y0)) continue;
      const gap = ref.line.y0 - e.line.y1;
      if (gap > WRAP_GAP_FACTOR * height) continue;
      if (ref.line.x1 < e.line.x0 || ref.line.x0 > e.line.x1) continue;
      if (gap < bestGap) {
        best = i;
        bestGap = gap;
      }
    }
    if (best < 0) continue;
    const e = entries[best];
    e.ref_page = ref.ref_page;
    if (ref.lead !== '') e.name = cleanAndCap(`${e.name} ${ref.lead}`, MAP_LEGEND_NAME_MAX);
    used.add(ref.line);
  }
  return used;
}

export interface MarkerExtent {
  minX: number;
  minY: number;
  spanX: number;
  spanY: number;
  degX: boolean;
  degY: boolean;
}

/** A6: the extent of the marker centres; an axis is degenerate with < 2 markers or a span < 5% of the region's. */
export function markerExtent(markers: readonly LegendMarker[], bbox: readonly [number, number, number, number]): MarkerExtent {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const m of markers) {
    if (m.cx < minX) minX = m.cx;
    if (m.cy < minY) minY = m.cy;
    if (m.cx > maxX) maxX = m.cx;
    if (m.cy > maxY) maxY = m.cy;
  }
  if (markers.length < 2) return { minX: 0, minY: 0, spanX: 0, spanY: 0, degX: true, degY: true };
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const width = bbox[2] - bbox[0];
  const height = bbox[3] - bbox[1];
  return {
    minX, minY, spanX, spanY,
    degX: !(spanX > 0) || spanX < DEGENERATE_SHARE * width,
    degY: !(spanY > 0) || spanY < DEGENERATE_SHARE * height,
  };
}

/** A8: thirds per axis; `null` is a degenerate axis. Both null -> no area. */
export function mapArea(nx: number | null, ny: number | null): MapArea | undefined {
  const col = nx === null ? null : nx < 1 / 3 ? 'left' : nx > 2 / 3 ? 'right' : 'centre';
  const row = ny === null ? null : ny < 1 / 3 ? 'top' : ny > 2 / 3 ? 'bottom' : 'middle';
  if (col === null && row === null) return undefined;
  if (row === null || row === 'middle') return col ?? 'centre';
  if (col === null || col === 'centre') return row;
  return `${row} ${col}`;
}

function distanceToBox(cx: number, cy: number, l: LegendLine): number {
  const dx = Math.max(l.x0 - cx, 0, cx - l.x1);
  const dy = Math.max(l.y0 - cy, 0, cy - l.y1);
  return Math.hypot(dx, dy);
}

interface NearCandidate {
  line: LegendLine;
  text: string;
}

/** A7: the nearest candidate within `threshold` of the point (inside a box = 0); ties: earlier line. */
export function nearestLabel(cx: number, cy: number, candidates: readonly NearCandidate[], threshold: number): string | undefined {
  let best: string | undefined;
  let bestDist = Infinity;
  for (const c of candidates) {
    const d = distanceToBox(cx, cy, c.line);
    if (d <= threshold && d < bestDist) {
      best = c.text;
      bestDist = d;
    }
  }
  return best;
}

/** A7 near-candidate rules on the cleaned text; the caller has already rejected a raw line over `RAW_LINE_FACTOR * MAP_NEAR_MAX`. */
function nearFromCleaned(cleaned: string): string | null {
  if (cleaned === '' || codePointLength(cleaned) > MAP_NEAR_MAX) return null;
  if (cleaned.split(' ').length > MAX_NEAR_WORDS) return null;
  if ((cleaned.match(LETTER_RE) ?? []).length < MIN_NEAR_LETTERS) return null;
  return cleaned;
}

/**
 * Legend fields per marker index. `lines` are the region's visible non-marker lines in line order, `markers` every
 * marker `deriveMapMeta` kept (centres in the line frame), `titleLine` the title line by identity. `budget` is the
 * map pass's shared clean budget (#437; a fresh one by default).
 */
export function legendForMarkers(
  lines: readonly LegendLine[],
  markers: readonly LegendMarker[],
  bbox: readonly [number, number, number, number],
  titleLine: LegendLine | null,
  budget: LegendBudget = createLegendBudget(),
): Map<number, LegendFields> {
  const out = new Map<number, LegendFields>();
  const entries: CollectedEntry[] = [];
  const refs: RefLine[] = [];
  const entryLines = new Set<LegendLine>();
  let cleanBudget = MAX_CLEAN_UNITS_PER_REGION;
  // #437: each line is cleaned (and charged to the region and pass budgets) at most once; later uses read the cache.
  const cleaned = new Map<LegendLine, string>();
  /** The cleaned text of `line`, charging its raw length on the first clean only; null when a budget is spent. */
  const clean = (line: LegendLine): string | null => {
    const hit = cleaned.get(line);
    if (hit !== undefined) return hit;
    const cost = line.text.length;
    if (cost > cleanBudget || cost > budget.pass) return null;
    cleanBudget -= cost;
    budget.pass -= cost;
    const c = cleanMapText(line.text);
    cleaned.set(line, c);
    return c;
  };
  for (const line of lines) {
    const t = line.text;
    const wantEntry = entries.length < MAX_ENTRIES && LEGEND_GATE_RE.test(t);
    const wantRef = refs.length < MAX_REF_LINES && t.lastIndexOf('(') >= 0;
    // a raw line past the raw limit is rejected uncleaned by both parsers
    if ((!wantEntry && !wantRef) || t.length > RAW_LINE_FACTOR * LEGEND_LINE_MAX) continue;
    const c = clean(line);
    if (c === null) break;
    if (wantEntry) {
      const e = legendFromCleaned(c);
      if (e) {
        entries.push({ ...e, line });
        entryLines.add(line);
        continue;
      }
    }
    if (wantRef) {
      const r = pageRefFromCleaned(c);
      if (r) refs.push({ line, ...r });
    }
  }
  if (entries.length === 0) return out;
  const usedRefs = joinWrappedRefs(entries, refs);

  // A5: one marker per label; a repeated or missing label leaves the entry unlinked; first entry wins per number.
  const byLabel = new Map<string, number>();
  markers.forEach((m, i) => byLabel.set(m.label, byLabel.has(m.label) ? -1 : i));
  const linked = new Map<number, CollectedEntry>();
  const seenNumbers = new Set<string>();
  for (const e of entries) {
    if (seenNumbers.has(e.number)) continue;
    seenNumbers.add(e.number);
    const idx = byLabel.get(e.number);
    if (idx !== undefined && idx >= 0) linked.set(idx, e);
  }
  if (linked.size === 0) return out;

  // A6/A7: marker-centre extent and the near threshold.
  const extent = markerExtent(markers, bbox);
  const diagE = Math.hypot(extent.spanX, extent.spanY);
  const diagRegion = Math.hypot(bbox[2] - bbox[0], bbox[3] - bbox[1]);
  const threshold = NEAR_FACTOR * Math.max(diagE, NEAR_REGION_SHARE * diagRegion);

  // Union bbox of the legend lines (entries and the wrapped refs they took).
  let ux0 = Infinity;
  let uy0 = Infinity;
  let ux1 = -Infinity;
  let uy1 = -Infinity;
  for (const l of [...entryLines, ...usedRefs]) {
    ux0 = Math.min(ux0, l.x0);
    uy0 = Math.min(uy0, l.y0);
    ux1 = Math.max(ux1, l.x1);
    uy1 = Math.max(uy1, l.y1);
  }
  const candidates: NearCandidate[] = [];
  for (const line of lines) {
    if (candidates.length >= MAX_NEAR_CANDIDATES) break;
    if (line === titleLine || entryLines.has(line) || usedRefs.has(line)) continue;
    const cx = (line.x0 + line.x1) / 2;
    const cy = (line.y0 + line.y1) / 2;
    if (cx >= ux0 && cx <= ux1 && cy >= uy0 && cy <= uy1) continue;
    // the raw-length rejection comes before the cache: a long line the legend pass cleaned is still never near
    if (line.text.length > RAW_LINE_FACTOR * MAP_NEAR_MAX) continue;
    const c = clean(line);
    if (c === null) break;
    const text = nearFromCleaned(c);
    if (text !== null) candidates.push({ line, text });
  }

  const indices = [...linked.keys()].sort((a, b) => a - b).slice(0, MAP_MAX_LEGEND);
  for (const i of indices) {
    const e = linked.get(i)!;
    const m = markers[i];
    const fields: LegendFields = { name: e.name };
    if (e.ref_page !== undefined) fields.ref_page = e.ref_page;
    const near = nearestLabel(m.cx, m.cy, candidates, threshold);
    if (near !== undefined) fields.near = near;
    const area = mapArea(
      extent.degX ? null : (m.cx - extent.minX) / extent.spanX,
      extent.degY ? null : (m.cy - extent.minY) / extent.spanY,
    );
    if (area !== undefined) fields.area = area;
    out.set(i, fields);
  }
  return out;
}
