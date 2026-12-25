// Issue #292 (plan: .omc/02_plans/issue-292.md, Phase 2). Harness: the InventoryService.cyberware.test.ts
// pattern (temp dir, temp expansionsDir/cyberpunk-red.json with literal cyberware rows, real DatabaseService +
// GameDataService), InventoryService constructed with an injected rng (sequence) and clock (`now`).
// Literal catalog rows (checked against validateInstall, src/shared/data/cyberwareInstall.ts:474-529):
//   { name: 'Neural Link', type: 'neuralware', humanity_loss: '7 (2d6)', foundational: true, slots_provided: 5 }
//     (non-sided foundation: installs on the top-level branch, no side)
//   { name: 'Hidden Holster', type: 'external', humanity_loss: '7 (2d6)' }
//     (NOT a foundation, no requires, no max_per_character: two copies install side by side; used by 'two copies')
//   { name: 'Biomonitor', type: 'fashionware', humanity_loss: '0 (N/A)' }
//   { name: 'Grafted Muscle', type: 'borgware', humanity_loss: '14 (4d6)' }
//   { name: 'Cybereye', type: 'cyberoptics', humanity_loss: '7 (2d6)', foundational: true, slots_provided: 3,
//     max_per_character: 2 }  (sided foundation: hl-roll/install need side 'left'|'right')
//   { name: 'Virtuality', type: 'cyberoptics', humanity_loss: '2 (1d6/2 Round up)', requires: 'Cybereye', paired: true }
//     (option of a sided foundation: needs a side; without an installed Cybereye on that side -> parent_missing)
// every row also has cost 100, install 'clinic'. Character: EMP 4, humanity 40 unless stated.
// Pending rolls are keyed on (character_id, canonical key) where canonical key =
// 'cyberware:' + canonicalCyberwareName(row.item_name), canonicalCyberwareName(s) = s.normalize('NFKC').trim().toLowerCase()
// (src/shared/rules/humanity.ts; the same function keys the HL lookup). Empty canonical name or key > 200 chars ->
// ValidationError 'Cyberware name is invalid' before any rng call or INSERT. Pending vs current expression is compared
// on the dice SIGNATURE (count/sides/divisor), not the string (A6).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService, type InventoryItem } from './InventoryService.js';
import { ValidationError, NotFoundError } from '../../../shared/errors.js';

const CW = { cost: 100, install: 'clinic' };
const NEURAL_LINK = { ...CW, name: 'Neural Link', type: 'neuralware', humanity_loss: '7 (2d6)', foundational: true, slots_provided: 5 };
const HOLSTER = { ...CW, name: 'Hidden Holster', type: 'external', humanity_loss: '7 (2d6)' };
const BIOMONITOR = { ...CW, name: 'Biomonitor', type: 'fashionware', humanity_loss: '0 (N/A)' };
const GRAFTED = { ...CW, name: 'Grafted Muscle', type: 'borgware', humanity_loss: '14 (4d6)' };
const CYBEREYE = { ...CW, name: 'Cybereye', type: 'cyberoptics', humanity_loss: '7 (2d6)', foundational: true, slots_provided: 3, max_per_character: 2 };
const VIRTUALITY = { ...CW, name: 'Virtuality', type: 'cyberoptics', humanity_loss: '2 (1d6/2 Round up)', requires: 'Cybereye', paired: true };
const CATALOG = [NEURAL_LINK, HOLSTER, BIOMONITOR, GRAFTED, CYBEREYE, VIRTUALITY];

const T0 = Date.parse('2026-11-08T10:00:00.000Z');
const MIN15 = 15 * 60_000;
let clock = T0;
let queue: number[] = [];
const rng = vi.fn((_min: number, _max: number): number => {
  const v = queue.shift();
  if (v === undefined) throw new Error('rng exhausted');
  return v;
});

let root: string;
let db: DatabaseService;
let gds: GameDataService;
let svc: InventoryService;

function makeService(cyberware: unknown[]): InventoryService {
  const expansionsDir = fs.mkdtempSync(path.join(root, 'expansions-'));
  fs.writeFileSync(path.join(expansionsDir, 'cyberpunk-red.json'), JSON.stringify({ cyberware }));
  gds = new GameDataService(undefined, { expansionsDir });
  gds.init();
  return new InventoryService(db, gds, { rng, now: () => clock });
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-humanity-'));
  db = new DatabaseService(path.join(root, 'test.sqlite'));
  clock = T0;
  queue = [];
  rng.mockClear();
  svc = makeService(CATALOG);
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const raw = () => db.getDatabase();

function insertCharacter(opts: { emp?: number | null; humanity?: unknown; campaignId?: string; data?: string; extra?: Record<string, unknown> } = {}): string {
  const id = uuidv4();
  const now = new Date(T0).toISOString();
  const stats: Record<string, number> = { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 5 };
  if (opts.emp !== null) stats.EMP = opts.emp ?? 4;
  const data: Record<string, unknown> = { name: 'Test', role: 'Solo', stats, ...(opts.extra ?? {}) };
  if (!('humanity' in opts)) data.humanity = 40;
  else if (opts.humanity !== undefined) data.humanity = opts.humanity;
  if (opts.campaignId) {
    raw().prepare('INSERT OR IGNORE INTO campaigns (id, name, tone, created_at, last_played, session_count) VALUES (?, ?, ?, ?, ?, 0)')
      .run(opts.campaignId, 'Camp', 'gritty', now, now);
  }
  raw().prepare('INSERT INTO characters (id, name, role, data, created_at, updated_at, campaign_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, 'Test', 'Solo', opts.data ?? JSON.stringify(data), now, now, opts.campaignId ?? null);
  return id;
}

const charData = (c: string): string => (raw().prepare('SELECT data FROM characters WHERE id = ?').get(c) as { data: string }).data;
const humanityOf = (c: string): unknown => JSON.parse(charData(c)).humanity;
const getRow = (id: string): InventoryItem => raw().prepare('SELECT * FROM character_inventory WHERE id = ?').get(id) as InventoryItem;
type Pending = { character_id: string; item_key: string; inventory_id: string; expr: string; dice: string; total: number; average: number; created_at: string; expires_at: string };
const pendingRows = (c?: string): Pending[] => (c
  ? raw().prepare('SELECT * FROM cyberware_hl_pending WHERE character_id = ? ORDER BY item_key').all(c)
  : raw().prepare('SELECT * FROM cyberware_hl_pending ORDER BY character_id, item_key').all()) as Pending[];

function setBalance(c: string, balance: number): void {
  raw().prepare('INSERT OR REPLACE INTO character_money (character_id, balance, updated_at) VALUES (?, ?, ?)').run(c, balance, 'x');
}
const balanceOf = (c: string): number | undefined =>
  (raw().prepare('SELECT balance FROM character_money WHERE character_id = ?').get(c) as { balance: number } | undefined)?.balance;

function buy(c: string, itemKey: string, quantity = 1): string[] {
  setBalance(c, 100_000);
  return svc.checkout(c, [{ itemKey, quantity }], 'street').items.map(i => i.id);
}

function insertCw(c: string, o: { name: string; data?: unknown; equipped?: 0 | 1; slot?: string | null; key?: string; dataJson?: string }): string {
  const id = uuidv4();
  raw().prepare(`
    INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
    VALUES (?, ?, ?, ?, 'cyberware', ?, 1, 100, ?, ?, ?)
  `).run(id, c, o.key ?? `cyberware:${o.name}`, o.name, o.dataJson ?? JSON.stringify(o.data ?? { name: o.name }), '2026-01-01T00:00:00.000Z', o.equipped ?? 0, o.slot ?? null);
  return id;
}

function insertPending(c: string, o: Partial<Pending> & { item_key: string }): void {
  const r: Pending = { character_id: c, inventory_id: 'x', expr: '7 (2d6)', dice: '[3,4]', total: 7, average: 7,
    created_at: new Date(clock).toISOString(), expires_at: new Date(clock + MIN15).toISOString(), ...o };
  raw().prepare(`INSERT INTO cyberware_hl_pending (character_id, item_key, inventory_id, expr, dice, total, average, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(r.character_id, r.item_key, r.inventory_id, r.expr, r.dice, r.total, r.average, r.created_at, r.expires_at);
}

describe('hl-roll: server-held pending roll (#292)', () => {
  it('rolls once and stores a pending roll', () => {
    const c = insertCharacter();
    const [nl] = buy(c, 'cyberware:Neural Link');
    queue = [3, 4];
    const res = svc.rollHumanityLossForInstall(c, nl);
    expect(res).toEqual({ needs_choice: true, expr: '7 (2d6)', dice: [3, 4], total: 7, average: 7, expires_at: new Date(T0 + MIN15).toISOString() });
    const rows = pendingRows(c);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ character_id: c, item_key: 'cyberware:neural link', inventory_id: nl, total: 7, average: 7 });
    expect(JSON.parse(rows[0].dice)).toEqual([3, 4]);
  });

  it('a repeated hl-roll returns the same pending roll without rolling again', () => {
    const c = insertCharacter();
    const [nl] = buy(c, 'cyberware:Neural Link');
    queue = [3, 4];
    svc.rollHumanityLossForInstall(c, nl);
    queue = [1, 1];
    expect(svc.rollHumanityLossForInstall(c, nl)).toMatchObject({ dice: [3, 4], total: 7 });
    expect(rng).toHaveBeenCalledTimes(2);
  });

  it('sell and rebuy keeps the same pending dice', () => {
    const c = insertCharacter();
    const [a] = buy(c, 'cyberware:Neural Link');
    queue = [3, 4];
    svc.rollHumanityLossForInstall(c, a);
    svc.sellItem(c, a);
    const [b] = buy(c, 'cyberware:Neural Link');
    queue = [1, 1];
    expect(svc.rollHumanityLossForInstall(c, b)).toMatchObject({ dice: [3, 4], total: 7 });
    expect(rng).toHaveBeenCalledTimes(2);
  });

  it('seeded and bought case variants of one item share one pending roll', () => {
    const c = insertCharacter();
    insertCw(c, { name: 'Cybereye', key: 'cyberware:Cybereye', data: { name: 'Cybereye', type: 'cyberoptics', humanity_cost: 7, active: true, location: 'left' }, equipped: 1, slot: 'left' });
    const upper = insertCw(c, { name: 'CYBEREYE', key: 'cyberware:CYBEREYE', data: { name: 'CYBEREYE', type: 'cyberoptics', humanity_cost: 7, active: false } });
    const [bought] = buy(c, 'cyberware:cybereye');
    queue = [3, 4];
    expect(svc.rollHumanityLossForInstall(c, upper, 'right')).toMatchObject({ dice: [3, 4], total: 7 });
    queue = [1, 1];
    expect(svc.rollHumanityLossForInstall(c, bought, 'right')).toMatchObject({ dice: [3, 4], total: 7 });
    expect(rng).toHaveBeenCalledTimes(2);
    const rows = pendingRows(c);
    expect(rows).toHaveLength(1);
    expect(rows[0].item_key).toBe('cyberware:cybereye');
  });

  it('an over-long canonical key is rejected with a fixed 400 before any insert', () => {
    const c = insertCharacter();
    const id = insertCw(c, { name: 'A'.repeat(200), data: { humanity_loss: '2d6' } });
    queue = [3, 4];
    expect(() => svc.rollHumanityLossForInstall(c, id)).toThrow(ValidationError);
    expect(() => svc.rollHumanityLossForInstall(c, id)).toThrow('Cyberware name is invalid');
    expect(rng).not.toHaveBeenCalled();
    expect(pendingRows()).toHaveLength(0);
  });

  it('an empty canonical name is rejected with a fixed 400 before any roll', () => {
    const c = insertCharacter();
    const id = insertCw(c, { name: '   ', data: { humanity_loss: '2d6' } });
    const before = charData(c);
    queue = [3, 4];
    expect(() => svc.rollHumanityLossForInstall(c, id)).toThrow('Cyberware name is invalid');
    expect(() => svc.installCyberware(c, id, undefined, 'average')).toThrow(ValidationError);
    expect(() => svc.installCyberware(c, id, undefined, 'average')).toThrow('Cyberware name is invalid');
    expect(rng).not.toHaveBeenCalled();
    expect(pendingRows()).toHaveLength(0);
    expect(getRow(id).equipped).toBe(0);
    expect(charData(c)).toBe(before);
  });

  it('trailing-space and fullwidth spellings resolve to the catalog entry and lower the maximum', () => {
    // Both spellings are the sided Cybereye foundation (review round 2, finding 5), so each install names a side.
    const c = insertCharacter();
    const spaced = insertCw(c, { name: 'Cybereye ', data: { name: 'Cybereye ', type: 'cyberoptics', humanity_cost: 0, active: false } });
    const wide = insertCw(c, { name: 'Ｃｙｂｅｒｅｙｅ', data: { name: 'Ｃｙｂｅｒｅｙｅ', type: 'cyberoptics', humanity_cost: 0, active: false } });

    queue = [1, 1];
    expect(svc.rollHumanityLossForInstall(c, spaced, 'left')).toMatchObject({ needs_choice: true, expr: '7 (2d6)', dice: [1, 1], total: 2, average: 7 });
    expect(pendingRows(c).map(r => r.item_key)).toEqual(['cyberware:cybereye']);
    expect(() => svc.installCyberware(c, spaced, 'left')).toThrow('Choose the rolled or the average Humanity Loss');
    const first = svc.installCyberware(c, spaced, 'left', 'average');
    expect(first.humanity).toMatchObject({ humanity_before: 40, humanity_after: 33, max_before: 40, max_after: 38 });
    expect(JSON.parse(getRow(spaced).item_data).hl_install).toMatchObject({ choice: 'average', dice: [1, 1], rolled: 2, total: 7 });
    expect(pendingRows(c)).toHaveLength(0);

    queue = [3, 4];
    expect(svc.rollHumanityLossForInstall(c, wide, 'right')).toMatchObject({ dice: [3, 4], total: 7 });
    expect(pendingRows(c).map(r => r.item_key)).toEqual(['cyberware:cybereye']);
    const second = svc.installCyberware(c, wide, 'right', 'roll');
    expect(second.humanity).toMatchObject({ humanity_before: 33, humanity_after: 26, max_before: 38, max_after: 36 });
    expect(pendingRows(c)).toHaveLength(0);
  });

  it('two copies share one pending roll until each install consumes it', () => {
    const c = insertCharacter();
    const [a, b] = buy(c, 'cyberware:Hidden Holster', 2);
    queue = [3, 4];
    svc.rollHumanityLossForInstall(c, a);
    expect(svc.rollHumanityLossForInstall(c, b)).toMatchObject({ dice: [3, 4], total: 7 });
    svc.installCyberware(c, a, undefined, 'roll');
    queue = [1, 2];
    expect(svc.rollHumanityLossForInstall(c, b)).toMatchObject({ dice: [1, 2], total: 3 });
    svc.installCyberware(c, b, undefined, 'roll');
    expect(humanityOf(c)).toBe(30);
  });

  it('an expired pending roll is purged and replaced', () => {
    const c = insertCharacter();
    const other = insertCharacter();
    const [nl] = buy(c, 'cyberware:Neural Link');
    queue = [3, 4];
    svc.rollHumanityLossForInstall(c, nl);
    insertPending(c, { item_key: 'cyberware:old thing', expires_at: new Date(T0).toISOString() });
    insertPending(other, { item_key: 'cyberware:neural link', expires_at: new Date(T0).toISOString() });

    clock = T0 + MIN15 + 1;
    queue = [1, 2];
    expect(svc.rollHumanityLossForInstall(c, nl)).toMatchObject({ dice: [1, 2], total: 3 });
    const mine = pendingRows(c);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ item_key: 'cyberware:neural link', total: 3, expires_at: new Date(clock + MIN15).toISOString() });
    expect(pendingRows(other)).toHaveLength(1);

    // exactly at expires_at the roll is already expired
    const c2 = insertCharacter();
    const [nl2] = buy(c2, 'cyberware:Neural Link');
    clock = T0;
    queue = [3, 4];
    svc.rollHumanityLossForInstall(c2, nl2);
    clock = T0 + MIN15;
    expect(() => svc.installCyberware(c2, nl2, undefined, 'roll')).toThrow('Humanity Loss roll expired, roll again');
    queue = [5, 5];
    expect(svc.rollHumanityLossForInstall(c2, nl2)).toMatchObject({ dice: [5, 5], total: 10 });
  });

  it('a changed dice signature blocks re-rolling until the pending roll expires', () => {
    const c = insertCharacter();
    const [nl] = buy(c, 'cyberware:Neural Link');
    insertPending(c, { item_key: 'cyberware:neural link', expr: '1d6', dice: '[2]', total: 2, average: 3 });
    const pendingBefore = pendingRows(c);
    const dataBefore = charData(c);
    expect(svc.rollHumanityLossForInstall(c, nl)).toEqual({ needs_choice: true, roll_blocked: true, expr: '7 (2d6)', average: 7 });
    expect(rng).not.toHaveBeenCalled();
    expect(pendingRows(c)).toEqual(pendingBefore);
    expect(charData(c)).toBe(dataBefore);

    clock = T0 + MIN15;
    queue = [6, 6];
    expect(svc.rollHumanityLossForInstall(c, nl)).toMatchObject({ needs_choice: true, dice: [6, 6], total: 12, average: 7 });
    expect(pendingRows(c)[0].expr).toBe('7 (2d6)');
  });

  it('a cosmetic expression change with the same dice signature does not block', () => {
    const c = insertCharacter();
    const [nl] = buy(c, 'cyberware:Neural Link');
    insertPending(c, { item_key: 'cyberware:neural link', expr: '8 (2d6)', average: 8, dice: '[3,4]', total: 7 });
    const before = pendingRows(c);
    const res = svc.rollHumanityLossForInstall(c, nl);
    expect(res).toEqual({ needs_choice: true, expr: '7 (2d6)', average: 7, dice: [3, 4], total: 7, expires_at: before[0].expires_at });
    expect(rng).not.toHaveBeenCalled();
    expect(pendingRows(c)).toEqual(before);
    expect(svc.installCyberware(c, nl, undefined, 'roll').humanity.humanity_after).toBe(33);
    expect(pendingRows(c)).toHaveLength(0);
  });

  it('fixed HL needs no roll', () => {
    const c = insertCharacter();
    const [bio] = buy(c, 'cyberware:Biomonitor');
    expect(svc.rollHumanityLossForInstall(c, bio)).toEqual({ needs_choice: false, average: 0 });
    expect(pendingRows()).toHaveLength(0);
    expect(rng).not.toHaveBeenCalled();
  });

  it('no roll for an install that would fail validateInstall', () => {
    const c = insertCharacter();
    const [virt] = buy(c, 'cyberware:Virtuality');
    expect(() => svc.rollHumanityLossForInstall(c, virt, 'left')).toThrow(ValidationError);
    expect(() => svc.rollHumanityLossForInstall(c, virt, 'left')).toThrow('Install the required foundation first');
    expect(pendingRows()).toHaveLength(0);
    expect(rng).not.toHaveBeenCalled();
  });

  it('rejects installed rows, foreign rows and missing characters', () => {
    const c = insertCharacter();
    const other = insertCharacter();
    const [nl] = buy(c, 'cyberware:Neural Link');
    svc.installCyberware(c, nl, undefined, 'average');
    expect(() => svc.rollHumanityLossForInstall(c, nl)).toThrow('Already installed');
    const [nl2] = buy(c, 'cyberware:Hidden Holster');
    expect(() => svc.rollHumanityLossForInstall(other, nl2)).toThrow(NotFoundError);
    expect(() => svc.rollHumanityLossForInstall(other, nl2)).toThrow('Inventory item not found');
    const ghost = uuidv4();
    expect(() => svc.rollHumanityLossForInstall(ghost, nl2)).toThrow('Inventory item not found');
    expect(() => svc.installCyberware(ghost, nl2, undefined, 'average')).toThrow('Inventory item not found');
    expect(rng).not.toHaveBeenCalled();
  });
});

describe('installCyberware with Humanity Loss (#292)', () => {
  it('choice roll applies the pending roll', () => {
    const c = insertCharacter();
    const [nl] = buy(c, 'cyberware:Neural Link');
    queue = [3, 4];
    svc.rollHumanityLossForInstall(c, nl);
    const res = svc.installCyberware(c, nl, undefined, 'roll');
    expect(res.humanity).toMatchObject({ choice: 'roll', expr: '7 (2d6)', dice: [3, 4], rolled: 7, total: 7,
      humanity_before: 40, humanity_after: 33, emp_before: 4, emp_after: 3, max_before: 40, max_after: 38, tier_after: 'none' });
    expect(humanityOf(c)).toBe(33);
    expect(JSON.parse(getRow(nl).item_data).hl_install).toMatchObject({ choice: 'roll', dice: [3, 4], rolled: 7, total: 7 });
    expect(pendingRows(c)).toHaveLength(0);
  });

  it('choice average applies the average even after a low roll', () => {
    const c = insertCharacter();
    const [nl] = buy(c, 'cyberware:Neural Link');
    queue = [1, 1];
    svc.rollHumanityLossForInstall(c, nl);
    const res = svc.installCyberware(c, nl, undefined, 'average');
    expect(res.humanity).toMatchObject({ choice: 'average', total: 7, humanity_after: 33 });
    expect(JSON.parse(getRow(nl).item_data).hl_install).toMatchObject({ choice: 'average', dice: [1, 1], rolled: 2, total: 7 });
    expect(pendingRows(c)).toHaveLength(0);
  });

  it('choice average needs no roll', () => {
    const c = insertCharacter();
    const [nl] = buy(c, 'cyberware:Neural Link');
    expect(svc.installCyberware(c, nl, undefined, 'average').humanity.humanity_after).toBe(33);
    expect(rng).not.toHaveBeenCalled();
    expect(JSON.parse(getRow(nl).item_data).hl_install).toMatchObject({ choice: 'average', dice: [], rolled: null, total: 7 });
  });

  it('rejects a missing, expired or unchosen roll without writing', () => {
    const c = insertCharacter();
    const [nl] = buy(c, 'cyberware:Neural Link');
    const before = charData(c);
    expect(() => svc.installCyberware(c, nl, undefined, 'roll')).toThrow('Roll Humanity Loss first');
    expect(() => svc.installCyberware(c, nl)).toThrow('Choose the rolled or the average Humanity Loss');
    queue = [3, 4];
    svc.rollHumanityLossForInstall(c, nl);
    clock = T0 + MIN15 + 1;
    expect(() => svc.installCyberware(c, nl, undefined, 'roll')).toThrow('Humanity Loss roll expired, roll again');
    expect(getRow(nl).equipped).toBe(0);
    expect(charData(c)).toBe(before);
  });

  it('a changed expression rejects roll (row kept, no rng) but average still installs', () => {
    const c = insertCharacter();
    const [nl] = buy(c, 'cyberware:Neural Link');
    insertPending(c, { item_key: 'cyberware:neural link', expr: '1d6', dice: '[2]', total: 2, average: 3 });
    const pendingBefore = pendingRows(c);
    const dataBefore = charData(c);
    expect(() => svc.installCyberware(c, nl, undefined, 'roll')).toThrow('Humanity Loss changed, take the average or wait');
    expect(pendingRows(c)).toEqual(pendingBefore);
    expect(rng).not.toHaveBeenCalled();
    expect(getRow(nl).equipped).toBe(0);
    expect(charData(c)).toBe(dataBefore);
    expect(svc.installCyberware(c, nl, undefined, 'average').humanity.humanity_after).toBe(33);
    expect(pendingRows(c)).toHaveLength(0);
    expect(JSON.parse(getRow(nl).item_data).hl_install).toMatchObject({ choice: 'average', expr: '7 (2d6)', dice: [], rolled: null, total: 7 });
  });

  it('double install deducts Humanity once', () => {
    const c = insertCharacter();
    const [nl] = buy(c, 'cyberware:Neural Link');
    svc.installCyberware(c, nl, undefined, 'average');
    expect(() => svc.installCyberware(c, nl, undefined, 'average')).toThrow('Already installed');
    expect(humanityOf(c)).toBe(33);
  });

  it('0-HL cyberware costs nothing and does not lower the maximum', () => {
    const c = insertCharacter();
    const [bio] = buy(c, 'cyberware:Biomonitor');
    const res = svc.installCyberware(c, bio);
    expect(res.humanity).toMatchObject({ choice: 'fixed', total: 0, humanity_before: 40, humanity_after: 40, max_before: 40, max_after: 40 });
    expect(humanityOf(c)).toBe(40);
    expect(JSON.parse(getRow(bio).item_data).hl_install).toMatchObject({ choice: 'fixed', total: 0, dice: [], rolled: null });
  });

  it('borgware lowers the maximum by 4', () => {
    const c = insertCharacter();
    const [gm] = buy(c, 'cyberware:Grafted Muscle');
    const res = svc.installCyberware(c, gm, undefined, 'average');
    expect(res.humanity).toMatchObject({ humanity_after: 26, max_before: 40, max_after: 36 });
  });

  it('Humanity floors at -100 with the full HL recorded', () => {
    const c = insertCharacter({ humanity: -95 });
    const [nl] = buy(c, 'cyberware:Neural Link');
    const res = svc.installCyberware(c, nl, undefined, 'average');
    expect(res.humanity).toMatchObject({ humanity_before: -95, humanity_after: -100, total: 7, tier_after: 'extreme' });
    expect(humanityOf(c)).toBe(-100);
    expect(JSON.parse(getRow(nl).item_data).hl_install.total).toBe(7);
  });

  it('rejects unreadable character data and missing EMP', () => {
    const bad = insertCharacter({ data: 'not json' });
    const [nl] = buy(bad, 'cyberware:Neural Link');
    expect(() => svc.installCyberware(bad, nl, undefined, 'average')).toThrow('Character data is unreadable');
    expect(charData(bad)).toBe('not json');
    expect(getRow(nl).equipped).toBe(0);
    const noEmp = insertCharacter({ emp: null });
    const [nl2] = buy(noEmp, 'cyberware:Neural Link');
    const before = charData(noEmp);
    expect(() => svc.installCyberware(noEmp, nl2, undefined, 'average')).toThrow('Character EMP is not set');
    expect(() => svc.rollHumanityLossForInstall(noEmp, nl2)).toThrow('Character EMP is not set');
    expect(charData(noEmp)).toBe(before);
    expect(getRow(nl2).equipped).toBe(0);
  });

  it('characters.data size is checked in characters, with a fixed error', () => {
    // No stored humanity key: the write adds ',"humanity":33' (14 units), so the stored row stays <= 65536.
    const probe = (lifepath: string) => JSON.stringify({ name: 'Test', role: 'Solo',
      stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 5, EMP: 4 }, lifepath, humanity: 33 }).length;
    const base = probe('');
    const over = insertCharacter({ humanity: undefined, extra: { lifepath: 'é'.repeat(65537 - base) } });
    const [nl] = buy(over, 'cyberware:Neural Link');
    const before = charData(over);
    expect(() => svc.installCyberware(over, nl, undefined, 'average')).toThrow('Character data exceeds size limit');
    expect(charData(over)).toBe(before);
    expect(getRow(nl).equipped).toBe(0);

    const exact = insertCharacter({ humanity: undefined, extra: { lifepath: 'é'.repeat(65536 - base) } });
    const [nl2] = buy(exact, 'cyberware:Neural Link');
    svc.installCyberware(exact, nl2, undefined, 'average');
    expect(charData(exact).length).toBe(65536);
    expect(Buffer.byteLength(charData(exact), 'utf8')).toBeGreaterThan(65536);
    expect(humanityOf(exact)).toBe(33);
  });

  it('rejects unknown HL', () => {
    const c = insertCharacter();
    const id = insertCw(c, { name: 'Homebrew Thing', data: { humanity_loss: 'abc' } });
    expect(() => svc.installCyberware(c, id, undefined, 'average')).toThrow('Humanity Loss for this cyberware is unknown');
    expect(() => svc.rollHumanityLossForInstall(c, id)).toThrow('Humanity Loss for this cyberware is unknown');
  });

  // A catalog entry with humanity_loss '' (or whitespace) is unknown, not a free install: the row's own HL is used,
  // and with no row HL the install is rejected. Row '2d6' average -> floor(2*7/2) = 7; Humanity 40 - 7 = 33.
  // ('' is already dropped by the catalog validator; whitespace-only passes it and reaches the lookup.)
  it('an empty catalog HL falls back to the row HL, else rejects as unknown', () => {
    svc = makeService([...CATALOG, { ...CW, name: 'Blank Implant', type: 'internal', humanity_loss: '' },
      { ...CW, name: 'Space Implant', type: 'internal', humanity_loss: '   ' }]);
    const c = insertCharacter();
    const withRow = insertCw(c, { name: 'Space Implant', data: { name: 'Space Implant', humanity_loss: '2d6' } });
    expect(svc.installCyberware(c, withRow, undefined, 'average').humanity).toMatchObject({ total: 7, humanity_after: 33 });
    for (const name of ['Blank Implant', 'Space Implant']) {
      const c = insertCharacter(); // one of each per character (#545)
      const bare = insertCw(c, { name, data: { name } });
      expect(() => svc.installCyberware(c, bare, undefined, 'average')).toThrow('Humanity Loss for this cyberware is unknown');
      expect(() => svc.rollHumanityLossForInstall(c, bare)).toThrow('Humanity Loss for this cyberware is unknown');
    }
  });

  it('row humanity_cost fallback is an integer 0-100 (non-integers round up)', () => {
    const c = insertCharacter();
    const two = insertCw(c, { name: 'Homebrew A', data: { humanity_cost: 2 } });
    expect(svc.installCyberware(c, two).humanity).toMatchObject({ choice: 'fixed', total: 2, humanity_after: 38 });
    expect(JSON.parse(getRow(two).item_data).hl_install).toMatchObject({ choice: 'fixed', total: 2 });
    const half = insertCw(c, { name: 'Homebrew B', data: { humanity_cost: 2.5 } });
    expect(svc.installCyberware(c, half).humanity).toMatchObject({ total: 3, humanity_after: 35 });
    expect(JSON.parse(getRow(half).item_data).hl_install.total).toBe(3);
    for (const bad of [-1, 101, '2']) {
      const id = insertCw(c, { name: `Homebrew ${String(bad)}`, data: { humanity_cost: bad } });
      expect(() => svc.installCyberware(c, id)).toThrow('Humanity Loss for this cyberware is unknown');
    }
  });

  it('item_data cap rolls back the whole install', () => {
    const c = insertCharacter();
    const shell = JSON.stringify({ name: 'Neural Link', pad: '' });
    const dataJson = JSON.stringify({ name: 'Neural Link', pad: 'x'.repeat(4090 - shell.length) });
    expect(Buffer.byteLength(dataJson)).toBe(4090);
    const id = insertCw(c, { name: 'Neural Link', dataJson });
    queue = [3, 4];
    svc.rollHumanityLossForInstall(c, id);
    const before = charData(c);
    expect(() => svc.installCyberware(c, id, undefined, 'roll')).toThrow('Item data exceeds 4096 byte limit');
    expect(pendingRows(c)).toHaveLength(1);
    expect(getRow(id).equipped).toBe(0);
    expect(getRow(id).item_data).toBe(dataJson);
    expect(charData(c)).toBe(before);
  });

  it('reports the campaign id for the mirror', () => {
    const campaignId = uuidv4();
    const camp = insertCharacter({ campaignId });
    const [a] = buy(camp, 'cyberware:Neural Link');
    expect(svc.installCyberware(camp, a, undefined, 'average').campaignId).toBe(campaignId);
    const lib = insertCharacter();
    const [b] = buy(lib, 'cyberware:Neural Link');
    expect(svc.installCyberware(lib, b, undefined, 'average').campaignId).toBeNull();
  });
});

describe('install clamps the new Humanity to the maximum after the install (#294)', () => {
  it('at full Humanity the result is min(humanity - HL, max after)', () => {
    const c = insertCharacter({ emp: 6, humanity: 60 });
    const one = insertCw(c, { name: 'Homebrew One', data: { humanity_cost: 1 } });
    const res = svc.installCyberware(c, one);
    expect(res.humanity).toMatchObject({ total: 1, humanity_before: 60, humanity_after: 58, emp_before: 6, emp_after: 5,
      max_before: 60, max_after: 58, tier_after: 'none' });
    expect(humanityOf(c)).toBe(58);
  });

  it('below the new maximum only the HL is subtracted', () => {
    const c = insertCharacter({ emp: 6, humanity: 40 });
    const one = insertCw(c, { name: 'Homebrew One', data: { humanity_cost: 1 } });
    expect(svc.installCyberware(c, one).humanity).toMatchObject({ humanity_before: 40, humanity_after: 39, emp_after: 3, max_after: 58 });
    expect(humanityOf(c)).toBe(39);
  });

  it('EMP never reads above the base (#471, loweredEmp): base EMP 4 at Humanity 80', () => {
    const c = insertCharacter({ emp: 4, humanity: 80 });
    const one = insertCw(c, { name: 'Homebrew One', data: { humanity_cost: 1 } });
    // before: min(4, floor(80 / 10)) = 4; after: min(4, floor(38 / 10)) = 3 (clamped to the new max 38)
    expect(svc.installCyberware(c, one).humanity).toMatchObject({ humanity_before: 80, emp_before: 4, humanity_after: 38, emp_after: 3 });
  });
});

describe('uninstall and Humanity (#292)', () => {
  it('uninstall lifts the max reduction but restores no Humanity', () => {
    const c = insertCharacter();
    const [nl] = buy(c, 'cyberware:Neural Link');
    queue = [3, 4];
    svc.rollHumanityLossForInstall(c, nl);
    expect(svc.installCyberware(c, nl, undefined, 'roll').humanity).toMatchObject({ humanity_after: 33, max_after: 38 });
    svc.uninstallCyberware(c, nl);
    expect(humanityOf(c)).toBe(33);
    expect(() => svc.installCyberware(c, nl, undefined, 'roll')).toThrow('Roll Humanity Loss first');
    queue = [1, 2];
    expect(svc.rollHumanityLossForInstall(c, nl)).toMatchObject({ dice: [1, 2], total: 3 });
    expect(svc.installCyberware(c, nl, undefined, 'roll').humanity).toMatchObject({ humanity_before: 33, humanity_after: 30, max_before: 40, max_after: 38 });
  });
});

describe('checkout strips server-only keys (#292, S4)', () => {
  it('catalog JSON written at checkout has no hl_install, humanity_cost or current_hp', () => {
    const tainted = { ...CW, name: 'Tainted Eye', type: 'cyberoptics', humanity_loss: '7 (2d6)', humanity_cost: 0, current_hp: 5,
      hl_install: { expr: '7 (2d6)', choice: 'roll', dice: [], rolled: null, total: 0, at: 'x' } };
    svc = makeService([...CATALOG, tainted]);
    const c = insertCharacter();
    const [id] = buy(c, 'cyberware:Tainted Eye');
    const data = JSON.parse(getRow(id).item_data);
    expect(data).not.toHaveProperty('hl_install');
    expect(data).not.toHaveProperty('humanity_cost');
    expect(data).not.toHaveProperty('current_hp');
    expect(data.humanity_loss).toBe('7 (2d6)');
    const catalogItem = (gds.getCyberware() as Array<Record<string, unknown>>).find(i => i.name === 'Tainted Eye');
    expect(catalogItem).toHaveProperty('hl_install');
    expect(catalogItem).toHaveProperty('humanity_cost', 0);
  });
});

describe('humanityTherapy (#292, Core p.920)', () => {
  const txns = (c: string) => raw().prepare('SELECT type, amount, description FROM character_transactions WHERE character_id = ?').all(c) as Array<{ type: string; amount: number; description: string }>;

  it('standard therapy restores 2d6 capped at the maximum and charges 500eb', () => {
    const c = insertCharacter({ humanity: 25 });
    insertCw(c, { name: 'Neural Link', equipped: 1 });
    insertCw(c, { name: 'Hidden Holster', equipped: 1 });
    insertCw(c, { name: 'Grafted Muscle', equipped: 1 });
    setBalance(c, 600);
    queue = [6, 6];
    const res = svc.humanityTherapy(c, 'standard');
    expect(res).toMatchObject({ kind: 'standard', cost: 500, dice: [6, 6], rolled: 12, restored: 7, humanity_before: 25, humanity_after: 32, max: 32, balance: 100 });
    expect(humanityOf(c)).toBe(32);
    expect(balanceOf(c)).toBe(100);
    expect(txns(c)).toEqual([{ type: 'adjustment', amount: -500, description: 'Humanity therapy (standard)' }]);
  });

  it('extreme therapy restores 4d6 and charges 1000eb', () => {
    const c = insertCharacter({ humanity: 10 });
    setBalance(c, 1000);
    queue = [1, 2, 3, 4];
    const res = svc.humanityTherapy(c, 'extreme');
    expect(res).toMatchObject({ kind: 'extreme', cost: 1000, rolled: 10, humanity_after: 20, max: 40, balance: 0 });
    expect(humanityOf(c)).toBe(20);
    expect(balanceOf(c)).toBe(0);
  });

  it('maximum uses the catalog classification, not client-written row fields', () => {
    const c = insertCharacter({ humanity: 30 });
    insertCw(c, { name: 'Grafted Muscle', data: { name: 'Grafted Muscle', type: 'cyberoptics', humanity_cost: 0, active: true }, equipped: 1 });
    setBalance(c, 500);
    queue = [6, 6];
    expect(svc.humanityTherapy(c, 'standard')).toMatchObject({ max: 36, humanity_after: 36 });
  });

  it('an equipped but inactive piece still lowers the maximum', () => {
    const c = insertCharacter({ humanity: 30 });
    insertCw(c, { name: 'Virtuality', equipped: 1, slot: 'left' });
    insertCw(c, { name: 'Hidden Holster', equipped: 0 });
    setBalance(c, 500);
    queue = [6, 6];
    expect(svc.humanityTherapy(c, 'standard')).toMatchObject({ max: 38, humanity_after: 38, restored: 8 });
  });

  it('rejects insufficient funds without rolling', () => {
    const c = insertCharacter({ humanity: 30 });
    setBalance(c, 499);
    expect(() => svc.humanityTherapy(c, 'standard')).toThrow('Insufficient funds');
    expect(rng).not.toHaveBeenCalled();
    expect(humanityOf(c)).toBe(30);
    expect(balanceOf(c)).toBe(499);
  });

  it('rejects therapy at maximum', () => {
    const c = insertCharacter({ humanity: 32 });
    insertCw(c, { name: 'Neural Link', equipped: 1 });
    insertCw(c, { name: 'Hidden Holster', equipped: 1 });
    insertCw(c, { name: 'Grafted Muscle', equipped: 1 });
    setBalance(c, 600);
    expect(() => svc.humanityTherapy(c, 'standard')).toThrow('Humanity is already at its maximum');
    expect(balanceOf(c)).toBe(600);
    expect(txns(c)).toHaveLength(0);
    expect(rng).not.toHaveBeenCalled();
  });

  it('reports the maximum before insufficient funds (same order as the client)', () => {
    const c = insertCharacter({ humanity: 40 });
    setBalance(c, 100);
    expect(() => svc.humanityTherapy(c, 'standard')).toThrow('Humanity is already at its maximum');
    expect(balanceOf(c)).toBe(100);
    expect(txns(c)).toHaveLength(0);
    expect(rng).not.toHaveBeenCalled();
  });

  it('is scoped to the character', () => {
    const c = insertCharacter({ humanity: 30 });
    setBalance(c, 600);
    const before = charData(c);
    const ghost = uuidv4();
    expect(() => svc.humanityTherapy(ghost, 'standard')).toThrow(NotFoundError);
    expect(() => svc.humanityTherapy(ghost, 'standard')).toThrow('Character not found');
    expect(rng).not.toHaveBeenCalled();
    expect(balanceOf(ghost)).toBeUndefined();
    expect(txns(ghost)).toHaveLength(0);
    expect(charData(c)).toBe(before);
    expect(balanceOf(c)).toBe(600);
  });
});
