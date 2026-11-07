import type { Armor } from '@shared/types/gamedata';

/**
 * Armor offered for the head or body slot. Core Rulebook: armor is bought individually for the head or body.
 * Shields use HP (no SP) and are carried in addition to worn armor, so they never occupy a slot.
 */
export function slotArmors(items: Armor[], slot: 'head' | 'body'): Armor[] {
  return items.filter((a) => a.sp !== undefined && a.covers?.includes(slot));
}
