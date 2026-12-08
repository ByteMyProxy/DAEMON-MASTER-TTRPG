// #273 P5: one PDF conversion with picture-region recovery (plan §5.3; appendix §A, §B.4-B.6, §E.4, §E.5).
//
// `convertAndCompose` runs the Docling conversion inside `doclingSlot`, feeds each 50-page chunk to the text-layer
// child through the import's `ImportScheduler` (one `childSemaphore` permit per job), accumulates the regions under
// `TEXTLAYER_BOOK_MAX_BYTES` and the process-wide `parentBudget`, writes `<name>.docling.md.tmp`, releases the slot,
// then composes (child, or `composeFallback` under its own permit) and writes `<name>.md.tmp`,
// `staging/<name>.md.tmp` and `<name>.regions.json.tmp`. The derived md never crosses IPC over the cap and is dropped
// before any `indexingSlot` wait; callers hold paths only (B.6). `composeFromFiles` is the H-path / Phase R file mode.
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { markdownFileHash } from '../markdown/MarkdownExtractor.js';
import type { PdfConverter } from '../pdf/PdfConverter.js';
import { doclingHangSeen } from '../pdf/doclingHang.js';
import { MdOverCapError } from '../pdf/errors.js';
import { runTextLayer, TEXTLAYER_REQUEST_CAPS } from '../pdf/textlayer/runTextLayer.js';
import { encodeRegion, fitRegion } from '../recovery/codec.js';
import {
  DOCLING_SLOT_WAIT_MS,
  LLM_ASSIST_OVERLAY_MAX_BYTES,
  MAX_INDEX_MD_BYTES,
  OCR_IMPORT_BUDGET_MS,
  OCR_PASS_DEADLINE_MS,
  MAX_RECOVERY_PAGES,
  MAX_REGIONS_PER_BOOK,
  ROW_FEATURES_JSON_MAX,
  TEXTLAYER_BOOK_MAX_BYTES,
  parentBudget,
  regionReservationBytes,
} from '../recovery/caps.js';
import { composeFallback, composePathFor } from '../recovery/compose.js';
import { runComposeChild } from '../recovery/compose.child.js';
import { linesJsonKept } from '../recovery/linesJsonKept.js';
import { sweepOrphanAnswers } from '../recovery/llmAssist/cache.js';
import { hashFromEncoded } from '../recovery/llmAssist/hash.js';
import { overlayForEncoded, overlayForPdf } from '../recovery/llmAssist/overlay.js';
import { sweepOrphanOcr, type OcrClaims } from '../recovery/ocr/ocrStore.js';
import { runOcrChild } from '../recovery/ocr/ocr.child.js';
import { scheduleOcrPass, type OcrChildRun, type OcrPassRegion } from '../recovery/ocr/ocrPass.js';
import { ocrOverlayForPdf, overlayBytes } from '../recovery/ocr/overlay.js';
import { ocrSelectableReport } from '../recovery/ocr/targets.js';
import {
  CONVERSION_KEYS,
  NONCE_RE,
  SHA256_RE,
  conversionStamp,
  newNonce,
  type ComposeFileRequest,
  type ComposeImportRequest,
  type ComposeOcrOverlayEntry,
  type ComposeOverlayEntry,
  type ComposeRegionReport,
  type ComposeResponse,
  type EncodedRegion,
  type PageSize,
  isPartialReason,
  type PartialReason,
  type PictureRegion,
  type RegionRecord,
  type Sidecar,
  type TextlayerRequest,
} from '../recovery/types.js';
import { DOCLING_FORMAT, RECOVERY_VERSION, SIDECAR_FORMAT, TEXTLAYER_FORMAT } from '../recovery/version.js';
import { ImportScheduler, doclingSlot } from '../../utils/isolatedChild.js';
import { isDeletingName } from '../../utils/extractionGuard.js';
import type { SwapDirs, SwapPaths } from './editionSwap.js';
import { swapPaths } from './editionSwap.js';
import type { PdfStore } from './pdfStore.js';
import { runQueued } from './queuedIds.js';
import { readSidecar, carryPhaseRFields } from './sidecar.js';

export interface ConversionDeps {
  db: { getDatabase(): Database.Database };
  dirs: SwapDirs;
  pdfStore: PdfStore;
  converter: PdfConverter;
  /** Fixed log lines only; default `console.log`. */
  log?: (line: string) => void;
}

/** Synchronous: replaces the region rows of `docId` with this conversion's regions (called inside a transaction). */
export type RegionRowsWriter = (docId: string) => void;

export interface ConversionOk {
  status: 'ok';
  nonce: string;
  textlayerStatus: 'ok' | 'partial';
  partialReasons: PartialReason[];
  compose: 'ok' | 'fallback';
  /** UTF-8 bytes of the derived md at `paths.md.tmp`. */
  derivedMdBytes: number;
  paths: SwapPaths;
  sidecar: Sidecar & Record<string, unknown>;
  writeRegionRows: RegionRowsWriter;
}

export type ConversionOutcome = ConversionOk | { status: 'busy' } | { status: 'over_cap' };

export type FileComposeOutcome =
  | ConversionOk
  | { status: 'unreadable' | 'over_cap' | 'timeout' | 'rss' | 'crash' | 'protocol' | 'queue_timeout' | 'budget' };

// ---------------------------------------------------------------------------------------------------------------
// Accumulator (appendix §A: book cap, parent budget, region cap)
// ---------------------------------------------------------------------------------------------------------------

/** Exported for #336 harness. */
export class RegionAccumulator {
  readonly regions = new Map<string, RegionRecord>();
  readonly pages = new Map<number, PageSize>();
  readonly reasons = new Set<PartialReason>();
  readonly hiddenCounts: Record<string, number> = {};
  readonly mismatchPages = new Set<number>();
  private bookBytes = 0;
  private reserved = 0;

  admit(record: RegionRecord): void {
    // A record-count cap (security run-1): past it a region is counted (partial reason) but never stored, so the
    // records, the compose IPC request and the region rows stay at MAX_REGIONS_PER_BOOK whatever the PDF holds. Its
    // dm:pic token, if any, is removed by compose like any token without a block.
    if (this.regions.size >= MAX_REGIONS_PER_BOOK && !this.regions.has(record.id)) {
      this.reasons.add('regions');
      return;
    }
    const book = fitRegion(record, (bytes) => {
      if (this.bookBytes + bytes > TEXTLAYER_BOOK_MAX_BYTES) return false;
      this.bookBytes += bytes;
      return true;
    }, 'book');
    if (book.partialReason) this.reasons.add(book.partialReason);
    const budget = fitRegion(record, (bytes) => {
      const r = regionReservationBytes(bytes);
      if (!parentBudget.reserve(r)) return false;
      this.reserved += r;
      return true;
    }, 'parent_budget');
    if (budget.partialReason) this.reasons.add(budget.partialReason);
    if (record.error === 'page_box_mismatch') this.mismatchPages.add(record.page);
    this.regions.set(record.id, record);
  }

  addHidden(counts: Record<string, number>): void {
    for (const [k, n] of Object.entries(counts)) {
      if (typeof n === 'number' && Number.isInteger(n) && n > 0) this.hiddenCounts[k] = (this.hiddenCounts[k] ?? 0) + n;
    }
  }

  releaseBudget(): void {
    parentBudget.release(this.reserved);
    this.reserved = 0;
  }

  get status(): 'ok' | 'partial' {
    return this.reasons.size > 0 ? 'partial' : 'ok';
  }
}

/** Exported for #336 harness. */
export function toRecord(pr: PictureRegion, lines: RegionRecord['lines'], error: RegionRecord['error'], placement: RegionRecord['placement']): RegionRecord {
  return { id: pr.id, page: pr.page, ordinal: pr.ordinal, bbox: pr.bbox, pageSize: pr.pageSize, placement, error, lines };
}

/** The `onChunk` hook (appendix §E.5): one text-layer job per chunk with regions; never throws. Exported for #336 harness. */
export function makeOnChunk(acc: RegionAccumulator, scheduler: ImportScheduler, log: (l: string) => void) {
  return async (chunkBuffer: Buffer, pageOffset: number, regions: PictureRegion[], pageSizes: PageSize[]): Promise<void> => {
    try {
      for (const ps of pageSizes) if (!acc.pages.has(ps.page)) acc.pages.set(ps.page, ps);
      if (regions.length === 0) return;
      if (pageOffset >= MAX_RECOVERY_PAGES) {
        acc.reasons.add('pages');
        for (const r of regions) acc.admit(toRecord(r, [], 'pages', 'page_end'));
        return;
      }
      const sizeOf = new Map(pageSizes.map((p) => [p.page, p]));
      const byPage = new Map<number, PictureRegion[]>();
      for (const r of regions) {
        if (r.page - pageOffset > MAX_RECOVERY_PAGES - pageOffset || r.page > MAX_RECOVERY_PAGES) {
          acc.reasons.add('pages');
          acc.admit(toRecord(r, [], 'pages', 'page_end'));
          continue;
        }
        let list = byPage.get(r.page);
        if (!list) byPage.set(r.page, (list = []));
        list.push(r);
      }
      if (byPage.size === 0) return;
      const request: TextlayerRequest = {
        chunk: chunkBuffer,
        pageOffset,
        pages: [...byPage.entries()].sort((a, b) => a[0] - b[0]).map(([page, list]) => {
          const size = sizeOf.get(page) ?? acc.pages.get(page);
          return {
            page,
            doclingWidth: size?.width ?? list[0].pageSize[0],
            doclingHeight: size?.height ?? list[0].pageSize[1],
            regions: list.map((r) => ({ id: r.id, bbox: r.bbox })),
          };
        }),
        caps: TEXTLAYER_REQUEST_CAPS,
      };
      const result = await runTextLayer(request, { scheduler });
      for (const reason of result.reasons) acc.reasons.add(reason);
      for (const [page, w, h] of result.pages) acc.pages.set(page, { page, width: w, height: h });
      const replies = new Map(result.regions.map((r) => [r.id, r]));
      for (const list of byPage.values()) {
        for (const pr of list) {
          const reply = replies.get(pr.id);
          if (!reply) {
            acc.reasons.add('protocol');
            acc.admit(toRecord(pr, [], 'protocol', 'page_end'));
            continue;
          }
          acc.addHidden(reply.hidden_counts);
          const error = reply.error ?? pr.error ?? null;
          const placement = error !== null ? 'page_end' : pr.placement;
          acc.admit(toRecord(pr, reply.lines, error, placement));
        }
      }
    } catch {
      acc.reasons.add('crash');
      for (const r of regions) if (!acc.regions.has(r.id)) acc.admit(toRecord(r, [], 'crash', 'page_end'));
      log('[import] text-layer chunk failed');
    }
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Region rows (plan §5.3; appendix §A ROW_* caps)
// ---------------------------------------------------------------------------------------------------------------

function synthesizedReport(r: RegionRecord): ComposeRegionReport {
  const visible = r.lines.filter((l) => l.hidden === 0).length;
  return {
    id: r.id,
    page: r.page,
    ordinal: r.ordinal,
    cls: 'unknown',
    confidence: 'low',
    outcome: r.error !== null ? 'error' : visible > 0 ? 'lines_low' : 'no_text',
    placement: r.error !== null ? 'page_end' : r.placement,
    hidden_count: r.lines.length - visible,
    features: null,
    kept_hash: null,
  };
}

/** A report's `kept_hash` when it is a 64-hex string, else null (the column CHECK would abort the transaction). */
function keptHashOf(report: ComposeRegionReport): string | null {
  const k: unknown = report.kept_hash;
  return typeof k === 'string' && SHA256_RE.test(k) ? k : null;
}

/** #335: the OCR overlay for a compose, in the bytes the LLM overlay left; a DB failure composes without one (fixed log). */
function safeOcrOverlay(db: Database.Database, sha: string, llm: ComposeOverlayEntry[], log: (l: string) => void): ComposeOcrOverlayEntry[] {
  try {
    return ocrOverlayForPdf(db, sha, LLM_ASSIST_OVERLAY_MAX_BYTES - overlayBytes(llm));
  } catch {
    log('[ocr] overlay unavailable');
    return [];
  }
}

/** #332: the overlay for a compose; a DB failure composes without one (fixed log). */
function safeOverlay(get: () => ComposeOverlayEntry[], log: (l: string) => void): ComposeOverlayEntry[] {
  try {
    return get();
  } catch {
    log('[llm-assist] overlay unavailable');
    return [];
  }
}

/**
 * Builds the synchronous region-row writer for a conversion (replace semantics, caps re-checked in code). Only the
 * regions in `linesJsonKept(encoded)` get `lines_json` and a `content_hash` (#332 F3: the import overlay uses the
 * same walk); the others are stored `error` with both NULL. Fresh rows carry `llm_note` NULL. The transaction ends
 * with the orphan-answer sweep (S5). `linesLimits`: tests lower the caps.
 */
export function makeRegionRowsWriter(
  db: { getDatabase(): Database.Database },
  encoded: EncodedRegion[],
  reports: ComposeRegionReport[] | undefined,
  records: Map<string, RegionRecord>,
  linesLimits?: { rowMax: number; docMax: number },
  claims: OcrClaims = {},
): RegionRowsWriter {
  const reportById = new Map((reports ?? []).map((r) => [r.id, r]));
  return (docId: string) => {
    const database = db.getDatabase();
    const del = database.prepare('DELETE FROM document_picture_regions WHERE document_id = ?');
    const ins = database.prepare(
      `INSERT INTO document_picture_regions
         (document_id, id, page, ordinal, bbox_json, class, outcome, placement, hidden_count, features_json, lines_json, recovery_version,
          content_hash, kept_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const keptLines = linesJsonKept(encoded, linesLimits);
    database.transaction(() => {
      del.run(docId);
      for (const e of encoded) {
        const record = records.get(e.id);
        const report = reportById.get(e.id) ?? (record ? synthesizedReport(record) : null);
        if (!report) continue;
        let outcome: string = report.outcome;
        let featuresJson = JSON.stringify(report.features ?? {});
        if (Buffer.byteLength(featuresJson) > ROW_FEATURES_JSON_MAX) featuresJson = '{}';
        let linesJson: string | null = null;
        let contentHash: string | null = null;
        if (keptLines.has(e.id)) {
          linesJson = JSON.stringify(e.lines);
          contentHash = hashFromEncoded(e.lines);
        } else {
          outcome = 'error';
        }
        ins.run(
          docId, e.id, e.page, e.ordinal, JSON.stringify(e.bbox), report.cls, outcome, report.placement,
          report.hidden_count, featuresJson, linesJson, RECOVERY_VERSION, contentHash, keptHashOf(report),
        );
      }
      sweepOrphanAnswers(database);
      // #335 (C4): OCR mappings of old region ids and orphan results go with them (claims keep in-flight shas).
      // Keep this sweep after the inserts above: Phase D releases its PDF claim before calling this writer
      // (startupRecovery.ts), so the new region rows are what keep this book's OCR mappings alive.
      sweepOrphanOcr(database, claims);
    })();
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Companion files
// ---------------------------------------------------------------------------------------------------------------

/**
 * Unlinks the five `.tmp` companions of a name (exact suffixes, appendix §G.2), the three `.llm.tmp` files of a
 * live LLM patch (#332 A12) and the two `.ocr` temp files of a second (OCR) compose (#335: `<name>.md.tmp.ocr` and
 * `staging/<name>.md.tmp.ocr`); never throws. A crash between the write and the rename/unlink of the `.ocr` files can
 * leave them on disk; they are never read and are removed by the next `unlinkTmpCompanions` for that name, by
 * `editionSwap.unlinkTmps`, or at boot by `sweepTmpFiles` (Phase S).
 */
export function unlinkTmpCompanions(dirs: SwapDirs, name: string): void {
  const p = swapPaths(dirs, name);
  const llmTmp = [p.md.final, p.sidecar.final, p.staging.final].map((f) => `${f}.llm.tmp`);
  const ocrTmp = [p.md.tmp, p.staging.tmp].map((f) => `${f}.ocr`);
  for (const f of [p.docling.tmp, p.textlayer.tmp, p.sidecar.tmp, p.md.tmp, p.staging.tmp, ...llmTmp, ...ocrTmp]) {
    try {
      fs.unlinkSync(f);
    } catch {
      /* absent */
    }
  }
}

function writeDerived(p: SwapPaths, md: string): number {
  const bytes = Buffer.byteLength(md);
  if (bytes > MAX_INDEX_MD_BYTES) return bytes;
  fs.mkdirSync(path.dirname(p.md.tmp), { recursive: true });
  fs.mkdirSync(path.dirname(p.staging.tmp), { recursive: true });
  fs.writeFileSync(p.md.tmp, md);
  fs.writeFileSync(p.staging.tmp, md);
  return bytes;
}

/**
 * #333: where a sidecar's conversion keys come from. A full conversion stamps its converter's `kind`; file mode
 * composes from the OLD conversion outputs, so it carries the previous sidecar's conversion keys (absent stays absent).
 */
type SidecarConversion = { kind: string | undefined; log: (line: string) => void } | { carry: Record<string, unknown> };

let kindMissingLogged = false;

/** Copies only the `CONVERSION_KEYS` that `from` holds as own primitive (string / number) values. */
function pickConversion(from: Record<string, unknown>): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const k of CONVERSION_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(from, k)) continue;
    const v = from[k];
    if (typeof v === 'string' || typeof v === 'number') out[k] = v;
  }
  return out;
}

function buildSidecar(input: {
  pdfSha: string;
  nonce: string;
  mdTmpPath: string;
  counts: Record<string, number>;
  hiddenCounts: Record<string, number>;
  mismatchPages: number;
  textlayerStatus: 'ok' | 'partial';
  partialReasons: PartialReason[];
  compose: 'ok' | 'fallback';
  suppressed: number;
  carry: Record<string, unknown> | null;
  conversion: SidecarConversion;
}): Sidecar & Record<string, unknown> {
  const md = fs.readFileSync(input.mdTmpPath, 'utf8');
  // The conversion keys are assigned below (stamped or carried).
  const sc: Sidecar & Record<string, unknown> = {
    format: SIDECAR_FORMAT,
    pdf_sha256: input.pdfSha,
    nonce: input.nonce,
    recovery_version: RECOVERY_VERSION,
    md_sha: markdownFileHash(md),
    counts: input.counts,
    hidden_counts: input.hiddenCounts,
    page_box_mismatch_pages: input.mismatchPages,
    textlayer_status: input.textlayerStatus,
    partial_reasons: input.partialReasons,
    compose: input.compose,
    suppressed_content_words: input.suppressed,
  };
  const conv = input.conversion;
  if ('carry' in conv) {
    Object.assign(sc, pickConversion(conv.carry));
  } else if (typeof conv.kind === 'string') {
    Object.assign(sc, conversionStamp(conv.kind));
  } else {
    // A converter with no `kind` at runtime (an old mock): the two formats only, so the sidecar reads as the baseline.
    sc.docling_format = DOCLING_FORMAT;
    sc.textlayer_format = TEXTLAYER_FORMAT;
    if (!kindMissingLogged) {
      kindMissingLogged = true;
      conv.log('[conversion] converter kind missing');
    }
  }
  carryPhaseRFields(sc, input.carry);
  return sc;
}

// ---------------------------------------------------------------------------------------------------------------
// Full conversion (fresh import, H path full conversion, swap step 2, Phase R O10)
// ---------------------------------------------------------------------------------------------------------------

export interface ConvertInput {
  /** The row id (queued stage while waiting on `doclingSlot`). */
  id: string;
  name: string;
  /** The uploaded (or kept) PDF; `pdfStore.stage` copies it into `<sha>.pdf.tmp` and retains the sha. */
  pdfPath: string;
  pdfSha: string;
  /** The previous sidecar's `phase_r_*` fields when the hash is unchanged (R4); null resets them. */
  carry?: Record<string, unknown> | null;
  /**
   * #333: the previous sidecar's nonce, passed ONLY by a same-sha re-conversion (Phase D, Phase R O10) after checking
   * `sc.pdf_sha256 === pdfSha`, so unchanged Docling output gives a byte-identical derived md. Used only when it
   * matches `NONCE_RE`; otherwise a fresh nonce is drawn. Never pass it across a different sha.
   */
  nonce?: string;
  /** #333: the `doclingSlot` wait; default `DOCLING_SLOT_WAIT_MS` (Phase D passes `PHASE_D_SLOT_WAIT_MS`). */
  slotWaitMs?: number;
  /** Tests: a scheduler with lowered caps. */
  scheduler?: ImportScheduler;
  /**
   * #430 (A12): startup Phase D and R2 only (docling-http). When the Docling hang record is set once the `doclingSlot`
   * is held (e.g. an import timed out during the slot wait), return `busy` without converting. Import and swap never
   * pass it.
   */
  stopOnDoclingHang?: boolean;
}

/**
 * Converts and composes into the `.tmp` companions. `busy` = `doclingSlot` wait timeout; `over_cap` = the Docling
 * or derived md passed `MAX_INDEX_MD_BYTES` (or compose and its fallback both timed out in the queue). Throws on a
 * converter failure. Always retains `pdfSha` in `pdfStore` (the caller releases) and releases the parent budget.
 */
export async function convertAndCompose(deps: ConversionDeps, input: ConvertInput): Promise<ConversionOutcome> {
  const log = deps.log ?? ((l: string) => console.log(l)); // nosemgrep: console-log-express
  const p = swapPaths(deps.dirs, input.name);
  const nonce = input.nonce !== undefined && NONCE_RE.test(input.nonce) ? input.nonce : newNonce();
  const scheduler = input.scheduler ?? new ImportScheduler();
  const acc = new RegionAccumulator();
  await deps.pdfStore.stage(input.pdfSha, input.pdfPath);
  try {
    // Docling + text layer under doclingSlot (O19); the md is written and dropped before the release.
    const converted = await runQueued(input.id, doclingSlot, async () => {
      if (input.stopOnDoclingHang && doclingHangSeen()) return { over: false as const, hang: true as const };
      let result;
      try {
        result = await deps.converter.convert(input.pdfPath, {
          pdfSha256: input.pdfSha,
          nonce,
          onChunk: makeOnChunk(acc, scheduler, log),
        });
      } catch (err) {
        if (err instanceof MdOverCapError) return { over: true as const, hang: false as const }; // Docling or the mupdf fallback (#423)
        throw err;
      }
      const md = result.markdown;
      if (Buffer.byteLength(md) > MAX_INDEX_MD_BYTES) return { over: true as const, hang: false as const };
      for (const ps of result.pageSizes ?? []) if (!acc.pages.has(ps.page)) acc.pages.set(ps.page, ps);
      for (const r of result.regions ?? []) if (!acc.regions.has(r.id)) acc.admit(toRecord(r, [], r.error, r.placement));
      fs.mkdirSync(path.dirname(p.docling.tmp), { recursive: true });
      fs.writeFileSync(p.docling.tmp, md);
      return { over: false as const, hang: false as const };
    }, { waitMs: input.slotWaitMs ?? DOCLING_SLOT_WAIT_MS });
    if (converted.status === 'timeout') return { status: 'busy' };
    if (converted.value.hang) return { status: 'busy' };
    if (converted.value.over) return { status: 'over_cap' };
    for (const r of scheduler.reasons) acc.reasons.add(r);

    return await composeStage(deps, {
      p, nonce, scheduler, acc, pdfSha: input.pdfSha, carry: input.carry ?? null, log, docId: input.id, name: input.name,
    });
  } finally {
    acc.releaseBudget();
  }
}

async function composeStage(deps: ConversionDeps, s: {
  p: SwapPaths; nonce: string; scheduler: ImportScheduler; acc: RegionAccumulator; pdfSha: string;
  carry: Record<string, unknown> | null; log: (l: string) => void; docId: string; name: string;
}): Promise<ConversionOutcome> {
  const { p, nonce, scheduler, acc } = s;
  const records = [...acc.regions.values()];
  const pageSet = new Set(acc.pages.keys());
  for (const r of records) if (!pageSet.has(r.page)) acc.pages.set(r.page, { page: r.page, width: r.pageSize[0], height: r.pageSize[1] });
  const pages = [...acc.pages.values()].sort((a, b) => a.page - b.page);
  const encoded: EncodedRegion[] = records.map((r) => encodeRegion(r));
  const doclingBytes = fs.statSync(p.docling.tmp).size;
  const header = { pdf_sha256: s.pdfSha, nonce, status: acc.status, hidden_counts: acc.hiddenCounts };

  let composed: { md: string; response: ComposeResponse; compose: 'ok' } | { md: string; counts: Record<string, number>; compose: 'fallback' } | null = null;
  let derivedBytes = 0;
  const choice = composePathFor(doclingBytes);
  if (choice.run === 'fallback') acc.reasons.add(choice.partialReason);

  let overlay: ComposeOverlayEntry[] = [];
  if (choice.run === 'child') {
    overlay = safeOverlay(() => overlayForEncoded(deps.db.getDatabase(), { docId: s.docId, regions: encoded }), s.log);
    // #335 (C5): the first compose always gets the cached OCR overlay of this PDF (shared budget, LLM first)
    const ocrOverlay = safeOcrOverlay(deps.db.getDatabase(), s.pdfSha, overlay, s.log);
    const request: ComposeImportRequest = {
      mode: 'import', doclingMdPath: p.docling.tmp, header, pages, regions: encoded, gzTmpPath: p.textlayer.tmp, version: RECOVERY_VERSION, nonce,
      overlay, ocrOverlay,
    };
    const job = await scheduler.run(async () => {
      const r = await runComposeChild(request);
      if (r.status === 'ok' && typeof r.md === 'string') derivedBytes = writeDerived(p, r.md);
      return r;
    });
    if (job.status === 'skipped') acc.reasons.add(job.reason);
    if (job.status === 'ok') {
      const r = job.value;
      if (r.status === 'ok' && typeof r.md === 'string') {
        if (derivedBytes > MAX_INDEX_MD_BYTES) return { status: 'over_cap' };
        // #335 (D5): the md is dropped from the kept reply (regions and counts stay), so the 9b compose-md term holds
        composed = { md: '', response: withoutMd(r), compose: 'ok' };
      } else if (r.status === 'over_cap') {
        return { status: 'over_cap' };
      } else if (r.status === 'partial') {
        acc.reasons.add(r.reason);
      } else {
        acc.reasons.add('protocol');
      }
    }
    // a queue_timeout (job skipped) or a non-ok reply falls through to the fallback under its own permit
  }

  if (composed === null) {
    const job = await scheduler.run(async () => {
      const doclingMd = fs.readFileSync(p.docling.tmp, 'utf8');
      const fb = composeFallback(doclingMd, encoded, nonce);
      if (fb.status === 'over_cap') return fb;
      derivedBytes = writeDerived(p, fb.md);
      return fb;
    });
    if (job.status === 'skipped') return { status: 'over_cap' };
    if (job.value.status === 'over_cap' || derivedBytes > MAX_INDEX_MD_BYTES) return { status: 'over_cap' };
    composed = { md: '', counts: job.value.counts, compose: 'fallback' };
  }

  // #335 (D5, E3, E4): OCR pass after a successful first compose; a second compose only when it accepted new text.
  // Both `.ocr` renames happen here, before `buildSidecar` reads `p.md.tmp`.
  if (composed.compose === 'ok') {
    const second = await ocrStage(deps, s, encoded, overlay, composed.response);
    if (second) {
      composed = { md: '', response: second.response, compose: 'ok' };
      derivedBytes = second.bytes;
    }
  }

  const response = composed.compose === 'ok' ? composed.response : null;
  const counts = response?.sidecarCounts?.counts ?? (composed.compose === 'fallback' ? composed.counts : {});
  const mismatch = response?.sidecarCounts?.page_box_mismatch_pages ?? acc.mismatchPages.size;
  const sidecar = buildSidecar({
    pdfSha: s.pdfSha, nonce, mdTmpPath: p.md.tmp, counts, hiddenCounts: response?.sidecarCounts?.hidden_counts ?? acc.hiddenCounts,
    mismatchPages: mismatch, textlayerStatus: acc.status, partialReasons: [...acc.reasons], compose: composed.compose,
    suppressed: response?.suppressedContentWords ?? 0, carry: s.carry, conversion: { kind: deps.converter.kind, log: s.log },
  });
  fs.writeFileSync(p.sidecar.tmp, JSON.stringify(sidecar));
  return {
    status: 'ok',
    nonce,
    textlayerStatus: acc.status,
    partialReasons: [...acc.reasons],
    compose: composed.compose,
    derivedMdBytes: derivedBytes,
    paths: p,
    sidecar,
    writeRegionRows: makeRegionRowsWriter(deps.db, encoded, response?.regions, acc.regions, undefined, deps.pdfStore),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// OCR stage (#335 plan Phase 4, C2, D5, E3, E4; milestone TIER 1 item 4)
// ---------------------------------------------------------------------------------------------------------------

/** Fixed text of a failed `.ocr` rename: `composeStage` ends with an error and nothing is committed. */
export const OCR_RENAME_ERROR = 'conversion: OCR temp rename failed';

function withoutMd(r: ComposeResponse): ComposeResponse {
  const { md: _md, ...rest } = r;
  return rest;
}

function unlinkQuiet(p: string): void {
  try {
    fs.unlinkSync(p);
  } catch {
    /* absent */
  }
}

/** The PDF the OCR child reads: `<sha>.pdf`, else this import's completed `<sha>.pdf.tmp`; null when neither exists. */
function ocrPdfPath(store: PdfStore, sha: string): string | null {
  try {
    const kept = path.resolve(store.pdfPath(sha)); // nosemgrep: path-join-resolve-traversal -- pdfStore confines `<PDF_DIR>/<sha>.pdf`; resolve only normalises
    if (fs.existsSync(kept)) return kept;
    if (store.canCommit(sha)) {
      const tmp = path.resolve(store.tmpPath(sha)); // nosemgrep: path-join-resolve-traversal -- pdfStore confines `<PDF_DIR>/<sha>.pdf.tmp`; resolve only normalises
      if (fs.existsSync(tmp)) return tmp;
    }
  } catch {
    /* no kept PDF */
  }
  return null;
}

/**
 * Runs the OCR pass on the first compose's selectable regions with a separate `ImportScheduler`
 * (`OCR_IMPORT_BUDGET_MS`, same `childSemaphore`; its reasons never reach `acc.reasons` or the sidecar). When the
 * pass accepted at least one new text, composes once more (file mode over this import's `.tmp` companions, same
 * nonce, OCR overlay re-read) into `p.md.tmp.ocr` and `p.staging.tmp.ocr`. Only an ok reply within
 * `MAX_INDEX_MD_BYTES` renames both over `p.md.tmp` and `p.staging.tmp`; a throw from either rename unlinks every
 * temp companion and throws `OCR_RENAME_ERROR` (never a commit with one rename done). Every other outcome keeps the
 * first compose (null). Both `.ocr` files are unlinked in `finally`.
 */
async function ocrStage(
  deps: ConversionDeps,
  s: { p: SwapPaths; nonce: string; pdfSha: string; log: (l: string) => void; name: string; docId: string },
  encoded: EncodedRegion[],
  overlay: ComposeOverlayEntry[],
  first: ComposeResponse,
): Promise<{ response: ComposeResponse; bytes: number } | null> {
  const byId = new Map(encoded.map((e) => [e.id, e]));
  const regions: OcrPassRegion[] = (first.regions ?? []).filter(ocrSelectableReport).flatMap((r) => {
    const e = byId.get(r.id);
    return e ? [{ id: r.id, page: r.page, ordinal: r.ordinal, bbox: e.bbox, cls: r.cls, outcome: r.outcome }] : [];
  });
  if (regions.length === 0) return null;
  const pdfPath = ocrPdfPath(deps.pdfStore, s.pdfSha);
  if (!pdfPath) return null;
  const ocrScheduler = new ImportScheduler({ budgetMs: OCR_IMPORT_BUDGET_MS });
  const runChild: OcrChildRun = async (request) => {
    const r = await ocrScheduler.run(() => runOcrChild(request));
    return r.status === 'ok' ? r.value : { status: 'skipped' };
  };
  // #437: the pass writes only while this import's row exists, its name is not being deleted, the PDF the child
  // reads is still on disk and the row is not bound to another sha
  const docSha = deps.db.getDatabase().prepare('SELECT pdf_source_hash FROM documents WHERE id = ?');
  const live = (): boolean => {
    const row = docSha.get(s.docId) as { pdf_source_hash: string | null } | undefined;
    return row !== undefined && !isDeletingName(s.name) && fs.existsSync(pdfPath)
      && (row.pdf_source_hash === null || row.pdf_source_hash === s.pdfSha);
  };
  const summary = await scheduleOcrPass(
    { db: deps.db, log: s.log },
    { pdfSha: s.pdfSha, pdfPath, regions, runChild, deadlineAt: Date.now() + OCR_PASS_DEADLINE_MS, live },
  );
  if (summary.accepted === 0) return null;

  const { p } = s;
  const mdOcr = `${p.md.tmp}.ocr`;
  const stagingOcr = `${p.staging.tmp}.ocr`;
  const request: ComposeFileRequest = {
    mode: 'file', doclingMdPath: p.docling.tmp, gzPath: p.textlayer.tmp, version: RECOVERY_VERSION, nonce: s.nonce, expectSha: s.pdfSha,
    overlay, ocrOverlay: safeOcrOverlay(deps.db.getDatabase(), s.pdfSha, overlay, s.log),
  };
  let bytes = 0;
  let written = false;
  try {
    const job = await ocrScheduler.run(async () => {
      const r = await runComposeChild(request);
      if (r.status === 'ok' && typeof r.md === 'string') {
        bytes = Buffer.byteLength(r.md);
        if (bytes <= MAX_INDEX_MD_BYTES) {
          try {
            fs.writeFileSync(mdOcr, r.md);
            fs.writeFileSync(stagingOcr, r.md);
            written = true;
          } catch {
            written = false;
          }
        }
      }
      return r;
    });
    if (job.status !== 'ok') return null;
    const r = job.value;
    if (r.status !== 'ok' || typeof r.md !== 'string' || !written) return null;
    try {
      fs.renameSync(mdOcr, p.md.tmp);
      fs.renameSync(stagingOcr, p.staging.tmp);
    } catch {
      unlinkTmpCompanions(deps.dirs, s.name);
      s.log('[ocr] temp rename failed');
      throw new Error(OCR_RENAME_ERROR);
    }
    return { response: withoutMd(r), bytes };
  } finally {
    unlinkQuiet(mdOcr);
    unlinkQuiet(stagingOcr);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// File mode (appendix §B.5, §H.2, §J.4): no Docling, no mupdf
// ---------------------------------------------------------------------------------------------------------------

export interface FileComposeInput {
  name: string;
  /** The upload sha on the H path, the row's `pdf_source_hash` in Phase R. */
  expectSha: string;
  scheduler?: ImportScheduler;
}

/**
 * Composes `<name>.docling.md` + `<name>.textlayer.json.gz` in the compose child (header bound to `expectSha` and the
 * sidecar nonce) and writes `<name>.md.tmp`, `staging/<name>.md.tmp` and `<name>.regions.json.tmp`. A non-`ok`
 * outcome releases its permit before returning, so the caller's full conversion never waits behind it (fix 3).
 */
export async function composeFromFiles(deps: ConversionDeps, input: FileComposeInput): Promise<FileComposeOutcome> {
  const p = swapPaths(deps.dirs, input.name);
  const previous = readSidecar(p.sidecar.final);
  if (!previous || typeof previous.nonce !== 'string' || previous.pdf_sha256 !== input.expectSha) return { status: 'unreadable' };
  if (!fs.existsSync(p.docling.final) || !fs.existsSync(p.textlayer.final)) return { status: 'unreadable' };
  const nonce = previous.nonce;
  const scheduler = input.scheduler ?? new ImportScheduler();
  const log = deps.log ?? ((l: string) => console.log(l)); // nosemgrep: console-log-express
  const overlay = safeOverlay(() => overlayForPdf(deps.db.getDatabase(), input.expectSha), log);
  // #335 (C5, A9): the cached OCR text of this PDF (Phase O fills it) applies at this compose; no OCR pass here
  const ocrOverlay = safeOcrOverlay(deps.db.getDatabase(), input.expectSha, overlay, log);
  let derivedBytes = 0;
  const job = await scheduler.run(async () => {
    const r = await runComposeChild({
      mode: 'file', doclingMdPath: p.docling.final, gzPath: p.textlayer.final, version: RECOVERY_VERSION, nonce, expectSha: input.expectSha,
      overlay, ocrOverlay,
    });
    if (r.status === 'ok' && typeof r.md === 'string') derivedBytes = writeDerived(p, r.md);
    return r;
  });
  if (job.status === 'skipped') return { status: job.reason };
  const r = job.value;
  if (r.status === 'partial') return { status: r.reason };
  if (r.status !== 'ok' || typeof r.md !== 'string') return { status: r.status === 'over_cap' ? 'over_cap' : 'unreadable' };
  if (derivedBytes > MAX_INDEX_MD_BYTES) return { status: 'over_cap' };
  const partialReasons = Array.isArray(previous.partial_reasons) ? previous.partial_reasons.filter(isPartialReason) : [];
  const sidecar = buildSidecar({
    pdfSha: input.expectSha, nonce, mdTmpPath: p.md.tmp, counts: r.sidecarCounts?.counts ?? {},
    hiddenCounts: r.sidecarCounts?.hidden_counts ?? previous.hidden_counts ?? {},
    mismatchPages: r.sidecarCounts?.page_box_mismatch_pages ?? previous.page_box_mismatch_pages ?? 0,
    textlayerStatus: previous.textlayer_status === 'partial' ? 'partial' : 'ok', partialReasons, compose: 'ok',
    suppressed: r.suppressedContentWords ?? 0, carry: previous, conversion: { carry: previous },
  });
  fs.writeFileSync(p.sidecar.tmp, JSON.stringify(sidecar));
  const reports = r.regions ?? [];
  return {
    status: 'ok',
    nonce,
    textlayerStatus: sidecar.textlayer_status,
    partialReasons,
    compose: 'ok',
    derivedMdBytes: derivedBytes,
    paths: p,
    sidecar,
    writeRegionRows: makeFileRegionRowsWriter(deps.db, reports, deps.pdfStore),
  };
}

/**
 * The file-mode region-row writer: the region rows (bbox, lines, content hash) already exist for that row; only the
 * classification columns and `kept_hash` are refreshed from the reports. `llm_note` is kept, except that a
 * `kept_mismatch` whose new `kept_hash` equals `content_hash` is cleared (#332 F2). Ends with the orphan sweep (S5).
 */
export function makeFileRegionRowsWriter(db: { getDatabase(): Database.Database }, reports: ComposeRegionReport[], claims: OcrClaims = {}): RegionRowsWriter {
  return (docId) => {
    const database = db.getDatabase();
    const upd = database.prepare(
      `UPDATE document_picture_regions SET class = ?, outcome = ?, placement = ?, hidden_count = ?, features_json = ?, recovery_version = ?,
         kept_hash = ?, llm_note = CASE WHEN llm_note = 'kept_mismatch' AND ? = content_hash THEN NULL ELSE llm_note END
       WHERE document_id = ? AND id = ?`,
    );
    database.transaction(() => {
      for (const rep of reports) {
        let featuresJson = JSON.stringify(rep.features ?? {});
        if (Buffer.byteLength(featuresJson) > ROW_FEATURES_JSON_MAX) featuresJson = '{}';
        const kept = keptHashOf(rep);
        upd.run(rep.cls, rep.outcome, rep.placement, rep.hidden_count, featuresJson, RECOVERY_VERSION, kept, kept, docId, rep.id);
      }
      sweepOrphanAnswers(database);
      sweepOrphanOcr(database, claims);
    })();
  };
}
