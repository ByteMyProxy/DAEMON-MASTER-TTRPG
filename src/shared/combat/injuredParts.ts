/**
 * Which part of the body a Critical Injury is to, on which side, and what falls when a hand is lost (#533, Core Rulebook PDF p.187-189,
 * p.222-223). Pure, for the server and the UI. The part comes from the injury's name; the side is on the record since it was suffered, and an
 * older record without one counts as it did before.
 */
import { canonicalCyberwareName } from '../utils/cyberware.js';
import { injuryEffectActive } from './rules.js';

export type InjurySide = 'left' | 'right';
export const INJURY_SIDES: readonly InjurySide[] = ['left', 'right'];
export type InjuryPart = 'arm' | 'hand' | 'leg' | 'eye' | 'ear';

type Injury = { name?: unknown; treated?: unknown; quick_fixed?: unknown; side?: unknown };
type Fact = { part: InjuryPart; /** Nothing is left of it. */ gone?: true; /** Holds nothing any more. */ noHand?: true };

const FACTS: ReadonlyMap<string, Fact> = new Map(([
  ['Dismembered Arm', { part: 'arm', gone: true, noHand: true }], ['Dismembered Hand', { part: 'hand', gone: true, noHand: true }],
  ['Broken Arm', { part: 'arm', noHand: true }], ['Crushed Fingers', { part: 'hand' }],
  ['Dismembered Leg', { part: 'leg', gone: true }], ['Broken Leg', { part: 'leg' }],
  ['Lost Eye', { part: 'eye', gone: true }], ['Damaged Eye', { part: 'eye' }],
  ['Lost Ear', { part: 'ear', gone: true }], ['Damaged Ear', { part: 'ear' }],
] as [string, Fact][]).map(([name, fact]) => [canonicalCyberwareName(name), fact]));

const factOf = (injury: { name?: unknown }): Fact | undefined => (typeof injury.name === 'string' ? FACTS.get(canonicalCyberwareName(injury.name)) : undefined);
export const injuryPart = (name: unknown): InjuryPart | undefined => factOf({ name })?.part;
export const injurySide = (injury: { side?: unknown }): InjurySide | undefined => INJURY_SIDES.find((s) => s === injury.side);

/** "Broken Arm (left)". */
export const injuryTitle = (injury: { name: string; side?: unknown }): string => (injurySide(injury) ? `${injury.name} (${injurySide(injury)})` : injury.name);

/** A part that is gone and not replaced yet: "left arm"; without a known side "arm". */
export const lostParts = (injuries: readonly Injury[]): string[] => injuries.flatMap((i) => {
  const fact = factOf(i);
  return fact?.gone && i.treated !== true ? [[injurySide(i), fact.part].filter(Boolean).join(' ')] : [];
});

/** The sides an injury of this name can still be suffered on; none for one that has no side. An arm that is gone took its hand along. */
export function openSides(name: unknown, injuries: readonly Injury[]): InjurySide[] {
  const fact = factOf({ name });
  if (!fact) return [];
  const same = canonicalCyberwareName(name as string);
  const taken = new Set(injuries.flatMap((i) => {
    const [other, side] = [factOf(i), injurySide(i)];
    if (!other || !side || i.treated === true) return [];
    const covers = other.part === fact.part || (other.part === 'arm' && fact.part === 'hand');
    // A leg that is gone cannot break any more, and one name comes once on each side
    return (other.gone && covers) || canonicalCyberwareName(i.name as string) === same ? [side] : [];
  }));
  return INJURY_SIDES.filter((s) => !taken.has(s));
}

/** Arms that hold nothing because of an injury whose effect is active: by side, and those of older records without one. */
export function deadArms(injuries: readonly Injury[]): { sides: Set<InjurySide>; unsided: number } {
  const sides = new Set<InjurySide>();
  let unsided = 0;
  for (const i of injuries) {
    if (!factOf(i)?.noHand || !injuryEffectActive(i)) continue;
    const side = injurySide(i);
    if (side) sides.add(side); else unsided++;
  }
  return { sides, unsided };
}

/** Whether a leg is left to break. A Quick Fix does not mend one: it only holds until the end of the day. */
export function hasWholeLeg(injuries: readonly Injury[]): boolean {
  const legs = injuries.filter((i) => i.treated !== true && factOf(i)?.part === 'leg');
  return new Set(legs.map(injurySide).filter(Boolean)).size + legs.filter((i) => !injurySide(i)).length < 2;
}

export interface Held { id: string; /** One hand is enough. */ oneHanded: boolean; /** Still possible with the arms that are left. */ holdable: boolean }

/**
 * What somebody drops when the hand on `side` is lost. Nobody stores which hand holds what, so this is a convention: the right hand has the
 * first one-handed weapon, the left one the shield, or without one the second weapon. `arms`: how many can hold something afterwards.
 */
export function whatFalls(weapons: readonly Held[], shield: string | undefined, side: InjurySide | undefined, arms: number): string[] {
  if (arms <= 0) return [...weapons.map((w) => w.id), ...(shield === undefined ? [] : [shield])];
  const [first, second] = weapons.filter((w) => w.oneHanded).map((w) => w.id);
  const hand = side === 'left' ? shield ?? second : first;
  return [...weapons.filter((w) => !w.holdable).map((w) => w.id), ...(hand === undefined ? [] : [hand])].filter((id, i, all) => all.indexOf(id) === i);
}

export const INJURY_ERRORS = {
  /** 400s */
  SIDE: 'side must be left or right, and only for an injury that has one',
  DISTANCE: 'distance must be a whole number of m/yds between 0 and 1000',
  /** 409s */
  SIDE_TAKEN: 'That arm is broken or gone already',
  NO_ACTION: 'A Critical Injury costs this combatant their Action this Turn',
  NO_MOVE: 'A Critical Injury costs this combatant their Move Action this Turn',
  NOT_THEIR_TURN: 'Only in their own Turn, after Initiative',
} as const;
/** m/yds on foot in one Turn (an invented bound). */
export const MOVED_MAX = 1000;
