/**
 * #591: ramming, and losing control into something (Core Rulebook PDF p.193, FAQ p.5). Pure, server and UI. One roll of the damage counts for
 * the vehicle and for what it hits; everybody in the crash suffers the injury the book names, with its Bonus Damage; a plow in front spares its own side (#595). The numbers and the name
 * come from the catalog (`hazards`, kind `ram`). It is no Attack (no other Critical Injury) and no Action: it is the vehicle's movement, which
 * the app does not count. What is in the way is the table's word: there is no map.
 */
import type { CombatantView, RamHit, RamResult } from '../types/combat.js';
import type { ActiveCriticalInjury } from '../types/character.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { isValidUUID } from '../utils/uuid.js';
import { isHumanShield } from './grapple.js';
import { injuryTitle } from './injuredParts.js';
import { cannotDodge } from './injuryEffects.js';
import { CRITICAL_BONUS_DAMAGE, STABILIZATION_LOST } from './rules.js';
import { deviceText } from './stasis.js';
import { isWreck, VEHICLE_TARGET_ERRORS } from './vehicleTarget.js';

export const DODGE_SKILL = 'Evasion';
export const COVER_HP_MAX = 1000;

export const RAM_ERRORS = {
  /** 400 */
  INVALID: 'Invalid ram: it takes vehicle_id, and either target_id or cover_hp',
  /** 409s */
  NO_DATA: 'The rulebook data for ramming is missing: import the Core Rulebook first',
  NO_INJURY: 'The Critical Injury of a crash is missing from the catalog: import the Core Rulebook first',
  NO_DRIVER: 'Nobody drives it: it can only hit something out of control',
  NOT_THEIR_TURN: 'They drive in their own Turn: out of it, it can only hit something out of control',
  STANDS: 'It stands still',
  ITSELF: 'A vehicle does not ram itself',
  INSIDE: 'They are in or on that vehicle',
  IN_VEHICLE: 'They are in a vehicle: ram that one',
  NOTHING_LEFT: 'Nothing is left of it to ram',
  AGAIN: 'It has hit them in this Round already',
  NO_DODGE: 'They cannot dodge it',
  ONLY_ON_FOOT: 'Only somebody on foot dodges a vehicle',
  STAT: 'Dodging takes DEX, and theirs is not known',
  HP: 'The HP of somebody in the crash are not known: enter them first',
  /** The window's own */
  FAILED: 'The crash could not be resolved',
  COVER: `Enter the HP of the cover: 1 to ${COVER_HP_MAX}`,
} as const;

/** `lost`: out of control, so the GM says where it goes: whose Turn it is and who plays the driver do not matter. */
/** `front` (#595): it hits with its front, which a Combat Plow is made for. */
export interface RamRequest { vehicle: string; at: { id: string } | { cover: number }; dodge: boolean; lost: boolean; front?: boolean }

const KEYS = ['campaign_id', 'vehicle_id', 'target_id', 'cover_hp', 'dodge', 'lost_control', 'front'];
/** A request body, strict. */
export function readRamRequest(body: unknown): RamRequest | null {
  const o = asObject(body);
  if (!o || !Object.keys(o).every((k) => KEYS.includes(k))) return null;
  const [vehicle, target, cover, dodge, lost, front] = KEYS.slice(1).map((k) => ownValue(o, k));
  const isId = (v: unknown): v is string => typeof v === 'string' && isValidUUID(v);
  if (!isId(vehicle) || (target === undefined) === (cover === undefined)) return null;
  if (![dodge, lost, front].every((v) => v === undefined || typeof v === 'boolean')) return null;
  if (target === undefined && !(typeof cover === 'number' && Number.isInteger(cover) && cover >= 1 && cover <= COVER_HP_MAX)) return null;
  if (target !== undefined && !isId(target)) return null;
  return { vehicle, at: target === undefined ? { cover: cover as number } : { id: target as string }, dodge: dodge === true, lost: lost === true, ...(front === true ? { front } : {}) };
}

export type RamKind = RamResult['target']['kind'];
export const ramKind = (target: Pick<CombatantView, 'vehicle' | 'defense_spot'> | null): RamKind =>
  (target === null ? 'cover' : target.vehicle ? 'vehicle' : target.defense_spot !== null ? 'defense' : 'person');

/** Who crashes with a vehicle: everybody in it or on it, and who drives it. */
export const crewOf = <T extends Pick<CombatantView, 'aboard' | 'driving' | 'defeated'>>(vehicle: Pick<CombatantView, 'id' | 'vehicle'>, all: readonly T[]): T[] =>
  all.filter((c) => !c.defeated && (c.aboard === vehicle.id || c.driving?.item === (vehicle.vehicle?.item ?? vehicle.id)));

/** The Rounds of a fight count from 1; before Initiative a crash belongs to Round 0. */
export const crashRound = (round: number | null): number => round ?? 0;

type Seen = Pick<CombatantView, 'id' | 'vehicle' | 'hp' | 'defeated' | 'aboard' | 'driving' | 'defense_spot'>;
/** Why this vehicle cannot hit this now; null: it can. `target` null: a piece of cover. */
export function ramProblem(vehicle: Seen, target: Seen | null, { driver, round, active, lost }: { driver: Pick<CombatantView, 'id'> | undefined; round: number | null; active: string | null; lost: boolean }): string | null {
  if (!vehicle.vehicle) return VEHICLE_TARGET_ERRORS.NOT_A_VEHICLE;
  if (vehicle.defeated || isWreck(vehicle)) return VEHICLE_TARGET_ERRORS.DESTROYED;
  if (!lost && !driver) return RAM_ERRORS.NO_DRIVER;
  if (!lost && round !== null && active !== driver!.id) return RAM_ERRORS.NOT_THEIR_TURN;
  if (!vehicle.vehicle.moving) return RAM_ERRORS.STANDS;
  if (target === null) return null;
  if (target.id === vehicle.id) return RAM_ERRORS.ITSELF;
  if (target.aboard === vehicle.id || (driver !== undefined && target.id === driver.id)) return RAM_ERRORS.INSIDE;
  if (target.aboard !== undefined || target.driving) return RAM_ERRORS.IN_VEHICLE;
  if (target.defeated || (ramKind(target) !== 'person' && target.hp?.current === 0)) return RAM_ERRORS.NOTHING_LEFT;
  const { crash } = vehicle.vehicle;
  return crash && crash.round === crashRound(round) && crash.ids.includes(target.id) ? RAM_ERRORS.AGAIN : null;
}

/** Whether somebody can try to get out of its way. Not a dodge of a shot: no REF is asked. */
export const canJumpAside = (target: Pick<CombatantView, 'vehicle' | 'defense_spot' | 'unconscious' | 'shield' | 'grapple'>, injuries: readonly ActiveCriticalInjury[]): boolean =>
  ramKind(target) === 'person' && !target.unconscious && !isHumanShield(target) && !cannotDodge(injuries);

/** Whether the vehicle goes on: past a pedestrian always, past the rest when nothing is left of it; a Destroyed one never. */
export const goesOn = (kind: RamKind, left: number, ownLeft: number): boolean => ownLeft > 0 && (kind === 'person' || left === 0);

const SPARED: Record<NonNullable<RamHit['spared']>, string> = { has_it: 'has it already', stasis: 'in a stasis device', plow: 'behind the plow' };
function hitText(h: RamHit): string {
  if (h.device) return `${h.name}: ${deviceText(h.device).replace(/\.$/, '')}`;
  const parts = [
    ...(h.damage ? [`${h.damage.penetrating_damage} through SP ${h.damage.effective_sp}`] : []), ...(h.injury ? [`${injuryTitle(h.injury)}, ${CRITICAL_BONUS_DAMAGE} Bonus Damage`] : h.spared ? [`spared the injury: ${SPARED[h.spared]}`] : []),
    `${h.sdp ? 'SDP' : 'HP'} ${h.left}${h.sdp && h.left === 0 ? ', Destroyed' : ''}`, ...(h.stabilization_lost ? [STABILIZATION_LOST] : []), ...(h.dropped_by_injury ? [`dropped: ${h.dropped_by_injury.join(', ')}`] : []),
  ];
  return `${h.name}: ${parts.join(', ')}`;
}

/** What happened, for the result, the log and the GM. */
export function ramText(r: RamResult): string {
  const start = `${r.lost_control ? `${r.vehicle.name}, out of control, goes into` : `${r.driver ? `${r.driver} drives ${r.vehicle.name}` : r.vehicle.name} into`} ${r.target.name}`;
  const check = r.dodge ? `Evasion ${r.dodge.total} vs DV ${r.dodge.dv}` : '';
  if (r.dodge?.passed) return `${start}. ${check}: dodged, nobody is hurt. It goes on.`;
  const cover = r.cover ? [`Cover: HP ${r.cover.left}${r.cover.left === 0 ? ', destroyed' : ''}`] : [];
  return `${start}${check ? `. ${check}: not dodged` : ''}. ${r.rolled} damage${r.boost ? ` (${r.boost} of it from NOS)` : ''} to ${r.plow ? `${r.target.name}, none to ${r.vehicle.name}: its plow hits first` : 'both'}. The vehicle ${r.goes_on ? 'goes on' : 'stops'}. ${[...r.hits.map(hitText), ...cover].join('. ')}.`; // the movement before the list, which can be long
}
