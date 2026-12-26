/**
 * Therapy (#556, Core Rulebook PDF p.230-231): one week with a clinic or a Medtech. Prices, DVs, materials and dice come from the
 * player's catalog (`medical-services`), never from code (#252). Pure: server and renderer share it. Stored lists are untrusted.
 */
import { dedupNameKey, THERAPY_KINDS, type MedicalServiceRow, type TherapyKind, type TherapyServiceRow } from '../types/gamedata.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { asObject, ownValue } from '../utils/rawObject.js';

/** Who does it: the bought service of a clinic, or another Medtech of the group, who rolls. */
export const THERAPY_BY = ['clinic', 'medtech'] as const;
export type TherapyBy = (typeof THERAPY_BY)[number];

/** A week in which neither the patient nor the Medtech does anything else. */
export const THERAPY_HOURS = 7 * 24;
/** For a year after it, a roll against the Secondary Effect of that drug fails. */
export const CLEAN_HOURS = 365 * 24;

export const THERAPY_ERRORS = Object.freeze({
  NO_TABLE: 'No therapy data in the catalog. Import the Core Rulebook.',
  SELF: 'A Medtech cannot treat themselves',
  MEDTECH: 'A Medtech needs TECH 1-20 and Medical Tech 1-10',
  ADDICTION: 'Choose one of the addictions on the character sheet',
  MAXIMUM: 'Humanity is already at its maximum',
  FUNDS: 'Insufficient funds',
});
export const THERAPY_LABELS: Readonly<Record<TherapyKind, string>> = Object.freeze({ addiction: 'Addiction', standard: 'Standard Humanity Loss', extreme: 'Extreme Humanity Loss' });

/** Body of `POST /api/inventory/:characterId/humanity/therapy`. */
export interface TherapyOrder {
  kind: TherapyKind;
  by: TherapyBy;
  /** The Medtech's own numbers (`medtech` only). */
  tech?: number;
  skill_level?: number;
  /** Which of the character's addictions (`addiction` only). */
  addiction?: string;
}

/** What is wrong with an order whose shape is right; null when nothing is. */
export function therapyOrderProblem(order: { kind: TherapyKind; by: string; tech?: number; skill_level?: number; addiction?: string }): string | null {
  if (order.by === 'self') return THERAPY_ERRORS.SELF;
  const inRange = (v: number | undefined, max: number): boolean => v !== undefined && Number.isInteger(v) && v >= 1 && v <= max;
  if (order.by === 'medtech' && !(inRange(order.tech, 20) && inRange(order.skill_level, 10))) return THERAPY_ERRORS.MEDTECH;
  return order.kind === 'addiction' && !order.addiction ? THERAPY_ERRORS.ADDICTION : null;
}

export function therapyRow(rows: readonly MedicalServiceRow[], kind: TherapyKind): TherapyServiceRow | undefined {
  return rows.find((r): r is TherapyServiceRow => r.kind === 'therapy' && r.therapy === kind);
}

/** What the character pays: the service, or the materials of the Medtech who does it. */
export const therapyPrice = (row: TherapyServiceRow, by: TherapyBy): number => (by === 'clinic' ? row.cost : row.materials);

/** The number of d6 it gives back; 0 for an addiction. */
export const therapyDice = (row: TherapyServiceRow): number => (row.dice === undefined ? 0 : Number.parseInt(row.dice, 10));

// ── A year clean ──────────────────────────────────────────────────────────────

export interface AddictionRecovery {
  name: string;
  hours_left: number;
}
export const RECOVERY_LIMITS = Object.freeze({ entries: 20, name: 100 });

/** The clean list: one entry per drug; anything malformed is left out. */
export function readRecovery(raw: unknown): AddictionRecovery[] {
  if (!Array.isArray(raw)) return [];
  const out = new Map<string, AddictionRecovery>();
  for (const entry of raw.slice(0, RECOVERY_LIMITS.entries)) {
    const o = asObject(entry);
    const name = ownValue(o, 'name');
    const hours = ownValue(o, 'hours_left');
    if (typeof name !== 'string' || typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > CLEAN_HOURS) continue;
    const shown = capCodePoints(stripInvisible(name.slice(0, 400)).trim(), RECOVERY_LIMITS.name).trim();
    if (shown !== '' && !out.has(dedupNameKey(shown))) out.set(dedupNameKey(shown), { name: shown, hours_left: hours });
  }
  return [...out.values()];
}

/** The list with a new year for this drug; a full list drops what is nearly over. */
export function addRecovery(raw: unknown, name: string): AddictionRecovery[] {
  const key = dedupNameKey(name);
  const kept = readRecovery(raw).filter((r) => dedupNameKey(r.name) !== key).sort((a, b) => b.hours_left - a.hours_left).slice(0, RECOVERY_LIMITS.entries - 1);
  return [{ name, hours_left: CLEAN_HOURS }, ...kept];
}

export function recoveryAfterHours(raw: unknown, hours: number): AddictionRecovery[] {
  return readRecovery(raw).map((r) => ({ ...r, hours_left: r.hours_left - hours })).filter((r) => r.hours_left > 0);
}

/** Whether a roll against this drug's Secondary Effect fails by itself. */
export function recoveringFrom(raw: unknown, name: string): boolean {
  const key = dedupNameKey(name);
  return readRecovery(raw).some((r) => dedupNameKey(r.name) === key);
}

/** For the GM and the sheet: whole days, rounded up; undefined when there is nothing. */
export function recoveryView(raw: unknown): { name: string; days_left: number }[] | undefined {
  const list = readRecovery(raw).map((r) => ({ name: r.name, days_left: Math.ceil(r.hours_left / 24) }));
  return list.length > 0 ? list : undefined;
}

/** Copies the list (cleaned) from one character record to another; `exact` also clears it when `from` has none. */
export function copyRecovery(from: object, to: object, exact: boolean): void {
  const target = to as { addiction_recovery?: AddictionRecovery[] };
  const list = readRecovery(ownValue(from, 'addiction_recovery'));
  if (list.length > 0) target.addiction_recovery = list;
  else if (exact || Object.hasOwn(from, 'addiction_recovery')) delete target.addiction_recovery;
}

// ── The week as the GM hears of it ────────────────────────────────────────────

/** World-state `therapy_done`: the last therapy, told to the GM once. */
export interface TherapyDone {
  kind: TherapyKind;
  by: TherapyBy;
  success: boolean;
  /** ISO time of the request. */
  at: string;
}

/** What the GM reads when the therapy was after `since` (their last message; undefined: they have not spoken yet). */
export function therapyForGM(raw: unknown, since: string | undefined): { therapy: string; by: string; success: boolean; days: number } | undefined {
  const o = asObject(raw);
  const [kind, by, success, at] = ['kind', 'by', 'success', 'at'].map((k) => ownValue(o, k));
  const known = THERAPY_KINDS.find((k) => k === kind);
  const who = THERAPY_BY.find((b) => b === by);
  if (!known || !who || typeof success !== 'boolean' || typeof at !== 'string') return undefined;
  if (since !== undefined && !(Date.parse(at) > Date.parse(since))) return undefined;
  return { therapy: THERAPY_LABELS[known], by: who === 'clinic' ? 'a clinic' : 'another Medtech', success, days: THERAPY_HOURS / 24 };
}
