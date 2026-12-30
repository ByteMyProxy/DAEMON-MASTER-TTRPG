/**
 * #541: Trauma Team coverage (Core Rulebook PDF p.224-225): what a tier costs each month and what a call costs on top. The prices are rows of the
 * services list of the player's own rulebook, read at use time (#252). The months go through `settlement.ts`. Pure: server and UI.
 */
import type { EconomyRow, ServiceRow } from '../types/gamedata.js';
import { monthOf } from './calendar.js';
import type { Living } from './living.js';
import { hospitalBill } from './services.js';

export const TRAUMA_TIERS = ['silver', 'executive'] as const;
export type TraumaTier = typeof TRAUMA_TIERS[number];
export const TIER_TEXT: Readonly<Record<TraumaTier, string>> = { silver: 'Silver', executive: 'Executive' };

/** `paid_through`: the last month paid for (`YYYY-MM`); absent = the month under way. `next`: what the character changes to when it is over. */
export interface TraumaCoverage { tier: TraumaTier; since?: string; paid_through?: string; next?: TraumaTier | 'none' }

export const TRAUMA_TEAM_ERRORS = Object.freeze({
  INVALID: 'tier must be "silver", "executive" or "none"',
  NO_PRICE: 'What Trauma Team costs is not in the catalog. Import the Core Rulebook first.',
  NOT_COVERED: 'The character has no Trauma Team coverage',
});

const ROW_RE = /^trauma ?team ?\( ?(silver|executive) ?\)/i;
/** The month of a tier on the services list. */
export const traumaTeamRow = (rows: readonly EconomyRow[], tier: TraumaTier): ServiceRow | undefined =>
  rows.find((r): r is ServiceRow => r.kind === 'service' && r.per === 'month' && ROW_RE.exec(r.name)?.[1].toLowerCase() === tier);

/**
 * The record after the player chose, with what it costs now, or the fixed text it is refused with. Without coverage the month under way is
 * paid at once; another tier, or none, begins with the next month.
 */
export function changeCoverage(living: Living | undefined, wanted: TraumaTier | 'none', date: string | null, rows: readonly EconomyRow[]): { living: Living; eb: number } | string {
  const now = living?.trauma_team;
  if (!now) {
    if (wanted === 'none') return TRAUMA_TEAM_ERRORS.NOT_COVERED;
    const row = traumaTeamRow(rows, wanted);
    if (!row) return TRAUMA_TEAM_ERRORS.NO_PRICE;
    return { living: { ...living, trauma_team: { tier: wanted, ...(date === null ? {} : { since: date, paid_through: monthOf(date) }) } }, eb: row.cost };
  }
  const { next: _was, ...kept } = now;
  if (wanted === now.tier) return { living: { ...living, trauma_team: kept }, eb: 0 };
  if (wanted !== 'none' && !traumaTeamRow(rows, wanted)) return TRAUMA_TEAM_ERRORS.NO_PRICE;
  return { living: { ...living, trauma_team: { ...kept, next: wanted } }, eb: 0 };
}

/** Both tiers bring the team; only Executive includes Treatments that need Surgery. */
export const surgeryIncluded = (tier: TraumaTier): boolean => tier === 'executive';

/** What a Treatment on a call costs on top of the month (#542): Surgery for Silver what a hospital takes for that DV; a string says why nobody knows. */
export function traumaCharge(rows: readonly EconomyRow[], tier: TraumaTier, { surgery, dv }: { surgery: boolean; dv: number }): number | string {
  if (!surgery || surgeryIncluded(tier)) return 0;
  const bill = hospitalBill(rows, { dv, nights: 0 });
  return typeof bill === 'string' ? bill : bill.treatment;
}
