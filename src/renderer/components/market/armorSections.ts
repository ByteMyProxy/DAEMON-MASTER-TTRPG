import { shieldArmors, slotArmors, type SlotArmorLike } from '@/components/character/create/armorSlots';

/** Market armor subsections: head/body armor by slot, shields (HP, no SP) only in their own section. */
export function armorSections<T extends SlotArmorLike>(entries: T[]): { head: T[]; body: T[]; shields: T[] } {
  return {
    head: slotArmors(entries, 'head'),
    body: slotArmors(entries, 'body'),
    shields: shieldArmors(entries),
  };
}
