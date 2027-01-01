import { boughtQuality, inQuality, otherQualities, pricedAs, qualityName, WEAPON_QUALITY_ERRORS } from './weaponQuality.js';
import { canBuy } from '../rules/market.js';
import type { EconomyRow } from '../types/gamedata.js';

// Invented prices
const ROWS: EconomyRow[] = [{ name: 'q', kind: 'weapon-quality', cost: 80, poor: 25, excellent: 620 }];
const GUN = { name: '[EXAMPLE] Gun', type: 'ranged', cost: 80, availability: 'costly', damage: '2d6' };

describe('weapons in another quality (#607)', () => {
  it('gives the row as it is sold, with its price and price category', () => {
    expect(inQuality(GUN, 'weapons', 'poor', ROWS)).toEqual({ ...GUN, quality: 'poor', cost: 25, availability: 'everyday' });
    expect(inQuality({ ...GUN, quality: 'average' }, 'weapons', 'excellent', ROWS)).toEqual({ ...GUN, quality: 'excellent', cost: 620, availability: 'expensive' });
    expect(otherQualities(GUN, 'weapons', ROWS).map((o) => [o.quality, o.item.cost])).toEqual([['poor', 25], ['excellent', 620]]);
    expect(GUN).not.toHaveProperty('quality');
  });

  it.each([
    ['an exotic', { ...GUN, type: 'exotic' }, 'weapons'], ['a weapon with a quality of its own', { ...GUN, quality: 'excellent' }, 'weapons'],
    ['a price in no row', { ...GUN, cost: 81 }, 'weapons'], ['no price', { ...GUN, cost: undefined }, 'weapons'], ['something else', GUN, 'gear'],
  ])('%s is not sold in another quality', (_what, item, category) => {
    expect(inQuality(item, category, 'poor', ROWS)).toBe(WEAPON_QUALITY_ERRORS.NOT_OFFERED);
    expect(otherQualities(item, category, ROWS)).toEqual([]);
  });

  it('says so when the table is missing', () => { expect(inQuality(GUN, 'weapons', 'poor', [])).toBe(WEAPON_QUALITY_ERRORS.NO_TABLE); });

  it('keeps a category the catalog names above the price (#619)', () => {
    const rare = inQuality({ ...GUN, availability: 'luxury' }, 'weapons', 'poor', ROWS) as Record<string, unknown>;
    expect(rare.availability).toBe('luxury');
    expect(canBuy(rare, { limit: 'premium', beyond: '' })).toBe(false);
  });

  it('prices an owned weapon by its quality, and by what is stored once there is no such price', () => {
    const own = { type: 'ranged', quality: 'excellent', cost: 620 };
    expect(pricedAs(own, GUN, ROWS)?.cost).toBe(620);
    expect(pricedAs(own, GUN, [])).toBeNull();
    expect(pricedAs({ type: 'ranged' }, GUN, ROWS)).toBe(GUN);
    expect(pricedAs({ type: 'exotic', quality: 'excellent' }, { ...GUN, type: 'exotic' }, ROWS)).toEqual({ ...GUN, type: 'exotic' });
    expect(pricedAs(own, null, ROWS)).toBeNull();
  });

  it('reads and names the bought quality', () => {
    expect([{ quality: 'poor' }, { quality: 'average' }, { quality: 'poor', type: 'exotic' }, { quality: 'Poor<' }, null, 'x'].map(boughtQuality)).toEqual(['poor', undefined, undefined, undefined, undefined, undefined]);
    expect([qualityName('A', 'poor'), qualityName('A', undefined)]).toEqual(['A (Poor Quality)', 'A']);
  });
});
