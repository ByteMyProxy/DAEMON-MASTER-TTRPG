/**
 * #622: making a living (Core Rulebook PDF p.382-386). Pure, server and UI. What a job pays goes by its danger; whoever has a whole
 * week free can hustle: a d6 on the table of their Role, paid by their Role Ability rank. The rows are the player's import; what
 * they do not say is refused with a fixed text (#252).
 */
import type { EconomyRow, HustleResult, HustleRow } from '../types/gamedata.js';
import type { Mission, MissionState } from '../types/mission.js';
import { DANGER_TIERS, type DangerTier } from '../types/gamedata.js';

export const HUSTLE_HOURS = 7 * 24;
/** Invented cap of what the GM enters. */
export const JOB_PAY_MAX = 1_000_000;

export const JOB_ERRORS = Object.freeze({
  DANGER: 'danger must be one of: easy, typical, dangerous',
  NO_PAY: 'What a job of this danger pays is not in the catalog: import the Core Rulebook first',
  PAY: `pay must be a whole number of eurobucks from 0 to ${JOB_PAY_MAX}`,
  PAY_FIXED: 'A finished job pays what its danger sets: leave the pay out',
  PAY_NEEDED: 'This job has no danger tier: enter what it pays',
  NO_CHARACTER: 'This campaign has no character to hustle',
  NO_ROLE: 'The character has no Role to hustle with',
  NO_RANK: 'The character has no Role Ability rank from 1 to 10',
  NO_TABLE: 'The hustle table of this Role is not in the catalog: import the Core Rulebook first',
});

export const DANGER_LABELS: Readonly<Record<DangerTier, string>> = { easy: 'Easy job', typical: 'Typical job', dangerous: 'Dangerous job' };

export const isDanger = (v: unknown): v is DangerTier => DANGER_TIERS.some((t) => t === v);

/** What a job of this danger pays per person; undefined without the row. */
export function jobPay(rows: readonly EconomyRow[], danger: DangerTier): number | undefined {
  for (const r of rows) if (r.kind === 'job-pay' && r.danger === danger) return r.pay;
  return undefined;
}

/** What the GM and the player see of a job under way: nothing of what the mission still hides. */
export type JobView = Pick<Mission, 'id' | 'name' | 'type' | 'fixer' | 'danger' | 'pay'>;
export const jobView = ({ id, name, type, fixer, danger, pay }: Mission): JobView => ({ id, name, type, fixer, ...(danger ? { danger } : {}), ...(pay !== undefined ? { pay } : {}) });

/** How many finished jobs the GM is told about, so that none is paid again (invented). */
const ENDED_FOR_GM = 10;
export interface JobsForGM { jobs: Omit<JobView, 'id'>[]; ended: { name: string; success: boolean; paid: number }[] }
/** The jobs under way and the newest ones the app has settled, as the GM reads them. */
export function jobsForGM({ active_missions, completed }: MissionState): JobsForGM {
  return {
    jobs: active_missions.map(jobView).map(({ id: _id, name, fixer, ...job }) => ({ ...job, name: plainText(name), fixer: plainText(fixer) })),
    ended: completed.flatMap((m) => (m.paid === undefined ? [] : [{ name: plainText(m.name), success: m.status === 'completed', paid: m.paid }])).slice(-ENDED_FOR_GM),
  };
}

export interface Hustler { role?: unknown; role_ability_rank?: unknown }
/** The table of the character's Role and the column their rank pays by, or the fixed text it is refused with. */
export function hustleFor(who: Hustler, rows: readonly EconomyRow[]): { row: HustleRow; band: number } | string {
  if (typeof who.role !== 'string' || who.role === '') return JOB_ERRORS.NO_ROLE;
  const rank = who.role_ability_rank;
  if (typeof rank !== 'number' || !Number.isInteger(rank) || rank < 1 || rank > 10) return JOB_ERRORS.NO_RANK;
  const row = rows.find((r): r is HustleRow => r.kind === 'hustle' && r.role === who.role);
  const band = row ? row.bands.findIndex((b) => b.from <= rank && rank <= b.to) : -1;
  return row && band >= 0 ? { row, band } : JOB_ERRORS.NO_TABLE;
}

/** What the d6 gives in that column. */
export function hustleResult({ row, band }: { row: HustleRow; band: number }, roll: number): { text: string; eb: number } {
  const result: HustleResult = row.results[roll - 1];
  return { text: result.text, eb: result.pay[band] };
}

/** Mission texts are stored HTML-encoded; this gives them back as text, for what does not render HTML. */
export const plainText = (s: string): string => s.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&');
