// Issue #258 tests (plan: .omc/02_plans/resolved/issue-258.md, revision 6.1). Expected values come from the plan,
// not from running the code. #353 removed the runtime template fill: the fill cases are gone, the shipped template
// files stay as fixtures and schema examples. All use temp dirs via the injectable GameDataService options
// (baseDataDir, expansionsDir) and a temp SQLite file for the CorrectionStoreService cases; never touch ./data.
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { GameDataService } from './GameDataService.js';
import { CorrectionStoreService } from './CorrectionStoreService.js';
import { DatabaseService } from './database/sqlite.js';
import { CATALOG_CATEGORIES } from '../../shared/types/gamedata.js';
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';

// ── Temp-dir harness ─────────────────────────────────────────────────────────
const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  vi.restoreAllMocks();
});

interface Setup {
  /** base file name (without .json) -> JSON value, or raw JSON text when a string */
  base?: Record<string, unknown>;
  /** expansion slug -> JSON value, or raw JSON text when a string */
  expansions?: Record<string, unknown>;
  withStore?: boolean;
}

function write(file: string, content: unknown): void {
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
}

function setup(opts: Setup = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-258-'));
  const baseDataDir = path.join(root, 'base');
  const expansionsDir = path.join(root, 'expansions');
  fs.mkdirSync(baseDataDir);
  fs.mkdirSync(expansionsDir);
  for (const [k, v] of Object.entries(opts.base ?? {})) write(path.join(baseDataDir, `${k}.json`), v);
  for (const [k, v] of Object.entries(opts.expansions ?? {})) write(path.join(expansionsDir, `${k}.json`), v);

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
  return { svc, store, root, baseDataDir, expansionsDir };
}

const names = (items: unknown[]) => (items as Array<{ name: string }>).map(i => i.name);

const TEMPLATES_DIR = path.resolve(__dirname, '../../shared/data/templates');
/** The template files (fixtures and schema examples): every catalog category except lifepath, which has none (#260). */
// No lifepath (#260) or situational-modifiers (#468) or role-templates (#484) or net-architecture (#573) data or template ships.
const TEMPLATE_CATEGORIES = CATALOG_CATEGORIES.filter(k => k !== 'lifepath' && k !== 'situational-modifiers' && k !== 'role-templates' && k !== 'net-architecture' && k !== 'item-repair' && k !== 'medical-services' && k !== 'range-table' && k !== 'special-moves' && k !== 'economy' && k !== 'hazards' && k !== 'npc-stat-blocks' && k !== 'encounters' && k !== 'role-abilities');

const W = { name: 'Test Pistol', type: 'ranged', damage: '2d6', rof: 2, magazine: 12, cost: 50, skill: 'Handgun', concealable: true, availability: 'costly' };

describe('GameDataService with no templates (#258, #353)', () => {
  it('no base: init() succeeds and every category count is 0', () => {
    const { svc } = setup();
    expect(() => svc.init()).not.toThrow();
    const counts = svc.getCounts() as Record<string, number>;
    expect(Object.keys(counts).sort()).toEqual([...CATALOG_CATEGORIES].sort());
    for (const k of CATALOG_CATEGORIES) expect(counts[k]).toBe(0);
  });

  it('malformed base file: init() throws; message contains the file path but not the JSON.parse text; cause is a SyntaxError', () => {
    const { svc, baseDataDir } = setup({ base: { weapons: '{not json' } });
    let caught: Error | undefined;
    try { svc.init(); } catch (e) { caught = e as Error; }
    expect(caught).toBeInstanceOf(Error);
    expect(caught!.message).toMatch(/Invalid JSON in base catalog file: .*weapons\.json/);
    expect(caught!.message).toContain(path.join(baseDataDir, 'weapons.json'));
    expect(caught!.cause).toBeInstanceOf(SyntaxError);
    expect(caught!.message).not.toContain((caught!.cause as Error).message);
  });

  it('unreadable base file (not ENOENT): init() throws "Cannot read base catalog file" naming the path, with the fs error as cause', () => {
    // a directory where weapons.json should be gives EISDIR, a non-ENOENT read error
    const { svc, baseDataDir } = setup();
    fs.mkdirSync(path.join(baseDataDir, 'weapons.json'));
    let caught: Error | undefined;
    try { svc.init(); } catch (e) { caught = e as Error; }
    expect(caught!.message).toMatch(/Cannot read base catalog file: .*weapons\.json/);
    expect((caught!.cause as NodeJS.ErrnoException).code).toBe('EISDIR');
  });

  it('getBaseCatalog() returns only the base file items (no expansions); missing file -> []', () => {
    const { svc } = setup({
      base: { weapons: [W] },
      expansions: { extra: { weapons: [{ ...W, name: 'Expansion Pistol' }] } },
    });
    svc.init();
    expect(names(svc.getBaseCatalog('weapons'))).toEqual(['Test Pistol']);
    expect(svc.getBaseCatalog('armor')).toEqual([]);
  });

  it('an expansion file named template.json (reserved source name) contributes no items', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { svc } = setup({ expansions: { template: { weapons: [{ ...W, name: 'Smuggled Pistol' }] } } });
    svc.init();
    expect(svc.getWeapons()).toEqual([]);
    const all = Object.values(svc.getAll()).flat() as Array<{ source?: string }>;
    expect(all.some(i => i.source === 'template')).toBe(false);
    const hits = warn.mock.calls.filter(a => String(a[0]).includes('template.json'));
    expect(hits).toHaveLength(1);
  });

  it("an item_upsert correction cannot forge the reserved source 'template' (nothing produces it at runtime, #353)", () => {
    // #359: the correction's slug 'x' must be a loaded file, else the correction is skipped before validation
    const { svc, store } = setup({ expansions: { x: { weapons: [W] } }, withStore: true });
    const forged = { ...W, name: 'Forged Pistol', source: 'template' };
    const row = store!.insertUpsert({ sourcebook_slug: 'x', category: 'weapons', item_name: 'Forged Pistol', item_json: JSON.stringify(forged), source: 'manual' });
    svc.init();
    expect(names(svc.getWeapons())).toEqual(['Test Pistol']); // forged item not applied
    const after = store!.list().find(r => r.id === row.id)!;
    expect(after.stale).toBe(1);
    expect(after.stale_reason).toBe('invalid_item');
  });
  it('empty catalog: the lookups used by market, netrunning and GM chat return undefined/[] and never throw', () => {
    const { svc } = setup(); // no base, no expansions
    svc.init();
    expect(svc.getItemByKey('weapons:anything')).toBeUndefined();          // market / inventory checkout path
    expect(svc.getItemByKey('armor:[example] sample jacket')).toBeUndefined();
    expect(svc.getProgramByName('Hellhound')).toBeUndefined();             // netrunning / GM chat program lookups
    expect(svc.getBlackICEByType('Hellhound')).toBeUndefined();
    expect(svc.getCriticalInjury('body', 3)).toBeUndefined();              // combat
    expect(svc.getPrograms()).toEqual([]);                                 // GM chat available_programs source
    expect(svc.getCategoryJson('weapons')).toBe('[]');                     // /api/catalog payload
  });
});

// #353: the shipped files are fixtures and schema examples only; they are never loaded at runtime.
describe('shipped templates directory (#258)', () => {
  it('contains exactly one file per catalog category except lifepath (no lifepath data ships, #260)', () => {
    const files = fs.readdirSync(TEMPLATES_DIR).filter(f => f.endsWith('.json')).sort();
    expect(files).toEqual(TEMPLATE_CATEGORIES.map(k => `${k}.json`).sort());
  });

  it('every shipped template item passes CATALOG_VALIDATORS, has a name starting "[EXAMPLE] ", unique names per category, cost > 0, and no source key in the file', () => {
    for (const key of TEMPLATE_CATEGORIES) {
      const items = JSON.parse(fs.readFileSync(path.join(TEMPLATES_DIR, `${key}.json`), 'utf-8')) as Array<Record<string, unknown>>;
      expect(Array.isArray(items)).toBe(true);
      expect(items.length).toBeGreaterThan(0);
      const seen = new Set<string>();
      for (const item of items) {
        expect(CATALOG_VALIDATORS[key](item), `${key}: ${String(item.name)} fails its validator`).toBe(true);
        expect((item.name as string).startsWith('[EXAMPLE] ')).toBe(true);
        expect('source' in item).toBe(false);
        expect(seen.has(item.name as string)).toBe(false);
        seen.add(item.name as string);
        if ('cost' in item) expect(item.cost as number).toBeGreaterThan(0);
      }
    }
  });

  it('contains the Sample Pistol and Sample Jacket schema examples', () => {
    // k is one of two literal fixture names; no external input reaches this path.
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
    const read = (k: 'weapons' | 'armor') => JSON.parse(fs.readFileSync(path.join(TEMPLATES_DIR, `${k}.json`), 'utf-8')) as Array<Record<string, unknown>>;
    const pistol = read('weapons').find(i => i.name === '[EXAMPLE] Sample Pistol');
    expect(pistol?.cost).toBe(100);
    const jacket = read('armor').find(i => i.name === '[EXAMPLE] Sample Jacket');
    expect(jacket?.cost).toBe(50);
    expect(jacket?.covers).toEqual(['body']);
  });

});
