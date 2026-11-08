import { isShield } from '@shared/data/shields';

export type SlotArmorLike = { sp?: number; hp?: number; covers?: readonly string[] };

/**
 * Armor offered for the head or body slot. Core Rulebook: armor is bought individually for the head or body.
 * Shields use HP (no SP) and are carried in addition to worn armor, so they never occupy a slot.
 */
export function slotArmors<T extends SlotArmorLike>(items: T[], slot: 'head' | 'body'): T[] {
  return items.filter((a) => a.sp !== undefined && a.covers?.includes(slot));
}

/** Shields (HP, no SP; Core Rulebook p.725), offered in their own section. */
export function shieldArmors<T extends SlotArmorLike>(items: T[]): T[] {
  return items.filter((a) => isShield(a));
}
