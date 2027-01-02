/**
 * #595: the upgrades somebody uses while they drive (Core Rulebook PDF p.164-166): what is ready on a vehicle now. Pure, server and UI. What an
 * upgrade does is read in `vehicleEffects.ts`; this module knows no catalog, since the combat rules load it while the guards are still loading.
 */
import { asObject, ownValue } from '../utils/rawObject.js';

/** `plow.extra`: the dice a ram gains in a Turn with NOS. `left`: ready now, of `total`. */
export interface VehicleKit { plow?: { extra?: string }; steering?: true; nos?: Ready; strips?: Ready & { dv: number } }
export interface Ready { left: number; total: number }

/** Server-only keys of an upgrade's own inventory row: the hours until its tank is full again, and a strip that lies on the road somewhere. */
export const NOS_KEY = 'nos_hours';
export const STRIP_KEY = 'strip_used';
/** "Once per day": so many in-game hours after it was used. */
export const NOS_HOURS = 24;

const whole = (v: unknown, lo: number, hi: number): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : undefined);

/** Hours until this tank is full; 0: ready. */
export const nosHours = (itemData: unknown): number => {
  const hours = ownValue(asObject(itemData), NOS_KEY);
  return typeof hours === 'number' && Number.isFinite(hours) && hours > 0 ? Math.min(NOS_HOURS, Math.ceil(hours)) : 0;
};
export const stripUsed = (itemData: unknown): boolean => ownValue(asObject(itemData), STRIP_KEY) === true;

/** Upgrades on one vehicle are at most 30 (`MAX_PER_VEHICLE`). */
const TOTAL_MAX = 30;
function readReady(value: unknown): Ready | undefined {
  const o = asObject(value);
  const total = whole(ownValue(o, 'total'), 1, TOTAL_MAX);
  const left = total && whole(ownValue(o, 'left'), 0, total);
  return total === undefined || left === undefined ? undefined : { left, total };
}

/** The stored copy on the vehicle's row in a fight (untrusted). */
export function readKit(value: unknown): VehicleKit | undefined {
  const o = asObject(value);
  const plow = asObject(ownValue(o, 'plow'));
  const extra = ownValue(plow, 'extra');
  const [nos, strips, dv] = [readReady(ownValue(o, 'nos')), readReady(ownValue(o, 'strips')), whole(ownValue(asObject(ownValue(o, 'strips')), 'dv'), 1, 40)];
  const kit: VehicleKit = {
    ...(plow ? { plow: typeof extra === 'string' && /^\d{1,2}d\d{1,2}$/.test(extra) ? { extra } : {} } : {}),
    ...(ownValue(o, 'steering') === true ? { steering: true as const } : {}), ...(nos ? { nos } : {}), ...(strips && dv !== undefined ? { strips: { ...strips, dv } } : {}),
  };
  return Object.keys(kit).length > 0 ? kit : undefined;
}

export const KIT_ERRORS = {
  /** 400 */
  INVALID: 'Invalid request',
  /** 409s */
  NO_NOS: 'This vehicle has no NOS',
  NOS_EMPTY: 'Every tank of NOS was used today: a tank is full again 24 hours after it was used',
  BOOSTED: 'It is boosted already in this Turn',
  NOT_THEIR_TURN: 'They use it in their own Turn',
  STANDS: 'It stands still',
  NO_MOVE: 'They cannot use a Move Action now',
  NO_STRIPS: 'This vehicle has no spike strips',
  STRIPS_EMPTY: 'No spike strip is left in it: it has to be reloaded first',
  LOADED: 'Every spike strip is in place',
  NO_SPARE: 'No spare spike strip in the inventory',
  MOVING: 'The spike strips cannot be reloaded while the vehicle moves',
} as const;
