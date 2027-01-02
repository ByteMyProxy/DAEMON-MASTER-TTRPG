/**
 * Combat Awareness of a Solo (#505, Core Rulebook PDF p.147, FAQ p.9), pure, shared by server and renderer. The points are the rank; the Solo
 * splits them among six abilities, and a split stays until a new one. It is kept as `characters.data.combat_awareness`: steps by ability. What a
 * step costs comes from the imported rulebook; without it nothing can be split and nothing counts (#252).
 */
import { AWARENESS_ABILITIES, type AwarenessAbility, type AwarenessRow, type RoleAbilityRow } from '../types/gamedata.js';
import type { RollModifier } from '../dice/modifiers.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { hasRole, MAX_RANK, rankIn, ROLE_RANK_ERRORS } from './roleRanks.js';

export const AWARENESS_ROLE = 'Solo';

export const AWARENESS_ERRORS = Object.freeze({
  INVALID: 'split must give whole steps for abilities of Combat Awareness',
  NOT_A_SOLO: 'The character is no Solo',
  NO_TABLE: 'What the abilities of Combat Awareness cost is not in the catalog. Import the Core Rulebook first.',
  TOO_MANY: 'The split costs more points than the rank',
  MAXIMUM: 'An ability is above its highest step',
  SAME: 'The points are split like this already',
  OUTDATED: 'The stored split does not fit the rank any more: split the points again',
} as const);

/** Steps by ability; absent: none. */
export type Split = Partial<Record<AwarenessAbility, number>>;
export type AwarenessCosts = Record<AwarenessAbility, AwarenessRow>;
export interface AwarenessView { rank: number; split: Split; spent: number; /** Why nothing of it counts now. */ problem?: string }

const isSteps = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_RANK;

/** The cost of all six abilities, or null when one is missing or there twice. */
export function awarenessCosts(rows: readonly RoleAbilityRow[]): AwarenessCosts | null {
  const own = rows.filter((r): r is AwarenessRow => r.kind === 'awareness');
  if (own.length !== AWARENESS_ABILITIES.length || new Set(own.map((r) => r.ability)).size !== own.length) return null;
  return Object.fromEntries(own.map((r) => [r.ability, r])) as AwarenessCosts;
}

/** A split as steps of abilities that exist, zeros left out; null for anything else. Says nothing about rank or cost. */
function shapeOf(raw: unknown): Split | null {
  const o = asObject(raw);
  if (!o || Object.keys(o).some((k) => !AWARENESS_ABILITIES.some((a) => a === k))) return null;
  const split: Split = {};
  for (const ability of AWARENESS_ABILITIES) {
    const steps = ownValue(o, ability);
    if (steps === undefined) continue;
    if (!isSteps(steps)) return null;
    if (steps > 0) split[ability] = steps;
  }
  return split;
}

export const pointsOf = (split: Split, costs: AwarenessCosts): number => AWARENESS_ABILITIES.reduce((sum, a) => sum + (split[a] ?? 0) * costs[a].cost, 0);

function unfit(split: Split, costs: AwarenessCosts, rank: number): string | null {
  if (AWARENESS_ABILITIES.some((a) => (split[a] ?? 0) > (costs[a].max ?? MAX_RANK))) return AWARENESS_ERRORS.MAXIMUM;
  return pointsOf(split, costs) > rank ? AWARENESS_ERRORS.TOO_MANY : null;
}

/** The split of a request: itself, or the fixed text of why not. Points may stay unspent. */
export function readSplit(raw: unknown, costs: AwarenessCosts, rank: number): Split | string {
  const split = shapeOf(raw);
  return split === null ? AWARENESS_ERRORS.INVALID : unfit(split, costs, rank) ?? split;
}

/** The Combat Awareness of a stored character as it counts now; null for somebody who never was a Solo. Untrusted record. */
export function awarenessView(record: object | null | undefined, rows: readonly RoleAbilityRow[]): AwarenessView | null {
  if (!hasRole(record, AWARENESS_ROLE)) return null;
  const rank = rankIn(record, AWARENESS_ROLE);
  const costs = awarenessCosts(rows);
  const none = { rank: rank ?? 0, split: {}, spent: 0 };
  if (rank === null) return { ...none, problem: ROLE_RANK_ERRORS.NOT_SET };
  if (costs === null) return { ...none, problem: AWARENESS_ERRORS.NO_TABLE };
  const split = shapeOf(ownValue(record ?? null, 'combat_awareness') ?? {});
  if (split === null || unfit(split, costs, rank) !== null) return { ...none, problem: AWARENESS_ERRORS.OUTDATED };
  return { rank, split, spent: pointsOf(split, costs) };
}

const sorted = (split: Split | null): string => JSON.stringify(AWARENESS_ABILITIES.map((a) => split?.[a] ?? 0));
/** Whether this split is what is stored, in whatever way it is written. One that is damaged is like no other. */
export function isStored(record: object, split: Split): boolean {
  const stored = shapeOf(ownValue(record, 'combat_awareness') ?? {});
  return stored !== null && sorted(stored) === sorted(split);
}

/** The split of one record onto another one; a damaged one, or none, leaves none there. */
export function copyAwareness(from: object, to: object): void {
  const split = shapeOf(ownValue(from, 'combat_awareness'));
  if (split === null) delete (to as { combat_awareness?: Split }).combat_awareness;
  else (to as { combat_awareness?: Split }).combat_awareness = split;
}

const nameOf = (row: AwarenessRow): string => capCodePoints(stripInvisible(row.name).trim(), 60);

/** What an ability adds to a roll of the character: Initiative, an attack, a Perception Check. */
export function awarenessTerm(view: AwarenessView | null, rows: readonly RoleAbilityRow[], ability: 'initiative' | 'precision' | 'detection'): RollModifier | undefined {
  const steps = view?.split[ability];
  const costs = steps ? awarenessCosts(rows) : null;
  return steps && costs ? { source: 'role', label: nameOf(costs[ability]), value: steps } : undefined;
}

/** FAQ p.9: every Perception Check, and never Human Perception, which is another Skill. */
export const isPerception = (skill: string | undefined): boolean => skill?.trim().toLowerCase() === 'perception';

const EFFECT: Readonly<Record<AwarenessAbility, (steps: number) => string>> = {
  deflection: (n) => `the first damage of each Round is ${n} less`,
  fumble: () => 'a natural 1 on an attack is no critical failure',
  initiative: (n) => `+${n} to Initiative rolls`,
  precision: (n) => `+${n} to attacks`,
  weakness: (n) => `+${n} damage before armor on the first attack of each Round that hits`,
  detection: (n) => `+${n} to Perception Checks, not to Human Perception`,
};
/** What so many steps of an ability do, in plain words. */
export const awarenessEffect = (ability: AwarenessAbility, steps: number): string => EFFECT[ability](steps);

/** #506 brings these into the rolls; until then the table applies them. */
export const BY_THE_TABLE: ReadonlySet<AwarenessAbility> = new Set<AwarenessAbility>(['deflection', 'fumble', 'weakness']);

/** For the GM: the split as it counts now, and who applies what. Undefined for somebody who is no Solo. */
export function awarenessForGM(record: object, rows: readonly RoleAbilityRow[]): object | undefined {
  const view = awarenessView(record, rows);
  const costs = awarenessCosts(rows);
  if (!view || !costs) return undefined;
  const lines = (byTable: boolean): string[] | undefined => {
    const on = AWARENESS_ABILITIES.filter((a) => view.split[a] && BY_THE_TABLE.has(a) === byTable).map((a) => `${nameOf(costs[a])}: ${awarenessEffect(a, view.split[a]!)}`);
    return on.length > 0 ? on : undefined;
  };
  return {
    points: view.rank, points_spent: view.spent, applied_by_the_app: lines(false), for_you_to_apply: lines(true),
    rules: 'The player splits the points in the app: freely outside a fight and before Initiative, with an Action in a fight. It is never rolled.',
  };
}
