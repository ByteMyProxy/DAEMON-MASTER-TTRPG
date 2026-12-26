// Issue #288 (plan: .omc/02_plans/issue-288.md, Phase 2). Harness: the InventoryService.shield.test.ts pattern
// (temp dir, temp expansionsDir/cyberpunk-red.json with literal cyberware rows, real DatabaseService +
// GameDataService + InventoryService; rows bought via checkout so they are market-shaped).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService, type InventoryItem } from './InventoryService.js';
import { ValidationError, NotFoundError } from '../../../shared/errors.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';
import { installAverage } from './__fixtures__/installAverage.js';

const CW_BASE = { type: 'cyberoptics', humanity_loss: '2d6', cost: 100, install: 'clinic' };
const CYBEREYE = { ...CW_BASE, name: 'Cybereye', foundational: true, slots_provided: 3, max_per_character: 2 };
const VIRTUALITY = { ...CW_BASE, name: 'Virtuality', requires: 'Cybereye', paired: true };
const TELEOPTICS = { ...CW_BASE, name: 'TeleOptics', requires: 'Cybereye' };
const NEURAL_LINK = { ...CW_BASE, type: 'neuralware', name: 'Neural Link', foundational: true, slots_provided: 5 };

let root: string;
let db: DatabaseService;
let svc: InventoryService;

function makeService(cyberware: unknown[]): InventoryService {
  const expansionsDir = fs.mkdtempSync(path.join(root, 'expansions-'));
  fs.writeFileSync(path.join(expansionsDir, 'cyberpunk-red.json'), JSON.stringify({ cyberware }));
  const gds = new GameDataService(undefined, { expansionsDir });
  gds.init();
  return new InventoryService(db, gds);
}

const makeChar = (overrides: Partial<CyberpunkCharacter> = {}): CyberpunkCharacter => ({
  name: 'Test',
  role: 'Solo',
  stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 5, EMP: 5 },
  hp: { current: 25, max: 25 },
  skills: [], cyberware: [], gear: [], weapons: [],
  ...overrides,
});

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-cyberware-'));
  db = new DatabaseService(path.join(root, 'test.sqlite'));
  svc = makeService([CYBEREYE, VIRTUALITY, TELEOPTICS, NEURAL_LINK]);
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function insertCharacter(): string {
  const id = uuidv4();
  const now = new Date().toISOString();
  db.getDatabase().prepare(
    'INSERT INTO characters (id, name, role, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, 'Test', 'Solo', JSON.stringify(makeChar()), now, now);
  return id;
}

function buy(service: InventoryService, c: string, itemKey: string, quantity: number): string[] {
  if (service.getBalance(c) < 10000) service.adjustBalance(c, 10000, 'test funds');
  return service.checkout(c, [{ itemKey, quantity }], 'street').items.map(i => i.id);
}

function insertCw(characterId: string, id: string, name: string, equipped: 0 | 1, slot: string | null): void {
  db.getDatabase().prepare(`
    INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
    VALUES (?, ?, ?, ?, 'cyberware', ?, 1, 100, ?, ?, ?)
  `).run(id, characterId, `cyberware:${name}`, name, JSON.stringify({ name }), '2026-01-01T00:00:00.000Z', equipped, slot);
}

function getRow(id: string): InventoryItem {
  return db.getDatabase().prepare('SELECT * FROM character_inventory WHERE id = ?').get(id) as InventoryItem;
}

describe('InventoryService cyberware install (#288)', () => {
  it('regression: Virtuality cannot be installed without a Cybereye', () => {
    const c = insertCharacter();
    const [virt] = buy(svc, c, 'cyberware:Virtuality', 1);
    expect(() => installAverage(svc, c, virt, 'left')).toThrow(ValidationError);
    expect(() => installAverage(svc, c, virt, 'left')).toThrow('Install the required foundation first');
    expect(getRow(virt).equipped).toBe(0);
    expect(getRow(virt).slot).toBeNull();
  });

  it('installs Cybereye left then Virtuality pair into both eyes', () => {
    const c = insertCharacter();
    const [eyeA, eyeB] = buy(svc, c, 'cyberware:Cybereye', 2);
    const [virtA, virtB] = buy(svc, c, 'cyberware:Virtuality', 2);
    expect(installAverage(svc, c, eyeA, 'left').installed.slot).toBe('left');
    installAverage(svc, c, eyeB, 'right');
    installAverage(svc, c, virtA, 'left');
    installAverage(svc, c, virtB, 'right');
    const rows = svc.getInventory(c);
    const eyes = rows.filter(r => r.item_name === 'Cybereye');
    const virts = rows.filter(r => r.item_name === 'Virtuality');
    expect(eyes.map(r => r.equipped)).toEqual([1, 1]);
    expect(eyes.map(r => r.slot).sort()).toEqual(['left', 'right']);
    expect(virts.map(r => r.equipped)).toEqual([1, 1]);
    expect(virts.map(r => r.slot).sort()).toEqual(['left', 'right']);
  });

  it('installing an already-installed row is rejected', () => {
    const c = insertCharacter();
    const [eye] = buy(svc, c, 'cyberware:Cybereye', 1);
    installAverage(svc, c, eye, 'left');
    expect(() => installAverage(svc, c, eye, 'right')).toThrow(ValidationError);
    expect(() => installAverage(svc, c, eye, 'right')).toThrow('Already installed');
    expect(getRow(eye).slot).toBe('left');
  });

  it('catalog rules are matched case-insensitively from getCyberware()', () => {
    const upper = makeService([{ ...CYBEREYE, name: 'CYBEREYE' }, { ...VIRTUALITY, requires: 'cybereye' }]);
    const c = insertCharacter();
    const [eyeA, eyeB] = buy(upper, c, 'cyberware:CYBEREYE', 2);
    const [virt] = buy(upper, c, 'cyberware:Virtuality', 1);
    expect(getRow(eyeA).item_name).toBe('CYBEREYE');
    installAverage(upper, c, eyeA, 'left');
    installAverage(upper, c, eyeB, 'right');
    expect(installAverage(upper, c, virt, 'left').installed.slot).toBe('left');
  });

  it('PATCH-style setEquipped on a cyberware row is rejected', () => {
    const c = insertCharacter();
    const [eye] = buy(svc, c, 'cyberware:Cybereye', 1);
    expect(() => svc.setEquipped(c, eye, true, 'left')).toThrow(ValidationError);
    expect(() => svc.setEquipped(c, eye, true, 'left')).toThrow('Install cyberware from the Cyberware tab');
    expect(() => svc.setEquipped(c, eye, false)).toThrow('Install cyberware from the Cyberware tab');
    expect(getRow(eye).equipped).toBe(0);
  });

  it('uninstalling a Cybereye cascades its options and leaves the paired partner installed', () => {
    const c = insertCharacter();
    const [eyeL, eyeR] = buy(svc, c, 'cyberware:Cybereye', 2);
    const [virtL, virtR] = buy(svc, c, 'cyberware:Virtuality', 2);
    const [teleL] = buy(svc, c, 'cyberware:TeleOptics', 1);
    installAverage(svc, c, eyeL, 'left');
    installAverage(svc, c, eyeR, 'right');
    installAverage(svc, c, virtL, 'left');
    installAverage(svc, c, virtR, 'right');
    installAverage(svc, c, teleL, 'left');
    const res = svc.uninstallCyberware(c, eyeL);
    expect(res.uninstalled).toHaveLength(3);
    expect(res.uninstalled[0].id).toBe(eyeL);
    expect(res.uninstalled.map(r => r.id).sort()).toEqual([eyeL, virtL, teleL].sort());
    for (const id of [eyeL, virtL, teleL]) {
      expect(getRow(id).equipped).toBe(0);
      expect(getRow(id).slot).toBeNull();
    }
    expect(getRow(virtR).equipped).toBe(1);
    expect(getRow(virtR).slot).toBe('right');
  });

  it('uninstall cascade binds ids as parameters: a quote in a row id uninstalls only the intended rows', () => {
    const c = insertCharacter();
    const other = insertCharacter();
    const eyeL = "eye'L";
    const teleL = "tele') OR ('1'='1";
    insertCw(c, eyeL, 'Cybereye', 1, 'left');
    insertCw(c, teleL, 'TeleOptics', 1, 'left');
    insertCw(c, 'eye-R', 'Cybereye', 1, 'right');
    insertCw(c, 'tele-R', 'TeleOptics', 1, 'right');
    insertCw(other, 'other-eye', 'Cybereye', 1, 'left');
    let res: { uninstalled: InventoryItem[] } | undefined;
    expect(() => { res = svc.uninstallCyberware(c, eyeL); }).not.toThrow();
    expect(res!.uninstalled.map(r => r.id)).toEqual([eyeL, teleL]);
    expect(getRow('eye-R')).toMatchObject({ equipped: 1, slot: 'right' });
    expect(getRow('tele-R')).toMatchObject({ equipped: 1, slot: 'right' });
    expect(getRow('other-eye')).toMatchObject({ equipped: 1, slot: 'left' });
    expect(getRow(eyeL)).toMatchObject({ equipped: 0, slot: null });
    expect(getRow(teleL)).toMatchObject({ equipped: 0, slot: null });
  });

  it('selling an installed cyberware row is rejected', () => {
    const c = insertCharacter();
    const [eyeA, eyeB] = buy(svc, c, 'cyberware:Cybereye', 2);
    installAverage(svc, c, eyeA, 'left');
    const before = svc.getBalance(c);
    expect(() => svc.sellItem(c, eyeA)).toThrow(ValidationError);
    expect(() => svc.sellItem(c, eyeA)).toThrow('Uninstall cyberware before selling');
    expect(svc.getBalance(c)).toBe(before);
    expect(getRow(eyeA)).toBeDefined();
    svc.sellItem(c, eyeB);
    expect(getRow(eyeB)).toBeUndefined();
  });

  it('another character cannot install or uninstall the row', () => {
    const c = insertCharacter();
    const other = insertCharacter();
    const [eye] = buy(svc, c, 'cyberware:Cybereye', 1);
    expect(() => installAverage(svc, other, eye, 'left')).toThrow(NotFoundError);
    installAverage(svc, c, eye, 'left');
    expect(() => svc.uninstallCyberware(other, eye)).toThrow(NotFoundError);
    expect(getRow(eye)).toMatchObject({ equipped: 1, slot: 'left' });
  });

  it('seedFromCreation writes equipped/slot for wizard cyberware', () => {
    const c = insertCharacter();
    svc.seedFromCreation(c, makeChar({
      cyberware: [
        { name: 'Cybereye', type: 'cyberoptics', humanity_cost: 7, active: true, location: 'left' },
        { name: 'Virtuality', type: 'cyberoptics', humanity_cost: 3, active: true, installed_in: 'Cybereye:left' },
        { name: 'Cybereye', type: 'cyberoptics', humanity_cost: 7, active: true, location: 'right' },
        { name: 'Virtuality', type: 'cyberoptics', humanity_cost: 3, active: true, installed_in: 'Cybereye:right' },
        { name: 'TeleOptics', type: 'cyberoptics', humanity_cost: 3, active: false, installed_in: 'Cybereye:left' },
      ],
    }));
    const rows = svc.getInventory(c);
    const byName = (n: string) => rows.find(r => r.item_name === n && r.slot !== 'right')!;
    expect(byName('Cybereye')).toMatchObject({ equipped: 1, slot: 'left' });
    expect(byName('Virtuality')).toMatchObject({ equipped: 1, slot: 'left' });
    expect(byName('TeleOptics')).toMatchObject({ equipped: 0, slot: null });
  });

  it('seedFromCreation does not install a piece without its foundation or its partner (#559)', () => {
    const c = insertCharacter();
    svc.seedFromCreation(c, makeChar({
      cyberware: [
        { name: 'Cybereye', type: 'cyberoptics', humanity_cost: 7, active: true, location: 'left' },
        { name: 'Virtuality', type: 'cyberoptics', humanity_cost: 3, active: true, installed_in: 'Cybereye:left' },
        { name: 'TeleOptics', type: 'cyberoptics', humanity_cost: 3, active: true, installed_in: 'Cybereye:right' },
      ],
    }));
    expect(svc.getInventory(c).filter(r => r.item_category === 'cyberware').map(r => [r.item_name, r.equipped, r.slot]).sort())
      .toEqual([['Cybereye', 1, 'left'], ['TeleOptics', 0, null], ['Virtuality', 0, null]]);
  });
});
