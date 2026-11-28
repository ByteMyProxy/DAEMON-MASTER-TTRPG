import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { DatabaseService } from './database/sqlite.js';
import { CorrectionStoreService } from './CorrectionStoreService.js';
import fs from 'fs';
import path from 'path';

const TEST_DB_DIR = './test-data-corrections';
const TEST_DB = path.join(TEST_DB_DIR, 'test.sqlite');

function makeBase(overrides: Record<string, unknown> = {}) {
  return {
    sourcebook_slug: 'cyberpunk-red',
    category: 'weapons',
    item_name: 'Medium Pistol',
    field: 'description',
    old_value: 'Standard sidearm',
    new_value: 'Updated description',
    source: 'manual' as const,
    approved_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('CorrectionStoreService', () => {
  let db: DatabaseService;
  let svc: CorrectionStoreService;

  beforeEach(() => {
    if (fs.existsSync(TEST_DB_DIR)) fs.rmSync(TEST_DB_DIR, { recursive: true });
    db = new DatabaseService(TEST_DB);
    svc = new CorrectionStoreService(db);
  });

  afterEach(() => {
    db.close();
    if (fs.existsSync(TEST_DB_DIR)) fs.rmSync(TEST_DB_DIR, { recursive: true });
  });

  it('insert returns the created correction with generated id', () => {
    const result = svc.insert(makeBase());
    expect(result.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.sourcebook_slug).toBe('cyberpunk-red');
    expect(result.item_name).toBe('Medium Pistol');
    expect(result.stale).toBe(0);
    expect(result.applied_at).toBeNull();
  });

  it('listActive returns non-stale corrections ordered by approved_at ASC', () => {
    svc.insert(makeBase({ approved_at: '2026-01-03T00:00:00Z' }));
    svc.insert(makeBase({ field: 'damage', old_value: '2d6', new_value: '2d6+1', approved_at: '2026-01-01T00:00:00Z' }));
    const staleId = svc.insert(makeBase({ field: 'notes', old_value: '', new_value: 'x', approved_at: '2026-01-02T00:00:00Z' })).id;
    svc.markStale(staleId, 'item_not_found');

    const active = svc.listActive();
    expect(active).toHaveLength(2);
    // earliest approved_at first
    expect(active[0].field).toBe('damage');
    expect(active[1].field).toBe('description');
  });

  it('listActive filters by slug', () => {
    svc.insert(makeBase({ sourcebook_slug: 'cyberpunk-red' }));
    svc.insert(makeBase({ sourcebook_slug: 'black-chrome' }));
    const result = svc.listActive('cyberpunk-red');
    expect(result).toHaveLength(1);
    expect(result[0].sourcebook_slug).toBe('cyberpunk-red');
  });

  it('listActive filters by category', () => {
    svc.insert(makeBase({ category: 'weapons' }));
    svc.insert(makeBase({ category: 'armor', item_name: 'Light Armorjack', field: 'description', old_value: 'x', new_value: 'y' }));
    const result = svc.listActive(undefined, 'armor');
    expect(result).toHaveLength(1);
    expect(result[0].category).toBe('armor');
  });

  it('list returns all corrections including stale', () => {
    const id = svc.insert(makeBase()).id;
    svc.markStale(id, 'value_changed');

    const all = svc.list();
    expect(all).toHaveLength(1);
    expect(all[0].stale).toBe(1);
  });

  it('markStale sets stale=1 and stale_reason', () => {
    const id = svc.insert(makeBase()).id;
    svc.markStale(id, 'field_not_found');

    const all = svc.list();
    expect(all[0].stale).toBe(1);
    expect(all[0].stale_reason).toBe('field_not_found');
  });

  it('markApplied sets applied_at timestamp', () => {
    const id = svc.insert(makeBase()).id;
    svc.markApplied(id);

    const all = svc.list();
    expect(all[0].applied_at).toBeTruthy();
  });

  it('delete removes the record and returns true', () => {
    const id = svc.insert(makeBase()).id;
    const deleted = svc.delete(id);

    expect(deleted).toBe(true);
    expect(svc.list()).toHaveLength(0);
  });

  // #359 Phase 2: corrections die with the sourcebook name (DELETE route, no row left with the name)
  it('deleteBySlug removes every correction of the slug (active and stale, all three types) and nothing else', () => {
    svc.insert(makeBase({ sourcebook_slug: 'book-a' }));
    const stale = svc.insert(makeBase({ sourcebook_slug: 'book-a', field: 'damage', old_value: '2d6', new_value: '3d6' })).id;
    svc.markStale(stale, 'value_changed');
    svc.insertUpsert({ sourcebook_slug: 'book-a', category: 'weapons', item_name: 'New Gun', item_json: '{}', source: 'manual' });
    svc.insertRemove({ sourcebook_slug: 'book-a', category: 'weapons', item_name: 'Old Gun', source: 'manual' });
    const other = svc.insert(makeBase({ sourcebook_slug: 'book-b' })).id;

    expect(svc.deleteBySlug('book-a')).toBe(4);
    expect(svc.list('book-a')).toHaveLength(0);
    expect(svc.list().map(c => c.id)).toEqual([other]);
    expect(svc.deleteBySlug('book-a')).toBe(0);
  });

  it('delete returns false for unknown id', () => {
    const deleted = svc.delete('00000000-0000-4000-8000-000000000099');
    expect(deleted).toBe(false);
  });
});
