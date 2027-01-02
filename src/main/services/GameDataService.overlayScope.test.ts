// #359 Phase 1: overlay scoping. Every correction phase touches only rows of its own sourcebook_slug, upserts carry
// source: <slug>, corrections of an unloaded slug are skipped (neither applied nor staled), and an own-row miss whose
// key the slug's raw file held (dropped by the guard, the S1b filter or dedupByPrecedence) is skipped too.
// Expected values come from .omc/02_plans/issue-359.md (Testing Strategy), not from running the code.
import { SYN_ROLE_ABILITIES } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { GameDataService } from './GameDataService.js';
import { CorrectionStoreService } from './CorrectionStoreService.js';
import { DatabaseService } from './database/sqlite.js';

const gun = (name: string, cost: number, extra: Record<string, unknown> = {}) =>
  ({ name, type: 'ranged', damage: '2d6', rof: 2, cost, availability: 'costly', ...extra });
const SKILL = { name: 'Athletics', stat: 'DEX', category: 'fighting', description: 'd' };
const injury = (name: string, location: 'body' | 'head', roll: number) =>
  ({ name, location, roll, effect: `${location}-${name}`, quick_fix: 'N/A', treatment: 'Surgery DV17', death_save_penalty: 0 });

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  vi.restoreAllMocks();
});

function setup(opts: { base?: Record<string, unknown>; expansions?: Record<string, unknown> } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gds-scope-'));
  const baseDataDir = path.join(root, 'base');
  const expansionsDir = path.join(root, 'expansions');
  fs.mkdirSync(baseDataDir);
  fs.mkdirSync(expansionsDir);
  for (const [k, v] of Object.entries(opts.base ?? {})) fs.writeFileSync(path.join(baseDataDir, `${k}.json`), JSON.stringify(v));
  for (const [k, v] of Object.entries(opts.expansions ?? {})) fs.writeFileSync(path.join(expansionsDir, `${k}.json`), JSON.stringify(v));
  const db = new DatabaseService(path.join(root, 'test.sqlite'));
  const store = new CorrectionStoreService(db);
  cleanups.push(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const svc = new GameDataService(store, { baseDataDir, expansionsDir });
  return { svc, store, expansionsDir };
}

type Row = Record<string, unknown>;
const rows = (svc: GameDataService, category: string) => (svc.getAll() as unknown as Record<string, Row[]>)[category];
const byId = (store: CorrectionStoreService, id: string) => store.list().find(c => c.id === id)!;

function patch(store: CorrectionStoreService, slug: string, category: string, item_name: string, field: string, old_value: string, new_value: string) {
  return store.insert({ sourcebook_slug: slug, category, item_name, field, old_value, new_value, source: 'manual', approved_at: '2026-01-01T00:00:00.000Z' });
}
function upsert(store: CorrectionStoreService, slug: string, category: string, item_name: string, item: unknown) {
  return store.insertUpsert({ sourcebook_slug: slug, category, item_name, item_json: JSON.stringify(item), source: 'manual' });
}
function remove(store: CorrectionStoreService, slug: string, category: string, item_name: string) {
  return store.insertRemove({ sourcebook_slug: slug, category, item_name, source: 'manual' });
}

describe('overlay scoping (#359 Phase 1)', () => {
  it('a field_patch of slug a changes only the a row, never the b row of the same name', () => {
    const { svc, store } = setup({ expansions: { a: { weapons: [gun('Shared Gun', 100)] }, b: { weapons: [gun('Shared Gun', 100)] } } });
    const c = patch(store, 'a', 'weapons', 'Shared Gun', 'cost', '100', '150');
    svc.init();
    const w = rows(svc, 'weapons');
    expect(w.find(r => r.source === 'a')!.cost).toBe(150);
    expect(w.find(r => r.source === 'b')!.cost).toBe(100);
    expect(byId(store, c.id).applied_at).not.toBeNull();
  });

  it('a stored field_patch of the source tag never retags a row (marked invalid_item)', () => {
    const { svc, store } = setup({ expansions: { a: { weapons: [gun('Shared Gun', 100)] }, b: { weapons: [gun('Shared Gun', 100)] } } });
    const c = patch(store, 'a', 'weapons', 'Shared Gun', 'source', 'a', 'b');
    svc.init();
    const w = rows(svc, 'weapons');
    expect(w.filter(r => r.source === 'a')).toHaveLength(1);
    expect(byId(store, c.id).stale_reason).toBe('invalid_item');
  });

  it('a field_patch of slug b (listed after a) still patches the b row only', () => {
    const { svc, store } = setup({ expansions: { a: { weapons: [gun('Shared Gun', 100)] }, b: { weapons: [gun('Shared Gun', 100)] } } });
    patch(store, 'b', 'weapons', 'Shared Gun', 'cost', '100', '150');
    svc.init();
    const w = rows(svc, 'weapons');
    expect(w.find(r => r.source === 'a')!.cost).toBe(100);
    expect(w.find(r => r.source === 'b')!.cost).toBe(150);
  });

  it('an upsert of slug a that misses appends one row tagged source a', () => {
    const { svc, store } = setup({ expansions: { a: { weapons: [gun('Shared Gun', 100)] }, b: { weapons: [gun('Shared Gun', 100)] } } });
    const c = upsert(store, 'a', 'weapons', 'New Gun', gun('New Gun', 75));
    svc.init();
    const hits = rows(svc, 'weapons').filter(r => r.name === 'New Gun');
    expect(hits).toHaveLength(1);
    expect(hits[0].source).toBe('a');
    expect(hits[0].cost).toBe(75);
    expect(byId(store, c.id).applied_at).not.toBeNull();
  });

  it('an upsert payload carrying another source is re-tagged with its slug', () => {
    const { svc, store } = setup({ expansions: { a: { weapons: [gun('Shared Gun', 100)] } } });
    upsert(store, 'a', 'weapons', 'New Gun', gun('New Gun', 75, { source: 'b' }));
    svc.init();
    expect(rows(svc, 'weapons').find(r => r.name === 'New Gun')!.source).toBe('a');
  });

  it('an upsert of slug a replaces the a row (keeping source a) and leaves the b row alone', () => {
    const { svc, store } = setup({ expansions: { a: { weapons: [gun('Shared Gun', 100)] }, b: { weapons: [gun('Shared Gun', 100)] } } });
    upsert(store, 'a', 'weapons', 'Shared Gun', gun('Shared Gun', 120));
    svc.init();
    const w = rows(svc, 'weapons');
    expect(w).toHaveLength(2);
    expect(w.find(r => r.source === 'a')!.cost).toBe(120);
    expect(w.find(r => r.source === 'b')!.cost).toBe(100);
  });

  it('a patch of slug a on an untagged base row (key absent from a.json) leaves the base row and stales item_not_found', () => {
    const { svc, store } = setup({ base: { weapons: [gun('Base Gun', 100)] }, expansions: { a: { weapons: [gun('Other Gun', 10)] } } });
    const c = patch(store, 'a', 'weapons', 'Base Gun', 'cost', '100', '150');
    svc.init();
    const base = rows(svc, 'weapons').find(r => r.name === 'Base Gun')!;
    expect(base.cost).toBe(100);
    expect(base.source).toBeUndefined();
    expect(byId(store, c.id).stale).toBe(1);
    expect(byId(store, c.id).stale_reason).toBe('item_not_found');
  });

  it('a dedup-shadowed supplement row: patch and upsert of slug supp are skipped, the core row is unchanged', () => {
    const { svc, store } = setup({ expansions: { 'cyberpunk-red': { skills: [SKILL] }, supp: { skills: [{ ...SKILL, description: 'supp' }] } } });
    const p = patch(store, 'supp', 'skills', 'Athletics', 'description', 'supp', 'patched');
    const u = upsert(store, 'supp', 'skills', 'Athletics', { ...SKILL, description: 'upserted' });
    svc.init();
    const s = rows(svc, 'skills');
    expect(s).toHaveLength(1);
    expect(s[0].source).toBe('cyberpunk-red');
    expect(s[0].description).toBe('d');
    for (const c of [p, u]) {
      expect(byId(store, c.id).stale).toBe(0);
      expect(byId(store, c.id).applied_at).toBeNull();
    }
  });

  it('a guard-dropped row (cost -5): a patch of its slug is skipped, not staled', () => {
    const { svc, store } = setup({ expansions: { a: { weapons: [gun('Good Gun', 10), gun('Bad Gun', -5)] } } });
    const c = patch(store, 'a', 'weapons', 'Bad Gun', 'damage', '2d6', '3d6');
    svc.init();
    expect(rows(svc, 'weapons').map(r => r.name)).toEqual(['Good Gun']);
    expect(byId(store, c.id).stale).toBe(0);
    expect(byId(store, c.id).applied_at).toBeNull();
  });

  it('a plain injury name whose raw row was dedup-dropped is skipped', () => {
    const { svc, store } = setup({
      expansions: { 'cyberpunk-red': { 'critical-injuries': [injury('Core Ribs', 'body', 5)] }, supp: { 'critical-injuries': [injury('Supp Ribs', 'body', 5)] } },
    });
    const c = patch(store, 'supp', 'critical-injuries', 'Supp Ribs', 'effect', 'body-Supp Ribs', 'x');
    svc.init();
    expect(rows(svc, 'critical-injuries').map(r => r.name)).toEqual(['Core Ribs']);
    expect(byId(store, c.id).stale).toBe(0);
    expect(byId(store, c.id).applied_at).toBeNull();
  });

  it('a file holding a bare array is not a loaded slug: its corrections are skipped', () => {
    const { svc, store } = setup({ expansions: { a: [gun('Shared Gun', 100)] } });
    const p = patch(store, 'a', 'weapons', 'Shared Gun', 'cost', '100', '150');
    const r = remove(store, 'a', 'weapons', 'Shared Gun');
    svc.init();
    for (const c of [p, r]) {
      expect(byId(store, c.id).stale).toBe(0);
      expect(byId(store, c.id).applied_at).toBeNull();
    }
  });

  it('corrections of a slug with no file (all three types) are skipped, then applied once the file appears', () => {
    const { svc, store, expansionsDir } = setup({ expansions: { other: { weapons: [gun('Gone Gun', 100)] } } });
    const p = patch(store, 'gone', 'weapons', 'Gone Gun', 'cost', '100', '150');
    const u = upsert(store, 'gone', 'weapons', 'Gone New', gun('Gone New', 5));
    const r = remove(store, 'gone', 'weapons', 'Gone Old');
    svc.init();
    for (const c of [p, u, r]) {
      expect(byId(store, c.id).stale).toBe(0);
      expect(byId(store, c.id).applied_at).toBeNull();
    }
    expect(rows(svc, 'weapons').map(x => x.name)).toEqual(['Gone Gun']);
    expect(rows(svc, 'weapons')[0].cost).toBe(100);

    fs.writeFileSync(path.join(expansionsDir, 'gone.json'), JSON.stringify({ weapons: [gun('Gone Gun', 100), gun('Gone Old', 1)] }));
    svc.reloadGameData();
    for (const c of [p, u, r]) {
      expect(byId(store, c.id).stale).toBe(0);
      expect(byId(store, c.id).applied_at).not.toBeNull();
    }
    const w = rows(svc, 'weapons');
    expect(w.find(x => x.source === 'gone' && x.name === 'Gone Gun')!.cost).toBe(150);
    expect(w.find(x => x.source === 'other')!.cost).toBe(100);
    expect(w.some(x => x.name === 'Gone Old')).toBe(false);
    expect(w.find(x => x.name === 'Gone New')!.source).toBe('gone');
  });
});

// Epic #361 audit follow-through (Fix D): the overlay obeys loadAll's precedence. A lifepath table belongs to the first
// source holding it (dedupByPrecedence), and a supplement program never takes the name of a raw core-file program row
// (#261 S1b), even one the guard dropped. Expected values come from those rules, not from running the code.
describe('overlay precedence: lifepath table owner and core raw program names (Fix D)', () => {
  const lp = (table: string, roll: number) =>
    ({ table, table_label: `Label ${table}`, die: 10, roll_min: roll, roll_max: roll, result: `${table}-${roll}` });
  const program = (name: string, extra: Record<string, unknown> = {}) =>
    ({ name, type: 'attacker', cost: 100, availability: 'premium', stats: { atk: 3, def: 0, rez: 0 }, slot_cost: 1, effect: 'x', ...extra });

  it('a supplement lifepath upsert into a core-owned table is stale invalid_item and not served', () => {
    const { svc, store } = setup({ expansions: { 'cyberpunk-red': { lifepath: [lp('friends', 1)] }, supp: { lifepath: [lp('supp_table', 1)] } } });
    const c = upsert(store, 'supp', 'lifepath', 'friends:7', lp('friends', 7));
    svc.init();
    expect(rows(svc, 'lifepath').map(r => `${r.table}:${r.roll_min}`)).toEqual(['friends:1', 'supp_table:1']);
    expect(byId(store, c.id).stale_reason).toBe('invalid_item');
  });

  // #502: who answers a Lawman's call comes from one book; a class of Team Members stands for itself
  it('a supplement can neither fill nor break the ranks of Backup, and adds classes of its own', () => {
    const band = (from: number, to: number, name = `Wardens ${from}`) => ({ name, kind: 'backup', from, to, count: 2, combat_number: 7, sp: 4, hp: 20, move: 3, body: 3, text: '[EXAMPLE]' });
    const mate = (name: string, job = 'x') => ({ ...SYN_ROLE_ABILITIES[0], name, job });
    const { svc, store } = setup({ expansions: {
      'cyberpunk-red': { 'role-abilities': [mate('Company Cook'), band(1, 4), band(8, 10)] },
      supp: { 'role-abilities': [mate('COMPANY COOKS', 'another'), mate('Company Piper'), band(5, 7), band(2, 2)] },
    } });
    const foreign = upsert(store, 'supp', 'role-abilities', 'Wardens 6', band(6, 6));
    const own = upsert(store, 'cyberpunk-red', 'role-abilities', 'Wardens 5', band(5, 7));
    const more = upsert(store, 'supp', 'role-abilities', 'Company Porter', mate('Company Porter'));
    svc.init();
    expect(svc.getRoleAbilities().map((r) => `${r.source} ${r.name}`).sort()).toEqual(['cyberpunk-red Company Cook', 'cyberpunk-red Wardens 1', 'cyberpunk-red Wardens 5', 'cyberpunk-red Wardens 8', 'supp Company Piper', 'supp Company Porter']);
    expect([foreign, own, more].map((c) => byId(store, c.id).stale_reason)).toEqual(['invalid_item', null, null]);
    expect([band(6, 6), mate('Company Cook'), mate('Company Piper')].map((r) => svc.precedenceShadowed('role-abilities', 'supp', { ...r, source: 'supp' }))).toEqual([true, true, false]);
  });

  // #637: the encounter tables are rolled on by range too
  const met = (table: string, from: number, to: number) => ({ name: `${table} ${from}-${to}: [EXAMPLE]`, table, from, to, title: '[EXAMPLE]', text: '[EXAMPLE] x' });
  it('a supplement can neither fill nor break an encounter table of the Core, and a lifepath table of the same name is another one', () => {
    const { svc, store } = setup({ expansions: {
      'cyberpunk-red': { encounters: [met('daytime', 1, 40), met('daytime', 61, 100)], lifepath: [lp('friends', 1)] },
      supp: { encounters: [met('daytime', 2, 3), met('daytime', 41, 60), met('evening', 1, 100)], lifepath: [lp('daytime', 1)] },
    } });
    const foreign = upsert(store, 'supp', 'encounters', 'daytime 50-51: [EXAMPLE]', met('daytime', 50, 51));
    const moved = patch(store, 'supp', 'encounters', 'evening 1-100: [EXAMPLE]', 'table', 'evening', 'daytime');
    const own = upsert(store, 'cyberpunk-red', 'encounters', 'daytime 41-60: [EXAMPLE]', met('daytime', 41, 60));
    const started = upsert(store, 'cyberpunk-red', 'encounters', 'midnight 1-50: [EXAMPLE]', met('midnight', 1, 50));
    const late = upsert(store, 'supp', 'encounters', 'midnight 51-100: [EXAMPLE]', met('midnight', 51, 100));
    svc.init();
    expect(rows(svc, 'encounters').map((r) => `${r.source} ${r.table} ${r.from}`).sort()).toEqual(['cyberpunk-red daytime 1', 'cyberpunk-red daytime 41', 'cyberpunk-red daytime 61', 'cyberpunk-red midnight 1', 'supp evening 1']);
    expect([foreign, own, started, late].map((c) => byId(store, c.id).stale_reason)).toEqual(['invalid_item', null, null, 'invalid_item']);
    expect(byId(store, moved.id).stale_reason).toBe('invalid_item');
    expect(rows(svc, 'lifepath').map((r) => r.table)).toEqual(['friends', 'daytime']);
    expect([met('daytime', 41, 60), met('evening', 1, 100)].map((r) => svc.precedenceShadowed('encounters', 'supp', { ...r, source: 'supp' }))).toEqual([true, false]);
  });

  it('a lifepath upsert into a table its own slug owns still applies', () => {
    const { svc, store } = setup({ expansions: { 'cyberpunk-red': { lifepath: [lp('friends', 1)] }, supp: { lifepath: [lp('supp_table', 1)] } } });
    const c = upsert(store, 'supp', 'lifepath', 'supp_table:2', lp('supp_table', 2));
    svc.init();
    const added = rows(svc, 'lifepath').find(r => r.table === 'supp_table' && r.roll_min === 2);
    expect(added?.source).toBe('supp');
    expect(byId(store, c.id).stale).toBe(0);
    expect(byId(store, c.id).applied_at).not.toBeNull();
  });

  it('a supplement program upsert named like a core row the guard dropped is stale invalid_item and not served', () => {
    const statless = { name: 'Hellhound', type: 'black_ice', cost: 500, availability: 'luxury', effect: 'y' };
    const { svc, store } = setup({ expansions: { 'cyberpunk-red': { programs: [program('Sword'), statless] }, supp: { programs: [program('Blade')] } } });
    const c = upsert(store, 'supp', 'programs', 'Hellhound', program('Hellhound'));
    svc.init();
    expect(rows(svc, 'programs').some(r => r.name === 'Hellhound')).toBe(false);
    expect(byId(store, c.id).stale_reason).toBe('invalid_item');
  });

  it('a supplement field_patch renaming its program to a raw core program name is stale invalid_item', () => {
    const statless = { name: 'Hellhound', type: 'black_ice', cost: 500, availability: 'luxury', effect: 'y' };
    const { svc, store } = setup({ expansions: { 'cyberpunk-red': { programs: [program('Sword'), statless] }, supp: { programs: [program('Blade')] } } });
    const c = patch(store, 'supp', 'programs', 'Blade', 'name', 'Blade', 'Hellhound');
    svc.init();
    expect(rows(svc, 'programs').find(r => r.source === 'supp')!.name).toBe('Blade');
    expect(byId(store, c.id).stale_reason).toBe('invalid_item');
  });
});

describe('chips of an older file (#547)', () => {
  const chip = (name: string, more: Row = {}) => ({ name, type: 'neuralware', humanity_loss: '0', cost: 30, description: '[EXAMPLE]', install: 'mall', ...more });
  const FILE = { 'cyberpunk-red': { cyberware: [chip('Memory Chip'), chip('Skill Chip', { notes: '30eb (Cheap) or 1,200eb (Dear), dearer with (x2).' })] } };
  const named = (svc: GameDataService, name: string) => rows(svc, 'cyberware').find(r => r.name === name);

  it('loads with the socket rule and both prices', () => {
    const { svc } = setup({ expansions: FILE });
    svc.init();
    expect(named(svc, 'Memory Chip')).toMatchObject({ chipware: true, requires: 'Chipware Socket', source: 'cyberpunk-red' });
    expect(named(svc, 'Skill Chip')).toMatchObject({ cost: 30, requires: 'Chipware Socket' });
    expect(named(svc, 'Skill Chip (x2)')).toMatchObject({ cost: 1200, requires: 'Chipware Socket', source: 'cyberpunk-red' });
    const again = setup({ expansions: { 'cyberpunk-red': { cyberware: rows(svc, 'cyberware') } } }).svc;
    again.init();
    expect(rows(again, 'cyberware')).toEqual(rows(svc, 'cyberware'));
  });

  it('an approved whole row without the rule still gets it, and a removed second price stays removed', () => {
    const { svc, store } = setup({ expansions: FILE });
    upsert(store, 'cyberpunk-red', 'cyberware', 'Memory Chip', chip('Memory Chip', { cost: 40 }));
    remove(store, 'cyberpunk-red', 'cyberware', 'Skill Chip (x2)');
    svc.init();
    expect(named(svc, 'Memory Chip')).toMatchObject({ cost: 40, chipware: true, requires: 'Chipware Socket' });
    expect(named(svc, 'Skill Chip')).toBeDefined();
    expect(named(svc, 'Skill Chip (x2)')).toBeUndefined();
  });
});
