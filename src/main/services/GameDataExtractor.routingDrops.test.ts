// #395 item 6: a prior gear `dropped_routing_items` entry read from the file is reduced to the RoutingDrop shape.
// Invented [EXAMPLE] data only.
import { describe, it, expect } from 'vitest';
import { projectRoutingDrop, projectRoutingDrops } from './GameDataExtractor.js';

describe('projectRoutingDrop (#395)', () => {
  it('keeps the known string keys and a scalar-only original_item; drops unknown, nested, array and denied keys', () => {
    const entry = JSON.parse(JSON.stringify({
      name: 'P', target: 'armor', ajv_errors: 'e',
      original_item: { name: 'P', cost: 5, notes: 'n', nested: { a: 1 }, list: [1], 'bad key': 'x' },
      extra: 'LEAK',
    }).replace('"name":"P","cost"', '"__proto__":"x","name":"P","cost"'));
    expect(Object.keys(entry.original_item)).toContain('__proto__');
    const out = projectRoutingDrop(entry);
    expect(out).toEqual({ name: 'P', target: 'armor', ajv_errors: 'e', original_item: { name: 'P', cost: 5, notes: 'n' } });
    expect(Object.getPrototypeOf(out!.original_item)).toBeNull();
    expect(Object.keys(out!.original_item!)).toEqual(['name', 'cost', 'notes']);
    expect(Object.keys(out!)).toEqual(['name', 'target', 'ajv_errors', 'original_item']);
  });

  it('cuts long strings: ajv_errors to 500, name to 200, target to 50, original_item values to 200', () => {
    const out = projectRoutingDrop({
      name: 'n'.repeat(300), target: 't'.repeat(80), ajv_errors: 'e'.repeat(600), original_item: { notes: 'v'.repeat(300) },
    });
    expect(out!.ajv_errors).toHaveLength(500);
    expect(out!.name).toHaveLength(200);
    expect(out!.target).toHaveLength(50);
    expect(out!.original_item!.notes).toHaveLength(200);
  });

  it('refuses an entry whose key field is not a string, or a non-object entry', () => {
    expect(projectRoutingDrop({ name: 'P', target: 5, ajv_errors: 'e' })).toBeUndefined();
    expect(projectRoutingDrop({ name: 'P', ajv_errors: 'e' })).toBeUndefined();
    expect(projectRoutingDrop(null)).toBeUndefined();
    expect(projectRoutingDrop(['P'])).toBeUndefined();
    expect(projectRoutingDrop('P')).toBeUndefined();
  });

  it('omits an array or non-plain original_item, and one with no kept key', () => {
    const base = { name: 'P', target: 'armor', ajv_errors: 'e' };
    expect(projectRoutingDrop({ ...base, original_item: ['a'] })).toEqual(base);
    expect(projectRoutingDrop({ ...base, original_item: new Date(0) })).toEqual(base);
    expect(projectRoutingDrop({ ...base, original_item: { nested: { a: 1 }, 'bad key': 'x', n: Number.NaN } })).toEqual(base);
    expect(projectRoutingDrop({ ...base, original_item: 'x' })).toEqual(base);
  });

  it('keeps at most 20 original_item keys', () => {
    const item: Record<string, number> = {};
    for (let i = 0; i < 30; i++) item[`k${i}`] = i;
    const out = projectRoutingDrop({ name: 'P', target: 'armor', ajv_errors: 'e', original_item: item });
    expect(Object.keys(out!.original_item!)).toEqual(Array.from({ length: 20 }, (_, i) => `k${i}`));
  });

  it('stops original_item at the 1024-byte budget: 10 keys of 200-char values keep exactly 4', () => {
    const item: Record<string, string> = {};
    for (let i = 0; i < 10; i++) item[`k${i}`] = 'v'.repeat(200);
    const out = projectRoutingDrop({ name: 'P', target: 'armor', ajv_errors: 'e', original_item: item });
    expect(Object.keys(out!.original_item!)).toEqual(['k0', 'k1', 'k2', 'k3']);
  });

  it('projectRoutingDrops drops invalid entries and stops at 1000', () => {
    const list = [null, { name: 1 }, ...Array.from({ length: 1005 }, (_, i) => ({ name: `R${i}`, target: 'armor', ajv_errors: 'e', x: 1 }))];
    const out = projectRoutingDrops(list);
    expect(out).toHaveLength(1000);
    expect(out[0]).toEqual({ name: 'R0', target: 'armor', ajv_errors: 'e' });
  });
});
