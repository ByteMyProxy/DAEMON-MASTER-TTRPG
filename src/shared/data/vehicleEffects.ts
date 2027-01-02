/**
 * #593 (Core Rulebook PDF p.164-165): what the upgrades on a vehicle do to the vehicle itself. Pure, server and UI. Everything is read from
 * the upgrade's own catalog text when it is asked for; other wording is no effect (#252), and nothing of it is ever stored.
 */
import type { EconomyRow, VehicleUpgradeRow } from '../types/gamedata.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { VEHICLE_LIMITS } from './catalogGuards.js';
import { roomsOf } from './vehicles.js';
import { MAX_PER_VEHICLE, upgradeOf, upgradesOn, type UpgradeItem } from './vehicleUpgrades.js';

export interface VehicleLock { dv: number; /** The weapon whose hit a failure is. */ weapon: string }
export interface UpgradeEffect {
  sp?: number;
  sdp?: number;
  tow_tons?: number;
  /** HP of every window with this upgrade once, and twice. */
  glass?: readonly [number, number];
  seats?: number;
  /** Its seats can be ejector seats; the weapon class a rotor blade hits like. */
  ejector?: string;
  lock?: VehicleLock;
  /** What sees through the cloak. */
  cloak?: number;
}
/** What all of them make of a vehicle; a number that is 0 changes nothing. */
export interface VehicleEffects {
  sp: number; sdp: number; seats: number;
  tow_tons: number | null; /** HP of each window. */ glass: number | null; ejector: string | null; lock: VehicleLock | null; cloak: number | null;
}
export const NO_EFFECTS: VehicleEffects = Object.freeze({ sp: 0, sdp: 0, seats: 0, tow_tons: null, glass: null, ejector: null, lock: null, cloak: null });

const COUNTS: ReadonlyMap<string, number> = new Map(['one', 'two', 'three', 'four', 'five', 'six'].map((w, i) => [w, i + 1]));
/** Invented bounds: a text that says more is not read. */
const LIMITS = { sp: 50, sdp: 500, tons: 1000, glass: 100, seats: 20, dv: 40 } as const;

const num = (text: string | undefined, max: number): number | undefined => {
  if (text === undefined) return undefined;
  const n = COUNTS.get(text.toLowerCase()) ?? (/^\d{1,4}$/.test(text) ? Number(text) : NaN);
  return Number.isInteger(n) && n >= 1 && n <= max ? n : undefined;
};
const first = (text: string, re: RegExp, max: number): number | undefined => num(re.exec(text)?.[1], max);

export function readUpgradeEffect({ description }: Pick<VehicleUpgradeRow, 'description'>): UpgradeEffect {
  const text = description.slice(0, 2000);
  const glass = [first(text, /\bconsidered to be cover: Thin Bulletproof Glass \((\d{1,3}) HP\)/, LIMITS.glass), first(text, /\bsecond time, it becomes Thick Bulletproof Glass \((\d{1,3}) HP\)/, LIMITS.glass)];
  const lock = first(text, /\bwithout either its biometric key or a DV ?(\d{1,2}) Electronics\/Security Tech Check\b/, LIMITS.dv);
  const shock = /\bhit in the body by an? ([A-Z][A-Za-z ]{2,40}?) if they are within two m\/yds of the vehicle\b/.exec(text)?.[1];
  const seats = first(text, /\bAdds (\w{1,5}) seats to the vehicle\b/, LIMITS.seats);
  const ejector = /\bstruck by a helicopter blade\b.{0,80}\bstruck by a (Very Heavy Melee Weapon)\b/.exec(text)?.[1];
  const found: UpgradeEffect = {
    sp: first(text, /\bArmors the vehicle at SP ?(\d{1,2})\b/, LIMITS.sp),
    sdp: first(text, /\bAdds (\d{1,3}) SDP to the vehicle\b/, LIMITS.sdp),
    tow_tons: first(text, /\bcan tow up to (\d{1,4}) tons\b/, LIMITS.tons),
    glass: glass[0] !== undefined && glass[1] !== undefined ? [glass[0], glass[1]] : undefined,
    seats,
    ejector: seats !== undefined && /\bejector seats\b/.test(text) ? ejector : undefined,
    lock: lock !== undefined && shock !== undefined ? { dv: lock, weapon: shock } : undefined,
    cloak: first(text, /\bhide itself from all but a DV ?(\d{1,2}) Perception Check\b/, LIMITS.dv),
  };
  return Object.fromEntries(Object.entries(found).filter(([, v]) => v !== undefined));
}

/** What is on a vehicle, taken together: the best armor, everything that adds up, and glass that is thicker the second time. */
export function effectsOf(upgrades: readonly Pick<VehicleUpgradeRow, 'description'>[]): VehicleEffects {
  const all = upgrades.slice(0, MAX_PER_VEHICLE).map(readUpgradeEffect);
  const total = (pick: (e: UpgradeEffect) => number | undefined, max: number): number => Math.min(max, all.reduce((n, e) => n + (pick(e) ?? 0), 0));
  const panes = all.flatMap((e) => (e.glass ? [e.glass] : []));
  return {
    sp: Math.max(0, ...all.map((e) => e.sp ?? 0)), sdp: total((e) => e.sdp, VEHICLE_LIMITS.sdp.max), seats: total((e) => e.seats, 1000),
    tow_tons: Math.max(0, ...all.map((e) => e.tow_tons ?? 0)) || null,
    glass: panes.length === 0 ? null : panes[0][panes.length > 1 ? 1 : 0],
    ejector: all.find((e) => e.ejector)?.ejector ?? null, lock: all.find((e) => e.lock)?.lock ?? null, cloak: all.find((e) => e.cloak)?.cloak ?? null,
  };
}

export const vehicleEffects = (vehicleId: string, rows: readonly UpgradeItem[], economy: readonly EconomyRow[]): VehicleEffects =>
  effectsOf(upgradesOn(vehicleId, rows).flatMap((r) => upgradeOf(r, economy) ?? []));

const SEATS_MAX = 10_000;
/** Seats with what was added; null when nobody knows how many it came with. */
export function seatsOf(itemData: unknown, catalogItem: object | null, effects: VehicleEffects): number | null {
  const seats = [ownValue(catalogItem, 'seats'), ownValue(asObject(itemData), 'seats')].find((v): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= SEATS_MAX);
  if (seats === undefined) return null;
  const perRoom = [catalogItem, asObject(itemData)].some((o) => ownValue(o, 'per_room') === true);
  const rooms = perRoom ? roomsOf(itemData) : 1;
  return rooms === null ? null : Math.min(SEATS_MAX, seats * rooms + effects.seats);
}

/** Server-only keys on the vehicle: its two switches. */
export const EJECTOR_KEY = 'ejector_seats';
export const CLOAK_KEY = 'cloaked';
export const SWITCH_ERRORS = {
  INVALID: 'Say what (ejector_seats or cloak) and whether it is on',
  NO_SEATS: 'Ejector seats come with a Seating Upgrade',
  NO_CLOAK: 'This vehicle has no cloak',
  WRECK: 'This vehicle is Destroyed',
} as const;
export const SWITCHES = ['ejector_seats', 'cloak'] as const;
export type VehicleSwitch = (typeof SWITCHES)[number];
