/**
 * Wizard gear lines (#474 A3, #481). Every entry except a program counts purchases: adding one that is already listed
 * (same category, canonical name and, for ammunition, type) raises its count, at most 10 (the Market's line cap). Pure.
 */
import type { GearItem } from '@shared/types/character';
import { creationQty } from '@shared/data/creationPurchases';
import { CHECKOUT_MAX_QUANTITY } from '@shared/schemas/checkoutLimits';
import { canonicalCyberwareName } from '@shared/utils/cyberware';

type GearList = ReadonlyArray<string | GearItem>;

/** Identity of a purchase line. */
export const gearLineKey = (e: Pick<GearItem, 'category' | 'name' | 'ammo_type'>): string =>
  JSON.stringify([e.category, canonicalCyberwareName(e.name), e.ammo_type ?? '']);

/** The gear list with one more purchase of `item`. */
export function mergeGearEntry(gear: GearList, item: GearItem): Array<string | GearItem> {
  if (item.category === 'Program') return [...gear, item];
  const key = gearLineKey(item);
  const i = gear.findIndex(g => typeof g !== 'string' && gearLineKey(g) === key);
  if (i === -1) return [...gear, { ...item, quantity: creationQty(item) }];
  return setGearQuantity(gear, i, creationQty(gear[i] as GearItem) + 1);
}

/** The gear list with entry `index` set to `quantity` purchases, clamped to 1-10. */
export function setGearQuantity(gear: GearList, index: number, quantity: number): Array<string | GearItem> {
  const next = gear.slice();
  const entry = gear[index];
  if (entry === undefined || typeof entry === 'string' || entry.category === 'Program') return next;
  const q = Number.isFinite(quantity) ? Math.min(Math.max(Math.trunc(quantity), 1), CHECKOUT_MAX_QUANTITY) : 1;
  next[index] = { ...entry, quantity: q };
  return next;
}
