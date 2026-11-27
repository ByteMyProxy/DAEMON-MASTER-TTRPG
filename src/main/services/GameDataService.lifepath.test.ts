// #260 Phase 3: lifepath rows (no name) through GameDataService with temp base and expansions dirs.
// Synthetic rows only. No lifepath data ships and there is no fallback (owner decision, T1-A6).
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { GameDataService } from './GameDataService.js';
import { CorrectionStoreService } from './CorrectionStoreService.js';
import { DatabaseService } from './database/sqlite.js';

const W = { name: 'Test Pistol', type: 'ranged', damage: '2d6', rof: 2, cost: 50, availability: 'costly' };

function lp(table: string, roll: number, extra: Record<string, unknown> = {}) {
  return { table, table_label: `Label ${table}`, die: 10, roll_min: roll, roll_max: roll, result: `${table}-${roll}`, ...extra };
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  vi.restoreAllMocks();
});

function setup(opts: { base?: Record<string, unknown>; expansions?: Record<string, unknown>; withStore?: boolean } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gds-lifepath-'));
  const baseDataDir = path.join(root, 'base');
  const expansionsDir = path.join(root, 'expansions');
  fs.mkdirSync(baseDataDir);
  fs.mkdirSync(expansionsDir);
  for (const [k, v] of Object.entries(opts.base ?? {})) fs.writeFileSync(path.join(baseDataDir, `${k}.json`), JSON.stringify(v));
  for (const [k, v] of Object.entries(opts.expansions ?? {})) fs.writeFileSync(path.join(expansionsDir, `${k}.json`), JSON.stringify(v));
  let db: DatabaseService | undefined;
  let store: CorrectionStoreService | undefined;
  if (opts.withStore) {
    db = new DatabaseService(path.join(root, 'test.sqlite'));
    store = new CorrectionStoreService(db);
  }
  cleanups.push(() => {
    db?.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const svc = new GameDataService(store, { baseDataDir, expansionsDir });
  return { svc, store };
}

type Row = Record<string, unknown>;
const lifepath = (svc: GameDataService) => (svc.getAll() as unknown as Record<string, Row[]>).lifepath;

describe('GameDataService lifepath (#260)', () => {
  it('loads core lifepath rows although they have no name, tagged with their source', () => {
    const { svc } = setup({ expansions: { 'cyberpunk-red': { weapons: [W], lifepath: [lp('cultural_origins', 6), lp('personality', 1)] } } });
    svc.init();
    expect(lifepath(svc)).toHaveLength(2);
    expect(lifepath(svc)[0]).toMatchObject({ table: 'cultural_origins', roll_min: 6, source: 'cyberpunk-red' });
  });

  it('drops invalid lifepath rows with the shared guard', () => {
    const { svc } = setup({ expansions: { 'cyberpunk-red': { lifepath: [lp('personality', 1), lp('personality', 2, { die: 6, roll_min: 7, roll_max: 7 })] } } });
    svc.init();
    expect(lifepath(svc)).toHaveLength(1);
  });

  it('a supplement row with the same table|roll_min is dropped by precedence; the core row wins', () => {
    const { svc } = setup({
      expansions: {
        'cyberpunk-red': { lifepath: [lp('cultural_origins', 6)] },
        'a-supplement': { lifepath: [lp('cultural_origins', 6, { result: 'Supplement text' })] },
      },
    });
    svc.init();
    expect(lifepath(svc)).toHaveLength(1);
    expect(lifepath(svc)[0]).toMatchObject({ result: 'cultural_origins-6', source: 'cyberpunk-red' });
  });

  it('a supplement never fills a gap in a core table, but may add its own tables (A7)', () => {
    const { svc } = setup({
      expansions: {
        'cyberpunk-red': { lifepath: [lp('friends', 1), lp('friends', 2)] },
        'a-supplement': { lifepath: [lp('friends', 3), lp('supplement_table', 1)] },
      },
    });
    svc.init();
    expect(lifepath(svc).map(r => `${r.table}:${r.roll_min}`)).toEqual(['friends:1', 'friends:2', 'supplement_table:1']);
  });

  describe('no lifepath fallback (T1-A6)', () => {
    const baseFile = [lp('cultural_origins', 1), lp('cultural_origins', 2)];

    it('a valid-shaped base lifepath.json is never read without a core file', () => {
      const { svc } = setup({ base: { lifepath: baseFile, weapons: [W] } });
      svc.init();
      expect(lifepath(svc)).toHaveLength(0);
      expect(svc.getBaseCatalog('lifepath')).toEqual([]);
    });

    it('a valid-shaped base lifepath.json is never read when the core file has 0 lifepath rows', () => {
      const { svc } = setup({ base: { lifepath: baseFile }, expansions: { 'cyberpunk-red': { weapons: [W], lifepath: [] } } });
      svc.init();
      expect(lifepath(svc)).toHaveLength(0);
    });
  });

  describe('corrections keyed table:roll_min', () => {
    it('an item_upsert replaces the row with that key', () => {
      const { svc, store } = setup({ withStore: true, expansions: { 'cyberpunk-red': { lifepath: [lp('cultural_origins', 6)] } } });
      const c = store!.insertUpsert({ sourcebook_slug: 'cyberpunk-red', category: 'lifepath', item_name: 'cultural_origins:6', item_json: JSON.stringify(lp('cultural_origins', 6, { result: 'Corrected' })), source: 'manual' });
      svc.init();
      expect(lifepath(svc)).toHaveLength(1);
      expect(lifepath(svc)[0].result).toBe('Corrected');
      expect(store!.list().find(x => x.id === c.id)!.applied_at).not.toBeNull();
    });

    it('an item_upsert whose row key differs from item_name is invalid', () => {
      const { svc, store } = setup({ withStore: true, expansions: { 'cyberpunk-red': { lifepath: [lp('cultural_origins', 6)] } } });
      const c = store!.insertUpsert({ sourcebook_slug: 'cyberpunk-red', category: 'lifepath', item_name: 'cultural_origins:6', item_json: JSON.stringify(lp('cultural_origins', 7)), source: 'manual' });
      svc.init();
      expect(lifepath(svc)[0].roll_min).toBe(6);
      expect(store!.list().find(x => x.id === c.id)!.stale_reason).toBe('invalid_item');
    });

    it('an item_upsert for a new key appends; a case-different key replaces the same row', () => {
      const { svc, store } = setup({ withStore: true, expansions: { 'cyberpunk-red': { lifepath: [lp('cultural_origins', 6)] } } });
      store!.insertUpsert({ sourcebook_slug: 'cyberpunk-red', category: 'lifepath', item_name: 'cultural_origins:7', item_json: JSON.stringify(lp('cultural_origins', 7)), source: 'manual' });
      store!.insertUpsert({ sourcebook_slug: 'cyberpunk-red', category: 'lifepath', item_name: 'CULTURAL_ORIGINS:6', item_json: JSON.stringify(lp('cultural_origins', 6, { result: 'Upper-case key' })), source: 'manual' });
      svc.init();
      expect(lifepath(svc).map(r => `${r.roll_min}:${r.result}`)).toEqual(['6:Upper-case key', '7:cultural_origins-7']);
    });

    it('a patch that would move a row onto an existing table|roll_min is marked stale (collides)', () => {
      const { svc, store } = setup({ withStore: true, expansions: { 'cyberpunk-red': { lifepath: [lp('cultural_origins', 6), lp('cultural_origins', 7)] } } });
      const c = store!.insert({ sourcebook_slug: 'cyberpunk-red', category: 'lifepath', item_name: 'cultural_origins:7', field: 'roll_min', old_value: '7', new_value: '6', source: 'manual', approved_at: '2026-01-01T00:00:00.000Z' });
      svc.init();
      expect(lifepath(svc).map(r => r.roll_min)).toEqual([6, 7]);
      const row = store!.list().find(x => x.id === c.id)!;
      expect(row.stale).toBe(1);
      expect(row.stale_reason).toBe('invalid_item');
    });

    it('a field_patch on result applies to the keyed row', () => {
      const { svc, store } = setup({ withStore: true, expansions: { 'cyberpunk-red': { lifepath: [lp('cultural_origins', 6)] } } });
      const c = store!.insert({ sourcebook_slug: 'cyberpunk-red', category: 'lifepath', item_name: 'cultural_origins:6', field: 'result', old_value: 'cultural_origins-6', new_value: 'Patched', source: 'manual', approved_at: '2026-01-01T00:00:00.000Z' });
      svc.init();
      expect(lifepath(svc)[0].result).toBe('Patched');
      expect(store!.list().find(x => x.id === c.id)!.applied_at).not.toBeNull();
    });
  });
});
