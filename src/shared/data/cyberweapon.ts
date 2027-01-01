/**
 * Cyberweapons (#552, #553, Core Rulebook PDF p.113, p.116, p.355, p.361-368; FAQ p.5): implants that are a weapon themselves,
 * and implants that hold something the character owns: a weapon, a shield, the one round of a built-in gun, or a vial of
 * poison for the fangs.
 *
 * Pure, server and UI. What a piece is, is read from its catalog text when it is needed; wording that is not known here is no
 * weapon and holds nothing (#252). The inventory row of the held item says where it is (`item_data.in_cyberware`, the row id
 * of the implant); one row is one copy.
 */
import { ammoFamily, isAmmoType, sameAmmo } from './ammoUnit.js';
import { AMMO_TYPES } from './catalogGuards.js';
import type { AmmoType } from './ammoUnit.js';
import type { MeleeClass } from '../netrunning/defenseStats.js';
import type { Weapon } from '../types/gamedata.js';
import { isWeaponDamageDice, weaponRowFacts } from '../combat/derivedStats.js';
import { exoticRulesOf } from '../combat/exoticRules.js';
import { isShield } from './shields.js';
import { asObject, ownValue } from '../utils/rawObject.js';

/** `damage`: the printed dice; absent when the text only names the class (`classWeapon` has them). */
interface MeleeCyberweapon { melee_class: MeleeClass; damage?: string; excellent?: true }
/** #553: a gun of the catalog, by its name, with a single round in it. */
interface NamedCyberweapon { weapon: string }
export type Cyberweapon = MeleeCyberweapon | NamedCyberweapon;
export type CyberwareHolds = { what: 'melee'; classes: MeleeClass[] } | { what: 'vial'; names: string[] }
  | { what: 'ranged' } | { what: 'round'; weapon: string } | { what: 'shield'; name: string };

export const IN_CYBERWARE_KEY = 'in_cyberware';
export const COATED_KEY = 'coated_with';
/** On a Popup Shield option: it has already brought its own shield (#553). */
export const CAME_WITH_KEY = 'came_with';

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
  FIXED: 'It is built in: uninstall the option first',
  NO_SHIELD_HP: 'The shield has no HP left',
  SHIELD_GONE: 'Put a shield back in before selling it',
} as const;

const TEXT_MAX = 2000;
const CLASS = 'Very Heavy|Heavy|Medium|Light';
/** A whole sentence start: "is installed" and lists of classes describe a weapon the piece holds, not the piece. */
const WEAPON_RE = new RegExp(String.raw`(?:^|\. ?)(?:An? )?(?:(Excellent|Poor) Quality )?(${CLASS}) Melee Weapon\b(?: ?\((\d{1,2}d\d{1,2})\b)?`, 'i');
const HOLDS_MELEE_RE = new RegExp(String.raw`\bOne-Handed ((?:(?:${CLASS})(?:, or |, | or )?){1,4}) Melee Weapon [^.]{0,80}\bis installed\b`, 'i');
const NAMED_RE = /(?:^|\. ?)(?:An? )?(?:One-Handed )?([A-Z][A-Za-z' -]{2,40}?)(?: Exotic Weapon,)? with only a single (?:shot|round|grenade) in (?:the|its) (?:clip|magazine)\b/;
const HOLDS_RANGED_RE = /\bOne-Handed Ranged Weapon [^.]{0,120}\bis permanently installed\b/i;
const HOLDS_SHIELD_RE = /(?:^|\. ?)An? ([A-Z][A-Za-z-]{2,30} Shield) which is concealed\b/;
const FIRES_RE = new RegExp(String.raw`\b(?:fires|can only load) (Non-Basic )?(${AMMO_TYPES.join('|')})s?\b`, 'i');
/** One name and its end: a list, or a name that runs on, says nothing. */
const TAKES_RE = /\bincompatible with all Weapon Attachments except (?:an? |the )?([A-Za-z][A-Za-z -]{2,59}?)(?= is installed\b|[.,;])/i;
const HOLDS_VIAL_RE = /\bVial of (\w{3,20}) or (\w{3,20})\b[^]{0,120}\bstored\b/i;

const meleeClass = (printed: string): MeleeClass => printed.toLowerCase().replace(' ', '_') as MeleeClass;

/** A Poor one is none: the FAQ knows no such cyberweapon, and nothing here could clear its jam. */
export function readCyberweapon(text: unknown): Cyberweapon | undefined {
  if (typeof text !== 'string') return undefined;
  const named = NAMED_RE.exec(text.slice(0, TEXT_MAX));
  if (named) return { weapon: named[1] };
  const hit = WEAPON_RE.exec(text.slice(0, TEXT_MAX));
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
  if (HOLDS_RANGED_RE.test(t)) return { what: 'ranged' };
  const named = NAMED_RE.exec(t);
  if (named) return { what: 'round', weapon: named[1] };
  const shield = HOLDS_SHIELD_RE.exec(t);
  if (shield) return { what: 'shield', name: shield[1] };
  const vial = HOLDS_VIAL_RE.exec(t);
  return vial ? { what: 'vial', names: [vial[1], vial[2]].map((n) => `Vial of ${n}`) } : undefined;
}

/** #872 (Core PDF p.366): the one weapon attachment a built-in gun takes, by name. */
export function readTakes(text: unknown): string | undefined {
  const name = typeof text === 'string' ? TAKES_RE.exec(text.slice(0, TEXT_MAX))?.[1] : undefined;
  return name === undefined || /\b(?:and|or)\b/i.test(name) ? undefined : name;
}

const sameName = (a: unknown, b: string): boolean => typeof a === 'string' && a.trim().toLowerCase() === b.toLowerCase();

/** The catalog's weapon of that name (#553). */
export function namedWeapon(weapons: readonly Weapon[], name: string): Weapon | undefined {
  return weapons.find((w) => w.source !== 'template' && sameName(w.name, name));
}

/** Which ammunition of its type goes in; absent: all of it. A named one is the beginning of the ammunition's name. */
export type LoadsOnly = 'basic' | 'non_basic' | { named: string };
export interface Loads { type: AmmoType; only?: LoadsOnly }

/**
 * What a gun fires (#553). An exotic whose text was read (#598) loads what that says, else Basic Ammunition of the weapon it is like
 * (Core PDF p.343, p.348). Before that: what the short text says, since the `ammo_type` is then that of the weapon it is like; else that.
 * Null: nobody can say, so nothing goes in (#252).
 */
export function loadsOf(weapon: Pick<Weapon, 'type' | 'description' | 'ammo_type' | 'exotic_rules'> | undefined): Loads | null {
  const rules = exoticRulesOf(weapon);
  if (rules) {
    if (rules.feed_unclear || rules.battery) return null;
    const { loads } = rules;
    if (loads?.only === 'any') return { type: loads.type };
    if (loads?.only === 'named') return loads.named === undefined ? null : { type: loads.type, only: { named: loads.named } };
    if (loads) return { type: loads.type, only: 'non_basic' };
    return weapon?.ammo_type ? { type: weapon.ammo_type, only: 'basic' } : null;
  }
  const said = FIRES_RE.exec((weapon?.description ?? '').slice(0, TEXT_MAX));
  if (said) {
    const type = said[2].toLowerCase() as AmmoType;
    // #597: a text that only says "bullets" does not take away the calibre the row has
    const own = weapon?.ammo_type && ammoFamily(weapon.ammo_type) === type ? weapon.ammo_type : type;
    return { type: own, ...(said[1] !== undefined ? { only: 'non_basic' as const } : {}) };
  }
  return weapon?.ammo_type ? { type: weapon.ammo_type } : null;
}

export const isBasicAmmo = (name: unknown): boolean => /^Basic\b/i.test(String(name));

function isAllowed(only: LoadsOnly | undefined, name: unknown): boolean {
  if (only === undefined) return true;
  if (typeof only === 'object') return typeof name === 'string' && name.trim().toLowerCase().startsWith(only.named.toLowerCase());
  return isBasicAmmo(name) === (only === 'basic');
}

/** Whether an ammunition (its live catalog row and what it was bought as) goes into something that is fed so. */
export function firesRound(loads: Loads & { also?: AmmoType }, item: Record<string, unknown>, itemData: unknown): boolean {
  const types = ownValue(item, 'compatible_ammo_types');
  const type = ownValue(asObject(itemData), 'ammo_type');
  return isAmmoType(type) && (sameAmmo(type, loads.type) || type === loads.also) && Array.isArray(types) && types.includes(ammoFamily(type))
    && isAllowed(loads.only, ownValue(item, 'name'));
}

/** The category of the owned items an implant takes. */
export const holdsCategory = (holds: CyberwareHolds): string =>
  ({ melee: 'weapons', ranged: 'weapons', vial: 'gear', round: 'ammunition', shield: 'armor' })[holds.what];

/** Whether an owned item goes into the implant, by its live catalog row; of an ammunition row also the type it was bought as. */
export function fitsHolder(holds: CyberwareHolds, category: string, item: Record<string, unknown>, itemData: unknown, weapons: readonly Weapon[]): boolean {
  if (category !== holdsCategory(holds)) return false;
  if (holds.what === 'ranged') return ownValue(item, 'hands') === 1 && weaponRowFacts({}, item).kind === 'ranged';
  if (holds.what === 'shield') return sameName(ownValue(item, 'name'), holds.name) && isShield(item);
  if (holds.what === 'round') {
    const loads = loadsOf(namedWeapon(weapons, holds.weapon));
    return loads !== null && firesRound(loads, item, itemData);
  }
  if (holds.what === 'melee') {
    return (holds.classes as unknown[]).includes(ownValue(item, 'melee_class')) && ownValue(item, 'hands') !== 2;
  }
  const name = ownValue(item, 'name');
  return holds.names.some((n) => sameName(name, n));
}

const shortText = (v: unknown): string | null => (typeof v === 'string' && v !== '' && v.length <= 100 ? v : null);

/** The row id of the implant an item is in; the caller checks that the row exists. */
export const heldIn = (itemData: unknown): string | null => shortText(ownValue(asObject(itemData), IN_CYBERWARE_KEY));
/** The vial that was applied to the fangs or to a blade (#600) and still works. */
export const coatedWith = (itemData: unknown): string | null => shortText(ownValue(asObject(itemData), COATED_KEY));

const VIAL_RE = /^Vial of (\w{3,20})$/i;
/** #552, #600: the poison a vial is named after; null: it is no vial. */
export const vialPoison = (name: unknown): string | null => (typeof name === 'string' ? VIAL_RE.exec(name.trim())?.[1] ?? null : null);

/** #600 (Core PDF p.356): a vial goes on a Light Melee Weapon. */
export const COAT_ERRORS = {
  NOT_LIGHT: 'A vial goes on a Light Melee Weapon only',
  NO_VIAL: 'That is no vial to coat a weapon with',
  UNREADABLE: 'The rulebook data does not say what this vial does',
  COATED: 'There is poison on it already',
} as const;

/** The catalog's plain melee weapon of a class: the one named after it, else the first that is no exotic. */
export function classWeapon(weapons: readonly Weapon[], cls: MeleeClass): (Weapon & { damage: string }) | undefined {
  const fits = weapons.filter((w): w is Weapon & { damage: string } => w.type === 'melee' && w.melee_class === cls && w.source !== 'template' && isWeaponDamageDice(w.damage));
  return fits.find((w) => w.name.toLowerCase() === `${cls.replace('_', ' ')} melee weapon`) ?? fits[0];
}
