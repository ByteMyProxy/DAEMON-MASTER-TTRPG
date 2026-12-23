import { priceCategoryForCost } from './shieldRepair.js';

const TOP_CATEGORIES: readonly unknown[] = ['luxury', 'super_luxury'];

/** #481: the shop's note on an item for which `isLuxuryItem` holds. Advice only (Core Rulebook PDF p.96), never a block. */
export const LUXURY_CAUTION = 'Luxury price: can unbalance a new character (Core PDF p.96)';

/** Luxury price category or higher: the catalog's own category when the row has one, else its cost. */
export function isLuxuryItem(item: { cost?: unknown; availability?: unknown }): boolean {
  return TOP_CATEGORIES.includes(item.availability ?? priceCategoryForCost(item.cost));
}
