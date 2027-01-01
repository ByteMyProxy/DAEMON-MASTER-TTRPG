/**
 * #588: the state of an owned vehicle (Core Rulebook PDF p.141, p.192). Pure, server and UI. Its Structural Damage Points are on its
 * inventory row (`item_data.current_sdp`, server-only; absent = full); the most it can have comes from its catalog row. At 0 it is
 * Destroyed: it does not move and is no cover until somebody repairs it.
 */
import type { VehicleDamage, VehicleRepairRow } from '../types/gamedata.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { VEHICLE_LIMITS } from './catalogGuards.js';
import type { RepairRule, VehicleSkill } from './itemRepair.js';

export const CURRENT_SDP_KEY = 'current_sdp';

export interface Gauge { current: number; max: number }
export interface VehicleState {
  sdp: Gauge;
  /** Armor only comes with an upgrade (#593): 0 of 0 until then. */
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
  /** #592: what is on it, and that the Family lends it. */ upgrades: { id: string; name: string }[]; family?: true }
/** What one loss of SDP did. */
export interface VehicleHit { inventory_id: string; name: string; before: number; after: number; max: number; damage: VehicleDamage | null; destroyed: boolean; repair_ended: boolean }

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

/** An owned vehicle as it is now, by its item data (untrusted) and its live catalog row; null when nobody knows its SDP. */
export function vehicleState(itemData: unknown, catalogItem: object | null): VehicleState | null {
  const max = maxSdp(itemData, catalogItem);
  if (max === null) return null;
  const data = asObject(itemData);
  const sdp = gauge(ownValue(data, CURRENT_SDP_KEY), max);
  const damage = damageLevel(sdp);
  return { sdp, sp: gauge(ownValue(data, 'current_sp'), 0), damage, destroyed: damage === 'destroyed' };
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
export const sdpText = ({ sdp, damage }: Pick<VehicleState, 'sdp' | 'damage'>): string => `SDP ${sdp.current}/${sdp.max}${damage === null ? '' : `, ${DAMAGE_TEXT[damage]}`}`;
export const hitText = (hit: VehicleHit): string =>
  `${hit.name} loses ${hit.before - hit.after} SDP: ${hit.after}/${hit.max} left${hit.damage === null ? '' : `, ${DAMAGE_TEXT[hit.damage]}`}.${hit.destroyed ? ' It cannot move and is no cover.' : ''}${hit.repair_ended ? ' The repair that was under way is lost.' : ''}`;
