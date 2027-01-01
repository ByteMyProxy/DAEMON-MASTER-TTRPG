/**
 * Inventory category mapping for the Gear tab (pure). item_category is inconsistent: seeded rows use singular names
 * ('weapon', 'armor', 'cyberware') while Market purchases use the plural catalog keys ('weapons', 'ammunition',
 * 'weapon-attachments', ...).
 */

const TO_DISPLAY: ReadonlyMap<string, string> = new Map([
  ['weapons', 'weapon'],
  ['ammunition', 'ammo'],
  ['weapon-attachments', 'attachment'],
]);

const TO_CATALOG: ReadonlyMap<string, string> = new Map([
  ['weapon', 'weapons'],
  ['ammo', 'ammunition'],
  ['attachment', 'weapon-attachments'],
]);

/** Display category of a stored item_category (missing -> 'gear'). */
export function normalizeCategory(cat: string | null | undefined): string {
  if (!cat) return 'gear';
  return TO_DISPLAY.get(cat) ?? cat;
}

/** Catalog (Market) category key of a display or stored category, used for "View in Market" navigation. */
export function toCatalogCategory(cat: string): string {
  const display = normalizeCategory(cat);
  return TO_CATALOG.get(display) ?? display;
}

/**
 * Whether the Gear tab offers Equip for a display category. Ammunition is loaded, not worn (#271), and attachments
 * are fitted, not equipped (#474 A5: the server refuses). A vehicle is not worn (#587). A program is installed on a cyberdeck in
 * the CyberDeck tab (#567); only the deck itself (`isDeck`) is equipped.
 */
export function isEquippableCategory(cat: string, isDeck = false): boolean {
  return cat !== 'ammo' && cat !== 'attachment' && cat !== 'vehicles' && (cat !== 'programs' || isDeck);
}
