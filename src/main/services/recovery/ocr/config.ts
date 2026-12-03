// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 1): the offline tesseract.js configuration. The engine reads
// its traineddata from the bundled `@tesseract.js-data/eng` package (local `langPath`), never caches (`cacheMethod:
// 'none'` neither reads nor writes a file), and its worker thread runs `ocrWorker` (fetch stub). Paths must be
// absolute and normalised; a URL or a relative path is refused with fixed text.
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
import { OCR_MODEL_DIR } from './version.js';

/** Fixed rejection text of the fetch stub. */
export const OCR_OFFLINE_ERROR = 'OCR is offline';
/** The `BroadcastChannel` name `ocrWorker` announces every stub call on (tests only listen). */
export const OCR_OFFLINE_CHANNEL = 'dm-ocr-offline-fetch';
/** Fixed text of a refused path. */
export const OCR_CONFIG_PATH_ERROR = 'OCR config: path must be absolute and normalised';

export interface OcrConfig {
  langPath: string;
  workerPath: string;
  cacheMethod: 'none';
  gzip: true;
  logger: (m: unknown) => void;
  errorHandler: (e: unknown) => void;
}

/** A fetch that never makes a request. */
export function offlineFetch(..._args: unknown[]): Promise<never> {
  return Promise.reject(new Error(OCR_OFFLINE_ERROR));
}

function localPath(p: unknown): p is string {
  return typeof p === 'string' && p.length > 0 && !p.includes('\0') && path.isAbsolute(p) && path.resolve(p) === p; // nosemgrep: path-join-resolve-traversal -- validation only: rejects any non-absolute or non-normalised path
}

/**
 * The tesseract.js options, exactly `{ langPath, workerPath, cacheMethod, gzip, logger, errorHandler }`. Throws
 * `OCR_CONFIG_PATH_ERROR` for a URL-like, relative or non-normalised path. `onError` receives engine job errors
 * (tesseract.js otherwise throws them from its message handler).
 */
export function resolveOcrConfig(opts: { langDir: string; workerPath: string; onError?: (e: unknown) => void }): OcrConfig {
  if (!localPath(opts.langDir) || !localPath(opts.workerPath)) throw new Error(OCR_CONFIG_PATH_ERROR);
  const onError = opts.onError;
  return {
    langPath: opts.langDir,
    workerPath: opts.workerPath,
    cacheMethod: 'none',
    gzip: true,
    logger: () => {},
    errorHandler: (e: unknown) => onError?.(e),
  };
}

const defaultResolve = (id: string): string => createRequire(import.meta.url).resolve(id);

/** `<@tesseract.js-data/eng package dir>/4.0.0_best_int`. */
export function engDataDir(resolve: (id: string) => string = defaultResolve): string {
  return path.join(path.dirname(resolve('@tesseract.js-data/eng/package.json')), OCR_MODEL_DIR); // nosemgrep: path-join-resolve-traversal -- module-resolved package dir + a constant model dir; no user input
}

/** The `ocrWorker` entry next to this module: `.ts` in dev and vitest, `.js` in dist. */
export function ocrWorkerPath(moduleUrl: string = import.meta.url): string {
  const file = fileURLToPath(moduleUrl);
  return path.join(path.dirname(file), file.endsWith('.ts') ? 'ocrWorker.ts' : 'ocrWorker.js'); // nosemgrep: path-join-resolve-traversal -- this module's own directory + a fixed worker filename; no user input
}
