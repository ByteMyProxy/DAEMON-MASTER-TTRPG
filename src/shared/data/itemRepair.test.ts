// #495: the one repair rule for armor, shields and cyberware. The table is synthetic: DV and hours are invented.
import { describe, it, expect } from 'vitest';
import { SYN_ITEM_REPAIR } from './__fixtures__/syntheticCatalog.js';
import type { ItemRepairRow } from '../types/gamedata.js';
import {
  REPAIR_ERRORS, REPAIR_HOURS_MAX, REPAIR_SKILL, hoursText, readRepairJob, repairCost, repairJob, repairRule,
} from './itemRepair.js';

const TABLE = SYN_ITEM_REPAIR as unknown as ItemRepairRow[];

describe('repairRule', () => {
  it.each([[5, 'cheap'], [10, 'cheap'], [20, 'everyday'], [50, 'costly'], [100, 'premium'], [500, 'expensive'], [1000, 'very_expensive'], [5000, 'luxury']])(
    '%ieb takes DV and time from the %s row', (cost, category) => {
      const row = TABLE.find((r) => r.category === category)!;
      expect(repairRule(cost, TABLE)).toEqual({ rule: { category, dv: row.dv, hours: row.hours } });
    });

  it('a per-price row counts each started step, and names its book', () => {
    const row = TABLE.find((r) => r.category === 'super_luxury')!;
    const at = (cost: number) => repairRule(cost, [{ ...row, source: 'example-book' }]);
    expect(at(10_000)).toMatchObject({ rule: { hours: row.hours * 2, source: 'example-book' } });
    expect(at(10_001)).toMatchObject({ rule: { hours: row.hours * 3 } });
  });

  it('says why there is none', () => {
    expect(repairRule(100, [])).toEqual({ problem: REPAIR_ERRORS.NO_TABLE });
    expect(repairRule(100, TABLE.filter((r) => r.category !== 'premium'))).toEqual({ problem: REPAIR_ERRORS.NO_TABLE });
    for (const cost of [null, -1, Number.NaN]) expect(repairRule(cost, TABLE)).toEqual({ problem: REPAIR_ERRORS.NO_PRICE });
    expect(repairRule(1e12, TABLE)).toEqual({ problem: REPAIR_ERRORS.TOO_LONG });
  });
});

describe('repairCost', () => {
  const row = (item_data: unknown, purchase_price: unknown = null, item_name = 'Cyberarm') => ({ item_name, item_data, purchase_price });
  it('catalog price, then the stored one, then what was paid; anything unusable is skipped', () => {
    expect(repairCost(row('{"cost":500}', 100), { cost: 90 })).toBe(90);
    expect(repairCost(row('{"cost":500}', 100), { cost: '90' })).toBe(500);
    expect(repairCost(row('{"cost":-5}', 100))).toBe(100);
    expect(repairCost(row('{bad', null))).toBeNull();
  });
  it('medical-grade cyberware is 50eb whatever the catalog says', () => {
    expect(repairCost(row('{"medical_grade":true,"cost":500}', 500), { cost: 500 })).toBe(50);
    expect(repairCost(row('{"medical_grade":true}', 500, 'Neural Link'))).toBe(500);
  });
});

describe('the job on the item', () => {
  it('a success takes the whole time, a failure half of it, rounded up', () => {
    const rule = { category: 'cheap' as const, dv: 9, hours: 5 };
    expect(repairJob(rule, null, true)).toEqual({ hours: 5, by: 'self' });
    const helper = { id: 'n1', name: '[EXAMPLE] Fix' };
    expect(repairJob(rule, helper, false)).toEqual({ hours: 3, by: 'other', helper, failed: true });
  });
  it('reads only a whole job', () => {
    const read = (job: unknown) => readRepairJob(JSON.stringify({ repair_job: job }));
    expect(read({ hours: 3, by: 'self', failed: true, extra: 1 })).toEqual({ hours: 3, by: 'self', failed: true });
    expect(read({ hours: 3, by: 'other', failed: 'yes' })).toEqual({ hours: 3, by: 'other' });
    const helper = { id: 'n1', name: '[EXAMPLE]\u202e Fix' };
    expect(read({ hours: 3, by: 'other', helper })).toEqual({ hours: 3, by: 'other', helper: { id: 'n1', name: '[EXAMPLE] Fix' } });
    for (const [by, who] of [['self', helper], ['other', { id: 5, name: 'x' }], ['other', { id: 'x' }], ['other', 'x']]) expect(read({ hours: 3, by, helper: who })).toEqual({ hours: 3, by });
    for (const bad of [null, [], 'x', { hours: 0, by: 'self' }, { hours: 1.5, by: 'self' }, { hours: REPAIR_HOURS_MAX + 1, by: 'self' }, { hours: 2 }, { hours: 2, by: 'me' }]) {
      expect(read(bad), JSON.stringify(bad)).toBeNull();
    }
    expect(readRepairJob('{bad')).toBeNull();
    expect(readRepairJob(null)).toBeNull();
  });
  it('skills and words', () => {
    expect(REPAIR_SKILL).toEqual({ armor: 'Basic Tech', shield: 'Basic Tech', cyberware: 'Cybertech' });
    expect([1, 5, 24, 28, 168, 336, 192].map(hoursText)).toEqual(['1 hour', '5 hours', '1 day', '1 day 4 hours', '1 week', '2 weeks', '8 days']);
  });
});
