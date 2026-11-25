// #273 Phase 0: the compact text-layer codec, `regionId` and the gz reader/writer (appendix §B.1, §B.2).
//
// Main-thread rule (R1): the backend process never runs `encode`, `encodeTextlayerGz`, `readTextlayerGz` or
// `decode` on a book file; the compose child does. The parent only sizes regions with `encodedRegionBytes` /
// `fitRegion` for its accumulators (appendix §A).
//
// The appendix §B.3 grep rule applies here (no locale comparison, Intl, Date or random).
import { createHash } from 'crypto';
import { gzipSync, gunzipSync } from 'zlib';
import {
  MAX_REGION_ENCODED_BYTES,
  TEXTLAYER_GZ_MAX_OUTPUT,
  TEXTLAYER_GZ_MAX_READ,
} from './caps.js';
import {
  HIDDEN_REASONS,
  NONCE_RE,
  SHA256_RE,
  type Bbox,
  type CharRun,
  type EncodedChar,
  type EncodedLine,
  type EncodedRegion,
  type EncodedTextlayer,
  type PageSize,
  type PartialReason,
  type Placement,
  type RegionErrorCode,
  type RegionRecord,
  type TextLine,
  type TextlayerFile,
} from './types.js';

export type { EncodedChar, EncodedLine, EncodedRegion, EncodedTextlayer } from './types.js';
import { TEXTLAYER_FORMAT } from './version.js';

export class CodecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CodecError';
  }
}

const PLACEMENTS: ReadonlySet<string> = new Set(['token', 'page_end', 'none']);
const HIDDEN_SET: ReadonlySet<string> = new Set(HIDDEN_REASONS);

/**
 * Points -> integer tenths of a point: the one boundary conversion (P1 from Docling, P2 from mupdf). Throws
 * `CodecError` on a non-finite value. In-memory coordinates are already tenths; `encode` never rounds.
 */
export function toTenths(v: number, what = 'coordinate'): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new CodecError(`non-finite ${what}`);
  return Math.round(v * 10);
}

function int(v: unknown, what: string, min = 0): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) throw new CodecError(`invalid ${what}`);
  return v;
}

/** A coordinate: any safe integer (tenths). */
function coord(v: unknown, what: string): number {
  return int(v, what, Number.MIN_SAFE_INTEGER);
}

function encodeBbox(bbox: Bbox, what: string): [number, number, number, number] {
  if (!Array.isArray(bbox) || bbox.length !== 4) throw new CodecError(`invalid ${what}`);
  const [l, t, r, b] = bbox.map((v, i) => coord(v, `${what}[${i}]`));
  if (l > r || t > b) throw new CodecError(`inverted ${what}`);
  return [l, t, r, b];
}

function encodeChars(chars: CharRun[]): EncodedChar[] {
  return chars.map((ch) => {
    if (typeof ch.c !== 'string') throw new CodecError('invalid char');
    return [ch.c, coord(ch.x0, 'char.x0'), coord(ch.x1, 'char.x1'), coord(ch.baseline, 'char.baseline'),
      coord(ch.size, 'char.size'), int(ch.flags, 'char.flags')];
  });
}

function encodeLine(line: TextLine): EncodedLine {
  const [x0, y0, x1, y1] = encodeBbox(line.bbox, 'line.bbox');
  if (typeof line.text !== 'string') throw new CodecError('invalid line.text');
  const hidden = int(line.hidden, 'line.hidden');
  if (hidden > HIDDEN_REASONS.length) throw new CodecError('invalid line.hidden');
  return [int(line.seq, 'line.seq'), int(line.dir, 'line.dir'), hidden, x0, y0, x1, y1, line.text,
    line.chars === null || line.chars === undefined ? null : encodeChars(line.chars)];
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

/**
 * Encodes one region, validating every number. `pages`, when given, is the set of page numbers that have a size
 * (a region on a page outside it throws). Applies the per-region cap (appendix §B.1): over `MAX_REGION_ENCODED_BYTES`
 * the `chars` are dropped, and if the region is still over, its lines are dropped and it becomes
 * `error: 'region_bytes'`, placement `page_end`. The input object is never mutated.
 */
export function encodeRegion(region: RegionRecord, pages?: ReadonlySet<number>): EncodedRegion {
  if (typeof region.id !== 'string' || !SHA256_RE.test(region.id)) throw new CodecError('invalid region.id');
  const page = int(region.page, 'region.page', 1);
  if (pages && !pages.has(page)) throw new CodecError('region.page outside pages');
  if (!PLACEMENTS.has(region.placement)) throw new CodecError('invalid region.placement');
  if (region.error !== null && typeof region.error !== 'string') throw new CodecError('invalid region.error');
  if (!Array.isArray(region.lines)) throw new CodecError('invalid region.lines');
  const encoded: EncodedRegion = {
    id: region.id,
    page,
    ordinal: int(region.ordinal, 'region.ordinal'),
    bbox: encodeBbox(region.bbox, 'region.bbox'),
    placement: region.placement,
    error: region.error,
    lines: region.lines.map(encodeLine),
  };
  if (jsonBytes(encoded) <= MAX_REGION_ENCODED_BYTES) return encoded;
  encoded.lines = encoded.lines.map((l) => [l[0], l[1], l[2], l[3], l[4], l[5], l[6], l[7], null]);
  if (jsonBytes(encoded) <= MAX_REGION_ENCODED_BYTES) return encoded;
  encoded.lines = [];
  encoded.error = 'region_bytes';
  encoded.placement = 'page_end';
  return encoded;
}

/** Encoded JSON bytes of one region (after the per-region cap); what the accumulators count. */
export function encodedRegionBytes(region: RegionRecord): number {
  return jsonBytes(encodeRegion(region));
}

/**
 * The accumulator rule of appendix §A (`TEXTLAYER_BOOK_MAX_BYTES`, `RECOVERY_PARENT_HEAP_MAX`): `fits(bytes)` is
 * asked for the region as it is; when it refuses, the region's `chars` are dropped and it is asked again; when it
 * still refuses, the region's lines are dropped and it becomes `error: <reason>`, placement `page_end`.
 * `fits` performs the reservation itself when it answers true. Mutates `region` in place (it is the parent's own
 * object) and returns the bytes admitted (0 when the region was emptied) and the partial reason, if any.
 */
export function fitRegion(
  region: RegionRecord,
  fits: (encodedBytes: number) => boolean,
  reason: Extract<PartialReason, 'book' | 'parent_budget'>,
): { encodedBytes: number; partialReason: PartialReason | null } {
  let bytes = encodedRegionBytes(region);
  if (fits(bytes)) return { encodedBytes: bytes, partialReason: null };
  for (const line of region.lines) line.chars = null;
  bytes = encodedRegionBytes(region);
  if (fits(bytes)) return { encodedBytes: bytes, partialReason: null };
  region.lines = [];
  region.error = reason;
  region.placement = 'page_end';
  return { encodedBytes: 0, partialReason: reason };
}

type FileHeader = Pick<TextlayerFile, 'pdf_sha256' | 'nonce' | 'status' | 'hidden_counts'>;

function encodeHeader(h: FileHeader, pages: PageSize[]): { out: Omit<EncodedTextlayer, 'regions'>; pageSet: Set<number> } {
  if (typeof h.pdf_sha256 !== 'string' || !SHA256_RE.test(h.pdf_sha256)) throw new CodecError('invalid pdf_sha256');
  if (typeof h.nonce !== 'string' || !NONCE_RE.test(h.nonce)) throw new CodecError('invalid nonce');
  if (h.status !== 'ok' && h.status !== 'partial') throw new CodecError('invalid status');
  if (!Array.isArray(pages)) throw new CodecError('invalid pages');
  const encodedPages: Array<[number, number, number]> = pages.map((p) => [
    int(p.page, 'page.page', 1), int(p.width, 'page.width'), int(p.height, 'page.height'),
  ]);
  const hidden_counts: Record<string, number> = {};
  for (const reason of HIDDEN_REASONS) {
    const n = h.hidden_counts?.[reason];
    if (n !== undefined) hidden_counts[reason] = int(n, `hidden_counts.${reason}`);
  }
  return {
    out: { format: TEXTLAYER_FORMAT, pdf_sha256: h.pdf_sha256, nonce: h.nonce, pages: encodedPages, status: h.status, hidden_counts },
    pageSet: new Set(encodedPages.map((p) => p[0])),
  };
}

/** Encodes a whole file to its JSON text (appendix §B.1). Throws `CodecError` on invalid input. */
export function encode(file: TextlayerFile): string {
  if (!Array.isArray(file.regions)) throw new CodecError('invalid regions');
  const { out, pageSet } = encodeHeader(file, file.pages);
  return JSON.stringify({ ...out, regions: file.regions.map((r) => encodeRegion(r, pageSet)) });
}

/**
 * The compose child's import-mode writer (decision (d)): assembles the file JSON from the request header, pages
 * and the parent's already-encoded regions (`ComposeImportRequest.regions`), re-validating each region's page.
 */
export function encodeAssembled(header: FileHeader, pages: PageSize[], regions: EncodedRegion[]): string {
  if (!Array.isArray(regions)) throw new CodecError('invalid regions');
  const { out, pageSet } = encodeHeader(header, pages);
  for (const r of regions) {
    if (!r || typeof r !== 'object' || !pageSet.has(r.page)) throw new CodecError('region.page outside pages');
  }
  return JSON.stringify({ ...out, regions });
}

// ---------------------------------------------------------------------------------------------------------------
// Decode (shape-checked; every number must be an integer)
// ---------------------------------------------------------------------------------------------------------------

function decodeChars(v: unknown): CharRun[] | null {
  if (v === null) return null;
  if (!Array.isArray(v)) throw new CodecError('invalid chars');
  return v.map((c) => {
    if (!Array.isArray(c) || c.length !== 6 || typeof c[0] !== 'string') throw new CodecError('invalid char');
    return {
      c: c[0],
      x0: coord(c[1], 'char.x0'),
      x1: coord(c[2], 'char.x1'),
      baseline: coord(c[3], 'char.baseline'),
      size: coord(c[4], 'char.size'),
      flags: int(c[5], 'char.flags'),
    };
  });
}

function decodeLine(v: unknown): TextLine {
  if (!Array.isArray(v) || v.length !== 9 || typeof v[7] !== 'string') throw new CodecError('invalid line');
  const bbox: Bbox = [coord(v[3], 'x0'), coord(v[4], 'y0'), coord(v[5], 'x1'), coord(v[6], 'y1')];
  if (bbox[0] > bbox[2] || bbox[1] > bbox[3]) throw new CodecError('inverted line bbox');
  const hidden = int(v[2], 'hidden');
  if (hidden > HIDDEN_REASONS.length) throw new CodecError('invalid hidden');
  return { seq: int(v[0], 'seq'), dir: int(v[1], 'dir'), hidden, bbox, text: v[7], chars: decodeChars(v[8]) };
}

function decodeRegion(v: unknown, sizes: Map<number, [number, number]>): RegionRecord {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new CodecError('invalid region');
  const r = v as Record<string, unknown>;
  if (typeof r.id !== 'string' || !SHA256_RE.test(r.id)) throw new CodecError('invalid region.id');
  const page = int(r.page, 'region.page', 1);
  const pageSize = sizes.get(page);
  if (!pageSize) throw new CodecError('region.page outside pages');
  if (typeof r.placement !== 'string' || !PLACEMENTS.has(r.placement)) throw new CodecError('invalid placement');
  if (r.error !== null && typeof r.error !== 'string') throw new CodecError('invalid region.error');
  if (!Array.isArray(r.bbox) || r.bbox.length !== 4) throw new CodecError('invalid region.bbox');
  const bb = r.bbox.map((x, i) => coord(x, `bbox[${i}]`));
  const bbox: Bbox = [bb[0], bb[1], bb[2], bb[3]];
  if (bbox[0] > bbox[2] || bbox[1] > bbox[3]) throw new CodecError('inverted region bbox');
  if (!Array.isArray(r.lines)) throw new CodecError('invalid region.lines');
  return {
    id: r.id,
    page,
    ordinal: int(r.ordinal, 'region.ordinal'),
    bbox,
    pageSize: [pageSize[0], pageSize[1]],
    placement: r.placement as Placement,
    error: r.error as RegionErrorCode | null,
    lines: r.lines.map(decodeLine),
  };
}

/** Parses and shape-checks the JSON text of a book file. Throws `CodecError` on any defect. */
export function decode(json: string): TextlayerFile {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new CodecError('invalid JSON');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new CodecError('invalid file');
  const f = raw as Record<string, unknown>;
  if (f.format !== TEXTLAYER_FORMAT) throw new CodecError('unsupported format');
  if (typeof f.pdf_sha256 !== 'string' || !SHA256_RE.test(f.pdf_sha256)) throw new CodecError('invalid pdf_sha256');
  if (typeof f.nonce !== 'string' || !NONCE_RE.test(f.nonce)) throw new CodecError('invalid nonce');
  if (f.status !== 'ok' && f.status !== 'partial') throw new CodecError('invalid status');
  if (!Array.isArray(f.pages) || !Array.isArray(f.regions)) throw new CodecError('invalid pages or regions');
  const sizes = new Map<number, [number, number]>();
  const pages: PageSize[] = f.pages.map((p) => {
    if (!Array.isArray(p) || p.length !== 3) throw new CodecError('invalid page');
    const page = int(p[0], 'page.page', 1);
    const width = int(p[1], 'page.width');
    const height = int(p[2], 'page.height');
    if (sizes.has(page)) throw new CodecError('duplicate page');
    sizes.set(page, [width, height]);
    return { page, width, height };
  });
  const hidden_counts: Record<string, number> = {};
  if (f.hidden_counts !== undefined) {
    if (!f.hidden_counts || typeof f.hidden_counts !== 'object' || Array.isArray(f.hidden_counts)) throw new CodecError('invalid hidden_counts');
    for (const [k, n] of Object.entries(f.hidden_counts as Record<string, unknown>)) {
      if (!HIDDEN_SET.has(k)) continue;
      hidden_counts[k] = int(n, `hidden_counts.${k}`);
    }
  }
  return {
    format: TEXTLAYER_FORMAT,
    pdf_sha256: f.pdf_sha256,
    nonce: f.nonce,
    pages,
    status: f.status,
    hidden_counts,
    regions: f.regions.map((r) => decodeRegion(r, sizes)),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// `<name>.textlayer.json.gz` (compose child only, R1)
// ---------------------------------------------------------------------------------------------------------------

/** gzip of the UTF-8 JSON. */
export function encodeTextlayerGz(file: TextlayerFile): Buffer {
  return gzipSync(Buffer.from(encode(file), 'utf8'));
}

export type TextlayerReadResult = { status: 'ok'; file: TextlayerFile; jsonBytes: number } | { status: 'unreadable' };

/**
 * The compose child reader (appendix §A, §B.5): a compressed size over `TEXTLAYER_GZ_MAX_READ`, a decompressed size
 * over `TEXTLAYER_GZ_MAX_OUTPUT`, invalid gzip or JSON, a shape defect, or (with `bind`) a header whose
 * `pdf_sha256` or `nonce` differs (NEW-2) all return `unreadable`; nothing throws.
 */
export function readTextlayerGz(buf: Buffer, bind?: { pdf_sha256: string; nonce: string }): TextlayerReadResult {
  if (buf.length > TEXTLAYER_GZ_MAX_READ) return { status: 'unreadable' };
  let json: Buffer;
  try {
    json = gunzipSync(buf, { maxOutputLength: TEXTLAYER_GZ_MAX_OUTPUT });
  } catch {
    return { status: 'unreadable' };
  }
  let file: TextlayerFile;
  try {
    file = decode(json.toString('utf8'));
  } catch {
    return { status: 'unreadable' };
  }
  if (bind && (file.pdf_sha256 !== bind.pdf_sha256 || file.nonce !== bind.nonce)) return { status: 'unreadable' };
  return { status: 'ok', file, jsonBytes: json.length };
}

// ---------------------------------------------------------------------------------------------------------------
// Frame and regionId (appendix §B.2). These take POINTS (Docling's bbox), not tenths: the id frame is 0.5 pt.
// ---------------------------------------------------------------------------------------------------------------

/** Rounds to 0.5 pt (the regionId frame). */
export function roundHalf(v: number): number {
  if (!Number.isFinite(v)) throw new CodecError('non-finite coordinate');
  return Math.round(v * 2) / 2;
}

/**
 * A Docling `BOTTOMLEFT` bbox (`t > b`, measured from the page bottom) to the top-left frame with the Docling page
 * height: `t' = H - t`, `b' = H - b`. P1 applies it before rounding and hashing; P2 never flips.
 */
export function flipBottomLeft(bbox: Bbox, pageHeight: number): Bbox {
  const [l, t, r, b] = bbox;
  for (const v of [l, t, r, b, pageHeight]) if (!Number.isFinite(v)) throw new CodecError('non-finite coordinate');
  return [l, pageHeight - t, r, pageHeight - b];
}

/**
 * `sha256(JSON.stringify([pdfSha256, page, l, t, r, b, ordinal]))` with the bbox in POINTS, top-left frame, rounded to
 * 0.5 pt (P1 hashes Docling's points; the stored tenths are `toTenths` of the same values). The delimited encoding makes `[1, 12]` and `[11, 2]` distinct; `ordinal` separates stacked pictures.
 */
export function regionId(pdfSha256: string, page: number, bbox: Bbox, ordinal: number): string {
  if (typeof pdfSha256 !== 'string' || !SHA256_RE.test(pdfSha256)) throw new CodecError('invalid pdf_sha256');
  if (!Number.isInteger(page) || page < 1) throw new CodecError('invalid page');
  if (!Number.isInteger(ordinal) || ordinal < 0) throw new CodecError('invalid ordinal');
  if (!Array.isArray(bbox) || bbox.length !== 4) throw new CodecError('invalid bbox');
  const [l, t, r, b] = bbox.map(roundHalf);
  if (l > r || t > b) throw new CodecError('inverted bbox');
  return createHash('sha256').update(JSON.stringify([pdfSha256, page, l, t, r, b, ordinal])).digest('hex');
}
