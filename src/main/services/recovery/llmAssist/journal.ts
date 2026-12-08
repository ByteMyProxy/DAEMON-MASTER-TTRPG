// #332 (plan .omc/02_plans/resolved/issue-332.md Phase 3, A4/A5, R7; milestone L2): the Chroma side of a live patch.
// A `pending` row lists vectors added for a patch whose DB commit has not happened (remove them); a `committed` row
// lists the replaced block's old vectors (remove them). One row per document (PK `document_id`).
import fs from 'fs';
import type Database from 'better-sqlite3';
import { markdownFileHash } from '../../markdown/MarkdownExtractor.js';
import type { VectorizationService } from '../../rag/VectorizationService.js';
import { swapPaths, type SwapDirs } from '../../sourcebooks/editionSwap.js';
import { readSidecar } from '../../sourcebooks/sidecar.js';

export interface PatchJournalRow {
  document_id: string;
  source_name: string;
  state: 'pending' | 'committed';
  add_ids_json: string;
  delete_ids_json: string;
  created_at: string;
}

export interface JournalDeps {
  db: { getDatabase(): Database.Database };
  vectorService: Pick<VectorizationService, 'removeChunkVectors' | 'removeVectorsByDocumentId' | 'healthCheck'>;
  /** Fixed log lines only; default `console.warn`. */
  log?: (line: string) => void;
}

function idList(json: string): string[] {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Replays one row: `pending` -> remove its added vectors, `committed` -> remove its deleted (old) vectors, then drops
 * the row. A row whose document is gone (#430) removes that document's vectors by `document_id` (every add and delete
 * id carries it, and `deleteWhereIfExists` never recreates a collection a no-sibling DELETE dropped): `committed` keeps
 * the row when Chroma refuses, `pending` is best effort and drops the row either way. False (row kept) when Chroma
 * refuses; never throws.
 */
export async function replayPatchRow(deps: JournalDeps, row: PatchJournalRow): Promise<boolean> {
  const log = deps.log ?? ((l: string) => console.warn(l));
  const database = deps.db.getDatabase();
  try {
    const target = { scope: 'global' as const, sourceName: row.source_name };
    if (database.prepare('SELECT 1 FROM documents WHERE id = ?').get(row.document_id)) {
      const ids = idList(row.state === 'pending' ? row.add_ids_json : row.delete_ids_json);
      await deps.vectorService.removeChunkVectors(target, ids);
    } else if (row.state === 'pending') {
      // The doc was deleted after a crash: its uncommitted adds may still sit in a collection a same-name sibling keeps.
      // Best effort (the collection may already be gone with the book); the row is dropped either way.
      try {
        await deps.vectorService.removeVectorsByDocumentId(target, row.document_id);
      } catch {
        log('[llm-assist] journal orphan vectors not removed');
      }
    } else {
      // #430: committed, doc gone: the replaced block's old vectors survive a sibling DELETE (`removeDocument` removes
      // only current chunk ids). A throw keeps the row for the next replay.
      await deps.vectorService.removeVectorsByDocumentId(target, row.document_id);
    }
    database.prepare('DELETE FROM llm_patch_journal WHERE document_id = ? AND created_at = ?').run(row.document_id, row.created_at);
    return true;
  } catch {
    log('[llm-assist] journal replay failed');
    return false;
  }
}

function mdHashOrNull(p: string): string | null {
  try {
    return markdownFileHash(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Phase L step 2 (F8, milestone L1), computed BEFORE any replay: docs with a `pending` journal row whose `file_hash`
 * differs from their md's hash (renames done, commit not), plus docs whose sidecar `md_sha` differs from the md hash.
 * Global docs only; a doc whose md or sidecar cannot be read is left alone.
 */
export function patchRepairSet(deps: { db: JournalDeps['db']; dirs: SwapDirs }): string[] {
  const database = deps.db.getDatabase();
  const docs = database.prepare(
    `SELECT d.id, d.source_name AS name, d.file_hash AS fileHash, j.state AS state
       FROM documents d LEFT JOIN llm_patch_journal j ON j.document_id = d.id
      WHERE d.scope = 'global' AND d.source_name IS NOT NULL ORDER BY d.id`,
  ).all() as Array<{ id: string; name: string; fileHash: string | null; state: string | null }>;
  const out: string[] = [];
  for (const d of docs) {
    let p: ReturnType<typeof swapPaths>;
    try {
      p = swapPaths(deps.dirs, d.name);
    } catch {
      continue;
    }
    const mdHash = mdHashOrNull(p.md.final);
    if (mdHash === null) continue;
    const sc = readSidecar(p.sidecar.final);
    if ((d.state === 'pending' && d.fileHash !== mdHash) || (sc !== null && sc.md_sha !== mdHash)) out.push(d.id);
  }
  return out;
}

/** Replays every journal row (startup Phase L). Chroma unhealthy -> nothing replayed. Returns rows replayed. */
export async function replayPatchJournal(deps: JournalDeps): Promise<number> {
  let healthy = false;
  try {
    healthy = (await deps.vectorService.healthCheck()).healthy;
  } catch {
    healthy = false;
  }
  if (!healthy) return 0;
  const rows = deps.db.getDatabase().prepare('SELECT * FROM llm_patch_journal ORDER BY document_id').all() as PatchJournalRow[];
  let n = 0;
  for (const row of rows) if (await replayPatchRow(deps, row)) n++;
  return n;
}
