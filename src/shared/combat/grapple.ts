/**
 * Grab, Grapple, Choke, Throw and Human Shield (#526, Core Rulebook PDF p.128-129, p.168-170, p.177-178, p.183-185, FAQ p.4). Pure, shared by
 * server and renderer. A combatant is in one Grapple at a time, as its attacker or its defender.
 */
import { readDriving, readOnTop, wheelHands, type Driving, type OnTop } from './driving.js';
import type { GrappleView, ShieldView } from '../types/combat.js';
import type { AttackKind } from './rules.js';
import { usesRange } from './rules.js';
import { handsFree } from './closeCombat.js';
import { MOVED_MAX } from './injuredParts.js';
import { DISABLES_MAX, FIRE_MAX, SLEEP_MAX } from './ammoEffects.js';
import { readDrugged, type Drugged } from './doses.js';
import { readActiveDrugs, type ActiveDrug } from '../rules/streetDrugs.js';
import { cleanDice, type Dice } from './hazards.js';
import { asObject, ownValue, parseJsonObject } from '../utils/rawObject.js';
import { readStasis, type Stasis } from './stasis.js';
import { readVehicleMark, type VehicleMark } from './vehicleTarget.js';
import { isWindow } from '../data/vehicleWindows.js';

/** What the winner of a Grab gets. */
export const GRAB_GOALS = ['hold', 'take', 'break'] as const;
export type GrabGoal = (typeof GRAB_GOALS)[number];

/** What somebody does without a roll. `release` alone costs no Action. */
export const GRAPPLE_ACTS = ['choke', 'throw', 'human_shield', 'release', 'drop_body'] as const;
export type GrappleAct = (typeof GRAPPLE_ACTS)[number];

/** The penalty to every Action of both sides (p.178). */
export const GRAPPLE_PENALTY = -2;
/** Successive Rounds of Choking after which the target is out whatever its HP (p.178). */
export const KNOCKOUT_CHOKES = 3;

export const GRAPPLE_ERRORS = {
  /** 400s */
  GOAL: 'goal must be hold, take or break',
  ITEM: 'item names what to take, and only that',
  ACT: 'act must be choke, throw, human_shield, release or drop_body',
  NO_ROLL: 'Nothing is rolled for this, so it takes no modifiers',
  CONDITION: 'prone, unconscious, asleep, machine or mounted must be true or false, outage false',
  CONTRADICTION: 'unconscious and asleep do not go together: send one of them',
  WAKE: 'target_id names who is woken',
  /** 409s */
  SELF: 'Nobody grabs themselves',
  DEFENSE: 'Neither a Defense nor a vehicle grabs or is grabbed',
  NO_HAND: 'A Grab needs a free hand',
  BUSY: 'One of the two is already in a Grapple: it has to be broken or let go first',
  NOTHING_TO_BREAK: 'The target holds nobody',
  NOT_IN_HAND: 'The target does not hold that in hand',
  NOT_ATTACKER: 'Only the attacker in a Grapple can do that',
  NO_BODY: 'The BODY of the combatant is not known',
  SHIELD: 'There is already a shield in hand',
  NO_CORPSE: 'There is no body in hand',
  TWO_HANDED: 'Nobody in a Grapple can use a weapon that needs two hands',
  UNCONSCIOUS: 'This combatant is Unconscious',
  NOT_PRONE: 'This combatant is not Prone',
  /** #600 */
  NOT_ASLEEP: 'They are not asleep: nobody can wake them',
  WAKE_SELF: 'It takes somebody else to wake them',
  NO_WAKE: 'Neither somebody defeated nor a Defense wakes anybody or is woken',
  MACHINE: 'Only an NPC can be a machine, and a Defense is one already',
  NOT_BURNING: 'This combatant is not on fire',
  NO_CREW: 'A Defense or a vehicle does not put out its own fire',
  HELD: 'Somebody else holds this now: it takes a Grab to get it back',
  /** A Human Shield in the way */
  MELEE: 'A Human Shield does not stop a Melee Attack',
  HEAD: 'A Human Shield does not stop an Aimed Shot at the head',
  OWN_SHOT: 'Nobody hides behind themselves',
  NO_DODGE: 'A Human Shield cannot dodge a Ranged Attack',
} as const;

/** One Grapple as stored: rows of the encounter it is stored with. `human_shield`: the defender is equipped as one; the BODY they leave behind. */
export interface StoredGrapple { attacker: string; defender: string; chokes?: { count: number; round: number }; human_shield?: number }

/** #601 (Core PDF p.346): pieces of cyberware or electronics a failed check still puts out of order. `until`: the last Round of their minute, 0 as long as nobody counts Rounds. */
export interface Outage { pieces: number; until: number }
/** Failed checks somebody can have at once. Invented; the oldest one goes first. */
export const OUTAGES_MAX = 10;
export const openOutages = ({ outage = [] }: StoredConditions, round: number | null): Outage[] => outage.filter((o) => o.until === 0 || round === null || round <= o.until);

/** What else is the matter with a combatant. `unconscious`: the Round it ends with, 0 as long as nobody counts Rounds. `corpse`: held as a shield. `burning`: what a fire does each Turn (#773). `save_due`: the Round of a Turn that begins with a Death Save (#531). */
export interface StoredConditions { /** #590: this row is a vehicle. */ vehicle?: VehicleMark; /** #590: the row of the vehicle they are in. */ aboard?: string; /** #591: on top of it. */ outside?: true; /** #593: their seat, and so their window; with `aboard`. */ seat?: number; /** #589: the vehicle they drive, and their place on top of the queue. */ driving?: Driving; on_top?: OnTop; /** #540: of the character too, copied from the world state. */ stasis?: Stasis; /** #539: of an NPC. */ drugged?: Drugged[]; /** #611: likewise; their hours are not counted. */ street_drugs?: ActiveDrug[]; /** #533: the Round in which a Critical Injury costs the Action, and the Move Action. */ no_action?: number; /** The Action of the Round after it too. */ no_action_next?: true; no_move?: number; /** #533: m/yds on foot in their Turn of this Round. */ moved?: { m: number; round: number }; prone?: true; dead?: true; save_due?: number; /** The Round in which one was rolled. */ saved_in?: number; burning?: number; /** #537: HP each Turn while they stay in a hot zone. */ hot_zone?: number; /** #537: the last Round their breath lasts; in space without air, what each Turn takes from their STATs. */ breath?: { until: number; vacuum?: Dice }; /** #537: at a source of electricity; `skip`: not at the end of the Turn it began in. */ electric?: Dice & { skip?: true }; unconscious?: number; /** #600: they sleep (so many minutes, as `unconscious` counts them): damage or a touch wakes them. */ asleep?: number; /** #600 (FAQ p.10): an NPC with nothing of flesh, on the table's word. */ machine?: true; /** #602, on the table's word: they fire from a mount. */ mounted?: true; /** #601 */ outage?: Outage[]; corpse?: { of: string; current: number; max: number } }

const intIn = (o: object | null, key: string, lo: number, hi: number): number | undefined => {
  const v = ownValue(o, key);
  return typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : undefined;
};
const idOf = (o: object | null, key: string): string | undefined => {
  const v = ownValue(o, key);
  return typeof v === 'string' && v !== '' && v.length <= 100 ? v : undefined;
};
const ROUND_MAX = Number.MAX_SAFE_INTEGER;
/** A BODY as a shield's HP: the bounds of a combatant's STAT. */
const BODY = [1, 20] as const;

/** The stored Grapples; an entry that cannot be read, or names somebody twice, is left out. */
export function readGrapples(json: unknown): StoredGrapple[] {
  if (typeof json !== 'string') return [];
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { return []; }
  if (!Array.isArray(raw)) return [];
  const out: StoredGrapple[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const o = asObject(entry);
    const [attacker, defender] = [idOf(o, 'attacker'), idOf(o, 'defender')];
    if (!attacker || !defender || attacker === defender || seen.has(attacker) || seen.has(defender)) continue;
    seen.add(attacker).add(defender);
    const c = asObject(ownValue(o, 'chokes'));
    const [count, round] = [intIn(c, 'count', 1, KNOCKOUT_CHOKES), intIn(c, 'round', 1, ROUND_MAX)];
    const body = intIn(o, 'human_shield', ...BODY);
    out.push({ attacker, defender, ...(count && round ? { chokes: { count, round } } : {}), ...(body ? { human_shield: body } : {}) });
  }
  return out;
}

/** #533: whether an injury costs the Action of this Round. */
export const losesAction = ({ no_action: at, no_action_next: next }: StoredConditions, round: number | null): boolean =>
  round !== null && at !== undefined && (at === round || (next === true && at + 1 === round));

export function readConditions(json: unknown): StoredConditions {
  const o = parseJsonObject(json);
  const c = asObject(ownValue(o, 'corpse'));
  const unconscious = intIn(o, 'unconscious', 0, ROUND_MAX);
  const asleep = intIn(o, 'asleep', 1, SLEEP_MAX);
  const [of, max] = [idOf(c, 'of'), intIn(c, 'max', ...BODY)];
  const current = max === undefined ? undefined : intIn(c, 'current', 0, max);
  const burning = intIn(o, 'burning', 1, FIRE_MAX);
  const hotZone = intIn(o, 'hot_zone', 1, FIRE_MAX);
  const air = asObject(ownValue(o, 'breath'));
  const [until, vacuum] = [intIn(air, 'until', 0, ROUND_MAX), cleanDice(ownValue(air, 'vacuum'))];
  const electric = cleanDice(ownValue(o, 'electric'));
  const saveDue = intIn(o, 'save_due', 1, ROUND_MAX);
  const savedIn = intIn(o, 'saved_in', 1, ROUND_MAX);
  const drugged = readDrugged(ownValue(o, 'drugged'));
  const street = readActiveDrugs(ownValue(o, 'street_drugs'));
  const stasis = readStasis(ownValue(o, 'stasis'));
  const [driving, onTop] = [readDriving(ownValue(o, 'driving')), readOnTop(ownValue(o, 'on_top'))];
  const [vehicle, aboard] = [readVehicleMark(ownValue(o, 'vehicle')), idOf(o, 'aboard')];
  const [noAction, noMove] = [intIn(o, 'no_action', 1, ROUND_MAX), intIn(o, 'no_move', 1, ROUND_MAX)];
  const walk = asObject(ownValue(o, 'moved'));
  const emp = ownValue(o, 'outage');
  const outage = (Array.isArray(emp) ? emp : []).slice(0, OUTAGES_MAX).flatMap((e): Outage[] => {
    const [pieces, last] = [intIn(asObject(e), 'pieces', 1, DISABLES_MAX), intIn(asObject(e), 'until', 0, ROUND_MAX)];
    return pieces === undefined || last === undefined ? [] : [{ pieces, until: last }];
  });
  const [m, round] = [intIn(walk, 'm', 1, MOVED_MAX), intIn(walk, 'round', 1, ROUND_MAX)];
  return {
    ...(burning === undefined ? {} : { burning }), ...(noAction === undefined ? {} : { no_action: noAction, ...(ownValue(o, 'no_action_next') === true ? { no_action_next: true as const } : {}) }), ...(noMove === undefined ? {} : { no_move: noMove }),
    ...(hotZone === undefined ? {} : { hot_zone: hotZone }), ...(until === undefined ? {} : { breath: { until, ...(vacuum ? { vacuum } : {}) } }),
    ...(electric ? { electric: { ...electric, ...(ownValue(asObject(ownValue(o, 'electric')), 'skip') === true ? { skip: true as const } : {}) } } : {}),
    ...(m === undefined || round === undefined ? {} : { moved: { m, round } }),
    ...(vehicle ? { vehicle } : {}), ...(aboard ? { aboard, ...(ownValue(o, 'outside') === true ? { outside: true as const } : {}), ...(isWindow(ownValue(o, 'seat')) ? { seat: ownValue(o, 'seat') as number } : {}) } : {}),
    ...(driving ? { driving } : {}), ...(onTop ? { on_top: onTop } : {}),
    ...(drugged.length > 0 ? { drugged } : {}), ...(street.length > 0 ? { street_drugs: street } : {}), ...(stasis ? { stasis } : {}),
    ...(ownValue(o, 'prone') === true ? { prone: true as const } : {}),
    ...(ownValue(o, 'dead') === true ? { dead: true as const } : {}),
    ...(saveDue === undefined ? {} : { save_due: saveDue }), ...(savedIn === undefined ? {} : { saved_in: savedIn }),
    ...(unconscious === undefined ? {} : { unconscious, ...(asleep === undefined ? {} : { asleep }) }),
    ...(ownValue(o, 'machine') === true ? { machine: true as const } : {}), ...(ownValue(o, 'mounted') === true ? { mounted: true as const } : {}), ...(outage.length > 0 ? { outage } : {}),
    ...(of && max !== undefined && current !== undefined ? { corpse: { of, current, max } } : {}),
  };
}

/** Whether somebody is out in this Round: the last one is the one stored. */
export const isOut = (c: StoredConditions, round: number | null): boolean =>
  c.unconscious !== undefined && (c.unconscious === 0 || round === null || round <= c.unconscious);

/** The side of a Grapple somebody is on, or null. */
export function grappleOf(grapples: readonly StoredGrapple[], id: string): GrappleView | null {
  const g = grapples.find((x) => x.attacker === id || x.defender === id);
  if (!g) return null;
  const attacker = g.attacker === id;
  return { role: attacker ? 'attacker' : 'defender', other: attacker ? g.defender : g.attacker, chokes: g.chokes?.count ?? 0, human_shield: g.human_shield !== undefined };
}

/** The person or body somebody holds in front of them; null: neither. */
export function heldBody(grapples: readonly StoredGrapple[], conditions: StoredConditions, id: string): ShieldView | null {
  const g = grapples.find((x) => x.attacker === id && x.human_shield !== undefined);
  if (g) return { name: 'Human Shield', current: 0, max: 0, in_hand: true, kind: 'human', of: g.defender };
  const c = conditions.corpse;
  return c ? { name: 'Corpse shield', current: c.current, max: c.max, in_hand: true, kind: 'corpse', of: c.of } : null;
}

/** What of somebody's hands a Grapple, a body or a wheel (#589) takes: one for each. */
export const handsBusy = (view: { grapple: GrappleView | null; shield: ShieldView | null; driving?: Driving | null }): number =>
  (view.grapple?.role === 'attacker' ? 1 : 0) + (view.shield?.kind === 'corpse' ? 1 : 0) + wheelHands(view.driving);

/** Hands an NPC has free; what they hold is known only for a shield, a Grapple and a body. A weapon does not count: it can be let go at any time (p.127). */
export const npcHands = (view: { grapple: GrappleView | null; shield: ShieldView | null; driving?: Driving | null; critical_injuries: Parameters<typeof handsFree>[2] }): number =>
  handsFree([], view.shield !== null && !view.shield.kind && view.shield.in_hand, view.critical_injuries) - handsBusy(view);

/** Held in front of somebody: no dodging a Ranged Attack (p.185). */
export const isHumanShield = (view: { grapple: GrappleView | null }): boolean => view.grapple?.role === 'defender' && view.grapple.human_shield;

/** The count after a Choke in this Round: one in the Round before goes on, any other starts over. */
export function nextChoke(before: StoredGrapple['chokes'], round: number): { count: number; round: number } {
  if (before?.round === round) return before;
  return { count: before?.round === round - 1 ? Math.min(KNOCKOUT_CHOKES, before.count + 1) : 1, round };
}

/** Whether a Choke leaves this target at 1 HP and out: it had more than 1 and would go below 0. */
export const chokeSpares = (hp: number, body: number): boolean => hp > 1 && hp - body < 0;

/** Why what somebody holds in front of them cannot be put in the way of this attack; null: it can. A person is no shield like any other (p.185). */
export function shieldProblem(shield: ShieldView, attack: { kind: AttackKind; head?: boolean; attackerId: string }): string | null {
  if (shield.kind !== 'human') return null;
  if (!usesRange(attack.kind)) return GRAPPLE_ERRORS.MELEE;
  if (attack.head) return GRAPPLE_ERRORS.HEAD;
  return shield.of === attack.attackerId ? GRAPPLE_ERRORS.OWN_SHOT : null;
}
