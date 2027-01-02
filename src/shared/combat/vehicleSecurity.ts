/**
 * #593 (Core Rulebook PDF p.164-165): getting past a Security Upgrade, and ejector seats. Pure, server and UI. The DVs and the weapon a failure
 * hits like are read from the upgrade's catalog text (`vehicleEffects.ts`, #252). Who is near the vehicle is the table's word (no map).
 */
import type { CombatResult } from '../types/combat.js';
import type { RollModifier } from '../dice/modifiers.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { isValidUUID } from '../utils/uuid.js';
import { STABILIZATION_LOST } from './rules.js';

export const LOCK_SKILL = 'Electronics/Security Tech';
export const SPOT_SKILL = 'Perception';

export const SECURITY_ERRORS = {
  /** 400s */
  LOCK: 'Say which vehicle, who tries, and whether they are near it (near)',
  SPOT: 'Say which vehicle and who looks for it',
  EJECT: 'rotor is true or false',
  NO_ROLL: 'A wrong key is no check: no modifiers and no Luck',
  /** 409s */
  NO_DATA: 'The catalog does not say what a Security Upgrade does: import the Core Rulebook or extract it again',
  NO_LOCK: 'This vehicle has no Security Upgrade',
  NO_WEAPON: 'The catalog does not have the weapon a failure hits like: import the Core Rulebook or extract it again',
  NOT_CLOAKED: 'This vehicle is not cloaked',
  STAT: 'The STAT for this check is not known: enter it first',
  SEATS_OFF: 'The seats of this vehicle are not ejector seats: switch them on first',
} as const;

/** `item`: a vehicle of the character; absent: somebody else's with the same upgrade. `combatant` absent: the character. */
export interface LockRequest { item?: string; combatant?: string; near: boolean; wrongKey: boolean }
export type SpotRequest = Pick<LockRequest, 'item' | 'combatant'>;

const isId = (v: unknown): v is string | undefined => v === undefined || (typeof v === 'string' && isValidUUID(v));
function readWho(body: unknown, keys: readonly string[]): SpotRequest | null {
  const o = asObject(body);
  if (!o || !Object.keys(o).every((k) => ['campaign_id', 'inventory_id', 'combatant_id', 'modifiers', 'luck_spent', ...keys].includes(k))) return null;
  const [item, combatant] = [ownValue(o, 'inventory_id'), ownValue(o, 'combatant_id')];
  return isId(item) && isId(combatant) ? { ...(item ? { item } : {}), ...(combatant ? { combatant } : {}) } : null;
}
/** The body of `POST /api/game/vehicle-spot`, strict. */
export const readSpotRequest = (body: unknown): SpotRequest | null => readWho(body, []);
/** The body of `POST /api/game/vehicle-lock`, strict. */
export function readLockRequest(body: unknown): LockRequest | null {
  const who = readWho(body, ['near', 'wrong_key']);
  const [near, key] = [ownValue(asObject(body), 'near'), ownValue(asObject(body), 'wrong_key')];
  return who && typeof near === 'boolean' && (key === undefined || typeof key === 'boolean') ? { ...who, near, wrongKey: key === true } : null;
}

export interface VehicleCheck { total: number; dv: number; d10Roll: number; explodingD10?: number; penaltyD10?: number; applied_modifiers: RollModifier[] }
type Shock = Partial<Pick<CombatResult, 'damage' | 'critical_injuries' | 'dropped_by_injury' | 'stabilization_lost' | 'unconscious' | 'shield' | 'death_save_required'>> & { weapon: string; hp_after: number };
export interface LockResult { combatant_id: string | null; name: string; vehicle: string; opened: boolean; /** Absent with a wrong key. */ check?: VehicleCheck; /** What the failure did to whoever stood near. */ shock?: Shock }
export interface SpotResult { combatant_id: string | null; name: string; vehicle: string; seen: boolean; check: VehicleCheck }
export interface EjectResult { combatant_id: string; name: string; vehicle: string; rotor?: Shock }

const checkText = (skill: string, { total, dv }: VehicleCheck): string => `${skill} ${total} vs DV ${dv}`;
function shockText(name: string, s: Shock): string {
  const hit = s.damage ? `${s.damage.penetrating_damage + (s.damage.bonus_damage ?? 0)} through armor, HP ${s.hp_after}` : `HP ${s.hp_after}`;
  return `${name} is hit in the body by a ${s.weapon}: ${[hit, ...(s.unconscious ? ['Unconscious for a minute'] : []), ...(s.stabilization_lost ? [STABILIZATION_LOST] : []), ...(s.dropped_by_injury ? [`dropped: ${s.dropped_by_injury.join(', ')}`] : [])].join(', ')}.`;
}
export function lockText(r: LockResult): string {
  const start = `${r.name} tries to open ${r.vehicle}: ${r.check ? checkText(LOCK_SKILL, r.check) : 'the wrong key'}, ${r.opened ? 'open' : 'it stays locked'}.`;
  return r.shock ? `${start} ${shockText(r.name, r.shock)}` : start;
}
export const spotText = (r: SpotResult): string => `${r.name} looks for ${r.vehicle}: ${checkText(SPOT_SKILL, r.check)}, ${r.seen ? 'sees through the cloak' : 'sees nothing'}.`;
export const ejectText = (r: EjectResult): string =>
  `${r.name} is ejected from ${r.vehicle}.${r.rotor ? ` ${shockText(r.name, r.rotor)}` : ''} Without a parachute it ends in a fall, which is its own roll.`;
