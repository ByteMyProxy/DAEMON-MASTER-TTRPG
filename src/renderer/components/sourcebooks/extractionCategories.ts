/**
 * Display order, labels and per-category quality notes for the sourcebook extraction screens
 * (ExtractionReviewCard, ImportProgressCard, SourcebookCatalogPage, SourcebookAuditPage).
 * Pure module (no React) so it is testable without a component harness.
 */
import type { CatalogCategory } from '@shared/types/gamedata';
import type { ExtractionCategoryMetadata } from '@shared/types/rag';

/** Extractor order (GameDataExtractor VALID_CATEGORIES): the original 7, then the #259 categories. */
export const EXTRACTION_ORDER: readonly CatalogCategory[] = [
  'weapons', 'cyberware', 'gear', 'armor', 'fashion', 'programs', 'vehicles',
  'skills', 'critical-injuries', 'ammunition', 'weapon-attachments',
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
]);

export function categoryLabel(category: CatalogCategory): string {
  return CATEGORY_LABELS.get(category) ?? category;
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
