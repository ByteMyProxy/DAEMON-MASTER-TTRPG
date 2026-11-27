// #273 P5: `rebuildDocument` (plan §5.4; appendix §H.3), the one rebuild path for the stale same-hash upload, re-index,
// the P6 self-test retry and Phase R. It is the only acquirer of `indexingSlot` for a rebuild (its callers never hold
// a slot, H2): it waits (the id queued, `stage: 'queued'`), CASes the row to `chunking`, replaces the vectors, chunks
// and vectors from the derived md at `derivedMdPath` (read only after the acquire, B.6), then runs one synchronous
// block: the companion renames (`.tmp` -> final, the sidecar carrying the `phase_r_*` fields when the hash is
// unchanged, `<name>.md` last) and one transaction (`file_hash`, `md_cache_path`, `file_size_bytes`, region rows, the
// checks reset, `staged` when `writeStaging`, `status = 'ready'`). Every caller handles `busy` per appendix B.7.
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { rejectIfExtracting } from '../../utils/extractionGuard.js';
import { publicErrorMessage } from '../../utils/publicError.js';
import { indexingSlot } from '../../utils/isolatedChild.js';
import { markdownFileHash, type MarkdownExtractor } from '../markdown/MarkdownExtractor.js';
import type { VectorizationService } from '../rag/VectorizationService.js';
import { INDEXING_SLOT_WAIT_MS, MAX_INDEX_MD_BYTES } from '../recovery/caps.js';
import type { SwapDirs } from './editionSwap.js';
import { swapPaths } from './editionSwap.js';
import type { PdfStore } from './pdfStore.js';
import { runQueued } from './queuedIds.js';
import { carryPhaseRFields, readSidecar } from './sidecar.js';
import type { RegionRowsWriter } from './conversion.js';

export const REBUILD_ERROR_MESSAGE = 'Re-index failed. See server logs for details.';

export interface RebuildDeps {
  db: { getDatabase(): Database.Database };
  dirs: SwapDirs;
  markdownExtractor: Pick<MarkdownExtractor, 'reindexFromMarkdown'>;
  vectorService: Pick<VectorizationService, 'removeVectorsByDocumentId' | 'vectorizeDocument'>;
  pdfStore?: Pick<PdfStore, 'renameTmp'>;
  log?: (line: string) => void;
  /** #50: called once after a successful rebuild (outside every slot), e.g. to schedule the map pass. */
  onRebuilt?: (id: string) => void;
}

export interface RebuildOptions {
  /** Rewrite `staging/<name>.md` and set `game_data_status = 'staged'` (enabled rows, no `.json.disabled`). */
  writeStaging: boolean;
  /** The block nonce of the derived md (sidecar nonce), null for a legacy/plain rebuild. */
  nonce: string | null;
  /** Replaces the region rows inside the step-2 transaction (a conversion's writer). */
  writeRegionRows?: RegionRowsWriter;
  /** The PDF sha of this rebuild (renames `<sha>.pdf.tmp`); the sidecar carries `phase_r_*` when it is unchanged. */
  pdfSha?: string | null;
  /**
   * #333 Phase D: narrows the step-0 CAS to `status = 'ready' AND pdf_source_hash = expect.pdfSha` (`busy` otherwise),
   * so a row whose PDF changed (edition swap) or that left `ready` while Docling ran is never rebuilt.
   */
  expect?: { pdfSha: string };
}

export type RebuildResult = 'ok' | 'busy' | 'chroma_unavailable' | 'error';

interface Row {
  id: string;
  source_name: string;
  filename: string;
  status: string;
  enabled: number;
  pdf_source_hash: string | null;
}

/** The whole rebuild runs inside `indexingSlot.run`; the caller must hold no slot (a nested acquire throws). */
export async function rebuildDocument(deps: RebuildDeps, id: string, derivedMdPath: string, opts: RebuildOptions): Promise<RebuildResult> {
  const log = deps.log ?? ((l: string) => console.log(l)); // nosemgrep: console-log-express
  const database = deps.db.getDatabase();
  const run = await runQueued(id, indexingSlot, async (): Promise<RebuildResult> => {
    let size: number;
    try {
      size = fs.statSync(derivedMdPath).size;
    } catch {
      return 'busy';
    }
    if (size > MAX_INDEX_MD_BYTES) return 'busy';
    const row = database.prepare(
      "SELECT id, source_name, filename, status, enabled, pdf_source_hash FROM documents WHERE id = ? AND scope = 'global'",
    ).get(id) as Row | undefined;
    if (!row || !row.source_name) return 'busy';
    const p = swapPaths(deps.dirs, row.source_name);
    // Step 0: the only CAS of a rebuild (R7).
    const cas = opts.expect
      ? database.prepare(
        "UPDATE documents SET status = 'chunking' WHERE id = ? AND status = 'ready' AND pdf_source_hash = ?",
      ).run(id, opts.expect.pdfSha)
      : database.prepare(
        "UPDATE documents SET status = 'chunking' WHERE id = ? AND status NOT IN ('chunking', 'vectorizing')",
      ).run(id);
    if (cas.changes === 0) return 'busy';
    const target = { scope: 'global' as const, sourceName: row.source_name };
    // SEC: error_message is public; only our own AppError text or the fixed line is persisted.
    const fail = (err?: unknown): RebuildResult => {
      database.prepare("UPDATE documents SET status = 'error', error_message = ? WHERE id = ?").run(publicErrorMessage(err, REBUILD_ERROR_MESSAGE), id);
      return 'error';
    };
    // Step 1: vectors, chunks, vectors.
    try {
      await deps.vectorService.removeVectorsByDocumentId(target, id);
    } catch {
      database.prepare("UPDATE documents SET status = 'ready' WHERE id = ? AND status = 'chunking'").run(id);
      return 'chroma_unavailable';
    }
    let md: string;
    try {
      md = fs.readFileSync(derivedMdPath, 'utf8');
      const chunks = await deps.markdownExtractor.reindexFromMarkdown(id, md, { blockNonce: opts.nonce });
      await deps.vectorService.vectorizeDocument(target, id, chunks, row.filename, { leaveStatus: true });
    } catch (err) {
      log('[rebuild] indexing failed');
      return fail(err);
    }
    // Step 2: one synchronous block (A2).
    try {
      rejectIfExtracting(deps.db, row.source_name);
    } catch {
      // The §5.4 assertion: every extractor start is refused while the name ingests, so this is a bug; fixed text.
      log('[rebuild] extraction in progress at commit');
      return fail();
    }
    try {
      const renameIfTmp = (from: string, to: string): void => {
        if (fs.existsSync(from)) fs.renameSync(from, to);
      };
      renameIfTmp(p.docling.tmp, p.docling.final);
      renameIfTmp(p.textlayer.tmp, p.textlayer.final);
      if (opts.writeStaging) {
        if (fs.existsSync(p.staging.tmp)) fs.renameSync(p.staging.tmp, p.staging.final);
        else {
          fs.mkdirSync(path.dirname(p.staging.final), { recursive: true });
          fs.writeFileSync(p.staging.final, md);
        }
      } else {
        try { fs.unlinkSync(p.staging.tmp); } catch { /* absent */ }
      }
      if (opts.pdfSha && deps.pdfStore) deps.pdfStore.renameTmp(opts.pdfSha);
      if (fs.existsSync(p.sidecar.tmp)) {
        const previous = readSidecar(p.sidecar.final);
        const next = readSidecar(p.sidecar.tmp);
        const unchangedSha = previous !== null && (opts.pdfSha ?? row.pdf_source_hash) === previous.pdf_sha256;
        if (next && unchangedSha) {
          carryPhaseRFields(next, previous);
          fs.writeFileSync(p.sidecar.tmp, JSON.stringify(next));
        }
        fs.renameSync(p.sidecar.tmp, p.sidecar.final);
      }
      if (path.resolve(derivedMdPath) === p.md.tmp) fs.renameSync(p.md.tmp, p.md.final); // nosemgrep: path-join-resolve-traversal -- equality test against a swapPaths path; derivedMdPath is server-built
      const finalMd = path.resolve(derivedMdPath) === p.md.tmp ? p.md.final : derivedMdPath; // nosemgrep: path-join-resolve-traversal -- equality test against a swapPaths path; derivedMdPath is server-built
      const fileSize = fs.statSync(finalMd).size;
      const disabledExists = fs.existsSync(p.disabled);
      const staged = opts.writeStaging && row.enabled !== 0 && !disabledExists;
      database.transaction(() => {
        database.prepare(
          'UPDATE documents SET file_hash = ?, md_cache_path = ?, file_size_bytes = ?, pdf_source_hash = COALESCE(?, pdf_source_hash) WHERE id = ?',
        ).run(markdownFileHash(md), path.relative(deps.dirs.cacheDir, p.md.final), fileSize, opts.pdfSha ?? null, id);
        opts.writeRegionRows?.(id);
        database.prepare('DELETE FROM document_retrieval_checks WHERE document_id = ?').run(id);
        if (staged) database.prepare("UPDATE documents SET game_data_status = 'staged' WHERE id = ?").run(id);
        database.prepare("UPDATE documents SET status = 'ready', error_message = NULL WHERE id = ?").run(id);
      })();
      return 'ok';
    } catch (err) {
      log('[rebuild] commit failed');
      return fail(err);
    }
  }, { waitMs: INDEXING_SLOT_WAIT_MS });
  if (run.status === 'timeout') return 'busy';
  if (run.value === 'ok') {
    try {
      deps.onRebuilt?.(id);
    } catch {
      log('[rebuild] post-rebuild hook failed');
    }
  }
  return run.value;
}
