// #622: job pay and the weekly hustle, on invented [EXAMPLE] rows.
import { describe, it, expect } from 'vitest';
import { JOB_ERRORS, hustleFor, hustleResult, isDanger, jobPay, jobView } from './jobs.js';
import { SYN_ECONOMY, SYN_HUSTLE_SOLO } from '../data/__fixtures__/syntheticCatalog.js';
import type { Mission } from '../types/mission.js';

describe('jobPay', () => {
  it('is the row of that danger, and nothing without it', () => {
    expect((['easy', 'typical', 'dangerous'] as const).map((d) => jobPay(SYN_ECONOMY, d))).toEqual([310, 620, 1430]);
    expect(jobPay(SYN_ECONOMY.filter((r) => r.kind !== 'job-pay'), 'easy')).toBeUndefined();
    expect([isDanger('typical'), isDanger('toString'), isDanger(undefined)]).toEqual([true, false, false]);
  });
});

describe('hustleFor', () => {
  const solo = (rank: unknown) => hustleFor({ role: 'Solo', role_ability_rank: rank }, SYN_ECONOMY);
  it('pays by the band the rank falls in', () => {
    expect([1, 3, 4, 8, 9, 10].map((rank) => { const h = solo(rank); return typeof h === 'string' ? h : hustleResult(h, 6).eb; })).toEqual([36, 36, 66, 66, 96, 96]);
    const h = solo(1);
    expect(typeof h !== 'string' && hustleResult(h, 2)).toEqual({ text: SYN_HUSTLE_SOLO.results[1].text, eb: 0 });
  });
  it.each([
    ['no Role', {}, JOB_ERRORS.NO_ROLE], ['no rank', { role: 'Solo' }, JOB_ERRORS.NO_RANK], ['rank 0', { role: 'Solo', role_ability_rank: 0 }, JOB_ERRORS.NO_RANK],
    ['rank 11', { role: 'Solo', role_ability_rank: 11 }, JOB_ERRORS.NO_RANK], ['a Role without a table', { role: 'Media', role_ability_rank: 4 }, JOB_ERRORS.NO_TABLE],
  ])('%s: a fixed text, never an invented amount', (_what, who, text) => {
    expect(hustleFor(who, SYN_ECONOMY)).toBe(text);
  });
});

it('jobView shows nothing the mission still hides', () => {
  const mission = { id: 'm', name: 'n', type: 'sabotage', fixer: 'f', danger: 'easy', pay: 5, objectives: [{ description: 'secret' }], npcs: [{ hidden_info: ['x'] }], complications: [] } as unknown as Mission;
  expect(jobView(mission)).toEqual({ id: 'm', name: 'n', type: 'sabotage', fixer: 'f', danger: 'easy', pay: 5 });
});
