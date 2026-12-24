/**
 * What a program does while it runs (#564, Core PDF p.204, p.369-370), read from the catalog row's own effect text at
 * use time. Wording this cannot read means no effect, never a guess (#252). Pure: server and UI share it.
 */
import type { RollModifier } from '../dice/modifiers.js';
import type { ActiveProgram, EnemyRunner } from '../types/netrun.js';
import { TIMED_STATS, type TimedStat } from '../combat/timedPenalties.js';
import type { NetrunnerProgram } from '../types/gamedata.js';
import { MODIFIER_LIMITS, cleanModifierLabel } from '../dice/modifiers.js';
import { programNameKey } from '../types/gamedata.js';
import { NETRUN_ERRORS, attackerReady, isRunner, type Foe } from './rules.js';

export const INTERFACE_ABILITIES = ['backdoor', 'cloak', 'control', 'eye-dee', 'pathfinder', 'virus', 'zap'] as const;
export type InterfaceAbility = (typeof INTERFACE_ABILITIES)[number];
export type BoostTarget = InterfaceAbility | 'speed';

export interface ProgramEffect {
  boost?: { target: BoostTarget; value: number };
  /** Lowers every brain damage by this much. */
  brainArmor?: number;
  /** While it runs, Attackers (never Black ICE) run against its owner have ATK 0. */
  flak?: true;
  /** Stops the brain damage of the first Attacker that would deal some, then Derezzes itself. */
  shield?: true;
  oncePerRun: boolean;
}

export type ProgramLookup = (name: string) => NetrunnerProgram | undefined | null;

const TEXT_MAX = 2000;
const [, VALUE_MAX] = MODIFIER_LIMITS.value;
const BOOST_RE = /\bincreases?\b[^.]{0,40}\b(?:(backdoor|cloak|control|eye-dee|pathfinder|virus|zap) checks?|(speed))\b[^.]{0,40}\bby \+?(\d{1,2})\b/i;
const ARMOR_RE = /\blowers?\b[^.]{0,20}\ball brain damage\b[^.]{0,60}\bby (\d{1,2})\b/i;
const FLAK_RE = /\breduces?\b[^.]{0,20}\bATK\b[^.]{0,20}\bnon-black ice attacker programs?\b[^.]{0,40}\bto 0\b/i;
const SHIELD_RE = /\bstops?\b[^.]{0,20}\bfirst\b[^.]{0,20}\bnon-black ice program effect\b[^.]{0,20}\bbrain damage\b/i;
const ONCE_RE = /\bonce per netrun\b/i;

export function readProgramEffect(row: NetrunnerProgram | undefined | null): ProgramEffect {
  // #258 example rows carry placeholder text, not rulebook data
  if (!row || row.source === 'template') return { oncePerRun: false };
  const text = typeof row.effect === 'string' ? row.effect.slice(0, TEXT_MAX) : '';
  const notes = typeof row.notes === 'string' ? row.notes.slice(0, TEXT_MAX) : '';
  const out: ProgramEffect = { oncePerRun: ONCE_RE.test(text) || ONCE_RE.test(notes) };
  const boost = row.type === 'booster' ? BOOST_RE.exec(text) : null;
  if (boost) {
    const value = Number(boost[3]);
    if (value >= 1 && value <= VALUE_MAX) out.boost = { target: (boost[1] ?? boost[2]).toLowerCase() as BoostTarget, value };
  }
  const armor = row.type === 'defender' ? ARMOR_RE.exec(text) : null;
  if (armor && Number(armor[1]) > 0) out.brainArmor = Number(armor[1]);
  if (row.type === 'defender' && FLAK_RE.test(text)) out.flak = true;
  if (row.type === 'defender' && SHIELD_RE.test(text)) out.shield = true;
  return out;
}

export interface DamageDice { count: number; sides: 6 | 10 }

const DUAL_RE = /\b(\d{1,2})d(6|10) (?:REZ|damage) to an? (non-)?black ice\b[^.]{0,40}\bor (\d{1,2})d(6|10)\b/i;
const SINGLE_RE = /\b(\d{1,2})d(6|10) (?:REZ|damage) to an? program\b/i;

/** The dice an Attacker rolls against a program (Core PDF p.369), or null when its text does not say. */
export function attackDice(row: NetrunnerProgram | undefined | null, vsBlackIce: boolean): DamageDice | null {
  if (!row || row.source === 'template' || typeof row.effect !== 'string') return null;
  const text = row.effect.slice(0, TEXT_MAX);
  const dual = DUAL_RE.exec(text);
  const single = dual ? null : SINGLE_RE.exec(text);
  const [count, sides] = dual ? ((dual[3] === undefined) === vsBlackIce ? [dual[1], dual[2]] : [dual[4], dual[5]]) : [single?.[1], single?.[2]];
  return Number(count) > 0 ? { count: Number(count), sides: Number(sides) as 6 | 10 } : null;
}

/** What an Anti-Personnel Attacker does to a Netrunner (Core PDF p.369), each part only when its text says so. */
export interface PersonnelEffect {
  brain?: DamageDice;
  /** HP a burning cyberdeck costs at the end of each Turn. */
  fire?: number;
  /** NET Actions the next Turn is short of. */
  netActions?: number;
  /** For how many Rounds there is no deeper floor and no safe Jack Out. */
  lock?: DamageDice;
  /** Each lowered by 1d6 for an hour. */
  lowers?: TimedStat[];
  destroysProgram?: true;
  ejects?: true;
}

const BRAIN_RE = /\b(\d{1,2})d(6|10) damage direct to (?:an?|the) [^.]{0,30}\bbrain\b/i;
const FIRE_RE = /\bcatch(?:es)? fire\b/i;
const BURN_RE = /\btakes? (\d{1,2}) damage to their HP\b[^.]{0,30}\bend their turn\b/i;
const FEWER_RE = /\blowers\b[^.]{0,40}\bNET Actions\b[^.]{0,60}\bnext turn by (\d)\b/i;
const HOLD_RE = /\bcannot progress deeper\b[^.]{0,80}\bfor (\d)d(6|10) rounds\b/i;
const LOWER_RE = /\b([A-Z]{3,4}(?:,? (?:and )?[A-Z]{3,4}){0,3}) (?:is|are) (?:each )?lowered by 1d6 for the next hour\b/;
const WIPE_RE = /\bdestroys a single non-black ice program installed\b/i;
const EJECT_RE = /\bforcibly and unsafely jacked out\b/i;

/** Null: not an Anti-Personnel Attacker, or a text this cannot read (#252). */
export function readPersonnelEffect(row: NetrunnerProgram | undefined | null): PersonnelEffect | null {
  if (!row || row.source === 'template' || row.type !== 'attacker' || !/\banti-personnel\b/i.test(row.class ?? '') || typeof row.effect !== 'string') return null;
  const text = row.effect.slice(0, TEXT_MAX);
  const dice = (count: string | undefined, sides: string | undefined): DamageDice | undefined =>
    Number(count) > 0 ? { count: Number(count), sides: Number(sides) as 6 | 10 } : undefined;
  const brain = BRAIN_RE.exec(text);
  const hold = HOLD_RE.exec(text);
  const burn = FIRE_RE.test(text) ? BURN_RE.exec(text) : null;
  const fewer = FEWER_RE.exec(text);
  const named = LOWER_RE.exec(text)?.[1].split(/[^A-Z]+/) ?? [];
  const lowers = TIMED_STATS.filter((s) => named.includes(s));
  const effect: PersonnelEffect = Object.fromEntries(Object.entries({
    brain: brain ? dice(brain[1], brain[2]) : undefined,
    fire: Number(burn?.[1]) || undefined,
    netActions: Number(fewer?.[1]) || undefined,
    lock: hold ? dice(hold[1], hold[2]) : undefined,
    lowers: lowers.length > 0 ? lowers : undefined,
    destroysProgram: WIPE_RE.test(text) || undefined,
    ejects: EJECT_RE.test(text) || undefined,
  }).filter(([, v]) => v !== undefined));
  return Object.keys(effect).length > 0 ? effect : null;
}

/** An Attacker the app can run for an enemy Netrunner: an ATK, and an effect on a Netrunner or dice against programs. */
export function attackerReadable(row: NetrunnerProgram | undefined | null): boolean {
  if (row?.type !== 'attacker' || !Number.isInteger(row.stats?.atk)) return false;
  return /\banti-personnel\b/i.test(row.class ?? '') ? readPersonnelEffect(row) !== null : attackDice(row, false) !== null;
}

export type IceClass = 'anti-personnel' | 'anti-program';

/** Whom a Black ICE hunts, from its catalog row (Core PDF p.206); null when the row or its class cannot be read. */
export function iceClass(row: NetrunnerProgram | undefined | null): IceClass | null {
  const found = row && row.source !== 'template' ? /\banti-(?:personnel|program)\b/i.exec(row.class ?? '') : null;
  return found ? found[0].toLowerCase() as IceClass : null;
}

/** A Black ICE row the app can play: a class, and dice when it hunts programs. */
export function iceReadable(row: NetrunnerProgram | undefined | null): boolean {
  const kind = iceClass(row);
  return kind === 'anti-personnel' || (kind === 'anti-program' && attackDice(row, false) !== null);
}

/** Whom own Black ICE can be sent at (Core PDF p.206, FAQ p.9): Anti-Personnel only at a Netrunner, Anti-Program at anybody. */
export const iceHunts = (row: NetrunnerProgram | undefined | null, foe: Foe): boolean => iceClass(row) !== 'anti-personnel' || isRunner(foe);

/**
 * Why own Black ICE cannot be activated now, or null (#578, Core PDF p.206). Outside combat it lies in wait; in combat (`fighting`,
 * any enemy in reach included) it needs an enemy it hunts.
 */
export function ownIceProblem(row: NetrunnerProgram | undefined | null, hasPrey: boolean, fighting: boolean): string | null {
  if (hasPrey || !fighting) return null;
  return iceClass(row) === 'anti-personnel' ? NETRUN_ERRORS.ICE_PERSONNEL : NETRUN_ERRORS.ICE_NEEDS_TARGET;
}

/** The installed programs a Poison Flatline picks from: running or not, never Black ICE (Core PDF p.369). */
export const wipeable = (programs: readonly ActiveProgram[]): ActiveProgram[] => programs.filter((p) => p.type !== 'black_ice' && p.status !== 'destroyed');

/** An Anti-Personnel Attacker that would do nothing at all to the owner of these programs. */
export const nothingToWipe = (effect: PersonnelEffect, programs: readonly ActiveProgram[]): boolean =>
  Object.keys(effect).join() === 'destroysProgram' && wipeable(programs).length === 0;

/** The program of an enemy Netrunner that an Attacker hits: the first one running whose DEF is known. */
export const programOf = (runner: EnemyRunner, lookup: ProgramLookup): ActiveProgram | undefined =>
  runner.programs.find((p) => p.status === 'rezzed' && Number.isInteger(lookup(p.name)?.stats?.def));

/**
 * Why a copy cannot attack now, or null (Core PDF p.202, p.204): Black ICE, or the enemy Netrunner `runner`: a program of theirs,
 * or with an Anti-Personnel Attacker themselves (#580).
 * Its class, ATK and dice come from the catalog; a gap there is a refusal, never a made-up number (#252). Own Black ICE is not
 * an Attacker (#578).
 */
export function iceAttackProblem(p: ActiveProgram, lookup: ProgramLookup, runner?: EnemyRunner): string | null {
  const row = lookup(p.name);
  if (p.type !== 'attacker' || (row && row.type !== 'attacker')) return NETRUN_ERRORS.NOT_ATTACKER;
  if (!attackerReady(p)) return NETRUN_ERRORS.NO_ATTACKER;
  if (/\banti-personnel\b/i.test(row?.class ?? '')) {
    if (!runner) return NETRUN_ERRORS.ANTI_PERSONNEL;
    if (!attackerReadable(row)) return NETRUN_ERRORS.ATTACK_UNKNOWN;
    return nothingToWipe(readPersonnelEffect(row)!, runner.programs) ? NETRUN_ERRORS.RUNNER_NO_WIPE : null;
  }
  if (runner && !programOf(runner, lookup)) return NETRUN_ERRORS.RUNNER_NO_PROGRAM;
  return Number.isInteger(row?.stats?.atk) && attackDice(row, !runner) ? null : NETRUN_ERRORS.ATTACK_UNKNOWN;
}

const rezzed = (programs: readonly ActiveProgram[] | undefined): ActiveProgram[] => (programs ?? []).filter((p) => p.status === 'rezzed');

/** The Rezzed Boosters on one check: a named term per program, its copies added up (they stack, Core PDF p.202). */
export function boosterTerms(programs: readonly ActiveProgram[] | undefined, target: BoostTarget, lookup: ProgramLookup): RollModifier[] {
  const terms = new Map<string, RollModifier & { copies: number }>();
  for (const p of rezzed(programs)) {
    const boost = readProgramEffect(lookup(p.name)).boost;
    if (boost?.target !== target) continue;
    const key = programNameKey(p.name);
    const term = terms.get(key) ?? { source: 'program' as const, label: p.name, value: 0, copies: 0 };
    terms.set(key, { ...term, value: term.value + boost.value, copies: term.copies + 1 });
  }
  // One term holds at most 10, so a bigger stack is split, never cut
  return [...terms.values()].flatMap(({ copies, label, value, source }) =>
    Array.from({ length: Math.ceil(value / VALUE_MAX) }, (_, i) => ({
      source, label: cleanModifierLabel(copies > 1 ? `${label} x${copies}` : label) ?? 'Program', value: Math.min(VALUE_MAX, value - i * VALUE_MAX),
    })));
}

/** The running program that lowers brain damage, if any. Only one copy runs at a time; the best one counts. */
export function brainArmor(programs: readonly ActiveProgram[], lookup: ProgramLookup): { name: string; value: number } | null {
  let best: { name: string; value: number } | null = null;
  for (const p of rezzed(programs)) {
    const value = readProgramEffect(lookup(p.name)).brainArmor;
    if (value !== undefined && value > (best?.value ?? 0)) best = { name: p.name, value };
  }
  return best;
}

/** The running program that protects its owner this way, if any. */
export const defenderThat = (programs: readonly ActiveProgram[], does: 'flak' | 'shield', lookup: ProgramLookup): ActiveProgram | undefined =>
  rezzed(programs).find((p) => readProgramEffect(lookup(p.name))[does]);

/** The one Interface Ability a text names, or undefined when it names none or several. */
export function abilityIn(text: string): InterfaceAbility | undefined {
  const words = new Set(text.slice(0, TEXT_MAX).toLowerCase().split(/[^a-z-]+/));
  const named = INTERFACE_ABILITIES.filter((a) => words.has(a));
  return named.length === 1 ? named[0] : undefined;
}
