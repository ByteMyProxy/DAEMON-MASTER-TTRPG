import { CATALOG_CATEGORIES } from '../../shared/types/gamedata.js';
import type { ExtractionMetadata } from '../../shared/types/rag.js';
import { readUpgradeAttempts } from './extractionUpgrade.js';

/** Fixed text stored in suspicious_reason when a success category turns out to hold no items (#281). */
export const MISMATCH_REASON = 'recorded count did not match items; re-extract';

// #359: every suspicious_reason / incomplete_reason the extractor writes. Defined here, imported by
// GameDataExtractor, so the public projection's patterns below cannot drift from the writers.
export const SUSPICIOUS_REASON_EVIDENCE = '0 items extracted although the document contains this category\'s table or list';
export const SUSPICIOUS_REASON_PRICED = '0 items extracted for category that may cover priced items in document';
export const SUSPICIOUS_REASON_LIFEPATH = 'Core Rulebook lifepath tables missing or incomplete';
/** #468: the situational-modifier table parse missed rows and the LLM fallback did not recover them all. */
export const SUSPICIOUS_REASON_SITUATIONAL = 'Situational modifier table only partly read';
/** #484: the Core Rulebook has ten roles; fewer STAT templates were read. */
export const SUSPICIOUS_REASON_ROLE_TEMPLATES = 'Core Rulebook role templates missing or incomplete';
/** #573: fewer rows than the Core Rulebook's three NET Architecture tables hold. */
export const SUSPICIOUS_REASON_NET_TABLES = 'Core Rulebook NET Architecture tables missing or incomplete';
/** #495: the Core Rulebook's Item Repair list was not read completely. */
export const SUSPICIOUS_REASON_ITEM_REPAIR = 'Core Rulebook Item Repair list missing or incomplete';
/** #556: the Core Rulebook's four medical tables were not all read. */
export const SUSPICIOUS_REASON_MEDICAL = 'Core Rulebook medical procedure tables missing or incomplete';
/** #519: the Core Rulebook's two range tables were not both read. */
export const SUSPICIOUS_REASON_RANGES = 'Core Rulebook range tables missing or incomplete';
/** #527: not all of the Core Rulebook's Martial Arts Special Moves that the app knows were read. */
export const SUSPICIOUS_REASON_MOVES = 'Core Rulebook Special Moves missing or incomplete';
/** #537: not all of the Core Rulebook's hazard rules were read. */
export const SUSPICIOUS_REASON_HAZARDS = 'Core Rulebook hazards missing or incomplete';
/** #634: not all of the Core Rulebook's stat blocks were read. */
export const SUSPICIOUS_REASON_STAT_BLOCKS = 'Core Rulebook stat blocks missing or incomplete';
/** #634: the pages could not be read this time (the PDF child failed); tried again at the next server start. */
export const SUSPICIOUS_REASON_STAT_BLOCKS_UNREAD = 'Core Rulebook stat block pages could not be read this time';
/** #637: not all three of the Core Rulebook's encounter tables have an entry for every number. */
export const SUSPICIOUS_REASON_ENCOUNTERS = 'Core Rulebook encounter tables missing or incomplete';
/** #502: not all of the Core Rulebook's Team Members, Backup and Operator ranks were read. */
export const SUSPICIOUS_REASON_ROLE_ABILITIES = 'Core Rulebook Role Ability tables missing or incomplete';
/** #616: the Core Rulebook's Lifestyle and housing tables and the starting ones were not all read. */
export const SUSPICIOUS_REASON_ECONOMY = 'Core Rulebook economy tables missing or incomplete';
/** #415: every LLM chunk of the category failed, but table rows were found (suspicious, never success). */
export const SUSPICIOUS_REASON_LLM_FAILED = 'LLM extraction failed for every chunk; only table rows were kept';
export const INCOMPLETE_INJURY_ROWS = 'critical injury rows';
export const INCOMPLETE_CORE_SKILLS = 'Core Rulebook skills';
export const INCOMPLETE_LIFEPATH_TABLES = 'Core Rulebook lifepath tables';
export const INCOMPLETE_ROLE_TEMPLATES = 'Core Rulebook role templates';
export const INCOMPLETE_NET_TABLES = 'Core Rulebook NET Architecture rows';
export const INCOMPLETE_ITEM_REPAIR = 'Core Rulebook Item Repair rows';
export const INCOMPLETE_MEDICAL = 'Core Rulebook medical procedure rows';
export const INCOMPLETE_RANGES = 'Core Rulebook range table rows';
export const INCOMPLETE_MOVES = 'Core Rulebook Special Moves';
export const INCOMPLETE_HAZARDS = 'Core Rulebook hazard rows';
export const INCOMPLETE_STAT_BLOCKS = 'Core Rulebook stat blocks';
export const INCOMPLETE_ENCOUNTERS = 'Core Rulebook encounter tables';
export const INCOMPLETE_ROLE_ABILITIES = 'Core Rulebook Role Ability rows';
export const INCOMPLETE_ECONOMY = 'Core Rulebook economy rows';
/** `<found> of <total> <what> extracted` (numbers and a fixed noun only). */
export function incompleteReason(found: number, total: number, what: string): string {
  return `${found} of ${total} ${what} extracted`;
}

// #415: fixed `documents.error_message` texts owned by game-data extraction. Neutral wording (no CLI or login detail):
// `/api/sourcebooks/:id/status` is unauthenticated.
/** An LLM outage left the book with no usable catalog file; startup Phase C retries it. */
export const OUTAGE_ERROR = 'The game data extractor was unavailable; it is retried at the next server start.';
/** An LLM outage over a readable catalog file: the file was kept unchanged (informational, no retry promise). */
export const OUTAGE_KEPT_MESSAGE = 'The game data extractor was unavailable; the previous game data was kept.';
/** Background import: game-data extraction threw (re-exported by importPipeline.ts). */
export const GAME_DATA_ERROR_MESSAGE = 'Game data extraction failed. See server logs for details.';
/** Startup Phase A/B: the staging markdown is gone. */
export const STAGING_MISSING_MESSAGE = 'Staging file missing — please re-import.';
/** The only `error_message` texts the extractor may replace or clear; every other text is left as it is. */
export const GD_OWNED_MESSAGES: readonly string[] = Object.freeze([
  OUTAGE_ERROR, OUTAGE_KEPT_MESSAGE, GAME_DATA_ERROR_MESSAGE, STAGING_MISSING_MESSAGE,
]);

/**
 * #415: `error_message = CASE ...` SQL fragment and its bound parameters. `note` set: it replaces a NULL or game-data
 * owned text; `note` null: a game-data owned text is cleared. Any other text is never touched. Only `?` placeholders
 * are generated into the SQL; every text is a bound parameter.
 */
export function gameDataMessageUpdate(note: string | null): { sql: string; params: Array<string | null> } {
  const inList = GD_OWNED_MESSAGES.map(() => '?').join(', ');
  return {
    sql: `error_message = CASE WHEN ? IS NOT NULL AND (error_message IS NULL OR error_message IN (${inList})) THEN ? `
      + `WHEN error_message IN (${inList}) THEN NULL ELSE error_message END`,
    params: [note, ...GD_OWNED_MESSAGES, note, ...GD_OWNED_MESSAGES],
  };
}

interface MetadataCorrection {
  category: string;
  recorded: number;
  actual: number;
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * The expansion-file shape both the extractor's snapshot read (readExpansionSnapshot) and startup Phase B
 * (phaseBResumeTargets) accept: a plain object, extraction_metadata absent or a plain object, every present catalog
 * category an array. One rule, so Phase B never queues a targeted run the extractor then refuses. Size is checked by
 * the callers.
 */
export function isSnapshotShaped(parsed: unknown): parsed is Record<string, unknown> {
  if (!isPlainObject(parsed)) return false;
  const meta = Object.hasOwn(parsed, 'extraction_metadata') ? parsed.extraction_metadata : undefined;
  if (meta !== undefined && !isPlainObject(meta)) return false;
  return !CATALOG_CATEGORIES.some(c => Object.hasOwn(parsed, c) && !Array.isArray(parsed[c]));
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

// ── #359 (rev1 S1): public projections for the unauthenticated /:id/status and /extraction-summary ─────────────────
// Fresh objects built from the fixed category list's own properties: counts, the status enum and fixed text only; no
// book- or LLM-derived string ever leaves. The admin expansion-metadata route keeps the full metadata (Audit page).

const SUSPICIOUS_REASONS: ReadonlySet<string> = new Set([
  SUSPICIOUS_REASON_EVIDENCE, SUSPICIOUS_REASON_PRICED, SUSPICIOUS_REASON_LIFEPATH, MISMATCH_REASON, SUSPICIOUS_REASON_LLM_FAILED,
  SUSPICIOUS_REASON_SITUATIONAL, SUSPICIOUS_REASON_ROLE_TEMPLATES, SUSPICIOUS_REASON_NET_TABLES, SUSPICIOUS_REASON_ITEM_REPAIR, SUSPICIOUS_REASON_MEDICAL, SUSPICIOUS_REASON_RANGES, SUSPICIOUS_REASON_MOVES, SUSPICIOUS_REASON_ECONOMY, SUSPICIOUS_REASON_HAZARDS, SUSPICIOUS_REASON_STAT_BLOCKS, SUSPICIOUS_REASON_STAT_BLOCKS_UNREAD, SUSPICIOUS_REASON_ENCOUNTERS, SUSPICIOUS_REASON_ROLE_ABILITIES,
]);
const INCOMPLETE_REASON_RE = new RegExp(
  `^\\d+ of \\d+ (?:${[INCOMPLETE_INJURY_ROWS, INCOMPLETE_CORE_SKILLS, INCOMPLETE_LIFEPATH_TABLES, INCOMPLETE_ROLE_TEMPLATES, INCOMPLETE_NET_TABLES, INCOMPLETE_ITEM_REPAIR, INCOMPLETE_MEDICAL, INCOMPLETE_RANGES, INCOMPLETE_MOVES, INCOMPLETE_ECONOMY, INCOMPLETE_HAZARDS, INCOMPLETE_STAT_BLOCKS, INCOMPLETE_ENCOUNTERS, INCOMPLETE_ROLE_ABILITIES].join('|')}) extracted$`,
);
export const SUSPICIOUS_REASON_FALLBACK = 'Suspicious extraction result';
export const INCOMPLETE_REASON_FALLBACK = 'Fewer rows than the source holds';
/** Every value `derived_fields` can hold (extractorRules.ts derived.add and finishWeaponRows, GameDataExtractor armor covers). */
const DERIVED_FIELDS = ['cost_unit', 'slot_cost', 'stats', 'covers', 'is_set', 'counterpart', 'quality', 'style_descriptors'] as const;
const CATEGORY_STATUSES: ReadonlySet<string> = new Set(['success', 'failed', 'suspicious']);
const COUNT_KEYS = ['count', 'low_confidence_count', 'dropped_count', 'table_only_count', 'truncated_count', 'failed_chunks', 'count_corrected_from'] as const;
const LENGTH_ONLY_KEYS = ['validation_warnings', 'dropped_routing_items', 'dropped_dedup_items'] as const;
const MAX_PUBLIC_ARRAY = 1000;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

const own = (o: Record<string, unknown>, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const publicStatus = (v: unknown): string => (typeof v === 'string' && CATEGORY_STATUSES.has(v) ? v : 'failed');

function projectTopLevel(meta: Record<string, unknown>, out: Record<string, unknown>): void {
  const at = own(meta, 'extracted_at');
  if (typeof at === 'string' && at.length <= 40 && ISO_RE.test(at)) out.extracted_at = at;
  const expected = own(meta, 'expected_categories');
  if (Array.isArray(expected)) {
    out.expected_categories = CATALOG_CATEGORIES.filter(c => expected.includes(c));
  }
  for (const k of ['normalization_version', 'upgrade_version']) {
    const v = own(meta, k);
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  }
  const attempts = readUpgradeAttempts(meta);
  if (attempts) out.upgrade_attempts = attempts;
}

/** `/:id/status`: per-category counts, status, fixed reasons, allowlisted derived_fields, length-only arrays. */
export function projectStatusMetadata(meta: ExtractionMetadata): ExtractionMetadata {
  const src = meta as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (!isPlainObject(src)) return out as unknown as ExtractionMetadata;
  for (const cat of CATALOG_CATEGORIES) {
    const entry = own(src, cat);
    if (!isPlainObject(entry)) continue;
    const e: Record<string, unknown> = {};
    for (const k of COUNT_KEYS) {
      const v = own(entry, k);
      if (isCount(v)) e[k] = v;
    }
    for (const k of ['auto_retried', 'carried_from_snapshot']) {
      const v = own(entry, k);
      if (typeof v === 'boolean') e[k] = v;
    }
    e.status = publicStatus(own(entry, 'status'));
    const error = own(entry, 'error');
    if (typeof error === 'string') e.error = FIXED_CATEGORY_ERROR.test(error) ? error : CATEGORY_EXTRACTION_FAILED;
    const sr = own(entry, 'suspicious_reason');
    if (typeof sr === 'string') e.suspicious_reason = SUSPICIOUS_REASONS.has(sr) ? sr : SUSPICIOUS_REASON_FALLBACK;
    const ir = own(entry, 'incomplete_reason');
    if (typeof ir === 'string') e.incomplete_reason = INCOMPLETE_REASON_RE.test(ir) ? ir : INCOMPLETE_REASON_FALLBACK;
    const derived = own(entry, 'derived_fields');
    if (Array.isArray(derived)) e.derived_fields = DERIVED_FIELDS.filter(f => derived.includes(f));
    for (const k of LENGTH_ONLY_KEYS) {
      const v = own(entry, k);
      if (Array.isArray(v)) e[k] = Array.from({ length: Math.min(v.length, MAX_PUBLIC_ARRAY) }, () => ({}));
    }
    out[cat] = e;
  }
  projectTopLevel(src, out);
  return out as unknown as ExtractionMetadata;
}

/** `/extraction-summary`: per category only count and status. */
export function projectSummaryMetadata(meta: ExtractionMetadata): ExtractionMetadata {
  const src = meta as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (!isPlainObject(src)) return out as unknown as ExtractionMetadata;
  for (const cat of CATALOG_CATEGORIES) {
    const entry = own(src, cat);
    if (!isPlainObject(entry)) continue;
    const e: Record<string, unknown> = {};
    const count = own(entry, 'count');
    if (isCount(count)) e.count = count;
    e.status = publicStatus(own(entry, 'status'));
    out[cat] = e;
  }
  projectTopLevel(src, out);
  return out as unknown as ExtractionMetadata;
}
