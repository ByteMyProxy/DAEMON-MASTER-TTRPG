import type { InventoryItem } from '@/state/inventoryStore';
import { heldIn, vialPoison } from '@shared/data/cyberweapon';
import { isDropped } from '@shared/combat/aimedShot';
import { isUnpricedKey } from '@shared/data/unpricedKey';
import { parseJsonObject } from '@shared/utils/rawObject';

/** #600: the vials that can go on a blade: the book lists them as gear and as weapons. Not one that is in an implant or on the ground. */
export const looseVials = (rows: readonly InventoryItem[]): { id: string; name: string; quantity: number }[] =>
  rows.filter((r) => (r.item_category === 'gear' || r.item_category === 'weapons') && !isUnpricedKey(r.item_key) && vialPoison(r.item_name) !== null
    && !isDropped(parseJsonObject(r.item_data) ?? {}) && !rows.some((h) => h.item_category === 'cyberware' && h.id === heldIn(r.item_data)))
    .map((v) => ({ id: v.id, name: v.item_name, quantity: v.quantity }));
