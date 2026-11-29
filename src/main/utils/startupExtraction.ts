import fs from 'fs/promises';
import path from 'path';
import type Database from 'better-sqlite3';
import { CATALOG_CATEGORIES, type CatalogCategory } from '../../shared/types/gamedata.js';
import { sanitizeLog } from './sanitizeLog.js';
import { markdownFileHash } from '../services/markdown/MarkdownExtractor.js';
import { confinedPath } from '../services/sourcebooks/dirs.js';
import { upgradeCategories } from './extractionUpgrade.js';
import { reconcileExpansionMetadata } from './expansionMetadata.js';
import type { GameDataExtractor } from '../services/GameDataExtractor.js'; // type-only: no runtime import cycle
import { MAX_EXPANSION_FILE_BYTES } from '../../shared/data/expansionLimits.js';

export { upgradeCategories };

/** `categories` set: a #358 targeted upgrade of only those categories; absent: a full re-normalization. */
export type RenormJob = { id: string; source_name: string; stagingFilePath: string; version: number; categories?: CatalogCategory[] };

/**
 * Startup Phase C (auto re-normalization): claim one book and decide whether it needs re-extraction.
 *
 * - The claim is a compare-and-swap on the status the caller read (`game_data_status = ?`), so a row that changed
 *   since the SELECT is skipped untouched, and a concurrent UI re-extract (which sets `extracting`) cannot be claimed.
 * - Every skip path puts the book's OWN status back (guarded by `= 'extracting'`, so it never overwrites a status
 *   another writer set in the meantime).
 * - An unexpected throw after the claim also restores the status (the book must not stay `extracting`).
 * - The expansion JSON path and the staging path must stay inside their directories.
 *
 * Returns the job to queue, or `null` when the book was skipped.
 */
export async function claimForRenorm(
  database: Database.Database,
  doc: { id: string; source_name: string; game_data_status: string },
  dirs: { expansionDir: string; stagingDir: string },
  currentVersion: number,
  currentUpgrade: number,
): Promise<RenormJob | null> {
  const claimed = database
    .prepare("UPDATE documents SET game_data_status='extracting' WHERE id=? AND game_data_status=?")
    .run(doc.id, doc.game_data_status);
  if (claimed.changes === 0) return null; // changed since it was read, or a UI re-extract is in flight

  const restore = () => {
    database
      .prepare("UPDATE documents SET game_data_status=? WHERE id=? AND game_data_status='extracting'")
      .run(doc.game_data_status, doc.id);
  };

  const check = async (): Promise<RenormJob | null> => {
    let jsonPath: string;
    try { jsonPath = confinedPath(dirs.expansionDir, doc.source_name + '.json'); } catch { return null; }

    let version = 0;
    let parsed: unknown;
    // #358 security: the decoded size readExpansionSnapshot checks (Buffer.byteLength of the UTF-8 string), so a targeted
    // upgrade is never queued for a file whose snapshot read would throw and end the book 'error'. A full run (old
    // normalization_version) does not read a snapshot, so it keeps today's behaviour.
    let tooLargeForSnapshot = false;
    try {
      if ((await fs.stat(jsonPath)).size > 4 * MAX_EXPANSION_FILE_BYTES) return null; // never decode a huge file
      const raw = await fs.readFile(jsonPath, 'utf-8');
      tooLargeForSnapshot = Buffer.byteLength(raw, 'utf8') > MAX_EXPANSION_FILE_BYTES;
      parsed = JSON.parse(raw);
      version = (parsed as { extraction_metadata?: { normalization_version?: number } })
        ?.extraction_metadata?.normalization_version ?? 0;
    } catch {
      return null;
    }
    // #358: a file current by normalization_version may still need the categories its data shows are affected.
    const categories = version >= currentVersion ? upgradeCategories(parsed, currentUpgrade, doc.source_name) : undefined;
    if (categories !== undefined && (categories.length === 0 || tooLargeForSnapshot)) return null;

    let stagingFilePath: string;
    try { stagingFilePath = confinedPath(dirs.stagingDir, path.basename(doc.source_name) + '.md'); } catch { return null; }

    if (categories !== undefined) {
      // A missing staging file would end the book 'error' inside extract(); skip it and keep its status instead.
      try {
        if (!(await fs.stat(stagingFilePath)).isFile()) return null;
      } catch {
        return null;
      }
      return { id: doc.id, source_name: doc.source_name, stagingFilePath, version, categories };
    }
    return { id: doc.id, source_name: doc.source_name, stagingFilePath, version };
  };

  try {
    const job = await check();
    if (job === null) restore();
    return job;
  } catch (err: unknown) {
    restore();
    console.warn(`[Server] Re-normalization check failed for ${sanitizeLog(String(doc.source_name))}; status restored:`, // nosemgrep: unsafe-formatstring
      err instanceof Error ? sanitizeLog(err.message.slice(0, 200)) : 'unknown');
    return null;
  }
}

/**
 * Startup Phase C: at most ONE row per source_name, because every same-name row extracts from the same
 * staging/<name>.md into the same <name>.json. Per name, the row whose `file_hash` equals the staging file's hash
 * (`hashOf(name)`, null when unreadable: never a match) wins, else the newest (`uploaded_at DESC, id`). Rows not picked
 * are never claimed, so they keep their own status. Order follows each name's first appearance in `rows`.
 */
export function pickRenormRows<T extends { id: string; source_name: string; file_hash: string | null; uploaded_at: string | null }>(
  rows: readonly T[], hashOf: (sourceName: string) => string | null,
): T[] {
  const byName = new Map<string, T[]>();
  for (const r of rows) {
    const group = byName.get(r.source_name);
    if (group) group.push(r);
    else byName.set(r.source_name, [r]);
  }
  const newestFirst = (a: T, b: T): number => {
    const ua = a.uploaded_at ?? '';
    const ub = b.uploaded_at ?? '';
    if (ua !== ub) return ua < ub ? 1 : -1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };
  const picked: T[] = [];
  for (const [name, group] of byName) {
    const hash = hashOf(name);
    const sorted = [...group].sort(newestFirst);
    picked.push((hash !== null && sorted.find(r => r.file_hash === hash)) || sorted[0]);
  }
  return picked;
}

/**
 * sha256 of staging/<name>.md as MarkdownExtractor stores it (`markdownFileHash`); null when missing, not UTF-8 or
 * larger than `maxBytes` (SEC: the same cap DELETE uses, MarkdownExtractor `maxExtractedTextBytes`; never read into memory).
 */
export async function readStagingHash(stagingDir: string, sourceName: string, maxBytes: number): Promise<string | null> {
  try {
    // confinedPath throws on an escape; the catch below returns null.
    const file = confinedPath(stagingDir, path.basename(sourceName) + '.md');
    const { size } = await fs.stat(file);
    if (size > maxBytes) return null;
    const buf = await fs.readFile(file);
    return markdownFileHash(new TextDecoder('utf-8', { fatal: true }).decode(buf));
  } catch {
    return null;
  }
}

/**
 * Startup Phase B: split a stranded book's categories by its file's metadata. `success` entries are kept, every other
 * catalog category (including one the file predates, such as lifepath in a pre-#260 file) is re-extracted.
 * Only own properties of the fixed category list are read.
 */
export function phaseBSplit(meta: unknown): { done: CatalogCategory[]; pending: CatalogCategory[] } {
  const m = typeof meta === 'object' && meta !== null && !Array.isArray(meta) ? meta as Record<string, unknown> : {};
  const ok = (cat: CatalogCategory): boolean => {
    const entry = Object.hasOwn(m, cat) ? m[cat] : undefined;
    return typeof entry === 'object' && entry !== null && (entry as { status?: unknown }).status === 'success';
  };
  return { done: CATALOG_CATEGORIES.filter(ok), pending: CATALOG_CATEGORIES.filter(c => !ok(c)) };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Startup Phase B status for a stranded book whose extraction is already done (Phase B all-done branch), and for a
 * disabled book's `.json.disabled` (parkDisabledExtracting, any metadata). Same rule as the extractor's final status,
 * over the reconciled metadata (#307):
 * - any category array holds an item -> `extraction_complete`;
 * - all empty and every present metadata entry is `success` after reconcileExpansionMetadata -> `no_game_data`
 *   (a missing metadata container or a missing entry counts as clean: legacy and pre-#260 files);
 * - all empty otherwise -> `extraction_failed`.
 * An unparsable shape never claims "no data". The input is never mutated (reconcile runs on a shallow copy).
 */
export function strandedDoneStatus(parsed: unknown): 'no_game_data' | 'extraction_complete' | 'extraction_failed' {
  if (!isPlainObject(parsed)) return 'extraction_complete';
  const file: Record<string, unknown> = { ...parsed };
  const allEmpty = CATALOG_CATEGORIES.every(cat => {
    const items = Object.hasOwn(file, cat) ? file[cat] : undefined;
    return items === undefined || (Array.isArray(items) && items.length === 0);
  });
  if (!allEmpty) return 'extraction_complete';
  reconcileExpansionMetadata(file); // #307: reassigns file.extraction_metadata only; the caller's object is untouched
  const meta = Object.hasOwn(file, 'extraction_metadata') ? file.extraction_metadata : undefined;
  if (!isPlainObject(meta)) return 'no_game_data';
  const clean = CATALOG_CATEGORIES.every(cat => {
    const entry = Object.hasOwn(meta, cat) ? meta[cat] : undefined;
    return !isPlainObject(entry) || entry.status === 'success';
  });
  return clean ? 'no_game_data' : 'extraction_failed';
}

/**
 * #364: options of every startup Phase B resume. A resume follows a crash over a file that held good rows, so a run
 * category that fails, or comes back empty, keeps the previous rows (same rule as #358 upgrade runs). Needs a snapshot:
 * a no-op in a full run (targets undefined).
 */
export const PHASE_B_RESUME_OPTIONS = Object.freeze({ keepSnapshotOnFailure: true } as const);

/**
 * #364: Phase B targets for a stranded book whose expansion JSON parsed. Returns the pending categories (a targeted run,
 * which reads the file as its snapshot, also when no category is `success`, so a failed category keeps its rows), or
 * `undefined` (today's full run) when the extractor's snapshot read would refuse the file: over
 * MAX_EXPANSION_FILE_BYTES, not a plain object, non-object extraction_metadata, or a category that is not an array.
 */
export function phaseBResumeTargets(
  parsed: unknown, pending: readonly CatalogCategory[], fileBytes: number,
): CatalogCategory[] | undefined {
  if (pending.length === 0 || !(fileBytes <= MAX_EXPANSION_FILE_BYTES) || !isPlainObject(parsed)) return undefined;
  const meta = Object.hasOwn(parsed, 'extraction_metadata') ? parsed.extraction_metadata : undefined;
  if (meta !== undefined && !isPlainObject(meta)) return undefined;
  if (CATALOG_CATEGORIES.some(c => Object.hasOwn(parsed, c) && !Array.isArray(parsed[c]))) return undefined;
  return [...pending];
}

/** #364: the one Phase B resume call (server.ts); always passes PHASE_B_RESUME_OPTIONS. */
export function resumeStrandedExtraction(
  extractor: Pick<GameDataExtractor, 'extract'>,
  id: string,
  stagingPath: string,
  targets: CatalogCategory[] | undefined,
): Promise<void> {
  return extractor.extract(id, stagingPath, targets, undefined, PHASE_B_RESUME_OPTIONS);
}
