// #332 (plan .omc/02_plans/resolved/issue-332.md Phase 2, S5): answer-cache retention and the content-hash backfill.
// An answer row lives only while some region row references its content hash.
import type Database from 'better-sqlite3';
import type { EncodedLine } from '../types.js';
import { hashFromEncoded } from './hash.js';

/** Deletes every cached answer whose content hash no region row references. */
export function sweepOrphanAnswers(db: Database.Database): void {
  db.prepare(
    `DELETE FROM region_llm_answers WHERE NOT EXISTS
       (SELECT 1 FROM document_picture_regions r WHERE r.content_hash = region_llm_answers.content_hash)`,
  ).run();
}

/**
 * Fills `content_hash` for the rows of `docId` that have `lines_json` but no hash (rows written before v37). Reads one
 * row's `lines_json` at a time. Writing a new hash clears `llm_note` in the same statement. Returns rows updated.
 */
export function backfillContentHashes(db: Database.Database, docId: string): number {
  const ids = db.prepare(
    'SELECT id FROM document_picture_regions WHERE document_id = ? AND content_hash IS NULL AND lines_json IS NOT NULL',
  ).pluck().all(docId) as string[];
  const read = db.prepare('SELECT lines_json FROM document_picture_regions WHERE document_id = ? AND id = ?').pluck();
  const upd = db.prepare(
    'UPDATE document_picture_regions SET content_hash = ?, llm_note = NULL WHERE document_id = ? AND id = ? AND content_hash IS NULL',
  );
  let n = 0;
  for (const id of ids) {
    const json = read.get(docId, id) as string | null | undefined;
    if (typeof json !== 'string') continue;
    let hash: string;
    try {
      const lines = JSON.parse(json) as unknown;
      if (!Array.isArray(lines) || !lines.every((l) => Array.isArray(l))) continue;
      hash = hashFromEncoded(lines as EncodedLine[]);
    } catch {
      continue;
    }
    n += upd.run(hash, docId, id).changes;
  }
  return n;
}
