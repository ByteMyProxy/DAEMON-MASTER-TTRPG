/**
 * How a character lives (#616, Core Rulebook PDF p.106, p.378-379): the Lifestyle that is paid for and the home. Costs are never
 * stored: they are read from the `economy` rows of the player's own rulebook at use time (#252). Pure: server and UI.
 */
import type { EconomyRow, HousingRow, LifestyleRow } from '../types/gamedata.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { asObject, ownValue } from '../utils/rawObject.js';

export const TENURES = ['rented', 'owned', 'corporate'] as const;
export type Tenure = typeof TENURES[number];

/** `paid_through`: the last month paid for (`YYYY-MM`); absent = the month the character starts in. */
export interface CharacterLifestyle {
  name: string;
  paid_through?: string;
  /** The tier the character changes to when the next month is paid. */
  next?: string;
}
export interface CharacterHome {
  name: string;
  tenure: Tenure;
  paid_through?: string;
}
/** Server-owned: set at creation and by its own routes. */
export interface Living {
  lifestyle?: CharacterLifestyle;
  home?: CharacterHome;
}

export const LIVING_ERRORS = Object.freeze({
  INVALID: 'Invalid Lifestyle',
  NO_TABLE: 'The Lifestyle table is not in the catalog. Import the Core Rulebook first.',
  UNKNOWN: 'That Lifestyle is not in the catalog',
});

export const LIVING_NAME_MAX = 200;
export const MONTH_PATTERN = '^[0-9]{4}-(?:0[1-9]|1[0-2])$';
const MONTH_RE = new RegExp(MONTH_PATTERN);

const readName = (v: unknown): string | undefined =>
  (typeof v === 'string' ? capCodePoints(stripInvisible(v.slice(0, 1000).replace(/\s+/g, ' ')).trim(), LIVING_NAME_MAX) || undefined : undefined);
const readMonth = (v: unknown): { paid_through?: string } => (typeof v === 'string' && MONTH_RE.test(v) ? { paid_through: v } : {});

/** The stored record, cleaned; undefined when nothing of it can be read. */
export function readLiving(raw: unknown): Living | undefined {
  const o = asObject(raw);
  const [life, home] = [asObject(ownValue(o, 'lifestyle')), asObject(ownValue(o, 'home'))];
  const [lifeName, next, homeName] = [readName(ownValue(life, 'name')), readName(ownValue(life, 'next')), readName(ownValue(home, 'name'))];
  const tenure = TENURES.find((t) => t === ownValue(home, 'tenure'));
  const out: Living = {
    ...(lifeName ? { lifestyle: { name: lifeName, ...readMonth(ownValue(life, 'paid_through')), ...(next && next !== lifeName ? { next } : {}) } } : {}),
    ...(homeName && tenure ? { home: { name: homeName, tenure, ...readMonth(ownValue(home, 'paid_through')) } } : {}),
  };
  return out.lifestyle || out.home ? out : undefined;
}

/** Copies the record (cleaned) from one character to another; `exact` also clears it when `from` has none. */
export function copyLiving(from: object, to: object, exact: boolean): void {
  const target = to as { living?: Living };
  const living = readLiving(ownValue(from, 'living'));
  if (living) target.living = living;
  else if (exact || Object.hasOwn(from, 'living')) delete target.living;
}

const byName = <T extends { name: string }>(rows: readonly T[], name: string): T | undefined => {
  const key = readName(name)?.toLowerCase(); // both sides cleaned as they are stored
  return key === undefined ? undefined : rows.find((r) => readName(r.name)?.toLowerCase() === key);
};
export const lifestyleRows = (rows: readonly EconomyRow[]): LifestyleRow[] => rows.filter((r): r is LifestyleRow => r.kind === 'lifestyle');
export const housingRows = (rows: readonly EconomyRow[]): HousingRow[] => rows.filter((r): r is HousingRow => r.kind === 'housing');
export const lifestyleRow = (rows: readonly EconomyRow[], name: string): LifestyleRow | undefined => byName(lifestyleRows(rows), name);
export const housingRow = (rows: readonly EconomyRow[], name: string): HousingRow | undefined => byName(housingRows(rows), name);

/** What a new character starts with (Core PDF p.106), the first month paid; undefined when a row it needs is missing (#252). */
export function startingLiving(role: string, rows: readonly EconomyRow[]): Living | undefined {
  const who = role === 'Exec' ? 'exec' : 'everyone';
  const start = rows.find((r) => r.kind === 'start' && r.who === who);
  if (start?.kind !== 'start') return undefined;
  const [home, lifestyle] = [housingRow(rows, start.housing), lifestyleRow(rows, start.lifestyle)];
  if (!home || !lifestyle) return undefined;
  return { lifestyle: { name: lifestyle.name }, home: { name: home.name, tenure: who === 'exec' ? 'corporate' : 'rented' } };
}

/** The record after the player picked a tier: this month stays as paid, the next one is paid at the new tier. */
export function withLifestyle(living: Living | undefined, row: LifestyleRow): Living {
  const now = living?.lifestyle;
  if (!now) return { ...living, lifestyle: { name: row.name } };
  const { next: _dropped, ...paid } = now;
  return { ...living, lifestyle: now.name === row.name ? paid : { ...paid, next: row.name } };
}

/** What the home costs each month: 0 when owned or corporate, null when the catalog does not say. */
export function monthlyRent(home: CharacterHome, rows: readonly EconomyRow[]): number | null {
  return home.tenure === 'rented' ? housingRow(rows, home.name)?.rent ?? null : 0;
}

/** As the GM reads it: the tier that is paid for now, with what it covers, and the home. */
export function livingForGM(raw: unknown, rows: readonly EconomyRow[]): Record<string, unknown> | undefined {
  const living = readLiving(raw);
  if (!living) return undefined;
  const { lifestyle, home } = living;
  const row = lifestyle && lifestyleRow(rows, lifestyle.name);
  const rent = home && monthlyRent(home, rows);
  return {
    ...(lifestyle ? { lifestyle: { name: lifestyle.name, ...(row ? { covers: row.description, monthly_cost: row.cost } : {}), ...(lifestyle.next ? { from_next_month: lifestyle.next } : {}) } } : {}),
    ...(home ? { home: { name: home.name, tenure: home.tenure, ...(typeof rent === 'number' ? { monthly_rent: rent } : {}) } } : {}),
  };
}
