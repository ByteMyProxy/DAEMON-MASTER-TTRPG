/**
 * Hands, reach and unarmed damage (#520, Core Rulebook PDF p.176-179, p.183, p.187). Pure, shared by server and renderer.
 */
import { brawlingDamageDice, martialArtsDamageDice, type AttackKind, type BodyDamageDice } from './rules.js';
import { hurtHands } from './injuryEffects.js';
import { deadArms } from './injuredParts.js';
import { weaponRowFacts, type WeaponRowFacts } from './derivedStats.js';
import { namedWeapon } from '../data/cyberweapon.js';
import type { Weapon } from '../types/gamedata.js';
import type { CyberwareState } from '../data/cyberwareInstall.js';
import { canonicalCyberwareName } from '../utils/cyberware.js';
import { isNaturalSide, type Side } from '../data/cyberwareMounts.js';

/** Fixed texts of `POST /api/game/attack` (#520). */
export const CLOSE_ERRORS = {
  REACH_REQUIRED: 'in_reach must say whether the target is within reach',
  OUT_OF_REACH: 'The target is out of reach (2 m/yds)',
  DICE: 'Brawling and Martial Arts take their damage from BODY, not from weapon_damage',
  CYBERARM: "cyberarm belongs to an NPC's Brawling only",
  NO_FORM: 'Martial Arts needs at least one point in a form',
  HANDS: 'Not enough free hands for this weapon',
  SHIELD_ARM: 'The popup shield keeps that Cyberarm from doing anything else',
} as const;

export const isUnarmed = (kind: AttackKind): kind is 'brawling' | 'martial_arts' => kind === 'brawling' || kind === 'martial_arts';

/** The dice of an unarmed attack; null for a weapon or without a BODY (never a default, #252). */
export function unarmedDice(kind: AttackKind, body: number | null | undefined, cyberarm: boolean): BodyDamageDice | null {
  if (!isUnarmed(kind) || typeof body !== 'number' || !Number.isFinite(body)) return null;
  return kind === 'brawling' ? brawlingDamageDice(body, cyberarm) : martialArtsDamageDice(body);
}

type Injury = { name?: unknown; effect?: unknown; treated?: unknown; quick_fixed?: unknown; side?: unknown };

/** What decides whether a weapon can be held, next to the inventory. */
export interface WeaponHold { injuries: readonly Injury[]; body: number | null; /** #605: sets of Interface Plugs that are plugged into something else. */ plugsInUse?: number; /** #594: somebody else uses a weapon of the character's vehicle. */ npc?: true }

type Arm = Pick<CyberwareState, 'name' | 'installed' | 'side' | 'working' | 'destroyed' | 'shorted' | 'inactiveReason'>;

/**
 * Hands that can hold a weapon: two, less one for a shield (p.183), an arm out of use, and a Cyberarm that is destroyed or shorted
 * out (p.346: it hangs like a lost one); an arm on a mount adds one while it works. `off`: the sides whose Cyberarm was taken off. An arm lost
 * to an injury counts by its side, together with whatever else is wrong with it (#533); an older injury without a side is an arm of its own.
 */
export function handsFree(states: readonly Arm[], shield: boolean, injuries: readonly Injury[], off: readonly Side[] = []): number {
  let hands = shield ? 1 : 2;
  const hurt = deadArms(injuries);
  const dead = new Set<Side>([...off.filter(isNaturalSide), ...hurt.sides]); // a side once, whatever rows it has
  for (const s of states) {
    if (!s.installed || s.side === null || canonicalCyberwareName(s.name) !== 'cyberarm' || s.inactiveReason === 'invalid_placement') continue;
    if (!isNaturalSide(s.side)) hands += s.working ? 1 : 0;
    else if (s.destroyed || s.shorted) dead.add(s.side);
  }
  return Math.max(0, hands - dead.size - hurt.unsided);
}

/** From this BODY on a two-handed Melee Weapon needs one hand only (p.177); there is no such rule for ranged ones. */
const ONE_HAND_BODY = 8;

/** Whether the free hands are enough. `kind` is the weapon's own; a weapon that says no number of hands takes one. */
export function canHold(weapon: Pick<WeaponRowFacts, 'hands' | 'kind'>, free: number, body: number | null): boolean {
  const oneHanded = weapon.kind === 'melee' && body !== null && body >= ONE_HAND_BODY;
  return free >= (oneHanded ? 1 : weapon.hands ?? 1);
}

/**
 * #532: whether an Action needs the hand that is hurt: only when the ones left are not enough. Which hand holds what is not stored, so the healthy
 * one does the work and the hurt one holds the shield. `arms`: the hands there are, whatever they hold.
 */
export function needsHurtHand(weapon: Pick<WeaponRowFacts, 'hands' | 'kind'>, arms: number, body: number | null, injuries: Parameters<typeof hurtHands>[0]): boolean {
  const hurt = hurtHands(injuries);
  return hurt > 0 && !canHold(weapon, arms - hurt, body);
}

/** The same for a weapon without an inventory row, by its catalog name; what the catalog does not know costs nothing (#252). */
export function namedHurtHand(weapons: readonly Weapon[], name: string | undefined, body: number | null, injuries: Parameters<typeof handsFree>[2] & Parameters<typeof hurtHands>[0]): boolean {
  const found = name === undefined || hurtHands(injuries) === 0 ? undefined : namedWeapon(weapons, name);
  return found !== undefined && needsHurtHand(weaponRowFacts(null, found as unknown as Record<string, unknown>), handsFree([], false, injuries ?? []), body, injuries);
}

/** Whether a Grab needs the hurt hand. */
export const grabHurtHand = (arms: number, injuries: Parameters<typeof hurtHands>[0]): boolean => needsHurtHand({ hands: 1 }, arms, null, injuries);
