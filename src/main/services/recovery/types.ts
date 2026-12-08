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
import { PHASE_R_MAX_ATTEMPTS } from './caps.js';
import { HEX64_RE } from '../../../shared/utils/uuid.js';
import {
  SIDECAR_FORMAT,
  DOCLING_FORMAT,
  TEXTLAYER_FORMAT,
  RECOVERY_VERSION,
  DOCLING_SERVE_VERSION,
  CONVERTER_VERSION,
  TEXTLAYER_VERSION,
  CONVERSION_BASELINE,
} from './version.js';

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
  | 'table_llm'
  // #335: a no-text region whose block is accepted OCR text (compose OCR overlay); always low confidence.
  | 'text_ocr';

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

/** Every partial reason (#437): a sidecar or scheduler holds only these. */
export const ALL_PARTIAL_REASONS: readonly PartialReason[] = Object.freeze([...TRANSIENT_PARTIAL_REASONS, ...DETERMINISTIC_PARTIAL_REASONS]);

/**
 * The reasons a text-layer child may report itself (#437): its own cap breaches (`extract.ts`), `response` included
 * (`enforceResponseCap`). Runner reasons (`timeout`, `crash`, ...) come only from the runner, never from a child.
 */
export const CHILD_PARTIAL_REASONS = Object.freeze(['pages', 'regions', 'lines', 'chars', 'response'] as const);

const ALL_SET: ReadonlySet<string> = new Set(ALL_PARTIAL_REASONS);
const CHILD_SET: ReadonlySet<string> = new Set(CHILD_PARTIAL_REASONS);

export function isPartialReason(reason: unknown): reason is PartialReason {
  return typeof reason === 'string' && ALL_SET.has(reason);
}

export function isChildPartialReason(reason: unknown): reason is (typeof CHILD_PARTIAL_REASONS)[number] {
  return typeof reason === 'string' && CHILD_SET.has(reason);
}

// ---------------------------------------------------------------------------------------------------------------
// Sidecar `<name>.regions.json` (plan Phase 0; appendix §H.0)
// ---------------------------------------------------------------------------------------------------------------

export interface Sidecar {
  format: number;
  pdf_sha256: string;
  nonce: string;
  recovery_version: number;
  /** #333 conversion keys: stamped by a full conversion, carried by file mode (absent stays absent). */
  docling_format?: number;
  textlayer_format?: number;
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
  /** #333 conversion stamps; an absent stamp means `CONVERSION_BASELINE` (`isConversionCurrent`). */
  converter_kind?: string;
  docling_version?: string;
  converter_version?: number;
  textlayer_version?: number;
  /** #333 Phase D: attempts at the current `conversionSignature()`, counted before converting. */
  phase_d_attempts?: { signature: string; count: number };
  /** #333 Phase D: the signature Phase D gave up on (3 failures or `over_cap`). */
  phase_d_skipped_signature?: string;
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((m) => typeof m === 'string');
}

/**
 * The RECOVERY staleness predicate (appendix §H.0, NEW-2, NEW-3, R11). True only when the sidecar is present and
 * shape-valid, bound to `expectSha`, at the current sidecar format and `RECOVERY_VERSION`, not a compose fallback,
 * its gz exists, and it is not a partial with a transient reason. Conversion staleness (Docling/text-layer formats
 * and versions) is `isConversionCurrent` (#333): a file-mode rebuild carries the old conversion stamps and must
 * still become recovery-current.
 */
export function isSidecarCurrent(
  sc: unknown,
  expectSha: string,
  opts: { gzExists: boolean },
): sc is Sidecar {
  if (!sc || typeof sc !== 'object' || Array.isArray(sc)) return false;
  const s = sc as Record<string, unknown>;
  if (!isStringArray(s.partial_reasons) || !s.partial_reasons.every(isPartialReason)) return false;
  if (typeof s.pdf_sha256 !== 'string' || s.pdf_sha256 !== expectSha) return false;
  if (s.format !== SIDECAR_FORMAT) return false;
  if (s.recovery_version !== RECOVERY_VERSION) return false;
  if (s.compose === 'fallback') return false;
  if (!opts.gzExists) return false;
  if (s.textlayer_status === 'partial' && s.partial_reasons.some(isTransientPartialReason)) return false;
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// Conversion stamps (#333)
// ---------------------------------------------------------------------------------------------------------------

/** The six sidecar keys that describe the conversion; file mode carries them, a full conversion stamps them. */
export const CONVERSION_KEYS = Object.freeze([
  'converter_kind', 'docling_format', 'textlayer_format', 'docling_version', 'converter_version', 'textlayer_version',
] as const);

/** `"<DOCLING_FORMAT>:<TEXTLAYER_FORMAT>:<DOCLING_SERVE_VERSION>:<CONVERTER_VERSION>:<TEXTLAYER_VERSION>"`. */
export function conversionSignature(): string {
  return `${DOCLING_FORMAT}:${TEXTLAYER_FORMAT}:${DOCLING_SERVE_VERSION}:${CONVERTER_VERSION}:${TEXTLAYER_VERSION}`;
}

/** The conversion keys a full conversion by `kind` writes; the three versions only for docling-http output. */
export function conversionStamp(kind: string): Record<string, string | number> {
  const stamp: Record<string, string | number> = {
    converter_kind: kind, docling_format: DOCLING_FORMAT, textlayer_format: TEXTLAYER_FORMAT,
  };
  if (kind === 'docling-http') {
    stamp.docling_version = DOCLING_SERVE_VERSION;
    stamp.converter_version = CONVERTER_VERSION;
    stamp.textlayer_version = TEXTLAYER_VERSION;
  }
  return stamp;
}

/**
 * The CONVERSION staleness predicate (#333). An absent stamp means `CONVERSION_BASELINE`. Known non-docling kinds
 * are out of Phase D's scope (true); docling-http output must match every format and version; any other kind
 * (null, a typo, a number) fails closed (false).
 */
export function isConversionCurrent(sc: unknown): boolean {
  if (!sc || typeof sc !== 'object' || Array.isArray(sc)) return false;
  const s = sc as Record<string, unknown>;
  const v = (k: keyof typeof CONVERSION_BASELINE): unknown => (s[k] === undefined ? CONVERSION_BASELINE[k] : s[k]);
  const kind = v('converter_kind');
  if (kind === 'claude-docling' || kind === 'pdf-parse') return true; // known, out of Phase D's scope
  if (kind !== 'docling-http') return false; // unknown or malformed: stale (fail closed)
  return s.docling_format === DOCLING_FORMAT && s.textlayer_format === TEXTLAYER_FORMAT
    && v('docling_version') === DOCLING_SERVE_VERSION && v('converter_version') === CONVERTER_VERSION
    && v('textlayer_version') === TEXTLAYER_VERSION;
}

/**
 * Whether an import path may reuse the existing conversion: it is conversion-current, or the active converter is
 * not docling-http (a pdf-parse / claude-docling host never replaces Docling output with a worse conversion).
 */
export function conversionReusable(sc: unknown, activeKind: string): boolean {
  return isConversionCurrent(sc) || activeKind !== 'docling-http';
}

/**
 * Phase D attempts recorded for `sig`: 0 when absent or for another signature; `PHASE_R_MAX_ATTEMPTS` (fail closed)
 * when the signature matches but `count` is not a safe integer >= 0.
 */
export function phaseDAttempts(sc: unknown, sig: string): number {
  if (!sc || typeof sc !== 'object' || Array.isArray(sc)) return 0;
  const a = (sc as Record<string, unknown>).phase_d_attempts;
  if (!a || typeof a !== 'object' || Array.isArray(a)) return 0;
  const rec = a as Record<string, unknown>;
  if (rec.signature !== sig) return 0;
  const n = rec.count;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) return PHASE_R_MAX_ATTEMPTS;
  return n;
}

/**
 * #334: Phase R (R2) attempts counted for the current `RECOVERY_VERSION`: 0 when absent or for another version;
 * `PHASE_R_MAX_ATTEMPTS` (fail closed) when the version matches but `count` is not a safe integer >= 0.
 */
export function phaseRAttempts(sc: unknown): number {
  if (!sc || typeof sc !== 'object' || Array.isArray(sc)) return 0;
  const a = (sc as Record<string, unknown>).phase_r_attempts;
  if (!a || typeof a !== 'object' || Array.isArray(a)) return 0;
  const rec = a as Record<string, unknown>;
  if (rec.version !== RECOVERY_VERSION) return 0;
  const n = rec.count;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) return PHASE_R_MAX_ATTEMPTS;
  return n;
}

/** True only when `phase_d_skipped_signature` is a string equal to `sig`. */
export function phaseDSkipped(sc: unknown, sig: string): boolean {
  if (!sc || typeof sc !== 'object' || Array.isArray(sc)) return false;
  const v = (sc as Record<string, unknown>).phase_d_skipped_signature;
  return typeof v === 'string' && v === sig;
}

// ---------------------------------------------------------------------------------------------------------------
// Marker grammar (appendix §C.1, §C.2)
// ---------------------------------------------------------------------------------------------------------------

/** #438: the one 64-hex rule lives in src/shared/utils/uuid.ts. */
export const SHA256_RE = HEX64_RE;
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

// #438 item 8: column-0 anchored on purpose. Every page-setting reader (`PAGE_MARKER_RE` in utils/chunking.ts,
// markdown/MarkdownExtractor.ts, recovery/compose.ts, recovery/llmAssist/overlayLines.ts, rag/SelfTest.ts) needs `#` at
// column 0 and an exact whole-line match after a `\n` split, so a forged heading that does not start at column 0 is
// never trusted. A reader that trims, drops the end anchor or splits on other breaks must change this regex and
// pageMarkerContract.test.ts. GameDataExtractor's readers are looser but only choose LLM chunk boundaries (#452).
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
  // #335: OCR region outcome and the Audit OCR count words
  'text_ocr', 'map_like', 'ocr_rejected', 'ocr_empty', 'ocr_low_confidence', 'ocr_few_words', 'ocr_failed',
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
  /** #335: accepted OCR texts for no-text regions (dropped whole when invalid or over the shared byte budget). */
  ocrOverlay?: ComposeOcrOverlayEntry[];
}

/** #335: one accepted OCR text for a region: the self-checked lines, no label. */
export interface ComposeOcrOverlayEntry {
  regionId: string;
  lines: string[];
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
  /** #335: as `ComposeImportRequest.ocrOverlay`. */
  ocrOverlay?: ComposeOcrOverlayEntry[];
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
