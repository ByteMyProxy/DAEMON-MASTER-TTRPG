import { CATALOG_CATEGORIES } from '../../shared/types/gamedata.js';

/** Fixed text stored in suspicious_reason when a success category turns out to hold no items (#281). */
const MISMATCH_REASON = 'recorded count did not match items; re-extract';

interface MetadataCorrection {
  category: string;
  recorded: number;
  actual: number;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Enforce `extraction_metadata[cat].count === expansion[cat].length` for every catalog category that
 * has a metadata entry, and flag categories carried over from a snapshot (#281).
 *
 * - A missing array key counts as length 0 (the #281 file shape: metadata present, array absent).
 *   A key holding a non-array value is skipped entirely.
 * - On a mismatch the entry is replaced by a copy with the real count and, when the recorded count was a
 *   number, `count_corrected_from`. A `success` entry whose recorded count was > 0 but whose array is
 *   empty also becomes `suspicious` (partial loss keeps its status; `failed`/`suspicious` never change).
 * - A missing or non-numeric count is set to the length without `count_corrected_from`.
 * - Categories in `options.carried` get `carried_from_snapshot: true`, whatever their count.
 * - Entries are always copied, never mutated (snapshot entries are frozen), and the container is
 *   replaced rather than edited. A file without `extraction_metadata`, or a category without an entry,
 *   is left alone: no key is ever added.
 * - Only the fixed category list is indexed and only own properties are read, so prototype-named
 *   keys and inherited properties are ignored.
 *
 * Mutates only `expansion.extraction_metadata` (reassigned). Returns the numeric corrections for logging.
 */
export function reconcileExpansionMetadata(
  expansion: Record<string, unknown>,
  options?: { carried?: ReadonlySet<string> },
): MetadataCorrection[] {
  const meta = Object.hasOwn(expansion, 'extraction_metadata') ? expansion.extraction_metadata : undefined;
  if (!isPlainObject(meta)) return [];

  const corrections: MetadataCorrection[] = [];
  const replaced: Array<[string, Record<string, unknown>]> = [];

  for (const cat of CATALOG_CATEGORIES) {
    if (!Object.hasOwn(meta, cat)) continue;
    const entry = meta[cat];
    if (!isPlainObject(entry)) continue;

    const items = Object.hasOwn(expansion, cat) ? expansion[cat] : undefined;
    if (items !== undefined && !Array.isArray(items)) continue;
    const length = items === undefined ? 0 : items.length;

    const recorded = entry.count;
    const recordedIsNumber = typeof recorded === 'number' && Number.isFinite(recorded);
    const mismatch = !recordedIsNumber || recorded !== length;
    const carried = options?.carried?.has(cat) === true;
    if (!mismatch && !carried) continue;

    const next: Record<string, unknown> = { ...entry };
    if (mismatch) {
      next.count = length;
      if (recordedIsNumber) {
        next.count_corrected_from = recorded;
        corrections.push({ category: cat, recorded, actual: length });
        if (recorded > 0 && length === 0 && entry.status === 'success') {
          next.status = 'suspicious';
          next.suspicious_reason = MISMATCH_REASON;
        }
      }
    }
    if (carried) next.carried_from_snapshot = true;
    replaced.push([cat, next]);
  }

  if (replaced.length > 0) {
    expansion.extraction_metadata = { ...meta, ...Object.fromEntries(replaced) };
  }
  return corrections;
}

/** Fixed metadata `error` text for a category whose extraction threw (#285). */
export const CATEGORY_EXTRACTION_FAILED = 'Category extraction failed';

/** The only `error` texts the extractor writes (#285): fixed, with numbers only. */
const FIXED_CATEGORY_ERROR = new RegExp(`^(?:${CATEGORY_EXTRACTION_FAILED}|LLM extraction failed for \\d+ of \\d+ chunks)$`);

/**
 * Metadata is returned unauthenticated (`/api/sourcebooks/:id/status`, `/extraction-summary`, the admin
 * expansion-metadata read). Files written before #285 may still hold the raw exception message (LLM or CLI text,
 * paths) in a category's `error`; replace any free-form text with the fixed text on the way out. Returns the same
 * object when nothing changes, otherwise a copy (inputs may be frozen); only the fixed category names are read,
 * as own properties.
 */
export function redactCategoryErrors<T>(metadata: T): T {
  if (!isPlainObject(metadata)) return metadata;
  const replaced: Array<[string, Record<string, unknown>]> = [];
  for (const cat of CATALOG_CATEGORIES) {
    if (!Object.hasOwn(metadata, cat)) continue;
    const entry = metadata[cat];
    if (!isPlainObject(entry)) continue;
    if (typeof entry.error === 'string' && !FIXED_CATEGORY_ERROR.test(entry.error)) {
      replaced.push([cat, { ...entry, error: CATEGORY_EXTRACTION_FAILED }]);
    }
  }
  if (replaced.length === 0) return metadata;
  return { ...metadata, ...Object.fromEntries(replaced) } as T;
}
