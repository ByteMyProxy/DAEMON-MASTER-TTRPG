import { shieldHp } from '../../../shared/data/shields.js';

export interface GMInventoryItem {
  item_name: string;
  item_category: string;
  quantity: number;
  equipped: boolean;
  /** Present only on shield rows (armor rows whose item data is a shield, issue #286). */
  shield_hp?: { current: number; max: number };
}

/**
 * O2: Project inventory to GM-relevant fields only. item_data is a full JSON blob (up to 4KB per
 * item); the GM needs name/category/qty/equipped, not the raw item definition. Saves ~1,000-1,500
 * tokens per turn. Shield rows add their own current/max HP; item_data is never projected.
 */
export function projectInventoryForGM(
  items: ReadonlyArray<{ item_name: string; item_category: string; quantity: number; equipped: number; item_data: string }>,
): GMInventoryItem[] {
  return items.map(({ item_name, item_category, quantity, equipped, item_data }) => {
    const projected: GMInventoryItem = { item_name, item_category, quantity, equipped: equipped === 1 };
    if (item_category === 'armor') {
      const hp = shieldHp(item_data);
      if (hp) projected.shield_hp = { current: hp.current, max: hp.max };
    }
    return projected;
  });
}
