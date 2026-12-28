// #619: what can be bought through whom (Core PDF p.386, p.161-162). Invented rows.
import { describe, it, expect } from 'vitest';
import { SYN_ECONOMY } from '../data/__fixtures__/syntheticCatalog.js';
import { MARKET_ERRORS, canBuy, marketAccess, marketCategory } from './market.js';

const reach = (rank: unknown, role = 'Fixer') => marketAccess({ role, role_ability_rank: rank }, SYN_ECONOMY);

describe('market limit', () => {
  it('the street has items up to Premium; the price decides, or a higher category the catalog names', () => {
    const street = reach(9, 'Solo');
    expect(street).toEqual({ limit: 'premium', beyond: MARKET_ERRORS.STREET });
    expect([5, 100, 499, 500, 50_000].map((cost) => canBuy({ cost }, street))).toEqual([true, true, true, false, false]);
    expect(canBuy({ cost: 90, availability: 'expensive' }, street)).toBe(false);
    expect(marketCategory({ cost: 50_000, availability: 'luxury' })).toBe('super_luxury');
    expect(marketCategory({ cost: 100, availability: 'rare' })).toBe('premium');
    expect(canBuy({ cost: Number.NaN, availability: 'cheap' }, street)).toBe(false);
  });

  it('a Fixer sources by the ranks reached, never less than the street; a rank without a new line keeps the last one', () => {
    expect([1, 3, 4, 5, 6, 8, 9, 10].map((r) => reach(r).limit)).toEqual(['premium', 'premium', 'expensive', 'expensive', 'expensive', 'expensive', 'super_luxury', 'super_luxury']);
    expect(reach(4).beyond).toBe(MARKET_ERRORS.FIXER);
  });

  it('an unknown rank or a missing table never opens more, and says why', () => {
    for (const rank of [null, undefined, 0, 2.5, '9']) expect(reach(rank)).toEqual({ limit: 'premium', beyond: MARKET_ERRORS.NO_RANK });
    expect(marketAccess({ role: 'Fixer', role_ability_rank: 10 }, SYN_ECONOMY.filter((r) => r.kind !== 'operator'))).toEqual({ limit: 'premium', beyond: MARKET_ERRORS.NO_TABLE });
  });
});
