// #374: GameDataService.precedenceShadowed answers from the precedence facts of the last successful load (pre-overlay,
// load-order aware). Expected values come from loadAll's rules (.omc/03_milestones/2026-11-29_issue-374-ralplan-review.md),
// not from running the code.
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { GameDataService } from './GameDataService.js';
import { CorrectionStoreService } from './CorrectionStoreService.js';
import { DatabaseService } from './database/sqlite.js';

type Row = Record<string, unknown>;
const CORE = 'cyberpunk-red';
const skill = (name: string, description = 'd') => ({ name, stat: 'DEX', category: 'fighting', description });
const injury = (name: string, location: 'body' | 'head', roll: number) =>
  ({ name, location, roll, effect: `${location}-${name}`, quick_fix: 'N/A', treatment: 'Surgery DV17', death_save_penalty: 0 });
const lp = (table: string, roll: number) =>
  ({ table, table_label: `Label ${table}`, die: 10, roll_min: roll, roll_max: roll, result: `${table}-${roll}` });
const program = (name: string, extra: Row = {}) =>
  ({ name, type: 'attacker', cost: 100, availability: 'premium', stats: { atk: 3, def: 0, rez: 0 }, slot_cost: 1, effect: 'x', ...extra });
const gun = (name: string) => ({ name, type: 'ranged', damage: '2d6', rof: 2, cost: 100, availability: 'costly' });
const STATLESS_HELLHOUND = { name: 'Hellhound', type: 'black_ice', cost: 500, availability: 'luxury', effect: 'y' };
/** Stored form of a row as the routes pass it: tagged with the slug. */
const as = (slug: string, row: Row) => ({ ...row, source: slug });

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  vi.restoreAllMocks();
});

function setup(opts: { base?: Record<string, unknown>; expansions?: Record<string, unknown> } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gds-374-'));
  const baseDataDir = path.join(root, 'base');
  const expansionsDir = path.join(root, 'expansions');
  fs.mkdirSync(baseDataDir);
  fs.mkdirSync(expansionsDir);
  for (const [k, v] of Object.entries(opts.base ?? {})) fs.writeFileSync(path.join(baseDataDir, `${k}.json`), JSON.stringify(v));
  for (const [k, v] of Object.entries(opts.expansions ?? {})) fs.writeFileSync(path.join(expansionsDir, `${k}.json`), JSON.stringify(v));
  const db = new DatabaseService(path.join(root, 'test.sqlite'));
  const store = new CorrectionStoreService(db);
  cleanups.push(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const svc = new GameDataService(store, { baseDataDir, expansionsDir });
  return { svc, store, expansionsDir };
}

describe('GameDataService.precedenceShadowed (#374)', () => {
  it('U10 false before the first load', () => {
    const { svc } = setup({ expansions: { [CORE]: { skills: [skill('Athletics')] }, supp: { skills: [skill('Athletics')] } } });
    expect(svc.precedenceShadowed('skills', 'supp', as('supp', skill('Athletics')))).toBe(false);
  });

  it('U11 the R1-R5 rows are shadowed, served rows are not', () => {
    const { svc } = setup({
      expansions: {
        [CORE]: {
          skills: [skill('Athletics')],
          'critical-injuries': [injury('Broken Ribs', 'body', 5)],
          lifepath: [lp('friends', 1)],
          programs: [program('Sword'), STATLESS_HELLHOUND],
          weapons: [gun('Shared Gun')],
        },
        supp: {
          skills: [skill('Athletics'), skill('Zero-G Combat')],
          'critical-injuries': [injury('Cracked Ribs', 'body', 5), injury('A', 'head', 5), injury('B', 'head', 5)],
          lifepath: [lp('friends', 2)],
          programs: [program('Hellhound')],
          weapons: [gun('Shared Gun')],
        },
      },
    });
    svc.init();
    expect(svc.precedenceShadowed('skills', 'supp', as('supp', skill('Athletics')))).toBe(true);
    expect(svc.precedenceShadowed('critical-injuries', 'supp', as('supp', injury('Cracked Ribs', 'body', 5)))).toBe(true);
    expect(svc.precedenceShadowed('lifepath', 'supp', as('supp', lp('friends', 2)))).toBe(true);
    expect(svc.precedenceShadowed('programs', 'supp', as('supp', program('Hellhound')))).toBe(true);
    expect(svc.precedenceShadowed('critical-injuries', 'supp', as('supp', injury('B', 'head', 5)))).toBe(true);

    expect(svc.precedenceShadowed('critical-injuries', 'supp', as('supp', injury('A', 'head', 5)))).toBe(false);
    expect(svc.precedenceShadowed('skills', 'supp', as('supp', skill('Zero-G Combat')))).toBe(false);
    expect(svc.precedenceShadowed('skills', CORE, as(CORE, skill('Athletics')))).toBe(false);
    expect(svc.precedenceShadowed('weapons', 'supp', as('supp', gun('Shared Gun')))).toBe(false);
  });

  it('U12 the snapshot is pre-overlay: renaming the core skill does not unshadow the supplement row', () => {
    const { svc, store } = setup({ expansions: { [CORE]: { skills: [skill('Athletics')] }, supp: { skills: [skill('Athletics')] } } });
    store.insert({ sourcebook_slug: CORE, category: 'skills', item_name: 'Athletics', field: 'name', old_value: 'Athletics', new_value: 'Athletix', source: 'manual', approved_at: '2026-01-01T00:00:00.000Z' });
    svc.init();
    expect((svc.getAll().skills as Row[]).some(r => r.name === 'Athletix')).toBe(true);
    expect(svc.precedenceShadowed('skills', 'supp', as('supp', skill('Athletics')))).toBe(true);
  });

  it('U13 a failed reload keeps the last snapshot', () => {
    const { svc, store, expansionsDir } = setup({ expansions: { [CORE]: { skills: [skill('Athletics')] }, supp: { skills: [skill('Athletics')] } } });
    svc.init();
    // A fresh snapshot of the changed files would answer false (core no longer holds Athletics), so true proves the
    // failed reload kept the previous snapshot.
    fs.writeFileSync(path.join(expansionsDir, `${CORE}.json`), JSON.stringify({ skills: [skill('Brawling')] }));
    vi.spyOn(store, 'listActive').mockImplementation(() => { throw new Error('store down'); });
    expect(() => svc.reloadGameData()).toThrow();
    expect(svc.precedenceShadowed('skills', 'supp', as('supp', skill('Athletics')))).toBe(true);
  });

  it('U14 an unknown key or an unloaded slug fails open', () => {
    const { svc } = setup({ expansions: { [CORE]: { skills: [skill('Athletics')] }, supp: { skills: [skill('Zero-G Combat')] } } });
    svc.init();
    expect(svc.precedenceShadowed('skills', 'supp', as('supp', skill('Brand New')))).toBe(false);
    expect(svc.precedenceShadowed('skills', 'not-loaded', as('not-loaded', skill('Athletics')))).toBe(false);
  });

  it('U15 of two same-name supplement injuries, only the one at a core location|roll is shadowed', () => {
    const { svc } = setup({
      expansions: {
        [CORE]: { 'critical-injuries': [injury('Broken Ribs', 'body', 5)] },
        supp: { 'critical-injuries': [injury('X', 'body', 5), injury('X', 'body', 7)] },
      },
    });
    svc.init();
    expect(svc.precedenceShadowed('critical-injuries', 'supp', as('supp', injury('X', 'body', 5)))).toBe(true);
    expect(svc.precedenceShadowed('critical-injuries', 'supp', as('supp', injury('X', 'body', 7)))).toBe(false);
  });

  it('U16 an untagged base fallback winner shadows a supplement row but not a core row', () => {
    const { svc } = setup({
      base: { skills: [skill('Athletics')] },
      expansions: { [CORE]: { weapons: [gun('Core Gun')] }, supp: { skills: [skill('Zero-G Combat')] } },
    });
    svc.init();
    expect(svc.precedenceShadowed('skills', CORE, as(CORE, skill('Athletics')))).toBe(false);
    expect(svc.precedenceShadowed('skills', 'supp', as('supp', skill('Athletics')))).toBe(true);
  });

  it('U17 a core candidate is never shadowed by a later supplement winner or table owner (C1)', () => {
    const { svc } = setup({
      expansions: {
        [CORE]: { skills: [skill('Athletics')], lifepath: [lp('friends', 1)] },
        supp: { skills: [skill('Zero-G Combat')], lifepath: [lp('supp_table', 1)] },
      },
    });
    svc.init();
    expect(svc.precedenceShadowed('skills', CORE, as(CORE, skill('Zero-G Combat')))).toBe(false);
    expect(svc.precedenceShadowed('lifepath', CORE, as(CORE, lp('supp_table', 2)))).toBe(false);
  });

  it('U18 a supplement candidate in a table owned by an earlier supplement is shadowed (readdir load order)', () => {
    const { svc, expansionsDir } = setup({
      expansions: { aa: { lifepath: [lp('table_a', 1)] }, bb: { lifepath: [lp('table_b', 1)] } },
    });
    svc.init();
    // Load order of two supplements is the directory listing order (core first, then readdir).
    const order = fs.readdirSync(expansionsDir).filter(f => f.endsWith('.json')).map(f => path.basename(f, '.json'));
    const aFirst = order.indexOf('aa') < order.indexOf('bb');
    expect(svc.precedenceShadowed('lifepath', 'bb', as('bb', lp('table_a', 2)))).toBe(aFirst);
    expect(svc.precedenceShadowed('lifepath', 'aa', as('aa', lp('table_b', 2)))).toBe(!aFirst);
  });
});
