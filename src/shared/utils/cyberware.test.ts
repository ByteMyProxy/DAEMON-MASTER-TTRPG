import { describe, it, expect } from 'vitest';
import {
  BODY_SLOT_LIMIT,
  BODY_SLOT_TYPES,
  countUsedSlots,
  countBodySlots,
} from './cyberware.js';
import type { CharacterCyberware } from '../types/character.js';
import type { Cyberware } from '../types/gamedata.js';

/* ── fixtures ──────────────────────────────────────────────────────────────── */

function makeChild(name: string, type = 'neuralware'): CharacterCyberware {
  return { name, type, humanity_cost: 2, active: true };
}

function makeCatalogEntry(name: string, slotCost: number): Cyberware {
  return {
    name,
    type: 'neuralware',
    humanity_loss: '2d6',
    cost: 500,
    description: '',
    install: 'mall',
    slot_cost: slotCost,
  };
}

/* ── constants ─────────────────────────────────────────────────────────────── */

describe('BODY_SLOT_LIMIT', () => {
  it('is 7', () => {
    expect(BODY_SLOT_LIMIT).toBe(7);
  });
});

describe('BODY_SLOT_TYPES', () => {
  it('contains internal, external, fashionware', () => {
    expect(BODY_SLOT_TYPES.has('internal')).toBe(true);
    expect(BODY_SLOT_TYPES.has('external')).toBe(true);
    expect(BODY_SLOT_TYPES.has('fashionware')).toBe(true);
  });

  it('does not contain neuralware or borgware', () => {
    expect(BODY_SLOT_TYPES.has('neuralware')).toBe(false);
    expect(BODY_SLOT_TYPES.has('borgware')).toBe(false);
  });
});

/* ── countUsedSlots ────────────────────────────────────────────────────────── */

describe('countUsedSlots', () => {
  it('returns 0 for empty children list', () => {
    expect(countUsedSlots([], [])).toBe(0);
  });

  it('defaults to slot_cost 1 when item is not in catalog', () => {
    const children = [makeChild('Unknown Option'), makeChild('Also Unknown')];
    expect(countUsedSlots(children, [])).toBe(2);
  });

  it('uses catalog slot_cost when found', () => {
    const children = [makeChild('Chipware Socket'), makeChild('Interface Plugs')];
    const catalog = [
      makeCatalogEntry('Chipware Socket', 0),
      makeCatalogEntry('Interface Plugs', 1),
    ];
    expect(countUsedSlots(children, catalog)).toBe(1);
  });

  it('mixes catalog-found and catalog-missing items', () => {
    const children = [makeChild('Known'), makeChild('Unknown')];
    const catalog = [makeCatalogEntry('Known', 2)];
    // Known=2, Unknown=1 (default)
    expect(countUsedSlots(children, catalog)).toBe(3);
  });

  it('handles slot_cost of 0 (free items like Scratchers)', () => {
    const children = [makeChild('Scratchers'), makeChild('Interface Plugs')];
    const catalog = [
      makeCatalogEntry('Scratchers', 0),
      makeCatalogEntry('Interface Plugs', 1),
    ];
    expect(countUsedSlots(children, catalog)).toBe(1);
  });

  it('sums across multiple children correctly', () => {
    const children = [
      makeChild('A'), makeChild('B'), makeChild('C'), makeChild('D'),
    ];
    const catalog = [
      makeCatalogEntry('A', 1),
      makeCatalogEntry('B', 2),
      makeCatalogEntry('C', 1),
      // D not in catalog → defaults to 1
    ];
    expect(countUsedSlots(children, catalog)).toBe(5);
  });
});

/* ── countBodySlots ────────────────────────────────────────────────────────── */

describe('countBodySlots', () => {
  it('returns 0 for empty list', () => {
    expect(countBodySlots([])).toBe(0);
  });

  it('counts internal items', () => {
    const items: CharacterCyberware[] = [
      { name: 'Subdermal Armor', type: 'internal', humanity_cost: 7, active: true },
      { name: 'Toxin Binders', type: 'internal', humanity_cost: 2, active: true },
    ];
    expect(countBodySlots(items)).toBe(2);
  });

  it('counts external items', () => {
    const items: CharacterCyberware[] = [
      { name: 'Nasal Filters', type: 'external', humanity_cost: 2, active: true },
    ];
    expect(countBodySlots(items)).toBe(1);
  });

  it('counts fashionware items', () => {
    const items: CharacterCyberware[] = [
      { name: 'Techhair', type: 'fashionware', humanity_cost: 0, active: true },
      { name: 'Chemskin', type: 'fashionware', humanity_cost: 0, active: true },
    ];
    expect(countBodySlots(items)).toBe(2);
  });

  it('excludes neuralware (does not consume body slots)', () => {
    const items: CharacterCyberware[] = [
      { name: 'Neural Link', type: 'neuralware', humanity_cost: 7, active: true },
    ];
    expect(countBodySlots(items)).toBe(0);
  });

  it('excludes borgware', () => {
    const items: CharacterCyberware[] = [
      { name: 'Implanted Linear Frame', type: 'borgware', humanity_cost: 14, active: true },
    ];
    expect(countBodySlots(items)).toBe(0);
  });

  it('skips string entries in mixed array', () => {
    const mixed: (string | CharacterCyberware)[] = [
      'some-string-entry',
      { name: 'Nasal Filters', type: 'external', humanity_cost: 2, active: true },
    ];
    expect(countBodySlots(mixed)).toBe(1);
  });

  it('counts all three body-slot types together', () => {
    const items: CharacterCyberware[] = [
      { name: 'Subdermal Armor', type: 'internal', humanity_cost: 7, active: true },
      { name: 'Nasal Filters', type: 'external', humanity_cost: 2, active: true },
      { name: 'Techhair', type: 'fashionware', humanity_cost: 0, active: true },
      { name: 'Neural Link', type: 'neuralware', humanity_cost: 7, active: true },
    ];
    expect(countBodySlots(items)).toBe(3);
  });

  it('does not exceed limit awareness (counting is unbounded)', () => {
    const items: CharacterCyberware[] = Array.from({ length: 10 }, (_, i) => ({
      name: `Item${i}`,
      type: 'internal',
      humanity_cost: 1,
      active: true,
    }));
    // countBodySlots just counts; BODY_SLOT_LIMIT capping is done by the UI
    expect(countBodySlots(items)).toBe(10);
  });
});
