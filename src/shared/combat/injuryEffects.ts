/**
 * What a Critical Injury does to rolls and MOVE (#532, Core Rulebook PDF p.187-189, p.221-223, FAQ p.2). Pure, for the server and the UI.
 *
 * Read from the injury's own text when it is needed, never stored. A text with anything in it that is not known here gives nothing at all,
 * so a condition nobody understood never becomes a plain penalty (#252): the text stays and the GM applies it.
 */
import type { ActiveCriticalInjury } from '../types/character.js';
import { cleanModifierLabel, type RollModifier } from '../dice/modifiers.js';
import { deadArms, injuryPart, injurySide } from './injuredParts.js';
import { CRITICAL_BONUS_DAMAGE, INJURY_TERMS, injuryEffectActive, usesRange, type AttackKind } from './rules.js';

/** What a check can involve, which the app cannot know by itself. */
export const INVOLVES = ['vision', 'hearing', 'speech', 'hand'] as const;
export type Involves = (typeof INVOLVES)[number];
export const isSense = (i: Involves): boolean => i === 'vision' || i === 'hearing';

export const INVOLVES_ERROR = 'Invalid involves';
/** #252, once for the list: nothing of such an injury is applied. */
export const INJURY_UNREAD = 'The app cannot read what this injury does, so it applies nothing of it. The GM does.';

export interface InjuryPenalty {
  /** -10 to -1. */
  value: number;
  on: 'actions' | 'ranged' | 'melee' | { skill: string };
  /** Only when the Action or check involves this. */
  involves?: Involves;
}

export interface InjuryEffects {
  penalties: InjuryPenalty[];
  move?: { value: number; min: number };
  /** Aimed Shots to the head multiply the damage that got through by this. */
  headMultiplier?: number;
  /** #533: what else the text costs. That somebody cannot speak is the GM's. */
  noDodge?: true;
  noNextAction?: true;
  mute?: true;
  unusable?: true;
  gone?: true;
  drops?: true;
  /** m/yds on foot in a Turn: more than that deals the Bonus Damage again, or costs the next Move Action. */
  hurtsAfter?: number;
  noMoveAfter?: number;
  /** The text raises the Death Save Penalty; the number itself is stored on the record. */
  deathSave?: true;
}

const TEXT_MAX = 500;
const MINUS = '[-\u2212\u2013]';
const FAR = 'further than (\\d{1,3}) ?m(?:/yds)? on foot';
const re = (source: string): RegExp => new RegExp(`^${source}`, 'i'); // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- only called with the constants of this file

/** One scope of a penalty, and whether another one follows it. */
const SCOPE_RE = re(`(?:(all Actions)|(Ranged Attacks)|(Melee Attacks)|([A-Z][\\w/ ]{0,40}?) Checks)(?: involving (vision|hearing|speech|that hand)\\b)?`);
const AND_RE = re(`\\s*(?:&|and) `);
const PENALTY_RE = re(`(?:Additionally,? you take (?:an? )?)?${MINUS}(\\d{1,2}) to `);

type Rule = [RegExp, (out: InjuryEffects, m: RegExpExecArray) => void];
/** Each reads one statement at the start of what is left of the text. */
const RULES: readonly Rule[] = [
  [re("The [\\w' ]{1,40} is gone\\b"), (o) => { o.gone = true; }],
  [re("The [\\w' ]{1,40} cannot be used\\b"), (o) => { o.unusable = true; }],
  [re("You drop any items in (?:that|the) [\\w' ]{0,40}hand immediately\\b"), (o) => { o.drops = true; }],
  [re('(?:Your )?Base Death Save Penalty is increased by \\d{1,2}\\b'), (o) => { o.deathSave = true; }],
  [re(`${MINUS}(\\d{1,2}) to MOVE\\b(?: \\(minimum (\\d)\\))?`), (o, m) => { o.move = { value: -Number(m[1]), min: Number(m[2] ?? 0) }; }],
  [re('You cannot dodge attacks\\b'), (o) => { o.noDodge = true; }],
  [re('You cannot speak\\b'), (o) => { o.mute = true; }],
  [re('Next Turn, you cannot take an Action\\b(?:, but you can still take a Move Action\\b)?'), (o) => { o.noNextAction = true; }],
  [re('Aimed Shots to your head multiply the damage [\\w ]{1,40} by (\\d) instead of \\d\\b'), (o, m) => { o.headMultiplier = Number(m[1]); }],
  [re(`At the end of every Turn where you move ${FAR}, you re-suffer [\\w' ]{1,40} Bonus Damage directly to your Hit Points\\b`), (o, m) => { o.hurtsAfter = Number(m[1]); }],
  [re(`Whenever you move ${FAR} in a Turn, you cannot take a Move Action on your next Turn\\b`), (o, m) => { o.noMoveAfter = Number(m[1]); }],
];

function readPenalties(text: string): { found: InjuryPenalty[]; rest: string } | null {
  const head = PENALTY_RE.exec(text);
  if (!head) return null;
  const value = -Number(head[1]);
  const found: InjuryPenalty[] = [];
  let rest = text.slice(head[0].length);
  for (;;) {
    const m = SCOPE_RE.exec(rest);
    if (!m) return null;
    const on = m[1] ? 'actions' : m[2] ? 'ranged' : m[3] ? 'melee' : { skill: m[4].trim() };
    found.push({ value, on, ...(m[5] ? { involves: (m[5].toLowerCase() === 'that hand' ? 'hand' : m[5].toLowerCase()) as Involves } : {}) });
    rest = rest.slice(m[0].length);
    const and = AND_RE.exec(rest);
    if (!and) return { found, rest };
    rest = rest.slice(and[0].length);
  }
}

/** Null: not understood as a whole, or no text. */
export function readInjuryEffects(text: unknown): InjuryEffects | null {
  if (typeof text !== 'string' || text.length > TEXT_MAX) return null;
  let rest = text.replace(/\s+/g, ' ').trim();
  if (rest === '') return null;
  const out: InjuryEffects = { penalties: [] };
  while (rest !== '') {
    const rule = RULES.find(([r]) => r.test(rest));
    if (rule) {
      const m = rule[0].exec(rest)!;
      rule[1](out, m);
      rest = rest.slice(m[0].length);
    } else {
      const read = readPenalties(rest);
      if (read === null) return null;
      out.penalties.push(...read.found);
      rest = read.rest;
    }
    // The next statement; the full stop in between is missing in some, or has a space before it
    rest = rest.replace(/^ ?\.? ?/, '');
  }
  const wrong = (v: number): boolean => v < -10 || v > -1;
  if (out.penalties.some((p) => wrong(p.value)) || (out.move && wrong(out.move.value))) return null;
  if (out.headMultiplier !== undefined && (out.headMultiplier < 2 || out.headMultiplier > 5)) return null;
  return out;
}

type Record_ = { name?: unknown; effect?: unknown; treated?: unknown; quick_fixed?: unknown; side?: unknown; until?: unknown };

/** The injuries whose effect is active now and readable: a Quick Fix suspends it, a Treatment ends it. */
function inEffect(injuries: readonly Record_[] | undefined): { name: string; effects: InjuryEffects; injury: Record_ }[] {
  // The window reads the stored list as it is: a damaged save gives no effect instead of an error
  return (Array.isArray(injuries) ? injuries as readonly Record_[] : []).filter((i) => typeof i === 'object' && i !== null && injuryEffectActive(i)).flatMap((i) => {
    const effects = readInjuryEffects(i.effect);
    return effects ? [{ name: cleanModifierLabel(i.name) ?? 'Critical Injury', effects, injury: i }] : [];
  });
}

export interface InjuredRoll {
  kind: 'attack' | 'defense' | 'skill_check';
  attackKind?: AttackKind;
  skill?: string;
  /** Exactly what it involves. Left out: nobody said, so both senses for the Skills that go by them, and neither speech nor a hurt hand. */
  involves?: readonly Involves[];
}

function counts(p: InjuryPenalty, roll: InjuredRoll): boolean {
  if (p.involves !== undefined && !(roll.involves ? roll.involves.includes(p.involves) : isSense(p.involves) && typeof p.on === 'object')) return false;
  if (p.on === 'actions') return true;
  if (typeof p.on === 'object') return roll.skill !== undefined && roll.skill.trim().toLowerCase() === p.on.skill.toLowerCase();
  return roll.kind === 'attack' && roll.attackKind !== undefined && usesRange(roll.attackKind) === (p.on === 'ranged');
}

/** What the injuries take off one roll, a term each. Never for Initiative or a Death Save (FAQ p.2). */
export function injuryTerms(injuries: readonly Record_[] | undefined, roll: InjuredRoll): RollModifier[] {
  const terms = inEffect(injuries).flatMap(({ name, effects }) => effects.penalties.filter((p) => counts(p, roll))
    .map((p): RollModifier => ({ source: 'injury', label: name, value: p.value })));
  if (terms.length <= INJURY_TERMS) return terms;
  const [named, others] = [terms.slice(0, INJURY_TERMS - 1), terms.slice(INJURY_TERMS - 1)];
  return [...named, { source: 'injury', label: 'Other injuries', value: Math.max(-10, others.reduce((sum, t) => sum + t.value, 0)) }];
}

/** MOVE after the injuries, each with its own floor; a MOVE below that floor stays. */
export const injuredMove = (move: number, injuries: readonly Record_[] | undefined): number =>
  inEffect(injuries).reduce((v, { effects: { move: m } }) => (m ? Math.max(Math.min(v, m.min), v + m.value) : v), move);

/** What lowers MOVE, for a text. */
export const moveInjuries = (injuries: readonly Record_[] | undefined): string[] => inEffect(injuries).flatMap(({ name, effects: { move } }) => (move ? [`${name} ${move.value}`] : []));

/** What the damage of an Aimed Shot to the head is multiplied by: 2, or more with an injury that says so. */
export const headMultiplier = (injuries: readonly Record_[] | undefined): number => Math.max(2, ...inEffect(injuries).map(({ effects }) => effects.headMultiplier ?? 0));

/** Hands that are hurt, so that Actions with them are harder. One on an arm that holds nothing any more does not count (#533). */
export function hurtHands(injuries: readonly Record_[] | undefined): number {
  const hurt = inEffect(injuries).filter(({ effects }) => effects.penalties.some((p) => p.on === 'actions' && p.involves === 'hand'));
  if (hurt.length === 0) return 0;
  const { sides } = deadArms(inEffect(injuries).map((i) => i.injury));
  return hurt.filter(({ injury }) => !sides.has(injurySide(injury)!)).length;
}

/** #601: the injuries with the legs that are out of order in place of whatever else is wrong with those legs; for dodging and MOVE only. */
export const withLegsOut = <T extends { name?: string; side?: unknown }>(injuries: readonly T[] = [], out: readonly T[] = []): T[] =>
  [...injuries.filter((i) => !(/\bleg\b/i.test(i.name ?? '') && out.some((o) => o.side === i.side))), ...out];

/** #533: "You cannot dodge attacks", neither a shot nor a Melee Attack (the book calls the Evasion against one a dodge too, p.180). */
export const cannotDodge = (injuries: readonly Record_[] | undefined): boolean => inEffect(injuries).some(({ effects }) => effects.noDodge);

/** #533: names of the injuries that hurt again after this distance on foot in a Turn. One of a minute had no Bonus Damage, so none comes back. */
export const hurtByMoving = (injuries: readonly Record_[] | undefined, moved: number): string[] =>
  inEffect(injuries).filter(({ effects, injury }) => !injury.until && effects.hurtsAfter !== undefined && moved > effects.hurtsAfter).map(({ name }) => name);

/** #533: names of the injuries that cost the next Move Action after this distance. */
export const stoppedByMoving = (injuries: readonly Record_[] | undefined, moved: number): string[] =>
  inEffect(injuries).filter(({ effects }) => effects.noMoveAfter !== undefined && moved > effects.noMoveAfter).map(({ name }) => name);

/** #533: what a distance on foot would cost, for whoever has to say how far they went; none: nobody asks. */
export const movingCosts = (injuries: readonly Record_[] | undefined): string[] => inEffect(injuries).flatMap(({ name, effects, injury }) => [
  ...(effects.hurtsAfter !== undefined && !injury.until ? [`${name}: more than ${effects.hurtsAfter} m/yds deals ${CRITICAL_BONUS_DAMAGE} damage at the end of the Turn`] : []),
  ...(effects.noMoveAfter !== undefined ? [`${name}: more than ${effects.noMoveAfter} m/yds costs the next Move Action`] : []),
]);

/** The penalties that only the player or the GM can say apply to a check with this Skill (undefined: none). */
export function openPenalties(injuries: readonly Record_[] | undefined, skill: string | undefined): { involves: Involves; text: string }[] {
  const all = inEffect(injuries).flatMap(({ name, effects }) => effects.penalties
    .filter((p) => p.involves !== undefined && counts(p, { kind: 'skill_check', skill, involves: INVOLVES })).map((p) => ({ involves: p.involves!, text: `${p.value} ${name}` })));
  return INVOLVES.flatMap((involves) => {
    const texts = all.filter((p) => p.involves === involves).map((p) => p.text);
    return texts.length > 0 ? [{ involves, text: texts.join(', ') }] : [];
  });
}

const ONLY_WHEN: Record<Involves, string> = { vision: 'by sight', hearing: 'by hearing', speech: 'that need speech', hand: 'that need the hurt hand' };
const onText = ({ on, involves }: InjuryPenalty): string =>
  `${on === 'actions' ? 'all Actions' : on === 'ranged' ? 'Ranged Attacks' : on === 'melee' ? 'Melee Attacks' : `${on.skill} Checks`}${involves ? ` ${ONLY_WHEN[involves]}` : ''}`;

/** What of an injury the app applies, and what it says besides; null when it cannot be read. */
export function injuryEffectText(injury: Pick<ActiveCriticalInjury, 'effect' | 'death_save_penalty'> & { name?: string; side?: unknown; until?: unknown }): { applied: string[]; rest: string[] } | null {
  const e = readInjuryEffects(injury.effect);
  if (e === null) return null;
  const part = [injurySide(injury), injuryPart(injury.name) ?? 'part'].filter(Boolean).join(' ');
  const costs: [unknown, string][] = [
    [e.gone, `the ${part} is gone`], [e.unusable, `the ${part} cannot be used`], [e.drops, 'what that hand held fell'], [e.noDodge, 'no dodging'], [e.noNextAction, 'the Action of the next Turn is lost'],
    [injury.until ? undefined : e.hurtsAfter, `${CRITICAL_BONUS_DAMAGE} damage at the end of a Turn with more than ${e.hurtsAfter} m/yds on foot`],
    [e.noMoveAfter, `no Move Action after a Turn with more than ${e.noMoveAfter} m/yds on foot`],
  ];
  return {
    applied: [
      ...e.penalties.map((p) => `${p.value} to ${onText(p)}`), ...(e.move ? [`${e.move.value} to MOVE${e.move.min > 0 ? ` (at least ${e.move.min})` : ''}`] : []),
      ...(e.headMultiplier !== undefined ? [`Aimed Shots at the head x${e.headMultiplier}`] : []), ...(injury.death_save_penalty ? [`Death Saves +${injury.death_save_penalty}`] : []),
      ...costs.filter(([said]) => said !== undefined).map(([, text]) => text),
    ],
    rest: e.mute ? ['no speech'] : [],
  };
}

/** `involves` of a request: undefined without one, null when it is wrong. */
export function readInvolves(value: unknown): Involves[] | undefined | null {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > INVOLVES.length || new Set(value).size !== value.length) return null;
  return value.every((v): v is Involves => (INVOLVES as readonly unknown[]).includes(v)) ? value : null;
}
