/**
 * Item repair hint shared by server and renderer (issue #295).
 * Core Rulebook PDF p.480 "Item Repair" (printed CP:R p.140 sidebar): "The DV and amount of time it takes you
 * to repair a damaged/destroyed item with a TECH Skill to perfect condition is based on the Price Category of
 * the item". The app does not roll the check or track time; it only shows these values.
 */
import type { ItemRepairHint } from '../types/combat.js';
import { parseItemData } from './shields.js';
import { validCost } from './catalogGuards.js';

type RepairRow = Readonly<{ dv: number; time: string }>;

/** Keyed by the catalog `availability` values. Core Rulebook PDF p.480 "Item Repair". */
const ITEM_REPAIR_TABLE: Readonly<Record<string, RepairRow>> = Object.freeze({
  cheap: Object.freeze({ dv: 9, time: '1 Hour' }),
  everyday: Object.freeze({ dv: 9, time: '1 Hour' }),
  costly: Object.freeze({ dv: 13, time: '6 Hours' }),
  premium: Object.freeze({ dv: 17, time: '1 Day' }),
  expensive: Object.freeze({ dv: 21, time: '1 Week' }),
  very_expensive: Object.freeze({ dv: 24, time: '2 Weeks' }),
  luxury: Object.freeze({ dv: 29, time: '1 Month' }),
  super_luxury: Object.freeze({ dv: 29, time: '1 Month per 10,000eb of Item Price' }),
});

/**
 * Repair DV/time from the item's `availability`. `item_data` is untrusted (snapshot restore writes it
 * unvalidated), so only a string that is an own key of the table is accepted; anything else returns null.
 */
export function itemRepairHint(itemData: string | object | null): ItemRepairHint | null {
  const parsed = parseItemData(itemData);
  if (typeof parsed !== 'object' || parsed === null) return null;
  const availability = (parsed as Record<string, unknown>).availability;
  if (typeof availability !== 'string' || !Object.hasOwn(ITEM_REPAIR_TABLE, availability)) return null;
  const row = ITEM_REPAIR_TABLE[availability];
  return { category: availability, dv: row.dv, time: row.time };
}

export type PriceCategory =
  | 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';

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

/** Highest category whose Market Price is <= cost (below 20eb: Cheap); null for an invalid cost (#293). */
export function priceCategoryForCost(cost: unknown): PriceCategory | null {
  if (!validCost(cost)) return null;
  for (const [floor, category] of PRICE_CATEGORY_FLOORS) if (cost >= floor) return category;
  return 'cheap';
}

/** Super Luxury months are computed only up to this cost; above it the fixed table text is shown. */
const SUPER_LUXURY_MONTHS_MAX_COST = 1_000_000;

/** Repair DV/time from an item's cost via its price category (#293). Super Luxury: 1 Month per 10,000eb, rounded up. */
export function repairHintForCost(cost: unknown): ItemRepairHint | null {
  const category = priceCategoryForCost(cost);
  if (category === null) return null;
  const row = ITEM_REPAIR_TABLE[category];
  if (category === 'super_luxury' && (cost as number) <= SUPER_LUXURY_MONTHS_MAX_COST) {
    const months = Math.ceil((cost as number) / 10_000);
    return { category, dv: row.dv, time: `${months} ${months === 1 ? 'Month' : 'Months'}` };
  }
  return { category, dv: row.dv, time: row.time };
}

/** Fixed text for the UI; built from the table's `dv`/`time` only, never from the category or raw input. */
export function formatRepairHint(hint: ItemRepairHint | null, skill: 'TECH skill' | 'Cybertech' = 'TECH skill'): string {
  if (!hint) return 'DV and time by price category (Core Rulebook p.480)';
  return `${skill} check DV${hint.dv}, ${hint.time} (Core Rulebook p.480)`;
}
