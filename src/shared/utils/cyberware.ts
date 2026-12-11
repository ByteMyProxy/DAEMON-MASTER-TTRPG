import type { CharacterCyberware } from '../types/character.js';
import type { Cyberware } from '../types/gamedata.js';

export const BODY_SLOT_LIMIT = 7;
export const BODY_SLOT_TYPES = new Set(['internal', 'external', 'fashionware']);

/** Sum slot_cost for each child against catalog (default 1 if not found) */
export function countUsedSlots(children: CharacterCyberware[], catalog: Cyberware[]): number {
  return children.reduce((sum, child) => {
    const cat = catalog.find((c) => c.name === child.name);
    return sum + (cat?.slot_cost ?? 1);
  }, 0);
}

/** Count items consuming body slots (internal + external + fashionware) */
export function countBodySlots(cyberware: (string | CharacterCyberware)[]): number {
  return cyberware.filter(
    (c) => typeof c !== 'string' && BODY_SLOT_TYPES.has(c.type)
  ).length;
}

/**
 * The one cyberware name canonicaliser (HL lookup, piece classification, pending key). Also the catalog name match of
 * `getItemByKey` and the wizard's creation lookup (#473), so pricing and install rules agree on one name form.
 */
export function canonicalCyberwareName(s: string): string {
  return s.normalize('NFKC').trim().toLowerCase();
}

/** Foundation slots_provided per named foundation (fallback when item_data lacks the field) */
export const FOUNDATION_SLOTS: Record<string, number> = {
  'Neural Link':      5,
  'Cybereye':         3,
  'Cyberaudio Suite': 3,
  'Cyberarm':         4,
  'Cyberleg':         3,
};
