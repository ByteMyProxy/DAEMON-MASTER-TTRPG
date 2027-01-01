/**
 * Ambush (#528, Core Rulebook PDF p.127, p.400, FAQ p.3). Pure, shared by server and renderer. Before Initiative one side hides: Stealth of every
 * ambusher against Perception of every victim. One that notices one of them raises the alarm; else every ambusher holds one attack that no
 * victim senses. `encounters.ambush` keeps it until the fight ends; it binds as long as nobody has rolled Initiative.
 */
import type { AttackKind } from './rules.js';
import { playerWinsOpposed } from '../dice/opposed.js';
import { ownValue, parseJsonObject } from '../utils/rawObject.js';
import { COMBATANT_LIMITS } from './combatants.js';

export const AMBUSH_ERRORS = {
  /** 400s */
  SIDES: `ambushers and victims must each be a list of 1 to ${COMBATANT_LIMITS.combatants} combatant ids`,
  BOTH: 'Nobody can be on both sides of an ambush',
  NOT_IN: 'Modifiers and Luck go into your own roll, and you roll nothing in this ambush',
  /** 409s */
  TOO_LATE: 'Initiative is rolled already: an ambush comes before it',
  ROLLED: 'The ambush of this fight is rolled already',
  DEFENSE: 'Neither a Defense of a NET Architecture nor a vehicle takes part in an ambush',
  OUT: 'Somebody who is Unconscious cannot ambush anybody',
  NO_SKILLS: 'Stealth and Perception are not in the catalog. Import the Core Rulebook first',
  NOT_YET: 'Only those who still hold an attack from the ambush can attack before Initiative',
  ROLL_INITIATIVE: 'Nobody holds an attack from the ambush any more: roll Initiative',
  NOT_A_VICTIM: 'An attack from the ambush goes at one of its victims',
  UNSEEN: 'The target does not sense this attack: no dodge and no shield',
} as const;

/** Combatant ids throughout. `held`: who still has an attack; `killed`: victims of a silent weapon who failed the Death Save at once. */
export interface AmbushState { ambushers: string[]; victims: string[]; alarm: boolean; held: string[]; killed: string[] }

const ids = (v: unknown): string[] =>
  [...new Set((Array.isArray(v) ? v.slice(0, COMBATANT_LIMITS.combatants) : []).filter((id): id is string => typeof id === 'string' && id !== '' && id.length <= 100))];

/** The stored ambush; null when there is none or nobody can say how it went. */
export function readAmbush(json: unknown): AmbushState | null {
  const o = parseJsonObject(json);
  const alarm = ownValue(o, 'alarm');
  if (!o || typeof alarm !== 'boolean') return null;
  const ambushers = ids(ownValue(o, 'ambushers'));
  return { ambushers, victims: ids(ownValue(o, 'victims')), alarm, held: alarm ? [] : ids(ownValue(o, 'held')).filter((id) => ambushers.includes(id)), killed: ids(ownValue(o, 'killed')) };
}

/** Whether somebody noticed something: a victim whose Perception is at least the Stealth of one ambusher (the Defender wins a tie). */
export const notices = (perception: number, stealths: readonly number[]): boolean => stealths.some((s) => !playerWinsOpposed('attacker', s, perception));

/** Who senses nothing of an attack now. */
export const unseenOf = (ambush: AmbushState | null, round: number | null): readonly string[] => (ambush && round === null && !ambush.alarm ? ambush.victims : []);

export const withoutHeld = (ambush: AmbushState, id: string): AmbushState => ({ ...ambush, held: ambush.held.filter((h) => h !== id) });
/** Somebody is no longer in this fight. */
export function without(ambush: AmbushState, id: string): AmbushState {
  const rest = (list: string[]) => list.filter((x) => x !== id);
  return { ...ambush, ambushers: rest(ambush.ambushers), victims: rest(ambush.victims), held: rest(ambush.held), killed: rest(ambush.killed) };
}

const fold = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');
/**
 * Silent weapons (FAQ p.3): everything that hits or is thrown, bows and crossbows, and the dart gun. `names`: what the catalog or the
 * inventory calls it; a weapon somebody only typed in is known by kind and Skill.
 */
export const isSilent = (kind: AttackKind, skill: string | undefined, names: readonly string[]): boolean =>
  kind !== 'ranged' || skill === 'Archery' || names.some((n) => fold(n) === 'dartgun');

/** What is said to whoever holds no attack of an open ambush. */
export const notYet = (ambush: Pick<AmbushState, 'held'>): string => (ambush.held.length > 0 ? AMBUSH_ERRORS.NOT_YET : AMBUSH_ERRORS.ROLL_INITIATIVE);
