import type Database from 'better-sqlite3';
import { ConflictError } from '../../shared/errors.js';

/** Fixed 409 text: no slug or path is echoed back. */
export const EXTRACTION_IN_PROGRESS_ERROR = 'Game data extraction in progress for this sourcebook. Try again when it finishes.';

/**
 * Reject an expansion-file rewrite while the extractor is writing the same book (#259).
 * Known limitation: a failed startup recovery leaves the row 'extracting' until the next restart.
 */
export function rejectIfExtracting(db: { getDatabase(): Database.Database }, slug: string): void {
  const row = db.getDatabase()
    .prepare("SELECT 1 FROM documents WHERE scope = 'global' AND source_name = ? AND game_data_status = 'extracting' LIMIT 1")
    .get(slug);
  // better-sqlite3 returns undefined for "no row"; any falsy result (undefined, null) means nothing is extracting
  if (row) throw new ConflictError(EXTRACTION_IN_PROGRESS_ERROR);
}

/** Fixed 409 text for a sourcebook with a DELETE in flight. */
export const SOURCEBOOK_DELETING_ERROR = 'Sourcebook is being deleted.';

// SEC (#259): ids with a DELETE in flight. DELETE awaits ChromaDB between its guard and the file unlinks, so anything that
// would claim, rename or re-create the book's expansion file in that window must refuse. Single process: a Set is atomic.
const deletingIds = new Set<string>();

/** Claim a delete. Throws if one is already in flight; call synchronously right after rejectIfExtracting (no await between). */
export function beginDelete(id: string): void {
  if (deletingIds.has(id)) throw new ConflictError(SOURCEBOOK_DELETING_ERROR);
  deletingIds.add(id);
}

export function endDelete(id: string): void {
  deletingIds.delete(id);
}

export function isDeleting(id: string): boolean {
  return deletingIds.has(id);
}

export function rejectIfDeleting(id: string): void {
  if (deletingIds.has(id)) throw new ConflictError(SOURCEBOOK_DELETING_ERROR);
}
