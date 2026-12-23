// #488: the Luck Pool rule (Core PDF p.73, p.131).
import { it, expect } from 'vitest';
import { copyLuck, currentLuck, fillLuck, maxLuck } from './luck.js';

const of = (LUCK: unknown, current_luck?: unknown) => ({ stats: { LUCK }, ...(current_luck === undefined ? {} : { current_luck }) });

it.each([
  [of(6), 6, 6], [of(6, 2), 6, 2], [of(6, 0), 6, 0], [of(0), 0, 0],
  [of(6, 9), 6, 6], [of(6, -1), 6, 6], [of(6, 2.5), 6, 6], [of(6, '2'), 6, 6], [of(6, null), 6, 6],
  [of(undefined, 2), null, null], [of('6', 2), null, null], [of(5.5), null, null], [{}, null, null], [null, null, null],
  [{ stats: Object.create({ LUCK: 6 }) }, null, null], [Object.assign(Object.create({ current_luck: 1 }), of(6)), 6, 6],
])('%j -> maximum %s, current %s', (character, max, current) => {
  expect(maxLuck(character)).toBe(max);
  expect(currentLuck(character)).toBe(current);
});

it('fills to the STAT and stores nothing without one', () => {
  const c = of(7, 1);
  fillLuck(c);
  expect(c.current_luck).toBe(7);
  const none = { current_luck: 3 };
  fillLuck(none);
  expect(none).toEqual({});
});

it('copies only a usable stored value', () => {
  const to = { current_luck: 4 };
  expect(copyLuck({ current_luck: 'x' }, to)).toBe(false);
  expect(copyLuck({}, to)).toBe(false);
  expect(to.current_luck).toBe(4);
  expect(copyLuck({ current_luck: 0 }, to)).toBe(true);
  expect(to.current_luck).toBe(0);
});
