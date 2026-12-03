// #336 Phase 3: research-set import and the harness `regions.jsonl` format. Research rows (points) become
// `HarnessRegion`s (tenths, synthetic glyphs, A2) with production-style region ids:
// `regionId(sha256('harness:research:<book>'), page, bbox, ordinal)`, the ordinal counting identical 0.5 pt-rounded
// bboxes per page in file order (the production rule). Every parse error is fixed text with a line number.
// The appendix §B.3 grep rule applies (no locale comparison, Intl, Date or random).
import { createHash } from 'crypto';
import { regionId, roundHalf } from '../codec.js';
import { cmpStr } from '../features.js';
import type { Bbox, CharRun, Placement, RegionErrorCode, TextLine } from '../types.js';
import { mergeGoldLabel, parseJsonlObjects } from './labels.js';
import { isRegionId } from './paths.js';
import type { FineClass, GoldLabel, HarnessRegion, ResearchLine } from './types.js';
import { researchBboxToTenths, researchLineToTextLine, researchPageSize } from './units.js';

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const int = (v: unknown, min = 0): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min;

/** The pseudo PDF sha of a research book (keys its region ids). */
export function researchBookSha(book: string): string {
  return createHash('sha256').update(`harness:research:${book}`).digest('hex');
}

interface ResearchRow {
  id: string;
  page: number;
  W: number;
  H: number;
  bbox: { x0: number; x1: number; y0: number; y1: number };
  lines: ResearchLine[];
}

function researchLine(v: unknown): ResearchLine | null {
  if (typeof v !== 'object' || v === null) return null;
  const l = v as Record<string, unknown>;
  if (!num(l.x) || !num(l.y) || !num(l.w) || !num(l.h) || !num(l.size) || typeof l.t !== 'string') return null;
  if (l.weight !== undefined && typeof l.weight !== 'string') return null;
  if (l.wmode !== undefined && !num(l.wmode)) return null;
  return { x: l.x, y: l.y, w: l.w, h: l.h, t: l.t, size: l.size, weight: l.weight as string | undefined, wmode: l.wmode as number | undefined };
}

export interface ResearchImport {
  regions: HarnessRegion[];
  /** Research id -> region key. */
  idMap: Map<string, string>;
}

/** Parses one research `regions-<book>.jsonl` into harness regions. */
export function importResearchRegions(text: string, book: string): ResearchImport {
  const rows: ResearchRow[] = [];
  for (const { line, row } of parseJsonlObjects(text, 'regions')) {
    const b = row.bbox as Record<string, unknown> | undefined;
    const lines = Array.isArray(row.lines) ? row.lines.map(researchLine) : null;
    if (typeof row.id !== 'string' || !int(row.page, 1) || !num(row.W) || !num(row.H) || typeof b !== 'object' || b === null ||
        !num(b.x0) || !num(b.x1) || !num(b.y0) || !num(b.y1) || lines === null || lines.some((l) => l === null)) {
      throw new Error(`harness: regions line ${line}: invalid research region`);
    }
    rows.push({ id: row.id, page: row.page, W: row.W, H: row.H, bbox: { x0: b.x0, x1: b.x1, y0: b.y0, y1: b.y1 }, lines: lines as ResearchLine[] });
  }
  // seq: a page-level index over the unique (x, y, text) line keys, in y, x, text order.
  const seqs = new Map<number, Map<string, number>>();
  const keyOf = (l: ResearchLine): string => JSON.stringify([l.x, l.y, l.t]);
  for (const page of new Set(rows.map((r) => r.page))) {
    const uniq = new Map<string, ResearchLine>();
    for (const r of rows) if (r.page === page) for (const l of r.lines) uniq.set(keyOf(l), l);
    const sorted = [...uniq.entries()].sort(([, a], [, b]) => a.y - b.y || a.x - b.x || cmpStr(a.t, b.t));
    seqs.set(page, new Map(sorted.map(([k], i) => [k, i])));
  }
  const sha = researchBookSha(book);
  const ordinals = new Map<string, number>();
  const idMap = new Map<string, string>();
  const regions: HarnessRegion[] = rows.map((r, i) => {
    const pts: Bbox = [r.bbox.x0, r.bbox.y0, r.bbox.x1, r.bbox.y1];
    const okey = JSON.stringify([r.page, ...pts.map(roundHalf)]);
    const ordinal = ordinals.get(okey) ?? 0;
    ordinals.set(okey, ordinal + 1);
    let key: string;
    try {
      key = regionId(sha, r.page, pts, ordinal);
    } catch {
      throw new Error(`harness: regions line ${i + 1}: invalid research bbox`);
    }
    if (idMap.has(r.id)) throw new Error(`harness: regions line ${i + 1}: duplicate research id`);
    idMap.set(r.id, key);
    const seq = seqs.get(r.page)!;
    return {
      key, book, page: r.page, ordinal, bbox: researchBboxToTenths(r.bbox), pageSize: researchPageSize(r),
      lines: r.lines.map((l) => researchLineToTextLine(l, seq.get(keyOf(l))!)), researchId: r.id,
    };
  });
  return { regions, idMap };
}

/** Research `labels.jsonl` rows of this book, re-keyed to region keys (vocabulary merged). Unknown ids are counted. */
export function rekeyResearchLabels(labels: GoldLabel[], idMap: Map<string, string>): { labels: GoldLabel[]; unmatched: number } {
  const out: GoldLabel[] = [];
  let unmatched = 0;
  for (const l of labels) {
    const key = idMap.get(l.id);
    if (key === undefined) unmatched++;
    else out.push({ id: key, label: l.label });
  }
  return { labels: out, unmatched };
}

/** Research `pred.jsonl` rows `{id, pred, rule}` of this book, re-keyed; `pred` must be in the label vocabulary. */
export function rekeyResearchPreds(text: string, idMap: Map<string, string>): Array<{ id: string; cls: FineClass; rule: string }> {
  const out: Array<{ id: string; cls: FineClass; rule: string }> = [];
  for (const { line, row } of parseJsonlObjects(text, 'pred.jsonl')) {
    if (typeof row.id !== 'string' || typeof row.pred !== 'string' || typeof row.rule !== 'string') {
      throw new Error(`harness: pred.jsonl line ${line}: invalid row`);
    }
    const key = idMap.get(row.id);
    if (key === undefined) continue;
    let cls: FineClass;
    try {
      cls = mergeGoldLabel(row.pred);
    } catch {
      throw new Error(`harness: pred.jsonl line ${line}: unknown class word`);
    }
    out.push({ id: key, cls, rule: row.rule.replace(/[^a-z_/-]/g, '') });
  }
  return out;
}

/** Harness `research-pred.jsonl` rows `{id, cls}` -> map (keys must be region ids). */
export function parseResearchPredJsonl(text: string): Map<string, FineClass> {
  const out = new Map<string, FineClass>();
  for (const { line, row } of parseJsonlObjects(text, 'research-pred.jsonl')) {
    if (typeof row.id !== 'string' || !isRegionId(row.id) || typeof row.cls !== 'string') {
      throw new Error(`harness: research-pred.jsonl line ${line}: invalid row`);
    }
    try {
      out.set(row.id, mergeGoldLabel(row.cls));
    } catch {
      throw new Error(`harness: research-pred.jsonl line ${line}: unknown class word`);
    }
  }
  return out;
}

/** One `HarnessRegion` per line. */
export function harnessRegionsJsonl(regions: HarnessRegion[]): string {
  return regions.map((r) => JSON.stringify(r)).join('\n') + (regions.length ? '\n' : '');
}

const PLACEMENTS: ReadonlySet<string> = new Set(['token', 'page_end', 'none']);

function bbox4(v: unknown): v is Bbox {
  return Array.isArray(v) && v.length === 4 && v.every((x) => Number.isInteger(x));
}

function textLine(v: unknown): TextLine | null {
  if (typeof v !== 'object' || v === null) return null;
  const l = v as Record<string, unknown>;
  if (!Number.isInteger(l.seq) || !Number.isInteger(l.dir) || !Number.isInteger(l.hidden) || !bbox4(l.bbox) || typeof l.text !== 'string') return null;
  let chars: CharRun[] | null = null;
  if (l.chars !== null) {
    if (!Array.isArray(l.chars)) return null;
    chars = [];
    for (const c of l.chars as unknown[]) {
      const r = c as Record<string, unknown>;
      if (typeof r !== 'object' || r === null || typeof r.c !== 'string' ||
          ![r.x0, r.x1, r.baseline, r.size, r.flags].every((x) => Number.isInteger(x))) return null;
      chars.push({ c: r.c, x0: r.x0 as number, x1: r.x1 as number, baseline: r.baseline as number, size: r.size as number, flags: r.flags as number });
    }
  }
  return { seq: l.seq as number, dir: l.dir as number, hidden: l.hidden as number, bbox: l.bbox, text: l.text, chars };
}

/** Parses a harness `regions.jsonl` (ids must be region ids and unique). */
export function parseHarnessRegionsJsonl(text: string): HarnessRegion[] {
  const out: HarnessRegion[] = [];
  const seen = new Set<string>();
  for (const { line, row } of parseJsonlObjects(text, 'regions.jsonl')) {
    const lines = Array.isArray(row.lines) ? row.lines.map(textLine) : null;
    const ps = row.pageSize;
    if (typeof row.key !== 'string' || !isRegionId(row.key) || seen.has(row.key) || typeof row.book !== 'string' ||
        !int(row.page, 1) || !int(row.ordinal) || !bbox4(row.bbox) ||
        !Array.isArray(ps) || ps.length !== 2 || !ps.every((x) => Number.isInteger(x)) ||
        lines === null || lines.some((l) => l === null) ||
        (row.researchId !== undefined && typeof row.researchId !== 'string') ||
        (row.placement !== undefined && (typeof row.placement !== 'string' || !PLACEMENTS.has(row.placement))) ||
        (row.error !== undefined && row.error !== null && typeof row.error !== 'string')) {
      throw new Error(`harness: regions.jsonl line ${line}: invalid region`);
    }
    seen.add(row.key);
    out.push({
      key: row.key, book: row.book, page: row.page, ordinal: row.ordinal, bbox: row.bbox, pageSize: [ps[0], ps[1]],
      lines: lines as TextLine[],
      ...(row.researchId !== undefined ? { researchId: row.researchId as string } : {}),
      ...(row.placement !== undefined ? { placement: row.placement as Placement } : {}),
      ...(row.error !== undefined ? { error: row.error as RegionErrorCode | null } : {}),
    });
  }
  return out;
}
