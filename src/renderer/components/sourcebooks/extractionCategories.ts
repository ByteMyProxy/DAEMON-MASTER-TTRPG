/**
 * Display order, labels and per-category quality notes for the sourcebook extraction screens
 * (ExtractionReviewCard, ImportProgressCard, SourcebookCatalogPage, SourcebookAuditPage).
 * Pure module (no React) so it is testable without a component harness.
 */
import type { CatalogCategory } from '@shared/types/gamedata';
import type { ExtractionCategoryMetadata, ExtractionMetadata } from '@shared/types/rag';

/**
 * Extractor order (GameDataExtractor VALID_CATEGORIES): the original 7, then the #259 categories, then lifepath, then
 * situational-modifiers (#468), then role-templates (#484), then net-architecture (#573), then item-repair (#495), then medical-services (#556), then range-table (#519), then special-moves (#527), then economy (#616).
 */
export const EXTRACTION_ORDER: readonly CatalogCategory[] = [
  'weapons', 'cyberware', 'gear', 'armor', 'fashion', 'programs', 'vehicles',
  'skills', 'critical-injuries', 'ammunition', 'weapon-attachments', 'lifepath', 'situational-modifiers', 'role-templates',
  'net-architecture', 'item-repair', 'medical-services', 'range-table', 'special-moves', 'economy', 'hazards', 'npc-stat-blocks', 'encounters', 'role-abilities',
];

const CATEGORY_LABELS: ReadonlyMap<CatalogCategory, string> = new Map<CatalogCategory, string>([
  ['weapons', 'Weapons'],
  ['armor', 'Armor'],
  ['cyberware', 'Cyberware'],
  ['gear', 'Gear'],
  ['fashion', 'Fashion'],
  ['programs', 'Programs'],
  ['vehicles', 'Vehicles'],
  ['skills', 'Skills'],
  ['critical-injuries', 'Critical Injuries'],
  ['ammunition', 'Ammunition'],
  ['weapon-attachments', 'Weapon Attachments'],
  ['lifepath', 'Lifepath'],
  ['situational-modifiers', 'Situational Modifiers'],
  ['role-templates', 'Role Templates'],
  ['net-architecture', 'NET Architecture'],
  ['item-repair', 'Item Repair'],
  ['medical-services', 'Medical Procedures'],
  ['range-table', 'Range Tables'],
  ['special-moves', 'Special Moves'],
  ['economy', 'Economy'],
  ['hazards', 'Hazards'],
  ['npc-stat-blocks', 'Stat Blocks'],
  ['encounters', 'Encounters'],
  ['role-abilities', 'Role Abilities'],
]);

export function categoryLabel(category: CatalogCategory): string {
  return CATEGORY_LABELS.get(category) ?? category;
}

/** "<n> chunk(s) failed" for a category whose LLM chunks threw, were unparsable, or answered a non-array (#285). */
export function failedChunksNote(meta: Pick<ExtractionCategoryMetadata, 'failed_chunks'> | null | undefined): string | null {
  const n = meta?.failed_chunks;
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) return null;
  return `${n} ${n === 1 ? 'chunk' : 'chunks'} failed`;
}

/**
 * True when some category dropped items (schema validation or gear routing) or carries validation warnings:
 * a book with no catalog items still shows its per-category table then, so the loss stays visible (#285).
 */
export function hasExtractionLoss(metadata: ExtractionMetadata | null | undefined): boolean {
  if (!metadata) return false;
  return EXTRACTION_ORDER.some(cat => {
    const meta = metadata[cat];
    if (!meta) return false;
    return (typeof meta.dropped_count === 'number' && meta.dropped_count > 0)
      || (Array.isArray(meta.dropped_routing_items) && meta.dropped_routing_items.length > 0)
      || (Array.isArray(meta.validation_warnings) && meta.validation_warnings.length > 0);
  });
}

export type CategoryBadgeKind = 'incomplete' | 'derived' | 'dropped';
export type CategoryBadge = { kind: CategoryBadgeKind; text: string };

type BadgeSource = Pick<ExtractionCategoryMetadata, 'incomplete_reason' | 'derived_fields' | 'dropped_count'>;

/**
 * Quality notes for one category's extraction metadata, so a category that came back short
 * (or with code-derived fields) is visible instead of silently indexed.
 * Metadata comes from a file on disk: every field is type-checked before use.
 */
export function categoryBadges(meta: BadgeSource | null | undefined): CategoryBadge[] {
  if (!meta) return [];
  const badges: CategoryBadge[] = [];
  if (typeof meta.incomplete_reason === 'string' && meta.incomplete_reason.length > 0) {
    badges.push({ kind: 'incomplete', text: `Incomplete: ${meta.incomplete_reason}` });
  }
  if (Array.isArray(meta.derived_fields)) {
    for (const field of meta.derived_fields) {
      if (typeof field === 'string' && field.length > 0) {
        badges.push({ kind: 'derived', text: `${field} derived: please verify` });
      }
    }
  }
  const dropped = meta.dropped_count;
  if (typeof dropped === 'number' && Number.isFinite(dropped) && dropped > 0) {
    badges.push({ kind: 'dropped', text: `${dropped} dropped by schema validation` });
  }
  return badges;
}
