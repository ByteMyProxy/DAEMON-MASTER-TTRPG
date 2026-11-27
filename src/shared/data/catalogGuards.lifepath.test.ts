// #260 Phase 1 (plan .omc/02_plans/issue-260.md). Owner decision: lifepath is an extraction category from the player's
// Core Rulebook; rows are flat records { table, table_label, role?, die 6|10, roll_min, roll_max, result, detail? }.
// Expected values come from the plan's record contract, not from the implementation.
import { describe, it, expect } from 'vitest';
import { CATALOG_VALIDATORS } from './catalogGuards';
import { CATALOG_CATEGORIES, catalogItemKey, precedenceKey, LIFEPATH_GENERIC_TABLES, isCompleteLifepathTable } from '../types/gamedata';

const ok = {
  table: 'cultural_origins', table_label: 'Cultural Origins', die: 10, roll_min: 6, roll_max: 6,
  result: 'Synthetic Region', detail: 'Synthetic Language A, Synthetic Language B',
};

describe('lifepath catalog category (#260)', () => {
  it('is a catalog category with a validator', () => {
    expect(CATALOG_CATEGORIES).toContain('lifepath');
    expect(typeof CATALOG_VALIDATORS.lifepath).toBe('function');
  });

  it('accepts a valid row, a range row and a role row', () => {
    const v = CATALOG_VALIDATORS.lifepath;
    expect(v(ok)).toBe(true);
    expect(v({ ...ok, table: 'sweet_revenge', die: 6, roll_min: 1, roll_max: 2, detail: undefined })).toBe(true);
    expect(v({ ...ok, table: 'solo_type', role: 'Solo' })).toBe(true);
  });

  it('rejects out-of-contract rows', () => {
    const v = CATALOG_VALIDATORS.lifepath;
    expect(v({ ...ok, roll_min: 0 })).toBe(false);
    expect(v({ ...ok, roll_min: 11, roll_max: 11 })).toBe(false);
    expect(v({ ...ok, die: 6, roll_min: 7, roll_max: 7 })).toBe(false);
    expect(v({ ...ok, roll_min: 5, roll_max: 4 })).toBe(false);
    expect(v({ ...ok, roll_min: 2.5 })).toBe(false);
    expect(v({ ...ok, die: 8 })).toBe(false);
    expect(v({ ...ok, role: 'Wizard' })).toBe(false);
    expect(v({ ...ok, table: 'Cultural Origins' })).toBe(false);
    expect(v({ ...ok, result: 'x'.repeat(501) })).toBe(false);
    expect(v({ ...ok, result: '' })).toBe(false);
    expect(v(JSON.parse('{"__proto__":{"x":1},"table":"cultural_origins","table_label":"C","die":10,"roll_min":1,"roll_max":1,"result":"r"}'))).toBe(false);
  });

  it('keys rows as table:roll_min', () => {
    expect(catalogItemKey('lifepath', ok as never)).toBe('cultural_origins:6');
  });

  it('accepts the load-time source tag and keys precedence as table|roll_min', () => {
    expect(CATALOG_VALIDATORS.lifepath({ ...ok, source: 'cyberpunk-red' })).toBe(true);
    expect(precedenceKey('lifepath', ok)).toBe('cultural_origins|6');
  });

  it('accepts any source string, however long (load-time tag, never book text)', () => {
    expect(CATALOG_VALIDATORS.lifepath({ ...ok, source: 's'.repeat(300) })).toBe(true);
    expect(CATALOG_VALIDATORS.lifepath({ ...ok, source: 7 })).toBe(false);
  });

  it('rejects unknown own keys', () => {
    expect(CATALOG_VALIDATORS.lifepath({ ...ok, name: 'x' })).toBe(false);
  });

  it('a table is complete only when one die and the ranges cover 1..die without gap or overlap (T1-A2)', () => {
    const d6 = (ranges: [number, number][], die = 6) => ranges.map(([roll_min, roll_max]) => ({ die, roll_min, roll_max }));
    expect(isCompleteLifepathTable(d6([[1, 2], [3, 4], [5, 6]]))).toBe(true);
    expect(isCompleteLifepathTable(d6([[1, 2], [4, 6]]))).toBe(false);
    expect(isCompleteLifepathTable(d6([[1, 3], [3, 6]]))).toBe(false);
    expect(isCompleteLifepathTable(d6([[1, 5]]))).toBe(false);
    expect(isCompleteLifepathTable([{ die: 6, roll_min: 1, roll_max: 3 }, { die: 10, roll_min: 4, roll_max: 6 }])).toBe(false);
    expect(isCompleteLifepathTable([])).toBe(false);
  });

  it('names the 19 generic Core Rulebook tables used for completeness', () => {
    expect(LIFEPATH_GENERIC_TABLES).toHaveLength(19);
    expect(new Set(LIFEPATH_GENERIC_TABLES).size).toBe(19);
    expect(LIFEPATH_GENERIC_TABLES).toContain('valued_person');
    expect(LIFEPATH_GENERIC_TABLES).toContain('cultural_origins');
    expect(LIFEPATH_GENERIC_TABLES).toContain('tragic_love_affairs');
  });
});
