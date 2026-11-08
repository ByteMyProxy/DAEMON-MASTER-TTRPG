/**
 * Shield helpers shared by server and renderer (issue #286).
 * Core Rulebook p.723/p.725: a shield is armor with Hit Points (no SP); the shield takes the entire
 * attack to its HP and is destroyed at 0 HP. A "shield row" in inventory is always an `armor` row
 * whose item data passes `isShield`.
 */

/** The one shield HP bound, shared by isShield, the catalog guards and the extractor's GEAR/ARMOR schemas. */
export const MAX_SHIELD_HP = 100;

/** True for an integer in [0, MAX_SHIELD_HP]. */
export function validShieldHp(hp: unknown): boolean {
  return typeof hp === 'number' && Number.isInteger(hp) && hp >= 0 && hp <= MAX_SHIELD_HP;
}

/** True for item data with an integer `hp` in [0, 100] and no `sp`. */
export function isShield(item: unknown): boolean {
  if (typeof item !== 'object' || item === null) return false;
  const rec = item as Record<string, unknown>;
  return rec.sp === undefined && validShieldHp(rec.hp);
}

/** Parsed item data: a non-string is returned as is, bad JSON gives null. */
export function parseItemData(itemData: string | object | null): unknown {
  if (typeof itemData !== 'string') return itemData;
  try {
    return JSON.parse(itemData);
  } catch {
    return null;
  }
}

export type ShieldHp = { current: number; max: number; destroyed: boolean };

/** Fixed text for the server's 'two_handed_weapon' equip warning (dormant until weapons carry `hands`). */
export const TWO_HANDED_WARNING = 'Shield equipped while a two-handed weapon is equipped.';

/**
 * Current/max HP of a shield's item data. A missing or invalid `current_hp` means full;
 * a present one is rounded down and clamped to [0, hp]. Returns null for non-shields or bad JSON.
 */
export function shieldHp(itemData: string | object): ShieldHp | null {
  const parsed = parseItemData(itemData);
  if (!isShield(parsed)) return null;
  const rec = parsed as Record<string, unknown>;
  const max = rec.hp as number;
  const raw = rec.current_hp;
  const current = typeof raw === 'number' && Number.isFinite(raw)
    ? Math.min(max, Math.max(0, Math.floor(raw)))
    : max;
  return { current, max, destroyed: current === 0 };
}

/** Shield HP of an inventory row: only an `armor` row can be a shield row. Null otherwise. */
export function shieldRowHp(row: { item_category: string; item_data: string | object }): ShieldHp | null {
  return row.item_category === 'armor' ? shieldHp(row.item_data) : null;
}

/** True when an equipped weapon row carries `hands: 2` (dormant until catalog data has `hands`). */
export function equippedTwoHanded(items: ReadonlyArray<{ item_category: string; equipped: number; item_data: string }>): boolean {
  return items.some(i => {
    if ((i.item_category !== 'weapon' && i.item_category !== 'weapons') || i.equipped !== 1) return false;
    const parsed = parseItemData(i.item_data);
    return typeof parsed === 'object' && parsed !== null && (parsed as Record<string, unknown>).hands === 2;
  });
}
