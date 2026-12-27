/**
 * #519: one Attack Action per combatant per Round (Core Rulebook PDF p.127, p.170-171). An attack with a ROF 2 weapon, Brawling or
 * Martial Arts leaves a second one open, at any target and with any other ROF 2 weapon; an Aimed Shot takes the whole Action.
 * Counted by Round, not by Turn, because an Action can be held. Pure, shared by server and renderer.
 */
import type { Weapon } from '../types/gamedata.js';
import type { AttackKind } from './rules.js';
import { ownValue, parseJsonObject } from '../utils/rawObject.js';

type MeleeClass = NonNullable<Weapon['melee_class']>;

/** `attacks: 0`: the Action went to something else. `more`: a second attack is open. */
export interface TurnAction { round: number; attacks: 0 | 1 | 2; more: boolean }
export type Rof = 1 | 2;

export const ATTACK_ERRORS = {
  USED: 'This combatant has already used their Action this Round',
  ROF_ONE: 'A second attack in one Action needs a weapon with a Rate of Fire of 2',
  AIMED: 'An Aimed Shot takes the whole Action',
} as const;

export const OTHER_ACTION = (round: number): TurnAction => ({ round, attacks: 0, more: false });

/** What a stored action says about this Round; null: nothing used yet (or nobody counts Rounds). */
export function actionNow(stored: TurnAction | null, round: number | null): TurnAction | null {
  return stored !== null && round !== null && stored.round === round ? stored : null;
}

export function readTurnAction(json: unknown): TurnAction | null {
  const o = parseJsonObject(json);
  const [round, attacks, more] = [ownValue(o, 'round'), ownValue(o, 'attacks'), ownValue(o, 'more')];
  if (typeof round !== 'number' || !Number.isSafeInteger(round) || round < 1) return null;
  if ((attacks !== 0 && attacks !== 1 && attacks !== 2) || typeof more !== 'boolean') return null;
  return { round, attacks, more: more && attacks === 1 };
}

/**
 * The Action after one more attack in this Round, or why there is none. `alone` (#527): takes the whole Action like an Aimed Shot,
 * and this is why it cannot follow another attack.
 */
export function nextAttack(now: TurnAction | null, round: number, attack: { rof: Rof; aimed: boolean; alone?: string }): TurnAction | { refused: string } {
  if (now === null) return { round, attacks: 1, more: attack.rof === 2 && !attack.aimed && !attack.alone };
  if (!now.more) return { refused: ATTACK_ERRORS.USED };
  if (attack.alone) return { refused: attack.alone };
  if (attack.aimed) return { refused: ATTACK_ERRORS.AIMED };
  if (attack.rof !== 2) return { refused: ATTACK_ERRORS.ROF_ONE };
  return { round, attacks: 2, more: false };
}

/** How many attacks like this one are left in the Round (#785); null while nobody counts Rounds. */
export function attacksLeft(now: TurnAction | null, round: number | null, attack: { rof: Rof; aimed: boolean }): number | null {
  if (round === null) return null;
  const next = nextAttack(now, round, attack);
  return 'refused' in next ? 0 : next.more ? 2 : 1;
}

/** How often this attack fits in one Action: the weapon's own ROF; every melee attack but one with a Very Heavy weapon twice (Core PDF p.175-177); a throw is the whole Action (p.177). */
export function attackRof(kind: AttackKind, weaponRof: Rof | undefined): Rof {
  if (kind === 'thrown') return 1;
  return kind === 'brawling' || kind === 'martial_arts' ? 2 : weaponRof ?? 1;
}

export function readRof(printed: unknown, meleeClass: MeleeClass | undefined): Rof | undefined {
  if (typeof printed === 'number' && Number.isInteger(printed) && printed >= 1) return printed >= 2 ? 2 : 1;
  if (meleeClass !== undefined) return meleeClass === 'very_heavy' ? 1 : 2;
  return undefined;
}
