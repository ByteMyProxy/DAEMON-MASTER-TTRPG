/**
 * Martial Arts Special Moves (#527, Core Rulebook PDF p.179-181, FAQ p.4-5). Pure, shared by server and renderer. Which moves the app knows
 * and what they ask of the Turn is code; every number and injury comes from the player's own book (catalog `special-moves`, #252).
 */
import type { AttackKind } from './rules.js';
import { VEHICLE_TARGET_ERRORS } from './vehicleTarget.js';
import type { SpecialMoveRow } from '../types/gamedata.js';
import { ownValue, parseJsonObject } from '../utils/rawObject.js';

export const SPECIAL_MOVE_IDS = ['armor_breaking', 'bone_breaking', 'counter_throw', 'grab_escape', 'pressure_point', 'flying_kick'] as const;
export type SpecialMoveId = (typeof SPECIAL_MOVE_IDS)[number];
type Need = 'dv' | 'requires' | 'injury' | 'head_injury' | 'ablate' | 'moved' | 'reach';

/** `strike`: takes the whole Attack Action. `action`: an Action. `combo`: no Action, once per Turn. `needs`: what a catalog row must say. */
export const SPECIAL_MOVES: Readonly<Record<SpecialMoveId, { name: string; form: string; kind: 'strike' | 'action' | 'combo'; needs: readonly Need[] }>> = {
  armor_breaking: { name: 'Armor Breaking Combination', form: 'Karate', kind: 'combo', needs: ['dv', 'ablate'] },
  bone_breaking: { name: 'Bone Breaking Strike', form: 'Karate', kind: 'strike', needs: ['requires', 'injury', 'head_injury'] },
  counter_throw: { name: 'Counter Throw', form: 'Judo', kind: 'action', needs: ['dv'] },
  grab_escape: { name: 'Grab Escape', form: 'Judo', kind: 'combo', needs: ['dv', 'injury'] },
  pressure_point: { name: 'Pressure Point Strike', form: 'Taekwondo', kind: 'strike', needs: ['requires', 'injury', 'head_injury'] },
  flying_kick: { name: 'Flying Kick', form: 'Taekwondo', kind: 'strike', needs: ['requires', 'moved', 'reach'] },
};
export const isStrike = (move: SpecialMoveId): boolean => SPECIAL_MOVES[move].kind === 'strike';
export const formSkill = (move: SpecialMoveId): string => `Martial Arts (${SPECIAL_MOVES[move].form})`;

export const MOVE_ERRORS = {
  /** 400s */
  MOVE: 'move must be one of the Special Moves the app knows',
  HEAD: 'Only a Bone Breaking or Pressure Point Strike can go for the head',
  MOVED: 'moved must be true or false, and only for a Flying Kick',
  NO_SHIELD: 'A shield can only be put in the way of a strike',
  NO_GLASS: 'no_glass is for a strike only',
  /** 409s */
  NO_ROW: 'The rules of this Special Move are not in the catalog. Import the Core Rulebook again',
  NO_INJURY: 'The Critical Injury of this Special Move is not in the catalog',
  NO_FORM: 'This Special Move needs at least one level in its own form',
  NO_STAT: 'The STAT this Special Move asks for is not known',
  STAT: 'A STAT is too low for this Special Move',
  NO_TURNS: 'This Special Move looks at what happened in the Turn: roll Initiative first',
  USED: 'This Special Move was already tried this Turn',
  COMBO: 'This needs a hit with a Melee Weapon and one with Martial Arts on the same target this Turn',
  NOT_HELD: 'The target does not hold this combatant in a Grapple',
  TWO_HITS: 'This needs two Melee Attacks that hit the grappler this Turn',
  NOT_DODGED: 'This needs every Melee Attack since the last Turn to have missed, and one of them from the target',
  NOT_MOVED: 'A Flying Kick needs a run-up this Turn',
  CANNOT_MOVE: 'Somebody who cannot move cannot do a Flying Kick',
  DEFENSE: 'This Special Move does not work on a Defense',
  BY_DEFENSE: 'A Defense does no Special Moves',
  WHOLE_ACTION: 'This strike takes the whole Attack Action, and an attack was already made this Round',
} as const;

/** What a combatant did this Round, and which Melee Attacks were aimed at them since their last Turn ended. Server-only JSON. */
export interface TurnLog {
  round: number;
  hits: { target: string; kind: 'melee' | 'brawling' | 'martial_arts' }[];
  used: SpecialMoveId[];
  /** `hit`: one of them landed. `dodged`: whose missed. */
  faced: { hit: boolean; dodged: string[] };
}
/** More than anybody lands in a Round, or is attacked by. */
const LOG_LIMITS = { hits: 8, dodged: 30 } as const;
const LOGGED: readonly AttackKind[] = ['melee', 'brawling', 'martial_arts'];
export const isMeleeAttack = (kind: AttackKind): kind is TurnLog['hits'][number]['kind'] => LOGGED.includes(kind);

const isId = (v: unknown): v is string => typeof v === 'string' && v !== '' && v.length <= 100;
const listOf = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);

/** The log as it counts in this Round: hits and tries of an earlier one are gone, what they faced stays until their Turn ends. */
export function readTurnLog(json: unknown, round: number): TurnLog {
  const o = parseJsonObject(json);
  const now = ownValue(o, 'round') === round;
  const faced = ownValue(o, 'faced');
  const f = faced !== null && typeof faced === 'object' && !Array.isArray(faced) ? faced : null;
  return {
    round,
    hits: now ? listOf(ownValue(o, 'hits'), LOG_LIMITS.hits).flatMap((h) => {
      const [target, kind] = h !== null && typeof h === 'object' ? [ownValue(h, 'target'), ownValue(h, 'kind') as AttackKind] : [];
      return isId(target) && kind !== undefined && isMeleeAttack(kind) ? [{ target, kind }] : [];
    }) : [],
    used: now ? SPECIAL_MOVE_IDS.filter((id) => listOf(ownValue(o, 'used'), SPECIAL_MOVE_IDS.length).includes(id)) : [],
    faced: { hit: ownValue(f, 'hit') === true, dodged: [...new Set(listOf(ownValue(f, 'dodged'), LOG_LIMITS.dodged).filter(isId))] },
  };
}

export const withHit = (log: TurnLog, target: string, kind: TurnLog['hits'][number]['kind']): TurnLog =>
  ({ ...log, hits: [...log.hits, { target, kind }].slice(-LOG_LIMITS.hits) });
export const withFaced = (log: TurnLog, by: string, dodged: boolean): TurnLog => ({
  ...log,
  faced: dodged ? { ...log.faced, dodged: [...new Set([...log.faced.dodged, by])].slice(-LOG_LIMITS.dodged) } : { ...log.faced, hit: true },
});
export const withUsed = (log: TurnLog, move: SpecialMoveId): TurnLog => ({ ...log, used: [...log.used, move] });
/** Without what somebody was hit by or dodged who is no longer there. */
export const withoutCombatant = (log: TurnLog, id: string): TurnLog =>
  ({ ...log, hits: log.hits.filter((h) => h.target !== id), faced: { ...log.faced, dodged: log.faced.dodged.filter((d) => d !== id) } });
export const turnOver = (log: TurnLog): TurnLog => ({ ...log, faced: { hit: false, dodged: [] } });

/** Everything a Special Move asks about, as the server or the window knows it. `log` null: nobody counts Rounds. */
export interface MoveContext {
  row: SpecialMoveRow | undefined;
  /** The level of the move's own form, a Skill Chip included (FAQ p.4: never the best form). */
  level: number;
  /** The STAT the row asks for, as it is now; null: not known. */
  stat: number | null | undefined;
  log: TurnLog | null;
  target: { id: string; defense: boolean; /** #590 */ vehicle?: boolean };
  /** Who holds the one who tries it. */
  heldBy: string | null;
  canMove: boolean;
  moved: boolean;
}

/** Why this Special Move cannot be tried; null: it can. The one rule for server and window. */
export function moveProblem(move: SpecialMoveId, { row, level, stat, log, target, heldBy, canMove, moved }: MoveContext): string | null {
  if (!row) return MOVE_ERRORS.NO_ROW;
  if (level < 1) return MOVE_ERRORS.NO_FORM;
  if (row.requires) {
    if (stat === null || stat === undefined) return MOVE_ERRORS.NO_STAT;
    if (stat < row.requires.min) return MOVE_ERRORS.STAT;
  }
  if (target.vehicle) return VEHICLE_TARGET_ERRORS.MOVES;
  if (target.defense && ['counter_throw', 'grab_escape', 'flying_kick'].includes(move)) return MOVE_ERRORS.DEFENSE;
  if (move === 'flying_kick') return !canMove ? MOVE_ERRORS.CANNOT_MOVE : moved ? null : MOVE_ERRORS.NOT_MOVED;
  if (isStrike(move)) return null;
  if (move === 'grab_escape' && heldBy !== target.id) return MOVE_ERRORS.NOT_HELD;
  if (log === null) return MOVE_ERRORS.NO_TURNS;
  if (log.used.includes(move)) return MOVE_ERRORS.USED;
  const hits = log.hits.filter((h) => h.target === target.id);
  if (move === 'armor_breaking') return ['melee', 'martial_arts'].every((k) => hits.some((h) => h.kind === k)) ? null : MOVE_ERRORS.COMBO;
  if (move === 'grab_escape') return hits.length >= 2 ? null : MOVE_ERRORS.TWO_HITS;
  return !log.faced.hit && log.faced.dodged.includes(target.id) ? null : MOVE_ERRORS.NOT_DODGED;
}
