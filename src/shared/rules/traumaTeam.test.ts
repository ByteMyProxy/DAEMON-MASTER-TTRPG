// #541: Trauma Team coverage and its months. Invented [EXAMPLE] rows and prices.
import { describe, expect, it } from 'vitest';
import { SYN_ECONOMY } from '../data/__fixtures__/syntheticCatalog.js';
import type { EconomyRow } from '../types/gamedata.js';
import { livingForGM, readLiving, type Living } from './living.js';
import { livingEventText } from './livingEvents.js';
import { dueBills, firstStop, settleDays, undated, withoutMonths } from './settlement.js';
import { TRAUMA_TEAM_ERRORS, changeCoverage, chargedDv, traumaTeamRow } from './traumaTeam.js';

const ROWS = SYN_ECONOMY; // Silver 85, Executive 145
const FOOD = '[EXAMPLE] Dry Rations'; // 70
const SHED = '[EXAMPLE] Shed'; // 660
const JAN = '2045-01';
const all: Living = {
  lifestyle: { name: FOOD, paid_through: JAN }, home: { name: SHED, tenure: 'rented', paid_through: JAN },
  trauma_team: { tier: 'silver', since: '2045-01-05', paid_through: JAN },
};
const settle = (living: Living, balance: number, to = '2045-02-02T00', rows: readonly EconomyRow[] = ROWS) => settleDays(living, '2045-01-31T00', to, balance, rows, () => null, '2026-01-01T00:00:00Z');
const kinds = (s: { events: { kind: string; what?: string }[] }) => s.events.map((e) => `${e.kind} ${e.what}`);

describe('choosing', () => {
  it('without coverage the month under way is paid now; a change or an end comes with the next month and can be taken back', () => {
    const bought = changeCoverage(undefined, 'silver', '2045-01-05', ROWS);
    expect(bought).toEqual({ living: { trauma_team: all.trauma_team }, eb: 85 });
    expect(changeCoverage({}, 'executive', null, ROWS)).toEqual({ living: { trauma_team: { tier: 'executive' } }, eb: 145 });
    const more = changeCoverage(all, 'executive', '2045-01-09', ROWS) as { living: Living; eb: number };
    expect([more.eb, more.living.trauma_team]).toEqual([0, { ...all.trauma_team, next: 'executive' }]);
    expect(changeCoverage(more.living, 'silver', '2045-01-09', [])).toEqual({ living: all, eb: 0 });
    expect(changeCoverage(all, 'none', '2045-01-09', [])).toEqual({ living: { ...all, trauma_team: { ...all.trauma_team, next: 'none' } }, eb: 0 });
  });

  it('a price the catalog lacks is refused, so is ending what is not there', () => {
    for (const living of [undefined, all]) expect(changeCoverage(living, 'executive', null, [])).toBe(TRAUMA_TEAM_ERRORS.NO_PRICE);
    expect(changeCoverage({}, 'none', null, ROWS)).toBe(TRAUMA_TEAM_ERRORS.NOT_COVERED);
    expect(traumaTeamRow([{ name: 'Trauma Team (Silver)', kind: 'service', cost: 1 }], 'silver')).toBeUndefined(); // no month
  });
});

describe('the months', () => {
  it('is paid on the 1st, after food and roof, once; the noted tier begins with it', () => {
    const s = settle({ ...all, trauma_team: { ...all.trauma_team!, next: 'executive' } }, 1000);
    expect(s.charges.map((c) => [c.bill.what, c.eb])).toEqual([['lifestyle', 70], ['rent', 660], ['trauma_team', 145]]);
    expect(s.living.trauma_team).toEqual({ tier: 'executive', since: '2045-01-05', paid_through: '2045-02' });
    expect(s.living.lifestyle).toEqual({ name: FOOD, paid_through: '2045-02' });
    expect(dueBills(s.living, '2045-02', ROWS)).toEqual([]);
  });

  it('also comes last when the rent is paid first', () => {
    const s = settle({ ...all, pay_first: 'rent' }, 740);
    expect(kinds(s)).toEqual(['paid rent', 'paid lifestyle', 'lapsed trauma_team']);
    expect(s.living.trauma_team).toBeUndefined();
  });

  it('is not paid while something before it is open, and ends without a debt; time does not stop for it', () => {
    const s = settle(all, 600); // food 70, no rent, 530 would do for Silver
    expect(kinds(s)).toEqual(['paid lifestyle', 'unpaid rent', 'lapsed trauma_team', 'evicted undefined']);
    expect(s.charges).toHaveLength(1);
    expect(livingEventText(s.events[2])).toBe('Trauma Team (Silver) coverage ended: the money did not cover this month (85 eb) and the bills before it.');
    expect(firstStop({ trauma_team: all.trauma_team }, '2045-01-31T00', '2045-03-05T00', 0, ROWS)).toBeUndefined();
  });

  it('a noted end: no bill, one line', () => {
    const s = settle({ trauma_team: { ...all.trauma_team!, next: 'none' } }, 1000);
    expect([s.charges, s.living.trauma_team, livingEventText(s.events[0])]).toEqual([[], undefined, 'Trauma Team (Silver) coverage ended: it was cancelled.']);
  });

  it('an unknown price charges nothing and leaves Lifestyle and hunger alone', () => {
    const rows = ROWS.filter((r) => !r.name.startsWith('Trauma Team'));
    const hungry: Living = { ...all, lifestyle: { name: FOOD, paid_through: '2044-12' }, hunger: { saves: 2 } };
    const s = settle(hungry, 0, '2045-02-01T00', rows);
    expect(kinds(s)).toContain('unknown trauma_team');
    expect([s.living.lifestyle, s.living.hunger, s.living.trauma_team]).toEqual([hungry.lifestyle, { saves: 2 }, { ...all.trauma_team, paid_through: '2045-02' }]);
  });

  it('another calendar: covered, without a date', () => {
    expect(undated(all).trauma_team).toEqual({ tier: 'silver' });
    expect(withoutMonths({ living: { ...all, trauma_team: { ...all.trauma_team!, next: 'none' as const } } }).living!.trauma_team).toEqual({ tier: 'silver', next: 'none' });
  });
});

describe('reading', () => {
  it('the stored record is cleaned', () => {
    expect(readLiving({ trauma_team: { tier: 'silver', since: 'x', paid_through: '1999', next: 'silver', more: 1 } })).toEqual({ trauma_team: { tier: 'silver' } });
    for (const raw of ['silver', { tier: 'gold' }, { next: 'none' }]) expect(readLiving({ trauma_team: raw })).toBeUndefined();
  });

  it('the GM reads the tier with what it means', () => {
    expect(livingForGM({ trauma_team: { tier: 'silver', next: 'none' } }, ROWS)).toEqual({ trauma_team: { tier: 'Silver', monthly_cost: 85, surgery: 'costs what a hospital charges', from_next_month: 'no coverage, it ends with this month' } });
    expect(livingForGM({ trauma_team: { tier: 'executive' } }, [])).toEqual({ trauma_team: { tier: 'Executive', surgery: 'included' } });
  });
});

it('#542 a call: Silver takes a way without Surgery for free, and pays Surgery by its DV; Executive pays for all', () => {
  const [both, surgery] = [[{ skill: 'Paramedic', dv: 15 }, { skill: 'Surgery', dv: 13 }], [{ skill: 'Surgery', dv: 17 }]];
  expect([chargedDv('silver', both), chargedDv('silver', surgery)]).toEqual([{ dv: 15, charged: 0 }, { dv: 17, charged: 17 }]);
  expect([chargedDv('executive', both), chargedDv('executive', surgery)]).toEqual([{ dv: 13, charged: 0 }, { dv: 17, charged: 0 }]);
  expect(chargedDv(undefined, both)).toEqual({ dv: 13, charged: 13 });
});
