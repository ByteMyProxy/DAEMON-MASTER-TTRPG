/**
 * The in-game date (#618). A moment is `YYYY-MM-DDTHH`, stored in `campaigns.game_time`; the hour only counts passing hours, what
 * time of day it is stays the GM's. Pure: server and UI. Two moments compare as strings.
 */
export const CLOCK_ERRORS = Object.freeze({
  DATE: 'date must be a day from 2000-01-01 to 2999-12-31',
  MOVED: 'The in-game date has changed since. Look again before you let time pass.',
  UNPAID: 'Pay what is due before you change the date',
  DAYS: 'days must be 1-31',
});

/** Where a campaign starts until somebody says otherwise (invented day, in the year the Core Rulebook plays in). */
export const START_OF_GAME = '2045-01-01T08';
/** The most days the GM can skip at once (invented). */
export const GM_DAYS_MAX = 31;
const HOUR_MS = 3_600_000;
const DATE_RE = /^2[0-9]{3}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])$/;
const TIME_RE = /^(2[0-9]{3}-[0-9]{2}-[0-9]{2})T(?:[01][0-9]|2[0-3])$/;

const msOf = (time: string): number => Date.parse(`${time}:00:00Z`);

export const isGameDate = (v: unknown): v is string =>
  typeof v === 'string' && DATE_RE.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

/** A stored moment; anything else is the start of the game. */
export function readGameTime(raw: unknown): string {
  const day = typeof raw === 'string' ? TIME_RE.exec(raw)?.[1] : undefined;
  return day !== undefined && isGameDate(day) ? raw as string : START_OF_GAME;
}

/** Never past the last year there is a date for. */
export function addHours(time: string, hours: number): string {
  const later = new Date(msOf(time) + hours * HOUR_MS).toISOString().slice(0, 13);
  return TIME_RE.test(later) ? later : '2999-12-31T23';
}

export const dateOf = (time: string): string => time.slice(0, 10);
export const monthOf = (time: string): string => time.slice(0, 7);
export const nextMonth = (month: string): string => addHours(`${month}-01T00`, 31 * 24).slice(0, 7);
/** Hours from one moment to the start of a later day, at least 1. */
export const hoursUntil = (time: string, date: string): number => Math.max(1, Math.round((msOf(`${date}T00`) - msOf(time)) / HOUR_MS));

/** The days that begin after `from`, up to `to`, in order. */
export function daysBegun(from: string, to: string): string[] {
  const days: string[] = [];
  // The calendar's last day is followed by itself
  for (let d = addHours(`${dateOf(from)}T00`, 24); d <= to && dateOf(d) > (days.at(-1) ?? dateOf(from)); d = addHours(d, 24)) days.push(dateOf(d));
  return days;
}

export const daysBetween = (from: string, to: string): number => Math.round((msOf(`${to}T00`) - msOf(`${from}T00`)) / (24 * HOUR_MS));

export function dateText(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}
