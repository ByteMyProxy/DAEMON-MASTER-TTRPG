// #273 P5: the kept-PDF store (appendix §G.1, §G.3; owner decision D5). Only `<PDF_DIR>/<sha>.pdf` and
// `<sha>.pdf.tmp` are ever touched, `sha` 64 hex, confined to `PDF_DIR`. Campaign PDFs are `<uuid>.pdf` and never
// match. The in-process refcount (`retain`/`release`) spans the copy until `pdf_source_hash` is written; the `copied`
// flag is per copy attempt (hardening A), so a rename of `<sha>.pdf.tmp` happens only when this process's own copy
// stream closed without error and `<sha>.pdf` is absent.
import fs from 'fs';
import { pipeline } from 'stream/promises';
import type Database from 'better-sqlite3';
import { removeMapsFor } from '../maps/mapStore.js';
import { removeOcrFor } from '../recovery/ocr/ocrStore.js';
import { SHA256_RE } from '../recovery/types.js';
import { confinedPath } from './dirs.js';

export type StageResult = 'copied' | 'already_kept' | 'skipped';

export interface PdfStore {
  pdfPath(sha: string): string;
  tmpPath(sha: string): string;
  /** Always retains for the caller. Copies into `<sha>.pdf.tmp` unless `<sha>.pdf` exists (`already_kept`) or another import holds the `.tmp` (`skipped`). A failed copy unlinks the `.tmp`, leaves `copied` unset and throws. */
  stage(sha: string, srcPath: string): Promise<StageResult>;
  retain(sha: string): void;
  release(sha: string): void;
  /** Renames `<sha>.pdf.tmp` to `<sha>.pdf` when this process's copy completed and `<sha>.pdf` is absent; else a no-op. */
  renameTmp(sha: string): void;
  /** `<sha>.pdf` exists, or this process holds a completed copy in `<sha>.pdf.tmp`. */
  canCommit(sha: string): boolean;
  /**
   * No claim and no row with the hash -> unlink `<sha>.pdf` and `<sha>.pdf.tmp`, `<mapsDir>/<sha>/` when `mapsDir` is
   * set, and the sha's OCR rows and unreferenced OCR results (#335 D4) (synchronous).
   */
  releaseIfUnreferenced(sha: string): void;
  /** Startup (G.3): every `<64hex>.pdf.tmp`, and every `<64hex>.pdf` no row references. */
  sweepSync(): void;
  /** In-flight claim count (`retain` until the hash is written to a row); read by `sweepOrphanOcr` (#335). */
  refcount(sha: string): number;
  /** Tests only. */
  copiedFlag(sha: string): boolean;
  /** Tests only. */
  _reset(): void;
}

export interface PdfStoreDeps {
  pdfDir: string;
  db: { getDatabase(): Database.Database };
  /** #50: the map crops root; when set, `releaseIfUnreferenced` also removes `<mapsDir>/<sha>/`. */
  mapsDir?: string;
  /** Tests: the copy implementation (default: a read -> write stream pipeline). */
  copyImpl?: (src: string, dst: string) => Promise<void>;
}

const PDF_FILE_RE = /^([0-9a-f]{64})\.pdf$/;
const PDF_TMP_RE = /^([0-9a-f]{64})\.pdf\.tmp$/;

function assertSha(sha: string): void {
  if (typeof sha !== 'string' || !SHA256_RE.test(sha)) throw new Error('pdfStore: invalid sha');
}

export function createPdfStore(deps: PdfStoreDeps): PdfStore {
  const refs = new Map<string, number>();
  const copied = new Map<string, boolean>();
  const tmpHeld = new Set<string>();
  const copyImpl = deps.copyImpl ?? (async (src: string, dst: string) => {
    await pipeline(fs.createReadStream(src), fs.createWriteStream(dst));
  });

  const pdfPath = (sha: string): string => {
    assertSha(sha);
    return confinedPath(deps.pdfDir, `${sha}.pdf`);
  };
  const tmpPath = (sha: string): string => `${pdfPath(sha)}.tmp`;
  const referenced = (sha: string): boolean => {
    const row = deps.db.getDatabase()
      .prepare("SELECT 1 FROM documents WHERE pdf_source_hash = ? LIMIT 1")
      .get(sha);
    return row !== undefined && row !== null;
  };
  const unlinkQuiet = (p: string): void => {
    try {
      fs.unlinkSync(p);
    } catch {
      /* absent */
    }
  };

  return {
    pdfPath,
    tmpPath,
    retain(sha) {
      assertSha(sha);
      refs.set(sha, (refs.get(sha) ?? 0) + 1);
    },
    release(sha) {
      assertSha(sha);
      const n = (refs.get(sha) ?? 0) - 1;
      if (n <= 0) refs.delete(sha);
      else refs.set(sha, n);
    },
    async stage(sha, srcPath) {
      const final = pdfPath(sha);
      const tmp = tmpPath(sha);
      this.retain(sha);
      if (fs.existsSync(final)) return 'already_kept';
      if (tmpHeld.has(sha)) return 'skipped';
      tmpHeld.add(sha);
      copied.set(sha, false);
      try {
        fs.mkdirSync(deps.pdfDir, { recursive: true });
        await copyImpl(srcPath, tmp);
        copied.set(sha, true);
        return 'copied';
      } catch (err) {
        copied.delete(sha);
        unlinkQuiet(tmp);
        throw err;
      } finally {
        tmpHeld.delete(sha);
      }
    },
    renameTmp(sha) {
      const final = pdfPath(sha);
      const tmp = tmpPath(sha);
      if (copied.get(sha) !== true) return;
      if (fs.existsSync(final)) {
        copied.delete(sha);
        unlinkQuiet(tmp);
        return;
      }
      fs.renameSync(tmp, final);
      copied.delete(sha);
    },
    canCommit(sha) {
      return fs.existsSync(pdfPath(sha)) || copied.get(sha) === true;
    },
    releaseIfUnreferenced(sha) {
      assertSha(sha);
      if ((refs.get(sha) ?? 0) > 0) return;
      if (referenced(sha)) return;
      unlinkQuiet(pdfPath(sha));
      unlinkQuiet(tmpPath(sha));
      if (deps.mapsDir) removeMapsFor(deps.mapsDir, sha);
      try {
        removeOcrFor(deps.db.getDatabase(), sha);
      } catch {
        console.warn('[ocr] could not remove OCR rows');
      }
      copied.delete(sha);
    },
    sweepSync() {
      let names: string[];
      try {
        names = fs.readdirSync(deps.pdfDir);
      } catch {
        return;
      }
      for (const name of names) {
        const tmp = PDF_TMP_RE.exec(name);
        if (tmp) {
          unlinkQuiet(confinedPath(deps.pdfDir, name));
          continue;
        }
        const kept = PDF_FILE_RE.exec(name);
        if (kept && !referenced(kept[1])) unlinkQuiet(confinedPath(deps.pdfDir, name));
      }
    },
    refcount(sha) {
      return refs.get(sha) ?? 0;
    },
    copiedFlag(sha) {
      return copied.get(sha) === true;
    },
    _reset() {
      refs.clear();
      copied.clear();
      tmpHeld.clear();
    },
  };
}
