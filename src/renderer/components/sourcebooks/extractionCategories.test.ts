import { describe, it, expect } from 'vitest';
import { CATALOG_CATEGORIES } from '@shared/types/gamedata';
import { EXTRACTION_ORDER, categoryBadges, categoryLabel, failedChunksNote, hasExtractionLoss } from './extractionCategories';

describe('EXTRACTION_ORDER', () => {
  it('lists the original 7 in their previous order, then the 4 #259 categories, then lifepath, situational-modifiers, role-templates and net-architecture', () => {
    expect(EXTRACTION_ORDER).toEqual([
      'weapons', 'cyberware', 'gear', 'armor', 'fashion', 'programs', 'vehicles',
      'skills', 'critical-injuries', 'ammunition', 'weapon-attachments', 'lifepath', 'situational-modifiers', 'role-templates', 'net-architecture', 'item-repair', 'medical-services', 'range-table', 'special-moves', 'economy', 'hazards', 'npc-stat-blocks', 'encounters', 'role-abilities',
    ]);
  });

  it('covers every catalog category exactly once', () => {
    expect([...EXTRACTION_ORDER].sort()).toEqual([...CATALOG_CATEGORIES].sort());
  });
});

describe('categoryLabel', () => {
  it('labels the new categories', () => {
    expect(categoryLabel('skills')).toBe('Skills');
    expect(categoryLabel('critical-injuries')).toBe('Critical Injuries');
    expect(categoryLabel('ammunition')).toBe('Ammunition');
    expect(categoryLabel('weapon-attachments')).toBe('Weapon Attachments');
    expect(categoryLabel('lifepath')).toBe('Lifepath');
    expect(categoryLabel('situational-modifiers')).toBe('Situational Modifiers');
    expect(categoryLabel('role-templates')).toBe('Role Templates');
    expect(categoryLabel('net-architecture')).toBe('NET Architecture');
  });

  it('keeps the original labels', () => {
    expect(categoryLabel('weapons')).toBe('Weapons');
    expect(categoryLabel('vehicles')).toBe('Vehicles');
  });

  it('has a label for every catalog category', () => {
    for (const cat of CATALOG_CATEGORIES) expect(categoryLabel(cat)).not.toBe(cat);
  });
});

describe('categoryBadges', () => {
  it('returns nothing for missing or clean metadata', () => {
    expect(categoryBadges(undefined)).toEqual([]);
    expect(categoryBadges(null)).toEqual([]);
    expect(categoryBadges({})).toEqual([]);
    expect(categoryBadges({ dropped_count: 0, derived_fields: [] })).toEqual([]);
  });

  it('reports incomplete_reason', () => {
    expect(categoryBadges({ incomplete_reason: '9 of 22 critical injury rows extracted' })).toEqual([
      { kind: 'incomplete', text: 'Incomplete: 9 of 22 critical injury rows extracted' },
    ]);
  });

  it('reports derived fields with a verify prompt', () => {
    expect(categoryBadges({ derived_fields: ['cost_unit'] })).toEqual([
      { kind: 'derived', text: 'cost_unit derived: please verify' },
    ]);
  });

  it('reports dropped counts', () => {
    expect(categoryBadges({ dropped_count: 3 })).toEqual([
      { kind: 'dropped', text: '3 dropped by schema validation' },
    ]);
  });

  it('orders badges incomplete, derived, dropped', () => {
    const kinds = categoryBadges({ dropped_count: 1, derived_fields: ['cost_unit'], incomplete_reason: 'x' })
      .map(b => b.kind);
    expect(kinds).toEqual(['incomplete', 'derived', 'dropped']);
  });

  it('ignores malformed values from the metadata file', () => {
    const bad = {
      incomplete_reason: { toString: () => 'x' },
      derived_fields: [5, null, '', { a: 1 }],
      dropped_count: '4',
    } as unknown as Parameters<typeof categoryBadges>[0];
    expect(categoryBadges(bad)).toEqual([]);
    expect(categoryBadges({ dropped_count: Number.NaN })).toEqual([]);
    expect(categoryBadges({ derived_fields: 'cost_unit' as unknown as string[] })).toEqual([]);
  });
});

// #285 expected values are hand-written from the plan
describe('failedChunksNote', () => {
  it('describes failed chunks, singular and plural', () => {
    expect(failedChunksNote({ failed_chunks: 1 })).toBe('1 chunk failed');
    expect(failedChunksNote({ failed_chunks: 3 })).toBe('3 chunks failed');
  });

  it('returns null for missing, zero, negative, non-integer or malformed values', () => {
    expect(failedChunksNote(undefined)).toBeNull();
    expect(failedChunksNote({})).toBeNull();
    expect(failedChunksNote({ failed_chunks: 0 })).toBeNull();
    expect(failedChunksNote({ failed_chunks: -2 })).toBeNull();
    expect(failedChunksNote({ failed_chunks: 1.5 })).toBeNull();
    expect(failedChunksNote({ failed_chunks: '2' as unknown as number })).toBeNull();
  });
});

describe('hasExtractionLoss', () => {
  it('is false for no metadata and for clean empty categories', () => {
    expect(hasExtractionLoss(null)).toBe(false);
    expect(hasExtractionLoss({} as never)).toBe(false);
    expect(hasExtractionLoss({ weapons: { status: 'success', count: 0 } } as never)).toBe(false);
  });

  it('is true when any category dropped items, dropped routed items, or has validation warnings', () => {
    expect(hasExtractionLoss({ gear: { status: 'success', count: 0, dropped_count: 2 } } as never)).toBe(true);
    expect(hasExtractionLoss({ gear: { status: 'success', count: 0, dropped_routing_items: [{ name: 'x', target: 'armor', ajv_errors: 'y' }] } } as never)).toBe(true);
    expect(hasExtractionLoss({ gear: { status: 'success', count: 0, validation_warnings: [{ item_name: 'x', field: 'effect', discrepancies: 'y' }] } } as never)).toBe(true);
  });

  it('ignores malformed values from the metadata file', () => {
    expect(hasExtractionLoss({ gear: { status: 'success', count: 0, dropped_count: '2', dropped_routing_items: 'x', validation_warnings: {} } } as never)).toBe(false);
  });
});
