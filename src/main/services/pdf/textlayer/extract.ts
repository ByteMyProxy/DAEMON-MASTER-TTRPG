// #273 P2: text-layer extraction of one PDF chunk (plan Phase 2; appendix §A, §B.2, §C.3, §F). Runs only inside
// the text-layer child (`textlayer.child.ts`); the backend never loads mupdf.
//
// Output (N18): `pages: [[page, w, h]]` for every page of the chunk and, per requested region, the lines whose bbox
// centre lies in the region, with their chars and hidden code. No all-page lines. Every coordinate is integer
// tenths of a point, top-left origin of the mupdf page box (R9: the `page.getBounds()` origin is subtracted, no y
// flip). The child enforces its caps (appendix §A) before it replies.
import v8 from 'v8';
import * as mupdf from 'mupdf';
import { toTenths } from '../../recovery/codec.js';
import {
  HIDDEN_REASONS,
  replaceControlChars,
  type Bbox,
  type CharRun,
  type PartialReason,
  type RegionErrorCode,
  type TextLine,
  type TextlayerRequest,
  type TextlayerResponse,
} from '../../recovery/types.js';
import { hiddenReason, replayPage, type PageReplay, type ReplayGlyph } from './occlusion.js';

/** One region of the reply. `placement: 'page_end'` accompanies every `error` (appendix §A). */
export type TextlayerRegionOut = TextlayerResponse['regions'][number] & { placement?: 'page_end' };

/** The reply with the region type above (structurally a `TextlayerResponse`). */
export interface TextlayerResult extends TextlayerResponse {
  regions: TextlayerRegionOut[];
}

export interface ExtractHooks {
  /** Called once per page whose draw order is replayed (tests). */
  onReplay?(page: number): void;
}

/** A Docling page box and a mupdf page box differing by more than this (tenths, i.e. 1 pt) are a mismatch (A7). */
const PAGE_BOX_TOLERANCE = 10;
/** A line is hidden when at least this share of its non-blank glyphs is hidden (reconstruct §5). */
const HIDDEN_LINE_SHARE = 0.8;

interface BuiltLine {
  seq: number;
  dir: number;
  glyphs: ReplayGlyph[];
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** 0 = left-to-right horizontal, 1 = top-to-bottom (90 deg clockwise), 2 = upside down, 3 = bottom-to-top, 4 = other. */
export function dirCode(ux: number, uy: number): number {
  const deg = (Math.atan2(uy, ux) * 180) / Math.PI;
  if (Math.abs(deg) <= 10) return 0;
  if (Math.abs(deg - 90) <= 10) return 1;
  if (Math.abs(Math.abs(deg) - 180) <= 10) return 2;
  if (Math.abs(deg + 90) <= 10) return 3;
  return 4;
}

/** Along-axis and cross-axis coordinates of a point for a line direction. */
function along(g: ReplayGlyph, ux: number, uy: number): { u0: number; u1: number; v: number } {
  const a = g.ox * ux + g.oy * uy;
  const corners = [g.x0 * ux + g.y0 * uy, g.x1 * ux + g.y1 * uy, g.x0 * ux + g.y1 * uy, g.x1 * ux + g.y0 * uy];
  return { u0: Math.min(a, ...corners), u1: Math.max(...corners), v: -g.ox * uy + g.oy * ux };
}

/**
 * Groups the page's glyphs into lines in draw order: a glyph continues the current line when it has the same
 * direction, its baseline is within half a font size and it starts at most 2 sizes after (or half a size before)
 * the previous glyph's end. Stops at `maxLines` (returns `truncated`).
 */
export function buildLines(glyphs: ReplayGlyph[], maxLines: number, maxLineChars: number): { lines: BuiltLine[]; truncated: boolean } {
  const lines: BuiltLine[] = [];
  let cur: BuiltLine | null = null;
  let last: ReplayGlyph | null = null;
  for (const g of glyphs) {
    const dir = dirCode(g.ux, g.uy);
    let join = false;
    if (cur && last && cur.dir === dir) {
      const size = Math.max(g.size, last.size);
      const a = along(g, last.ux, last.uy);
      const b = along(last, last.ux, last.uy);
      const gap = a.u0 - b.u1;
      join = Math.abs(a.v - b.v) <= 0.5 * size && gap <= 2 * size && gap >= -0.5 * size;
    }
    if (!join) {
      if (lines.length >= maxLines) return { lines, truncated: true };
      cur = { seq: lines.length, dir, glyphs: [], x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1 };
      lines.push(cur);
    }
    last = g;
    if (cur!.glyphs.length >= maxLineChars) continue; // MAX_LINE_CHARS: truncated
    cur!.glyphs.push(g);
    cur!.x0 = Math.min(cur!.x0, g.x0);
    cur!.y0 = Math.min(cur!.y0, g.y0);
    cur!.x1 = Math.max(cur!.x1, g.x1);
    cur!.y1 = Math.max(cur!.y1, g.y1);
  }
  return { lines, truncated: false };
}

/** Line text: glyph chars with a space where the gap exceeds a quarter size; control characters -> space (SEC-N4). */
function lineText(line: BuiltLine, maxLineChars: number): string {
  let text = '';
  let prev: ReplayGlyph | null = null;
  for (const g of line.glyphs) {
    if (prev) {
      const gap = along(g, prev.ux, prev.uy).u0 - along(prev, prev.ux, prev.uy).u1;
      if (gap > 0.25 * Math.max(g.size, prev.size) && prev.c.trim() !== '' && g.c.trim() !== '') text += ' ';
    }
    text += g.c;
    prev = g;
  }
  return replaceControlChars(text).slice(0, maxLineChars);
}

function tenthsBbox(x0: number, y0: number, x1: number, y1: number): Bbox {
  return [toTenths(x0, 'x0'), toTenths(y0, 'y0'), toTenths(x1, 'x1'), toTenths(y1, 'y1')];
}

function centreIn(b: Bbox, region: Bbox): boolean {
  const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
  return cx >= region[0] && cx <= region[2] && cy >= region[1] && cy <= region[3];
}

/** The line's hidden code: the most frequent glyph reason when >= 80% of its non-blank glyphs are hidden. */
function lineHidden(line: BuiltLine, replay: PageReplay, pageW: number, pageH: number, cache: Map<ReplayGlyph, number>): number {
  const counts = new Array<number>(HIDDEN_REASONS.length + 1).fill(0);
  let ink = 0;
  for (const g of line.glyphs) {
    if (g.c.trim() === '') continue;
    ink++;
    let r = cache.get(g);
    if (r === undefined) {
      r = hiddenReason(g, replay, pageW, pageH);
      cache.set(g, r);
    }
    counts[r]++;
  }
  if (ink === 0 || ink - counts[0] < HIDDEN_LINE_SHARE * ink) return 0;
  let best = 1;
  for (let r = 2; r < counts.length; r++) if (counts[r] > counts[best]) best = r;
  return best;
}

function toCharRuns(line: BuiltLine): CharRun[] {
  return line.glyphs.map((g) => ({
    c: g.c,
    x0: toTenths(g.x0, 'char.x0'),
    x1: toTenths(g.x1, 'char.x1'),
    baseline: toTenths(g.oy, 'char.baseline'),
    size: toTenths(g.size, 'char.size'),
    flags: g.bold ? 1 : 0,
  }));
}

function errorRegion(id: string, error: RegionErrorCode): TextlayerRegionOut {
  return { id, lines: [], hidden_counts: {}, error, placement: 'page_end' };
}

/**
 * Keeps `v8.serialize(result).length <= maxBytes` (appendix §A `MAX_RESPONSE_BYTES_PER_CHUNK`): drops the chars of
 * the largest region first, then marks the largest regions `error: 'response'` until the reply fits.
 */
export function enforceResponseCap(result: TextlayerResult, maxBytes: number): boolean {
  let total = v8.serialize(result).length;
  if (total <= maxBytes) return false;
  // the reply becomes partial first, so its final size is the one measured
  if (!result.reasons.includes('response')) result.reasons = [...result.reasons, 'response'];
  result.status = 'partial';
  total = v8.serialize(result).length;
  const size = (r: TextlayerRegionOut): number => v8.serialize(r).length;
  const order = (pred: (r: TextlayerRegionOut) => boolean): Array<{ r: TextlayerRegionOut; i: number; s: number }> =>
    result.regions
      .map((r, i) => ({ r, i, s: size(r) }))
      .filter((x) => pred(x.r))
      .sort((a, b) => b.s - a.s || a.i - b.i);

  for (const x of order((r) => r.lines.some((l) => l.chars !== null))) {
    if (total <= maxBytes) break;
    const stripped: TextlayerRegionOut = { ...x.r, lines: x.r.lines.map((l) => ({ ...l, chars: null })) };
    result.regions[x.i] = stripped;
    total = v8.serialize(result).length;
  }
  for (const x of order((r) => !r.error)) {
    if (total <= maxBytes) break;
    result.regions[x.i] = errorRegion(x.r.id, 'response');
    total = v8.serialize(result).length;
  }
  return true;
}

/** Extracts one chunk. Synchronous and self-contained; throws only on an unreadable PDF (the parent sees `crash`). */
export function extractChunk(request: TextlayerRequest, hooks: ExtractHooks = {}): TextlayerResult {
  const { caps } = request;
  const reasons = new Set<PartialReason>();
  const doc = mupdf.Document.openDocument(new Uint8Array(request.chunk.buffer, request.chunk.byteOffset, request.chunk.byteLength), 'application/pdf');
  const pageCount = doc.countPages();
  const pages: Array<[number, number, number]> = [];
  const regionsOut: TextlayerRegionOut[] = [];
  let charsLeft = caps.maxCharsPerChunk;

  try {
    const bounds = new Map<number, mupdf.Rect>();
    for (let i = 0; i < pageCount; i++) {
      const page = doc.loadPage(i);
      try {
        const b = page.getBounds();
        bounds.set(request.pageOffset + i + 1, b);
        pages.push([request.pageOffset + i + 1, toTenths(b[2] - b[0], 'page.width'), toTenths(b[3] - b[1], 'page.height')]);
      } finally {
        page.destroy();
      }
    }

    for (const req of request.pages) {
      const b = bounds.get(req.page);
      if (!b) {
        for (const r of req.regions) regionsOut.push(errorRegion(r.id, 'pages'));
        if (req.regions.length > 0) reasons.add('pages');
        continue;
      }
      const wT = toTenths(b[2] - b[0], 'page.width');
      const hT = toTenths(b[3] - b[1], 'page.height');
      if (Math.abs(wT - req.doclingWidth) > PAGE_BOX_TOLERANCE || Math.abs(hT - req.doclingHeight) > PAGE_BOX_TOLERANCE) {
        for (const r of req.regions) regionsOut.push(errorRegion(r.id, 'page_box_mismatch'));
        continue;
      }
      const kept = req.regions.slice(0, caps.maxRegionsPerPage);
      for (const r of req.regions.slice(caps.maxRegionsPerPage)) {
        regionsOut.push(errorRegion(r.id, 'regions'));
        reasons.add('regions');
      }
      if (kept.length === 0) continue;

      hooks.onReplay?.(req.page);
      const page = doc.loadPage(req.page - request.pageOffset - 1);
      let replay: PageReplay;
      try {
        replay = replayPage(page, [b[0], b[1]]);
      } finally {
        page.destroy();
      }
      const pageW = b[2] - b[0], pageH = b[3] - b[1];
      const built = buildLines(replay.glyphs, caps.maxLinesPerPage, caps.maxLineChars);
      if (built.truncated) reasons.add('lines');
      const lineBoxes = built.lines.map((l) => tenthsBbox(l.x0, l.y0, l.x1, l.y1));
      const reasonCache = new Map<ReplayGlyph, number>();
      const hiddenByLine = new Map<number, number>();

      for (const region of kept) {
        const lines: TextLine[] = [];
        const hidden_counts: Record<string, number> = {};
        let chars = 0;
        for (let li = 0; li < built.lines.length; li++) {
          if (!centreIn(lineBoxes[li], region.bbox)) continue;
          const line = built.lines[li];
          let hidden = hiddenByLine.get(li);
          if (hidden === undefined) {
            hidden = lineHidden(line, replay, pageW, pageH, reasonCache);
            hiddenByLine.set(li, hidden);
          }
          if (hidden > 0) {
            const word = HIDDEN_REASONS[hidden - 1];
            hidden_counts[word] = (hidden_counts[word] ?? 0) + 1;
          }
          chars += line.glyphs.length;
          lines.push({ seq: line.seq, dir: line.dir, hidden, bbox: lineBoxes[li], text: lineText(line, caps.maxLineChars), chars: toCharRuns(line) });
        }
        if (chars > charsLeft) {
          regionsOut.push(errorRegion(region.id, 'chars'));
          reasons.add('chars');
          charsLeft = 0;
          continue;
        }
        charsLeft -= chars;
        regionsOut.push({ id: region.id, lines, hidden_counts, error: null });
      }
    }
  } finally {
    doc.destroy();
  }

  const result: TextlayerResult = { status: reasons.size > 0 ? 'partial' : 'ok', reasons: [...reasons], pages, regions: regionsOut };
  enforceResponseCap(result, caps.maxResponseBytes);
  return result;
}
