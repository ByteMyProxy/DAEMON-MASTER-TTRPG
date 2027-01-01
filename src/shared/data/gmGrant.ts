/**
 * #498: an item the GM puts into the character's inventory (Pick Pocket, loot, gifts), pure. The entry is model output:
 * `readGrant` takes own keys only, and a bad entry is refused by itself with a fixed text.
 */
import { AMMO_ERRORS } from './ammoUnit.js';
import { KEY_DENY } from './catalogGuards.js';
import { VEHICLE_ERRORS } from './vehicles.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';

/** Invented caps: entries per message, quantity per entry, characters of an item the catalog does not list. */
export const GRANT_LIMITS = { items: 4, quantity: 10, freeName: 80 } as const;
/** An item key (`ITEM_KEY_MAX_LENGTH`) is the longest thing `value` can hold. */
const VALUE_MAX = 256;

/** The purchasable catalog categories; a name is tried in its own one first, then in this order. */
export const GRANT_CATEGORIES = [
  'weapons', 'armor', 'gear', 'cyberware', 'programs', 'fashion', 'vehicles', 'weapon-attachments', 'ammunition',
] as const;
export type GrantCategory = typeof GRANT_CATEGORIES[number];

export const GRANT_ERRORS = {
  NAME: 'Item name is missing, too long or not allowed',
  CATEGORY: 'Item needs a known category',
  QUANTITY: 'Item quantity must be a whole number from 1 to 10',
  UNKNOWN: 'Item not found in the catalog',
  TOO_MANY: 'Too many items in one message',
  NO_CHARACTER: 'This campaign has no character with an inventory',
  FAILED: 'Item was not added',
} as const;

/** Every refusal text a client may show as it is. */
export const GRANT_REFUSALS: ReadonlySet<string> = new Set([...Object.values(GRANT_ERRORS), AMMO_ERRORS.TYPE, VEHICLE_ERRORS.NO_MINIMUM]);

/** Stored in `item_data` of a row the GM gave; server-only (`catalogItemJson` strips it from catalog rows). */
export const GM_GRANTED_KEY = 'gm_granted';

export interface GrantRequest {
  /** Absent: the name is looked up in every category. */
  category?: GrantCategory;
  name: string;
  /** `value` was a whole catalog key: it has to be in the catalog. */
  isKey: boolean;
  quantity: number;
  ammoType?: string;
}

export type GrantResult =
  | { status: 'granted'; name: string; category: string; quantity: number; in_catalog: boolean; rounds?: number; ammo_type?: string }
  | { status: 'refused'; reason: string };

/** `weapon` is what an older inventory row, and so the GM's context, calls the category. */
function grantCategory(raw: string): GrantCategory | undefined {
  const c = raw.trim().toLowerCase();
  return GRANT_CATEGORIES.find((k) => k === (c === 'weapon' ? 'weapons' : c));
}

const own = (o: object, k: string): unknown => (Object.hasOwn(o, k) ? (o as Record<string, unknown>)[k] ?? undefined : undefined);

/** The entry `{value, category?, delta?, ammo_type?}`, or the text it is refused with. `null` counts as absent. */
export function readGrant(raw: unknown): GrantRequest | string {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return GRANT_ERRORS.NAME;
  const value = own(raw, 'value');
  if (typeof value !== 'string' || value.length > VALUE_MAX) return GRANT_ERRORS.NAME;
  let name = stripInvisible(value.replace(/[\t\n\r]/g, ' ')).trim();

  const rawCategory = own(raw, 'category');
  let category = typeof rawCategory === 'string' ? grantCategory(rawCategory) : undefined;
  if (rawCategory !== undefined && category === undefined) return GRANT_ERRORS.CATEGORY;
  const colon = name.indexOf(':');
  const keyCategory = colon > 0 ? grantCategory(name.slice(0, colon)) : undefined;
  if (keyCategory !== undefined) {
    category = keyCategory;
    name = name.slice(colon + 1).trim();
  }
  // `<` and `>` could end or open a chat fence; no catalog name has them.
  if (name === '' || /[<>]/.test(name) || KEY_DENY.has(name.toLowerCase()) || KEY_DENY.has(name)) return GRANT_ERRORS.NAME;

  const quantity = own(raw, 'delta') ?? 1;
  if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > GRANT_LIMITS.quantity) return GRANT_ERRORS.QUANTITY;
  const ammoType = own(raw, 'ammo_type');
  return {
    name, isKey: keyCategory !== undefined, quantity,
    ...(category !== undefined ? { category } : {}),
    ...(typeof ammoType === 'string' ? { ammoType } : {}),
  };
}

/** The categories a request is looked up in. Ammunition is a (row, type) pair, so it needs its category or a type. */
export function grantLookupOrder(req: GrantRequest): readonly GrantCategory[] {
  if (req.isKey && req.category !== undefined) return [req.category];
  const rest = GRANT_CATEGORIES.filter((c) => c !== req.category && (c !== 'ammunition' || req.ammoType !== undefined));
  return req.category === undefined ? rest : [req.category, ...rest];
}

/** True when a name is short enough for an item the catalog does not list. */
export const freeNameFits = (name: string): boolean => capCodePoints(name, GRANT_LIMITS.freeName) === name;
