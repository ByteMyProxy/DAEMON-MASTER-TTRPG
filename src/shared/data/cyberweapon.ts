/**
 * Cyberweapons (#552, Core Rulebook PDF p.116, p.355, p.364-368; FAQ p.5): implants that are a Melee Weapon themselves, and
 * implants that hold something the character owns: a melee weapon, or a vial of poison for the fangs.
 *
 * Pure, server and UI. What a piece is, is read from its catalog text when it is needed; wording that is not known here is no
 * weapon and holds nothing (#252). The inventory row of the held item says where it is (`item_data.in_cyberware`, the row id
 * of the implant); one row is one copy.
 */
import type { MeleeClass } from '../netrunning/defenseStats.js';
import type { Weapon } from '../types/gamedata.js';
import { isWeaponDamageDice } from '../combat/derivedStats.js';
import { asObject, ownValue } from '../utils/rawObject.js';

/** `damage`: the printed dice; absent when the text only names the class (`classWeapon` has them). */
export interface Cyberweapon { melee_class: MeleeClass; damage?: string; excellent?: true }
export type CyberwareHolds = { what: 'melee'; classes: MeleeClass[] } | { what: 'vial'; names: string[] };

export const IN_CYBERWARE_KEY = 'in_cyberware';
export const COATED_KEY = 'coated_with';

export const CYBERWEAPON_ERRORS = {
  INVALID: 'Invalid request',
  NOT_A_HOLDER: 'This cyberware holds nothing',
  BROKEN: 'Repair this cyberware first',
  FULL: 'There is already something in it',
  HELD: 'Take it out of the cyberware first',
  HOLDS: 'Take out what is in it first',
  WRONG_ITEM: 'That does not fit into this cyberware',
  NOT_WORKING: 'This cyberware is not working',
  NO_VIAL: 'There is no vial in it',
  IN_COMBAT: 'Not during a fight or a run',
} as const;

const TEXT_MAX = 2000;
const CLASS = 'Very Heavy|Heavy|Medium|Light';
/** A whole sentence start: "is installed" and lists of classes describe a weapon the piece holds, not the piece. */
const WEAPON_RE = new RegExp(String.raw`(?:^|\. ?)(?:An? )?(?:(Excellent|Poor) Quality )?(${CLASS}) Melee Weapon\b(?: ?\((\d{1,2}d\d{1,2})\b)?`, 'i');
const HOLDS_MELEE_RE = new RegExp(String.raw`\bOne-Handed ((?:(?:${CLASS})(?:, or |, | or )?){1,4}) Melee Weapon [^.]{0,80}\bis installed\b`, 'i');
const HOLDS_VIAL_RE = /\bVial of (\w{3,20}) or (\w{3,20})\b[^]{0,120}\bstored\b/i;

const meleeClass = (printed: string): MeleeClass => printed.toLowerCase().replace(' ', '_') as MeleeClass;

/** A Poor one is none: the FAQ knows no such cyberweapon, and nothing here could clear its jam. */
export function readCyberweapon(text: unknown): Cyberweapon | undefined {
  const hit = typeof text === 'string' ? WEAPON_RE.exec(text.slice(0, TEXT_MAX)) : null;
  if (!hit || hit[1]?.toLowerCase() === 'poor') return undefined;
  const damage = hit[3]?.toLowerCase();
  return {
    melee_class: meleeClass(hit[2]), ...(damage !== undefined && isWeaponDamageDice(damage) ? { damage } : {}), ...(hit[1] ? { excellent: true } : {}),
  };
}

export function readHolds(text: unknown): CyberwareHolds | undefined {
  if (typeof text !== 'string') return undefined;
  const t = text.slice(0, TEXT_MAX);
  const melee = HOLDS_MELEE_RE.exec(t);
  if (melee) return { what: 'melee', classes: melee[1].split(/, or |, | or /i).filter(Boolean).map(meleeClass) };
  const vial = HOLDS_VIAL_RE.exec(t);
  return vial ? { what: 'vial', names: [vial[1], vial[2]].map((n) => `Vial of ${n}`) } : undefined;
}

/** Whether an owned item goes into the implant, by its live catalog row only. */
export function fitsHolder(holds: CyberwareHolds, category: string, item: Record<string, unknown>): boolean {
  if (holds.what === 'melee') {
    return category === 'weapons' && (holds.classes as unknown[]).includes(ownValue(item, 'melee_class')) && ownValue(item, 'hands') !== 2;
  }
  const name = ownValue(item, 'name');
  return category === 'gear' && typeof name === 'string' && holds.names.some((n) => n.toLowerCase() === name.trim().toLowerCase());
}

const shortText = (v: unknown): string | null => (typeof v === 'string' && v !== '' && v.length <= 100 ? v : null);

/** The row id of the implant an item is in; the caller checks that the row exists. */
export const heldIn = (itemData: unknown): string | null => shortText(ownValue(asObject(itemData), IN_CYBERWARE_KEY));
/** The vial that was applied to the fangs and still works. */
export const coatedWith = (itemData: unknown): string | null => shortText(ownValue(asObject(itemData), COATED_KEY));

/** The catalog's plain melee weapon of a class: the one named after it, else the first that is no exotic. */
export function classWeapon(weapons: readonly Weapon[], cls: MeleeClass): (Weapon & { damage: string }) | undefined {
  const fits = weapons.filter((w): w is Weapon & { damage: string } => w.type === 'melee' && w.melee_class === cls && w.source !== 'template' && isWeaponDamageDice(w.damage));
  return fits.find((w) => w.name.toLowerCase() === `${cls.replace('_', ' ')} melee weapon`) ?? fits[0];
}
