import { readDriving, readOnTop, topIn, vehicleMove, wheelHands, withTop } from './driving';
import { npcHands, readConditions } from './grapple';

const CAR = { item: 'i1', name: '[EXAMPLE] Cart', move: 12 };

describe('driving', () => {
  it('reads what is stored, and nothing else', () => {
    expect(readDriving({ ...CAR, plugs: true, more: 1 })).toEqual({ ...CAR, plugs: true });
    expect(readDriving({ ...CAR, name: `\u{1F697}`.repeat(300) })!.name).toBe('\u{1F697}'.repeat(100));
    for (const bad of [null, [], 'x', {}, { ...CAR, move: 1.5 }, { ...CAR, move: 101 }, { ...CAR, move: -1 }, { ...CAR, item: '' }, { ...CAR, item: 5 }, { ...CAR, name: 5 }, Object.create(CAR)]) expect(readDriving(bad)).toBeUndefined();
    for (const bad of [null, { seq: 0, from: 1 }, { seq: 1 }, { seq: 1, from: '2' }, { seq: 1, from: Infinity }]) expect(readOnTop(bad)).toBeUndefined();
    expect(readConditions(JSON.stringify({ driving: CAR, on_top: { seq: 2, from: 3, was: 'x' } }))).toEqual({ driving: CAR, on_top: { seq: 2, from: 3 } });
  });
  it('knows the MOVE from the live row, then the stored one, or not at all', () => {
    expect(vehicleMove('{"combat_move":4}', { combat_move: 9 })).toBe(9);
    expect(vehicleMove({ combat_move: 4 }, null)).toBe(4);
    expect(vehicleMove({ combat_move: '4' }, { combat_move: 4000 })).toBeNull();
  });
  it('orders a Round: the last one placed first, each from their Round on, an earlier place until then', () => {
    const tops = new Map([['a', { seq: 1, from: 2 }], ['c', { seq: 2, from: 3, was: undefined }], ['d', { seq: 4, from: 4, was: 3 }]]);
    const order = ['a', 'b', 'c', 'd'];
    expect([1, 2, 3, 4].map((r) => withTop(order, tops, r).join(''))).toEqual(['dabc', 'dabc', 'dcab', 'dcab']);
    expect(topIn(undefined, 5)).toBeUndefined();
  });
  it('a wheel takes a hand, Interface Plugs do not', () => {
    const me = { grapple: null, shield: { name: 'S', current: 5, max: 5, in_hand: true }, critical_injuries: [] };
    expect([npcHands(me as never), npcHands({ ...me, driving: CAR } as never), npcHands({ ...me, driving: { ...CAR, plugs: true } } as never)]).toEqual([1, 0, 1]);
    expect(wheelHands(null)).toBe(0);
  });
});
