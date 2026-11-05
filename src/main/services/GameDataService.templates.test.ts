// Issue #258 tests (plan: .omc/02_plans/resolved/issue-258.md, revision 6.1). Expected values come from the plan,
// not from running the code. All use temp dirs via the injectable GameDataService options (baseDataDir, expansionsDir,
// templatesDir) and a temp SQLite file for the CorrectionStoreService cases; never touch ./data.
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
  /** template file name (without .json) -> JSON value, or raw JSON text. Omit for a nonexistent templatesDir. */
  templates?: Record<string, unknown>;
  withStore?: boolean;
}

function write(file: string, content: unknown): void {
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
}

function setup(opts: Setup = {}) {
  // Neutral prefix: no 'template' in any path (the "Loaded:" log assertions match on words)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-258-'));
  const baseDataDir = path.join(root, 'base');
  const expansionsDir = path.join(root, 'expansions');
  const templatesDir = path.join(root, opts.templates ? 'tpl' : 'no-tpl');
  fs.mkdirSync(baseDataDir);
  fs.mkdirSync(expansionsDir);
  if (opts.templates) fs.mkdirSync(templatesDir);
  for (const [k, v] of Object.entries(opts.base ?? {})) write(path.join(baseDataDir, `${k}.json`), v);
  for (const [k, v] of Object.entries(opts.expansions ?? {})) write(path.join(expansionsDir, `${k}.json`), v);
  for (const [k, v] of Object.entries(opts.templates ?? {})) write(path.join(templatesDir, `${k}.json`), v);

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
  const svc = new GameDataService(store, { baseDataDir, expansionsDir, templatesDir });
  return { svc, store, root, baseDataDir, expansionsDir, templatesDir };
}

const names = (items: unknown[]) => (items as Array<{ name: string }>).map(i => i.name);

const TPL = {
  weapons: [{ name: '[EXAMPLE] Sample Pistol', type: 'ranged', damage: '2d6', rof: 1, cost: 100, availability: 'everyday' }],
  armor: [{ name: '[EXAMPLE] Sample Jacket', covers: ['body'], sp: 7, penalty: 0, cost: 50, availability: 'cheap' }],
  gear: [{ name: '[EXAMPLE] Sample Gadget', category: 'Electronics', cost: 100, availability: 'everyday' }],
};

const TEMPLATES_DIR = path.resolve(__dirname, '../../shared/data/templates');

const W = { name: 'Test Pistol', type: 'ranged', damage: '2d6', rof: 2, magazine: 12, cost: 50, skill: 'Handgun', concealable: true, availability: 'costly' };

describe('GameDataService templates (#258)', () => {
  it('no base, no templates: init() succeeds and all 11 category counts are 0', () => {
    const { svc } = setup();
    expect(() => svc.init()).not.toThrow();
    const counts = svc.getCounts() as Record<string, number>;
    expect(Object.keys(counts).sort()).toEqual([...CATALOG_CATEGORIES].sort());
    for (const k of CATALOG_CATEGORIES) expect(counts[k]).toBe(0);
  });

  it('templates only: every category returns its template items tagged source "template" with names starting "[EXAMPLE] "', () => {
    const { svc } = setup({ templates: TPL });
    svc.init();
    const all = svc.getAll() as Record<string, Array<Record<string, unknown>>>;
    for (const k of ['weapons', 'armor', 'gear']) {
      expect(all[k].length).toBe(1);
      for (const i of all[k]) {
        expect(i.source).toBe('template');
        expect((i.name as string).startsWith('[EXAMPLE] ')).toBe(true);
      }
    }
    expect(all.cyberware).toEqual([]); // no template file for this category
  });

  it('expansion only (weapons): weapons are the expansion items only; every other category shows templates', () => {
    const { svc } = setup({
      expansions: { 'my-book': { weapons: [{ ...W, name: 'Expansion Pistol' }] } },
      templates: TPL,
    });
    svc.init();
    expect(names(svc.getWeapons())).toEqual(['Expansion Pistol']);
    expect((svc.getWeapons() as Array<{ source: string }>)[0].source).toBe('my-book');
    for (const k of ['armor', 'gear'] as const) {
      const items = svc.getAll()[k] as Array<{ source: string }>;
      expect(items.length).toBe(1);
      expect(items[0].source).toBe('template');
    }
  });

  it('base data wins: a category with base items contains no "[EXAMPLE]" items', () => {
    const { svc } = setup({ base: { weapons: [W] }, templates: TPL });
    svc.init();
    expect(names(svc.getWeapons())).toEqual(['Test Pistol']);
    expect(names(svc.getArmor())).toEqual(['[EXAMPLE] Sample Jacket']); // armor has no real data -> template
  });

  it('overlay: removing all expansion weapons falls back to templates, and an item_remove for a template name does not remove it', () => {
    // templates are attached after applyOverlay (decision 4)
    const { svc, store } = setup({
      expansions: { 'my-book': { weapons: [{ ...W, name: 'Expansion Pistol' }] } },
      templates: TPL,
      withStore: true,
    });
    const removeReal = store!.insertRemove({ sourcebook_slug: 'my-book', category: 'weapons', item_name: 'Expansion Pistol', source: 'manual' });
    const removeTpl = store!.insertRemove({ sourcebook_slug: 'my-book', category: 'weapons', item_name: '[EXAMPLE] Sample Pistol', source: 'manual' });
    svc.init();
    expect(names(svc.getWeapons())).toEqual(['[EXAMPLE] Sample Pistol']);
    const rows = store!.list();
    const tplRow = rows.find(r => r.id === removeTpl.id)!;
    const realRow = rows.find(r => r.id === removeReal.id)!;
    expect(realRow.applied_at).not.toBeNull();
    expect(tplRow.applied_at).not.toBeNull(); // already-gone path: the overlay never saw the template
    expect(tplRow.stale).toBe(0);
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

  it('malformed template file: throws before the overlay, so correction rows are unchanged; failed reload keeps catalogVersion and items', () => {
    const { svc, store, templatesDir } = setup({ templates: TPL, withStore: true });
    svc.init();
    const v1 = svc.getCatalogVersion();
    const before = names(svc.getArmor());
    const row = store!.insert({
      sourcebook_slug: 'x', category: 'armor', item_name: '[EXAMPLE] Sample Jacket', field: 'cost',
      old_value: '50', new_value: '60', source: 'manual', approved_at: '2026-01-01T00:00:00.000Z',
    });
    fs.writeFileSync(path.join(templatesDir, 'armor.json'), '{not json');
    let caught: Error | undefined;
    try { svc.reloadGameData(); } catch (e) { caught = e as Error; }
    expect(caught).toBeInstanceOf(Error);
    expect(caught!.message).toContain('Invalid JSON in template file');
    expect(caught!.message).toContain(path.join(templatesDir, 'armor.json'));
    const after = store!.list().find(r => r.id === row.id)!;
    expect(after.applied_at).toBeNull(); // overlay never ran
    expect(after.stale).toBe(0);
    expect(svc.getCatalogVersion()).toBe(v1);
    expect(names(svc.getArmor())).toEqual(before);
  });

  it('getBaseCatalog() returns only the base file items (no templates, no expansions); missing file -> []', () => {
    const { svc } = setup({
      base: { weapons: [W] },
      expansions: { extra: { weapons: [{ ...W, name: 'Expansion Pistol' }] } },
    });
    svc.init();
    expect(names(svc.getBaseCatalog('weapons'))).toEqual(['Test Pistol']);
    expect(svc.getBaseCatalog('armor')).toEqual([]);
  });

  it('template with a __proto__ key is stripped, and a template failing CATALOG_VALIDATORS is dropped with one warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const polluted = '[{"name":"[EXAMPLE] Polluted","type":"ranged","damage":"2d6","rof":1,"cost":10,"availability":"cheap","__proto__":{"polluted":true}},' +
      '{"name":"[EXAMPLE] Bad Cost","type":"ranged","damage":"2d6","rof":1,"cost":-5,"availability":"cheap"}]';
    const { svc } = setup({ templates: { weapons: polluted } });
    svc.init();
    const items = svc.getWeapons() as Array<Record<string, unknown>>;
    expect(names(items)).toEqual(['[EXAMPLE] Polluted']);
    expect(Object.prototype.hasOwnProperty.call(items[0], '__proto__')).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    const hits = warn.mock.calls.filter(a => String(a[0]).includes('Skipped 1 invalid weapons template items'));
    expect(hits).toHaveLength(1);
  });

  it('getItemByKey("weapons:[EXAMPLE] Sample Pistol") resolves on a templates-only service', () => {
    const { svc } = setup({ templates: TPL });
    svc.init();
    const hit = svc.getItemByKey('weapons:[EXAMPLE] Sample Pistol');
    expect(hit?.catalogCategory).toBe('weapons');
    expect(hit?.item.name).toBe('[EXAMPLE] Sample Pistol');
  });

  it('each load attaches its own template objects: a mutation does not survive reloadGameData()', () => {
    const { svc } = setup({ templates: TPL });
    svc.init();
    (svc.getArmor()[0] as { cost: number }).cost = 999;
    svc.reloadGameData();
    expect((svc.getArmor()[0] as { cost: number }).cost).toBe(50);
  });

  it('logs the template fill in the single "Loaded:" summary line, with no separate per-category fill line', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const baseAll: Record<string, unknown> = { weapons: [W] };
    const { svc } = setup({ base: baseAll, templates: TPL });
    svc.init();
    const loaded = log.mock.calls.map(a => String(a[0])).filter(l => l.includes('Loaded:'));
    expect(loaded).toHaveLength(1);
    expect(loaded[0].endsWith('(example templates: armor, gear)')).toBe(true);
    const others = log.mock.calls.map(a => String(a[0])).filter(l => !l.includes('Loaded:') && l.includes('example templates'));
    expect(others).toEqual([]);
  });

  it('a missing templatesDir logs one line once, not one line per category file', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { svc, templatesDir } = setup({ base: { weapons: [W] } });
    svc.init();
    svc.reloadGameData();
    expect(names(svc.getWeapons())).toEqual(['Test Pistol']);
    const expected = `[GameDataService] template dir not found, skipping templates: ${path.resolve(templatesDir)}`;
    const hits = log.mock.calls.map(a => String(a[0])).filter(l => l.includes(path.resolve(templatesDir)));
    expect(hits).toEqual([expected]);
    expect(expected).not.toContain('example templates');
    expect(log.mock.calls.some(a => String(a[0]).includes('template file not found'))).toBe(false);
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

  it("an item_upsert correction cannot forge the reserved source 'template' (only the template loader may set it)", () => {
    const { svc, store } = setup({ base: { weapons: [W] }, withStore: true });
    const forged = { ...W, name: 'Forged Pistol', source: 'template' };
    const row = store!.insertUpsert({ sourcebook_slug: 'x', category: 'weapons', item_name: 'Forged Pistol', item_json: JSON.stringify(forged), source: 'manual' });
    svc.init();
    expect(names(svc.getWeapons())).toEqual(['Test Pistol']); // forged item not applied
    const after = store!.list().find(r => r.id === row.id)!;
    expect(after.stale).toBe(1);
    expect(after.stale_reason).toBe('invalid_item');
  });
  it('empty catalog: the lookups used by market, netrunning and GM chat return undefined/[] and never throw', () => {
    const { svc } = setup(); // no base, no expansions, no templates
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

describe('shipped templates directory (#258)', () => {
  it('contains exactly 11 files, one per catalog category', () => {
    const files = fs.readdirSync(TEMPLATES_DIR).filter(f => f.endsWith('.json')).sort();
    expect(files).toEqual([...CATALOG_CATEGORIES].map(k => `${k}.json`).sort());
  });

  it('every shipped template item passes CATALOG_VALIDATORS, has a name starting "[EXAMPLE] ", unique names per category, cost > 0, and no source key in the file', () => {
    for (const key of CATALOG_CATEGORIES) {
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

  it('contains the items the consumer tests rely on', () => {
    const read = (k: string) => JSON.parse(fs.readFileSync(path.join(TEMPLATES_DIR, `${k}.json`), 'utf-8')) as Array<Record<string, unknown>>;
    const pistol = read('weapons').find(i => i.name === '[EXAMPLE] Sample Pistol');
    expect(pistol?.cost).toBe(100);
    const jacket = read('armor').find(i => i.name === '[EXAMPLE] Sample Jacket');
    expect(jacket?.cost).toBe(50);
    expect(jacket?.covers).toEqual(['body']);
  });

});
