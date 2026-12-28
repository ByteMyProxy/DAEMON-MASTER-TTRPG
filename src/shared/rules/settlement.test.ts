// #618: the in-game calendar and what a month costs. Invented [EXAMPLE] rows.
import { describe, it, expect } from 'vitest';
import { SYN_ECONOMY } from '../data/__fixtures__/syntheticCatalog.js';
import { addHours, dateOf, daysBegun, hoursUntil, isGameDate, nextMonth, readGameTime, START_OF_GAME } from './calendar.js';
import { livingEventText, readLivingEvents } from './livingEvents.js';
import { livingForGM, readLiving, type Living } from './living.js';
import { BILL_ERRORS, dueBills, unpaidForGM, firstStop, payLate, settleDays, undated, withoutMonths, type DeathSaveRoll } from './settlement.js';

const [RATIONS, SHED] = ['[EXAMPLE] Dry Rations', '[EXAMPLE] Shed'];
const food = (SYN_ECONOMY.find((r) => r.kind === 'lifestyle' && r.name === RATIONS) as unknown as { cost: number }).cost;
const rent = (SYN_ECONOMY.find((r) => r.kind === 'housing' && r.name === SHED) as unknown as { rent: number }).rent;
const HOME: Living = { lifestyle: { name: RATIONS }, home: { name: SHED, tenure: 'rented' } };
const lived: DeathSaveRoll = { roll: 2, target: 6, survived: true };
const at = '2026-01-01T00:00:00.000Z';
const settle = (living: Living, from: string, to: string, eb: number, save: (n: number) => DeathSaveRoll | null = () => lived) => settleDays(living, from, to, eb, SYN_ECONOMY, save, at);
const kinds = (e: readonly { date: string; kind: string; what?: string }[]) => e.map((x) => `${x.date} ${x.kind}${x.what ? ` ${x.what}` : ''}`);

describe('calendar', () => {
  it('reads, adds and counts over months and leap years; anything else is the start of the game', () => {
    expect(addHours('2048-02-28T20', 5)).toBe('2048-02-29T01');
    expect(addHours('2999-12-31T20', 9)).toBe('2999-12-31T23');
    expect([nextMonth('2045-12'), nextMonth('2045-01')]).toEqual(['2046-01', '2045-02']);
    expect(daysBegun('2045-01-30T08', '2045-02-01T00')).toEqual(['2045-01-31', '2045-02-01']);
    expect(daysBegun('2045-01-30T08', '2045-01-30T23')).toEqual([]);
    expect(daysBegun('2999-12-30T08', '2999-12-31T23')).toEqual(['2999-12-31']);
    expect(daysBegun('2999-12-31T08', '2999-12-31T23')).toEqual([]);
    expect([hoursUntil('2045-01-30T08', '2045-02-01'), hoursUntil('2045-02-01T00', '2045-02-01')]).toEqual([40, 1]);
    expect(readGameTime('2045-03-04T05')).toBe('2045-03-04T05');
    for (const bad of [null, 5, '', '2045-02-30T05', '2045-03-04T24', '2045-03-04T05\n', '1999-01-01T01']) expect(readGameTime(bad)).toBe(START_OF_GAME);
    expect(['2045-02-29', '2045-2-1', '3000-01-01', 20450101].map(isGameDate)).toEqual([false, false, false, false]);
  });
});

describe('settleDays', () => {
  it('charges Lifestyle and rent once each when a month begins, and never again in that month', () => {
    const first = settle(HOME, '2045-01-30T08', '2045-02-03T08', food + rent);
    expect(first.charges.map((c) => [c.bill.what, c.eb, c.date])).toEqual([['lifestyle', food, '2045-02-01'], ['rent', rent, '2045-02-01']]);
    expect([first.living.lifestyle, first.living.home]).toEqual([{ name: RATIONS, paid_through: '2045-02' }, { name: SHED, tenure: 'rented', paid_through: '2045-02' }]);
    expect(settle(first.living, '2045-02-03T08', '2045-02-28T23', 0).events).toEqual([]);
    expect(settle(first.living, '2045-01-31T08', '2045-02-02T08', 9999).charges).toEqual([]); // the same days again
    expect(settle(HOME, '2045-01-15T08', '2045-04-01T00', 99_999).charges).toHaveLength(6);
  });

  it('charges the tier chosen for the next month, and nothing for an owned, free or corporate home', () => {
    const { living, charges } = settle({ lifestyle: { name: RATIONS, next: '[EXAMPLE] Bistro' }, home: { name: SHED, tenure: 'owned' } }, '2045-01-31T08', '2045-02-01T08', 99_999);
    expect(charges.map((c) => c.bill.name)).toEqual(['[EXAMPLE] Bistro']);
    expect(living.lifestyle).toEqual({ name: '[EXAMPLE] Bistro', paid_through: '2045-02' });
    expect(settle({}, '2045-01-31T08', '2045-02-20T08', 0).events).toEqual([]);
  });

  it('pays the Lifestyle first when the money does not cover both, or the rent when the player says so; unpaid rent evicts on the 2nd', () => {
    const eb = Math.max(food, rent);
    const plain = settle(HOME, '2045-01-31T08', '2045-02-02T08', eb);
    expect(kinds(plain.events)).toEqual(['2045-02-01 paid lifestyle', '2045-02-01 unpaid rent', '2045-02-02 evicted']);
    expect(plain.living).not.toHaveProperty('home');
    const rentFirst = settle({ ...HOME, pay_first: 'rent' }, '2045-01-31T08', '2045-02-02T08', eb);
    expect(kinds(rentFirst.events)).toEqual(['2045-02-01 paid rent', '2045-02-01 unpaid lifestyle']);
    expect(firstStop(HOME, '2045-01-20T08', '2045-03-20T08', eb, SYN_ECONOMY)).toBe('2045-02-01');
    expect(firstStop(HOME, '2045-01-20T08', '2045-01-31T23', 0, SYN_ECONOMY)).toBeUndefined();
  });

  it('gives a week, then a Death Save at the start of every day, each harder than the last; the last one ends it', () => {
    const asked: number[] = [];
    const week = settle(HOME, '2045-01-31T08', '2045-02-07T23', 0);
    expect(week.events.filter((e) => e.kind === 'death_save')).toEqual([]);
    const later = settle(week.living, '2045-02-07T23', '2045-02-12T01', 0, (n) => { asked.push(n); return n < 2 ? lived : { roll: 9, target: 4, survived: false }; });
    expect(asked).toEqual([0, 1, 2]);
    expect(kinds(later.events)).toEqual(['2045-02-08 death_save', '2045-02-09 death_save', '2045-02-10 death_save']);
    expect(later.living.hunger).toEqual({ saves: 3, failed: true });
    expect(settle(later.living, '2045-02-12T01', '2045-04-12T01', 99_999).charges).toEqual([]);
    const unknown = settle(week.living, '2045-02-07T23', '2045-02-08T01', 0, () => null);
    expect([unknown.living.hunger, livingEventText(unknown.events[0])]).toEqual([undefined, expect.stringContaining('no BODY')]);
  });

  it('goes on into the next month when that is not paid either, and ends when it is', () => {
    const hungry = settle(HOME, '2045-01-31T08', '2045-02-10T08', 0).living;
    const march = settle(hungry, '2045-02-28T08', '2045-03-02T08', 0);
    expect(kinds(march.events)).toEqual(['2045-03-01 unpaid lifestyle', '2045-03-01 death_save', '2045-03-02 death_save']);
    const paid = settle(hungry, '2045-02-28T08', '2045-03-02T08', food);
    expect(kinds(paid.events)).toEqual(['2045-03-01 paid lifestyle']); // one month, not two
    expect(paid.living).not.toHaveProperty('hunger');
  });

  it('paying late stops the Death Saves, also with a cheaper tier; twice is refused', () => {
    const hungry = settle(HOME, '2045-01-31T08', '2045-02-10T08', 0).living;
    const done = payLate({ ...hungry, lifestyle: { ...hungry.lifestyle!, next: '[EXAMPLE] Bistro' } }, 'lifestyle', '2045-02-10', SYN_ECONOMY, at);
    if (typeof done === 'string') throw new Error(done);
    expect([done.living.lifestyle, done.living.hunger]).toEqual([{ name: '[EXAMPLE] Bistro', paid_through: '2045-02' }, undefined]);
    expect(settle(done.living, '2045-02-10T08', '2045-02-28T08', 0).events).toEqual([]);
    expect(payLate(done.living, 'lifestyle', '2045-02-10', SYN_ECONOMY, at)).toBe(BILL_ERRORS.NOTHING_DUE);
    expect(payLate(hungry, 'lifestyle', '2045-02-10', [], at)).toBe(BILL_ERRORS.UNKNOWN);
  });

  it('charges nothing and holds nothing against anybody when the catalog does not know the cost (#252)', () => {
    const { living, charges, events } = settleDays(HOME, '2045-01-31T08', '2045-02-20T08', 0, [], () => lived, at);
    expect([charges, kinds(events)]).toEqual([[], ['2045-02-01 unknown lifestyle', '2045-02-01 unknown rent']]);
    expect(dueBills(living, '2045-02', SYN_ECONOMY)).toEqual([]);
    expect(living.home?.name).toBe(SHED);
  });

  it('an old hospital debt comes after the month, whatever is paid first (#623)', () => {
    const owing = (first?: 'rent') => settle({ ...HOME, hospital_debts: [{ eb: 40, due: '2045-02' }], ...(first ? { pay_first: first } : {}) }, '2045-01-31T08', '2045-02-01T08', 100_000);
    expect(owing().charges.map((c) => c.bill.what)).toEqual(['lifestyle', 'rent', 'hospital']);
    expect(owing('rent').charges.map((c) => c.bill.what)).toEqual(['rent', 'lifestyle', 'hospital']);
    const short = settle({ ...HOME, hospital_debts: [{ eb: 40, due: '2045-02' }] }, '2045-01-31T08', '2045-02-01T08', owing().charges[0].eb + owing().charges[1].eb + 39);
    expect([kinds(short.events).at(-1), short.living.hospital_debts]).toEqual(['2045-02-01 unpaid hospital', [{ eb: 40, due: '2045-02' }]]);
  });

  it('an overdue hospital debt is paid on its own, one that is not due yet early (#623)', () => {
    const late = payLate({ hospital_debts: [{ eb: 100, due: '2045-02' }, { eb: 60, due: '2045-03' }] }, 'hospital', '2045-02-10', [], at);
    expect(late).toMatchObject({ eb: 100, living: { hospital_debts: [{ eb: 60, due: '2045-03' }] } });
    const early = payLate({ hospital_debts: [{ eb: 60, due: '2045-03' }] }, 'hospital', '2045-02-10', [], at);
    expect([typeof early !== 'string' && early.eb, typeof early !== 'string' && early.living.hospital_debts]).toEqual([60, undefined]);
  });

  it('a cost that is lost after the 1st is held against nobody either', () => {
    const owing = settle(HOME, '2045-01-31T08', '2045-02-01T08', 0).living;
    const { living, events } = settleDays(owing, '2045-02-01T08', '2045-02-20T08', 0, [], () => lived, at);
    expect([kinds(events), living.home?.name]).toEqual([['2045-02-02 unknown lifestyle', '2045-02-02 unknown rent'], SHED]);
  });

  it('time stops for every Death Save, and nobody comes back from the dead by paying', () => {
    const owing = settle({ lifestyle: { name: RATIONS } }, '2045-01-31T08', '2045-02-01T08', 0).living;
    expect(firstStop(owing, '2045-02-01T08', '2045-02-28T08', 0, SYN_ECONOMY)).toBe('2045-02-08');
    expect(unpaidForGM(owing, '2045-02-03', SYN_ECONOMY)).toEqual([{ bill: 'lifestyle', name: RATIONS, eb: food }]);
    const dead = { ...owing, hunger: { saves: 4, failed: true as const } };
    expect([dueBills(dead, '2045-02', SYN_ECONOMY), payLate(dead, 'lifestyle', '2045-02-10', SYN_ECONOMY, at), unpaidForGM(dead, '2045-02-10', SYN_ECONOMY)]).toEqual([[], BILL_ERRORS.NOTHING_DUE, undefined]);
    expect(firstStop(dead, '2045-02-10T08', '2045-05-28T08', 0, SYN_ECONOMY)).toBeUndefined();
  });

  it('another campaign starts without months, debts and history; a corrected date keeps the rest', () => {
    const hungry = { ...settle(HOME, '2045-01-31T08', '2045-02-09T08', 0).living, pay_first: 'rent' as const };
    expect(withoutMonths({ living: hungry }).living).toEqual({ lifestyle: { name: RATIONS }, pay_first: 'rent' });
    expect(undated(hungry)).toEqual({ lifestyle: { name: RATIONS }, pay_first: 'rent', events: hungry.events });
    expect(undated({ hunger: { saves: 2, failed: true } })).toEqual({ hunger: { saves: 2, failed: true } });
    const debts = [{ eb: 30, due: '2045-01' }, { eb: 70, due: '2045-02' }];
    expect([undated({ hospital_debts: debts }, '2046-12').hospital_debts, withoutMonths({ living: { hospital_debts: debts } }).living]).toEqual([[{ eb: 100, due: '2047-01' }], {}]);
    expect(withoutMonths({ living: undefined })).toEqual({ living: undefined });
  });
});

describe('the stored record', () => {
  it('is read within its bounds, and the GM hears of each event once', () => {
    const good = { date: '2045-02-01', kind: 'paid', what: 'rent', name: '[EXAMPLE] Shed', eb: 5, at };
    const events = readLivingEvents([...Array(30).fill(good), null, { ...good, kind: 'x' }, { ...good, date: '2045-02-31' }, { ...good, at: 'never' }, { ...good, eb: -1, what: 'x', extra: 1 }]);
    expect(events).toHaveLength(16);
    expect(events.at(-1)).toEqual({ date: good.date, kind: 'paid', name: good.name, at });
    expect(readLiving({ pay_first: 'lifestyle', hunger: { saves: 0 } })).toBeUndefined();
    expect(readLiving({ pay_first: 'rent', hunger: { saves: 3, failed: 'yes' } })).toEqual({ pay_first: 'rent', hunger: { saves: 3 } });
    expect(livingForGM({ events: [good], hunger: { saves: 1, failed: true } }, [], '2025-01-01T00:00:00.000Z')).toEqual({
      starving: 'died of it', just_happened: [{ date: '2045-02-01', what: 'Rent ([EXAMPLE] Shed) paid: 5 eb.' }],
    });
    expect(livingForGM({ events: [good] }, [], at)).toEqual({});
  });

  it('every kind of event has its sentence', () => {
    const text = (e: object) => livingEventText({ date: '2045-02-01', at, ...e } as never);
    expect(text({ kind: 'unpaid', what: 'lifestyle', name: 'X', eb: 1200 })).toBe('Lifestyle (X) not paid: there was not enough money for 1,200 eb.');
    expect(text({ kind: 'evicted', name: 'X' })).toBe('Evicted from X: the rent was not paid.');
    expect(text({ kind: 'unknown', what: 'rent' })).toContain('nothing was charged');
    expect(text({ kind: 'death_save', roll: 9, target: 4, survived: false })).toBe('Starving: Death Save, rolled 9, under 4 needed: failed, the character dies.');
  });
});
