// #473 Phase 5: fashion grid columns use the catalog slot names (src/shared/data/fashion.ts).
import { describe, it, expect } from 'vitest';
import { FASHION_SLOTS } from '@shared/data/fashion';
import { fashionColumnOf, fashionColumns } from './fashionGrid';

const rows = [...FASHION_SLOTS.map((slot) => ({ category: slot })), { category: '[EXAMPLE] Cape' }];

describe('fashionColumns / fashionColumnOf', () => {
  it('the 9 printed slots plus [EXAMPLE] Cape give 10 columns, cape last', () => {
    const cols = fashionColumns(rows);
    expect(cols).toHaveLength(10);
    expect(cols.slice(0, 9)).toEqual([...FASHION_SLOTS]);
    expect(cols[9]).toBe('[EXAMPLE] Cape');
  });

  it('an empty catalog still shows the 9 printed slots; a legacy plural adds no column', () => {
    expect(fashionColumns([])).toEqual([...FASHION_SLOTS]);
    expect(fashionColumns([{ category: 'Tops' }, { category: 'Hat' }, { category: '' }])).toEqual([...FASHION_SLOTS]);
  });

  it('each of the 9 slot rows and a legacy Tops row maps to exactly one column (Tops -> Top)', () => {
    const cols = fashionColumns(rows);
    for (const slot of FASHION_SLOTS) {
      expect(cols.filter((c) => c === fashionColumnOf(slot, cols))).toEqual([slot]);
    }
    expect(fashionColumnOf('Tops', cols)).toBe('Top');
    expect(fashionColumnOf('[EXAMPLE] Cape', cols)).toBe('[EXAMPLE] Cape');
    expect(fashionColumnOf('__proto__', cols)).toBeUndefined();
  });

  it('extra slots are sorted and deduplicated by slot key (first spelling kept)', () => {
    const cols = fashionColumns([{ category: '[EXAMPLE] Wraps' }, { category: '[EXAMPLE] Cape' }, { category: '[example] capes' }]);
    expect(cols.slice(9)).toEqual(['[EXAMPLE] Cape', '[EXAMPLE] Wraps']);
  });
});
