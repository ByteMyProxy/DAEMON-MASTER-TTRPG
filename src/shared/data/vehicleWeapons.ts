/**
 * #594: the weapons an upgrade puts on a vehicle (Core Rulebook PDF p.164-165). Pure, server and UI.
 *
 * An onboard weapon is its upgrade's own inventory row used as a weapon, as an underbarrel is (#606): it stays on the vehicle, takes no
 * attachments, and its rounds name that row. A weapon mount is an upgrade too; what is on it is an ordinary weapon row that names the mount
 * (`on_mount`). What an upgrade carries is read from its live catalog text; other wording carries nothing (#252).
 */
import type { VehicleUpgradeRow, Weapon } from '../types/gamedata.js';
import { rangeNamesOf } from '../combat/rangeTable.js';
import { weaponRowFacts, type WeaponRowFacts } from '../combat/derivedStats.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { namedWeapon } from './cyberweapon.js';
import { feedOf, type Feed } from './magazine.js';
import { onVehicle, type UpgradeItem } from './vehicleUpgrades.js';

/** `item_data`, server-only: where an onboard weapon points; the mount a weapon is on (the id of the upgrade's row). */
export const FACING_KEY = 'facing';
export const ON_MOUNT_KEY = 'on_mount';
export const FACINGS = ['front', 'side', 'back'] as const;
export type Facing = (typeof FACINGS)[number];
export const isFacing = (v: unknown): v is Facing => (FACINGS as readonly unknown[]).includes(v);

export const VEHICLE_WEAPON_ERRORS = {
  INVALID: 'Invalid request',
  FACING: 'This upgrade cannot point that way',
  NO_MOUNT: 'There is no weapon mount like that on this vehicle',
  MOUNT_TAKEN: 'There is a weapon on that mount already: take it off first',
  MOUNT_EMPTY: 'There is no weapon on that mount',
  ON_MOUNT: 'It is on the mount of a vehicle: take it off first',
  IN_HAND: 'The character has this weapon in hand: they put it away first, or mount it themselves',
  TWO_HANDED: 'Only a ranged weapon for two hands goes on the mount',
  AT_CHARACTER: 'Somebody else shoots at the character with a weapon by its name, not with one of the character',
  NPC_WORK: 'Somebody else only works on a weapon of the vehicle they are in',
  NO_FIGHT: 'combatant_id is for a fight',
  GIFT_NOMAD: 'Only the Family of a Nomad gives that',
  GIFT_HAD: 'The Family has given its weapon for the first mount already',
  GIFT_NONE: 'The Family does not give that weapon, or the catalog does not know it',
} as const;

const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const TEXT_MAX = 2000;
const GIFTS_MAX = 6;
const NAME_MAX = 60;
const ONBOARD = /^\s{0,5}An? ([^.]{2,60}?) (?:with (?:a drum of )?([a-z]{3,5}|\d{1,3}) (?:rounds|rockets) )?(?:only capable of using Autofire )?(?:that )?you can mount ([a-z ,-]{4,40}?)[ -]facing on the exterior\b/;
const AUTOFIRE_ONLY = /\bonly capable of using Autofire\b/;
const MOUNT = /\btransforms one of the vehicle[’']s seats into a swivel(?:l)?ing mount for any two-handed ranged weapon\b/;
const GIFT = /\binclude with it an? ([^.]{3,300}?) as a gift\b/;

export type VehicleWeapon =
  | { kind: 'onboard'; weapon: string; facings: Facing[]; /** What it holds, when the text says so. */ magazine?: number; autofire_only?: true }
  | { kind: 'mount'; /** What a Nomad's Family gives with the first one. */ gifts: string[] };

export function readVehicleWeapon({ description }: Pick<VehicleUpgradeRow, 'description'>): VehicleWeapon | null {
  const text = typeof description === 'string' ? description.slice(0, TEXT_MAX) : '';
  const on = ONBOARD.exec(text);
  if (on) {
    const facings = FACINGS.filter((f) => on[3].split(/[ ,-]/).includes(f));
    const size = on[2] === undefined ? undefined : /^\d/.test(on[2]) ? Number(on[2]) : NUMBER_WORDS.indexOf(on[2]) + 1;
    if (facings.length === 0 || size === 0) return null;
    return { kind: 'onboard', weapon: on[1], facings, ...(size === undefined ? {} : { magazine: size }), ...(AUTOFIRE_ONLY.test(text) ? { autofire_only: true } : {}) };
  }
  if (!MOUNT.test(text)) return null;
  const gifts = (GIFT.exec(text)?.[1] ?? '').split(',').map((g) => g.trim().replace(/^or /, '').trim());
  return { kind: 'mount', gifts: gifts.filter((g) => g !== '' && g.length <= NAME_MAX).slice(0, GIFTS_MAX) };
}

export interface OnboardWeapon { weapon: Weapon | undefined; facts: WeaponRowFacts; feed: Feed | null; rangeNames: string[] }
/**
 * What an onboard weapon is: the catalog's weapon of that name in standard quality, held by no hand. One that only fires with Autofire has no
 * Suppressive Fire and no shells. Without that weapon in the catalog it has no facts and attacks with nothing.
 */
export function onboardWeapon(spec: Extract<VehicleWeapon, { kind: 'onboard' }>, weapons: readonly Weapon[]): OnboardWeapon {
  const weapon = namedWeapon(weapons, spec.weapon);
  if (!weapon) return { weapon, facts: { quality: 'standard', damage_missing: true }, feed: null, rangeNames: [] };
  const { hands: _hands, suppressive, shells, ...facts } = weaponRowFacts({}, weapon as unknown as Record<string, unknown>);
  return {
    weapon,
    facts: { ...facts, quality: 'standard', ...(spec.autofire_only ? { limits: { ...facts.limits, autofire_only: true as const } } : { ...(suppressive ? { suppressive } : {}), ...(shells ? { shells } : {}) }) },
    feed: feedOf(spec.magazine === undefined ? weapon : { ...weapon, magazine: spec.magazine }),
    rangeNames: rangeNamesOf(weapon),
  };
}

/** Where an onboard weapon points: what is stored when the text allows it, else its first way. */
export const facingOf = (itemData: unknown, spec: Extract<VehicleWeapon, { kind: 'onboard' }>): Facing => {
  const stored = ownValue(asObject(itemData), FACING_KEY);
  return isFacing(stored) && spec.facings.includes(stored) ? stored : spec.facings[0];
};

/** The mount a weapon is on, by the links alone. One that is gone, or on no vehicle, counts as none. */
export function mountOf<T extends UpgradeItem>(row: Pick<UpgradeItem, 'item_category' | 'item_data'>, rows: readonly T[]): T | null {
  const id = row.item_category === 'weapons' || row.item_category === 'weapon' ? ownValue(asObject(row.item_data), ON_MOUNT_KEY) : undefined;
  const mount = typeof id === 'string' ? rows.find((r) => r.id === id) : undefined;
  return mount && onVehicle(mount, rows) ? mount : null;
}
/** The weapon on a mount. */
export const weaponOn = <T extends UpgradeItem>(mountId: string, rows: readonly T[]): T | undefined =>
  rows.find((r) => (r.item_category === 'weapons' || r.item_category === 'weapon') && ownValue(asObject(r.item_data), ON_MOUNT_KEY) === mountId);

export type GunSeat = 'driver' | 'passenger';
/** What a row is part of: an onboard weapon is for who drives, one on a mount for a passenger. Null: on no vehicle. `vehicle`: its inventory row. */
export function gunSeat<T extends UpgradeItem>(row: T, rows: readonly T[]): { vehicle: T; seat: GunSeat } | null {
  const mount = mountOf(row, rows);
  const vehicle = onVehicle(mount ?? row, rows);
  return vehicle ? { vehicle, seat: mount ? 'passenger' : 'driver' } : null;
}
