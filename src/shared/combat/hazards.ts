/**
 * Hazards that hurt a combatant every Turn (#537, Core Rulebook PDF p.181-182): fire, radiation, drowning, vacuum and electrocution. Pure,
 * shared by server and renderer. The numbers come from the catalog (`hazards`) when a hazard begins and are kept with it; how long
 * somebody holds their breath and what Drowning costs come from their own BODY. A hazard is no Attack: no Critical Injury, and
 * nothing more for somebody Mortally Wounded (p.187-188).
 */
import { HAZARD_INTENSITIES, RADIATION_ZONES, type HazardIntensity, type HazardRow, type RadiationZone } from '../types/gamedata.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { ROUNDS_PER_MINUTE } from './rules.js';
import { addTimedPenalties, readTimedPenalties, type TimedPenalty } from './timedPenalties.js';

/** What the table starts and ends. */
export const HAZARD_NAMES = ['fire', 'radiation', 'drowning', 'vacuum', 'electrocution'] as const;
export type HazardName = (typeof HAZARD_NAMES)[number];

export const HAZARD_ERRORS = {
  /** 400 */
  INVALID: 'Invalid hazard',
  /** 409s */
  NO_DATA: 'The rulebook data for this hazard is missing: import the Core Rulebook first',
  WHO: 'Nobody of that name is in the fight',
  WHICH: 'Several combatants have that name: use the Combat window',
  DEFENSE: 'The app keeps no hazards on a Defense or a vehicle: enter the damage by hand',
  DOWN: 'This combatant is defeated already',
  INT: 'The INT of the combatant is not known',
  ALREADY: 'This hazard is on them already',
  NOT_ON: 'This hazard is not on them',
  HOT_ZONE: 'Nobody puts out a fire inside a hot zone: leave it first',
  /** The window's own */
  FAILED: 'Hazard change failed',
  TOO_MANY: 'Too many hazards in one message: the rest was ignored',
} as const;
export const HAZARD_REFUSALS: ReadonlySet<string> = new Set(Object.values(HAZARD_ERRORS));

export interface Dice { count: number; sides: number }
/** `<n>d<sides>` within the bounds of a weapon's dice, else null. */
export function readDice(text: unknown): Dice | null {
  const m = typeof text === 'string' ? /^(\d{1,2})d(\d{1,2})$/.exec(text) : null;
  return m && cleanDice({ count: Number(m[1]), sides: Number(m[2]) });
}
export function cleanDice(raw: unknown): Dice | null {
  const [count, sides] = [ownValue(asObject(raw), 'count'), ownValue(asObject(raw), 'sides')];
  return Number.isInteger(count) && Number.isInteger(sides) && (count as number) >= 1 && (count as number) <= 20 && (sides as number) >= 2 && (sides as number) <= 12
    ? { count: count as number, sides: sides as number } : null;
}
export const diceText = ({ count, sides }: Dice): string => `${count}d${sides}`;

/** Who: a combatant's id, or a name the GM gives. `level`: how bad a fire is, or which zone. `now`: they have no breath left to hold. */
export interface HazardRequest { who: { id: string } | { name: string }; hazard: HazardName; level?: HazardIntensity | RadiationZone; now?: true }

const NAME_MAX = 200;
/** A request body, strict; `end`: which hazard is over, without a level. */
export function readHazardRequest(body: unknown, isId: (v: string) => boolean, end = false): HazardRequest | null {
  const o = asObject(body);
  const keys = ['campaign_id', 'combatant_id', 'name', 'hazard', ...(end ? [] : ['level', 'out_of_breath'])];
  if (!o || !Object.keys(o).every((k) => keys.includes(k))) return null;
  const [id, name, kind, level, now] = ['combatant_id', 'name', 'hazard', 'level', 'out_of_breath'].map((k) => ownValue(o, k));
  const hazard = HAZARD_NAMES.find((h) => h === kind);
  if (!hazard || (id === undefined) === (name === undefined)) return null;
  if (id !== undefined ? typeof id !== 'string' || !isId(id) : typeof name !== 'string' || name.trim() === '' || name.length > NAME_MAX) return null;
  const levels: readonly string[] = hazard === 'fire' ? HAZARD_INTENSITIES : hazard === 'radiation' ? RADIATION_ZONES : [];
  if (!end && (levels.length > 0 ? !levels.some((l) => l === level) : level !== undefined)) return null;
  if (now !== undefined && (typeof now !== 'boolean' || (hazard !== 'drowning' && hazard !== 'vacuum'))) return null;
  return {
    who: id !== undefined ? { id: id as string } : { name: (name as string).trim() }, hazard,
    ...(level === undefined ? {} : { level: level as HazardIntensity }), ...(now === true ? { now } : {}),
  };
}

/** HP each Turn of a fire or a zone; null: not in the catalog (#252). */
export function fireDamage(rows: readonly HazardRow[], hazard: 'fire' | 'radiation', level: string | undefined): number | null {
  const as = hazard === 'fire' ? level : rows.flatMap((r) => (r.kind === 'radiation' && r.zone === level ? [r.as] : []))[0];
  return rows.flatMap((r) => (r.kind === 'fire' && r.intensity === as ? [r.damage] : []))[0] ?? null;
}
export const hazardDice = (rows: readonly HazardRow[], kind: 'vacuum' | 'electrocution'): Dice | null =>
  readDice(rows.flatMap((r) => (r.kind === kind ? [r.dice] : []))[0]);

// ── Breath ───────────────────────────────────────────────────────────────────

/** The last Round they get through on the breath they hold: BODY minutes from this Round on. Before Initiative the first Round counts as this one. */
export const breathUntil = (round: number | null, body: number, now = false): number => (round ?? 1) - 1 + (now ? 0 : body * ROUNDS_PER_MINUTE);
/** Rounds of breath left, this one included; 0: none, they drown. */
export const breathLeft = (until: number, round: number | null): number => Math.max(0, until - ((round ?? 1) - 1));

// ── What the vacuum takes from the STATs: kept with the STATs lowered for an hour, given back with the first breath ──

export const VACUUM_STATS = ['INT', 'REF', 'DEX'] as const;
const VACUUM_RE = /^vacuum\/\d{1,2}$/;
/** What one entry can hold, and what one STAT can lose in all. */
const [CHUNK, LOSS_MAX] = [6, 24];
export const isVacuumLoss = (p: Pick<TimedPenalty, 'source'>): boolean => VACUUM_RE.test(p.source);

export const withoutVacuum = (raw: unknown): TimedPenalty[] => readTimedPenalties(raw).filter((p) => !isVacuumLoss(p));

/** The list after one more Turn in the vacuum took `loss` from each of the three. */
export function withVacuum(raw: unknown, loss: number): TimedPenalty[] {
  const before = readTimedPenalties(raw).filter(isVacuumLoss);
  const chunks = VACUUM_STATS.flatMap((stat): TimedPenalty[] => {
    const all = Math.min(LOSS_MAX, loss + before.reduce((n, p) => (p.stat === stat ? n + p.value : n), 0));
    return Array.from({ length: Math.ceil(all / CHUNK) }, (_, i) => ({ stat, value: Math.min(CHUNK, all - i * CHUNK), source: `vacuum/${i}`, label: 'Vacuum' }));
  });
  return addTimedPenalties(withoutVacuum(raw), chunks);
}

/** INT at 0 is death (p.181); everything that lowers INT now counts. */
export const vacuumKills = (int: number, penalties: readonly TimedPenalty[]): boolean =>
  penalties.reduce((n, p) => (p.stat === 'INT' ? n + p.value : n), 0) >= int;
