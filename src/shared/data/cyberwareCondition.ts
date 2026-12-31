/**
 * Cyberware condition shared by server and renderer (issue #293).
 *
 * Two server-only flags live in a cyberware row's `item_data`: `destroyed` and `medical_grade`. They are read
 * only here: own keys, boolean `true` only (item_data is untrusted: snapshot restore writes it unvalidated).
 * Medical-grade counts only on a Cybereye, Cyberaudio Suite (an ear), Cyberarm or Cyberleg (`isMedicalGradeRow`); every reader uses that
 * predicate, so a forged flag on any other row is ignored.
 *
 * A third one, `shorted` (#555), also on gear, weapons and decks (#601), is a piece an EMP put out of order for a minute (Core PDF p.345, p.348): it works again by
 * itself and needs no repair.
 *
 * Rules: Core p.893 (medical-grade: no option slots, no Humanity Loss), p.925 (50eb), p.895 (destroyed cyberware
 * must be repaired), ~p.885 (a Critical Injury to a cyber body section applies its Effect; it never destroys it).
 */
import { canonicalCyberwareName } from '../utils/cyberware.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { ROUNDS_PER_MINUTE } from '../combat/rules.js';
import { injurySide, injuryTitle } from '../combat/injuredParts.js';
import type { Fight } from './speedware.js';

export const CYBERWARE_DESTROYED_KEY = 'destroyed';
export const MEDICAL_GRADE_KEY = 'medical_grade';
export const SHORTED_KEY = 'shorted';
/** Core p.925: "only 50eb to purchase separately". */
export const MEDICAL_GRADE_COST = 50;

/** The two condition flags of a row; anything but an own `true` is false. */
export function readCyberwareCondition(itemData: unknown): { destroyed: boolean; medicalGrade: boolean } {
  const o = asObject(itemData);
  return {
    destroyed: ownValue(o, CYBERWARE_DESTROYED_KEY) === true,
    medicalGrade: ownValue(o, MEDICAL_GRADE_KEY) === true,
  };
}

/** An outage: `until` once it belongs to a fight, with `round` once that has Rounds: over when that Round begins. */
export interface Shorted { until?: { encounter: string; round?: number } }

export const SHORTED_ERRORS = {
  NEEDS_CAMPAIGN: 'Only for a character in a campaign',
  NOT_INSTALLED: 'Only installed cyberware can be shorted out',
  DESTROYED: 'This cyberware is destroyed already',
  MEDICAL_GRADE: 'A medical-grade part has no electronics to short out',
  SHIELDED: 'This limb is shielded: an EMP cannot short it out',
  HARDENED: 'This deck has Hardened Circuitry: an EMP cannot short it out',
  ALREADY: 'This is out of order already',
  NOT_ELECTRONIC: 'Only cyberware, gear, weapons and cyberdecks can be shorted out',
  INVALID: 'Name one piece of the character, with its side when it has one',
  NONE_DUE: 'No failed check against an EMP is waiting for a piece',
  UNKNOWN: 'The character has no such piece that still works',
  WHICH: 'There is one on each side: say which',
} as const;

const EMP_SHIELD_RE = /\bcyberlimb and (?:its |all )?installed options cannot be (?:rendered|made) inoperable by EMP\b/i;

/** The piece keeps the limb it is in, and all that limb's options, from being shorted out (#559, Core PDF p.368). Other wording: no (#252). */
export function readEmpShield(description: unknown): boolean {
  return typeof description === 'string' && EMP_SHIELD_RE.test(description.slice(0, 4000).split(/\s+/).join(' '));
}

/** The stored outage, cleaned (item_data is untrusted); null when the piece is not shorted out. */
export function readShorted(itemData: unknown): Shorted | null {
  const o = asObject(ownValue(asObject(itemData), SHORTED_KEY));
  if (!o) return null;
  const until = asObject(ownValue(o, 'until'));
  const [encounter, round] = [ownValue(until, 'encounter'), ownValue(until, 'round')];
  if (typeof encounter !== 'string') return {};
  if (round === undefined) return { until: { encounter } };
  return Number.isSafeInteger(round) ? { until: { encounter, round: round as number } } : {};
}

/**
 * The outage as it is in this fight: its minute counts from the first Round there is, and it is over (null) after that
 * minute or with the fight. Outside a fight it stays until time passes or the GM says so. The same object when nothing changed.
 */
export function settledShorted(shorted: Shorted, fight: Fight): Shorted | null {
  const { until } = shorted;
  if (fight === null) return until ? null : shorted;
  if (until && until.encounter !== fight.id) return null;
  if (until?.round !== undefined) return (fight.round ?? 0) < until.round ? shorted : null;
  if (fight.round === null) return until ? shorted : { until: { encounter: fight.id } };
  return { until: { encounter: fight.id, round: fight.round + ROUNDS_PER_MINUTE } };
}

/** Core p.893 examples: the foundations a medical-grade replacement exists for. */
const MEDICAL_GRADE_FOUNDATIONS: ReadonlySet<string> = new Set(['cybereye', 'cyberaudio suite', 'cyberarm', 'cyberleg']);

export function isMedicalGradeFoundation(name: unknown): boolean {
  return typeof name === 'string' && MEDICAL_GRADE_FOUNDATIONS.has(canonicalCyberwareName(name));
}

/** The one medical-grade predicate: own `medical_grade === true` AND an eligible foundation name. */
export function isMedicalGradeRow(name: unknown, itemData: unknown): boolean {
  return isMedicalGradeFoundation(name) && readCyberwareCondition(itemData).medicalGrade;
}

/** Critical Injury (Core tables) -> the cyber foundation of that body section: what an untreated one keeps out (#315). */
const INJURY_FOUNDATIONS: ReadonlyMap<string, { display: string; foundation: string }> = new Map(
  ([
    ['Lost Eye', 'Cybereye'],
    ['Damaged Eye', 'Cybereye'],
    ['Lost Ear', 'Cyberaudio Suite'],
    ['Damaged Ear', 'Cyberaudio Suite'],
    ['Dismembered Arm', 'Cyberarm'],
    ['Dismembered Hand', 'Cyberarm'],
    ['Broken Arm', 'Cyberarm'],
    ['Crushed Fingers', 'Cyberarm'],
    ['Broken Leg', 'Cyberleg'],
    ['Dismembered Leg', 'Cyberleg'],
  ] as const).map(([display, foundation]) => [canonicalCyberwareName(display), { display, foundation }]),
);

/** The injuries that take the body part away; Treatment replaces it (#316, Core PDF p.110, p.227). */
const LOST_PARTS: ReadonlySet<string> = new Set(
  ['Lost Eye', 'Lost Ear', 'Dismembered Arm', 'Dismembered Hand', 'Dismembered Leg'].map(canonicalCyberwareName),
);

/** The foundation whose medical-grade version stands in for the part this injury took; undefined when nothing is lost. */
export function lostPartFoundation(injuryName: unknown): string | undefined {
  return typeof injuryName === 'string' && LOST_PARTS.has(canonicalCyberwareName(injuryName)) ? injuryEntry(injuryName)?.foundation : undefined;
}

/** #534: the injured part is cyberware, may be, or is flesh (null). */
export type InjuredCyberware = 'cyber' | 'maybe' | null;

/**
 * #534: whether the injured body part is cyberware of the patient's: `cyber`, or `maybe` when only one side is and nobody
 * noted which one was hurt. A Cyberaudio Suite serves both ears, a medical-grade ear is one.
 * `installed`: their installed pieces, a destroyed, shorted or medical-grade one too; only natural sides are places an injury goes to.
 */
export function injuredCyberware(injury: { name?: unknown; side?: unknown }, installed: readonly { name: string; side: string | null; medicalGrade: boolean }[]): InjuredCyberware {
  const foundation = injuryEntry(injury.name)?.foundation;
  if (foundation === undefined) return null;
  const here = installed.filter((p) => canonicalCyberwareName(p.name) === canonicalCyberwareName(foundation));
  if (!lostPartHasSide(foundation)) return here.some((p) => !p.medicalGrade) || here.length > 1 ? 'cyber' : here.length === 1 ? 'maybe' : null;
  const sides = new Set(here.flatMap((p) => (p.side === 'left' || p.side === 'right' ? [p.side] : [])));
  const side = injurySide({ side: injury.side });
  if (side) return sides.has(side) ? 'cyber' : null;
  return sides.size === 2 ? 'cyber' : sides.size === 1 ? 'maybe' : null;
}

const REPLACEMENT_PARTS = ['cloned', 'medical_grade'] as const;
export type ReplacementPart = (typeof REPLACEMENT_PARTS)[number];
/** What replaces a lost part. `bought`: paid for by itself (50eb) instead of being included in a hospital visit. */
export interface PartReplacement { part: ReplacementPart; side?: 'left' | 'right'; bought: boolean }

export const REPLACEMENT_ERRORS = {
  INVALID: 'Invalid replacement part',
  NOT_LOST: 'Only a lost body part is replaced',
  SIDE: 'Choose the side of the lost part',
  OTHER_SIDE: 'The part was lost on the other side',
  TAKEN: 'That side already has this cyberware',
  EARS: 'Both ears are already medical-grade',
  NO_CATALOG: 'This medical-grade part is not in the catalog; import the Core Rulebook',
  NO_CHARACTER: 'This campaign has no inventory character: use a cloned part included in the hospital visit',
} as const;

/** A Lost Ear has no side in the app (one Cyberaudio Suite serves both ears). */
export const lostPartHasSide = (foundation: string): boolean => foundation !== 'Cyberaudio Suite';

/** Strict reader of a Treatment's `replacement` (untrusted request value): the checked choice, or the fixed error text. */
export function readReplacement(raw: unknown, injuryName: unknown): PartReplacement | string {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return REPLACEMENT_ERRORS.INVALID;
  if (Object.keys(raw).some((k) => k !== 'part' && k !== 'side' && k !== 'bought')) return REPLACEMENT_ERRORS.INVALID;
  const part = REPLACEMENT_PARTS.find((p) => p === ownValue(raw, 'part'));
  const side = ownValue(raw, 'side');
  const bought = ownValue(raw, 'bought') ?? false;
  if (!part || typeof bought !== 'boolean' || (side !== undefined && side !== 'left' && side !== 'right')) return REPLACEMENT_ERRORS.INVALID;
  const foundation = lostPartFoundation(injuryName);
  if (foundation === undefined) return REPLACEMENT_ERRORS.NOT_LOST;
  if (side !== undefined && !lostPartHasSide(foundation)) return REPLACEMENT_ERRORS.INVALID;
  if (part === 'medical_grade' && side === undefined && lostPartHasSide(foundation)) return REPLACEMENT_ERRORS.SIDE;
  return { part, bought, ...(side !== undefined && { side }) };
}

function injuryEntry(injuryName: unknown): { display: string; foundation: string } | undefined {
  return typeof injuryName === 'string' ? INJURY_FOUNDATIONS.get(canonicalCyberwareName(injuryName)) : undefined;
}

/**
 * #533: whether an untreated injury keeps a foundation and its options out at this place (`null`: no side is chosen, or there is none). One
 * whose side nobody noted counts for every place, as does one to an ear, since a Suite serves both. `pair`: the piece needs both sides.
 */
export function injuryKeepsOut(injuries: unknown): (foundation: string, side: string | null, pair?: boolean) => boolean {
  const found = (Array.isArray(injuries) ? injuries : []).flatMap((injury) => {
    const o = asObject(injury);
    const entry = o && ownValue(o, 'treated') !== true ? injuryEntry(ownValue(o, 'name')) : undefined;
    return entry ? [{ foundation: canonicalCyberwareName(entry.foundation), side: lostPartHasSide(entry.foundation) ? injurySide({ side: ownValue(o, 'side') }) : undefined }] : [];
  });
  return (foundation, side, pair) => {
    const here = found.filter((f) => f.foundation === canonicalCyberwareName(foundation));
    if (here.some((f) => f.side === undefined)) return true;
    if (pair) return here.length > 0;
    return side === null ? new Set(here.map((f) => f.side)).size === 2 : here.some((f) => f.side === side);
  };
}

/**
 * Active (`treated !== true`) injuries grouped by foundation. Lists hold the canonical injury names from the
 * fixed table (never the input string) with their side, de-duplicated, in first-seen order.
 */
export function activeInjuryFoundations(injuries: unknown): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!Array.isArray(injuries)) return out;
  for (const injury of injuries) {
    if (injury === null || typeof injury !== 'object' || Array.isArray(injury)) continue;
    if (ownValue(injury, 'treated') === true) continue;
    const entry = injuryEntry(ownValue(injury, 'name'));
    if (!entry) continue;
    const list = out.get(entry.foundation) ?? [];
    const title = injuryTitle({ name: entry.display, side: ownValue(injury, 'side') }); // #533
    if (!list.includes(title)) list.push(title);
    out.set(entry.foundation, list);
  }
  return out;
}
