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

/** Fixed 409 text for a re-extract of a disabled sourcebook (#359): a disabled book stays offline. */
export const SOURCEBOOK_DISABLED_ERROR = 'This sourcebook is disabled. Enable it before re-extracting.';

/** Fixed 409 text for a re-index of a disabled sourcebook (#438 item 7): a disabled book stays offline. */
export const SOURCEBOOK_REINDEX_DISABLED_ERROR = 'Sourcebook is disabled. Enable it before re-indexing.';

/** Fixed 409 text: a markdown upload never replaces or parses next to a PDF edition of the same name. */
export const PDF_EDITION_EXISTS_ERROR = 'A PDF edition of this sourcebook exists; upload a PDF to replace it';

/**
 * Refuse a markdown ingest (`/api/sourcebooks/import` markdown, global `POST /api/rag/upload`) of a name that has a
 * PDF edition (#438 item 6). Synchronous: call it with the other #289 guards, with no await before the claim.
 */
export function rejectIfPdfEdition(db: { getDatabase(): Database.Database }, sourceName: string): void {
  const row = db.getDatabase()
    .prepare("SELECT 1 FROM documents WHERE source_name = ? AND scope = 'global' AND pdf_source_hash IS NOT NULL LIMIT 1")
    .get(sourceName);
  if (row) throw new ConflictError(PDF_EDITION_EXISTS_ERROR);
}

/** Fixed 409 text for a DELETE refused while a same-name row (or the row itself) is importing or re-indexing (#289). */
export const SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR = 'A sourcebook with this name is being imported or re-indexed. Try again when it finishes.';

/** #395: fixed 409 texts of a campaign document's own upload/vectorize vs DELETE claims. */
export const DOCUMENT_INGEST_IN_PROGRESS_ERROR = 'This document is being indexed. Try again when it finishes.';
export const DOCUMENT_DELETING_ERROR = 'This document is being deleted.';

/**
 * #395: the claim name of a campaign document (keyed by its row id). The `:` keeps it outside the sourcebook-name
 * grammar (`^[a-z0-9-]{1,45}$`), so no sourcebook name check can ever match it.
 */
export function campaignIngestName(id: string): string {
  return `campaign:${id}`;
}

// SEC (#259, #289): DELETEs in flight, claimed by row id and by source_name. DELETE awaits ChromaDB between its guard and
// the file unlinks, and the cleanup is keyed by source_name, so anything that would claim, rename or re-create the name's
// expansion file, staging file or collection in that window must refuse. The name map is refcounted so an unmatched
// endDelete never clears another holder's claim. Single process: Set/Map operations are atomic.
const deletingIds = new Set<string>();
const deletingNames = new Map<string, number>();

/** Claim a delete. Throws if the id or the name is already claimed; call synchronously right after the busy check (no await between). */
export function beginDelete(id: string, sourceName: string): void {
  if (deletingIds.has(id) || deletingNames.has(sourceName)) throw new ConflictError(SOURCEBOOK_DELETING_ERROR);
  deletingIds.add(id);
  deletingNames.set(sourceName, (deletingNames.get(sourceName) ?? 0) + 1);
}

export function endDelete(id: string, sourceName: string): void {
  if (!deletingIds.delete(id)) return;
  const count = (deletingNames.get(sourceName) ?? 0) - 1;
  if (count > 0) deletingNames.set(sourceName, count);
  else deletingNames.delete(sourceName);
}

export function isDeleting(id: string): boolean {
  return deletingIds.has(id);
}

export function rejectIfDeleting(id: string): void {
  if (deletingIds.has(id)) throw new ConflictError(SOURCEBOOK_DELETING_ERROR);
}

export function isDeletingName(sourceName: string): boolean {
  return deletingNames.has(sourceName);
}

export function rejectIfDeletingName(sourceName: string): void {
  if (deletingNames.has(sourceName)) throw new ConflictError(SOURCEBOOK_DELETING_ERROR);
}

// SEC (#289 N-2): row ids whose own import, re-index or manual vectorize run is live in THIS process (refcounted, so
// overlapping runs on one row cannot clear each other's claim). In-process by design: the map is empty after a restart,
// so a row stranded by a crash in an import status is not in it and stays deletable.
// Each id keeps the name of every live claim (one entry per beginIngest), so endIngest(id) releases exactly the name its
// matching beginIngest counted. The name index lets a DELETE of a same-name sibling see a live run whose row is in no
// import status (e.g. 'ready' + game_data_status 'pending' between vectorize and staging, #289 security review).
const activeIngestIds = new Map<string, string[]>();
const activeIngestNames = new Map<string, number>();

export function beginIngest(id: string, sourceName: string): void {
  const names = activeIngestIds.get(id);
  if (names) names.push(sourceName);
  else activeIngestIds.set(id, [sourceName]);
  activeIngestNames.set(sourceName, (activeIngestNames.get(sourceName) ?? 0) + 1);
}

export function endIngest(id: string): void {
  const names = activeIngestIds.get(id);
  if (names === undefined) return;
  const sourceName = names.pop()!;
  if (names.length === 0) activeIngestIds.delete(id);
  const count = (activeIngestNames.get(sourceName) ?? 0) - 1;
  if (count > 0) activeIngestNames.set(sourceName, count);
  else activeIngestNames.delete(sourceName);
}

export function isIngesting(id: string): boolean {
  return activeIngestIds.has(id);
}

/** True while an import, re-index or manual vectorize run for `sourceName` is live in this process. */
export function isIngestingName(sourceName: string): boolean {
  return activeIngestNames.has(sourceName);
}

/**
 * Why a DELETE of row `exceptId` must wait (non-throwing, at most one query): 'import' when the row's own ingest run or
 * any run for the same name is live in this process, 'extract' when any same-name global row is extracting (the row
 * itself included), else null.
 * The DB statuses uploaded/chunking/vectorizing and game_data_status 'staged' are only meaningful while an ingest run is
 * live, which the registry already answers: after a restart nothing runs, so a row stranded in one of them must not
 * block a sibling's DELETE forever. 'extracting' stays DB-based (survivor, re-extract and startup runs hold it without an
 * ingest claim).
 */
export function deleteBlocker(
  db: { getDatabase(): Database.Database }, slug: string, exceptId: string,
): 'extract' | 'import' | null {
  if (isIngesting(exceptId) || activeIngestNames.has(slug)) return 'import';
  const row = db.getDatabase().prepare(
    "SELECT 1 AS busy FROM documents WHERE scope = 'global' AND source_name = ? AND game_data_status = 'extracting' LIMIT 1"
  ).get(slug);
  return row ? 'extract' : null;
}

/** Throw the fixed 409 for whatever deleteBlocker reports. */
export function rejectIfNameBusyForDelete(
  db: { getDatabase(): Database.Database }, slug: string, exceptId: string,
): void {
  const busy = deleteBlocker(db, slug, exceptId);
  if (busy === 'extract') throw new ConflictError(EXTRACTION_IN_PROGRESS_ERROR);
  if (busy === 'import') throw new ConflictError(SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR);
}
