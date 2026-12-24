/**
 * What a program does while it runs (#564, Core PDF p.204, p.369-370), read from the catalog row's own effect text at
 * use time. Wording this cannot read means no effect, never a guess (#252). Pure: server and UI share it.
 */
import type { RollModifier } from '../dice/modifiers.js';
import type { ActiveProgram } from '../types/netrun.js';
import type { NetrunnerProgram } from '../types/gamedata.js';
import { MODIFIER_LIMITS, cleanModifierLabel } from '../dice/modifiers.js';
import { programNameKey } from '../types/gamedata.js';
import { NETRUN_ERRORS, attackerReady } from './rules.js';

export const INTERFACE_ABILITIES = ['backdoor', 'cloak', 'control', 'eye-dee', 'pathfinder', 'virus', 'zap'] as const;
export type InterfaceAbility = (typeof INTERFACE_ABILITIES)[number];
export type BoostTarget = InterfaceAbility | 'speed';

export interface ProgramEffect {
  boost?: { target: BoostTarget; value: number };
  /** Lowers every brain damage by this much. */
  brainArmor?: number;
  oncePerRun: boolean;
}

export type ProgramLookup = (name: string) => NetrunnerProgram | undefined | null;

const TEXT_MAX = 2000;
const [, VALUE_MAX] = MODIFIER_LIMITS.value;
const BOOST_RE = /\bincreases?\b[^.]{0,40}\b(?:(backdoor|cloak|control|eye-dee|pathfinder|virus|zap) checks?|(speed))\b[^.]{0,40}\bby \+?(\d{1,2})\b/i;
const ARMOR_RE = /\blowers?\b[^.]{0,20}\ball brain damage\b[^.]{0,60}\bby (\d{1,2})\b/i;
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

/**
 * Why own Black ICE cannot be activated now, or null (#578, Core PDF p.206). Outside combat it lies in wait; in combat it needs an
 * enemy to go after, and Anti-Personnel Black ICE has none until the NET holds enemy Netrunners (#579).
 */
export function ownIceProblem(row: NetrunnerProgram | undefined | null, hasTarget: boolean, fighting: boolean): string | null {
  if (!hasTarget && !fighting) return null;
  if (iceClass(row) === 'anti-personnel') return NETRUN_ERRORS.ICE_PERSONNEL;
  return hasTarget ? null : NETRUN_ERRORS.ICE_NEEDS_TARGET;
}

/**
 * Why a copy cannot attack Black ICE now, or null (Core PDF p.202, p.204). Its class, ATK and dice come from the
 * catalog; a gap there is a refusal, never a made-up number (#252). Own Black ICE is not an Attacker (#578).
 */
export function iceAttackProblem(p: ActiveProgram, lookup: ProgramLookup): string | null {
  const row = lookup(p.name);
  if (p.type !== 'attacker' || (row && row.type !== 'attacker')) return NETRUN_ERRORS.NOT_ATTACKER;
  if (!attackerReady(p)) return NETRUN_ERRORS.NO_ATTACKER;
  if (/\banti-personnel\b/i.test(row?.class ?? '')) return NETRUN_ERRORS.ANTI_PERSONNEL;
  return Number.isInteger(row?.stats?.atk) && attackDice(row, true) ? null : NETRUN_ERRORS.ATTACK_UNKNOWN;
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

/** The one Interface Ability a text names, or undefined when it names none or several. */
export function abilityIn(text: string): InterfaceAbility | undefined {
  const words = new Set(text.slice(0, TEXT_MAX).toLowerCase().split(/[^a-z-]+/));
  const named = INTERFACE_ABILITIES.filter((a) => words.has(a));
  return named.length === 1 ? named[0] : undefined;
}
