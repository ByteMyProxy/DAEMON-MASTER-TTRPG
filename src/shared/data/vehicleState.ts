/**
 * #588: the state of an owned vehicle (Core Rulebook PDF p.141, p.192). Pure, server and UI. Its Structural Damage Points are on its
 * inventory row (`item_data.current_sdp`, server-only; absent = full); the most it can have comes from its catalog row. At 0 it is
 * Destroyed: it does not move and is no cover until somebody repairs it.
 */
import type { VehicleDamage, VehicleRepairRow } from '../types/gamedata.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { VEHICLE_LIMITS } from './catalogGuards.js';
import type { VehicleKit } from './vehicleKit.js';
import type { Lost } from './vehicleWindows.js';
import type { RepairRule, VehicleSkill } from './itemRepair.js';

export const CURRENT_SDP_KEY = 'current_sdp';
export const CURRENT_SP_KEY = 'current_sp';

export interface Gauge { current: number; max: number }
export interface VehicleState {
  sdp: Gauge;
  /** Armor only comes with an upgrade (#593): 0 of 0 without one. */
  sp: Gauge;
  /** null: nothing is lost. */
  damage: VehicleDamage | null;
  /** Cannot move and is no cover. */
  destroyed: boolean;
}
/** `GET /api/game/combat-status` `vehicles`. */
export interface VehicleView extends VehicleState {
  inventory_id: string; name: string;
  /** #589: in combat; null when nobody knows it. */ move: number | null;
  /** #592: what is on it, and that the Family lends it. */ upgrades: { id: string; name: string }[]; family?: true;
  /** #593: with what the upgrades add; null when nobody knows. */ seats: number | null; tow_tons?: number;
  /** #593: HP of every window, and what some have lost. `item`: the upgrade's row, which is what gets repaired. */ glass?: { item: string; max: number; lost: Lost };
  /** #593: absent when it cannot have them. */ ejector_seats?: boolean;
  /** #593 */ lock_dv?: number; cloak?: { dv: number; on: boolean };
  /** #595: what of its driving upgrades is ready. */ kit?: VehicleKit }
/** What one loss of SDP did. */
export interface VehicleHit { inventory_id: string; name: string; before: number; after: number; max: number; damage: VehicleDamage | null; destroyed: boolean; repair_ended: boolean; /** #593: what is left of its armor; absent without any. */ sp?: number }
/** #593: what one hit did to a window. */
export interface WindowHit { vehicle: string; window: number; hp_before: number; hp_after: number; max: number }
export const windowHitText = (w: WindowHit): string => (w.hp_after === 0 ? `the bulletproof glass of ${w.vehicle} (window ${w.window}) breaks` : `the bulletproof glass of ${w.vehicle} (window ${w.window}) holds, HP ${w.hp_after}/${w.max}`);

export const VEHICLE_STATE_ERRORS = {
  AMOUNT: 'amount must be an integer from 1 to 1000',
  UNKNOWN: 'The SDP of this vehicle is not in the catalog: import its book or extract it again',
  KIND: 'The catalog does not say whether this vehicle moves on land, at sea or in the air, so nobody knows who repairs it',
  NO_TABLE: 'What repairing a vehicle takes is not in the catalog: import the Core Rulebook or extract it again',
  DESTROYED: 'This vehicle is Destroyed: it cannot move until it is repaired',
} as const;

const gauge = (stored: unknown, max: number): Gauge => ({
  max, current: typeof stored === 'number' && Number.isFinite(stored) ? Math.min(max, Math.max(0, Math.floor(stored))) : max,
});

/** The most SDP a vehicle has: the live row's, else the stored one's; null when nobody knows it (#252). */
function maxSdp(itemData: unknown, catalogItem: object | null): number | null {
  const { min, max } = VEHICLE_LIMITS.sdp;
  return [ownValue(catalogItem, 'sdp'), ownValue(asObject(itemData), 'sdp')]
    .find((v): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max) ?? null;
}

/** Owner ruling F-S10-003: up to half of its SDP lost is Minor Damage, more is Major Damage, none left is Destroyed. */
export function damageLevel({ current, max }: Gauge): VehicleDamage | null {
  if (current <= 0) return 'destroyed';
  if (current >= max) return null;
  return (max - current) * 2 > max ? 'major' : 'minor';
}

/** #593: armor that is worn off is Minor Damage too, so somebody can repair it. */
export const vehicleDamage = (sdp: Gauge, sp: Gauge): VehicleDamage | null => damageLevel(sdp) ?? (sp.current < sp.max ? 'minor' : null);

/** An owned vehicle as it is now, by its item data (untrusted), its live catalog row and what its upgrades add (#593); null when nobody knows its SDP. */
export function vehicleState(itemData: unknown, catalogItem: object | null, effects: { sdp: number; sp: number }): VehicleState | null {
  const stock = maxSdp(itemData, catalogItem);
  if (stock === null) return null;
  const max = Math.min(VEHICLE_LIMITS.sdp.max, stock + effects.sdp);
  const data = asObject(itemData);
  const sdp = gauge(ownValue(data, CURRENT_SDP_KEY), max);
  const sp = gauge(ownValue(data, CURRENT_SP_KEY), effects.sp);
  const damage = vehicleDamage(sdp, sp);
  return { sdp, sp, damage, destroyed: damage === 'destroyed' };
}

/** What is left by the stored row alone; null when nothing was ever lost. Without the catalog, for who cannot ask it. */
export function storedSdp(itemData: unknown): number | null {
  const left = ownValue(asObject(itemData), CURRENT_SDP_KEY);
  return typeof left === 'number' && Number.isFinite(left) ? Math.min(VEHICLE_LIMITS.sdp.max, Math.max(0, Math.floor(left))) : null;
}

/** Why it cannot be started, or null (#589). */
export const startProblem = (state: Pick<VehicleState, 'destroyed'>): string | null => (state.destroyed ? VEHICLE_STATE_ERRORS.DESTROYED : null);

const WORDS: ReadonlyMap<string, VehicleSkill> = new Map([
  ...['motorcycle', 'motorbike', 'bike', 'roadbike', 'superbike', 'car', 'groundcar', 'truck', 'van', 'ground', 'land', 'road'].map((w) => [w, 'Land Vehicle Tech'] as const),
  ...['boat', 'speedboat', 'ship', 'yacht', 'jetski', 'watercraft', 'water', 'sea'].map((w) => [w, 'Sea Vehicle Tech'] as const),
  ...['av', 'air', 'aircraft', 'aerodyne', 'helicopter', 'gyrocopter', 'plane', 'airplane', 'zeppelin', 'aerozep'].map((w) => [w, 'Air Vehicle Tech'] as const),
]);

/** The one skill the words of a text point to; null for two of them, undefined for none. */
function skillIn(text: unknown): VehicleSkill | null | undefined {
  if (typeof text !== 'string') return undefined;
  const found = new Set(text.slice(0, 200).toLowerCase().split(/[^a-z]+/).flatMap((w) => WORDS.get(w) ?? WORDS.get(w.replace(/s$/, '')) ?? []));
  return found.size === 0 ? undefined : found.size === 1 ? [...found][0] : null;
}

/** Who repairs it: by its category (live row first), and only when that says nothing by its name. null: nobody knows. */
export function vehicleTech(name: string, itemData: unknown, catalogItem: object | null): VehicleSkill | null {
  for (const text of [ownValue(catalogItem, 'category'), ownValue(asObject(itemData), 'category'), name]) {
    const skill = skillIn(text);
    if (skill !== undefined) return skill;
  }
  return null;
}

/** DV and time by how badly it is damaged, or why there are none. */
export function vehicleRepairRule(damage: VehicleDamage, rows: readonly VehicleRepairRow[]): { rule: RepairRule } | { problem: string } {
  const row = rows.find((r) => r.damage === damage);
  return row ? { rule: { dv: row.dv, hours: row.hours, ...(row.source === undefined ? {} : { source: row.source }) } } : { problem: VEHICLE_STATE_ERRORS.NO_TABLE };
}

export const DAMAGE_TEXT: Readonly<Record<VehicleDamage, string>> = { minor: 'Minor Damage', major: 'Major Damage', destroyed: 'Destroyed' };
/** `SDP 20/35, Minor Damage`. */
export const sdpText = ({ sdp, sp, damage }: Pick<VehicleState, 'sdp' | 'sp' | 'damage'>): string => `SDP ${sdp.current}/${sdp.max}${sp.max > 0 ? `, SP ${sp.current}/${sp.max}` : ''}${damage === null ? '' : `, ${DAMAGE_TEXT[damage]}`}`;
export const hitText = (hit: VehicleHit): string =>
  `${hit.name} loses ${hit.before - hit.after} SDP: ${hit.after}/${hit.max} left${hit.damage === null ? '' : `, ${DAMAGE_TEXT[hit.damage]}`}.${hit.destroyed ? ' It cannot move and is no cover.' : ''}${hit.repair_ended ? ' The repair that was under way is lost.' : ''}`;
