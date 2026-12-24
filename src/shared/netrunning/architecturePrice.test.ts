// #585: what a NET Architecture of one's own costs (Core PDF p.218-219). Invented [EXAMPLE] prices only.
import { describe, it, expect } from 'vitest';
import {
  SHOP_ERRORS, quoteArchitecture, readShopFloors, readShopPrices, shopDemons, shopIce, shopToFloors, type ShopFloor,
} from './architecturePrice.js';
import { SYN_ICE, SYN_NET_ARCHITECTURE, SYN_NET_PRICES, SYNTHETIC_CORE } from '../data/__fixtures__/syntheticCatalog.js';
import type { NetArchitectureRow, NetrunnerProgram } from '../types/gamedata.js';

const GREMLIN = { name: '[EXAMPLE] Gremlin', type: 'demon', cost: 1000, demon_stats: { rez: 12, interface: 5, net_actions: 2, combat_number: 11 } };
const rows = SYN_NET_ARCHITECTURE as unknown as NetArchitectureRow[];
const programs = [...SYNTHETIC_CORE.programs, GREMLIN] as NetrunnerProgram[];
const arms = { weapons: SYNTHETIC_CORE.weapons, ammunition: SYNTHETIC_CORE.ammunition } as never;
const prices = readShopPrices(rows)!;
const quote = (floors: ShopFloor[], more: object = {}) => quoteArchitecture(floors, prices, { programs, rows, arms, ...more });
const total = (floors: ShopFloor[]) => (quote(floors) as { total: number }).total;
const empty = (n: number): ShopFloor[] => Array.from({ length: n }, () => ({ type: 'empty' }));
const node = (over: object = {}): ShopFloor => ({ type: 'control_node', dv: 5, ...over });

describe('prices', () => {
  it('needs all three tables', () => {
    for (const kind of ['price-floors', 'price-feature', 'price-defense']) expect(readShopPrices(rows.filter((r) => r.kind !== kind)), kind).toBeNull();
  });

  it("another book's band that overlaps is left out, one that follows counts", () => {
    const band = (min_floors: number, max_floors: number) => ({ name: 'x', kind: 'price-floors', min_floors, max_floors, portable: false, cost: 1 }) as NetArchitectureRow;
    expect(readShopPrices([...rows, band(13, 15), band(14, 15)])!.bands.map((b) => [b.min_floors, b.max_floors])).toEqual([[2, 5], [6, 13], [14, 15]]);
  });
});

describe('quote', () => {
  it('floors by their band, which also says whether it is portable', () => {
    expect(quote(empty(5))).toEqual({ lines: [{ label: '5 floors', eb: 350 }], total: 350, portable: true });
    expect(quote(empty(6))).toMatchObject({ total: 540, portable: false });
    for (const n of [1, 14]) expect(quote(empty(n))).toEqual({ problem: SHOP_ERRORS.FLOORS });
  });

  it('Passwords, Files and Control Nodes by their DV; a DV without a price is not for sale', () => {
    expect(total([{ type: 'password', dv: 5 }, { type: 'file', dv: 13 }, node({ dv: 9 })])).toBe(3 * 70 + 20 + 60 + 40);
    expect(quote([{ type: 'file', dv: 6 }, { type: 'empty' }])).toEqual({ problem: SHOP_ERRORS.DV });
  });

  it('as many Control Nodes as the band allows; without a printed maximum any number', () => {
    expect(quote([node(), { type: 'empty' }])).toMatchObject({ total: 160 });
    expect(quote([node(), node()])).toEqual({ problem: SHOP_ERRORS.CONTROL_NODES });
    expect(quote(Array.from({ length: 13 }, () => node()))).toMatchObject({ total: 13 * 110 });
  });

  it('Black ICE: two on a floor cost double each, three triple', () => {
    const { raven, asp } = SYN_ICE;
    const ice = (...names: string[]) => total([{ type: 'ice', names }, { type: 'empty' }]) - 140;
    expect(ice('Raven')).toBe(raven.cost);
    expect(ice('Raven', 'asp')).toBe(2 * (raven.cost + asp.cost));
    expect(ice('Raven', 'asp', 'Asp')).toBe(3 * (raven.cost + 2 * asp.cost));
    expect(quote([{ type: 'ice', names: ['[EXAMPLE] Nobody'] }, { type: 'empty' }])).toEqual({ problem: SHOP_ERRORS.ICE });
    expect(quote([{ type: 'ice', names: ['Raven'] }, { type: 'empty' }], { programs: [{ ...raven, stats: undefined }] })).toEqual({ problem: SHOP_ERRORS.ICE });
    expect(quote([{ type: 'ice', names: ['Raven'] }, { type: 'empty' }], { programs: [{ ...raven, cost: 0 }] })).toEqual({ problem: SHOP_ERRORS.ICE });
  });

  it('one Demon for every six floors', () => {
    const demon: ShopFloor = { type: 'demon', name: GREMLIN.name };
    expect(quote([demon, ...empty(4)])).toEqual({ problem: SHOP_ERRORS.DEMON_COUNT });
    expect(total([demon, ...empty(5)])).toBe(540 + 1000);
    expect(quote([demon, demon, ...empty(9)])).toEqual({ problem: SHOP_ERRORS.DEMON_COUNT });
    expect(total([demon, demon, ...empty(10)])).toBe(12 * 90 + 2000);
    expect(quote([{ type: 'demon', name: 'x' }, ...empty(5)])).toEqual({ problem: SHOP_ERRORS.DEMON });
  });

  it('a Defense by the DV to counter it; its weapons are its own, all or none chosen', () => {
    const walker = (weapons?: string[]) => quote([node({ defense: { name: '[EXAMPLE] walker', ...(weapons ? { weapons } : {}) } }), { type: 'empty' }]);
    expect(walker()).toMatchObject({ total: 160 + 220 });
    expect(walker(['Practice Cleaver', 'Observation camera'])).toMatchObject({ total: 160 + 220 });
    for (const weapons of [['Practice Cleaver'], ['Practice Cleaver', 'Practice Cleaver'], ['Practice Cleaver', 'Rocket']]) expect(walker(weapons)).toEqual({ problem: SHOP_ERRORS.WEAPONS });
    const bought = (name: string, more: object = {}) => quote([node({ defense: { name } }), { type: 'empty' }], more);
    expect(bought('[EXAMPLE] Sticky Floor')).toMatchObject({ total: 160 + 110 });
    expect(bought('[EXAMPLE] Nothing')).toEqual({ problem: SHOP_ERRORS.DEFENSE });
    const odd = rows.map((r) => (r.name === '[EXAMPLE] Sticky Floor' ? { ...r, description: 'An invented floor.' } : r));
    expect(bought('[EXAMPLE] Sticky Floor', { rows: odd })).toEqual({ problem: SHOP_ERRORS.DEFENSE });
  });

  it('only what has stats and a price is offered', () => {
    expect(shopIce(programs)).toHaveLength(Object.keys(SYN_ICE).length);
    expect(shopIce([{ ...SYN_ICE.raven, source: 'template' }] as never)).toEqual([]);
    expect(shopDemons([...programs, { ...GREMLIN, demon_stats: undefined }] as never).map((d) => d.name)).toEqual([GREMLIN.name]);
  });
});

describe('a design from a request', () => {
  it('reads what the window sends', () => {
    const design: ShopFloor[] = [
      { type: 'empty' }, { type: 'password', dv: 5 }, { type: 'file', dv: 5, name: 'Plans' }, { type: 'ice', names: ['Raven'] },
      { type: 'demon', name: 'x' }, node({ defense: { name: 'y', weapons: ['z'] } }),
    ];
    expect(readShopFloors(design)).toEqual(design);
    expect(readShopFloors([{ type: 'file', dv: 5, name: ' <b>Plans</b>  2 ' }])).toEqual([{ type: 'file', dv: 5, name: 'bPlans/b 2' }]);
  });

  it.each<[string, unknown]>([
    ['no list', {}], ['no floors', []], ['too many', empty(21)], ['no object', [null]], ['unknown type', [{ type: 'constructor' }]],
    ['a price', [{ type: 'empty', cost: 0 }]], ['a DV where none belongs', [{ type: 'ice', names: ['Raven'], dv: 5 }]],
    ['no DV', [{ type: 'password' }]], ['a DV as text', [{ type: 'password', dv: '5' }]], ['a name on a Password', [{ type: 'password', dv: 5, name: 'x' }]],
    ['no Black ICE', [{ type: 'ice', names: [] }]], ['four Black ICE', [{ type: 'ice', names: ['a', 'b', 'c', 'd'] }]], ['Black ICE that is no text', [{ type: 'ice', names: [1] }]],
    ['no Demon', [{ type: 'demon' }]], ['an empty name', [node({ name: ' ' })]], ['an over-long name', [node({ name: 'x'.repeat(201) })]],
    ['a Defense with its own DV', [node({ defense: { name: 'x', counter_dv: 1 } })]], ['a Defense as text', [node({ defense: 'x' })]],
    ['too many weapons', [node({ defense: { name: 'x', weapons: ['1', '2', '3', '4', '5', '6'] } })]],
  ])('refuses %s', (_name, raw) => { expect(readShopFloors(raw)).toBeNull(); });

  it('the counter DV comes from the row; a File needs no name', () => {
    expect(shopToFloors([{ type: 'file', dv: 5 }, node({ defense: { name: '[EXAMPLE] Walker' } })], rows)).toMatchObject([
      { type: 'file', dv: 5, name: 'File' }, { type: 'control_node', dv: 5, defenses: [{ name: '[EXAMPLE] Walker', counter_dv: 11 }] },
    ]);
    expect(SYN_NET_PRICES.length).toBe(7);
  });
});
