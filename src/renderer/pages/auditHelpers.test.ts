import { describe, it, expect } from 'vitest';
import {
  KNOWN_FIELD_NAMES, NUMERIC_FIELDS, applyFieldEdit, coerceFieldInput, correctionKey, costToAvailability,
  displayItemKey, dropItemKey, dropLogCount, fieldOptions, hasDropLogEntries, isCatalogCategory,
} from './auditHelpers';

describe('isCatalogCategory', () => {
  it('accepts all 11 catalog categories', () => {
    for (const c of ['weapons', 'armor', 'cyberware', 'gear', 'fashion', 'programs', 'vehicles',
      'skills', 'critical-injuries', 'ammunition', 'weapon-attachments']) {
      expect(isCatalogCategory(c)).toBe(true);
    }
  });

  it('rejects other strings', () => {
    expect(isCatalogCategory('critical_injuries')).toBe(false);
    expect(isCatalogCategory('__proto__')).toBe(false);
  });
});

describe('correction keys', () => {
  it('correctionKey joins category and item key', () => {
    expect(correctionKey('weapons', 'Medium Pistol')).toBe('weapons:Medium Pistol');
    expect(correctionKey('critical-injuries', 'body:Foreign Object')).toBe('critical-injuries:body:Foreign Object');
  });

  it('dropItemKey keeps the name for non-injury categories', () => {
    expect(dropItemKey('gear', { name: 'Agent', original_item: { name: 'Other' } })).toBe('gear:Agent');
  });

  it('dropItemKey keys injuries by location from original_item', () => {
    const body = dropItemKey('critical-injuries', { name: 'Foreign Object', original_item: { name: 'Foreign Object', location: 'body' } });
    const head = dropItemKey('critical-injuries', { name: 'Foreign Object', original_item: { name: 'Foreign Object', location: 'head' } });
    expect(body).toBe('critical-injuries:body:Foreign Object');
    expect(head).toBe('critical-injuries:head:Foreign Object');
    expect(body).not.toBe(head);
  });

  it('dropItemKey keeps an already location-qualified injury name', () => {
    expect(dropItemKey('critical-injuries', { name: 'head:Foreign Object' })).toBe('critical-injuries:head:Foreign Object');
  });

  it('dropItemKey falls back to the name when original_item has no usable key', () => {
    expect(dropItemKey('critical-injuries', { name: 'Foreign Object' })).toBe('critical-injuries:Foreign Object');
    expect(dropItemKey('critical-injuries', { name: 'Foreign Object', original_item: { name: 'Foreign Object', location: { toString: 1 } } }))
      .toBe('critical-injuries:Foreign Object');
  });

  it('a stored body:Foreign Object correction matches only the body drop item', () => {
    const handled = new Set([correctionKey('critical-injuries', 'body:Foreign Object')]);
    expect(handled.has(dropItemKey('critical-injuries', { name: 'Foreign Object', original_item: { name: 'Foreign Object', location: 'body' } }))).toBe(true);
    expect(handled.has(dropItemKey('critical-injuries', { name: 'Foreign Object', original_item: { name: 'Foreign Object', location: 'head' } }))).toBe(false);
  });

  it('displayItemKey shows the injury location after the name', () => {
    expect(displayItemKey('critical-injuries', 'head:Foreign Object')).toBe('Foreign Object (head)');
    expect(displayItemKey('critical-injuries', 'Foreign Object')).toBe('Foreign Object');
    expect(displayItemKey('weapons', 'body:Thing')).toBe('body:Thing');
  });
});

describe('applyFieldEdit', () => {
  it('re-derives availability from cost when the item has availability', () => {
    const next = applyFieldEdit({ name: 'Medium Pistol', cost: 100, availability: 'premium' }, 'cost', 50);
    expect(next).toEqual({ name: 'Medium Pistol', cost: 50, availability: 'costly' });
  });

  it('does not add availability to an item without one', () => {
    const next = applyFieldEdit({ name: 'Scope', cost: 100, slot_cost: 1 }, 'cost', 500);
    expect(next).toEqual({ name: 'Scope', cost: 500, slot_cost: 1 });
    expect(Object.hasOwn(next, 'availability')).toBe(false);
  });

  it('leaves availability alone for non-numeric cost or other fields', () => {
    expect(applyFieldEdit({ cost: 10, availability: 'cheap' }, 'cost', 'abc')).toEqual({ cost: 'abc', availability: 'cheap' });
    expect(applyFieldEdit({ cost: 10, availability: 'cheap' }, 'cost', Number.NaN).availability).toBe('cheap');
    expect(applyFieldEdit({ cost: 10, availability: 'cheap' }, 'name', 'X')).toEqual({ cost: 10, availability: 'cheap', name: 'X' });
  });

  it('does not mutate the input', () => {
    const item = { cost: 10, availability: 'cheap' };
    applyFieldEdit(item, 'cost', 2000);
    expect(item).toEqual({ cost: 10, availability: 'cheap' });
  });

  it('stores a __proto__ key as an own field without touching the prototype', () => {
    const next = applyFieldEdit({ name: 'X' }, '__proto__', 'y');
    expect(Object.getPrototypeOf(next)).toBe(Object.prototype);
    expect(Object.hasOwn(next, '__proto__')).toBe(true);
  });

  it('costToAvailability tiers', () => {
    expect([10, 20, 50, 100, 500, 1000, 5000, 5001].map(costToAvailability)).toEqual([
      'cheap', 'everyday', 'costly', 'premium', 'expensive', 'very_expensive', 'luxury', 'super_luxury',
    ]);
  });
});

describe('numeric and known fields', () => {
  it('treats roll and death_save_penalty as numeric', () => {
    expect(NUMERIC_FIELDS.has('roll')).toBe(true);
    expect(NUMERIC_FIELDS.has('death_save_penalty')).toBe(true);
    expect(NUMERIC_FIELDS.has('slot_cost')).toBe(true);
    expect(coerceFieldInput('roll', '7', '')).toBe(7);
    expect(coerceFieldInput('death_save_penalty', '1', 0)).toBe(1);
  });

  it('keeps text fields as strings', () => {
    expect(coerceFieldInput('quick_fix', '13', 'Paramedic DV13')).toBe('13');
    expect(coerceFieldInput('roll', '', 7)).toBe('');
    expect(coerceFieldInput('roll', 'x', 7)).toBe('x');
  });

  it('coerces a field that already holds a number', () => {
    expect(coerceFieldInput('custom', '3', 2)).toBe(3);
  });

  it('suggests the new field names', () => {
    for (const f of ['stat', 'quick_fix', 'treatment', 'roll', 'death_save_penalty', 'location', 'cost_unit']) {
      expect(KNOWN_FIELD_NAMES).toContain(f);
    }
  });
});

describe('fieldOptions', () => {
  it('category suggestions include all 11 catalog categories and skill categories', () => {
    const opts = fieldOptions('category');
    for (const c of ['weapons', 'skills', 'critical-injuries', 'ammunition', 'weapon-attachments', 'awareness', 'ranged_weapon']) {
      expect(opts).toContain(c);
    }
  });

  it('offers body/head for location and the 10 stats for stat', () => {
    expect(fieldOptions('location')).toEqual(['body', 'head']);
    expect(fieldOptions('stat')).toEqual(['INT', 'REF', 'DEX', 'TECH', 'COOL', 'WILL', 'LUCK', 'MOVE', 'BODY', 'EMP']);
    expect(fieldOptions('cost_unit')).toEqual(['per_10_units', 'per_unit']);
  });

  it('returns undefined for prototype-named and unknown keys', () => {
    expect(fieldOptions('constructor')).toBeUndefined();
    expect(fieldOptions('__proto__')).toBeUndefined();
    expect(fieldOptions('toString')).toBeUndefined();
    expect(fieldOptions('effect')).toBeUndefined();
  });
});

describe('drop log counts', () => {
  it('counts routing, dedup, truncated and incomplete', () => {
    expect(dropLogCount({
      dropped_routing_items: [{}, {}], dropped_dedup_items: [{}], truncated_count: 3, incomplete_reason: 'short',
    })).toBe(7);
  });

  it('does not count derived fields or validation drops', () => {
    expect(dropLogCount({ derived_fields: ['cost_unit'], dropped_count: 4 })).toBe(0);
  });

  it('is 0 for missing metadata and ignores malformed values', () => {
    expect(dropLogCount(undefined)).toBe(0);
    expect(dropLogCount({ truncated_count: Number.NaN, dropped_routing_items: 'x' as unknown as unknown[] })).toBe(0);
  });

  it('hasDropLogEntries shows a category with only notes', () => {
    expect(hasDropLogEntries({ derived_fields: ['cost_unit'] })).toBe(true);
    expect(hasDropLogEntries({ dropped_count: 2 })).toBe(true);
    expect(hasDropLogEntries({ incomplete_reason: '9 of 22 critical injury rows extracted' })).toBe(true);
    expect(hasDropLogEntries({})).toBe(false);
    expect(hasDropLogEntries(undefined)).toBe(false);
  });
});
