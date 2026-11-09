import { canAddPair } from './pairedAdd';

// A pair adds two copies, so it fits only when owned + 2 <= max_per_character; no limit -> always fits.
describe('canAddPair', () => {
  it('allows a pair when two copies still fit', () => {
    expect(canAddPair(0, 2)).toBe(true);
  });

  it('refuses a pair when only one copy or none still fits', () => {
    expect(canAddPair(1, 2)).toBe(false);
    expect(canAddPair(2, 2)).toBe(false);
  });

  it('allows a pair when the item has no per-character limit', () => {
    expect(canAddPair(0, undefined)).toBe(true);
    expect(canAddPair(5, undefined)).toBe(true);
  });
});
