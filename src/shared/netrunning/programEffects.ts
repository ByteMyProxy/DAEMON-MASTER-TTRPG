/**
 * What a program does while it runs (#564, Core PDF p.204, p.369-370), read from the catalog row's own effect text at
 * use time. Wording this cannot read means no effect, never a guess (#252). Pure: server and UI share it.
 */
import type { RollModifier } from '../dice/modifiers.js';
import type { ActiveProgram } from '../types/netrun.js';
import type { NetrunnerProgram } from '../types/gamedata.js';
import { MODIFIER_LIMITS, cleanModifierLabel } from '../dice/modifiers.js';
import { programNameKey } from '../types/gamedata.js';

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
