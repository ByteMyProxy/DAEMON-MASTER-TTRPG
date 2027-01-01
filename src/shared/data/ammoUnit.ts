// #474: how many rounds one ammunition purchase buys, decided per (catalog row, ammo type).
// Core Rulebook PDF p.345: grenades and rockets are bought one at a time; every other ammunition type is
// bought in lots of ten. PDF p.95: basic ammunition is priced per lot of ten. So a grenade or rocket purchase
// is always 1, whatever the row's extracted `cost_unit`; any other type follows `cost_unit` (lot of 10 or 1).
// Pure and renderer-safe (no Node APIs): the server checkout, the Market and the wizard share it.
import { EXOTIC_ATTACHMENT } from '../combat/exoticRules.js';
import { AMMO_TYPES, BULLET_CALIBRES, WEAPON_AMMO_TYPES } from './catalogGuards.js';

export type AmmoType = typeof WEAPON_AMMO_TYPES[number];

/** Fixed error texts (never echo client input). */
export const AMMO_ERRORS = { TYPE: 'Invalid ammunition type' } as const;
/** Fixed error texts for weapon attachments; those of fitting one are `FIT_ERRORS` (#604). */
export const ATTACHMENT_ERRORS = { EQUIP: 'An attachment is fitted to a weapon, in the details of that weapon', EXOTIC: EXOTIC_ATTACHMENT } as const;

/** Rounds in one lot of ammunition (Core PDF p.345, p.95). */
export const AMMO_LOT_SIZE = 10;

const ONE_AT_A_TIME: ReadonlySet<string> = new Set(['grenade', 'rocket']);

export function isAmmoType(v: unknown): v is AmmoType {
  return typeof v === 'string' && (WEAPON_AMMO_TYPES as readonly string[]).includes(v);
}

/** #597: the type an ammunition row lists for it: every calibre is a bullet. */
export const ammoFamily = (type: AmmoType): typeof AMMO_TYPES[number] =>
  ((BULLET_CALIBRES as readonly string[]).includes(type) ? 'bullet' : type) as typeof AMMO_TYPES[number];

/** #597: whether a round of one type goes into a weapon of the other. A bullet without a calibre (older data) goes with every calibre. */
export const sameAmmo = (a: AmmoType, b: AmmoType): boolean =>
  a === b || ((a === 'bullet' || b === 'bullet') && ammoFamily(a) === ammoFamily(b));

/** A type as it is shown: `heavy_pistol` is "heavy pistol". */
export const ammoTypeText = (type: string): string => type.replaceAll('_', ' ');

/** The calibre that printed words name (`VH Pistol`, `Rifle`), lower case; undefined without a size or with two of them. */
export function calibreOf(words: readonly string[]): typeof BULLET_CALIBRES[number] | undefined {
  const [pistol, rifle] = [words.includes('pistol'), words.includes('rifle')];
  if (pistol === rifle) return undefined;
  if (rifle) return 'rifle';
  if (words.includes('vh') || words.includes('very')) return 'very_heavy_pistol';
  if (words.includes('h') || words.includes('heavy')) return 'heavy_pistol';
  return words.includes('m') || words.includes('medium') ? 'medium_pistol' : undefined;
}

/** The row's own listed types (array members only, never object keys); null when the list is not an array. */
function rowTypes(row: Record<string, unknown>): readonly unknown[] | null {
  const list = row.compatible_ammo_types;
  return Array.isArray(list) ? list : null;
}

/**
 * Rounds one purchase of `ammoType` from this catalog row buys, or null when the pair cannot be bought
 * (no type list, a type outside WEAPON_AMMO_TYPES or not listed by the row, an unknown cost_unit; #252: never invented).
 */
export function ammoRoundsPerPurchase(row: Record<string, unknown>, ammoType: unknown): 1 | 10 | null {
  const types = rowTypes(row);
  if (types === null || !isAmmoType(ammoType) || !types.includes(ammoFamily(ammoType))) return null;
  if (ONE_AT_A_TIME.has(ammoType)) return 1;
  if (row.cost_unit === 'per_10_units') return AMMO_LOT_SIZE;
  if (row.cost_unit === 'per_unit') return 1;
  return null;
}

/** The types this row can be bought as, in WEAPON_AMMO_TYPES order, deduped: bullets by calibre only (#597). */
export function purchasableAmmoTypes(row: Record<string, unknown>): AmmoType[] {
  return WEAPON_AMMO_TYPES.filter(t => t !== 'bullet' && ammoRoundsPerPurchase(row, t) !== null);
}

/** #597: whether it can be bought or given as that type today; a stored lot of plain bullets keeps its rounds and its price. */
export const isBuyableAmmo = (row: Record<string, unknown>, type: unknown): boolean =>
  (purchasableAmmoTypes(row) as unknown[]).includes(type);

/** Fixed unit text for one purchase. */
export function ammoUnitText(rounds: 1 | 10): 'each' | 'per 10 rounds' {
  return rounds === AMMO_LOT_SIZE ? 'per 10 rounds' : 'each';
}

/**
 * One-line unit summary of a row, e.g. "per 10 rounds; grenade each". Types sharing the row's lot unit
 * are folded into the leading text; only the one-at-a-time exceptions are named. '—' when nothing is buyable.
 */
export function ammoUnitSummary(row: Record<string, unknown>): string {
  const types = purchasableAmmoTypes(row);
  if (types.length === 0) return '—';
  const lots = types.filter(t => ammoRoundsPerPurchase(row, t) === AMMO_LOT_SIZE);
  const singles = types.filter(t => ammoRoundsPerPurchase(row, t) === 1);
  if (lots.length === 0) return 'each';
  const parts = ['per 10 rounds'];
  for (const t of singles) parts.push(`${t} each`);
  return parts.join('; ');
}

/** Rounds in one stored lot: 1-10. An opened lot (#553) holds fewer than it was bought with. */
export const isLotRounds = (rounds: unknown): rounds is number =>
  typeof rounds === 'number' && Number.isInteger(rounds) && rounds >= 1 && rounds <= AMMO_LOT_SIZE;

/** "30 rounds, bullet" for an ammo inventory row; null without a valid rounds_per_unit or quantity. */
export function ammoHoldingText(itemData: unknown, quantity: unknown): string | null {
  if (typeof itemData !== 'object' || itemData === null || Array.isArray(itemData)) return null;
  const data = itemData as Record<string, unknown>;
  const rounds = Object.hasOwn(data, 'rounds_per_unit') ? data.rounds_per_unit : undefined;
  if (!isLotRounds(rounds)) return null;
  if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1) return null;
  const total = rounds * quantity;
  const noun = total === 1 ? 'round' : 'rounds';
  const type = Object.hasOwn(data, 'ammo_type') ? data.ammo_type : undefined;
  return isAmmoType(type) ? `${total} ${noun}, ${ammoTypeText(type)}` : `${total} ${noun}`;
}
