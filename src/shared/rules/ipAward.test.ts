import { describe, it, expect } from 'vitest';
import { IP_AWARD_ERRORS, IP_STEPS, readIpAward } from './ipAward.js';

describe('readIpAward (#628)', () => {
  it('takes up to two playstyles and the group column, at every step', () => {
    expect(readIpAward({ warrior_ip: 40, explorer_ip: 30, group_ip: 20, total_ip: 90, notes: 'x', session_id: 's' }))
      .toEqual({ columns: { warrior_ip: 40, explorer_ip: 30, group_ip: 20 }, total: 90 });
    for (const step of IP_STEPS) {
      expect(readIpAward({ group_ip: step, total_ip: step })).toEqual({ columns: { group_ip: step }, total: step });
      expect(readIpAward({ socializer_ip: step, total_ip: step })).toEqual({ columns: { socializer_ip: step }, total: step });
    }
  });

  it.each([0, -10, 5, 15, 90, 10.5, NaN, Infinity, '20', null, true, [20]])('refuses %j as a column', (value) => {
    for (const key of ['warrior_ip', 'group_ip']) expect(readIpAward({ [key]: value, total_ip: 20 })).toBe(IP_AWARD_ERRORS.STEP);
  });

  it('refuses three playstyles, no column, and a total that is not the sum', () => {
    expect(readIpAward({ warrior_ip: 10, socializer_ip: 10, explorer_ip: 10, total_ip: 30 })).toBe(IP_AWARD_ERRORS.PLAYSTYLES);
    expect(readIpAward({ total_ip: 20 })).toBe(IP_AWARD_ERRORS.EMPTY);
    for (const total_ip of [undefined, 0, 50, -40, '40', null]) expect(readIpAward({ warrior_ip: 40, total_ip })).toBe(IP_AWARD_ERRORS.TOTAL);
  });

  it('reads own keys only, and nothing but an object', () => {
    expect(readIpAward(Object.create({ warrior_ip: 40, total_ip: 40 }))).toBe(IP_AWARD_ERRORS.EMPTY);
    for (const raw of [null, undefined, 'x', 5, [40]]) expect(readIpAward(raw)).toBe(IP_AWARD_ERRORS.EMPTY);
  });
});
