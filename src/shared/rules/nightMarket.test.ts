// #620: the Night Market generator (Core PDF p.339-340). Invented tables, goods and prices only.
import { describe, it, expect } from 'vitest';
import { SYN_ECONOMY } from '../data/__fixtures__/syntheticCatalog.js';
import type { EconomyRow } from '../types/gamedata.js';
import { choicesFor, marketPast, nightMarketForGM, readMarketOffer, rollShelves, withoutMarketOffers, stockOf, type StockCatalog } from './nightMarket.js';

const row = (name: string, cost: number, over: object = {}) => ({ name, cost, ...over });
const CATALOG = {
  gear: [row('Lamp', 35), row('Kettle/ Other Pot', 60), row('Green Dust', 15, { description: 'Primary Effect: [EXAMPLE] none.' }), row('Red Dust', 45, { description: 'Primary Effect: [EXAMPLE] none.' }), row('Ear Horn', 90)],
  programs: [row('Cyberdeck (Poor Quality)', 70, { type: 'cyberdeck' }), row('Cyberdeck (Excellent Quality)', 700, { type: 'cyberdeck' }), row('Moth', 40, { type: 'attacker' }), row('Extra Wire', 70, { type: 'hardware' }), row('Golem', 40, { type: 'demon' })],
  weapons: [row('Stick', 35, { type: 'melee' }), row('Pike', 60, { type: 'melee' }), row('Bubble Gun', 800, { type: 'exotic' })],
  cyberware: [
    row('Neural Link', 300, { type: 'neuralware', foundational: true, slots_provided: 5 }), row('Chipware Socket', 200, { type: 'neuralware', requires: 'Neural Link', chipware_socket: true }),
    row('Nose Chip', 80, { type: 'neuralware', requires: 'Chipware Socket', chipware: true }), row('Ear Horn', 20, { type: 'cyberaudio', requires: 'Cyberaudio Suite' }),
    row('Cyberaudio Suite', 300, { type: 'cyberaudio', foundational: true, slots_provided: 3 }), row('Glow Nails', 10, { type: 'fashionware' }),
  ],
  fashion: [row('Rainy Top', 5, { style: 'Rainy' }), row('Rainy Hat', 9, { style: 'Rainy' }), row('Dry Hat', 9, { style: 'Dry' })],
} as unknown as StockCatalog;
const names = (text: string) => choicesFor(text, CATALOG).map((c) => c.map((f) => `${f.category}:${String(f.row.name)}`));

describe('choicesFor', () => {
  it('finds a printed name, the handheld thing before the implant, with its Quality Ratings or the whole style', () => {
    expect(names('Lamp 35eb (Costly)')).toEqual([['gear:Lamp']]);
    expect(names('Kettle or Other Pot 1,060eb (Costly)')).toEqual([['gear:Kettle/ Other Pot']]);
    expect(names('Ear Horn 90eb (Premium)')).toEqual([['gear:Ear Horn']]);
    expect(names('Cyberdeck 70eb (Costly)')).toEqual([['programs:Cyberdeck (Poor Quality)', 'programs:Cyberdeck (Excellent Quality)']]);
    expect(names('Rainy')).toEqual([['fashion:Rainy Top', 'fashion:Rainy Hat']]);
    expect(names('Stick or Pike 60eb (Costly)')).toEqual([['weapons:Stick'], ['weapons:Pike']]);
    expect(names('Old Soup 5eb (Cheap)')).toEqual([]);
  });

  it('fills a price band or a choice with the rows of its group', () => {
    expect(names('Programs or Hardware of 60eb or less')).toEqual([['programs:Moth']]);
    expect(names('Programs or Hardware of exactly 70eb')).toEqual([['programs:Extra Wire']]);
    expect(names('Street Drugs of 40eb or higher')).toEqual([['gear:Red Dust']]);
    expect(names('Neuralware Option of 1,000eb or less')).toEqual([['cyberware:Chipware Socket'], ['cyberware:Nose Chip']]);
    expect(names("A Single Exotic Weapon of GM's choice")).toEqual([['weapons:Bubble Gun']]);
    expect(names("Any Cyberware of GM's Choice")).toHaveLength(6);
    expect(names('Neuralware Option of exactly 1,000eb')).toEqual([]);
    expect(names('Neuralware Option of 80eb')).toEqual([]);
    expect(names('Neuralware Option of exactly 80eb or less')).toEqual([]);
    expect(names('Spaceships of 80eb or less')).toEqual([]);
  });
});

const shelf = (goods: string, texts: string[]): EconomyRow[] => SYN_ECONOMY.map((r) => (r.kind === 'market-stock' && r.goods === `[EXAMPLE] ${goods}`
  ? { ...r, entries: r.entries.map((e, i) => ({ ...e, text: texts[i] ?? e.text })) } : r));
const dice = (...n: number[]) => (min: number, max: number) => { const v = n.shift(); if (v === undefined || v < min || v > max) throw new Error(`die ${v} of ${min}-${max}`); return v; };

describe('rollShelves', () => {
  it('rolls two kinds of goods, how many entries and which; what came up already is rolled again', () => {
    const rows = shelf('Books', ['Lamp 35eb (Costly)', 'Old Soup', 'Lamp 35eb (Costly)']);
    // d6 2, 2 again, 5; two entries: d100 1, 5 (the same), 12 (the same text), 100; then one entry: 50
    const shelves = rollShelves(rows, CATALOG, dice(2, 2, 5, 2, 1, 5, 12, 100, 1, 50))!;
    expect(shelves.map((s) => [s.goods, s.roll, s.count, s.entries.map((e) => [e.roll, e.items.map((i) => i.key)])])).toEqual([
      ['[EXAMPLE] Books', 2, 2, [[1, ['gear:lamp']], [100, []]]], ['[EXAMPLE] Hats', 5, 1, [[50, []]]],
    ]);
    expect(stockOf({ shelves })).toEqual(new Set(['gear:lamp']));
    expect(nightMarketForGM({ id: 'x', opened_at: '', host: 'h', place: 'p', hours_left: 3, shelves })).toMatchObject({ host: 'h', place: 'p', hours_left: 3, goods: [{ goods: '[EXAMPLE] Books', note: '[EXAMPLE] About books.', for_sale: ['Lamp'], gm_sells: ['[EXAMPLE] Books 20 35eb (Costly)'] }, {}] });
  });

  it('a cyberware option brings what it is installed in', () => {
    const [first] = rollShelves(shelf('Lamps', ['Neuralware Option of exactly 80eb']), CATALOG, dice(1, 2, 1, 1, 1, 100))!;
    expect(first.entries[0].items).toEqual([
      { key: 'cyberware:nose chip', name: 'Nose Chip' }, { key: 'cyberware:chipware socket', name: 'Chipware Socket', with: true }, { key: 'cyberware:neural link', name: 'Neural Link', with: true },
    ]);
  });

  it('where an entry leaves a choice it takes what is new, and what is wished for first', () => {
    const rows = shelf('Lamps', ['Stick', 'Stick or Pike', "Street Drugs of GM's choice"]);
    const items = (...d: number[]) => rollShelves(rows, CATALOG, dice(1, 2, ...d, 1, 100), new Set(['gear:red dust']))![0].entries.map((e) => e.items.map((i) => i.name));
    expect(items(3, 1, 6, 11)).toEqual([['Stick'], ['Pike'], ['Red Dust']]);
  });

  it('an entry of a crafted book that lists many names does not search the whole catalog for each (CWE-407)', () => {
    const big = Object.fromEntries((['gear', 'programs', 'weapons', 'armor', 'ammunition', 'cyberware'] as const).map((c) => [c, Array.from({ length: 2000 }, (_, i) => row(`${c} thing ${i}`, 35))])) as unknown as StockCatalog;
    const rows = shelf('Lamps', Array.from({ length: 20 }, (_, k) => Array.from({ length: 30 }, (_, i) => `q${k}${i}`).join(' or ')));
    const rolls = Array.from({ length: 100 }, (_, i) => i + 1);
    const started = performance.now();
    const [first] = rollShelves(rows, big, dice(1, 2, 10, ...rolls.slice(0, 46), 1, 100))!;
    expect([first.entries.length, first.entries.every((e) => e.items.length === 0)]).toEqual([10, true]);
    expect(performance.now() - started).toBeLessThan(2500);
  });

  it('gives nothing without both whole tables, and no dice can hang it', () => {
    expect(rollShelves(SYN_ECONOMY.filter((r) => r.kind !== 'market-type' || r.roll !== 6), CATALOG, () => 1)).toBeNull();
    expect(rollShelves(SYN_ECONOMY.filter((r) => r.kind !== 'market-stock' || r.goods !== '[EXAMPLE] Hats'), CATALOG, () => 1)).toBeNull();
    expect(rollShelves(SYN_ECONOMY, CATALOG, () => 1)).toBeNull();
  });
});

describe('the GM\'s offer (#121)', () => {
  const fence = (o: object) => `[EXAMPLE] Fog.\n<!--NIGHT_MARKET\n${JSON.stringify(o)}\nNIGHT_MARKET-->`;
  const offer = { host: 'Rook', place: 'Old pier', hours: 6 };
  it('is read whole or not at all, and only a true password counts', () => {
    expect(readMarketOffer(fence({ ...offer, host: ' Ro\u200bok\n ', password: 'yes', more: 1 }))).toEqual(offer);
    expect(readMarketOffer(fence({ ...offer, password: true }))).toEqual({ ...offer, password: true });
    for (const bad of [{ hours: 0 }, { hours: 73 }, { hours: 1.5 }, { hours: '6' }, { host: '' }, { host: '<b>' }, { place: 'x'.repeat(101) }, { place: undefined }]) expect(readMarketOffer(fence({ ...offer, ...bad })), JSON.stringify(bad)).toBeNull();
    expect(withoutMarketOffers(fence(offer))).toBe('[EXAMPLE] Fog.');
  });
  it('is behind the character once its market, or a later one, was entered', () => {
    const done = { message_id: 'm2', at: '2026-01-01T00:00:05Z' };
    expect([['m2', 9], ['m1', 4], ['m3', 6]].map(([id, s]) => marketPast(done, { id: id as string, created_at: `2026-01-01T00:00:0${s}Z` }))).toEqual([true, true, false]);
    expect(marketPast(undefined, { id: 'm1', created_at: '2026-01-01T00:00:00Z' })).toBe(false);
  });
});
