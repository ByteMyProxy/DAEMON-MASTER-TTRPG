// #122: reading an offer and the host's answer. Invented [EXAMPLE] data.
import { describe, it, expect } from 'vitest';
import { BARTER_LIMITS, answered, readHostAnswer, readTradeOffer, tradeText, type Good, type Trade } from './barter.js';
import { EVENT_NAME_MAX } from './livingEvents.js';

const [A, B] = ['0f8fad5b-d9cb-469f-a165-70867728950e', '7c9e6679-7425-40de-944b-e07fc1f90ae7'];
const give = [{ inventoryId: A, quantity: 2 }];
const want = { key: 'gear:lamp' };

describe('an offer', () => {
  it('is read as sent', () => {
    expect(readTradeOffer({ give, want })).toEqual({ give, want });
    expect(readTradeOffer({ give, want: { key: 'ammunition:basic', ammo_type: 'heavy_pistol' } })?.want.ammo_type).toBe('heavy_pistol');
  });
  it.each([
    [null], [{}], [{ give }], [{ give: [], want }], [{ give, want, price: 1 }], [{ give, want: { key: '' } }], [{ give, want: { key: 'x'.repeat(257) } }], [{ give, want: { ...want, cost: 1 } }],
    [{ give, want: { ...want, ammo_type: 'soup' } }], [{ give: [...give, ...give], want }], [{ give: [{ inventoryId: 'x', quantity: 1 }], want }],
    ...[0, -1, 1.5, '1', NaN, BARTER_LIMITS.quantity + 1].map((quantity) => [{ give: [{ inventoryId: A, quantity }], want }] as const),
    [{ give: [{ inventoryId: A, quantity: 1, value: 9 }], want }], [{ give: Array.from({ length: 21 }, () => give[0]), want }],
  ])('refuses %j', (body) => { expect(readTradeOffer(body)).toBeNull(); });

  it('gets the answer it got before, whatever the order; a trade that was made is no answer', () => {
    const two = [{ inventoryId: A, quantity: 1 }, { inventoryId: B, quantity: 1 }];
    const trade: Trade = { id: B, give: two, offered: ['Rope', 'Lamp'].sort(), want: { ...want, name: 'Lamp' }, decision: 'decline', line: 'No.' };
    const same = { give: [...two].reverse(), want };
    expect(answered({ trades: [trade] }, same, trade.offered)).toBe(trade);
    expect(answered({ trades: [trade] }, same, ['Lamp', 'Rope (2 rounds)'])).toBeUndefined();
    expect(answered({ trades: [trade] }, { give, want }, trade.offered)).toBeUndefined();
    expect(answered({ trades: [{ ...trade, done: true }] }, same, trade.offered)).toBeUndefined();
    expect(answered({}, same, [])).toBeUndefined();
  });
});

describe("the host's answer", () => {
  const shown: Good[] = [{ key: 'gear:lamp', name: 'Lamp' }, { key: 'gear:rope', name: 'Rope' }, { key: 'gear:map', name: 'Map' }];
  it('accepts, declines or names goods from the list', () => {
    expect(readHostAnswer({ decision: 'accept', line: ' Fine\n by\u202E me. ', goods: [2] }, shown, want)).toEqual({ decision: 'accept', line: 'Fine by me.' });
    expect(readHostAnswer({ decision: 'counter', line: 'These.', goods: [2, 3] }, shown, want)).toEqual({ decision: 'counter', line: 'These.', goods: [shown[1], shown[2]] });
    expect(readHostAnswer({ decision: 'counter', line: 'And this.', goods: [1, 2] }, shown, want)?.goods).toHaveLength(2);
    expect(readHostAnswer({ decision: 'decline', line: `<b>${'x'.repeat(5000)}` }, shown, want)?.line).toHaveLength(BARTER_LIMITS.line);
  });
  it.each([
    [null], ['yes'], [{}], [{ decision: 'maybe', line: 'x' }], [{ decision: 'accept' }], [{ decision: 'accept', line: ' ' }], [{ decision: 'counter', line: 'x' }],
    ...[[], [0], [4], [1.5], ['2'], [2, 2], [1], [1, 2, 3, 1, 2], 2, [null]].map((goods) => [{ decision: 'counter', line: 'x', goods }] as const),
  ])('is unclear: %j', (raw) => { expect(readHostAnswer(raw, shown, want)).toBeNull(); });
});

it('says what was traded, short enough for a note', () => {
  expect(tradeText(['Lamp'], [{ name: 'Rope' }, { name: 'Basic', ammo_type: 'heavy_pistol' }])).toBe('Lamp for Rope and Basic (heavy pistol)');
  expect(tradeText(['a', 'b', 'c', 'd'], [{ name: 'e' }])).toBe('a, b and 2 more for e');
  expect(tradeText(Array(20).fill('x'.repeat(200)), Array(4).fill({ name: 'y'.repeat(200) })).length).toBeLessThanOrEqual(EVENT_NAME_MAX);
  // A name with its quality (#607) is not cut
  expect(tradeText(['[EXAMPLE] Practice Baton (Excellent Quality)'], [{ name: '[EXAMPLE] Training Sidearm', quality: 'poor' }])).toBe('[EXAMPLE] Practice Baton (Excellent Quality) for [EXAMPLE] Training Sidearm (Poor Quality)');
});
