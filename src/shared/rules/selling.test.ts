// #621: the rules of a sale. Invented [EXAMPLE] rows.
import { SYN_ECONOMY } from '../data/__fixtures__/syntheticCatalog.js';
import type { EconomyRow } from '../types/gamedata.js';
import { canLeave, consignmentFee, consignmentRates, cutRange, isBroken, lessCut, listPrice, readSaleOffer, readSaleOrder, saleText, sellingForGM, withoutSaleOffers } from './selling.js';

const HOUR = { name: 'Professional Services, [EXAMPLE] Fair', kind: 'service', cost: 60, per: 'hour' } as EconomyRow;
const rows = [...SYN_ECONOMY, { ...HOUR, name: 'Professional Services, [EXAMPLE] Fine', cost: 90 } as EconomyRow, HOUR];
const [ID, NPC] = ['7d9f8a51-6f0c-4c56-9a0e-0d3b0f7b9a11', '0b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8'];
const row = (over: object = {}) => ({ item_name: '[EXAMPLE] Thing', item_category: 'gear', item_data: '{}', purchase_price: null as number | null, quantity: 1, ...over });

describe('what an item is worth', () => {
  it('the listed cost before what was paid, for the whole row', () => {
    expect(listPrice(row({ purchase_price: 5, quantity: 3 }), { cost: 40 })).toBe(120);
    expect(listPrice(row({ purchase_price: 5 }), null)).toBe(5);
    expect(listPrice(row({ item_data: '{"cost":30}' }), null)).toBe(30);
    expect(listPrice(row(), null)).toBeNull();
  });
  it('an opened lot counts the rounds that are left', () => {
    const slug = { cost: 25, cost_unit: 'per_10_units', compatible_ammo_types: ['bullet'] };
    const lot = (n: number, over = {}) => row({ item_category: 'ammunition', item_data: JSON.stringify({ ammo_type: 'bullet', rounds_per_unit: n }), ...over });
    expect([listPrice(lot(10, { quantity: 2 }), slug), listPrice(lot(3), slug)]).toEqual([50, 7]);
    expect([listPrice(lot(3, { purchase_price: 6 }), null), listPrice(lot(3), null)]).toEqual([6, null]);
  });
  it('broken: destroyed cyberware and a shield without HP', () => {
    const broken = (item_category: string, data: object) => isBroken({ item_category, item_data: JSON.stringify(data) });
    expect([broken('cyberware', { destroyed: true }), broken('armor', { hp: 10, current_hp: 0 })]).toEqual([true, true]);
    expect([broken('cyberware', {}), broken('armor', { hp: 10, current_hp: 1 }), broken('armor', { hp: 10 }), broken('armor', { sp: 7, current_sp: 0 })]).toEqual([false, false, false, false]);
  });
});

describe('what a Fixer takes', () => {
  it('the cut follows the ranks reached', () => {
    expect([cutRange(1, rows), cutRange(8, rows), cutRange(9, rows)]).toEqual([[7, 7], [7, 7], [7, 23]]);
    expect(cutRange(5, [])).toBeNull();
    expect([lessCut(500, 10), lessCut(15, 10)]).toEqual([450, 13]);
  });
  it('the hourly rates are those of professionals, the cheapest first', () => {
    expect(consignmentRates(rows).map((r) => r.cost)).toEqual([60, 90]);
    expect(consignmentRates(SYN_ECONOMY)).toEqual([]);
    expect(consignmentFee(60, 0.5)).toBe(30);
  });
  it('tells the GM both, or nothing without the rows', () => {
    expect(sellingForGM(rows)).toEqual({
      fixer_cut_percent: { 'rank 1-8': '7%', 'rank 9-10': '7% to 23%' },
      fixer_hour: { [HOUR.name]: 60, 'Professional Services, [EXAMPLE] Fine': 90 },
    });
    expect(sellingForGM([])).toBeUndefined();
  });
});

describe('readSaleOrder', () => {
  it('takes the three routes', () => {
    expect(readSaleOrder({ inventoryId: ID, route: 'discard' })).toEqual({ inventoryId: ID, route: 'discard' });
    expect(readSaleOrder({ inventoryId: ID, route: 'direct', npc_id: NPC, cut: 10, cool: 6, trading: 0, luck_spent: 2 })).toEqual({ inventoryId: ID, route: 'direct', npc_id: NPC, cut: 10, cool: 6, trading: 0 });
    expect(readSaleOrder({ inventoryId: ID, route: 'consignment', npc_id: NPC, hours: 0.25, rate: HOUR.name, value: 5 })).toMatchObject({ hours: 0.25, value: 5 });
  });
  it.each([
    [null], [[]], [{ inventoryId: ID }], [{ inventoryId: 'x', route: 'discard' }], [{ inventoryId: ID, route: 'discard', cut: 1 }], [{ inventoryId: ID, route: 'barter', npc_id: NPC }],
    ...[{}, { cut: 10.5 }, { cut: -1 }, { cut: 101 }, { cut: '10' }, { cut: 10, hours: 1 }, { cut: 10, cool: 0 }, { cut: 10, trading: 11 }, { cut: 10, value: 0 }, { cut: 10, price: 5 }]
      .map((b) => [{ inventoryId: ID, route: 'direct', npc_id: NPC, ...b }] as const),
    ...[{}, { hours: 0 }, { hours: 0.3 }, { hours: 24.25 }, { hours: Infinity }, { hours: 1, cut: 10 }, { hours: 1, luck_spent: 1 }, { hours: 1, rate: '' }]
      .map((b) => [{ inventoryId: ID, route: 'consignment', npc_id: NPC, ...b }] as const),
  ])('refuses %j', (body) => { expect(readSaleOrder(body)).toBeNull(); });
});

describe('the GM fence', () => {
  const fence = (o: object | string) => `Deal?\n<!--SALE\n${typeof o === 'string' ? o : JSON.stringify(o)}\nSALE-->`;
  it('names the item and the Fixer; a number out of range is left out', () => {
    expect(readSaleOffer(fence({ item: ' [EXAMPLE]\u202E Thing ', fixer: 'Vex', route: 'direct', cut: 15, hours: 99, cool: 'x', extra: 1 })))
      .toEqual({ item: '[EXAMPLE] Thing', fixer: 'Vex', route: 'direct', cut: 15 });
  });
  it.each([['no json'], [{ item: 'x', fixer: 'y', route: 'discard' }], [{ item: '', fixer: 'y', route: 'direct' }], [{ item: 'x', route: 'direct' }]])('is no offer: %j', (o) => {
    expect(readSaleOffer(fence(o))).toBeNull();
    expect(withoutSaleOffers(fence(o))).toBe('Deal?');
  });
});

it('says what came of it', () => {
  const side = { name: 'a', total: 17, d10: 5, stat: 6, skill: 6, operator: 0, modifier: 0 };
  expect(saleText('Thing', 'Vex', { base: 100, eb: 93, cut: 7, haggle: { won: false, player: side, fixer: side } })).toBe('Thing to Vex for 93 eb (COOL + Trading 17 against 17: 7% below the price of 100 eb)');
  expect(saleText('Thing', 'Vex', { base: 100, eb: 70, fee: 30 })).toBe('Thing through Vex for 100 eb, less a fee of 30 eb');
});

it('offers no cyberdeck that is built into an arm or a glove (#865)', () => {
  const owned = (id: string, item_category: string, item_name: string, data: object = {}) =>
    ({ id, item_category, item_name, item_key: `${item_category}:x`, item_data: JSON.stringify(data), quantity: 1, equipped: 0 });
  const rows = [owned('g', 'weapons', 'Mitt'), owned('o', 'cyberware', 'Cyberdeck', { worn_in: 'g' }), owned('in-glove', 'programs', 'Tin Deck', { in_option: 'o' }),
    owned('in-arm', 'programs', 'Tin Deck', { in_cyberarm: 'left' }), owned('loose', 'programs', 'Tin Deck'), owned('left-over', 'programs', 'Tin Deck', { in_option: 'gone' })];
  expect(rows.filter((r) => r.item_category === 'programs' && canLeave(r, rows)).map((r) => r.id)).toEqual(['loose', 'left-over']);
});
