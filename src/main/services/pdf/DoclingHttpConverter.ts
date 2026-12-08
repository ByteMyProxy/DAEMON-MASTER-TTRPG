import path from 'path';
import fs from 'fs/promises';
import { Agent } from 'undici';
import { execFile } from 'child_process';
import type { ConvertOptions, PdfConverter } from './PdfConverter.js';
import type { ConversionChunkMeta, ConversionResult, ImagePageMetadata } from './ConversionResult.js';
import { DOCLING_MAX_RESPONSE_BYTES, MAX_INDEX_MD_BYTES, MAX_REGIONS_PER_BOOK, MAX_REGIONS_PER_PAGE } from '../recovery/caps.js';
import { flipBottomLeft, regionId, roundHalf, toTenths } from '../recovery/codec.js';
import {
  neutraliseDoclingMd,
  newNonce,
  pageBreakSentinel,
  pageMarker,
  picToken,
  type Bbox,
  type PageSize,
  type PictureRegion,
} from '../recovery/types.js';
import { ALLOWED_BASE_DIR, validateConverterInputPath } from './inputPath.js';
import { MdOverCapError } from './errors.js';
import { noteDoclingAnswered, recordDoclingTimeout } from './doclingHang.js';
/** #311: after a dropped sidecar connection, wait up to 3 min (polled every 5 s) for docling-serve to come back. */
const SIDECAR_RECOVERY_WAIT_MS = 180_000;
const SIDECAR_RECOVERY_POLL_MS = 5_000;
const TIMEOUT_MS = 1_800_000;  // 30 min — match DOCLING_SERVE_MAX_SYNC_WAIT=1800; large PDFs (179MB+) need >10 min
// Align undici's independent headersTimeout/bodyTimeout with AbortController budget.
// Node's built-in fetch uses undici internally; default headersTimeout is 300s.
// connections: 2 — 1 active + 1 queued; matches DOCLING_SERVE_ENG_LOC_NUM_WORKERS=1
// to prevent connection pool amplification past the sidecar's actual concurrency. (A05)
const httpAgent = new Agent({ headersTimeout: TIMEOUT_MS, bodyTimeout: TIMEOUT_MS, connections: 2 });
/** #430 (Adv-7): a non-2xx answer this late is docling-serve's sync-wait expiry (or a proxy timeout), not a quick error. */
const LATE_ANSWER_MS = TIMEOUT_MS - 60_000;
const UNDICI_TIMEOUT_CODES = new Set(['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

/** #430 (Adv-5): an undici headers/body timeout, found by `code` on `err` or its `cause` chain (depth 3); never instanceof. */
function isUndiciTimeout(err: unknown): boolean {
  let e: unknown = err;
  for (let depth = 0; depth <= 3 && e !== null && typeof e === 'object'; depth++) {
    const c = (e as { code?: unknown }).code;
    if (typeof c === 'string' && UNDICI_TIMEOUT_CODES.has(c)) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/** #430 (A12): Docling may still be busy with this request; Phase D/R2 skip docling-http conversions while set. */
function noteTimeout(): void {
  console.warn('[docling] conversion timed out');
  recordDoclingTimeout();
}

const IMAGE_DOMINANT_THRESHOLD = 0.5;
// #273: Docling's markdown for each body picture in image_export_mode=placeholder (one whole line per picture).
const IMAGE_PLACEHOLDER_LINE = '<!-- image -->';

// SEC: Uses negated character class [^)] instead of .* to prevent ReDoS (A08)
const BASE64_IMAGE_REGEX = /!\[[^\]]*\]\(data:[^)]+\)/g;

// Number of PDF pages per Docling conversion request.
// 50 pages: upper bound of community-recommended 20-50 range.
// Each chunk's JSON response is ~75MB (vs 698MB for 460 pages) — well within V8's ~512MB limit.
const CHUNK_SIZE_PAGES = 50;
// SEC: S1 — guard against adversarial PDFs claiming enormous page counts (A05:2021)
const MAX_PDF_PAGES = 10_000;

function runQpdf(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('qpdf', args, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
}

// ---- Inline Docling JSON shape interfaces (not exported — internal to this module) ----
interface BboxShape { l: number; t: number; r: number; b: number; coord_origin?: string; }
interface ProvShape { page_no: number; bbox: BboxShape; charspan: [number, number]; }
interface PictureItemShape {
  prov: ProvShape[];
}
// Docling pages field is an object keyed by page number string, not an array.
// E.g. { "1": { size: { width: 612, height: 792 } }, "2": { ... } }
interface DoclingDocumentShape {
  pictures?: PictureItemShape[];
  pages?: Record<string, { size: { width: number; height: number } }>;
  body?: unknown;
}

/** #273: the running total of converted markdown passed `MAX_INDEX_MD_BYTES`; no further Docling request was made. */
export class DoclingMdOverCapError extends MdOverCapError {
  constructor() {
    super('DoclingHttpConverter: converted markdown exceeds MAX_INDEX_MD_BYTES');
    this.name = 'DoclingMdOverCapError';
  }
}

/** #423: the shared input-path rule (`pdf/inputPath.ts`); messages keep the `DoclingHttpConverter:` prefix. */
function validateFilePath(filePath: string): void {
  validateConverterInputPath(filePath, 'DoclingHttpConverter');
}

/**
 * Compute per-page image metadata from a Docling JSON document.
 * Returns metadata for ALL pages that contain pictures (not just dominant ones).
 * isImageDominant=true when area ratio > IMAGE_DOMINANT_THRESHOLD.
 *
 * A4: Runtime type guards applied throughout.
 */
export function computeImageDominantPages(doc: unknown): ImagePageMetadata[] {
  // A4: top-level type guards
  if (typeof doc !== 'object' || doc === null) return [];
  const d = doc as DoclingDocumentShape;
  // pages is a Record keyed by page number string — reject if not a plain object
  if (!Array.isArray(d.pictures) || typeof d.pages !== 'object' || d.pages === null || Array.isArray(d.pages)) return [];
  if (!d.pictures.length || !Object.keys(d.pages).length) return [];

  // Build page dimension map: page_no → { width, height }
  const pageDims = new Map<number, { width: number; height: number }>();
  for (const [pageNoStr, page] of Object.entries(d.pages)) {
    const pageNo = parseInt(pageNoStr, 10);
    if (Number.isFinite(pageNo) && page?.size) {
      pageDims.set(pageNo, page.size);
    }
  }

  // Aggregate picture area per page
  const pageData = new Map<number, {
    totalPictureArea: number;
    largestBbox: BboxShape | null;
    largestArea: number;
  }>();

  for (const pic of d.pictures) {
    // ADV1: Pictures with empty prov[] are silently skipped — no page location available
    for (const prov of pic.prov) {
      const { page_no, bbox } = prov;

      // A4: Guard bbox arithmetic — skip picture if any bbox value is non-finite
      if (!Number.isFinite(bbox.l) || !Number.isFinite(bbox.t) ||
          !Number.isFinite(bbox.r) || !Number.isFinite(bbox.b)) {
        continue; // skip picture with invalid bbox
      }

      const pictureArea = Math.abs((bbox.r - bbox.l) * (bbox.t - bbox.b));
      const entry = pageData.get(page_no) ?? {
        totalPictureArea: 0, largestBbox: null, largestArea: 0
      };
      entry.totalPictureArea += pictureArea;
      if (pictureArea > entry.largestArea) {
        entry.largestArea = pictureArea;
        entry.largestBbox = bbox;
      }
      pageData.set(page_no, entry);
    }
  }

  const results: ImagePageMetadata[] = [];

  for (const [page_no, data] of pageData) {
    const dims = pageDims.get(page_no);

    let ratio = 0;
    // A4: Guard page size — skip ratio computation if dims are missing or non-positive
    if (dims &&
        Number.isFinite(dims.width) && Number.isFinite(dims.height) &&
        dims.width > 0 && dims.height > 0) {
      const pageArea = dims.width * dims.height;
      ratio = Math.min(data.totalPictureArea / pageArea, 1);
    }
    // ADV2: Missing page dimensions → ratio defaults to 0 (page not flagged as dominant)

    const isImageDominant = ratio > IMAGE_DOMINANT_THRESHOLD;

    results.push({
      pageNo: page_no,
      pictureAreaRatio: ratio,
      isImageDominant,
      ...(data.largestBbox !== null ? { bbox: data.largestBbox } : {}),
    });
  }

  return results;
}

/**
 * Strip inline base64 image literals from markdown.
 * #273: a no-op safety since the request uses image_export_mode=placeholder.
 */
export function stripBase64Images(markdown: string): string {
  return markdown.replace(BASE64_IMAGE_REGEX, '');
}

/**
 * Split a PDF file into chunks of at most chunkSizePages pages each using qpdf.
 * Operates at the filesystem level — avoids loading the full document into any
 * in-process heap (WASM or V8), making it safe for large PDFs.
 *
 * SEC: S1 — MAX_PDF_PAGES guard prevents resource exhaustion on adversarial inputs (A05:2021).
 * Exported for unit testing (consistent with computeImageDominantPages export pattern).
 */
export async function splitPdf(filePath: string, chunkSizePages: number): Promise<Buffer[]> {
  const chunks: Buffer[] = [];
  for await (const chunk of pdfChunks(filePath, chunkSizePages)) chunks.push(chunk.buffer);
  return chunks;
}

/**
 * Slack over the input size allowed for one qpdf chunk: a page subset re-serialises only objects the input already
 * holds, so a chunk much larger than the whole file means a malformed or hostile PDF.
 */
export const PDF_CHUNK_SLACK_BYTES = 64 * 1024 * 1024;

/**
 * The chunks of `filePath` one at a time (security run-1: never all at once). qpdf copies every object a page range
 * references into its chunk, so a resource shared by all pages is duplicated per chunk; holding every chunk (the
 * former `splitPdf` in `convert`) multiplied that off-heap memory by the chunk count. Here at most one chunk Buffer is
 * alive per iteration, and a chunk over the input size + `PDF_CHUNK_SLACK_BYTES` is rejected.
 */
export async function* pdfChunks(
  filePath: string, chunkSizePages: number,
): AsyncGenerator<{ buffer: Buffer; index: number; count: number }> {
  const stdout = await runQpdf(['--show-npages', filePath]);
  const totalPages = parseInt(stdout.trim(), 10);
  if (isNaN(totalPages) || totalPages <= 0) {
    throw new Error(`splitPdf: could not determine page count from qpdf: ${stdout.trim()}`);
  }

  if (totalPages > MAX_PDF_PAGES) {
    throw new Error(`splitPdf: PDF has ${totalPages} pages (max ${MAX_PDF_PAGES})`);
  }

  if (totalPages <= chunkSizePages) {
    yield { buffer: await fs.readFile(filePath), index: 0, count: 1 };
    return;
  }

  const inputBytes = (await fs.stat(filePath)).size;
  const count = Math.ceil(totalPages / chunkSizePages);
  // #333 (S9): chunk scratch lives in a private dir on the upload tmpfs, never next to the input (a kept PDF sits on
  // the persistent pdfs volume, where a crash leftover would never be swept); the whole dir goes in the finally.
  await fs.mkdir(ALLOWED_BASE_DIR, { recursive: true });
  const dir = await fs.mkdtemp(path.join(ALLOWED_BASE_DIR, 'chunks-'));
  try {
    for (let index = 0; index < count; index++) {
      const start = index * chunkSizePages;
      const end = Math.min(start + chunkSizePages, totalPages);
      const chunkPath = path.join(dir, `chunk-${start}.pdf`); // nosemgrep: path-join-resolve-traversal -- dir is our mkdtemp dir, the name is a fixed pattern with an integer (A01)
      let buffer: Buffer;
      try {
        // qpdf page ranges are 1-based inclusive
        await runQpdf([filePath, '--pages', '.', `${start + 1}-${end}`, '--', chunkPath]);
        const size = (await fs.stat(chunkPath)).size;
        if (size > inputBytes + PDF_CHUNK_SLACK_BYTES) throw new Error('splitPdf: chunk larger than the PDF itself');
        buffer = await fs.readFile(chunkPath);
      } finally {
        await fs.unlink(chunkPath).catch(() => {});
      }
      yield { buffer, index, count };
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// H1-H3 heading line: `#{1,3}`, a space and one or more characters other than line terminators, bounded by the string
// start or `\n` and the string end or `\n`. The same matching set as the former per-line `/^(#{1,3}) (.+)$/` over
// `split('\n')`, so a line ending in `\r` (or holding U+2028/U+2029) stays unmatched.
const HEADING_LINE_SOURCE = '(?<![^\\n])(#{1,3}) ([^\\n\\r\\u2028\\u2029]+)(?![^\\n])';
// Changed-heading output pieces are joined in batches of this many, so the transient piece array stays small (O25).
const NORMALIZE_BATCH_PIECES = 4096;

function normalizeHeadingText(text: string): string {
  return text.split(' ').map(word => {
    if (word.length <= 1) return word;                 // single-char token → skip
    if (!/[a-z]/.test(word)) return word;              // all-caps (acronym) → skip
    let changes = 0;
    for (let i = 0; i < word.length - 1; i++) {
      const a = word[i], b = word[i + 1];
      if (/[a-zA-Z]/.test(a) && /[a-zA-Z]/.test(b)) {
        // ASCII ordering: uppercase A-Z (65–90) all sort before lowercase a (97).
        // So (ch >= 'a') is TRUE iff ch is lowercase, FALSE iff uppercase.
        // Different case on both sides → count as one intra-word case-change point.
        if ((a >= 'a') !== (b >= 'a')) changes++;
      }
    }
    return changes >= 3
      ? word[0].toUpperCase() + word.slice(1).toLowerCase()
      : word;
  }).join(' ');
}

/**
 * Normalize mixed-case artifacts in markdown headings produced by Docling's interpretation
 * of decorative/stylized PDF fonts. Applies per-word detection: a word with ≥ 3 adjacent
 * letter case-change points is treated as an artifact and normalized to Titlecase.
 * Words with no lowercase letters (all-caps acronyms: NPC, ICE, AI…) are skipped.
 * Single-character tokens are skipped — drop-cap fragments handled downstream by
 * GameDataExtractor.normalizeDoclingMarkdown().
 * Applied to H1/H2/H3 lines only; body text is untouched.
 * #273 (O25): one regex pass over the whole string with no per-line array. Unchanged headings allocate nothing that
 * survives the match, and changed ones are joined in bounded batches, so the heap peak stays within a few times the
 * input for any line count (a `String.prototype.replace` with a callback keeps every match until it returns).
 * SEC: Input is bounded by the `MAX_INDEX_MD_BYTES` running total in `convert()`. Do not call on untrusted input
 * without first validating size. (A05)
 */
export function normalizeDoclingHeadings(markdown: string): string {
  const re = new RegExp(HEADING_LINE_SOURCE, 'g');
  const batches: string[] = [];
  let pieces: string[] = [];
  let last = 0;
  for (let m = re.exec(markdown); m !== null; m = re.exec(markdown)) {
    const fixed = `${m[1]} ${normalizeHeadingText(m[2])}`;
    if (fixed === m[0]) continue;
    pieces.push(markdown.slice(last, m.index), fixed);
    last = m.index + m[0].length;
    if (pieces.length >= NORMALIZE_BATCH_PIECES) {
      batches.push(pieces.join(''));
      pieces = [];
    }
  }
  if (last === 0) return markdown;
  pieces.push(markdown.slice(last));
  batches.push(pieces.join(''));
  return batches.join('');
}

// ---- #273: Docling body walk, absolute page markers and picture regions (plan Phase 1, appendix §B.2, §C) ----

const DOC_REF_RE = /^#\/(texts|pictures|tables|groups|key_value_items|form_items)\/(\d{1,7})$/;
// Structural guard on the body walk (as the 10k picture/page guard below); over it the chunk uses the formula markers.
const MAX_BODY_NODES = 200_000;
const CHUNK_JOIN = '\n\n';

type JsonObject = Record<string, unknown>;

function isObject(v: unknown): v is JsonObject {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function refOf(v: unknown): string | null {
  return isObject(v) && typeof v.$ref === 'string' ? v.$ref : null;
}

function provPage(node: JsonObject): number | null {
  if (!Array.isArray(node.prov) || node.prov.length === 0) return null;
  const first: unknown = node.prov[0];
  const page = isObject(first) ? first.page_no : undefined;
  return typeof page === 'number' && Number.isInteger(page) && page >= 1 ? page : null;
}

interface BodyWalk {
  /** Chunk-relative page of the first body item with a provenance (null when there is none). */
  firstPage: number | null;
  /** Chunk-relative page after each page transition, in order: one per Docling page-break sentinel. */
  transitions: number[];
  /** Body pictures in reading order: the k-th is the k-th `<!-- image -->` line. */
  pictures: JsonObject[];
}

/**
 * Walks `json_content.body` the way docling-core's markdown serializer does (`iterate_items` with groups, body content
 * layer only, picture children skipped except its captions): a page transition is a body item whose first `prov`
 * page is greater than the previous one, which is exactly where Docling emits `md_page_break_placeholder`.
 * Returns null on a missing or malformed body (the caller falls back to the formula markers).
 */
function walkBody(doc: JsonObject): BodyWalk | null {
  const body = doc.body;
  if (!isObject(body) || !Array.isArray(body.children)) return null;
  const walk: BodyWalk = { firstPage: null, transitions: [], pictures: [] };
  const seen = new Set<string>();
  const stack: unknown[] = [...body.children].reverse();
  let prev: number | null = null;
  while (stack.length > 0) {
    const ref = refOf(stack.pop());
    const match = ref === null ? null : DOC_REF_RE.exec(ref);
    if (ref === null || match === null) return null;
    if (seen.has(ref)) continue;
    seen.add(ref);
    if (seen.size > MAX_BODY_NODES) return null;
    const list = doc[match[1]];
    const node: unknown = Array.isArray(list) ? list[Number(match[2])] : undefined;
    if (!isObject(node)) return null;
    const isPicture = match[1] === 'pictures';
    if (node.content_layer === undefined || node.content_layer === 'body') {
      const page = provPage(node);
      if (page !== null) {
        if (prev === null) walk.firstPage = page;
        else if (page > prev) walk.transitions.push(page);
        if (prev === null || page > prev) prev = page;
      }
      if (isPicture) walk.pictures.push(node);
    }
    if (!Array.isArray(node.children)) continue;
    let children: unknown[] = node.children;
    if (isPicture) {
      const captions = new Set(Array.isArray(node.captions) ? node.captions.map(refOf) : []);
      children = children.filter(c => captions.has(refOf(c)));
    }
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return walk;
}

/** Docling's chunk-relative page sizes (finite, positive). */
function docPageSizes(doc: JsonObject): Map<number, { width: number; height: number }> {
  const sizes = new Map<number, { width: number; height: number }>();
  if (!isObject(doc.pages)) return sizes;
  for (const [key, page] of Object.entries(doc.pages)) {
    const pageNo = Number(key);
    const size = isObject(page) && isObject(page.size) ? page.size : null;
    if (!Number.isInteger(pageNo) || pageNo < 1 || size === null) continue;
    const { width, height } = size;
    if (typeof width === 'number' && typeof height === 'number' && Number.isFinite(width) && Number.isFinite(height)
        && width > 0 && height > 0) {
      sizes.set(pageNo, { width, height });
    }
  }
  return sizes;
}

/**
 * The picture's first provenance in POINTS, top-left frame, rounded to 0.5 pt (appendix §B.2; the `regionId` frame):
 * a `BOTTOMLEFT` bbox is flipped with the Docling page height first. Null when the page, its size or the bbox is
 * unusable.
 */
function pictureFrame(
  pic: JsonObject,
  sizes: Map<number, { width: number; height: number }>,
): { page: number; bbox: Bbox; size: { width: number; height: number } } | null {
  const page = provPage(pic);
  const size = page === null ? undefined : sizes.get(page);
  if (page === null || size === undefined) return null;
  const bbox = (pic.prov as unknown[])[0] as { bbox?: unknown };
  if (!isObject(bbox.bbox)) return null;
  const { l, t, r, b, coord_origin } = bbox.bbox;
  if (![l, t, r, b].every(v => typeof v === 'number' && Number.isFinite(v))) return null;
  let frame: Bbox = [l as number, t as number, r as number, b as number];
  if (coord_origin === 'BOTTOMLEFT') frame = flipBottomLeft(frame, size.height);
  else if (coord_origin !== 'TOPLEFT') return null;
  const rounded = frame.map(roundHalf) as Bbox;
  if (rounded[0] > rounded[2] || rounded[1] > rounded[3]) return null;
  return { page, bbox: rounded, size };
}

interface ChunkConversion {
  markdown: string;
  imagePageAnalysis: ImagePageMetadata[];
  regions: PictureRegion[];
  pageSizes: PageSize[];
  meta: ConversionChunkMeta;
}

/**
 * One chunk's Docling markdown to the intermediate form: neutralised (appendix §C.3), `## Page <n>` (absolute) opening
 * the chunk and replacing each page-break sentinel, and the k-th `<!-- image -->` line replaced by the k-th body
 * picture's `<!-- dm:pic <regionId> -->` token. Markers come from the body page transitions; when the sentinel count
 * differs from them (or the body is unusable) the formula `pageOffset + k + 1` is used. When the placeholder count
 * differs from the picture count, every region of the chunk is placed `page_end` and no token is emitted. Regions
 * need `pdfSha256` (the `regionId` key); without it none are built and the placeholder lines are dropped.
 */
function processChunk(
  md: string,
  doc: JsonObject | null,
  pageOffset: number,
  nonce: string,
  pdfSha256: string | undefined,
): Omit<ChunkConversion, 'imagePageAnalysis'> {
  const sentinel = pageBreakSentinel(nonce);
  // stripBase64Images is a no-op safety in placeholder mode; on the flat string it costs no copy.
  const neutral = stripBase64Images(neutraliseDoclingMd(md.trim(), nonce));
  // Whole lines equal to the sentinel or the placeholder. Both parts are escaped, so the pattern is literal even if
  // the sentinel format changes (today: a constant prefix and a NONCE_RE-validated 16-hex nonce).
  // A regex pass instead of a line array keeps the per-chunk heap within DOCLING_RESPONSE_HEAP_PER_BYTE (C11-2).
  const lit = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // nosemgrep: detect-non-literal-regexp -- built only from escaped literals (no user-controlled pattern), linear
  const markerLineRe = new RegExp(`(?<![^\\n])(?:${lit(sentinel)}|${lit(IMAGE_PLACEHOLDER_LINE)})(?![^\\n])`, 'g');
  let sentinelCount = 0;
  let placeholderCount = 0;
  for (let m = markerLineRe.exec(neutral); m !== null; m = markerLineRe.exec(neutral)) {
    if (m[0] === sentinel) sentinelCount++;
    else placeholderCount++;
  }

  const walk = doc === null ? null : walkBody(doc);
  const sizes = doc === null ? new Map<number, { width: number; height: number }>() : docPageSizes(doc);
  const bodyMarkers = walk !== null && walk.firstPage !== null && walk.transitions.length === sentinelCount;
  const pictures = walk?.pictures ?? [];
  const tokenMismatch = pdfSha256 !== undefined && placeholderCount !== pictures.length;

  // Region per body picture (index-aligned; null when its frame is unusable or there is no pdfSha256).
  const pictureRegions: Array<PictureRegion | null> = [];
  const ordinals = new Map<string, number>();
  const perPage = new Map<number, number>();
  for (const pic of pictures) {
    const frame = pdfSha256 === undefined ? null : pictureFrame(pic, sizes);
    if (frame === null) {
      pictureRegions.push(null);
      continue;
    }
    const page = pageOffset + frame.page;
    const key = JSON.stringify([page, ...frame.bbox]);
    const ordinal = ordinals.get(key) ?? 0;
    ordinals.set(key, ordinal + 1);
    const onPage = (perPage.get(page) ?? 0) + 1;
    perPage.set(page, onPage);
    const overPage = onPage > MAX_REGIONS_PER_PAGE;
    pictureRegions.push({
      id: regionId(pdfSha256 as string, page, frame.bbox, ordinal),
      page,
      ordinal,
      // Stored in integer tenths of a point (types.ts); the id above hashes the 0.5 pt points.
      bbox: frame.bbox.map(v => toTenths(v)) as Bbox,
      pageSize: [toTenths(frame.size.width), toTenths(frame.size.height)],
      placement: tokenMismatch || overPage ? 'page_end' : 'token',
      error: overPage ? 'regions' : null,
    });
  }

  const firstPage = bodyMarkers ? pageOffset + (walk!.firstPage as number) : pageOffset + 1;
  let k = 0;
  let p = 0;
  // A placeholder without a token-placed region becomes an empty line.
  const body = neutral.replace(markerLineRe, (line) => {
    if (line === sentinel) {
      return pageMarker(bodyMarkers ? pageOffset + walk!.transitions[k++] : pageOffset + 2 + k++);
    }
    const region = pictureRegions[p++];
    return region && region.placement === 'token' ? picToken(region.id) : '';
  });

  const pageSizes = [...sizes.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([page, size]) => ({ page: pageOffset + page, width: toTenths(size.width), height: toTenths(size.height) }));
  return {
    markdown: `${pageMarker(firstPage)}\n\n${body}`,
    regions: pictureRegions.filter((r): r is PictureRegion => r !== null),
    pageSizes,
    meta: { pageOffset, pageCount: pageSizes.length, markers: bodyMarkers ? 'body' : 'formula', tokenMismatch },
  };
}

export interface DoclingHttpConverterOptions {
  /** Running-total cap of the converted markdown (UTF-8 bytes); tests lower it. */
  maxMdBytes?: number;
}

/** #333: the docling-serve base URL (`DOCLING_URL`, default `http://docling:5001`) without a trailing slash. */
export function doclingBaseUrl(): string {
  return (process.env.DOCLING_URL || 'http://docling:5001').replace(/\/$/, '');
}

export class DoclingHttpConverter implements PdfConverter {
  readonly kind = 'docling-http' as const;
  private readonly baseUrl: string;
  private readonly maxMdBytes: number;

  constructor(options: DoclingHttpConverterOptions = {}) {
    this.baseUrl = doclingBaseUrl();
    this.maxMdBytes = options.maxMdBytes ?? MAX_INDEX_MD_BYTES;
  }

  /**
   * #273: `opts.nonce` (or a fresh one) makes the page-break sentinel; `opts.pdfSha256` keys the region ids;
   * `opts.onChunk` is awaited after each Docling response and before the next request (appendix §E.5).
   * Throws `DoclingMdOverCapError` as soon as the joined markdown would pass `MAX_INDEX_MD_BYTES`.
   */
  async convert(filePath: string, opts: ConvertOptions = {}): Promise<ConversionResult> {
    // SEC: Validate path is within expected temp directory before sending to sidecar
    validateFilePath(filePath);
    const nonce = opts.nonce ?? newNonce();
    pageBreakSentinel(nonce); // throws on an invalid nonce before any request

    const filename = path.basename(filePath);

    // Chunks are produced and processed one at a time (security run-1: at most one chunk Buffer alive), sequentially (DOCLING_SERVE_ENG_LOC_NUM_WORKERS=1; parallel requests would queue anyway).
    const markdowns: string[] = [];
    const imagePageAnalysis: ImagePageMetadata[] = [];
    const regions: PictureRegion[] = [];
    const pageSizes: PageSize[] = [];
    const chunkMeta: ConversionChunkMeta[] = [];
    let totalBytes = 0;

    for await (const { buffer: chunkBuffer, index: i, count } of pdfChunks(filePath, CHUNK_SIZE_PAGES)) {
      const pageOffset = i * CHUNK_SIZE_PAGES;
      const name = count === 1 ? filename : `${filename}-chunk-${i + 1}`;
      const chunk = await this.convertChunk(chunkBuffer, name, pageOffset, nonce, opts.pdfSha256);
      // Running total of the joined markdown (chunk md plus its join separator): over the cap, no further request.
      totalBytes += Buffer.byteLength(chunk.markdown) + (i > 0 ? CHUNK_JOIN.length : 0);
      if (totalBytes > this.maxMdBytes) throw new DoclingMdOverCapError();
      markdowns.push(chunk.markdown);
      imagePageAnalysis.push(...chunk.imagePageAnalysis);
      // A record-count cap (security run-1): the book keeps at most MAX_REGIONS_PER_BOOK regions; onChunk still sees
      // every chunk's regions, so the accumulator records the 'regions' partial reason for the overflow.
      for (const r of chunk.regions) if (regions.length < MAX_REGIONS_PER_BOOK) regions.push(r);
      pageSizes.push(...chunk.pageSizes);
      chunkMeta.push(chunk.meta);
      if (opts.onChunk) await opts.onChunk(chunkBuffer, pageOffset, chunk.regions, chunk.pageSizes);
    }

    const combined = markdowns.join(CHUNK_JOIN);
    markdowns.length = 0;
    return { markdown: normalizeDoclingHeadings(combined), imagePageAnalysis, regions, pageSizes, chunkMeta };
  }

  /**
   * Convert a single PDF buffer (one chunk) via the Docling sidecar.
   *
   * Requests md + JSON with image_export_mode=placeholder: one `<!-- image -->` line per body picture and no base64
   * in either format. do_picture_classification is kept false: confirmed to cause md_content=NULL for
   * certain PDFs with the installed Docling version (2026-03-09 regression).
   *
   * @param chunkBuffer  PDF bytes for this chunk
   * @param filename     Name sent to Docling (used in logs; chunk N uses `original-chunk-N`)
   * @param pageOffset   i * CHUNK_SIZE_PAGES — added to every chunk-relative Docling page number
   */
  /**
   * Poll the sidecar's /health until it answers 200 (a restarted docling-serve reloads its models first), at most
   * SIDECAR_RECOVERY_WAIT_MS. Never throws: the retry that follows fails on its own if the sidecar is still down.
   */
  private async waitForSidecar(): Promise<void> {
    const deadline = Date.now() + SIDECAR_RECOVERY_WAIT_MS;
    for (;;) {
      await new Promise(r => setTimeout(r, SIDECAR_RECOVERY_POLL_MS));
      try {
        const res = await fetch(`${this.baseUrl}/health`, { redirect: 'manual', signal: AbortSignal.timeout(SIDECAR_RECOVERY_POLL_MS) });
        if (res.ok) return;
      } catch {
        // still restarting
      }
      if (Date.now() >= deadline) return;
    }
  }

  private async convertChunk(
    chunkBuffer: Buffer,
    filename: string,
    pageOffset: number,
    nonce: string,
    pdfSha256: string | undefined,
  ): Promise<ChunkConversion> {
    // 3 attempts: a 502/503 answer, or a dropped connection (the sidecar process died, e.g. a native abort, and Docker
    // restarted it; #311 gate run 5), is retried. A dropped connection first waits for /health. A timeout is not:
    // #430 (A12) a client abort, an undici headers/body timeout or a non-2xx answer after the full wait records the
    // Docling hang (`doclingHang.ts`) and throws; only a validated 2xx answer clears it (Adv-1).
    const MAX_ATTEMPTS = 3;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const startedAt = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

      let response: Response;
      try {
        const formData = new FormData();
        // Wrap in Uint8Array: Node.js Buffer's .buffer is typed as ArrayBufferLike (includes
        // SharedArrayBuffer), but Blob only accepts ArrayBuffer. new Uint8Array() gives TypeScript
        // the narrower ArrayBuffer-backed type it requires.
        formData.append('files', new Blob([new Uint8Array(chunkBuffer)], { type: 'application/pdf' }), filename);
        formData.append('to_formats', 'md');
        // JSON: page sizes and pictures (computeImageDominantPages, regions) and the body reading order (markers).
        formData.append('to_formats', 'json');
        // #273: one `<!-- image -->` line per body picture instead of embedded base64 (the picture tokens).
        formData.append('image_export_mode', 'placeholder');
        formData.append('from_formats', 'pdf');
        // Publisher PDFs are digital-native — OCR is unnecessary and triggers a confirmed
        // EasyOCR upstream memory leak (github.com/docling-project/docling/issues/1343).
        formData.append('do_ocr', 'false');
        // Explicit off: do_picture_description causes confirmed indefinite hangs on
        // image-heavy pages (github.com/docling-project/docling/issues/1797).
        formData.append('do_picture_description', 'false');
        // Disabled: do_picture_classification=true causes Docling to return md_content=NULL
        // for certain PDFs (confirmed via progressive field isolation testing, 2026-03-09).
        // Root cause: the installed Docling version does not reliably support this flag.
        // isImageDominant falls back to area-ratio comparison; classifierLabel will be undefined.
        formData.append('do_picture_classification', 'false');
        // Docling inserts this string verbatim at each page transition of the body ({page_no} is NOT expanded) as
        // its own paragraph. Sent bare: newlines in a multipart field come back as `\r\n`. #273: the per-conversion
        // nonce sentinel; only a whole line equal to it is a break (processChunk).
        formData.append('md_page_break_placeholder', pageBreakSentinel(nonce));
        response = await fetch(`${this.baseUrl}/v1/convert/file`, {
          method: 'POST',
          body: formData,
          signal: controller.signal,
          dispatcher: httpAgent,
        } as RequestInit);
      } catch (err) {
        if (controller.signal.aborted || isUndiciTimeout(err)) {
          noteTimeout();
          throw err;
        }
        if (attempt >= MAX_ATTEMPTS) throw err;
        // Fixed text: the error detail can carry sidecar output (A09).
        console.warn(`[DoclingHttpConverter] sidecar connection failed on attempt ${attempt}/${MAX_ATTEMPTS}; waiting for it to recover`);
        await this.waitForSidecar();
        continue;
      } finally {
        clearTimeout(timer);
      }

      if (!response.ok) {
        // #430 (Adv-7): checked before the 502/503 retry, whatever the status.
        if (Date.now() - startedAt >= LATE_ANSWER_MS) {
          await response.text().catch(() => '');
          noteTimeout();
          throw new Error(`DoclingHttpConverter: sidecar returned HTTP ${response.status}`);
        }
        const isTransient = response.status === 502 || response.status === 503;
        if (isTransient && attempt < MAX_ATTEMPTS) {
          console.warn(`[DoclingHttpConverter] HTTP ${response.status} on attempt ${attempt}/${MAX_ATTEMPTS}, retrying in 5s`);
          await new Promise(r => setTimeout(r, 5_000));
          continue;
        }
        const body = await response.text().catch(() => '(unreadable)');
        console.error(`[DoclingHttpConverter] sidecar HTTP ${response.status}: ${body.slice(0, 500)}`); // nosemgrep: console-log-express, unsafe-formatstring
        throw new Error(`DoclingHttpConverter: sidecar returned HTTP ${response.status}`);
      }

      // Measured cap (caps.ts, O25): 1.3x the largest placeholder-mode chunk response, counted in assertion 9b. (A05)
      let rawBuffer: ArrayBuffer;
      try {
        rawBuffer = await response.arrayBuffer();
      } catch (err) {
        if (isUndiciTimeout(err)) noteTimeout();
        throw err;
      }
      if (rawBuffer.byteLength > DOCLING_MAX_RESPONSE_BYTES) {
        throw new Error('DoclingHttpConverter: sidecar response too large');
      }

      const json = JSON.parse(new TextDecoder().decode(rawBuffer)) as {
        document?: {
          md_content?: string | null;
          json_content?: DoclingDocumentShape | null;
        };
        status?: string;
        errors?: unknown[];
      };

      const md = json?.document?.md_content;
      if (!md || typeof md !== 'string' || !md.trim()) {
        throw new Error('DoclingHttpConverter: empty md_content in sidecar response');
      }
      // SEC: Sanity ceiling on markdown length — defence-in-depth against rogue/malfunctioning sidecar (A08)
      const MAX_MARKDOWN_BYTES = 500 * 1024 * 1024;
      if (md.length > MAX_MARKDOWN_BYTES) {
        throw new Error(
          `DoclingHttpConverter: md_content exceeds maximum expected length (${md.length} bytes)`
        );
      }

      // Compute image-dominant pages from JSON (chunk-relative page numbers, e.g. 1..50)
      const chunkImageAnalysis: ImagePageMetadata[] = [];
      const jsonContent = json?.document?.json_content;
      let saneDoc: JsonObject | null = null;
      if (isObject(jsonContent)) {
        // A1: Structural guard — avoid re-serializing to check size (memory efficiency)
        const pics = (jsonContent as DoclingDocumentShape).pictures;
        const pages = (jsonContent as DoclingDocumentShape).pages;
        const hasSaneStructure =
          (!pics || pics.length <= 10_000) &&
          (!pages || Object.keys(pages).length <= 10_000);
        if (hasSaneStructure) {
          chunkImageAnalysis.push(...computeImageDominantPages(jsonContent));
          saneDoc = jsonContent;
        }
      }

      // #273: every page is kept (the image-dominant page filter is gone); markers and tokens are absolute.
      const processed = processChunk(md, saneDoc, pageOffset, nonce, pdfSha256);
      const imagePageAnalysis = chunkImageAnalysis.map(p => ({
        ...p,
        pageNo: p.pageNo + pageOffset,
      }));

      noteDoclingAnswered(); // #430 (Adv-1): only a validated answer clears the hang record
      return { ...processed, imagePageAnalysis };
    }

    // Unreachable — loop always returns or throws — required for TypeScript exhaustiveness
    throw new Error('DoclingHttpConverter: chunk conversion failed after all attempts');
  }
}
