// Issue #250 Phase 1: GameDataService catalog extension.
// Expected values come from .omc/02_plans/resolved/issue-250.md (Phase 1 + Testing Strategy) and the
// ralplan milestone, not from running the code. Every test uses a temp baseDataDir AND a temp
// expansionsDir so a local data/expansions/cyberpunk-red.json cannot flip skipBase.
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { GameDataService } from './GameDataService.js';
import { CorrectionStoreService } from './CorrectionStoreService.js';
import { DatabaseService } from './database/sqlite.js';

const ALL_KEYS = [
  'weapons', 'armor', 'cyberware', 'gear', 'fashion', 'programs', 'vehicles',
  'skills', 'critical-injuries', 'ammunition', 'weapon-attachments', 'lifepath', 'situational-modifiers', 'role-templates', 'net-architecture', 'item-repair', 'medical-services', 'range-table', 'special-moves', 'economy', 'hazards', 'npc-stat-blocks', 'encounters', 'role-abilities',
];

// ── Valid fixtures (one per category) ────────────────────────────────────────
const W = { name: 'Test Pistol', type: 'ranged', damage: '2d6', rof: 2, magazine: 12, cost: 50, skill: 'Handgun', concealable: true, availability: 'costly' };
const A = { name: 'Test Jacket', sp: 11, penalty: 0, covers: ['body'], cost: 100, availability: 'costly' };
const CW = { name: 'Test Ware', type: 'neuralware', humanity_loss: '1d6', cost: 500, description: 'd', install: 'clinic' };
const G = { name: 'Test Agent', category: 'Electronics', cost: 100, availability: 'costly' };
const F = { name: 'Test Hat', category: 'Hats', style: 'Bag Lady Chic', cost: 20, availability: 'cheap' };
const P = { name: 'Sword', type: 'attacker', class: 'Attacker', cost: 100, availability: 'premium', slot_cost: 1, stats: { atk: 1, def: 0, rez: 0 }, effect: 'x' };
const V = { name: 'Test Car', cost: 20000, availability: 'luxury', seats: 4 };
const S = { name: 'Test Skill', stat: 'REF', category: 'fighting', description: 'd' };
const CI = { name: 'Broken Ribs', location: 'body', roll: 5, effect: 'e', quick_fix: 'Paramedic DV13', treatment: 'Paramedic DV15 or Surgery DV13', death_save_penalty: 0 };
const AM = { name: 'Test Ammo', cost: 10, cost_unit: 'per_10_units', availability: 'everyday', compatible_ammo_types: ['bullet'], effect: 'e' };
const WA = { name: 'Test Scope', cost: 100, availability: 'premium', slot_cost: 1, eligible_weapons: ['all_ranged'], prevents_concealment: false, effect: 'e' };

const HELLHOUND = { name: 'Hellhound', type: 'black_ice', class: 'Anti-Personnel Black ICE', cost: 500, availability: 'expensive', slot_cost: 2, stats: { per: 6, spd: 6, atk: 6, def: 2, rez: 20 }, effect: 'fire' };
const KILLER = { name: 'Killer', type: 'black_ice', class: 'Anti-Program Black ICE', cost: 500, availability: 'expensive', slot_cost: 2, stats: { per: 4, spd: 8, atk: 8, def: 6, rez: 15 }, effect: 'derez' };
const ARMORER = { name: 'Armor', type: 'defender', class: 'Defender', cost: 50, availability: 'costly', slot_cost: 1, stats: { atk: 0, def: 0, rez: 7 }, effect: 'armor' };

function legacyTable(): Record<string, Record<string, unknown>> {
  const body: Record<string, unknown> = {};
  const head: Record<string, unknown> = {};
  for (let r = 1; r <= 6; r++) {
    body[String(r)] = { name: r === 1 ? 'Broken Ribs' : `Body ${r}`, effect: `be${r}`, death_save_penalty: 0, treatment_dv: 13 };
    head[String(r)] = { name: r === 1 ? 'Lost Eye' : `Head ${r}`, effect: `he${r}`, death_save_penalty: 1, treatment_dv: 15 };
  }
  return { body, head };
}

/** 22 flat 2d6 records (rolls 2-12 per location); body 5 is 'Broken Ribs', head 2 is 'Lost Eye'. */
function injuryRows(): Array<Record<string, unknown>> {
  const rows: Array<Record<string, unknown>> = [];
  for (let r = 2; r <= 12; r++) {
    rows.push({ name: r === 5 ? 'Broken Ribs' : `Body ${r}`, location: 'body', roll: r, effect: `be${r}`, quick_fix: 'N/A', treatment: 'Surgery DV17', death_save_penalty: 0 });
    rows.push({ name: r === 2 ? 'Lost Eye' : `Head ${r}`, location: 'head', roll: r, effect: `he${r}`, quick_fix: 'N/A', treatment: 'Surgery DV17', death_save_penalty: 1 });
  }
  return rows;
}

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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gds-catalog-'));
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
const byId = (store: CorrectionStoreService, id: string) => store.list().find(c => c.id === id)!;

// #359: corrections only touch rows of their own slug, so fixtures they target live in <slug>.json ('test' by default).
function patch(store: CorrectionStoreService, category: string, item_name: string, field: string, old_value: string, new_value: string, slug = 'test') {
  return store.insert({
    sourcebook_slug: slug, category, item_name, field, old_value, new_value,
    source: 'manual', approved_at: '2026-01-01T00:00:00.000Z',
  });
}

function upsert(store: CorrectionStoreService, category: string, item_name: string, item_json: string, slug = 'test') {
  return store.insertUpsert({ sourcebook_slug: slug, category, item_name, item_json, source: 'manual' });
}

describe('GameDataService catalog extension (#250 phase 1)', () => {
  it('init() with an empty baseDataDir does not throw and getCounts() reports 0 for every category', () => {
    const { svc } = setup();
    expect(() => svc.init()).not.toThrow();
    const counts = svc.getCounts();
    expect(Object.keys(counts).sort()).toEqual([...ALL_KEYS].sort());
    for (const k of ALL_KEYS) expect(counts[k as keyof typeof counts]).toBe(0);
  });

  it('logs one line per missing base file, not one per reload', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { svc, baseDataDir } = setup({ base: { weapons: [W] } });
    svc.init();
    svc.reloadGameData();
    const armorPath = path.join(baseDataDir, 'armor.json');
    const hits = log.mock.calls.filter(args => args.some(a => typeof a === 'string' && a.includes(armorPath)));
    expect(hits).toHaveLength(1);
  });

  it('a missing base file yields [] for that category while other categories still load', () => {
    const { svc } = setup({ base: { weapons: [W] } });
    svc.init();
    const counts = svc.getCounts() as Record<string, number>;
    expect(counts.weapons).toBe(1);
    for (const k of ALL_KEYS.filter(k => k !== 'weapons')) expect(counts[k]).toBe(0);
  });

  it('a legacy {body,head} d6 critical-injury table in a base file yields no records (#259)', () => {
    const { svc } = setup({ base: { 'critical-injuries': legacyTable() } });
    svc.init();
    expect(svc.getAll()['critical-injuries']).toEqual([]);
  });

  it('loads the flat 2d6 critical-injury records (22)', () => {
    const { svc } = setup({ base: { 'critical-injuries': injuryRows() } });
    svc.init();
    const injuries = svc.getAll()['critical-injuries'];
    expect(injuries).toHaveLength(22);
    expect(injuries).toContainEqual({ name: 'Broken Ribs', location: 'body', roll: 5, effect: 'be5', quick_fix: 'N/A', treatment: 'Surgery DV17', death_save_penalty: 0 });
  });

  it('getCriticalInjury(location, roll) returns the record, and undefined (no throw) when absent', () => {
    const { svc } = setup({ base: { 'critical-injuries': injuryRows() } });
    svc.init();
    expect(svc.getCriticalInjury('body', 5)?.name).toBe('Broken Ribs');
    expect(svc.getCriticalInjury('head', 2)?.name).toBe('Lost Eye');
    // roll clamped to 2-12
    expect(svc.getCriticalInjury('body', 13)?.name).toBe('Body 12');
    expect(svc.getCriticalInjury('head', 1)?.name).toBe('Lost Eye');

    const empty = setup().svc;
    empty.init();
    expect(() => empty.getCriticalInjury('body', 1)).not.toThrow();
    expect(empty.getCriticalInjury('body', 1)).toBeUndefined();
  });

  it('merges expansion skills/ammunition/attachments with base data and tags source', () => {
    const { svc } = setup({
      base: { skills: [S], ammunition: [AM], 'weapon-attachments': [WA] },
      expansions: {
        'black-chrome': {
          skills: [{ ...S, name: 'Exp Skill' }],
          ammunition: [{ ...AM, name: 'Exp Ammo' }],
          'weapon-attachments': [{ ...WA, name: 'Exp Scope' }],
        },
      },
    });
    svc.init();
    const all = svc.getAll() as Record<string, Array<Record<string, unknown>>>;
    expect(all.skills).toHaveLength(2);
    expect(all.ammunition).toHaveLength(2);
    expect(all['weapon-attachments']).toHaveLength(2);
    expect(all.skills.find(s => s.name === 'Exp Skill')?.source).toBe('black-chrome');
    expect(all.ammunition.find(s => s.name === 'Exp Ammo')?.source).toBe('black-chrome');
    expect(all['weapon-attachments'].find(s => s.name === 'Exp Scope')?.source).toBe('black-chrome');
  });

  it('core-rulebook expansion override (skipBase) does not empty the 4 new categories', () => {
    const { svc } = setup({
      base: {
        weapons: [{ ...W, name: 'Base Gun' }],
        skills: [S, { ...S, name: 'S2' }, { ...S, name: 'S3' }],
      },
      expansions: { 'cyberpunk-red': { weapons: [{ ...W, name: 'Expansion Gun' }] } },
    });
    svc.init();
    expect(svc.getCounts().skills).toBe(3);
    expect(names(svc.getWeapons())).toEqual(['Expansion Gun']);
  });

  it('catalogVersion changes on each successful reloadGameData() and is a string', () => {
    const { svc } = setup({ base: { weapons: [W] } });
    svc.init();
    const v1 = svc.getCatalogVersion();
    expect(typeof v1).toBe('string');
    svc.reloadGameData();
    const v2 = svc.getCatalogVersion();
    expect(typeof v2).toBe('string');
    expect(v2).not.toBe(v1);
    svc.reloadGameData();
    expect(svc.getCatalogVersion()).not.toBe(v2);
  });

  it('catalogVersion does not change when reloadGameData() fails', () => {
    const { svc, baseDataDir } = setup({ base: { weapons: [W] } });
    svc.init();
    const v1 = svc.getCatalogVersion();
    fs.writeFileSync(path.join(baseDataDir, 'weapons.json'), '{not json');
    expect(() => svc.reloadGameData()).toThrow();
    expect(svc.getCatalogVersion()).toBe(v1);
  });

  it('getProgramByName / getBlackICEByType look items up on the merged catalog (ICE case-insensitive)', () => {
    const { svc } = setup({ base: { programs: [ARMORER] }, expansions: { 'black-chrome': { programs: [KILLER] } } });
    svc.init();
    expect(svc.getBlackICEByType('killer')?.name).toBe('Killer');
    expect(svc.getBlackICEByType('KILLER')?.name).toBe('Killer');
    expect(svc.getBlackICEByType('Armor')).toBeUndefined(); // not black_ice
    expect(svc.getProgramByName('Armor')?.type).toBe('defender');
    expect(svc.getProgramByName('Killer')?.source).toBe('black-chrome');
    expect(svc.getProgramByName('Nope')).toBeUndefined();
  });

  it('critical-injury overlay matches on name AND location', () => {
    const X_BODY = { name: 'X', location: 'body', roll: 2, effect: 'body effect', quick_fix: 'N/A', treatment: 'Surgery DV17', death_save_penalty: 0 };
    const X_HEAD = { name: 'X', location: 'head', roll: 2, effect: 'head effect', quick_fix: 'N/A', treatment: 'Surgery DV17', death_save_penalty: 1 };
    const { svc, store } = setup({ expansions: { test: { 'critical-injuries': [X_BODY, X_HEAD] } }, withStore: true });
    const c = patch(store!, 'critical-injuries', 'head:X', 'effect', 'head effect', 'patched');
    svc.init();
    expect(svc.getCriticalInjury('head', 2)?.effect).toBe('patched');
    expect(svc.getCriticalInjury('body', 2)?.effect).toBe('body effect');
    expect(byId(store!, c.id).applied_at).not.toBeNull();
  });

  // ── S4: upsert validation ───────────────────────────────────────────────────
  it('invalid critical-injuries upsert correction is marked stale (invalid_item), not applied', () => {
    const { svc, store } = setup({ expansions: { test: { 'critical-injuries': [CI] } }, withStore: true });
    const c = upsert(store!, 'critical-injuries', 'body:Broken Ribs', JSON.stringify({ ...CI, roll: 13, effect: 'bad' }));
    svc.init();
    expect(byId(store!, c.id).stale_reason).toBe('invalid_item');
    expect(svc.getAll()['critical-injuries']).toEqual([{ ...CI, source: 'test' }]);
  });

  it("upsert keyed 'head:X' whose record has location 'body' is marked stale (invalid_item)", () => {
    const { svc, store } = setup({ expansions: { test: { 'critical-injuries': [CI] } }, withStore: true });
    const c = upsert(store!, 'critical-injuries', 'head:Broken Ribs', JSON.stringify({ ...CI, effect: 'changed' }));
    svc.init();
    expect(byId(store!, c.id).stale_reason).toBe('invalid_item');
    expect(svc.getAll()['critical-injuries']).toEqual([{ ...CI, source: 'test' }]);
  });

  it('negative-cost upsert is marked stale (invalid_item); the catalog is unchanged', () => {
    const { svc, store } = setup({ expansions: { test: { weapons: [W] } }, withStore: true });
    const c = upsert(store!, 'weapons', 'Test Pistol', JSON.stringify({ ...W, cost: -5 }));
    svc.init();
    expect(byId(store!, c.id).stale_reason).toBe('invalid_item');
    expect(svc.getWeapons()).toEqual([{ ...W, source: 'test' }]);
  });

  it('upsert with own __proto__/constructor keys and otherwise valid fields is applied without those keys', () => {
    const { svc, store } = setup({ expansions: { test: { weapons: [W] } }, withStore: true });
    const raw = '{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}},' +
      '"name":"Test Pistol","type":"ranged","damage":"3d6","rof":2,"cost":75,"availability":"costly"}';
    const c = upsert(store!, 'weapons', 'Test Pistol', raw);
    svc.init();
    const rec = byId(store!, c.id);
    expect(rec.stale).toBe(0);
    expect(rec.applied_at).not.toBeNull();
    const applied = svc.getWeapons()[0] as Record<string, unknown>;
    expect(applied.damage).toBe('3d6');
    expect(Object.hasOwn(applied, '__proto__')).toBe(false);
    expect(Object.hasOwn(applied, 'constructor')).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('upsert whose item name differs from item_name is marked stale (invalid_item)', () => {
    const { svc, store } = setup({ expansions: { test: { weapons: [W] } }, withStore: true });
    const c = upsert(store!, 'weapons', 'Test Pistol', JSON.stringify({ ...W, name: 'Other Gun' }));
    svc.init();
    expect(byId(store!, c.id).stale_reason).toBe('invalid_item');
    expect(names(svc.getWeapons())).toEqual(['Test Pistol']);
  });

  it('field_patch setting cost to -5 is marked stale (invalid_item) and the item keeps its original cost', () => {
    const { svc, store } = setup({ expansions: { test: { weapons: [W] } }, withStore: true });
    const c = patch(store!, 'weapons', 'Test Pistol', 'cost', '50', '-5');
    svc.init();
    expect(byId(store!, c.id).stale_reason).toBe('invalid_item');
    expect((svc.getWeapons()[0] as Record<string, unknown>).cost).toBe(50);
  });

  // ── S1: numbers ─────────────────────────────────────────────────────────────
  const COST_FIXTURES: Record<string, Record<string, unknown>> = {
    weapons: W, armor: A, cyberware: CW, gear: G, fashion: F, programs: P, vehicles: V, ammunition: AM, 'weapon-attachments': WA,
  };

  it.each(Object.keys(COST_FIXTURES))('expansion %s items with cost -5, 1e999 or -1e999 are dropped', (category) => {
    const fx = COST_FIXTURES[category];
    // Raw JSON text: JSON.stringify turns Infinity into null, so 1e999 must be written by hand.
    const item = (name: string, cost: string) => JSON.stringify({ ...fx, name, cost: '__COST__' }).replace('"__COST__"', cost);
    const raw = `{"${category}":[${item('Good', '10')},${item('Neg', '-5')},${item('PosInf', '1e999')},${item('NegInf', '-1e999')}]}`;
    const { svc } = setup({ expansions: { 'black-chrome': raw } });
    svc.init();
    expect(names((svc.getAll() as Record<string, unknown[]>)[category])).toEqual(['Good']);
  });

  it('expansion items with a non-finite sp/rof/magazine (1e999) are dropped; dice-string humanity_loss is kept', () => {
    const w = (o: Record<string, unknown>) => JSON.stringify({ ...W, ...o });
    const raw = `{"weapons":[${w({ name: 'Good Gun' })},${w({ name: 'Rof Inf', rof: '__X__' })},${w({ name: 'Mag Inf', magazine: '__X__' })}],` +
      `"armor":[${JSON.stringify({ ...A, name: 'Good Armor' })},${JSON.stringify({ ...A, name: 'Sp Inf', sp: '__X__' })}],` +
      `"cyberware":[${JSON.stringify({ ...CW, name: 'Good Ware', humanity_loss: '2d6' })},${JSON.stringify({ ...CW, name: 'Slot Inf', slot_cost: '__X__' })}]}`;
    const { svc } = setup({ expansions: { 'black-chrome': raw.split('"__X__"').join('1e999') } });
    svc.init();
    expect(names(svc.getWeapons())).toEqual(['Good Gun']);
    expect(names(svc.getArmor())).toEqual(['Good Armor']);
    expect(names(svc.getCyberware())).toEqual(['Good Ware']);
  });

  // ── SEC-4 / F1: map-key hardening ──────────────────────────────────────────
  it("expansion cyberware with type 'constructor' or install 'toString' is dropped", () => {
    const { svc } = setup({
      expansions: { 'black-chrome': { cyberware: [CW, { ...CW, name: 'Bad Type', type: 'constructor' }, { ...CW, name: 'Bad Install', install: 'toString' }] } },
    });
    svc.init();
    expect(names(svc.getCyberware())).toEqual(['Test Ware']);
  });

  it("fashion style '__proto__', gear category 'constructor', skill category 'toString' are dropped", () => {
    const raw = `{"fashion":[${JSON.stringify(F)},${JSON.stringify({ ...F, name: 'Bad Hat', style: '__proto__' })}],` +
      `"gear":[${JSON.stringify(G)},${JSON.stringify({ ...G, name: 'Bad Gear', category: 'constructor' })}],` +
      `"skills":[${JSON.stringify(S)},${JSON.stringify({ ...S, name: 'Bad Skill', category: 'toString' })},${JSON.stringify({ ...S, name: 'Bad Stat', stat: 'hasOwnProperty' })}]}`;
    const { svc } = setup({ expansions: { 'black-chrome': raw } });
    svc.init();
    const all = svc.getAll() as Record<string, unknown[]>;
    expect(names(all.fashion)).toEqual(['Test Hat']);
    expect(names(all.gear)).toEqual(['Test Agent']);
    expect(names(all.skills)).toEqual(['Test Skill']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('extractor-shaped weapon without skill/concealable is kept; an approved upsert of that shape is applied, not marked stale', () => {
    const extracted = { name: 'Molotov', type: 'exotic', damage: '3d6', rof: 1, cost: 20, availability: 'cheap' };
    const { svc, store } = setup({ expansions: { test: { weapons: [extracted] } }, withStore: true });
    const c = upsert(store!, 'weapons', 'Molotov', JSON.stringify({ ...extracted, cost: 25 }));
    svc.init();
    expect(names(svc.getWeapons())).toEqual(['Molotov']);
    expect((svc.getWeapons()[0] as Record<string, unknown>).cost).toBe(25);
    const rec = byId(store!, c.id);
    expect(rec.stale).toBe(0);
    expect(rec.applied_at).not.toBeNull();
  });

  // ── Programs (#261): no per-item base fallback; core precedence over supplements ──────
  const noStats = (p: Record<string, unknown>) => { const { stats: _s, ...rest } = p; return rest; };

  it("skipBase + a valid extracted Killer and a stat-less Hellhound -> no base fallback: hellhound undefined, killer extracted, Armor absent", () => {
    // atk 7 differs from the base Killer (6) and stays inside the 0-20 guard range
    const validExtractedKiller = { ...KILLER, stats: { ...KILLER.stats, atk: 7 } };
    const { svc } = setup({
      base: { programs: [HELLHOUND, KILLER, ARMORER] },
      expansions: { 'cyberpunk-red': { programs: [noStats(HELLHOUND), validExtractedKiller] } },
    });
    svc.init();
    expect(svc.getBlackICEByType('hellhound')).toBeUndefined();
    expect(svc.getBlackICEByType('killer')?.stats?.atk).toBe(7);
    const killer = svc.getProgramByName('Killer');
    expect(killer?.stats?.atk).toBe(7);
    expect(killer?.source).toBe('cyberpunk-red');
    expect(names(svc.getPrograms())).toEqual(['Killer']);
  });

  it('skipBase + zero valid core programs -> generic category fallback (injected base dir only)', () => {
    const { svc } = setup({
      base: { programs: [HELLHOUND, KILLER, ARMORER] },
      expansions: { 'cyberpunk-red': { weapons: [W], programs: [noStats(HELLHOUND), noStats(KILLER)] } },
    });
    svc.init();
    expect(names(svc.getPrograms()).sort()).toEqual(['Armor', 'Hellhound', 'Killer']);
  });

  it('skipBase: item_remove removes a valid extracted program; a removal whose target was dropped is marked applied (findIndex -1, T1 #8); no base program appears', () => {
    const extractedDeck = { name: 'Extracted Deck', type: 'cyberdeck', cost: 1000, availability: 'expensive' };
    const { svc, store } = setup({
      base: { programs: [HELLHOUND, KILLER, ARMORER] },
      expansions: { 'cyberpunk-red': { programs: [KILLER, noStats(ARMORER), extractedDeck] } },
      withStore: true,
    });
    const rKiller = store!.insertRemove({ sourcebook_slug: 'cyberpunk-red', category: 'programs', item_name: 'Killer', source: 'manual' });
    const rArmor = store!.insertRemove({ sourcebook_slug: 'cyberpunk-red', category: 'programs', item_name: 'Armor', source: 'manual' });
    svc.init();
    expect(names(svc.getPrograms())).toEqual(['Extracted Deck']);
    expect(svc.getBlackICEByType('killer')).toBeUndefined();
    expect(svc.getBlackICEByType('hellhound')).toBeUndefined();
    for (const r of [rKiller, rArmor]) {
      expect(byId(store!, r.id).stale).toBe(0);
      expect(byId(store!, r.id).applied_at).not.toBeNull();
    }
  });

  it('S1a: a supplement Black ICE never shadows the core one with the same (folded) name', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { svc } = setup({
      expansions: {
        'cyberpunk-red': { programs: [HELLHOUND] },
        'synthetic-supplement': { programs: [{ ...HELLHOUND, stats: { ...HELLHOUND.stats, atk: 9 } }, { ...HELLHOUND, name: 'HELLHOUND\u00ae' }] },
      },
    });
    svc.init();
    expect(svc.getBlackICEByType('hellhound')?.stats).toEqual(HELLHOUND.stats);
    expect(svc.getBlackICEByType('hellhound')?.source).toBe('cyberpunk-red');
    expect(names(svc.getPrograms())).toEqual(['Hellhound']);
    expect(warn.mock.calls.some(c => String(c[0]).includes('programs: dropped 2 supplement item(s)'))).toBe(true);
  });

  it('S1a: without a core file, dedupByPrecedence keeps the base program over a same-name supplement one', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { svc } = setup({
      base: { programs: [HELLHOUND] },
      expansions: { 'synthetic-supplement': { programs: [{ ...HELLHOUND, name: 'Hellhound\u2122', stats: { ...HELLHOUND.stats, atk: 9 } }] } },
    });
    svc.init();
    expect(names(svc.getPrograms())).toEqual(['Hellhound']);
    expect(svc.getBlackICEByType('hellhound')?.stats?.atk).toBe(6);
    expect(warn.mock.calls.some(c => String(c[0]).includes('programs: dropped 1 item(s) from synthetic-supplement'))).toBe(true);
  });

  it('S1b: a stat-less core Hellhound blocks a valid supplement Hellhound; the log line carries counts only', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { svc } = setup({
      expansions: {
        'cyberpunk-red': { programs: [noStats(HELLHOUND), KILLER] },
        'synthetic-supplement': { programs: [HELLHOUND, { ...ARMORER, name: 'Synthetic Supplement Armor' }] },
      },
    });
    svc.init();
    expect(svc.getBlackICEByType('hellhound')).toBeUndefined();
    expect(names(svc.getPrograms()).sort()).toEqual(['Killer', 'Synthetic Supplement Armor']);
    const line = warn.mock.calls.map(c => String(c[0])).find(m => m.includes('core program row'));
    expect(line).toBe('[GameDataService] programs: dropped 1 supplement item(s) whose name matches a core program row');
  });

  it('#257: a supplement program spelled with a space ("Hell Hound") never shadows the core run-together name', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { svc } = setup({
      expansions: {
        'cyberpunk-red': { programs: [HELLHOUND] },
        'synthetic-supplement': { programs: [{ ...HELLHOUND, name: 'Hell Hound', stats: { ...HELLHOUND.stats, atk: 9 } }] },
      },
    });
    svc.init();
    expect(names(svc.getPrograms())).toEqual(['Hellhound']);
    expect(svc.getBlackICEByType('hellhound')?.stats).toEqual(HELLHOUND.stats);
  });

  it('S1b: without a core file a supplement program is kept', () => {
    const { svc } = setup({ base: { programs: [KILLER] }, expansions: { 'synthetic-supplement': { programs: [HELLHOUND] } } });
    svc.init();
    expect(svc.getBlackICEByType('hellhound')?.source).toBe('synthetic-supplement');
  });

  it('S1a: an overlay upsert that re-creates a colliding program name is marked stale (invalid_item)', () => {
    const { svc, store } = setup({ expansions: { 'cyberpunk-red': { programs: [HELLHOUND, KILLER] } }, withStore: true });
    const c = upsert(store!, 'programs', 'Hellhound\u00ae', JSON.stringify({ ...HELLHOUND, name: 'Hellhound\u00ae', stats: { ...HELLHOUND.stats, atk: 9 } }), 'cyberpunk-red');
    svc.init();
    expect(byId(store!, c.id).stale).toBe(1);
    expect(byId(store!, c.id).stale_reason).toBe('invalid_item');
    expect(names(svc.getPrograms())).toEqual(['Hellhound', 'Killer']);
    expect(svc.getBlackICEByType('hellhound')?.stats?.atk).toBe(6);
  });

  it('collides() now covers programs, but an upsert replacing its own same-name target still applies', () => {
    const { svc, store } = setup({ expansions: { 'cyberpunk-red': { programs: [HELLHOUND, KILLER] } }, withStore: true });
    const c = upsert(store!, 'programs', 'Hellhound', JSON.stringify({ ...HELLHOUND, stats: { ...HELLHOUND.stats, atk: 7 } }), 'cyberpunk-red');
    svc.init();
    expect(byId(store!, c.id).stale).toBe(0);
    expect(byId(store!, c.id).applied_at).not.toBeNull();
    expect(svc.getBlackICEByType('hellhound')?.stats?.atk).toBe(7);
    expect(names(svc.getPrograms())).toEqual(['Hellhound', 'Killer']);
  });

  // ── Critical injuries: normalization + correction keys ─────────────────────
  it('flat critical-injuries inside an expansion are tagged with source; a legacy {body,head} object there yields nothing', () => {
    const { svc } = setup({ expansions: { 'black-chrome': { 'critical-injuries': injuryRows() }, 'old-book': { 'critical-injuries': legacyTable() } } });
    svc.init();
    const injuries = svc.getAll()['critical-injuries'] as Array<Record<string, unknown>>;
    expect(injuries).toHaveLength(22);
    expect(injuries.every(i => i.source === 'black-chrome')).toBe(true);
    expect(svc.getCriticalInjury('body', 5)?.name).toBe('Broken Ribs');
  });

  it("'head:Whiplash' patches the head record; 'Foo:Bar' is a plain name; an ambiguous plain name is marked stale", () => {
    const rec = (name: string, location: string, roll: number) => ({ name, location, roll, effect: `${location}-${name}`, quick_fix: 'N/A', treatment: 'Surgery DV17', death_save_penalty: 0 });
    const { svc, store } = setup({
      expansions: { test: { 'critical-injuries': [rec('Whiplash', 'body', 3), rec('Whiplash', 'head', 3), rec('Foo:Bar', 'body', 4)] } },
      withStore: true,
    });
    const qualified = patch(store!, 'critical-injuries', 'head:Whiplash', 'effect', 'head-Whiplash', 'patched head');
    const plain = patch(store!, 'critical-injuries', 'Foo:Bar', 'effect', 'body-Foo:Bar', 'patched foo');
    const ambiguous = patch(store!, 'critical-injuries', 'Whiplash', 'death_save_penalty', '0', '1');
    svc.init();
    expect(svc.getCriticalInjury('head', 3)?.effect).toBe('patched head');
    expect(svc.getCriticalInjury('body', 3)?.effect).toBe('body-Whiplash');
    expect(svc.getCriticalInjury('body', 4)?.effect).toBe('patched foo');
    expect(byId(store!, qualified.id).applied_at).not.toBeNull();
    expect(byId(store!, plain.id).applied_at).not.toBeNull();
    expect(byId(store!, ambiguous.id).stale_reason).toBe('item_not_found');
    expect(svc.getCriticalInjury('body', 3)?.death_save_penalty).toBe(0);
    expect(svc.getCriticalInjury('head', 3)?.death_save_penalty).toBe(0);
  });

  it("item_remove with 'body:Name' removes only the body record", () => {
    const rec = (location: string) => ({ name: 'Whiplash', location, roll: 3, effect: location, quick_fix: 'N/A', treatment: 'Surgery DV17', death_save_penalty: 0 });
    // removals only target rows of their own source: the rows live in the core expansion file
    const { svc, store } = setup({ expansions: { 'cyberpunk-red': { 'critical-injuries': [rec('body'), rec('head')] } }, withStore: true });
    store!.insertRemove({ sourcebook_slug: 'cyberpunk-red', category: 'critical-injuries', item_name: 'body:Whiplash', source: 'manual' });
    svc.init();
    const injuries = svc.getAll()['critical-injuries'] as Array<Record<string, unknown>>;
    expect(injuries).toHaveLength(1);
    expect(injuries[0].location).toBe('head');
  });

  it("getItemByKey('skills:Brawling') and ('critical-injuries:<name>') return undefined", () => {
    const { svc } = setup({
      base: { weapons: [W], skills: [{ ...S, name: 'Brawling' }], 'critical-injuries': [CI] },
    });
    svc.init();
    expect(svc.getItemByKey('weapons:test pistol')?.item.name).toBe('Test Pistol');
    expect(svc.getItemByKey('skills:Brawling')).toBeUndefined();
    expect(svc.getItemByKey('critical-injuries:Broken Ribs')).toBeUndefined();
  });
});

describe('GameDataService.getCategoryJson (#250 phase 2)', () => {
  it('getCategoryJson cache never exceeds one entry per category after 24 distinct route filters, and is rebuilt after reloadGameData()', () => {
    const { svc, expansionsDir } = setup({ base: { weapons: [W], armor: [A], skills: [S] } });
    svc.init();
    const cacheSize = () => (svc as unknown as { categoryJsonCache: Map<string, string> }).categoryJsonCache.size;

    // 24 distinct filters (single keys + pairs), each resolved per key as the route does
    const filters: string[][] = ALL_KEYS.map(k => [k]);
    for (let i = 0; filters.length < 24; i++) filters.push([ALL_KEYS[i], ALL_KEYS[(i + 3) % ALL_KEYS.length]]);
    expect(new Set(filters.map(f => f.join(','))).size).toBe(24);
    const stringify = vi.spyOn(JSON, 'stringify');
    for (const f of filters) {
      for (const key of f) svc.getCategoryJson(key as Parameters<typeof svc.getCategoryJson>[0]);
      expect(cacheSize()).toBeLessThanOrEqual(ALL_KEYS.length);
    }
    expect(cacheSize()).toBe(ALL_KEYS.length);
    expect(stringify).toHaveBeenCalledTimes(ALL_KEYS.length); // memoized: one serialization per category
    stringify.mockRestore();
    expect(JSON.parse(svc.getCategoryJson('weapons'))).toEqual([W]);

    write(path.join(expansionsDir, 'extra-book.json'), { weapons: [{ ...W, name: 'Reload Gun' }] });
    svc.reloadGameData();
    expect(cacheSize()).toBe(0);
    expect(names(JSON.parse(svc.getCategoryJson('weapons')))).toEqual(['Test Pistol', 'Reload Gun']);
    expect(cacheSize()).toBe(1);
  });
});
