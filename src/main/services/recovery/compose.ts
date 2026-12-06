// #273 Phase 3: `compose(doclingMd, textlayer, RECOVERY_VERSION, nonce)` and `composeFallback` (plan Phase 3,
// appendix §B.3, §B.4, §C). Pure and deterministic: the same inputs give the same bytes in any input order
// (canonical sort, ordinal string comparison only). The main process never runs `compose` on a book (R1): the
// compose child does; `composeFallback` is the parent's linear fallback over the encoded regions it holds.
// The appendix §B.3 grep rule applies (no locale comparison, Intl, Date or random).
import { TEMPLATE_ALWAYS_KEEP_ABOVE_LINES, contentWords, findTemplates, textWords, uniqueLineCount } from './boilerplate.js';
import { COMPOSE_REGION_OPS, COMPOSE_TEMPLATE_GRID_OPS, MAX_INDEX_MD_BYTES, COMPOSE_DOCLING_MD_MAX_BYTES } from './caps.js';
import { classifyRegion } from './classify.js';
import { buildFragments, cmpStr, compareLines, computeFeatures, median } from './features.js';
import { LABEL_LINE_RE, conserves, labelLineLlm, ocrBody, rawLinesBody, renderRegion } from './format.js';
import { OpsExceeded, reconstructGrid, type OpsCounter } from './grid.js';
import { isAskOutcome, isLlmClass } from './llmAssist/eligibility.js';
import { hashFromTextLines } from './llmAssist/hash.js';
import { ocrOverlayApplies } from './ocr/eligibility.js';
import { dedupShadows, hasOverlayConflict, ownLines, visibleLines } from './ownership.js';
import {
  BLOCK_CLOSE_RE,
  HIDDEN_REASONS,
  NONCE_RE,
  PAGE_MARKER_RE,
  PIC_TOKEN_RE,
  blockClose,
  blockOpen,
  pageMarker,
  type ComposeRegionReport,
  type EncodedRegion,
  type RegionOutcome,
  type RegionRecord,
  type TextLine,
  type TextlayerFile,
} from './types.js';
import { RECOVERY_VERSION } from './version.js';

/** Every outcome word, in the fixed order the counts are written. */
export const REGION_OUTCOMES: readonly RegionOutcome[] = [
  'table_high', 'table_medium', 'stat_block', 'lines_low', 'skipped_duplicate', 'skipped_class', 'no_text', 'error',
  'table_llm', 'text_ocr',
];

/**
 * One region's inventory row (`ComposeRegionReport`): `confidence` is the one on its label (`low` when nothing was
 * emitted); `placement` is where the block went (`page_end` when its token was missing, `none` when nothing was
 * placed).
 */
export type RegionReport = ComposeRegionReport;

export interface ComposeResult {
  md: string;
  /** Region counts by outcome word, every word present. */
  counts: Record<string, number>;
  /** Hidden-glyph counts by `HIDDEN_REASONS` word (from the text-layer header). */
  hidden_counts: Record<string, number>;
  page_box_mismatch_pages: number;
  /** Unique content words (letter words of 3+ characters and, since #422, number tokens; `textWords`) of boilerplate-suppressed regions absent from the md. */
  suppressed_content_words: number;
  /** Per-region inventory in canonical order (for the `document_picture_regions` rows). */
  regions: RegionReport[];
}

export interface ComposeOptions {
  /** `COMPOSE_REGION_OPS` (tests lower it). */
  maxRegionOps?: number;
  /** `COMPOSE_TEMPLATE_GRID_OPS`: grid ops all template high-grid checks share (#422; tests lower it). */
  templateGridOps?: number;
  /**
   * #332: accepted LLM answers by region id (table lines, no label). An entry replaces a region's block only when
   * the region renders an asked outcome, its class is an LLM class, it has no error, `contentHash` equals the hash
   * of its kept lines and the answer conserves their ink. Absent or empty: output identical to no overlay.
   */
  llmOverlay?: ReadonlyMap<string, { contentHash: string; lines: string[] }>;
  /**
   * #335: accepted OCR texts by region id. An entry gives a block (`text_ocr`, low confidence, never a table) only to
   * a region of class `unknown` with outcome `no_text` and no error. Absent or empty: output identical to no overlay.
   */
  ocrOverlay?: ReadonlyMap<string, { lines: string[] }>;
}

type ComposeInput = Pick<TextlayerFile, 'regions'> & Partial<Pick<TextlayerFile, 'hidden_counts'>>;

/** Canonical region order (appendix §B.3): page, t, l, r, b, ordinal, id. */
export function compareRegions(
  a: { page: number; bbox: number[]; ordinal: number; id: string },
  b: { page: number; bbox: number[]; ordinal: number; id: string },
): number {
  return a.page - b.page || a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0] || a.bbox[2] - b.bbox[2] ||
    a.bbox[3] - b.bbox[3] || a.ordinal - b.ordinal || cmpStr(a.id, b.id);
}

function emptyCounts(): Record<string, number> {
  const c: Record<string, number> = {};
  for (const o of REGION_OUTCOMES) c[o] = 0;
  return c;
}

function hiddenCounts(src: Record<string, number> | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of HIDDEN_REASONS) {
    const n = src?.[r];
    if (typeof n === 'number' && Number.isInteger(n) && n >= 0) out[r] = n;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Native-text dedupe (plan Phase 3 step 6)
// ---------------------------------------------------------------------------------------------------------------

/** Lowercase letters and digits separated by single spaces, padded with a space on each side. */
function words(text: string): string {
  const w = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return w === '' ? '' : ` ${w} `;
}

/** Normalised native text per page section of the Docling md (tokens excluded). */
function nativeTextByPage(mdLines: string[]): Map<number, string> {
  const parts = new Map<number, string[]>();
  let page: number | null = null;
  for (const line of mdLines) {
    const m = PAGE_MARKER_RE.exec(line);
    if (m) {
      page = Number(m[1]);
      continue;
    }
    if (page === null || PIC_TOKEN_RE.test(line)) continue;
    const list = parts.get(page);
    if (list) list.push(line);
    else parts.set(page, [line]);
  }
  const out = new Map<number, string>();
  for (const [p, ls] of parts) out.set(p, words(ls.join(' ')));
  return out;
}

/**
 * A block is a duplicate when >= 80% of its body units of 3+ words are already in the native text of its page and
 * its header row (the first visual row) is too, so the header row is never dropped. A body unit is a visual row of
 * 3+ lines (table cells), joined left to right, else a single line: comparing cells one by one would let a table
 * that shares only its row labels with a native sibling table pass as a duplicate.
 */
function isNativeDuplicate(lines: TextLine[], native: string | undefined): boolean {
  if (!native || lines.length === 0) return false;
  const tol = 0.45 * Math.max(1, median(lines.map((l) => l.bbox[3] - l.bbox[1])));
  const mid = (l: TextLine): number => (l.bbox[1] + l.bbox[3]) / 2;
  const byX = (a: TextLine, b: TextLine): number => a.bbox[0] - b.bbox[0] || compareLines(a, b);
  const top = Math.min(...lines.map(mid));
  const header = lines.filter((l) => mid(l) - top <= tol).sort(byX);
  const headerWords = words(header.map((l) => l.text).join(' '));
  if (headerWords === '' || !native.includes(headerWords)) return false;
  const rest = lines.filter((l) => !header.includes(l)).sort((a, b) => mid(a) - mid(b) || byX(a, b));
  const rows: TextLine[][] = [];
  for (const l of rest) {
    const row = rows[rows.length - 1];
    if (row && mid(l) - mid(row[0]) <= tol) row.push(l);
    else rows.push([l]);
  }
  const units = rows.flatMap((row) => (row.length >= 3 ? [row.sort(byX)] : row.map((l) => [l])));
  const body = units.map((u) => words(u.map((l) => l.text).join(' '))).filter((w) => w.trim().split(' ').length >= 3);
  if (body.length === 0) return false;
  return body.filter((w) => native.includes(w)).length >= 0.8 * body.length;
}

// ---------------------------------------------------------------------------------------------------------------
// Assembly (plan Phase 3 step 7)
// ---------------------------------------------------------------------------------------------------------------

interface Placed {
  id: string;
  page: number;
  placement: 'token' | 'page_end';
  body: string[];
}

const INLINE_TOKEN_RE = /<!-- dm:pic [0-9a-f]{64} -->/g;

/**
 * Inserts the blocks: at their `dm:pic` token, or at the end of their `## Page N` section; a page with blocks and
 * no section gets an inserted `## Page N` in page order. Every `dm:pic` token is removed. Returns null as soon as
 * the output passes `maxBytes`.
 */
function assemble(mdLines: string[], placed: Placed[], nonce: string, maxBytes: number): string | null {
  const byToken = new Map<string, string[]>();
  const pageEnd = new Map<number, string[][]>();
  for (const p of placed) {
    const block = [blockOpen(nonce, p.id), ...p.body, blockClose(nonce)];
    if (p.placement === 'token') byToken.set(p.id, block);
    else {
      const list = pageEnd.get(p.page);
      if (list) list.push(block);
      else pageEnd.set(p.page, [block]);
    }
  }
  const sectionPages = new Set<number>();
  for (const line of mdLines) {
    const m = PAGE_MARKER_RE.exec(line);
    if (m) sectionPages.add(Number(m[1]));
  }
  const missing = [...pageEnd.keys()].filter((p) => !sectionPages.has(p)).sort((a, b) => a - b);

  const out: string[] = [];
  let bytes = 0;
  let over = false;
  const push = (line: string): void => {
    out.push(line);
    bytes += Buffer.byteLength(line) + 1;
    if (bytes > maxBytes + 1) over = true;
  };
  const pushBlock = (block: string[]): void => {
    if (out.length > 0 && out[out.length - 1] !== '') push('');
    for (const l of block) push(l);
    push('');
  };
  const flushed = new Set<number>();
  const flushPage = (page: number | null): void => {
    if (page === null || flushed.has(page)) return;
    flushed.add(page);
    for (const b of pageEnd.get(page) ?? []) pushBlock(b);
  };
  const insertSection = (page: number): void => {
    if (out.length > 0 && out[out.length - 1] !== '') push('');
    push(pageMarker(page));
    push('');
    flushed.add(page);
    for (const b of pageEnd.get(page) ?? []) pushBlock(b);
  };

  let k = 0;
  let current: number | null = null;
  for (const line of mdLines) {
    if (over) return null;
    const m = PAGE_MARKER_RE.exec(line);
    if (m) {
      flushPage(current);
      const page = Number(m[1]);
      while (k < missing.length && missing[k] < page) insertSection(missing[k++]);
      push(line);
      current = page;
      continue;
    }
    const t = PIC_TOKEN_RE.exec(line);
    if (t) {
      const block = byToken.get(t[1]);
      if (block) pushBlock(block);
      continue;
    }
    // The block already ends with a blank line: do not double the blank that followed its token.
    if (line === '' && out.length > 1 && out[out.length - 1] === '' && BLOCK_CLOSE_RE.test(out[out.length - 2])) continue;
    push(line.includes('dm:pic') ? line.replace(INLINE_TOKEN_RE, '') : line);
  }
  flushPage(current);
  while (k < missing.length) insertSection(missing[k++]);
  if (over) return null;
  return out.join('\n');
}

/** Content words of a block body, its label lines excluded (a label word is not the region's text). */
function bodyWords(body: string[]): Set<string> {
  return textWords(body.filter((l) => !LABEL_LINE_RE.test(l)).join('\n'));
}

// ---------------------------------------------------------------------------------------------------------------
// compose
// ---------------------------------------------------------------------------------------------------------------

/**
 * The derived markdown (plan Phase 3 steps 1-8): ownership, hidden-line removal, shadow dedup, boilerplate,
 * classification, formatting under the conservation invariant, native-text dedupe, then placement. Throws on an
 * unsupported `version` or an invalid `nonce` (the compose child checks both first).
 */
export function compose(doclingMd: string, textlayer: ComposeInput, version: number, nonce: string, opts: ComposeOptions = {}): ComposeResult {
  if (version !== RECOVERY_VERSION) throw new Error('compose: unsupported recovery version');
  if (!NONCE_RE.test(nonce)) throw new Error('compose: invalid nonce');
  const maxOps = opts.maxRegionOps ?? COMPOSE_REGION_OPS;
  const regions: RegionRecord[] = [...textlayer.regions].sort(compareRegions);
  const sortedLines = regions.map((r) => [...r.lines].sort(compareLines));
  const owned = ownLines(regions, sortedLines);

  // Steps 3-4 per region, with their own step budget (over it: no dedup, overlay assumed).
  const prepared = owned.map((lines) => {
    const visible = visibleLines(lines);
    const ops: OpsCounter = { n: 0, max: maxOps };
    let kept = visible;
    let overlay = true;
    try {
      overlay = hasOverlayConflict(visible, ops);
      kept = dedupShadows(visible, ops);
    } catch (err) {
      if (!(err instanceof OpsExceeded)) throw err;
    }
    return { kept, overlay };
  });

  // Step 2: book-level boilerplate. All high-grid checks share one book budget (#422 security review).
  const templateGridOps: OpsCounter = { n: 0, max: opts.templateGridOps ?? COMPOSE_TEMPLATE_GRID_OPS };
  const templateGroups = findTemplates(
    regions.map((r, i) => ({ page: r.page, lines: r.error === null ? prepared[i].kept : [] })),
    (i) => {
      const left = templateGridOps.max - templateGridOps.n;
      if (left <= 0) return false;
      const ops: OpsCounter = { n: 0, max: Math.min(maxOps, left) };
      try {
        return reconstructGrid(buildFragments(prepared[i].kept), ops).gate === 'high';
      } catch (err) {
        if (err instanceof OpsExceeded) return false;
        throw err;
      } finally {
        templateGridOps.n += Math.min(ops.n, left);
      }
    },
  );

  const mdLines = doclingMd.split('\n');
  const native = nativeTextByPage(mdLines);
  const tokenIds = new Set<string>();
  for (const line of mdLines) {
    const t = PIC_TOKEN_RE.exec(line);
    if (t) tokenIds.add(t[1]);
  }

  const templates = new Set<number>(templateGroups.flat());
  const mismatchPages = new Set<number>();
  const processRegion = (i: number): { report: RegionReport; body: string[] } => {
    const r = regions[i];
    const { kept, overlay } = prepared[i];
    const report: RegionReport = {
      id: r.id, page: r.page, ordinal: r.ordinal, cls: 'unknown', confidence: 'low', outcome: 'no_text',
      placement: 'none', hidden_count: owned[i].length - visibleLines(owned[i]).length, features: null,
      kept_hash: r.error !== null ? null : hashFromTextLines(kept),
    };
    let body: string[] = [];
    if (r.error !== null) {
      // Text is kept even when the region is in error; its geometry is not trusted, so no formatter runs.
      report.outcome = 'error';
      if (kept.length > 0) body = rawLinesBody(kept, r.page);
    } else if (kept.length > 0) {
      const features = computeFeatures(kept, r.bbox, r.pageSize);
      const c = classifyRegion(features, { template: templates.has(i) });
      report.cls = c.cls;
      report.features = features;
      if (c.cls === 'art') {
        report.outcome = 'no_text';
      } else if (c.cls === 'furniture') {
        report.outcome = 'skipped_class';
      } else if (isNativeDuplicate(kept, native.get(r.page))) {
        report.outcome = 'skipped_duplicate';
      } else {
        const rendered = renderRegion({ cls: c.cls, lines: kept, page: r.page, overlayConflict: overlay, maxOps });
        report.outcome = rendered.outcome;
        report.confidence = rendered.confidence;
        body = rendered.body;
        const entry = opts.llmOverlay?.get(r.id);
        if (entry && isAskOutcome(rendered.outcome) && isLlmClass(c.cls) && entry.contentHash === report.kept_hash) {
          const llmBody = [labelLineLlm(r.page), ...entry.lines];
          if (conserves(kept, llmBody)) {
            report.outcome = 'table_llm';
            report.confidence = 'high';
            body = llmBody;
          }
        }
      }
    }
    const ocrEntry = opts.ocrOverlay?.get(r.id);
    if (ocrOverlayApplies({ cls: report.cls, outcome: report.outcome, error: r.error }, ocrEntry)) {
      report.outcome = 'text_ocr';
      report.confidence = 'low';
      body = ocrBody(r.page, ocrEntry!.lines);
    }
    if (body.length > 0 && r.placement !== 'none') {
      report.placement = r.placement === 'token' && tokenIds.has(r.id) && r.error === null ? 'token' : 'page_end';
    }
    return { report, body };
  };

  regions.forEach((r) => {
    if (r.error === 'page_box_mismatch') mismatchPages.add(r.page);
  });
  const results = regions.map((_, i) => processRegion(i));

  // Suppression never loses a word: a template group whose words are not all in the output elsewhere keeps its
  // first copy (rendered as ordinary content); the other copies stay suppressed. OCR text (#335) never counts as
  // emitted, so an OCR line can never keep a template group suppressed.
  const emitted = textWords(doclingMd);
  results.forEach(({ report, body }) => {
    if (report.placement !== 'none' && report.outcome !== 'text_ocr') for (const w of bodyWords(body)) emitted.add(w);
  });
  for (const group of templateGroups) {
    const kept0 = prepared[group[0]].kept;
    if (uniqueLineCount(kept0) <= TEMPLATE_ALWAYS_KEEP_ABOVE_LINES && [...contentWords(kept0)].every((w) => emitted.has(w))) continue;
    templates.delete(group[0]);
    results[group[0]] = processRegion(group[0]);
    if (results[group[0]].report.placement !== 'none') for (const w of bodyWords(results[group[0]].body)) emitted.add(w);
  }

  const counts = emptyCounts();
  const placed: Placed[] = [];
  const suppressed = new Set<string>();
  results.forEach(({ report, body }, i) => {
    if (report.placement !== 'none') placed.push({ id: report.id, page: report.page, placement: report.placement, body });
    if (templates.has(i) && report.outcome === 'skipped_class') {
      for (const w of contentWords(prepared[i].kept)) if (!emitted.has(w)) suppressed.add(w);
    }
    counts[report.outcome]++;
  });

  const md = assemble(mdLines, placed, nonce, Number.POSITIVE_INFINITY) ?? '';
  return {
    md,
    counts,
    hidden_counts: hiddenCounts(textlayer.hidden_counts),
    page_box_mismatch_pages: mismatchPages.size,
    suppressed_content_words: suppressed.size,
    regions: results.map((x) => x.report),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// composeFallback (appendix §B.4) and the compose-path decision
// ---------------------------------------------------------------------------------------------------------------

export type ComposeFallbackResult =
  | { status: 'ok'; md: string; counts: Record<string, number> }
  | { status: 'over_cap' };

/**
 * Linear fallback over the encoded regions the parent holds: every region with visible lines becomes a
 * `lines_low` block (one line per text-layer line) at the end of its page; every `dm:pic` token is removed. Stops
 * with `over_cap` as soon as the output passes `maxBytes` (`MAX_INDEX_MD_BYTES`).
 */
export function composeFallback(
  doclingMd: string,
  regions: EncodedRegion[],
  nonce: string,
  opts: { maxBytes?: number } = {},
): ComposeFallbackResult {
  if (!NONCE_RE.test(nonce)) throw new Error('composeFallback: invalid nonce');
  const counts = emptyCounts();
  const placed: Placed[] = [];
  for (const r of [...regions].sort(compareRegions)) {
    const lines: TextLine[] = r.lines
      .filter((l) => l[2] === 0)
      .map((l) => ({ seq: l[0], dir: l[1], hidden: l[2], bbox: [l[3], l[4], l[5], l[6]], text: l[7], chars: null }));
    lines.sort(compareLines);
    const body = rawLinesBody(lines, r.page);
    if (body.length <= 1) {
      counts[r.error !== null ? 'error' : 'no_text']++;
      continue;
    }
    counts[r.error !== null ? 'error' : 'lines_low']++;
    if (r.placement !== 'none') placed.push({ id: r.id, page: r.page, placement: 'page_end', body });
  }
  const md = assemble(doclingMd.split('\n'), placed, nonce, opts.maxBytes ?? MAX_INDEX_MD_BYTES);
  return md === null ? { status: 'over_cap' } : { status: 'ok', md, counts };
}

/**
 * The P5 wrapper's choice before a compose job (appendix §A `COMPOSE_DOCLING_MD_MAX_BYTES`): a Docling md over the
 * cap skips the child and runs `composeFallback`; the sidecar records `compose: 'fallback'` and the deterministic
 * partial reason `docling_md`.
 */
export function composePathFor(
  doclingMdBytes: number,
  maxBytes: number = COMPOSE_DOCLING_MD_MAX_BYTES,
): { run: 'child' } | { run: 'fallback'; compose: 'fallback'; partialReason: 'docling_md' } {
  return doclingMdBytes > maxBytes ? { run: 'fallback', compose: 'fallback', partialReason: 'docling_md' } : { run: 'child' };
}
