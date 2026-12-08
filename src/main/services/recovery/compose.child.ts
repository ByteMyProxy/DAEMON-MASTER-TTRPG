// #273 Phase 3: the compose child (appendix §B.5, §E.1, §E.7). Both modes read their inputs from files the parent
// confined, so the main process never gunzips, parses or decodes a text-layer file (R1):
// - `import`: reads the Docling md from `doclingMdPath`, assembles the file from the request's encoded regions,
//   gzips it to `gzTmpPath`, reads it back with the capped reader and composes the decoded copy, so an import
//   composes `decode(encode(x))` exactly as a later file-mode rebuild does.
// - `file`: reads the Docling md and the gz itself; the gz header must carry `expectSha` and the request nonce.
// Any unreadable, oversize or invalid input answers `{ status: 'unreadable' }`, never a throw. A derived md over
// `MAX_INDEX_MD_BYTES` answers `{ status: 'over_cap' }` without `md`, so it never crosses IPC.
//
// Run as a child entry (`runComposeChild`), this module answers one request through `childMain`; imported, it only
// exports. The appendix §B.3 grep rule applies (no locale comparison, Intl, Date or random).
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { gzipSync } from 'zlib';
import {
  COMPOSE_DOCLING_MD_MAX_BYTES,
  COMPOSE_HEAP_MB,
  COMPOSE_INPUT_MAX_BYTES,
  COMPOSE_OUTPUT_MAX_BYTES,
  COMPOSE_REGION_OPS,
  MAX_REGIONS_PER_BOOK,
  ROW_FEATURES_JSON_MAX,
  COMPOSE_TIMEOUT_MS,
  LLM_ASSIST_OVERLAY_MAX_BYTES,
  MAX_INDEX_MD_BYTES,
  OCR_MAX_LINES,
  OCR_TEXT_MAX_CHARS,
} from './caps.js';
import { decode, encodeAssembled, readTextlayerGz } from './codec.js';
import { compose } from './compose.js';
import { overlayLinesOk } from './llmAssist/overlayLines.js';
import {
  NONCE_RE,
  SHA256_RE,
  type ComposeFileRequest,
  type ComposeImportRequest,
  type ComposeOverlayEntry,
  type ComposeResponse,
  type EncodedRegion,
  type TextlayerFile,
} from './types.js';
import { RECOVERY_VERSION } from './version.js';
import {
  COMPOSE_STATUSES,
  childMain,
  resolveChildEntry,
  runIsolated,
  type IsolatedResult,
  type RunIsolatedOptions,
} from '../../utils/isolatedChild.js';
import { composeLimitOpts } from '../../utils/prlimit.js';

/** The caps the handler enforces; tests lower them. */
export interface ComposeLimits {
  maxIndexMdBytes: number;
  doclingMdMaxBytes: number;
  inputMaxBytes: number;
  maxRegionOps: number;
  /** The whole serialised reply (md + reports). */
  outputMaxBytes: number;
  /** A region's `features` JSON; over it the report carries `features: null`. */
  featuresMaxBytes: number;
  /** #332: total UTF-8 bytes of the overlay's lines (`LLM_ASSIST_OVERLAY_MAX_BYTES`). */
  overlayMaxBytes: number;
}

export const DEFAULT_COMPOSE_LIMITS: Readonly<ComposeLimits> = Object.freeze({
  maxIndexMdBytes: MAX_INDEX_MD_BYTES,
  doclingMdMaxBytes: COMPOSE_DOCLING_MD_MAX_BYTES,
  inputMaxBytes: COMPOSE_INPUT_MAX_BYTES,
  maxRegionOps: COMPOSE_REGION_OPS,
  outputMaxBytes: COMPOSE_OUTPUT_MAX_BYTES,
  featuresMaxBytes: ROW_FEATURES_JSON_MAX,
  overlayMaxBytes: LLM_ASSIST_OVERLAY_MAX_BYTES,
});

const UNREADABLE: ComposeResponse = { status: 'unreadable' };
const DOCLING_SUFFIXES = ['.docling.md', '.docling.md.tmp'];
const GZ_SUFFIXES = ['.textlayer.json.gz', '.textlayer.json.gz.tmp'];

/** Defence in depth (the parent confines): an absolute, normalised path with one of the fixed companion suffixes. */
function pathOk(p: unknown, suffixes: readonly string[]): p is string {
  return typeof p === 'string' && !p.includes('\0') && path.isAbsolute(p) && path.resolve(p) === p && // nosemgrep: path-join-resolve-traversal -- validation only: rejects any non-absolute or non-normalised path
    suffixes.some((s) => p.endsWith(s));
}

/** Reads a whole file of at most `max` bytes; null when missing, unreadable or larger. */
function readCapped(p: string, max: number): Buffer | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(p, 'r');
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > max) return null;
    const buf = fs.readFileSync(fd);
    return buf.length > max ? null : buf;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* already closed */
      }
    }
  }
}

type SanitisedOverlay = { entries: Map<string, { contentHash: string; lines: string[] }>; bytes: number };

const NO_OVERLAY: SanitisedOverlay = Object.freeze({ entries: new Map(), bytes: 0 }) as SanitisedOverlay;

/**
 * #332 (S4, defence in depth; the parent already filters per entry): the request's overlay, all or nothing. Any
 * invalid entry, a duplicate region id, more than `MAX_REGIONS_PER_BOOK` entries or more than `overlayMaxBytes` of
 * lines in total drops the whole overlay (never UNREADABLE). `bytes` is the UTF-8 size of every entry's lines
 * joined by newlines (the parent's budget measure).
 */
export function sanitiseOverlay(raw: unknown, limits: ComposeLimits): SanitisedOverlay {
  if (raw === undefined) return NO_OVERLAY;
  if (!Array.isArray(raw) || raw.length > MAX_REGIONS_PER_BOOK) return NO_OVERLAY;
  const entries = new Map<string, { contentHash: string; lines: string[] }>();
  let bytes = 0;
  for (const e of raw as unknown[]) {
    if (!e || typeof e !== 'object') return NO_OVERLAY;
    const { regionId, contentHash, lines } = e as Partial<ComposeOverlayEntry>;
    if (typeof regionId !== 'string' || !SHA256_RE.test(regionId) || entries.has(regionId)) return NO_OVERLAY;
    if (typeof contentHash !== 'string' || !SHA256_RE.test(contentHash)) return NO_OVERLAY;
    if (!Array.isArray(lines) || !lines.every((l) => typeof l === 'string')) return NO_OVERLAY;
    bytes += Buffer.byteLength(lines.join('\n'));
    if (bytes > limits.overlayMaxBytes) return NO_OVERLAY;
    if (!overlayLinesOk(lines)) return NO_OVERLAY;
    entries.set(regionId, { contentHash, lines: [...lines] });
  }
  return { entries, bytes };
}

type SanitisedOcrOverlay = { entries: Map<string, { lines: string[] }>; bytes: number };

const NO_OCR_OVERLAY: SanitisedOcrOverlay = Object.freeze({ entries: new Map(), bytes: 0 }) as SanitisedOcrOverlay;

/**
 * #335 (A1, defence in depth; the parent already budgets): the request's OCR overlay, all or nothing. It shares
 * `overlayMaxBytes` with the LLM overlay, starting from `llmBytes` (the LLM entries keep their place): any invalid
 * entry (region id not 64 hex or repeated, no lines, more than `OCR_MAX_LINES` lines, a line over
 * `OCR_TEXT_MAX_CHARS` or not a string), more than `MAX_REGIONS_PER_BOOK` entries, or a combined total over the cap
 * drops only the OCR list.
 */
export function sanitiseOcrOverlay(raw: unknown, limits: ComposeLimits, llmBytes: number): SanitisedOcrOverlay {
  if (raw === undefined) return NO_OCR_OVERLAY;
  if (!Array.isArray(raw) || raw.length > MAX_REGIONS_PER_BOOK) return NO_OCR_OVERLAY;
  const entries = new Map<string, { lines: string[] }>();
  let bytes = 0;
  for (const e of raw as unknown[]) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return NO_OCR_OVERLAY;
    const { regionId, lines } = e as { regionId?: unknown; lines?: unknown };
    if (typeof regionId !== 'string' || !SHA256_RE.test(regionId) || entries.has(regionId)) return NO_OCR_OVERLAY;
    if (!Array.isArray(lines) || lines.length === 0 || lines.length > OCR_MAX_LINES) return NO_OCR_OVERLAY;
    if (!lines.every((l) => typeof l === 'string' && l.length <= OCR_TEXT_MAX_CHARS)) return NO_OCR_OVERLAY;
    bytes += Buffer.byteLength((lines as string[]).join('\n'));
    if (llmBytes + bytes > limits.overlayMaxBytes) return NO_OCR_OVERLAY;
    entries.set(regionId, { lines: [...(lines as string[])] });
  }
  return { entries, bytes };
}

function respond(
  md: string, file: TextlayerFile, gzBytes: number, limits: ComposeLimits, nonce: string, overlay: SanitisedOverlay,
  ocrOverlay: SanitisedOcrOverlay = NO_OCR_OVERLAY,
): ComposeResponse {
  const result = compose(md, file, RECOVERY_VERSION, nonce, {
    maxRegionOps: limits.maxRegionOps, llmOverlay: overlay.entries, ocrOverlay: ocrOverlay.entries,
  });
  if (Buffer.byteLength(result.md) > limits.maxIndexMdBytes) return { status: 'over_cap' };
  const response: ComposeResponse = {
    status: 'ok',
    md: result.md,
    sidecarCounts: {
      counts: result.counts,
      hidden_counts: result.hidden_counts,
      page_box_mismatch_pages: result.page_box_mismatch_pages,
    },
    gzBytes,
    suppressedContentWords: result.suppressed_content_words,
    regions: result.regions.slice(0, MAX_REGIONS_PER_BOOK).map((r) =>
      r.features !== null && Buffer.byteLength(JSON.stringify(r.features)) > limits.featuresMaxBytes ? { ...r, features: null } : r,
    ),
  };
  // Reply cap: first the features go, then the reports; the md is already under MAX_INDEX_MD_BYTES.
  if (Buffer.byteLength(JSON.stringify(response)) > limits.outputMaxBytes) {
    response.regions = response.regions!.map((r) => ({ ...r, features: null }));
    if (Buffer.byteLength(JSON.stringify(response)) > limits.outputMaxBytes) delete response.regions;
  }
  return response;
}

/**
 * Keeps each encoded region that decodes on its own; a defective one becomes an empty `error: 'codec'` region at
 * `page_end` when its identity is valid, else it is left out (appendix §B.1: the child catches codec errors per
 * region). Returns null when the header or pages themselves are invalid.
 */
function sanitiseRegions(req: ComposeImportRequest): EncodedRegion[] | null {
  if (!Array.isArray(req.regions)) return null;
  try {
    encodeAssembled(req.header, req.pages, []);
  } catch {
    return null;
  }
  const out: EncodedRegion[] = [];
  for (const r of req.regions) {
    try {
      decode(encodeAssembled(req.header, req.pages, [r]));
      out.push(r);
    } catch {
      const placeholder = r && typeof r === 'object'
        ? { id: r.id, page: r.page, ordinal: r.ordinal, bbox: r.bbox, placement: 'page_end' as const, error: 'codec' as const, lines: [] }
        : null;
      if (!placeholder) continue;
      try {
        decode(encodeAssembled(req.header, req.pages, [placeholder]));
        out.push(placeholder);
      } catch {
        /* identity itself invalid: left out */
      }
    }
  }
  return out;
}

function handleImport(req: ComposeImportRequest, limits: ComposeLimits): ComposeResponse {
  if (!pathOk(req.doclingMdPath, DOCLING_SUFFIXES) || !pathOk(req.gzTmpPath, GZ_SUFFIXES)) return UNREADABLE;
  if (!req.header || typeof req.header !== 'object' || req.header.nonce !== req.nonce) return UNREADABLE;
  const mdBuf = readCapped(req.doclingMdPath, limits.doclingMdMaxBytes);
  if (!mdBuf) return UNREADABLE;
  const regions = sanitiseRegions(req);
  if (!regions) return UNREADABLE;
  const overlay = sanitiseOverlay(req.overlay, limits);
  const ocrOverlay = sanitiseOcrOverlay(req.ocrOverlay, limits, overlay.bytes);
  let gz: Buffer;
  try {
    const json = encodeAssembled(req.header, req.pages, regions);
    if (Buffer.byteLength(json) + mdBuf.length + overlay.bytes + ocrOverlay.bytes > limits.inputMaxBytes) return UNREADABLE;
    gz = gzipSync(Buffer.from(json, 'utf8'));
    fs.writeFileSync(req.gzTmpPath, gz);
  } catch {
    return UNREADABLE;
  }
  const back = readCapped(req.gzTmpPath, gz.length);
  if (!back) return UNREADABLE;
  const read = readTextlayerGz(back, { pdf_sha256: req.header.pdf_sha256, nonce: req.nonce });
  if (read.status !== 'ok') return UNREADABLE;
  return respond(mdBuf.toString('utf8'), read.file, back.length, limits, req.nonce, overlay, ocrOverlay);
}

function handleFile(req: ComposeFileRequest, limits: ComposeLimits): ComposeResponse {
  if (!pathOk(req.doclingMdPath, DOCLING_SUFFIXES) || !pathOk(req.gzPath, GZ_SUFFIXES)) return UNREADABLE;
  if (typeof req.expectSha !== 'string' || !SHA256_RE.test(req.expectSha)) return UNREADABLE;
  const mdBuf = readCapped(req.doclingMdPath, limits.doclingMdMaxBytes);
  if (!mdBuf) return UNREADABLE;
  const gz = readCapped(req.gzPath, Number.MAX_SAFE_INTEGER);
  if (!gz) return UNREADABLE;
  const read = readTextlayerGz(gz, { pdf_sha256: req.expectSha, nonce: req.nonce });
  if (read.status !== 'ok') return UNREADABLE;
  const overlay = sanitiseOverlay(req.overlay, limits);
  const ocrOverlay = sanitiseOcrOverlay(req.ocrOverlay, limits, overlay.bytes);
  if (read.jsonBytes + mdBuf.length + overlay.bytes + ocrOverlay.bytes > limits.inputMaxBytes) return UNREADABLE;
  return respond(mdBuf.toString('utf8'), read.file, gz.length, limits, req.nonce, overlay, ocrOverlay);
}

/** The child's request handler (exported for in-process tests). Never throws. */
export function handleComposeRequest(request: unknown, limits: ComposeLimits = DEFAULT_COMPOSE_LIMITS): ComposeResponse {
  try {
    if (!request || typeof request !== 'object') return UNREADABLE;
    const req = request as { mode?: unknown; version?: unknown; nonce?: unknown };
    if (req.version !== RECOVERY_VERSION || typeof req.nonce !== 'string' || !NONCE_RE.test(req.nonce)) return UNREADABLE;
    if (req.mode === 'import') return handleImport(request as ComposeImportRequest, limits);
    if (req.mode === 'file') return handleFile(request as ComposeFileRequest, limits);
    return UNREADABLE;
  } catch {
    return UNREADABLE;
  }
}

/**
 * Parent side: runs one compose job in a fresh child (1 GiB heap, `COMPOSE_TIMEOUT_MS`, compose statuses). The
 * caller holds the `childSemaphore` permit around it (appendix §E.4) and maps a failure (`timeout`, `rss`,
 * `crash`, `protocol`) per appendix §B.4/§B.5.
 */
export function runComposeChild(
  request: ComposeImportRequest | ComposeFileRequest,
  opts: Partial<Omit<RunIsolatedOptions, 'stem' | 'allowedStatuses'>> = {},
): Promise<IsolatedResult<ComposeResponse>> {
  const entry = resolveChildEntry(import.meta.url, 'compose.child', [`--max-old-space-size=${COMPOSE_HEAP_MB}`]);
  return runIsolated<ComposeResponse>(entry, request, {
    timeoutMs: COMPOSE_TIMEOUT_MS,
    // #437: `prlimit --as=COMPOSE_AS_CAP_BYTES` for the built entry when prlimit exists (never the tsx dev entry)
    ...composeLimitOpts(entry),
    ...opts,
    stem: 'compose.child',
    allowedStatuses: COMPOSE_STATUSES,
  });
}

// Entry point: only when this file is the process's main module.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  childMain<unknown, ComposeResponse>((request) => handleComposeRequest(request));
}
