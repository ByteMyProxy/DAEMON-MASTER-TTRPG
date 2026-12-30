/**
 * What a month costs and what happens when it is not paid (#618, Core Rulebook PDF p.106, p.378), one day at a time. Rent and Lifestyle
 * are due when a month begins, then what is owed to a hospital (#623, p.226), which stays due until it is paid; unpaid rent means eviction on the next day; an unpaid Lifestyle has a week, then every day begins with a
 * Death Save. Trauma Team coverage (#541) is paid last and only when everything else was; else it ends, and nothing is owed. Costs come from the `economy` rows (#252). Pure: server and UI; the caller moves the money and rolls the dice.
 */
import type { EconomyRow } from '../types/gamedata.js';
import { daysBegun, daysBetween, monthOf, nextMonth } from './calendar.js';
import { housingRow, lifestyleRow, readLiving, withDebt, type Living } from './living.js';
import { TIER_TEXT, traumaTeamRow, type TraumaCoverage } from './traumaTeam.js';
import { BILLS, LIVING_EVENTS_MAX, type BillKind, type LivingEvent } from './livingEvents.js';

/** Core Rulebook PDF p.378: a week to pay for the Lifestyle. */
export const GRACE_DAYS = 7;

export const BILL_ERRORS = Object.freeze({
  INVALID: 'Invalid bill',
  NOTHING_DUE: 'Nothing is due',
  UNKNOWN: 'The catalog does not say what this costs',
  NO_CAMPAIGN: 'Months only pass in a campaign',
});

/** `eb` null: the catalog does not say. */
export interface Bill { what: BillKind; name: string; eb: number | null }

/** What is due in this month and not paid. No `paid_through` = the month under way is paid. Whoever died of hunger owes nothing. */
export function dueBills(living: Living | undefined, month: string, rows: readonly EconomyRow[]): Bill[] {
  if (living?.hunger?.failed) return [];
  const { lifestyle, home, trauma_team: team } = living ?? {};
  const cover = team?.next ?? team?.tier;
  const due = (through: string | undefined): boolean => through !== undefined && through < month;
  const tier = lifestyle?.next ?? lifestyle?.name;
  const owed = (living?.hospital_debts ?? []).filter((d) => d.due <= month).reduce((sum, d) => sum + d.eb, 0);
  return [
    ...(tier !== undefined && due(lifestyle?.paid_through) ? [{ what: 'lifestyle' as const, name: tier, eb: lifestyleRow(rows, tier)?.cost ?? null }] : []),
    ...(home?.tenure === 'rented' && due(home.paid_through) ? [{ what: 'rent' as const, name: home.name, eb: housingRow(rows, home.name)?.rent ?? null }] : []),
    ...(owed > 0 ? [{ what: 'hospital' as const, name: '', eb: owed }] : []), // #623
    ...(cover !== undefined && cover !== 'none' && due(team?.paid_through) ? [{ what: 'trauma_team' as const, name: TIER_TEXT[cover], eb: traumaTeamRow(rows, cover)?.cost ?? null }] : []),
  ];
}

function paid(living: Living, bill: Bill, month: string): Living {
  if (bill.what === 'rent') return { ...living, home: { ...living.home!, paid_through: month } };
  if (bill.what === 'hospital') {
    const { hospital_debts = [], ...rest } = living;
    const later = hospital_debts.filter((d) => d.due > month);
    return { ...rest, ...(later.length > 0 ? { hospital_debts: later } : {}) };
  }
  if (bill.what === 'trauma_team') {
    const { next, ...team } = living.trauma_team!;
    return { ...living, trauma_team: { ...team, ...(next && next !== 'none' ? { tier: next } : {}), paid_through: month } };
  }
  const { hunger: _over, ...rest } = living;
  return { ...rest, lifestyle: { name: bill.name, paid_through: month } };
}

/** The month under way written on whatever has no month yet. */
function stamped(living: Living, month: string): Living {
  const { lifestyle, home, trauma_team: team } = living;
  return {
    ...living,
    ...(lifestyle ? { lifestyle: { paid_through: month, ...lifestyle } } : {}),
    ...(home?.tenure === 'rented' ? { home: { paid_through: month, ...home } } : {}),
    ...(team ? { trauma_team: { paid_through: month, ...team } } : {}),
  };
}

function withoutTeam(living: Living): Living {
  const { trauma_team: _ended, ...rest } = living;
  return rest;
}

/** The first day of the oldest month the Lifestyle was not paid for. */
const hungrySince = (living: Living, month: string): string | null => {
  const through = living.lifestyle?.paid_through;
  return through !== undefined && through < month ? `${nextMonth(through)}-01` : null;
};

const withEvents = (living: Living, events: readonly LivingEvent[]): Living =>
  (events.length === 0 ? living : { ...living, events: [...(living.events ?? []), ...events].slice(-LIVING_EVENTS_MAX) });

export interface DeathSaveRoll { roll: number; target: number; survived: boolean }
export interface Settled { living: Living; charges: { bill: Bill; date: string; eb: number }[]; events: LivingEvent[] }

/**
 * The days that begin after `from`, up to `to`. `save(rolls)` rolls a Death Save after so many earlier ones for hunger, null when nobody
 * knows the BODY; without `save` nobody is asked for one (#540: in stasis). Whoever died of hunger is billed no more.
 */
export function settleDays(
  start: Living, from: string, to: string, balance: number, rows: readonly EconomyRow[], save: ((rolls: number) => DeathSaveRoll | null) | undefined, at: string,
): Settled {
  let living = stamped(start, monthOf(from));
  let left = balance;
  const [charges, events]: [Settled['charges'], LivingEvent[]] = [[], []];
  for (const date of daysBegun(from, to)) {
    if (living.hunger?.failed) break;
    const month = monthOf(date);
    const team = living.trauma_team;
    if (team?.next === 'none' && team.paid_through! < month) {
      events.push({ date, what: 'trauma_team', name: TIER_TEXT[team.tier], at, kind: 'lapsed' });
      living = withoutTeam(living);
    }
    const due = dueBills(living, month, rows);
    for (const bill of due.filter((b) => b.eb === null)) { // on whatever day the catalog lost it
      events.push({ date, what: bill.what, name: bill.name, at, kind: 'unknown' });
      living = paid(living, bill, month);
    }
    if (date.endsWith('-01')) {
      const order: readonly BillKind[] = living.pay_first === 'rent' ? ['rent', ...BILLS.filter((b) => b !== 'rent')] : BILLS; // food and a roof before old bills
      due.sort((a, b) => order.indexOf(a.what) - order.indexOf(b.what));
      let short = false;
      for (const bill of due) {
        if (bill.eb === null) continue;
        const about = { date, what: bill.what, name: bill.name, at };
        if (bill.what === 'trauma_team' && (short || bill.eb > left)) { // the money may be needed for what is still open; buying again costs the same
          events.push({ ...about, kind: 'lapsed', eb: bill.eb });
          living = withoutTeam(living);
          continue;
        }
        if (bill.eb > left) { short = true; events.push({ ...about, kind: 'unpaid', eb: bill.eb }); continue; }
        else {
          left -= bill.eb;
          charges.push({ bill, date, eb: bill.eb });
          events.push({ ...about, kind: 'paid', eb: bill.eb });
        }
        living = paid(living, bill, month);
      }
    } else if (due.some((b) => b.what === 'rent' && b.eb !== null)) {
      events.push({ date, kind: 'evicted', name: living.home!.name, at });
      const { home: _gone, ...rest } = living;
      living = rest;
    }
    const since = hungrySince(living, month);
    if (since === null || daysBetween(since, date) < GRACE_DAYS || !save) continue;
    const saves = living.hunger?.saves ?? 0;
    const rolled = save(saves);
    events.push({ date, kind: 'death_save', ...(rolled ?? {}), at });
    if (rolled) living = { ...living, hunger: { saves: saves + 1, ...(rolled.survived ? {} : { failed: true as const }) } };
  }
  return { living: withEvents(living, events), charges, events };
}

/** The first day something cannot be paid or hunger asks for a Death Save: time stops there, so that the player can do something about it. */
export function firstStop(living: Living, from: string, to: string, balance: number, rows: readonly EconomyRow[], saves = true): string | undefined {
  return settleDays(living, from, to, balance, rows, saves ? () => null : undefined, '').events.find((e) => e.kind === 'unpaid' || e.kind === 'death_save')?.date;
}

/** Pays late, for the month under way (months without food are no debt), or says why not. */
export function payLate(living: Living | undefined, what: BillKind, date: string, rows: readonly EconomyRow[], at: string): { living: Living; bill: Bill; eb: number } | string {
  const now = monthOf(date);
  // #623: with nothing overdue a hospital debt can be paid before it is due
  const early = what === 'hospital' && !(living?.hospital_debts ?? []).some((d) => d.due <= now);
  const month = early ? '9999-12' : now;
  const bill = dueBills(living, month, rows).find((b) => b.what === what);
  if (!living || !bill) return BILL_ERRORS.NOTHING_DUE;
  if (bill.eb === null) return BILL_ERRORS.UNKNOWN;
  return { living: withEvents(paid(living, bill, month), [{ date, kind: 'paid', what, name: bill.name, eb: bill.eb, at }]), bill, eb: bill.eb };
}

/** The open bills as the GM reads them (undefined: none). */
export function unpaidForGM(raw: unknown, date: string, rows: readonly EconomyRow[]): { bill: string; name?: string; eb?: number }[] | undefined {
  const due = dueBills(readLiving(raw), monthOf(date), rows);
  return due.length > 0 ? due.map((b) => ({ bill: b.what, ...(b.name === '' ? {} : { name: b.name }), ...(b.eb === null ? {} : { eb: b.eb }) })) : undefined;
}

/** Another campaign, another calendar: the month under way there is paid, and nothing is owed. */
export function withoutMonths<T extends { living?: Living }>(character: T): T {
  const living = readLiving(character.living);
  if (!living) return character;
  const { events: _events, hunger: _hunger, hospital_debts: _debts, ...rest } = living;
  return { ...character, living: undated(rest) };
}

/** The same record with the month under way paid, whatever month that is; whoever died of hunger stays dead. With `month`, the new one, what a hospital is owed is due after it (#623). */
export function undated(living: Living, month?: string): Living {
  const { lifestyle, home, hunger, hospital_debts: debts = [], trauma_team: team, ...rest } = living;
  const cover = ({ since: _since, paid_through: _month, ...kept }: TraumaCoverage): TraumaCoverage => kept;
  const without = <T extends { paid_through?: string }>({ paid_through: _month, ...rest }: T) => rest;
  const owed = debts.reduce((sum, d) => sum + d.eb, 0);
  return { ...(month !== undefined && owed > 0 ? withDebt(rest, owed, nextMonth(month)) : rest), ...(hunger?.failed ? { hunger } : {}), ...(lifestyle ? { lifestyle: without(lifestyle) } : {}), ...(home ? { home: without(home) } : {}), ...(team ? { trauma_team: cover(team) } : {}) };
}
