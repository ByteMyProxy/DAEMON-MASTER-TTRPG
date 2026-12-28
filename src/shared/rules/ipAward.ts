/**
 * #628: what one session's Improvement Points can be. House rule (#225): the top two playstyles of the session plus the group column, summed.
 * The GM may set a column higher or lower than what was logged, so a column only has to be a step of the table. Pure, server and UI.
 */
import { asObject, ownValue } from '../utils/rawObject.js';

export const IP_PLAYSTYLES = ['warrior', 'socializer', 'explorer', 'roleplayer'] as const;
export type IpPlaystyle = (typeof IP_PLAYSTYLES)[number];
export const isIpPlaystyle = (v: unknown): v is IpPlaystyle => (IP_PLAYSTYLES as readonly unknown[]).includes(v);

export const IP_STEPS = [10, 20, 30, 40, 50, 60, 70, 80] as const;
export type IpStep = (typeof IP_STEPS)[number];
export const isIpStep = (v: unknown): v is IpStep => (IP_STEPS as readonly unknown[]).includes(v);

export const MAX_AWARD_PLAYSTYLES = 2;

export const IP_AWARD_ERRORS = Object.freeze({
  STEP: 'Each I.P. column is a step of the table: 10 to 80, in tens',
  PLAYSTYLES: 'At most two playstyles count for one session',
  EMPTY: 'Choose a playstyle or the group result',
  TOTAL: 'total_ip has to be the sum of the columns',
  AWARDED: 'This session has its I.P. already',
});

export type IpAwardColumns = Partial<Record<`${IpPlaystyle | 'group'}_ip`, IpStep>>;
export interface IpAward { columns: IpAwardColumns; total: number }

/** A request as an award, or the text it is refused with. Untrusted input. */
export function readIpAward(raw: unknown): IpAward | string {
  const body = asObject(raw);
  const columns: IpAwardColumns = {};
  let playstyles = 0;
  let total = 0;
  for (const name of [...IP_PLAYSTYLES, 'group'] as const) {
    const value = ownValue(body, `${name}_ip`);
    if (value === undefined) continue;
    if (!isIpStep(value)) return IP_AWARD_ERRORS.STEP;
    if (name !== 'group') playstyles += 1;
    columns[`${name}_ip`] = value;
    total += value;
  }
  if (playstyles > MAX_AWARD_PLAYSTYLES) return IP_AWARD_ERRORS.PLAYSTYLES;
  if (total === 0) return IP_AWARD_ERRORS.EMPTY;
  return ownValue(body, 'total_ip') === total ? { columns, total } : IP_AWARD_ERRORS.TOTAL;
}
