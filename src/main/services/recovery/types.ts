// #273 Phase 0: shared recovery types, marker grammar, neutralisation and the sidecar staleness predicate
// (plan .omc/02_plans/resolved/issue-273.md Phase 0; appendix §B.1, §C, §F, §H.0). Read-only for P1-P6.
//
// Units (decision (d), 2026-11-10): every coordinate and size in memory and in the file is an INTEGER number of
// tenths of a point with the origin at the top-left corner of the canonical page box (appendix §B.2): `Bbox`,
// `PageSize.width/height`, `TextLine.bbox`, `CharRun.x0/x1/baseline/size`, `PictureRegion.bbox/pageSize`. P1 and
// P2 convert points to tenths once at their boundary with `toTenths` (codec.ts); `encode` rejects a non-integer.
// Integer tenths stay V8 small integers, so the decoded objects cost `HEAP_PER_JSON_BYTE` and the encoded
// positional arrays serialise at `IPC_COPY_PER_JSON_BYTE` (measured, .omc/state/issue-273-measurements.md §8).
// Only `regionId`/`flipBottomLeft` take points (Docling's bbox, rounded to 0.5 pt), see codec.ts.
//
// The appendix §B.3 grep rule applies to this directory (no locale comparison, Intl, Date or random).
import { randomBytes } from 'crypto';
import { SIDECAR_FORMAT, DOCLING_FORMAT, TEXTLAYER_FORMAT, RECOVERY_VERSION } from './version.js';

// ---------------------------------------------------------------------------------------------------------------
// Geometry and regions
// ---------------------------------------------------------------------------------------------------------------

/** `[l, t, r, b]` in integer tenths of a point, top-left origin; `l <= r` and `t <= b`. */
export type Bbox = [l: number, t: number, r: number, b: number];

/** Where compose puts a region's block: at its `dm:pic` token, at the end of its page, or nowhere. */
export type Placement = 'token' | 'page_end' | 'none';

/** One page's canonical box size in integer tenths of a point (mupdf `page.getBounds()`; Docling's on the P1 side). */
export interface PageSize {
  page: number;
  width: number;
  height: number;
}

/** Fixed region error codes (`PictureRegion.error`). Never free text. */
export type RegionErrorCode =
  | 'page_box_mismatch'
  | 'pages' | 'lines' | 'chars' | 'regions' | 'response' | 'book' | 'region_bytes' | 'docling_md'
  | 'parent_budget' | 'queue_timeout' | 'budget' | 'timeout' | 'rss' | 'protocol' | 'crash'
  | 'codec';

/** A picture item Docling found on a page (P1), identified by `regionId` (appendix §B.2). */
export interface PictureRegion {
  /** 64 hex, `regionId(pdfSha256, page, bbox, ordinal)`. */
  id: string;
  /** 1-based absolute PDF page. */
  page: number;
  /** Index among the page's regions with an identical rounded bbox, in Docling body reading order (0 first). */
  ordinal: number;
  bbox: Bbox;
  /** `[width, height]` of the page in integer tenths (Docling's values; P2 compares them with mupdf's, appendix §B.2). */
  pageSize: [number, number];
  placement: Placement;
  error: RegionErrorCode | null;
}

/** One glyph of a text line (appendix §B.1 `chars`). `flags` bit 0 = bold. Positions and `size` in integer tenths. */
export interface CharRun {
  c: string;
  x0: number;
  x1: number;
  baseline: number;
  size: number;
  flags: number;
}

/** One text-layer line owned by a region (appendix §B.1). `hidden` is 0 or an index+1 into `HIDDEN_REASONS`. */
export interface TextLine {
  /** Draw-order sequence number within the page. */
  seq: number;
  /** Writing direction code (0 = left-to-right horizontal; others as the P2 extractor defines). */
  dir: number;
  hidden: number;
  bbox: Bbox;
  text: string;
  chars: CharRun[] | null;
}

/** A region with its text-layer lines: the unit the codec stores and compose consumes. */
export interface RegionRecord extends PictureRegion {
  lines: TextLine[];
}

/** The decoded `<name>.textlayer.json.gz` (appendix §B.1). There are no all-page lines (N18). */
export interface TextlayerFile {
  format: number;
  pdf_sha256: string;
  nonce: string;
  pages: PageSize[];
  status: 'ok' | 'partial';
  hidden_counts: Record<string, number>;
  regions: RegionRecord[];
}

// ---------------------------------------------------------------------------------------------------------------
// Classification and outcomes (P3 fills them; the words are allowlisted below)
// ---------------------------------------------------------------------------------------------------------------

export type RegionClass = 'table' | 'stat_block' | 'map' | 'composite' | 'text' | 'furniture' | 'art' | 'unknown';

export type RegionOutcome =
  | 'table_high' | 'table_medium' | 'stat_block' | 'lines_low'
  | 'skipped_duplicate' | 'skipped_class' | 'no_text' | 'error'
  // #332: a region whose block is an accepted, guard-verified LLM answer (compose overlay or live patch).
  | 'table_llm';

/** Hidden-text reason codes, order fixed (appendix §F): code = index + 1, 0 = visible. */
export const HIDDEN_REASONS = Object.freeze([
  'covered', 'render_invisible', 'alpha_zero', 'same_as_background', 'tiny', 'outside_cropbox', 'clipped',
] as const);
export type HiddenReason = (typeof HIDDEN_REASONS)[number];

/** `hiddenCode('covered') === 1`; an unknown reason is a bug and throws. */
export function hiddenCode(reason: HiddenReason): number {
  const i = HIDDEN_REASONS.indexOf(reason);
  if (i < 0) throw new Error('unknown hidden reason');
  return i + 1;
}

// ---------------------------------------------------------------------------------------------------------------
// Partial reasons (appendix §A)
// ---------------------------------------------------------------------------------------------------------------

/** Running again may give a different result: only these make a sidecar stale (`isSidecarCurrent`). */
export const TRANSIENT_PARTIAL_REASONS = Object.freeze([
  'queue_timeout', 'budget', 'timeout', 'rss', 'protocol', 'parent_budget', 'crash',
] as const);
export type TransientPartialReason = (typeof TRANSIENT_PARTIAL_REASONS)[number];

/** Cap breaches that are deterministic: running again gives the same result. */
export const DETERMINISTIC_PARTIAL_REASONS = Object.freeze([
  'pages', 'lines', 'chars', 'regions', 'response', 'book', 'docling_md',
] as const);
export type DeterministicPartialReason = (typeof DETERMINISTIC_PARTIAL_REASONS)[number];

export type PartialReason = TransientPartialReason | DeterministicPartialReason;

const TRANSIENT_SET: ReadonlySet<string> = new Set(TRANSIENT_PARTIAL_REASONS);

export function isTransientPartialReason(reason: unknown): reason is TransientPartialReason {
  return typeof reason === 'string' && TRANSIENT_SET.has(reason);
}

// ---------------------------------------------------------------------------------------------------------------
// Sidecar `<name>.regions.json` (plan Phase 0; appendix §H.0)
// ---------------------------------------------------------------------------------------------------------------

export interface Sidecar {
  format: number;
  pdf_sha256: string;
  nonce: string;
  recovery_version: number;
  docling_format: number;
  textlayer_format: number;
  /** `markdownFileHash` of the derived `<name>.md`. */
  md_sha: string;
  /** Region counts keyed by `RegionOutcome` word. */
  counts: Record<string, number>;
  /** Hidden-line counts keyed by `HiddenReason` word. */
  hidden_counts: Record<string, number>;
  page_box_mismatch_pages: number;
  textlayer_status: 'ok' | 'partial';
  partial_reasons: string[];
  compose: 'ok' | 'fallback';
  /** Outcome of the last same-name upload that did not replace this edition (appendix §D.4, §D.7). */
  last_upload?: string;
  phase_r_skipped_version?: number;
  /** O10: the `RECOVERY_VERSION` whose Phase R already retried a transient partial from the kept PDF. */
  phase_r_partial_retry_version?: number;
  phase_r_attempts?: { version: number; count: number };
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((m) => typeof m === 'string');
}

/**
 * The one staleness predicate (appendix §H.0, NEW-2, NEW-3, R11). True only when the sidecar is present and
 * shape-valid, bound to `expectSha`, at every current version, not a compose fallback, its gz exists, and it is not
 * a partial with a transient reason. No other code compares sidecar fields to decide staleness.
 */
export function isSidecarCurrent(
  sc: unknown,
  expectSha: string,
  opts: { gzExists: boolean },
): sc is Sidecar {
  if (!sc || typeof sc !== 'object' || Array.isArray(sc)) return false;
  const s = sc as Record<string, unknown>;
  if (!isStringArray(s.partial_reasons)) return false;
  if (typeof s.pdf_sha256 !== 'string' || s.pdf_sha256 !== expectSha) return false;
  if (s.format !== SIDECAR_FORMAT) return false;
  if (s.recovery_version !== RECOVERY_VERSION) return false;
  if (s.docling_format !== DOCLING_FORMAT) return false;
  if (s.textlayer_format !== TEXTLAYER_FORMAT) return false;
  if (s.compose === 'fallback') return false;
  if (!opts.gzExists) return false;
  if (s.textlayer_status === 'partial' && s.partial_reasons.some(isTransientPartialReason)) return false;
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// Marker grammar (appendix §C.1, §C.2)
// ---------------------------------------------------------------------------------------------------------------

export const SHA256_RE = /^[0-9a-f]{64}$/;
export const NONCE_RE = /^[0-9a-f]{16}$/;
/** A whole line `## Page N` (absolute PDF page). */
export const PAGE_MARKER_RE = /^## Page (\d{1,5})$/;
/** Intermediate picture token, absent from the derived `<name>.md`. */
export const PIC_TOKEN_RE = /^<!-- dm:pic ([0-9a-f]{64}) -->$/;
export const BLOCK_OPEN_RE = /^<!-- dm:block ([0-9a-f]{16}) ([0-9a-f]{64}) -->$/;
export const BLOCK_CLOSE_RE = /^<!-- \/dm:block ([0-9a-f]{16}) -->$/;
/** Literal prefix of the Docling page-break sentinel; the per-conversion sentinel appends `<nonce>__`. */
export const PAGE_BREAK_PREFIX = '__DM_PAGE_BREAK';

/** 16 hex from `crypto.randomBytes(8)`, once per Docling conversion (appendix §C.2). */
export function newNonce(): string {
  return randomBytes(8).toString('hex');
}

/** The `md_page_break_placeholder` value for one conversion; only a whole line equal to it is a page break. */
export function pageBreakSentinel(nonce: string): string {
  if (!NONCE_RE.test(nonce)) throw new Error('invalid nonce');
  return `${PAGE_BREAK_PREFIX}_${nonce}__`;
}

export function pageMarker(page: number): string {
  return `## Page ${page}`;
}

export function picToken(regionId: string): string {
  return `<!-- dm:pic ${regionId} -->`;
}

export function blockOpen(nonce: string, regionId: string): string {
  return `<!-- dm:block ${nonce} ${regionId} -->`;
}

export function blockClose(nonce: string): string {
  return `<!-- /dm:block ${nonce} -->`;
}

// ---------------------------------------------------------------------------------------------------------------
// Neutralisation (appendix §C.3; fullwidth pattern of LLMClient.ts)
// ---------------------------------------------------------------------------------------------------------------

// C0 (tab and newline included), DEL, C1, U+2028, U+2029 -> one space. Runs first, so a glyph mapped to `\n` can
// never start a line (SEC-N4).
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/** Control characters of PDF text to spaces (also used on its own by the P2 child when a line is built). */
export function replaceControlChars(text: string): string {
  return text.replace(CONTROL_RE, ' ');
}

/**
 * Every recovered line passes through this before it is formatted: control characters first, then the line-start
 * `#`, `<!--`, `-->` and line-start `[Recovered ` substitutions. The table formatter escapes `|` itself.
 */
export function neutralisePdfText(text: string): string {
  return replaceControlChars(text)
    .replace(/^#/, '＃')
    .replace(/<!--/g, '＜!--')
    .replace(/-->/g, '--＞')
    .replace(/^\[Recovered /, '［Recovered ');
}

const FORGED_PAGE_HEADING_RE = /^#{1,6}\s*Page\s+\d+\s*$/i;
const IMAGE_PLACEHOLDER_LINE = '<!-- image -->';

/**
 * Docling markdown before the converter inserts its markers: a forged `# Page N` heading loses its `#`s, every
 * `<!--`/`-->` except an exact `<!-- image -->` line is replaced, a line-start `[Recovered ` is replaced, and any
 * literal `__DM_PAGE_BREAK` is replaced unless the whole line is this conversion's sentinel.
 */
export function neutraliseDoclingMd(markdown: string, nonce: string): string {
  const sentinel = pageBreakSentinel(nonce);
  const lines = markdown.split('\n');
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (line === sentinel) continue;
    if (line === IMAGE_PLACEHOLDER_LINE) continue;
    if (FORGED_PAGE_HEADING_RE.test(line)) line = line.replace(/#/g, '＃');
    line = line
      .replace(/<!--/g, '＜!--')
      .replace(/-->/g, '--＞')
      .replace(/^\[Recovered /, '［Recovered ')
      .replace(/__DM_PAGE_BREAK/g, '＿＿DM_PAGE_BREAK');
    lines[i] = line;
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------
// Server-side word allowlist for `/:id/recovery` and the `importOutcomes` status reply (SEC note)
// ---------------------------------------------------------------------------------------------------------------

const RECOVERY_WORD_LIST: readonly string[] = [
  // upload outcomes (appendix §D.4, §D.7, NEW-3)
  'adopted_same_text', 'rejected_selftest', 'rejected_busy', 'rejected_error', 'rejected_partial',
  // statuses
  'ok', 'partial', 'fallback', 'not_run', 'degraded', 'passed', 'failed', 'unreadable', 'over_cap', 'unknown',
  // region outcomes and classes
  'table_high', 'table_medium', 'stat_block', 'lines_low', 'skipped_duplicate', 'skipped_class', 'no_text', 'error',
  'table', 'map', 'composite', 'text', 'furniture', 'art',
  // placements
  'token', 'page_end', 'none',
  ...HIDDEN_REASONS,
  ...TRANSIENT_PARTIAL_REASONS,
  ...DETERMINISTIC_PARTIAL_REASONS,
  'page_box_mismatch', 'region_bytes', 'codec',
  // self-test reason words (P6, SelfTest.ts)
  'chroma_count_mismatch', 'not_reachable', 'block_missing', 'page_misaligned', 'suppressed_words', 'probes_low', 'not_found',
  // stages and swap outcomes
  'queued', 'active', 'swapped', 'capped',
  // #332: LLM-assist region outcome, queue states and region note
  'table_llm', 'idle', 'running', 'paused', 'budget', 'cli_unavailable', 'inapplicable',
];

/** `Map` so that `__proto__`, `constructor` and other prototype names never resolve (plan Phase 0). */
export const RECOVERY_WORDS: ReadonlyMap<string, string> = new Map(RECOVERY_WORD_LIST.map((w) => [w, w]));

/** Maps any value through the allowlist; anything not listed (including non-strings) becomes `'unknown'`. */
export function recoveryWord(value: unknown): string {
  if (typeof value !== 'string') return 'unknown';
  return RECOVERY_WORDS.get(value) ?? 'unknown';
}

// ---------------------------------------------------------------------------------------------------------------
// Child message schemas (plan Phase 0 "Child message schema"; appendix §B.5, §E.1)
// ---------------------------------------------------------------------------------------------------------------

/** Text-layer child request: one 50-page PDF chunk and the Docling regions of its pages. */
export interface TextlayerRequest {
  chunk: Buffer;
  pageOffset: number;
  pages: Array<{ page: number; doclingWidth: number; doclingHeight: number; regions: Array<{ id: string; bbox: Bbox }> }>;
  caps: {
    maxLinesPerPage: number;
    maxLineChars: number;
    maxCharsPerChunk: number;
    maxResponseBytes: number;
    maxRegionsPerPage: number;
  };
}

export interface TextlayerResponse {
  status: 'ok' | 'partial';
  reasons: PartialReason[];
  /** `[page, width, height]` in integer tenths of a point for the pages of this chunk (mupdf canonical box). */
  pages: Array<[number, number, number]>;
  regions: Array<{ id: string; lines: TextLine[]; hidden_counts: Record<string, number>; error?: RegionErrorCode | null }>;
}

// ---------------------------------------------------------------------------------------------------------------
// Encoded shapes: the JSON of appendix §B.1 and the shape sent to the compose child (decision (d))
// ---------------------------------------------------------------------------------------------------------------

/** `[c, x0, x1, baseline, sizeTenths, flags]` */
export type EncodedChar = [string, number, number, number, number, number];
/** `[seq, dir, hiddenCode, x0, y0, x1, y1, text, chars | null]` */
export type EncodedLine = [number, number, number, number, number, number, number, string, EncodedChar[] | null];
export interface EncodedRegion {
  id: string;
  page: number;
  ordinal: number;
  bbox: [number, number, number, number];
  placement: Placement;
  error: RegionErrorCode | null;
  lines: EncodedLine[];
}
export interface EncodedTextlayer {
  format: number;
  pdf_sha256: string;
  nonce: string;
  /** `[page, widthTenths, heightTenths]` */
  pages: Array<[number, number, number]>;
  status: 'ok' | 'partial';
  hidden_counts: Record<string, number>;
  regions: EncodedRegion[];
}

/** The compose import request. `regions` are the parent's `encodeRegion` outputs (positional arrays), never `RegionRecord`s. */
export interface ComposeImportRequest {
  mode: 'import';
  doclingMdPath: string;
  header: Pick<TextlayerFile, 'pdf_sha256' | 'nonce' | 'status' | 'hidden_counts'>;
  pages: PageSize[];
  regions: EncodedRegion[];
  gzTmpPath: string;
  version: number;
  nonce: string;
  /** #332: accepted LLM answers to substitute (the child drops the whole list unless every entry is valid). */
  overlay?: ComposeOverlayEntry[];
}

/** #332: one accepted LLM answer for a region: the table lines (no label), bound to the region's content hash. */
export interface ComposeOverlayEntry {
  regionId: string;
  contentHash: string;
  lines: string[];
}

export interface ComposeFileRequest {
  mode: 'file';
  doclingMdPath: string;
  gzPath: string;
  version: number;
  nonce: string;
  expectSha: string;
  /** #332: as `ComposeImportRequest.overlay`. */
  overlay?: ComposeOverlayEntry[];
}

export type ComposeRequest = ComposeImportRequest | ComposeFileRequest;

export interface ComposeResponse {
  status: 'ok' | 'unreadable' | 'over_cap';
  md?: string;
  sidecarCounts?: {
    counts: Record<string, number>;
    hidden_counts: Record<string, number>;
    page_box_mismatch_pages: number;
  };
  gzBytes?: number;
  /** One report per region (at most MAX_REGIONS_PER_BOOK); P5 projects these into document_picture_regions.
   *  The child keeps the whole reply within COMPOSE_OUTPUT_MAX_BYTES and sets `features` to null when its JSON
   *  exceeds ROW_FEATURES_JSON_MAX; P5 re-checks both before INSERT. */
  regions?: ComposeRegionReport[];
  /** Content words removed as boilerplate (P6 self-test expects 0). */
  suppressedContentWords?: number;
}

export interface ComposeRegionReport {
  id: string;
  page: number;
  ordinal: number;
  cls: RegionClass;
  confidence: 'high' | 'medium' | 'low';
  outcome: RegionOutcome;
  placement: Placement;
  hidden_count: number;
  features: Record<string, number> | null;
  /** #332: hash of the compose-kept lines (`hashFromTextLines`); null for an `error` region or without compose. */
  kept_hash: string | null;
}
