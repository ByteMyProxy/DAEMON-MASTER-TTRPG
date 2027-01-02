/**
 * #595: the Deployable Spike Strip (Core Rulebook PDF p.166). Pure, server and UI. An Action of the driver: every vehicle with tires close behind
 * has its driver make a check, and who fails drives over it with the weak point. Who is close behind, and on tires, is the table's word.
 */
import type { CombatantView, SpikeResult } from '../types/combat.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { isValidUUID } from '../utils/uuid.js';
import { isWreck, VEHICLE_TARGET_ERRORS, vehicleKey } from './vehicleTarget.js';

export const STRIP_ERRORS = {
  /** 400 */
  INVALID: 'Invalid spike strip: it takes combatant_id, and targets with 1 to 30 different vehicles of the fight',
  /** 409s */
  ITSELF: 'It lies behind the vehicle that lays it',
  STANDS: 'It stands still, so it does not drive over anything',
  NO_DRIVER: 'Nobody drives it, so nobody can avoid it',
  STAT: 'A driver’s STAT for the check is not known: enter it first',
  NO_SKILL: 'The catalog does not know the Skill of this check: import the Core Rulebook first',
  HP: 'The SDP of this vehicle are not known',
  /** The window's own */
  NOBODY: 'Choose who follows closely',
} as const;
const TARGETS_MAX = 30;

export interface StripRequest { driver: string; targets: string[] }
const KEYS = ['campaign_id', 'combatant_id', 'targets'];
/** A request body, strict. */
export function readStripRequest(body: unknown): StripRequest | null {
  const o = asObject(body);
  if (!o || !Object.keys(o).every((k) => KEYS.includes(k))) return null;
  const [driver, targets] = [ownValue(o, 'combatant_id'), ownValue(o, 'targets')];
  if (typeof driver !== 'string' || !isValidUUID(driver) || !Array.isArray(targets) || targets.length < 1 || targets.length > TARGETS_MAX) return null;
  if (!targets.every((t): t is string => typeof t === 'string' && isValidUUID(t)) || new Set(targets.map((t) => t.toLowerCase())).size !== targets.length) return null;
  return { driver, targets };
}

type Seen = Pick<CombatantView, 'id' | 'vehicle' | 'hp' | 'defeated'>;
/** Why this vehicle cannot drive over the strips of `own`; null: it can. */
export function trailProblem(target: Seen, own: string, all: readonly Pick<CombatantView, 'driving'>[]): string | null {
  if (!target.vehicle) return VEHICLE_TARGET_ERRORS.NOT_A_VEHICLE;
  if (vehicleKey(target) === own) return STRIP_ERRORS.ITSELF;
  if (target.hp === null) return STRIP_ERRORS.HP;
  if (target.defeated || isWreck(target)) return VEHICLE_TARGET_ERRORS.DESTROYED;
  if (!target.vehicle.moving) return STRIP_ERRORS.STANDS;
  return all.some((c) => c.driving?.item === vehicleKey(target)) ? null : STRIP_ERRORS.NO_DRIVER;
}

/** What happened, for the result, the log and the GM: the count comes first, since the list can be long. */
export function spikeText({ driver, vehicle, skill, dv, left, targets }: SpikeResult): string {
  const hit = targets.filter((t) => !t.check.passed).length;
  const each = targets.map((t) => `${t.driver} in ${t.name}: ${t.check.total}, ${t.check.passed ? 'avoids it' : `${t.rolled} damage to the weak point, SDP ${t.left}${t.left === 0 ? ', Destroyed' : ''}`}`);
  return `${driver} lays a spike strip behind ${vehicle} (${left} left): ${hit} of ${targets.length} ${targets.length === 1 ? 'vehicle drives' : 'vehicles drive'} over it. ${skill} vs DV ${dv}. ${each.join('. ')}.`;
}
