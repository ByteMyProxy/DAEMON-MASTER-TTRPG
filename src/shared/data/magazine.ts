/**
 * Magazines (#522, Core Rulebook PDF p.170-171, p.175): what is loaded in an owned ranged weapon, and what fits into it.
 *
 * The rounds in a magazine are ordinary ammunition rows of the inventory that say which weapon they are in
 * (`item_data.in_weapon`, the weapon's row id), one unit = one round. Size and ammunition type come from the weapon's catalog
 * row when they are needed. Pure, server and UI.
 */
import { ammoFamily, ammoTypeText, isAmmoType, isLotRounds, type AmmoType } from './ammoUnit.js';
import { firesRound, heldIn, isBasicAmmo, loadsOf, type Loads } from './cyberweapon.js';
import { EXOTIC_LIMITS, exoticRulesOf } from '../combat/exoticRules.js';
import { readAltFire } from '../combat/fireModes.js';
import type { Weapon } from '../types/gamedata.js';
import { asObject, ownValue } from '../utils/rawObject.js';

export const IN_WEAPON_KEY = 'in_weapon';
/** A Basic Arrow that was shot: it is found again when the fight is over (p.175). */
export const FIRED_KEY = 'fired';

/** #602: a reload that takes several Actions has begun (server-only, on the weapon): with what, how many are done, in which fight or run. */
export const RELOAD_KEY = 'reload_started';

export const MAGAZINE_ERRORS = {
  INVALID: 'Invalid request',
  EMPTY: 'The magazine is empty: reload first',
  NO_ARROW: 'There is no arrow to shoot',
  CHOOSE_ARROW: 'Choose which arrow to shoot',
  NO_CHOICE: 'This weapon shoots what is in its magazine',
  NO_MAGAZINE: 'This weapon is never reloaded',
  UNTRACKED: 'The app does not know the magazine of this weapon',
  WRONG_ITEM: 'That ammunition does not fit this weapon',
  FULL: 'The magazine is full',
  NOTHING_IN: 'There is nothing in the magazine',
  LOADED: 'Take it out of the magazine first',
  ON_THE_GROUND: 'Pick the weapon up first',
  FIRED: 'It is found again when the fight is over',
} as const;

const MAX_MAGAZINE = 200;

/** `size` null: no magazine, an arrow is drawn for every shot. `also`: a shotgun takes shells next to slugs (#271, Core PDF p.175). */
export interface Feed extends Loads { also?: AmmoType; size: number | null }

/** The columns this reads of an inventory row. */
export interface AmmoRow { id: string; item_key: string; item_name: string; item_category: string; item_data: string; quantity: number }

/** One owned ammunition that fits: all of its loose rounds, `item_id` the first row of them. */
export interface AmmoChoice { item_id: string; name: string; rounds: number }

/**
 * How a weapon of the catalog is fed. Null: not tracked, since the catalog does not say it (#252): so an exotic whose own text was not
 * read, since the magazine is then that of the weapon it is like, and one that runs on a battery (#598, #603).
 */
export function feedOf(weapon: Pick<Weapon, 'type' | 'description' | 'ammo_type' | 'magazine' | 'alt_fire' | 'exotic_rules'> | null | undefined): Feed | null {
  if (weapon?.type !== 'ranged' && !exoticRulesOf(weapon)) return null;
  const fed = weapon && loadsOf(weapon);
  if (!weapon || !fed) return null;
  const loads = fed.type === 'slug' && readAltFire(weapon.alt_fire).shells ? { ...fed, also: 'shell' as const } : fed;
  const { magazine } = weapon;
  if (typeof magazine === 'number' && Number.isInteger(magazine) && magazine >= 1 && magazine <= MAX_MAGAZINE) return { ...loads, size: magazine };
  return loads.type === 'arrow' && magazine === undefined ? { ...loads, size: null } : null;
}

const linkOf = (itemData: unknown): string | null => {
  const id = ownValue(asObject(itemData), IN_WEAPON_KEY);
  return typeof id === 'string' && id !== '' && id.length <= 100 ? id : null;
};

/** The weapon row the ammunition says it is in; the caller checks that the weapon exists. */
export const inWeapon = linkOf;
export const isFired = (itemData: unknown): boolean => ownValue(asObject(itemData), FIRED_KEY) === true;

/** Rounds of an ammunition row, 0 when it does not say. */
export function roundsOf(row: Pick<AmmoRow, 'item_data' | 'quantity'>): number {
  const rounds = ownValue(asObject(row.item_data), 'rounds_per_unit');
  return isLotRounds(rounds) && Number.isInteger(row.quantity) && row.quantity > 0 ? rounds * row.quantity : 0;
}

/** The rounds in a weapon, first the ones that are shot first. */
export const loadedRows = <T extends AmmoRow>(rows: readonly T[], weaponId: string): T[] =>
  rows.filter((r) => r.item_category === 'ammunition' && linkOf(r.item_data) === weaponId && roundsOf(r) > 0);

/** Neither in a weapon or an implant that is still owned, nor shot. */
export function isLoose(row: AmmoRow, rows: readonly AmmoRow[]): boolean {
  if (isFired(row.item_data)) return false;
  const holder = linkOf(row.item_data) ?? heldIn(row.item_data);
  return holder === null || !rows.some((r) => r.id === holder);
}

/** In the magazine of a weapon that is there (not in an implant, nor fired). */
export const isLoaded = (row: AmmoRow, rows: readonly AmmoRow[]): boolean => !isFired(row.item_data) && linkOf(row.item_data) !== null && !isLoose(row, rows);

/** Actions a reload takes in a fight or a run (Core PDF p.349-350): one, unless an exotic's own text says more. */
export const reloadActions = (weapon: unknown): number => exoticRulesOf(weapon)?.reload_actions ?? 1;

/** Actions already spent on this reload, 0 when none was begun in the same fight or run (`at`) or it cannot be read. `ammo`: the `ammoKey`; absent: whatever it is. */
export function reloadBegun(itemData: unknown, at: string | null, ammo?: string): number {
  const raw = asObject(ownValue(asObject(itemData), RELOAD_KEY));
  const [kind, done, where] = ['with', 'done', 'at'].map((k) => ownValue(raw, k));
  if (at === null || where !== at || typeof kind !== 'string' || (ammo !== undefined && kind !== ammo)) return 0;
  return typeof done === 'number' && Number.isInteger(done) && done >= 1 && done < EXOTIC_LIMITS.reload_actions[1] ? done : 0;
}

const typeOf = (row: Pick<AmmoRow, 'item_data'>): string => {
  const type = ownValue(asObject(row.item_data), 'ammo_type');
  return typeof type === 'string' ? type : '';
};

/**
 * What makes two rows the same ammunition: a key from character creation keeps the capitals of the catalog, one from the Market does not;
 * and one entry of the catalog is bought as slugs or as shells (#271).
 */
export const ammoKey = (row: Pick<AmmoRow, 'item_key' | 'item_data'>): string => `${typeOf(row)} ${row.item_key.toLowerCase()}`;

/** #271: a shotgun shell, which hits everybody in front. */
export const isShell = (row: Pick<AmmoRow, 'item_data'>): boolean => typeOf(row) === 'shell';

/** The name of an ammunition row; slug or shell (#271) and the calibre of a bullet (#597) are said with it. */
export const ammoName = (row: Pick<AmmoRow, 'item_name' | 'item_data'>): string => {
  const type = typeOf(row);
  return isAmmoType(type) && (type === 'slug' || type === 'shell' || ammoFamily(type) !== type)
    ? `${row.item_name} (${ammoTypeText(type)})` : row.item_name;
};

/** The owned ammunition that fits, loose rows only. `itemOf` is the live catalog row of an ammunition row. */
export function ammoChoices(feed: Feed, rows: readonly AmmoRow[], itemOf: (row: AmmoRow) => Record<string, unknown> | undefined): AmmoChoice[] {
  const byKey = new Map<string, AmmoChoice>();
  for (const row of rows) {
    if (row.item_category !== 'ammunition') continue;
    const [item, rounds] = [itemOf(row), roundsOf(row)];
    if (!item || rounds === 0 || !firesRound(feed, item, row.item_data) || !isLoose(row, rows)) continue;
    const known = byKey.get(ammoKey(row));
    if (known) known.rounds += rounds;
    else byKey.set(ammoKey(row), { item_id: row.id, name: ammoName(row), rounds });
  }
  return [...byKey.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
