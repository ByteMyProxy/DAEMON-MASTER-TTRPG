// #585: buying a NET Architecture (Core PDF p.218-219). Invented [EXAMPLE] data only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { NetrunningService } from './NetrunningService.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService } from '../inventory/InventoryService.js';
import type { LLMClient } from '../llm/LLMClient.js';
import { readJson, writeJsonAtomic } from '../../utils/json.js';
import { SHOP_ERRORS, type ShopFloor } from '../../../shared/netrunning/architecturePrice.js';
import { SYNTHETIC_CORE, SYN_ICE, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { ArchitectureFile } from '../../../shared/types/netrun.js';
import type { WorldState } from '../../../shared/types/session.js';
import { seesItComing } from './__fixtures__/dive.js';

const V = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
let dir: string;
let db: DatabaseService;
let service: NetrunningService;
let inventory: InventoryService;
let gds: GameDataService;
let id: string;
const complete = vi.fn();
const file = (name: string) => path.join(dir, 'campaigns', id, 'net-architectures', `${name}.json`); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
const start = (over: object = {}) => {
  writeSyntheticCore(path.join(dir, 'expansions'), { programs: SYNTHETIC_CORE.programs as never, ...over });
  gds = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
  gds.init();
  service = new NetrunningService(db, new CampaignManager(db, dir), { complete, parseJSON: JSON.parse, getProvider: () => 'cli' } as unknown as LLMClient, gds, dir);
  inventory = new InventoryService(db, gds);
};
const character = (rowId: string, campaign: string | null) => {
  const now = '2026-01-01T00:00:00.000Z';
  db.getDatabase().prepare('INSERT INTO characters (id, name, role, data, campaign_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(rowId, '[EXAMPLE] V', 'Netrunner', JSON.stringify({ name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4 }), campaign, now, now);
};

beforeEach(async () => {
  complete.mockReset();
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'net-buy-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  start();
  id = (await new CampaignManager(db, dir).create({ name: '[EXAMPLE] Home', tone: 'gritty' })).id;
  character(V, id);
  inventory.adjustBalance(V, 5000, 'start');
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const HOME: ShopFloor[] = [
  { type: 'password', dv: 9 }, { type: 'ice', names: ['Raven', 'Asp'] }, { type: 'file', dv: 5 },
  { type: 'control_node', dv: 5, defense: { name: '[EXAMPLE] Fixed Gun' } },
];
const PRICE = 4 * 70 + 40 + 2 * (SYN_ICE.raven.cost + SYN_ICE.asp.cost) + 20 + 20 + 220;
const buy = (name = 'home', floors: unknown = HOME, total = PRICE) => service.buyArchitecture(id, name, floors, total);
const balance = () => inventory.getBalance(V);

describe('buying a NET Architecture', () => {
  it('charges once and writes the file with catalog stats, own DVs and known Passwords', async () => {
    expect(await buy()).toEqual({ balance: 5000 - PRICE });
    expect(balance()).toBe(5000 - PRICE);
    expect(inventory.getTransactions(V)[0]).toMatchObject({ type: 'purchase', amount: -PRICE, description: 'NET Architecture home' });
    const stored = (await service.loadArchitectureFile(id, 'home'))!;
    expect(stored.owned).toEqual({ character_id: V, price: PRICE, portable: true });
    expect(stored.floors.map((f) => [f.level, f.floor_type, f.dv, f.password_known])).toEqual([
      ['1', 'password', 9, true], ['2', 'black_ice', undefined, undefined], ['3', 'file', 5, undefined], ['4', 'control_node', 5, undefined],
    ]);
    expect(stored.floors[1].ice.map((i) => [i.type, i.rez.max])).toEqual([['raven', SYN_ICE.raven.stats.rez], ['asp', SYN_ICE.asp.stats.rez]]);
    expect(stored.floors[2].files).toEqual(['File']);
    expect(stored.floors[3].defenses).toEqual([expect.objectContaining({ name: '[EXAMPLE] Fixed Gun', kind: 'emplaced', counter_dv: 11 })]);
  });

  it('reads only text of the right length from the names of a file; anything else is left out', async () => {
    await buy();
    const file = path.join(dir, 'campaigns', id, 'net-architectures', 'home.json');
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...stored, meta: { node_name: 7, associated_npc: { a: 1 }, location: 'x'.repeat(300), extra: 1 } }));
    expect((await service.loadArchitectureFile(id, 'home'))!.meta).toEqual({ location: 'x'.repeat(200) });
    fs.writeFileSync(file, JSON.stringify({ ...stored, meta: 'x' }));
    expect(await service.loadArchitectureFile(id, 'home')).not.toHaveProperty('meta');
    fs.writeFileSync(file, JSON.stringify({ ...stored, meta: null }));
    expect(await service.loadArchitectureFile(id, 'home')).not.toHaveProperty('meta');
  });

  it('is on the list as the own one, only for the character that bought it', async () => {
    await buy();
    await service.saveArchitecture(id, 'theirs', [{ level: '1', floor_type: 'empty', ice: [] }]);
    expect((await service.listArchitecturesWithMeta(id)).map((a) => [a.name, a.owned, a.portable]).sort()).toEqual([['home', true, true], ['theirs', undefined, undefined]]);
    db.getDatabase().prepare('UPDATE characters SET campaign_id = NULL WHERE id = ?').run(V);
    character(OTHER, id);
    expect((await service.listArchitecturesWithMeta(id)).find((a) => a.name === 'home')!.owned).toBeUndefined();
  });

  it.each<[string, () => Promise<unknown>, string]>([
    ['too little money', () => { inventory.adjustBalance(V, -4000, 'spent'); return buy(); }, 'Insufficient funds'],
    ['another price than the player saw', () => buy('home', HOME, PRICE - 1), SHOP_ERRORS.PRICE_CHANGED],
    ['a price that has fallen since', () => buy('home', HOME, PRICE + 1), SHOP_ERRORS.PRICE_CHANGED],
    ['a design that is not sold', () => buy('home', [{ type: 'empty' }], 70), SHOP_ERRORS.FLOORS],
    ['a design that cannot be read', () => buy('home', [{ type: 'empty', cost: 0 }], 0), SHOP_ERRORS.DESIGN],
    ['a bad name', () => buy('../home'), 'Architecture name must be'],
    ['a book without prices', () => { start({ 'net-architecture': SYNTHETIC_CORE['net-architecture'].filter((r) => (r as { kind: string }).kind !== 'price-floors') }); return buy(); }, SHOP_ERRORS.NO_PRICES],
    ['no character row', () => { db.getDatabase().prepare('DELETE FROM characters').run(); return buy(); }, SHOP_ERRORS.NO_CHARACTER],
  ])('%s: refused, nothing written', async (_name, act, text) => {
    await expect(act()).rejects.toThrow(text);
    expect(fs.existsSync(file('home'))).toBe(false);
    if (db.getDatabase().prepare('SELECT 1 FROM characters').get()) expect(inventory.getTransactions(V).filter((t) => t.type === 'purchase')).toEqual([]);
  });

  it('a name that is there is refused for free', async () => {
    await service.saveArchitecture(id, 'home', [{ level: '1', floor_type: 'empty', ice: [] }]);
    await expect(buy()).rejects.toThrow(SHOP_ERRORS.NAME_TAKEN);
    expect(balance()).toBe(5000);
    expect((await service.loadArchitecture(id, 'home'))).toHaveLength(1);
  });

  it('two purchases of one name at the same time: one is paid', async () => {
    const done = await Promise.allSettled([buy(), buy()]);
    expect(done.map((d) => d.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(balance()).toBe(5000 - PRICE);
  });

  it('when the file cannot be written the money comes back', async () => {
    fs.mkdirSync(path.dirname(file('home')), { recursive: true });
    fs.chmodSync(path.dirname(file('home')), 0o500);
    await expect(buy()).rejects.toThrow();
    fs.chmodSync(path.dirname(file('home')), 0o700);
    expect(balance()).toBe(5000);
    expect(inventory.getTransactions(V).map((t) => [t.type, t.amount]).slice(0, 2).sort()).toEqual([['adjustment', PRICE], ['purchase', -PRICE]]);
  });

  it('what an older Architecture of that name left in Meatspace is gone after a purchase', async () => {
    await buy();
    await service.setDefense(id, { architecture: 'home', defense: '[EXAMPLE] Fixed Gun', off: true });
    expect((await service.getDefenses(id, true)).filter((d) => d.off)).toHaveLength(1);
    fs.unlinkSync(file('home')); // the file went, not through the app
    inventory.adjustBalance(V, 5000, 'more');
    await buy();
    expect((await service.getDefenses(id, true)).filter((d) => d.off)).toEqual([]);
  });

  it('a refund that fails too is logged, and the first error is the answer', async () => {
    fs.mkdirSync(path.dirname(file('home')), { recursive: true });
    fs.chmodSync(path.dirname(file('home')), 0o500);
    const adjust = InventoryService.prototype.adjustBalance;
    vi.spyOn(InventoryService.prototype, 'adjustBalance').mockImplementation(function (this: InventoryService, ...args) {
      if (args[1] > 0) throw new Error('database gone');
      return adjust.apply(this, args);
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(buy()).rejects.toThrow(/EACCES/);
    fs.chmodSync(path.dirname(file('home')), 0o700);
    expect(log).toHaveBeenCalledWith('[netrunning] refund after a failed purchase not booked');
  });

  it('neither a generated nor an imported Architecture replaces it, and no model is asked; deleting frees the name', async () => {
    await buy();
    await expect(service.generateArchitecture(id, 'basic', 'home')).rejects.toThrow(SHOP_ERRORS.OWNED);
    expect(complete).not.toHaveBeenCalled();
    await expect(service.importArchitecture(id, 'home', [{ type: 'empty' }])).rejects.toThrow(SHOP_ERRORS.OWNED);
    expect(await service.loadArchitecture(id, 'home')).toHaveLength(4);
    await service.deleteArchitecture(id, 'home');
    await service.importArchitecture(id, 'home', [{ type: 'empty' }]);
    expect(balance()).toBe(5000 - PRICE);
  });

  it('notes and a told Password keep it owned; a damaged owner entry is dropped on read', async () => {
    await buy();
    await service.passwordKnown(id, '1', 'home');
    expect((await service.loadArchitectureFile(id, 'home'))!.owned).toBeDefined();
    const raw = await readJson<ArchitectureFile>(file('home'), {} as ArchitectureFile, dir);
    for (const owned of [null, 'x', { character_id: V, price: 'much', portable: true }, { character_id: 1, price: 1, portable: true }]) {
      await writeJsonAtomic(file('home'), { ...raw, owned }, dir);
      expect((await service.loadArchitectureFile(id, 'home'))!.owned).toBeUndefined();
    }
  });
});

describe('a run in it', () => {
  it('the Password is open', async () => {
    await buy();
    db.getDatabase().prepare('DELETE FROM characters').run(); // a campaign without an inventory needs no kit
    await writeJsonAtomic(path.join(dir, 'campaigns', id, 'world-state.json'), { // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
      character: { name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4, stats: { INT: 6, REF: 6, DEX: 6, TECH: 6, COOL: 6, WILL: 6, LUCK: 6, MOVE: 6, BODY: 6, EMP: 6 }, hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, death_save: 6, critical_injuries: [] },
      npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} }, corpo_heat: { level: 0, decay: 0.1, sources: [] },
    } as unknown as WorldState, dir);
    const run = await service.jackIn(id, 'home', undefined, seesItComing());
    expect(run.floors[0].opened).toBe(true);
    expect((await service.moveFloor(id, 'up', seesItComing())).current_floor).toBe(1);
  });
});
