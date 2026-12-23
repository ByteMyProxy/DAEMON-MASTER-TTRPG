import { isLuxuryItem } from './priceCategory.js';

describe('isLuxuryItem (#481)', () => {
  it.each([
    [{ cost: 100, availability: 'luxury' }, true],
    [{ cost: 100, availability: 'super_luxury' }, true],
    [{ cost: 9000, availability: 'expensive' }, false],
    [{ cost: 5000 }, true],
    [{ cost: 1500 }, false],
    [{ cost: 'x' }, false],
    [{}, false],
  ])('%j -> %s', (item, expected) => {
    expect(isLuxuryItem(item)).toBe(expected);
  });
});
