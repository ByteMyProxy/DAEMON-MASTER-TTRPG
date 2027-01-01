/**
 * Pure SourcebookAuditPage helpers (no React), so the page logic is testable without a component harness.
 */
import { CATALOG_CATEGORIES, catalogItemKey, parseInjuryKey, type CatalogCategory } from '@shared/types/gamedata';
import { AMMO_COST_UNITS, CHARACTER_STATS, SKILL_CATEGORIES } from '@shared/data/catalogGuards';
import type { ExtractionCategoryMetadata } from '@shared/types/rag';
import { categoryBadges } from '@/components/sourcebooks/extractionCategories';
import type { SourcebookRecovery } from '@/lib/api';

export function isCatalogCategory(value: string): value is CatalogCategory {
  return (CATALOG_CATEGORIES as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------
// Correction keys
// ---------------------------------------------------------------------------

/**
 * UI key of a stored correction or catalog item: `${category}:${itemKey}`, where `itemKey` is the
 * backend correction key (`catalogItemKey`: `location:name` for critical injuries, else `name`).
 */
export function correctionKey(category: string, itemKey: string): string {
  return `${category}:${itemKey}`;
}

/**
 * UI key of a drop-log routing item, matching `correctionKey(c.category, c.item_name)` of the
 * correction stored for it. Critical injuries are keyed `location:name` (from the item name when it
 * already carries the prefix, else from `original_item`), so `body:Foreign Object` and
 * `head:Foreign Object` stay distinct.
 */
export function dropItemKey(
  category: string,
  item: { name: string; original_item?: Record<string, unknown> },
): string {
  if (category !== 'critical-injuries') return correctionKey(category, item.name);
  if (parseInjuryKey(item.name).location) return correctionKey(category, item.name);
  const key = item.original_item ? catalogItemKey('critical-injuries', item.original_item) : undefined;
  return correctionKey(category, key ?? item.name);
}

/** #665: false for a row that belongs to no category (a services price list): it has no destination and no fix to propose. */
export function hasRoutingTarget(item: { target: string }): boolean {
  return item.target !== 'none';
}

/** Readable form of a correction key: `Foreign Object (head)` for `head:Foreign Object`, else unchanged. */
export function displayItemKey(category: string, itemKey: string): string {
  if (category !== 'critical-injuries') return itemKey;
  const { location, name } = parseInjuryKey(itemKey);
  return location ? `${name} (${location})` : itemKey;
}

// ---------------------------------------------------------------------------
// Item field editing (ItemFieldTable)
// ---------------------------------------------------------------------------

/** RAG-validated CPR Night Market cost->availability tiers (Core Rulebook p.385). */
export function costToAvailability(cost: number): string {
  if (cost <= 10)   return 'cheap';
  if (cost <= 20)   return 'everyday';
  if (cost <= 50)   return 'costly';
  if (cost <= 100)  return 'premium';
  if (cost <= 500)  return 'expensive';
  if (cost <= 1000) return 'very_expensive';
  if (cost <= 5000) return 'luxury';
  return 'super_luxury';
}

/**
 * Returns a copy of `item` with `key` set to `val`. A numeric `cost` edit re-derives `availability`
 * only when the item already has an `availability` field, so categories without one never gain it.
 */
export function applyFieldEdit(item: Record<string, unknown>, key: string, val: unknown): Record<string, unknown> {
  const next: Record<string, unknown> = { ...item };
  Object.defineProperty(next, key, { value: val, enumerable: true, writable: true, configurable: true });
  if (key === 'cost' && typeof val === 'number' && Number.isFinite(val) && Object.hasOwn(item, 'availability')) {
    next.availability = costToAvailability(val);
  }
  return next;
}

/** Fields that get a multi-line textarea instead of a single-line input. */
export const MULTILINE_FIELDS: ReadonlySet<string> = new Set(['description', 'notes', 'effect', 'flavor', 'special', 'text']);

/** Fields that should always be stored as numbers (even if the LLM returned them as strings). */
export const NUMERIC_FIELDS: ReadonlySet<string> = new Set([
  'cost', 'sp', 'penalty', 'rof', 'magazine', 'slot_cost',
  'slots_provided', 'max_per_character', 'seats', 'bonus',
  'roll', 'death_save_penalty', 'cost_multiplier',
  'sdp', 'combat_move', 'narrative_mph', 'narrative_kph',  // #476 R-A9: vehicle table numbers
]);

/** Converts a text-input value to a number for numeric fields (or fields that already hold a number). */
export function coerceFieldInput(key: string, raw: string, previous: unknown): string | number {
  const numeric = NUMERIC_FIELDS.has(key) || typeof previous === 'number';
  return numeric && raw !== '' && !isNaN(Number(raw)) ? Number(raw) : raw;
}

/**
 * All known field names across game data categories, used as datalist suggestions when adding
 * a new field, so admins see "notes" before they type "note", "description" before "desc", etc.
 */
export const KNOWN_FIELD_NAMES: readonly string[] = [
  // Universal
  'name', 'source', 'cost', 'availability', 'description', 'notes',
  // Weapons
  'type', 'damage', 'rof', 'magazine', 'hands', 'concealment',
  // Armor
  'sp', 'hp', 'penalty', 'covers',
  // Cyberware
  'humanity_loss', 'install', 'effect', 'option_slots', 'requires_humanity', 'limb_type',
  'slots_provided', 'max_per_character', 'bonus',
  // Gear / Fashion
  'category', 'style', 'quality', 'weight',
  // Programs
  'slot_cost', 'stats',
  // Vehicles
  'seats', 'move', 'bod', 'struct', 'passengers', 'sdp', 'combat_move', 'narrative_mph', 'narrative_kph', 'per_room', 'min_rooms',
  // Skills
  'stat', 'cost_multiplier',
  // Critical injuries
  'location', 'roll', 'quick_fix', 'treatment', 'death_save_penalty',
  // Ammunition / weapon attachments
  'cost_unit', 'compatible_ammo_types', 'eligible_weapons', 'prevents_concealment',
  // Misc
  'flavor', 'special', 'text', 'requires',
];

// Null-prototype map: field names come from catalog items and must never hit Object.prototype.
const FIELD_OPTIONS: Record<string, readonly string[]> = Object.assign(Object.create(null) as Record<string, readonly string[]>, {
  availability: ['cheap', 'everyday', 'costly', 'premium', 'expensive', 'very_expensive', 'luxury', 'super_luxury'],
  install:      ['mall', 'clinic', 'hospital'],
  quality:      ['poor', 'standard', 'excellent'],
  limb_type:    ['arm', 'leg', 'both', 'covering'],
  // 'category' is the top-level game data bucket (used when a gear item is routed to another
  // category) and, on skills, the skill category: suggest both.
  category: [...CATALOG_CATEGORIES, ...SKILL_CATEGORIES],
  // 'type' is shared across categories: show all enum values as suggestions
  type: [
    'melee', 'ranged', 'exotic',
    'neuralware', 'cyberoptics', 'cyberaudio', 'internal', 'external', 'fashionware', 'borgware', 'cyberlimbs',
    'booster', 'defender', 'attacker', 'black_ice', 'utility',
  ],
  // Skills
  stat: [...CHARACTER_STATS],
  // Critical injuries
  location: ['body', 'head'],
  // Ammunition
  cost_unit: [...AMMO_COST_UNITS],
});

/** Static datalist suggestions for a constrained field, or undefined. */
export function fieldOptions(key: string): readonly string[] | undefined {
  return Object.hasOwn(FIELD_OPTIONS, key) ? FIELD_OPTIONS[key] : undefined;
}

// ---------------------------------------------------------------------------
// Drop log counts
// ---------------------------------------------------------------------------

export type AuditCategoryMetadata = Pick<
  ExtractionCategoryMetadata,
  'incomplete_reason' | 'derived_fields' | 'dropped_count' | 'truncated_count'
> & {
  dropped_routing_items?: unknown[];
  dropped_dedup_items?: unknown[];
};

/**
 * Actionable drop-log entries of one category: routing drops + dedup drops + truncated items,
 * plus one for an incomplete extraction. Derived fields and validation drop counts are shown as
 * notes but not counted.
 */
export function dropLogCount(meta: AuditCategoryMetadata | null | undefined): number {
  if (!meta) return 0;
  const len = (a: unknown) => (Array.isArray(a) ? a.length : 0);
  const truncated = typeof meta.truncated_count === 'number' && Number.isFinite(meta.truncated_count)
    ? Math.max(0, meta.truncated_count)
    : 0;
  const incomplete = typeof meta.incomplete_reason === 'string' && meta.incomplete_reason.length > 0 ? 1 : 0;
  return len(meta.dropped_routing_items) + len(meta.dropped_dedup_items) + truncated + incomplete;
}

/** True when the drop log has anything to show for this category (entries or notes). */
export function hasDropLogEntries(meta: AuditCategoryMetadata | null | undefined): boolean {
  return dropLogCount(meta) > 0 || categoryBadges(meta).length > 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Recovery tab (#273 P6): fixed labels, allowlisted words and counts only
// ---------------------------------------------------------------------------------------------------------------

export interface RecoveryRow {
  label: string;
  value: string;
}

/** The server already maps every word through RECOVERY_WORDS; the renderer also only shows word-shaped values. */
const WORD_RE = /^[a-z][a-z0-9_]{0,31}$/;

function recoveryWordText(value: unknown): string {
  return typeof value === 'string' && WORD_RE.test(value) ? value.replace(/_/g, ' ') : 'unknown';
}

function countText(value: unknown): string | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? String(value) : null;
}

function countRows(prefix: string, counts: Record<string, number> | undefined): RecoveryRow[] {
  if (!counts || typeof counts !== 'object') return [];
  const out: RecoveryRow[] = [];
  for (const key of Object.keys(counts).filter((k) => WORD_RE.test(k)).sort()) {
    const value = countText(counts[key]);
    if (value !== null) out.push({ label: `${prefix}: ${recoveryWordText(key)}`, value });
  }
  return out;
}

/**
 * #335: "recovered N, skipped art N, map-like N, rejected N, waiting for re-index N" (fixed phrases, counts only);
 * null when the route sent no OCR counts or any of them is not a non-negative integer.
 */
function ocrText(o: SourcebookRecovery['ocr']): string | null {
  if (!o || typeof o !== 'object') return null;
  const parts: Array<[string, unknown]> = [
    ['recovered', o.recovered], ['skipped art', o.art], ['map-like', o.map_like], ['rejected', o.rejected],
    ['waiting for re-index', o.waiting],
  ];
  const out: string[] = [];
  for (const [phrase, n] of parts) {
    const t = countText(n);
    if (t === null) return null;
    out.push(`${phrase} ${t}`);
  }
  return out.join(', ');
}

/** #333: "Source PDF" and "Conversion" rows from the route's booleans; fixed phrases only. */
function conversionRows(r: SourcebookRecovery | null): RecoveryRow[] {
  if (!r || typeof r.source_pdf_kept !== 'boolean') return [];
  if (!r.source_pdf_kept) return [{ label: 'Source PDF', value: 'not kept (no re-conversion needed from you)' }];
  const rows: RecoveryRow[] = [{ label: 'Source PDF', value: 'kept' }];
  if (r.conversion_current === false) {
    const value = r.conversion_retry_stopped === true ? 'not updated (stopped after 3 attempts)'
      : r.conversion_runs_here === false ? 'not updated (needs the Docling converter)'
        : 'update pending (next restart)';
    rows.push({ label: 'Conversion', value });
  }
  return rows;
}

/**
 * Rows for the Audit "Recovery" tab. A book with no current recovery (a legacy book, D8) shows the status only.
 * Never server text: every value is a word-shaped allowlisted word, a fixed phrase or a non-negative integer.
 */
export function recoveryRows(r: SourcebookRecovery | null): RecoveryRow[] {
  if (!r || r.recovery === 'not_run') return [{ label: 'Recovery', value: 'not run' }, ...conversionRows(r)];
  const rows: RecoveryRow[] = [{ label: 'Recovery', value: recoveryWordText(r.recovery) }, ...conversionRows(r)];
  const version = countText(r.recovery_version);
  if (version !== null) rows.push({ label: 'Recovery version', value: version });
  if (typeof r.current === 'boolean') rows.push({ label: 'Up to date', value: r.current ? 'yes' : 'no' });
  if (r.compose !== undefined) rows.push({ label: 'Compose', value: recoveryWordText(r.compose) });
  if (Array.isArray(r.partial_reasons) && r.partial_reasons.length > 0) {
    rows.push({ label: 'Partial reasons', value: r.partial_reasons.map(recoveryWordText).join(', ') });
  }
  const st = r.self_test;
  if (!st) {
    rows.push({ label: 'Self-test', value: 'not run' });
  } else {
    const reason = st.reason === null ? '' : ` (${recoveryWordText(st.reason)})`;
    const attempt = countText(st.attempt);
    rows.push({ label: 'Self-test', value: `${recoveryWordText(st.result)}${reason}${attempt === null ? '' : `, attempt ${attempt}`}` });
  }
  if (typeof r.last_upload === 'string') rows.push({ label: 'Last upload', value: recoveryWordText(r.last_upload) });
  const mismatch = countText(r.page_box_mismatch_pages);
  if (mismatch !== null) rows.push({ label: 'Page box mismatch pages', value: mismatch });
  const suppressed = countText(r.suppressed_content_words);
  if (suppressed !== null) rows.push({ label: 'Suppressed content words', value: suppressed });
  const llmAssisted = countText(r.llm_assisted);
  if (llmAssisted !== null) rows.push({ label: 'LLM-assisted regions', value: llmAssisted });
  if (r.llm_queue !== undefined) rows.push({ label: 'LLM queue', value: recoveryWordText(r.llm_queue) });
  const ocr = ocrText(r.ocr);
  if (ocr !== null) rows.push({ label: 'OCR', value: ocr });
  rows.push(...countRows('Regions', r.regions), ...countRows('Hidden lines', r.hidden_counts));
  return rows;
}
