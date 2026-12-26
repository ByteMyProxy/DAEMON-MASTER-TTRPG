/** Option Slots of each body location, for cyberware without a foundation (#544, Core PDF p.112, p.359, p.363, p.365; FAQ p.6). */
export const BODY_SLOT_LIMIT = 7;
export const BODY_LOCATIONS = ['fashionware', 'internal', 'external'] as const;
export type BodyLocation = typeof BODY_LOCATIONS[number];
export const LOCATION_FULL_TEXT = 'No free option slots in this part of the body';

/**
 * The one cyberware name canonicaliser (HL lookup, piece classification, pending key). Also the catalog name match of
 * `getItemByKey` and the wizard's creation lookup (#473), so pricing and install rules agree on one name form.
 * A space before a trademark sign does not count: imports print it both ways, and owned items are found by name (#549).
 */
export function canonicalCyberwareName(s: string): string {
  return s.replace(/ (?=[®™©℠])/g, '').normalize('NFKC').trim().toLowerCase();
}

/** Foundation slots_provided per named foundation (fallback when item_data lacks the field) */
export const FOUNDATION_SLOTS: Record<string, number> = {
  'Neural Link':      5,
  'Cybereye':         3,
  'Cyberaudio Suite': 3,
  'Cyberarm':         4,
  'Cyberleg':         3,
};
