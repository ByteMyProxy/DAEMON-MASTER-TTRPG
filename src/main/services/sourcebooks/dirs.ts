// #273 P5: the sourcebook directories every recovery module shares (appendix §G, §5.3). Resolved once at import
// from the runtime data dir (`DATA_DIR`, see utils/dataDir.ts) and `PDF_DIR`; tests set both per file (vitest.setup.ts).
import path from 'path';
import { getDataDir } from '../../utils/dataDir.js';
import type { SwapDirs } from './editionSwap.js';

/** #333: the resolved kept-PDF directory (`PDF_DIR`, default `./pdfs`); the one home of that rule. */
export function pdfDirResolved(): string {
  return path.resolve(process.env.PDF_DIR || './pdfs');
}

export function sourcebookDirs(): SwapDirs {
  const data = getDataDir();
  return {
    cacheDir: path.resolve(`${data}/sourcebook-md`),
    stagingDir: path.resolve(`${data}/expansions/staging`),
    expansionsDir: path.resolve(`${data}/expansions`),
    pdfDir: pdfDirResolved(),
  };
}

/** #50: the rendered map crops (`<mapsDir>/<pdf_sha>/<region_id>.png`), kept apart from `SwapDirs`. */
export function mapsDir(): string {
  return path.resolve(`${getDataDir()}/maps`);
}

const OUTSIDE = 'sourcebooks: path outside its directory';

/**
 * `path.resolve(dir, file)` confined to `dir` (lexical); throws on a NUL in either part or on escape (#438). Symlinks
 * inside `dir` are followed: #453.
 */
export function confinedPath(dir: string, file: string): string {
  if (dir.includes('\0') || file.includes('\0')) throw new Error(OUTSIDE);
  const root = path.resolve(dir); // nosemgrep: path-join-resolve-traversal -- this IS the confinement check: resolved, then startsWith(root + sep)
  const p = path.resolve(root, file); // nosemgrep: path-join-resolve-traversal -- this IS the confinement check: resolved, then startsWith(root + sep)
  if (!p.startsWith(root + path.sep)) throw new Error(OUTSIDE);
  return p;
}
