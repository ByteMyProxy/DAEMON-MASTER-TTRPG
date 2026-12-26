/**
 * Aimed Shots at a leg or a held item, next to the head (#521, Core Rulebook PDF p.171, p.127, p.187-188, FAQ). Pure, shared by server and
 * renderer. The app stores no side with an injury (#533): two Broken Legs are the two legs.
 */
import type { AttackKind } from './rules.js';
import { canonicalCyberwareName } from '../utils/cyberware.js';

/** What an attack goes for. `body` is every attack that is not aimed. */
export const ATTACK_AREAS = ['body', 'head', 'leg', 'held_item'] as const;
export type AttackArea = (typeof ATTACK_AREAS)[number];

/** Fixed texts of `POST /api/game/attack` (#521). */
export const AIM_ERRORS = {
  /** 400s */
  AREA: 'location must be body, head, leg or held_item',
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

/** Where the damage lands: a leg and a held item are behind the body armor. */
export const hitLocation = (area: AttackArea): 'head' | 'body' => (area === 'head' ? 'head' : 'body');

/** Grenades and rockets hit an area, so they are never aimed; `weapon` is the entry of the range table, or what a Defense carries as printed. */
export const isAreaWeapon = (kind: AttackKind, weapon: string): boolean => kind === 'ranged' && /grenade|rocket/i.test(weapon);

export const BROKEN_LEG = 'Broken Leg';
const LEG_GONE: ReadonlySet<string> = new Set([BROKEN_LEG, 'Dismembered Leg'].map(canonicalCyberwareName));

export const isBrokenLeg = (name: unknown): boolean => typeof name === 'string' && canonicalCyberwareName(name) === canonicalCyberwareName(BROKEN_LEG);

/** Whether a leg is left to break. A Quick Fix does not mend one: it only holds until the end of the day. */
export function hasWholeLeg(injuries: readonly { name?: unknown; treated?: unknown }[]): boolean {
  return injuries.filter((i) => i.treated !== true && typeof i.name === 'string' && LEG_GONE.has(canonicalCyberwareName(i.name))).length < 2;
}

/** `item_data` key of a weapon or shield that was shot out of the hand, or thrown; server-only. */
export const DROPPED_KEY = 'dropped';
export const isDropped = (itemData: unknown): boolean => itemData !== null && typeof itemData === 'object' && Object.hasOwn(itemData, DROPPED_KEY)
  && (itemData as Record<string, unknown>)[DROPPED_KEY] === true;
