// #335 (plan .omc/02_plans/resolved/issue-335.md Phases 1 and 3, C7, D1, D2): the OCR child. One request reads one
// batch of at most `OCR_BATCH` regions of one PDF: each region is rendered to an 8-bit gray crop in memory, the pixel
// pre-filter gives its verdict, and only `candidate` crops whose hash is not in `skipHashes` reach the engine, at
// most `maxEngineRuns` of them (the rest come back `capped`) and none after `OCR_CHILD_SOFT_DEADLINE_MS` (the
// batch's first region is always processed; later ids come back `unprocessed`, status `partial`). The child writes no
// file and sends no accept/reject: the parent validates the reply and decides (D2 c).
//
// Offline guarantee: the engine (tesseract.js, WASM, in a worker thread) reads its traineddata from the bundled
// `@tesseract.js-data/eng` package (`langPath`), never caches (`cacheMethod: 'none'`), gets the crop as a `Buffer`,
// and its worker thread runs `ocrWorker` (a `fetch` stub that rejects). This process installs the same stub before
// tesseract.js is loaded. mupdf, tesseract.js and `render.ts` are loaded lazily inside the handler, so the backend
// process never loads them. Status enum `['ok', 'partial', 'rejected']`: the runner's own failure is also
// `{ status: 'partial', reason }`, so the parent tells them apart by shape (`validateOcrReply`).
import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';
import { pathToFileURL } from 'url';
import {
  OCR_BATCH,
  OCR_CHILD_SOFT_DEADLINE_MS,
  OCR_CHILD_TIMEOUT_MS,
  OCR_MAX_SKIP_HASHES,
  OCR_RSS_CAP_BYTES,
  OCR_TEXT_MAX_CHARS,
} from '../caps.js';
import { SHA256_RE, type Bbox } from '../types.js';
import {
  childMain,
  resolveChildEntry,
  runIsolated,
  type ChildEntry,
  type IsolatedResult,
  type RunIsolatedOptions,
} from '../../../utils/isolatedChild.js';
import { getDataDir } from '../../../utils/dataDir.js';
import { confinedPath } from '../../sourcebooks/dirs.js';
import { engDataDir, offlineFetch, ocrWorkerPath, resolveOcrConfig, type OcrConfig } from './config.js';
import { cropHash } from './cropHash.js';
import { prefilterFeatures, prefilterVerdict } from './prefilter.js';
import type { OcrReply, OcrResult } from './reply.js';
import { OCR_OEM, OCR_PSM } from './version.js';

/** The statuses the parent accepts from the OCR child. */
export const OCR_CHILD_STATUSES: readonly string[] = ['ok', 'partial', 'rejected'];

export interface OcrRegionInput {
  /** 64-hex region id. */
  id: string;
  /** Absolute 1-based PDF page. */
  page: number;
  /** Integer tenths of a point relative to the page bounds origin. */
  bbox: Bbox;
}

export interface OcrRequest {
  /** Absolute, normalised path of the PDF (`<sha>.pdf` or this import's `<sha>.pdf.tmp`). */
  pdfPath: string;
  regions: OcrRegionInput[];
  /** Crop hashes already cached at the engine key: never sent to the engine. */
  skipHashes: string[];
  /** The batch's grant (D1): the engine runs at most this often. */
  maxEngineRuns: number;
}

const REJECTED: OcrReply = Object.freeze({ status: 'rejected', engineRuns: 0, results: [], unprocessed: [] }) as OcrReply;

/** The recognition engine as the handler uses it. */
export interface OcrEngine {
  recognize(png: Buffer): Promise<{ text: string; confidence: number }>;
  terminate(): Promise<void>;
}

export interface OcrLimits {
  /** `OCR_CHILD_SOFT_DEADLINE_MS` (tests lower it). */
  softDeadlineMs: number;
  /** Tests: the engine factory (default: tesseract.js with the offline config). */
  engine?: () => Promise<OcrEngine>;
}

export const DEFAULT_OCR_LIMITS: Readonly<OcrLimits> = Object.freeze({ softDeadlineMs: OCR_CHILD_SOFT_DEADLINE_MS });

interface TesseractWorker {
  setParameters(p: Record<string, string>): Promise<unknown>;
  recognize(image: Buffer): Promise<{ data: { text: string; confidence: number } }>;
  terminate(): Promise<unknown>;
}

/**
 * Starts one tesseract.js worker with `options` (normally `resolveOcrConfig(...)`). Rejects with the engine's error
 * text when the language data cannot be loaded (tesseract.js reports that only through `errorHandler`).
 */
export async function startOcrEngine(options: Omit<OcrConfig, 'errorHandler'>): Promise<OcrEngine> {
  const tesseract = createRequire(import.meta.url)('tesseract.js') as {
    createWorker(langs: string, oem: number, options: Record<string, unknown>): Promise<TesseractWorker>;
  };
  let fail: (e: Error) => void = () => {};
  const failed = new Promise<never>((_resolve, reject) => {
    fail = reject;
  });
  failed.catch(() => {});
  const worker = await Promise.race([
    tesseract.createWorker('eng', OCR_OEM, { ...options, errorHandler: (e: unknown) => fail(new Error(String(e))) }),
    failed,
  ]);
  await worker.setParameters({ tessedit_pageseg_mode: String(OCR_PSM) });
  return {
    async recognize(png) {
      const r = await worker.recognize(png);
      return { text: String(r.data.text ?? ''), confidence: Number(r.data.confidence) };
    },
    async terminate() {
      await worker.terminate();
    },
  };
}

function defaultEngine(): Promise<OcrEngine> {
  return startOcrEngine(resolveOcrConfig({ langDir: engDataDir(), workerPath: ocrWorkerPath() }));
}

function absoluteNormalised(p: unknown): p is string {
  return typeof p === 'string' && p.length > 0 && !p.includes('\0') && path.isAbsolute(p) && path.resolve(p) === p; // nosemgrep: path-join-resolve-traversal -- validation only: rejects any non-absolute or non-normalised path
}

function requestOk(req: Partial<OcrRequest>): req is OcrRequest {
  if (!absoluteNormalised(req.pdfPath) || !(req.pdfPath.endsWith('.pdf') || req.pdfPath.endsWith('.pdf.tmp'))) return false;
  const regions = req.regions;
  if (!Array.isArray(regions) || regions.length === 0 || regions.length > OCR_BATCH) return false;
  const ids = new Set<string>();
  for (const r of regions as unknown[]) {
    if (!r || typeof r !== 'object') return false;
    const { id, page, bbox } = r as { id?: unknown; page?: unknown; bbox?: unknown };
    if (typeof id !== 'string' || !SHA256_RE.test(id) || ids.has(id)) return false;
    ids.add(id);
    if (!Number.isInteger(page) || (page as number) < 1) return false;
    if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every((n) => typeof n === 'number' && Number.isFinite(n))) return false;
  }
  const skip = req.skipHashes;
  if (!Array.isArray(skip) || skip.length > OCR_MAX_SKIP_HASHES || !skip.every((h) => typeof h === 'string' && SHA256_RE.test(h))) return false;
  const max = req.maxEngineRuns;
  return Number.isInteger(max) && (max as number) >= 0 && (max as number) <= OCR_BATCH;
}

function clampConfidence(c: number): number {
  return Number.isFinite(c) ? Math.min(100, Math.max(0, c)) : 0;
}

/** The child's request handler (exported for in-process tests). Never throws. */
export async function handleOcrRequest(request: unknown, limits: OcrLimits = DEFAULT_OCR_LIMITS): Promise<OcrReply> {
  let fd: number | null = null;
  const closeFd = (): void => {
    if (fd === null) return;
    try {
      fs.closeSync(fd);
    } catch {
      /* already closed */
    }
    fd = null;
  };
  let engine: OcrEngine | null = null;
  try {
    if (!request || typeof request !== 'object' || Array.isArray(request)) return REJECTED;
    const req = request as Partial<OcrRequest>;
    if (!requestOk(req)) return REJECTED;
    const mupdf = await import('mupdf');
    const { renderGrayCrop } = await import('./render.js');
    let doc: InstanceType<typeof mupdf.Document>;
    try {
      const openFd = fs.openSync(req.pdfPath, 'r');
      fd = openFd;
      const st = fs.fstatSync(openFd);
      if (!st.isFile()) return REJECTED;
      const size = st.size;
      // Lazy open: mupdf reads the byte ranges it needs through the fd; the whole PDF is never held in memory.
      const stream = new mupdf.Stream({
        fileSize: () => size,
        read: (memory, offset, length, position) => fs.readSync(openFd, memory, offset, length, position),
        close: closeFd,
      });
      doc = mupdf.Document.openDocument(stream, 'application/pdf');
    } catch {
      return REJECTED;
    }
    const skip = new Set(req.skipHashes);
    const ranHashes = new Set<string>();
    const results: OcrResult[] = [];
    const unprocessed: string[] = [];
    let engineRuns = 0;
    const startedAt = Date.now();
    try {
      for (let i = 0; i < req.regions.length; i++) {
        const region = req.regions[i];
        if (i > 0 && Date.now() - startedAt >= limits.softDeadlineMs) {
          for (const r of req.regions.slice(i)) unprocessed.push(r.id);
          break;
        }
        const crop = renderGrayCrop(doc, region.page, region.bbox);
        if (!crop) continue; // in neither list: the parent charges one attempt
        const hash = cropHash(crop.gray, crop.width, crop.height);
        const v = prefilterVerdict(prefilterFeatures(crop.gray, crop.width, crop.height));
        if (v.verdict !== 'candidate' || skip.has(hash) || ranHashes.has(hash)) {
          // A hash already run in this batch comes back without text: the parent maps it to the stored result.
          results.push({ id: region.id, verdict: v.verdict, rule: v.rule, cropHash: hash });
          continue;
        }
        if (engineRuns >= req.maxEngineRuns) {
          results.push({ id: region.id, verdict: 'capped', rule: 'capped', cropHash: hash });
          continue;
        }
        engineRuns++;
        try {
          engine ??= await (limits.engine ?? defaultEngine)();
          const r = await engine.recognize(crop.png);
          results.push({
            id: region.id, verdict: 'candidate', rule: v.rule, cropHash: hash,
            confidence: clampConfidence(r.confidence), text: String(r.text).slice(0, OCR_TEXT_MAX_CHARS),
          });
          // Only a hash the engine produced a pushed text result for may come back as a no-output candidate later in
          // the batch, so it is recorded after the push (a throw above leaves it unrecorded).
          ranHashes.add(hash);
        } catch {
          // engine failure: in neither list (one attempt); the run is still counted
        }
      }
    } finally {
      doc.destroy();
    }
    return { status: unprocessed.length > 0 ? 'partial' : 'ok', engineRuns, results, unprocessed };
  } catch {
    return REJECTED;
  } finally {
    closeFd();
    if (engine) {
      try {
        await engine.terminate();
      } catch {
        /* already gone */
      }
    }
  }
}

/** `<DATA_DIR>/ocr-tmp`: the OCR child's empty working directory (created when missing). */
export function ocrTmpDir(): string {
  const dir = confinedPath(path.resolve(getDataDir()), 'ocr-tmp'); // nosemgrep: path-join-resolve-traversal -- fixed child name under the data dir, confined
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * The child entry with any bare `tsx` loader made absolute: the child's cwd is the empty `ocr-tmp` directory, where
 * a bare `--import tsx` (dev and vitest only) would not resolve.
 */
export function ocrChildEntry(): ChildEntry {
  const entry = resolveChildEntry(import.meta.url, 'ocr.child', ['--max-old-space-size=512']);
  const nodeArgs = entry.nodeArgs.map((a) => (a === 'tsx' ? pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href : a));
  return { entryPath: entry.entryPath, nodeArgs };
}

/**
 * Parent side: one batch in a fresh child (512 MiB heap, `OCR_CHILD_TIMEOUT_MS`, `OCR_RSS_CAP_BYTES`, cwd
 * `<DATA_DIR>/ocr-tmp`, statuses `['ok', 'partial', 'rejected']`). The caller holds the `childSemaphore` permit.
 */
export function runOcrChild(
  request: OcrRequest,
  opts: Partial<Pick<RunIsolatedOptions, 'log' | 'spawnImpl' | 'timeoutMs'>> = {},
): Promise<IsolatedResult<OcrReply>> {
  // WASM child (mupdf + tesseract): never wrapped in `prlimit --as` (#437, see `COMPOSE_AS_CAP_BYTES` in caps.ts)
  return runIsolated<OcrReply>(ocrChildEntry(), request, {
    timeoutMs: OCR_CHILD_TIMEOUT_MS,
    ...opts,
    stem: 'ocr.child',
    allowedStatuses: OCR_CHILD_STATUSES,
    rssCapBytes: OCR_RSS_CAP_BYTES,
    cwd: ocrTmpDir(),
  });
}

// Entry point: only when this file is the process's main module. The fetch stub goes in before tesseract.js loads.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  globalThis.fetch = offlineFetch as typeof fetch;
  childMain<unknown, OcrReply>((request) => handleOcrRequest(request));
}
