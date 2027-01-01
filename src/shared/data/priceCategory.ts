import type { PriceCategory } from '../types/gamedata.js';
import { validCost } from './catalogGuards.js';

/** Market Price per category, highest first (Core "Buying and Selling", printed p.385). */
const PRICE_CATEGORY_FLOORS: readonly (readonly [number, PriceCategory])[] = [
  [10_000, 'super_luxury'],
  [5_000, 'luxury'],
  [1_000, 'very_expensive'],
  [500, 'expensive'],
  [100, 'premium'],
  [50, 'costly'],
  [20, 'everyday'],
];
const CHEAP_PRICE = 10;

/** What an item of this category costs when only its category is printed. Cheap has no price of its own above the floors. */
export const marketPriceOf = (category: PriceCategory): number => PRICE_CATEGORY_FLOORS.find(([, c]) => c === category)?.[0] ?? CHEAP_PRICE;

/** The highest category whose Market Price is <= cost (below 20eb: Cheap); null for an invalid cost (#293). */
export function priceCategoryForCost(cost: unknown): PriceCategory | null {
  if (!validCost(cost)) return null;
  for (const [floor, category] of PRICE_CATEGORY_FLOORS) if (cost >= floor) return category;
  return 'cheap';
}

const TOP_CATEGORIES: readonly unknown[] = ['luxury', 'super_luxury'];

/** #481: the shop's note on an item for which `isLuxuryItem` holds. Advice only (Core Rulebook PDF p.96), never a block. */
export const LUXURY_CAUTION = 'Luxury price: can unbalance a new character (Core PDF p.96)';

/** Luxury price category or higher: the catalog's own category when the row has one, else its cost. */
export function isLuxuryItem(item: { cost?: unknown; availability?: unknown }): boolean {
  return TOP_CATEGORIES.includes(item.availability ?? priceCategoryForCost(item.cost));
}
