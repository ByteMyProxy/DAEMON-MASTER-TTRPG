// #259 Phase 1: core-rulebook override for all 11 categories, per-category fallback on 0 valid core items,
// post-load precedence dedup (core/base first) and overlay collision checks.
// Expected values come from .omc/02_plans/resolved/issue-259.md (Phase 1), not from running the code.
// Every test uses temp base and expansions dirs.
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { GameDataService } from './GameDataService.js';
import { CorrectionStoreService } from './CorrectionStoreService.js';
import { DatabaseService } from './database/sqlite.js';

const S = { name: 'Brawling', stat: 'DEX', category: 'fighting', description: 'd' };
const AM = { name: 'Basic Bullets', cost: 10, cost_unit: 'per_10_units', availability: 'cheap', compatible_ammo_types: ['bullet'], effect: 'e' };
const WA = { name: 'Test Scope', cost: 100, availability: 'premium', slot_cost: 1, eligible_weapons: ['all_ranged'], prevents_concealment: false, effect: 'e' };
const W = { name: 'Test Pistol', type: 'ranged', damage: '2d6', rof: 2, cost: 50, availability: 'costly' };

function injury(name: string, location: 'body' | 'head', roll: number, extra: Record<string, unknown> = {}) {
  return { name, location, roll, effect: `${location}-${name}`, quick_fix: 'Paramedic DV13', treatment: 'Surgery DV15', death_save_penalty: 0, ...extra };
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  vi.restoreAllMocks();
});

interface Setup {
  base?: Record<string, unknown>;
  expansions?: Record<string, unknown>;
  withStore?: boolean;
}

function setup(opts: Setup = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gds-newcat-'));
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
const all = (svc: GameDataService) => svc.getAll() as unknown as Record<string, Row[]>;
const names = (items: Row[]) => items.map(i => i.name);
const byId = (store: CorrectionStoreService, id: string) => store.list().find(c => c.id === id)!;

// #359: corrections only touch rows of their own slug, so fixtures they target live in <slug>.json ('test' by default).
function patch(store: CorrectionStoreService, category: string, item_name: string, field: string, old_value: string, new_value: string) {
  return store.insert({ sourcebook_slug: 'test', category, item_name, field, old_value, new_value, source: 'manual', approved_at: '2026-01-01T00:00:00.000Z' });
}
function upsert(store: CorrectionStoreService, category: string, item_name: string, item: unknown, slug = 'test') {
  return store.insertUpsert({ sourcebook_slug: slug, category, item_name, item_json: JSON.stringify(item), source: 'manual' });
}

describe('core-rulebook override for the 4 new categories', () => {
  it('skips base skills, ammunition, weapon-attachments and critical-injuries when the core expansion has them', () => {
    const { svc } = setup({
      base: { skills: [S], ammunition: [AM], 'weapon-attachments': [WA], 'critical-injuries': [injury('Base Object', 'body', 7)] },
      expansions: {
        'cyberpunk-red': {
          skills: [{ ...S, name: 'Core Skill' }],
          ammunition: [{ ...AM, name: 'Core Ammo' }],
          'weapon-attachments': [{ ...WA, name: 'Core Scope' }],
          'critical-injuries': [injury('Core Object', 'body', 7)],
        },
      },
    });
    svc.init();
    expect(names(all(svc).skills)).toEqual(['Core Skill']);
    expect(names(all(svc).ammunition)).toEqual(['Core Ammo']);
    expect(names(all(svc)['weapon-attachments'])).toEqual(['Core Scope']);
    expect(names(all(svc)['critical-injuries'])).toEqual(['Core Object']);
  });

  it('core with 0 ammunition + supplement ammunition => base ammunition is used, prepended', () => {
    const { svc } = setup({
      base: { ammunition: [AM] },
      expansions: {
        'cyberpunk-red': { skills: [S] },
        'black-chrome': { ammunition: [{ ...AM, name: 'Supplement Ammo' }] },
      },
    });
    svc.init();
    expect(names(all(svc).ammunition)).toEqual(['Basic Bullets', 'Supplement Ammo']);
  });

  it('fallback counts valid core items only: an invalid core ammo row still triggers the base fallback', () => {
    const { svc } = setup({
      base: { ammunition: [AM] },
      expansions: {
        'cyberpunk-red': { ammunition: [{ ...AM, name: 'Broken Core Ammo', cost: -1 }] },
        'black-chrome': { ammunition: [{ ...AM, name: 'Supplement Ammo' }] },
      },
    });
    svc.init();
    expect(names(all(svc).ammunition)).toEqual(['Basic Bullets', 'Supplement Ammo']);
  });
});

describe('precedence dedup (B1): a supplement body|7 never shadows core/base', () => {
  it('(a) core injuries present: core body|7 wins over a supplement body|7', () => {
    const { svc } = setup({
      base: { 'critical-injuries': [injury('Base Object', 'body', 7)] },
      expansions: {
        // 'black-chrome' sorts before 'cyberpunk-red': the core file must still load first
        'black-chrome': { 'critical-injuries': [injury('Supplement Object', 'body', 7), injury('Supplement Head', 'head', 7)] },
        'cyberpunk-red': { 'critical-injuries': [injury('Core Object', 'body', 7)] },
      },
    });
    svc.init();
    expect(names(all(svc)['critical-injuries'])).toEqual(['Core Object', 'Supplement Head']);
    expect(svc.getCriticalInjury('body', 7)?.name).toBe('Core Object');
  });

  it('(b) core with 0 injuries: the base body|7 wins over a supplement body|7', () => {
    const { svc } = setup({
      base: { 'critical-injuries': [injury('Base Object', 'body', 7)] },
      expansions: {
        'black-chrome': { 'critical-injuries': [injury('Supplement Object', 'body', 7)] },
        'cyberpunk-red': { skills: [S] },
      },
    });
    svc.init();
    expect(names(all(svc)['critical-injuries'])).toEqual(['Base Object']);
  });

  it('(c) no core file: the base body|7 wins over a supplement body|7', () => {
    const { svc } = setup({
      base: { 'critical-injuries': [injury('Base Object', 'body', 7)] },
      expansions: { 'black-chrome': { 'critical-injuries': [injury('Supplement Object', 'body', 7)] } },
    });
    svc.init();
    expect(names(all(svc)['critical-injuries'])).toEqual(['Base Object']);
  });

  it('a duplicate supplement skill (case-insensitive name) is dropped; the warning carries counts, not item text', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { svc } = setup({
      expansions: {
        'black-chrome': { skills: [{ ...S, name: 'brawling', description: 'supplement' }] },
        'cyberpunk-red': { skills: [S] },
      },
    });
    svc.init();
    expect(all(svc).skills).toEqual([{ ...S, source: 'cyberpunk-red' }]);
    const lines = warn.mock.calls.map(args => args.map(String).join(' '));
    const dedupLine = lines.find(l => l.includes('skills') && l.includes('black-chrome') && l.includes('1'));
    expect(dedupLine).toBeDefined();
    expect(dedupLine).not.toMatch(/brawling/i);
  });
});

describe('overlay collision checks', () => {
  it('an injury upsert whose location|roll belongs to another name is marked stale (invalid_item)', () => {
    const { svc, store } = setup({ expansions: { test: { 'critical-injuries': [injury('Foreign Object', 'body', 7)] } }, withStore: true });
    const c = upsert(store!, 'critical-injuries', 'body:New Thing', injury('New Thing', 'body', 7));
    svc.init();
    expect(byId(store!, c.id).stale_reason).toBe('invalid_item');
    expect(names(all(svc)['critical-injuries'])).toEqual(['Foreign Object']);
  });

  it('remove + upsert on the same location|roll is applied (removes run first)', () => {
    const { svc, store } = setup({ expansions: { 'cyberpunk-red': { 'critical-injuries': [injury('Foreign Object', 'body', 7)] } }, withStore: true });
    const r = store!.insertRemove({ sourcebook_slug: 'cyberpunk-red', category: 'critical-injuries', item_name: 'body:Foreign Object', source: 'manual' });
    const c = upsert(store!, 'critical-injuries', 'body:New Thing', injury('New Thing', 'body', 7), 'cyberpunk-red');
    svc.init();
    expect(byId(store!, r.id).applied_at).not.toBeNull();
    expect(byId(store!, c.id).applied_at).not.toBeNull();
    expect(names(all(svc)['critical-injuries'])).toEqual(['New Thing']);
  });

  describe('item_remove is scoped to the correction\'s own source (#259 security review)', () => {
    const ammo = (name: string) => ({ name, cost: 10, cost_unit: 'per_10_units', availability: 'cheap', compatible_ammo_types: ['bullet'], effect: 'x' });

    it('a removal for a supplement slug leaves a same-named base row alone and removes the supplement row', () => {
      const { svc, store } = setup({
        base: { ammunition: [ammo('Shared Round')] },
        expansions: { 'a-book': { ammunition: [ammo('Shared Round')] } },
        withStore: true,
      });
      const r = store!.insertRemove({ sourcebook_slug: 'a-book', category: 'ammunition', item_name: 'Shared Round', source: 'manual' });
      svc.init();
      const rows = all(svc).ammunition as Row[];
      expect(rows).toHaveLength(1);
      expect(rows[0].source).toBeUndefined();
      expect(byId(store!, r.id).applied_at).not.toBeNull();
    });

    it('a removal for a supplement slug never touches the core book\'s row of the same name', () => {
      const { svc, store } = setup({
        expansions: { 'cyberpunk-red': { ammunition: [ammo('Shared Round')] } },
        withStore: true,
      });
      store!.insertRemove({ sourcebook_slug: 'a-book', category: 'ammunition', item_name: 'Shared Round', source: 'manual' });
      svc.init();
      expect((all(svc).ammunition as Row[]).map(r => r.name)).toEqual(['Shared Round']);
    });

    it('a removal for the core slug does not delete an untagged base fallback row', () => {
      const { svc, store } = setup({ base: { ammunition: [ammo('Shared Round')] }, withStore: true });
      store!.insertRemove({ sourcebook_slug: 'cyberpunk-red', category: 'ammunition', item_name: 'Shared Round', source: 'manual' });
      svc.init();
      expect((all(svc).ammunition as Row[]).map(r => r.name)).toEqual(['Shared Round']);
    });
  });

  it('an injury name patch onto an existing location:name is marked stale', () => {
    const { svc, store } = setup({
      expansions: { test: { 'critical-injuries': [injury('Broken Ribs', 'body', 5), injury('Broken Arm', 'body', 6)] } },
      withStore: true,
    });
    const c = patch(store!, 'critical-injuries', 'body:Broken Ribs', 'name', 'Broken Ribs', 'Broken Arm');
    svc.init();
    expect(byId(store!, c.id).stale_reason).toBe('invalid_item');
    expect(names(all(svc)['critical-injuries'])).toEqual(['Broken Ribs', 'Broken Arm']);
  });

  it('an injury name patch to a name that exists only on head: is applied', () => {
    const { svc, store } = setup({
      expansions: { test: { 'critical-injuries': [injury('Broken Ribs', 'body', 5), injury('Broken Jaw', 'head', 6)] } },
      withStore: true,
    });
    const c = patch(store!, 'critical-injuries', 'body:Broken Ribs', 'name', 'Broken Ribs', 'Broken Jaw');
    svc.init();
    expect(byId(store!, c.id).applied_at).not.toBeNull();
    expect(svc.getCriticalInjury('body', 5)?.name).toBe('Broken Jaw');
  });

  it('a skill name patch onto an existing lowercase name is marked stale', () => {
    const { svc, store } = setup({ expansions: { test: { skills: [S, { ...S, name: 'Evasion' }] } }, withStore: true });
    const c = patch(store!, 'skills', 'Evasion', 'name', 'Evasion', 'BRAWLING');
    svc.init();
    expect(byId(store!, c.id).stale_reason).toBe('invalid_item');
    expect(names(all(svc).skills)).toEqual(['Brawling', 'Evasion']);
  });

  it('original categories are untouched by the override (core weapons only, no base weapons)', () => {
    const { svc } = setup({ base: { weapons: [{ ...W, name: 'Base Gun' }] }, expansions: { 'cyberpunk-red': { weapons: [W] } } });
    svc.init();
    expect(names(all(svc).weapons)).toEqual(['Test Pistol']);
  });
});
