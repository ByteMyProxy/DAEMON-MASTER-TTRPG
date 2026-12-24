/**
 * STATs lowered for an hour (#570, Core Rulebook PDF p.208, p.372): what a Liche or a Scorpion does to the character.
 * Kept on the world-state character (`timed_penalties`), so it outlives the run, the Black ICE and a restart. It ends
 * when an hour passes (`CombatService.hoursPass`). Pure; a stored list is untrusted.
 */
import { asObject, ownValue } from '../utils/rawObject.js';
import { stripInvisible } from '../utils/displayText.js';

export const TIMED_STATS = ['INT', 'REF', 'DEX', 'MOVE'] as const;
export type TimedStat = (typeof TIMED_STATS)[number];

export interface TimedPenalty {
  stat: TimedStat;
  /** What one 1d6 took: 1-6. */
  value: number;
  /** `<architecture>/<ice id>`: the same Black ICE never counts twice on one STAT. */
  source: string;
  /** The Black ICE's name, for display. */
  label: string;
}

export const MAX_TIMED_PENALTIES = 40;
/** A run's architecture name may be 200 long. */
const SOURCE_MAX = 300;
const LABEL_MAX = 100;

const isStat = (v: unknown): v is TimedStat => TIMED_STATS.some((s) => s === v);

/** The clean list; anything malformed is left out. */
export function readTimedPenalties(raw: unknown): TimedPenalty[] {
  if (!Array.isArray(raw)) return [];
  const out: TimedPenalty[] = [];
  for (const entry of raw.slice(0, MAX_TIMED_PENALTIES)) {
    const o = asObject(entry);
    if (!o) continue;
    const [stat, value, source, label] = ['stat', 'value', 'source', 'label'].map((k) => ownValue(o, k));
    if (!isStat(stat) || typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 6) continue;
    if (typeof source !== 'string' || source.length > SOURCE_MAX) continue;
    out.push({ stat, value, source, label: (typeof label === 'string' ? stripInvisible(label).trim().slice(0, LABEL_MAX) : '') || 'Black ICE' });
  }
  return out;
}

/** The list with a new hit: the higher value per STAT and source; when it is full, the highest values stay. */
export function addTimedPenalties(raw: unknown, added: readonly TimedPenalty[]): TimedPenalty[] {
  const list = readTimedPenalties(raw);
  for (const a of added) {
    const at = list.findIndex((e) => e.stat === a.stat && e.source === a.source);
    if (at === -1) list.push(a);
    else if (a.value > list[at].value) list[at] = a;
  }
  return list.length <= MAX_TIMED_PENALTIES ? list : [...list].sort((a, b) => b.value - a.value).slice(0, MAX_TIMED_PENALTIES);
}

/** The STAT after these penalties: never below 1 (a lower STAT stays as it is). */
export function lowerStat(name: string, base: number, penalties: readonly TimedPenalty[]): number {
  const sum = penalties.reduce((n, p) => (p.stat === name ? n + p.value : n), 0);
  return sum === 0 ? base : Math.max(Math.min(base, 1), base - sum);
}

/** What the GM reads: names and numbers only; undefined when there is nothing. */
export function timedPenaltiesForGM(raw: unknown): Pick<TimedPenalty, 'stat' | 'value' | 'label'>[] | undefined {
  const list = readTimedPenalties(raw).map(({ stat, value, label }) => ({ stat, value, label }));
  return list.length > 0 ? list : undefined;
}

/** `REF -3 (Liche)`, in the order of the STATs. */
export function timedPenaltyLines(penalties: readonly TimedPenalty[]): string[] {
  return TIMED_STATS.flatMap((s) => penalties.filter((p) => p.stat === s).map((p) => `${s} -${p.value} (${p.label})`));
}
