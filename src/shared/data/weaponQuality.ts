/**
 * #607: melee and ranged weapons in Poor or Excellent quality (Core Rulebook PDF p.343). Pure, server and UI. Both prices come from the
 * catalog's `weapon-quality` rows at use time; a weapon whose standard price stands in no row is sold in standard quality only (#252).
 */
import type { EconomyRow, WeaponQualityRow } from '../types/gamedata.js';
import { higherCategory, marketCategory } from '../rules/market.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { validCost } from './catalogGuards.js';
import { priceCategoryForCost } from './priceCategory.js';

export const BOUGHT_QUALITIES = ['poor', 'excellent'] as const;
export type BoughtQuality = typeof BOUGHT_QUALITIES[number];

export const WEAPON_QUALITY_ERRORS = Object.freeze({
  NO_TABLE: 'What Poor and Excellent Quality weapons cost is not in the catalog: re-extract the Core Rulebook in Sourcebooks',
  NOT_OFFERED: 'This item is not sold in another quality',
});

type Row = Record<string, unknown>;
export const isBoughtQuality = (v: unknown): v is BoughtQuality => (BOUGHT_QUALITIES as readonly unknown[]).includes(v);
const QUALITY_NAMES: Readonly<Record<BoughtQuality, string>> = { poor: 'Poor Quality', excellent: 'Excellent Quality' };

/** Exotics, and rows that say their own quality, come in that one only. */
export const hasQualities = (item: object): boolean => {
  const type = ownValue(item, 'type');
  return (type === 'melee' || type === 'ranged') && !isBoughtQuality(ownValue(item, 'quality'));
};

/** The catalog row of a weapon as it is sold in this quality, or the fixed text why it is not. */
export function inQuality(item: Row, category: string, quality: BoughtQuality, rows: readonly EconomyRow[]): Row | string {
  if (category !== 'weapons' || !hasQualities(item)) return WEAPON_QUALITY_ERRORS.NOT_OFFERED;
  const table = rows.filter((r): r is WeaponQualityRow => r.kind === 'weapon-quality');
  if (table.length === 0) return WEAPON_QUALITY_ERRORS.NO_TABLE;
  const standard = ownValue(item, 'cost');
  const cost = table.find((r) => r.cost === standard)?.[quality];
  const category_ = priceCategoryForCost(cost);
  if (!validCost(cost) || category_ === null) return WEAPON_QUALITY_ERRORS.NOT_OFFERED;
  // A category the catalog names above the price (#619) is no lower for another quality
  const named = marketCategory(item);
  const availability = named === null || named === priceCategoryForCost(standard) ? category_ : higherCategory(named, category_);
  return { ...item, quality, cost, availability };
}

/** The qualities a weapon is sold in beside the standard one, with the row of each. */
export const otherQualities = (item: Row, category: string, rows: readonly EconomyRow[]): { quality: BoughtQuality; item: Row }[] =>
  BOUGHT_QUALITIES.flatMap((quality) => {
    const sold = inQuality(item, category, quality, rows);
    return typeof sold === 'string' ? [] : [{ quality, item: sold }];
  });

/** The quality an owned weapon was bought in, by its item data; undefined for a standard one and for an exotic. */
export function boughtQuality(itemData: unknown): BoughtQuality | undefined {
  const data = asObject(itemData);
  const quality = ownValue(data, 'quality');
  return data && isBoughtQuality(quality) && ownValue(data, 'type') !== 'exotic' ? quality : undefined;
}

/** What to price an owned row with: the row of its quality. Without a price for that today, no price, so that what is stored with the item counts. */
export function pricedAs(itemData: unknown, catalogItem: Row | null, rows: readonly EconomyRow[]): Row | null {
  const quality = boughtQuality(itemData);
  if (quality === undefined || !catalogItem || !hasQualities(catalogItem)) return catalogItem;
  const sold = inQuality(catalogItem, 'weapons', quality, rows);
  return typeof sold === 'string' ? null : sold;
}

export const qualityName = (name: string, quality: BoughtQuality | undefined): string => (quality === undefined ? name : `${name} (${QUALITY_NAMES[quality]})`);

/** A weapon whose quality has no price: without the standard one, so that a sale asks what it is worth. An exotic stays what it is. */
export function unpricedQuality(item: Row, quality: BoughtQuality): Row {
  if (!hasQualities(item)) return item;
  const { cost: _cost, availability: _availability, ...rest } = item;
  return { ...rest, quality };
}
