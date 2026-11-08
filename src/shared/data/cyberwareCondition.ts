/**
 * Cyberware condition shared by server and renderer (issue #293).
 *
 * Two server-only flags live in a cyberware row's `item_data`: `destroyed` and `medical_grade`. They are read
 * only here: own keys, boolean `true` only (item_data is untrusted: snapshot restore writes it unvalidated).
 * Medical-grade counts only on a Cybereye, Cyberarm or Cyberleg (`isMedicalGradeRow`); every reader uses that
 * predicate, so a forged flag on any other row is ignored.
 *
 * Rules: Core p.893 (medical-grade: no option slots, no Humanity Loss), p.925 (50eb), p.895 (destroyed cyberware
 * must be repaired), ~p.885 (a Critical Injury to a cyber body section applies its Effect; it never destroys it).
 */
import { canonicalCyberwareName } from '../utils/cyberware.js';
import { validCost } from './catalogGuards.js';

export const CYBERWARE_DESTROYED_KEY = 'destroyed';
export const MEDICAL_GRADE_KEY = 'medical_grade';
/** Core p.925: "only 50eb to purchase separately". */
export const MEDICAL_GRADE_COST = 50;

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** item_data (object or JSON string) as a plain object, or null. */
function asObject(itemData: unknown): object | null {
  let v = itemData;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { return null; }
  }
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null;
}

function ownValue(o: object | null, key: string): unknown {
  return o && hasOwn(o, key) ? (o as { readonly [k: string]: unknown })[key] : undefined;
}

/** The two condition flags of a row; anything but an own `true` is false. */
export function readCyberwareCondition(itemData: unknown): { destroyed: boolean; medicalGrade: boolean } {
  const o = asObject(itemData);
  return {
    destroyed: ownValue(o, CYBERWARE_DESTROYED_KEY) === true,
    medicalGrade: ownValue(o, MEDICAL_GRADE_KEY) === true,
  };
}

/** Core p.893 examples: the foundations a medical-grade replacement exists for. */
const MEDICAL_GRADE_FOUNDATIONS: ReadonlySet<string> = new Set(['cybereye', 'cyberarm', 'cyberleg']);

export function isMedicalGradeFoundation(name: unknown): boolean {
  return typeof name === 'string' && MEDICAL_GRADE_FOUNDATIONS.has(canonicalCyberwareName(name));
}

/** The one medical-grade predicate: own `medical_grade === true` AND an eligible foundation name. */
export function isMedicalGradeRow(name: unknown, itemData: unknown): boolean {
  return isMedicalGradeFoundation(name) && readCyberwareCondition(itemData).medicalGrade;
}

/** Critical Injury (Core tables) -> the cyber foundation of that body section. Display only. */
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

function injuryEntry(injuryName: unknown): { display: string; foundation: string } | undefined {
  return typeof injuryName === 'string' ? INJURY_FOUNDATIONS.get(canonicalCyberwareName(injuryName)) : undefined;
}

export function injuryFoundation(injuryName: unknown): string | undefined {
  return injuryEntry(injuryName)?.foundation;
}

/**
 * Active (`treated !== true`) injuries grouped by foundation. Lists hold the canonical RAW injury names from the
 * fixed table (never the input string), de-duplicated, in first-seen order.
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
    if (!list.includes(entry.display)) list.push(entry.display);
    out.set(entry.foundation, list);
  }
  return out;
}

/**
 * Cost that sets the repair price category: medical-grade 50eb, else the row's own `item_data.cost`, else
 * `purchase_price`; null when none is a valid cost.
 */
export function cyberwareRepairCost(row: { item_name: unknown; item_data: unknown; purchase_price: unknown }): number | null {
  if (isMedicalGradeRow(row.item_name, row.item_data)) return MEDICAL_GRADE_COST;
  const cost = ownValue(asObject(row.item_data), 'cost');
  if (validCost(cost)) return cost;
  if (validCost(row.purchase_price)) return row.purchase_price;
  return null;
}
