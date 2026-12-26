/**
 * Magazines (#522, Core Rulebook PDF p.170-171, p.175): what is loaded in an owned ranged weapon, and what fits into it.
 *
 * The rounds in a magazine are ordinary ammunition rows of the inventory that say which weapon they are in
 * (`item_data.in_weapon`, the weapon's row id), one unit = one round. Size and ammunition type come from the weapon's catalog
 * row when they are needed. Pure, server and UI.
 */
import { isLotRounds, type AmmoType } from './ammoUnit.js';
import { firesRound, heldIn, isBasicAmmo, loadsOf } from './cyberweapon.js';
import type { Weapon } from '../types/gamedata.js';
import { asObject, ownValue } from '../utils/rawObject.js';

export const IN_WEAPON_KEY = 'in_weapon';
/** A Basic Arrow that was shot: it is found again when the fight is over (p.175). */
export const FIRED_KEY = 'fired';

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

/** `size` null: no magazine, an arrow is drawn for every shot. */
export interface Feed { type: AmmoType; nonBasic: boolean; size: number | null }

/** The columns this reads of an inventory row. */
export interface AmmoRow { id: string; item_key: string; item_name: string; item_category: string; item_data: string; quantity: number }

/** One owned ammunition that fits: all of its loose rounds, `item_id` the first row of them. */
export interface AmmoChoice { item_id: string; name: string; rounds: number }

/**
 * How a weapon of the catalog is fed. Null: not tracked, since the catalog does not say it (#252). An exotic's magazine there is
 * that of the weapon it is like, not its own, so it is not tracked either (#598).
 */
export function feedOf(weapon: Pick<Weapon, 'type' | 'description' | 'ammo_type' | 'magazine'> | null | undefined): Feed | null {
  if (weapon?.type !== 'ranged') return null;
  const loads = loadsOf(weapon);
  if (!loads) return null;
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

/** What makes two rows the same ammunition: a key from character creation keeps the capitals of the catalog, one from the Market does not. */
export const ammoKey = (row: Pick<AmmoRow, 'item_key'>): string => row.item_key.toLowerCase();

/** The owned ammunition that fits, loose rows only. `itemOf` is the live catalog row of an ammunition row. */
export function ammoChoices(feed: Feed, rows: readonly AmmoRow[], itemOf: (row: AmmoRow) => Record<string, unknown> | undefined): AmmoChoice[] {
  const byKey = new Map<string, AmmoChoice>();
  for (const row of rows) {
    if (row.item_category !== 'ammunition') continue;
    const [item, rounds] = [itemOf(row), roundsOf(row)];
    if (!item || rounds === 0 || !firesRound(feed, item, row.item_data) || !isLoose(row, rows)) continue;
    const known = byKey.get(ammoKey(row));
    if (known) known.rounds += rounds;
    else byKey.set(ammoKey(row), { item_id: row.id, name: row.item_name, rounds });
  }
  return [...byKey.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
