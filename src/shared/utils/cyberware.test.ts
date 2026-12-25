import { describe, it, expect } from 'vitest';
import { BODY_LOCATIONS, BODY_SLOT_LIMIT } from './cyberware.js';

describe('body locations (#544, Core PDF p.359, p.363, p.365; FAQ p.6)', () => {
  it('Fashionware, Internal and External have 7 Option Slots each', () => {
    expect([...BODY_LOCATIONS].sort()).toEqual(['external', 'fashionware', 'internal']);
    expect(BODY_SLOT_LIMIT).toBe(7);
  });
});
