/**
 * How a character lives (#616, #617, Core Rulebook PDF p.106, p.154, p.378-379): the Lifestyle that is paid for and the home. Costs are never
 * stored: they are read from the `economy` rows of the player's own rulebook at use time (#252). Pure: server and UI.
 */
import type { CorporateHomeRow, EconomyRow, HousingRow, LifestyleRow } from '../types/gamedata.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { hasRole, rankIn } from './roleRanks.js';
import { isGameDate } from './calendar.js';
import { livingEventText, readLivingEvents, type LivingEvent } from './livingEvents.js';
import { surgeryIncluded, TIER_TEXT, TRAUMA_TIERS, traumaTeamRow, type TraumaCoverage } from './traumaTeam.js';

/** `none`: a home that costs nothing, such as the street or a vehicle. */
export const TENURES = ['rented', 'owned', 'corporate', 'none'] as const;
export type Tenure = typeof TENURES[number];

/** `paid_through`: the last month paid for (`YYYY-MM`); absent = the month under way (#618). */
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
export interface HospitalDebt { eb: number; due: string }
/** Server-owned: set at creation and by its own routes. */
export interface Living {
  lifestyle?: CharacterLifestyle;
  home?: CharacterHome;
  /** #617: homes the character owns but does not live in. */
  owned?: string[];
  /** #617: the Exec has no Corporation at the moment, so none gives them a home. */
  left_corporation?: true;
  /** #618: what is paid first when the money does not cover both; absent = the Lifestyle, as the book advises. */
  pay_first?: 'rent';
  /** #618: Death Saves rolled because the Lifestyle is not paid; `failed`: one of them was the last. */
  hunger?: { saves: number; failed?: true };
  /** #623: what the character still owes a hospital, and the month it is due in. */
  hospital_debts?: HospitalDebt[];
  /** #541 */
  trauma_team?: TraumaCoverage;
  /** #618: what the months brought, the newest last. */
  events?: LivingEvent[];
}

export const LIVING_ERRORS = Object.freeze({
  INVALID: 'Invalid Lifestyle',
  PAY_FIRST: 'Invalid choice of what to pay first',
  NO_TABLE: 'The Lifestyle table is not in the catalog. Import the Core Rulebook first.',
  UNKNOWN: 'That Lifestyle is not in the catalog',
  HOME_INVALID: 'Invalid home request',
  NO_HOMES: 'The housing table is not in the catalog. Import the Core Rulebook first.',
  HOME_UNKNOWN: 'That home is not in the catalog',
  LIVES_THERE: 'The character lives there already',
  OWNS_IT: 'The character owns that home already. Move in instead.',
  NO_RENT: 'This home cannot be rented',
  NOT_FOR_SALE: 'This home cannot be bought',
  NO_PRICE: 'The rulebook does not give a readable price for this home. Add it as a correction first.',
  NOT_FREE: 'This home has to be rented or bought first',
  TOO_MANY_HOMES: 'The character owns too many homes',
  NOT_EXEC: 'Only an Exec has a Corporation that gives a home',
});

export const LIVING_NAME_MAX = 200;
/** Invented cap. */
export const OWNED_HOMES_MAX = 20;
export const HUNGER_SAVES_MAX = 100_000;
export const HOSPITAL_DEBTS_MAX = 2;
export const DEBT_MAX = 1_000_000_000;
export const MONTH_PATTERN = '^2[0-9]{3}-(?:0[1-9]|1[0-2])$';
const MONTH_RE = new RegExp(MONTH_PATTERN);

const readName = (v: unknown): string | undefined =>
  (typeof v === 'string' ? capCodePoints(stripInvisible(v.slice(0, 1000).replace(/\s+/g, ' ')).trim(), LIVING_NAME_MAX) || undefined : undefined);
const readMonth = (v: unknown): { paid_through?: string } => (typeof v === 'string' && MONTH_RE.test(v) ? { paid_through: v } : {});

function readDebts(raw: unknown): HospitalDebt[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, HOSPITAL_DEBTS_MAX).flatMap((d) => {
    const [eb, due] = [ownValue(asObject(d), 'eb'), ownValue(asObject(d), 'due')];
    return typeof eb === 'number' && Number.isInteger(eb) && eb > 0 && eb <= DEBT_MAX && typeof due === 'string' && MONTH_RE.test(due) ? [{ eb, due }] : [];
  });
}

function readTraumaTeam(raw: unknown): TraumaCoverage | undefined {
  const o = asObject(raw);
  const tier = TRAUMA_TIERS.find((t) => t === ownValue(o, 'tier'));
  const next = [...TRAUMA_TIERS, 'none' as const].find((t) => t === ownValue(o, 'next'));
  const since = ownValue(o, 'since');
  return tier && { tier, ...(isGameDate(since) ? { since } : {}), ...readMonth(ownValue(o, 'paid_through')), ...(next && next !== tier ? { next } : {}) };
}

/** The stored record, cleaned; undefined when nothing of it can be read. */
export function readLiving(raw: unknown): Living | undefined {
  const o = asObject(raw);
  const [life, home] = [asObject(ownValue(o, 'lifestyle')), asObject(ownValue(o, 'home'))];
  const [lifeName, next, homeName] = [readName(ownValue(life, 'name')), readName(ownValue(life, 'next')), readName(ownValue(home, 'name'))];
  const tenure = TENURES.find((t) => t === ownValue(home, 'tenure'));
  const stored = ownValue(o, 'owned');
  const owned = Array.isArray(stored) ? stored.slice(0, OWNED_HOMES_MAX).flatMap((n) => readName(n) ?? []) : [];
  const [hunger, events] = [asObject(ownValue(o, 'hunger')), readLivingEvents(ownValue(o, 'events'))];
  const saves = ownValue(hunger, 'saves');
  const debts = readDebts(ownValue(o, 'hospital_debts'));
  const team = readTraumaTeam(ownValue(o, 'trauma_team'));
  const out: Living = {
    ...(lifeName ? { lifestyle: { name: lifeName, ...readMonth(ownValue(life, 'paid_through')), ...(next && next !== lifeName ? { next } : {}) } } : {}),
    ...(homeName && tenure ? { home: { name: homeName, tenure, ...readMonth(ownValue(home, 'paid_through')) } } : {}),
    ...(owned.length > 0 ? { owned } : {}),
    ...(ownValue(o, 'left_corporation') === true ? { left_corporation: true as const } : {}),
    ...(ownValue(o, 'pay_first') === 'rent' ? { pay_first: 'rent' as const } : {}),
    ...(typeof saves === 'number' && Number.isInteger(saves) && saves > 0 && saves <= HUNGER_SAVES_MAX
      ? { hunger: { saves, ...(ownValue(hunger, 'failed') === true ? { failed: true as const } : {}) } } : {}),
    ...(debts.length > 0 ? { hospital_debts: debts } : {}),
    ...(team ? { trauma_team: team } : {}),
    ...(events.length > 0 ? { events } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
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

export const HOME_ACTS = ['rent', 'buy', 'move'] as const;
export type HomeAct = typeof HOME_ACTS[number];
/** Who asks: a Corporation gives homes to an Exec only, by Teamwork rank. */
export interface Resident { role?: unknown; role_ability_rank?: unknown; role_ranks?: unknown }

/** The homes the Exec's Corporation offers now, by the highest rank reached; [] for anybody else, without a Corporation or without rows. */
export function corporateHomes(living: Living | undefined, who: Resident, rows: readonly EconomyRow[]): string[] {
  const rank = rankIn(who, 'Exec');
  if (rank === null || living?.left_corporation) return [];
  const reached = rows.filter((r): r is CorporateHomeRow => r.kind === 'corporate-home' && r.rank <= rank);
  return reached.reduce<CorporateHomeRow | undefined>((best, r) => (best && best.rank >= r.rank ? best : r), undefined)?.homes ?? [];
}

/** A stored name is cleaned (`readName`), the catalog's may not be. */
const same = (a: string, b: string): boolean => readName(a)?.toLowerCase() === readName(b)?.toLowerCase();
const isFree = (row: HousingRow): boolean => row.rent === null && row.price === null && !row.corporate;

/** The record after moving, with what it costs now, or the fixed text it is refused with. A month's rent is due at once (Core PDF p.379). */
export function moveHome(living: Living | undefined, act: HomeAct, row: HousingRow, who: Resident, rows: readonly EconomyRow[]): { living: Living; cost: number } | string {
  const [home, owned] = [living?.home, living?.owned ?? []];
  const [here, mine] = [home !== undefined && same(home.name, row.name), owned.some((n) => same(n, row.name))];
  const into = (tenure: Tenure, cost: number): { living: Living; cost: number } | string => {
    const left = [...owned.filter((n) => tenure !== 'owned' || !same(n, row.name)), ...(home?.tenure === 'owned' && !here ? [home.name] : [])];
    if (left.length > OWNED_HOMES_MAX) return LIVING_ERRORS.TOO_MANY_HOMES;
    const { owned: _dropped, ...rest } = living ?? {};
    return { living: { ...rest, home: { name: row.name, tenure }, ...(left.length > 0 ? { owned: left } : {}) }, cost };
  };
  if (mine && act !== 'move') return LIVING_ERRORS.OWNS_IT;
  const offered = corporateHomes(living, who, rows).some((n) => same(n, row.name));
  if (here && act === 'move' && home?.tenure === 'rented' && offered) return into('corporate', 0); // the Corporation takes over the rent
  if (here && (act !== 'buy' || home?.tenure === 'owned')) return LIVING_ERRORS.LIVES_THERE;
  if (act === 'rent') return row.rent === null ? LIVING_ERRORS.NO_RENT : into('rented', row.rent);
  if (act === 'buy') return row.price === undefined ? LIVING_ERRORS.NO_PRICE : row.price === null ? LIVING_ERRORS.NOT_FOR_SALE : into('owned', row.price);
  if (mine) return into('owned', 0);
  if (offered) return into('corporate', 0);
  return isFree(row) ? into('none', 0) : LIVING_ERRORS.NOT_FREE;
}

/** A higher Teamwork rank improves the corporate home the Exec lives in; the first one when there is a choice. Who is no Exec has none. */
export function followRank(living: Living | undefined, who: Resident, rows: readonly EconomyRow[]): Living | undefined {
  if (living && !hasRole(who, 'Exec')) {
    const { left_corporation: _was, ...rest } = living;
    if (rest.home?.tenure === 'corporate') delete rest.home;
    return rest;
  }
  if (living?.home?.tenure !== 'corporate') return living;
  const homes = corporateHomes(living, who, rows);
  if (homes.length === 0 || homes.some((n) => same(n, living.home!.name))) return living;
  return { ...living, home: { name: homes[0], tenure: 'corporate' } };
}

/** The Exec left their Corporation, which ends the corporate home, or joined another, which offers one again (Core PDF p.154). */
export function withCorporation(living: Living | undefined, member: boolean): Living {
  const { left_corporation: _was, ...rest } = living ?? {};
  if (member) return rest;
  if (rest.home?.tenure === 'corporate') delete rest.home;
  return { ...rest, left_corporation: true };
}

/** #623: a hospital bill that was put off; what is overdue is one debt, and what is not yet another. */
export function withDebt(living: Living | undefined, eb: number, due: string): Living {
  const debts = [...(living?.hospital_debts ?? []), { eb, due }];
  const sum = (part: readonly HospitalDebt[]): HospitalDebt[] => (part.length === 0 ? []
    : [{ eb: Math.min(DEBT_MAX, part.reduce((all, d) => all + d.eb, 0)), due: part.map((d) => d.due).sort()[0] }]);
  return { ...living, hospital_debts: [...sum(debts.filter((d) => d.due < due)), ...sum(debts.filter((d) => d.due >= due))] };
}

/** What the home costs each month: 0 when owned, corporate or free, null when the catalog does not say. */
export function monthlyRent(home: CharacterHome, rows: readonly EconomyRow[]): number | null {
  return home.tenure === 'rented' ? housingRow(rows, home.name)?.rent ?? null : 0;
}

/** As the GM reads it: the tier that is paid for now, with what it covers, and the home. */
export function livingForGM(raw: unknown, rows: readonly EconomyRow[], since?: string, owes = true): Record<string, unknown> | undefined {
  const living = readLiving(raw);
  if (!living) return undefined;
  const { lifestyle, home, owned, left_corporation, hunger, hospital_debts, trauma_team: team } = living;
  const events = (living.events ?? []).filter((e) => since === undefined || Date.parse(e.at) > Date.parse(since));
  const row = lifestyle && lifestyleRow(rows, lifestyle.name);
  const rent = home && monthlyRent(home, rows);
  const month = team && traumaTeamRow(rows, team.tier)?.cost;
  return {
    ...(team ? { trauma_team: {
      tier: TIER_TEXT[team.tier], ...(month === undefined ? {} : { monthly_cost: month }), surgery: surgeryIncluded(team.tier) ? 'included' : 'costs what a hospital charges',
      ...(team.next ? { from_next_month: team.next === 'none' ? 'no coverage, it ends with this month' : TIER_TEXT[team.next] } : {}),
    } } : {}),
    ...(lifestyle ? { lifestyle: { name: lifestyle.name, ...(row ? { covers: row.description, monthly_cost: row.cost } : {}), ...(lifestyle.next ? { from_next_month: lifestyle.next } : {}) } } : {}),
    ...(home ? { home: { name: home.name, tenure: home.tenure, ...(typeof rent === 'number' ? { monthly_rent: rent } : {}) } } : {}),
    ...(owned ? { owns_but_does_not_live_in: owned } : {}),
    ...(left_corporation ? { without_corporation: true } : {}),
    ...(owes && hospital_debts ? { owes_the_hospital: hospital_debts.map((d) => ({ eb: d.eb, due_month: d.due })) } : {}),
    ...(hunger ? { starving: hunger.failed ? 'died of it' : true } : {}),
    ...(events.length > 0 ? { just_happened: events.map((e) => ({ date: e.date, what: livingEventText(e) })) } : {}),
  };
}
