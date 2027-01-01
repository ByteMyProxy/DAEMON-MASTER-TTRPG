/**
 * Aimed Shots at a leg or a held item, next to the head (#521, Core Rulebook PDF p.171, p.127, p.187-188, FAQ). Pure, shared by server and
 * renderer. The app stores no side with an injury (#533): two Broken Legs are the two legs.
 */
import type { CombatantView } from '../types/combat.js';
import type { AttackKind } from './rules.js';
import { VEHICLE_TARGET_ERRORS } from './vehicleTarget.js';
import { canonicalCyberwareName } from '../utils/cyberware.js';

/** What an attack goes for. `body` is every attack that is not aimed; `weak_point` is a vehicle's only (#590, p.192). */
export const ATTACK_AREAS = ['body', 'head', 'leg', 'held_item', 'weak_point'] as const;
export type AttackArea = (typeof ATTACK_AREAS)[number];

/** Fixed texts of `POST /api/game/attack` (#521). */
export const AIM_ERRORS = {
  /** 400s */
  AREA: 'location must be body, head, leg, held_item or weak_point',
  ITEM_REQUIRED: 'held_item must say which item is aimed at',
  ITEM_ONLY: 'held_item belongs to an attack at a held item',
  AREA_ATTACK: 'An area attack cannot be aimed',
  /** 409s */
  NOT_HELD: 'The target does not hold that item',
  NO_LIMBS: 'That target has no legs or hands to aim at',
  NO_INJURY: 'The catalog has no Broken Leg injury. Import the Core Rulebook first',
  DROPPED: 'That weapon is on the ground: picking it up takes an Action',
  /** `sellItem`, 400 */
  SALE: 'It is on the ground: pick it up before selling',
} as const;

export const isAimed = (area: AttackArea): boolean => area !== 'body';

/** #590: a vehicle has a weak point and nothing else to aim at, and nobody else has one. */
export const areaProblem = (area: AttackArea, target: Pick<CombatantView, 'vehicle'>): string | null =>
  (target.vehicle ? (area === 'body' || area === 'weak_point' ? null : VEHICLE_TARGET_ERRORS.AREA) : area === 'weak_point' ? VEHICLE_TARGET_ERRORS.NO_WEAK_POINT : null);

/** Where the damage lands: a leg and a held item are behind the body armor. */
export const hitLocation = (area: AttackArea): 'head' | 'body' => (area === 'head' ? 'head' : 'body');

/** Grenades and rockets hit an area, so they are never aimed; `weapon` is the entry of the range table, or what a Defense carries as printed. */
export const isAreaWeapon = (kind: AttackKind, weapon: string): boolean => kind === 'ranged' && /grenade|rocket/i.test(weapon);

export const BROKEN_LEG = 'Broken Leg';

export const isBrokenLeg = (name: unknown): boolean => typeof name === 'string' && canonicalCyberwareName(name) === canonicalCyberwareName(BROKEN_LEG);

export { hasWholeLeg } from './injuredParts.js';

/** `item_data` key of a weapon or shield that was shot out of the hand, or thrown; server-only. */
export const DROPPED_KEY = 'dropped';
export const isDropped = (itemData: unknown): boolean => itemData !== null && typeof itemData === 'object' && Object.hasOwn(itemData, DROPPED_KEY)
  && (itemData as Record<string, unknown>)[DROPPED_KEY] === true;
