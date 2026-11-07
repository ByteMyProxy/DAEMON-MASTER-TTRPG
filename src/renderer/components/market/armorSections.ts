import { shieldArmors, slotArmors } from '@/components/character/create/armorSlots';

type ArmorLike = { sp?: number; hp?: number; covers?: readonly string[] };

/** Market armor subsections: head/body armor by slot, shields (HP, no SP) only in their own section. */
export function armorSections<T extends ArmorLike>(entries: T[]): { head: T[]; body: T[]; shields: T[] } {
  return {
    head: slotArmors(entries, 'head'),
    body: slotArmors(entries, 'body'),
    shields: shieldArmors(entries),
  };
}
