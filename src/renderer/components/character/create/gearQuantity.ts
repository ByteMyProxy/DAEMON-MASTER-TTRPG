/**
 * #474 A3: adding a wizard gear entry. Only ammunition entries (same canonical name and ammo type) and weapon
 * attachment entries (same canonical name) merge into one entry with a purchase count (+1, at most 10, the
 * Market's line cap); ordinary gear always appends, as before. Pure.
 */
import type { GearItem } from '@shared/types/character';
import { CREATION_AMMO_CATEGORY, CREATION_ATTACHMENT_CATEGORY, creationQty } from '@shared/data/creationPurchases';
import { CHECKOUT_MAX_QUANTITY } from '@shared/schemas/checkoutLimits';
import { canonicalCyberwareName } from '@shared/utils/cyberware';

type GearList = ReadonlyArray<string | GearItem>;

/** Whether an entry counts purchases (ammunition with a type, or a weapon attachment). */
export function isCountedGearEntry(e: GearItem): boolean {
  return (e.category === CREATION_AMMO_CATEGORY && e.ammo_type !== undefined) || e.category === CREATION_ATTACHMENT_CATEGORY;
}

/** Whether two entries are the same counted purchase line (category, canonical name, and for ammo the type). */
export function sameGearLine(a: GearItem, b: GearItem): boolean {
  return isCountedGearEntry(a) && isCountedGearEntry(b)
    && a.category === b.category
    && canonicalCyberwareName(a.name) === canonicalCyberwareName(b.name)
    && (a.category !== CREATION_AMMO_CATEGORY || a.ammo_type === b.ammo_type);
}

/** The gear list with `item` added: a counted line gains one purchase (capped at 10); anything else is appended. */
export function mergeGearEntry(gear: GearList, item: GearItem): Array<string | GearItem> {
  if (isCountedGearEntry(item)) {
    const i = gear.findIndex(g => typeof g !== 'string' && sameGearLine(g, item));
    if (i !== -1) {
      const existing = gear[i] as GearItem;
      const next = gear.slice();
      next[i] = { ...existing, quantity: Math.min(creationQty(existing) + 1, CHECKOUT_MAX_QUANTITY) };
      return next;
    }
    return [...gear, { ...item, quantity: creationQty(item) }];
  }
  return [...gear, item];
}

/** The gear list with entry `index` set to `quantity` purchases, clamped to 1-10; only counted entries change. */
export function setGearQuantity(gear: GearList, index: number, quantity: number): Array<string | GearItem> {
  const entry = gear[index];
  if (entry === undefined || typeof entry === 'string' || !isCountedGearEntry(entry)) return gear.slice();
  const q = Number.isFinite(quantity) ? Math.min(Math.max(Math.trunc(quantity), 1), CHECKOUT_MAX_QUANTITY) : 1;
  const next = gear.slice();
  next[index] = { ...entry, quantity: q };
  return next;
}
