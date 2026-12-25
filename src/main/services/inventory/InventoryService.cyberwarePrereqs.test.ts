// Issue #477 Phase 3 (plan: .omc/02_plans/resolved/issue-477.md). Install with a host, STAT minimums read from
// characters.data.stats, `installed_in` writes and the error order. Real SQLite + GameDataService over literal
// [EXAMPLE] cyberware rows (structural names Cyberarm, Cyberleg, Neural Link only) in this file's DATA_DIR.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService, readCharacterStats, type InventoryItem } from './InventoryService.js';
import { getDataDir } from '../../utils/dataDir.js';
import { ValidationError } from '../../../shared/errors.js';

const CW = { humanity_loss: '2d6', cost: 100, install: 'clinic' };
const CYBERARM = { ...CW, type: 'cyberlimbs', name: 'Cyberarm', foundational: true, slots_provided: 4 };
const CYBERLEG = { ...CW, type: 'cyberlimbs', name: 'Cyberleg', foundational: true, slots_provided: 3 };
const NEURAL_LINK = { ...CW, type: 'neuralware', name: 'Neural Link', foundational: true, slots_provided: 5 };
const SKIN = { ...CW, name: '[EXAMPLE] Chrome Skin', type: 'cyberlimbs', requires: 'Cyberarm or Cyberleg', limb_type: 'covering', slot_cost: 0 };
const KIT = { ...CW, name: '[EXAMPLE] Muscle Graft Kit', type: 'borgware', description: 'Multiple installations stack.' };
const FRAME = { ...CW, name: '[EXAMPLE] Frame Omega', type: 'borgware', requires: 'BODY 8 and 2 [EXAMPLE] Muscle Graft Kits' };
const SPURS = { ...CW, name: '[EXAMPLE] Knuckle Spurs', type: 'cyberlimbs', meat_limb: true, limb_type: 'arm', slot_cost: 2 };
const BLADE = { ...CW, name: '[EXAMPLE] Palm Blade', type: 'cyberlimbs', meat_limb: true, limb_type: 'arm', slot_cost: 1 };
const CATALOG = [CYBERARM, CYBERLEG, NEURAL_LINK, SKIN, KIT, FRAME, SPURS, BLADE];

const FULL_STATS = { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 5, EMP: 5 };

let root: string;
let db: DatabaseService;
let gds: GameDataService;
let svc: InventoryService;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(getDataDir(), 'inv-cw-prereqs-'));
  const expansionsDir = path.join(root, 'expansions');
  fs.mkdirSync(expansionsDir);
  fs.writeFileSync(path.join(expansionsDir, 'cyberpunk-red.json'), JSON.stringify({ cyberware: CATALOG }));
  db = new DatabaseService(path.join(root, 'test.sqlite'));
  gds = new GameDataService(undefined, { expansionsDir });
  gds.init();
  svc = new InventoryService(db, gds);
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const raw = () => db.getDatabase();

function insertCharacter(stats: Record<string, unknown> = FULL_STATS): string {
  const id = uuidv4();
  const now = new Date().toISOString();
  raw().prepare('INSERT INTO characters (id, name, role, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, 'Test', 'Solo', JSON.stringify({ name: 'Test', role: 'Solo', stats }), now, now);
  return id;
}

function buy(c: string, name: string, quantity = 1): string[] {
  if (svc.getBalance(c) < 10000) svc.adjustBalance(c, 10000, 'test funds');
  return svc.checkout(c, [{ itemKey: `cyberware:${name}`, quantity }], 'street').items.map(i => i.id);
}

function insertCw(c: string, name: string, itemData: Record<string, unknown>, equipped: 0 | 1 = 0, slot: string | null = null): string {
  const id = uuidv4();
  raw().prepare(`
    INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
    VALUES (?, ?, ?, ?, 'cyberware', ?, 1, 100, ?, ?, ?)
  `).run(id, c, `cyberware:${name}`, name, JSON.stringify({ name, ...itemData }), '2026-01-01T00:00:00.000Z', equipped, slot);
  return id;
}

const row = (id: string) => raw().prepare('SELECT * FROM character_inventory WHERE id = ?').get(id) as InventoryItem;
const itemData = (id: string) => JSON.parse(row(id).item_data) as Record<string, unknown>;
const humanity = (c: string) =>
  (JSON.parse((raw().prepare('SELECT data FROM characters WHERE id = ?').get(c) as { data: string }).data) as { humanity?: number }).humanity;
const pendingCount = (c: string) =>
  (raw().prepare('SELECT COUNT(*) AS n FROM cyberware_hl_pending WHERE character_id = ?').get(c) as { n: number }).n;

function limbsLeft(c: string): void {
  const [arm] = buy(c, 'Cyberarm');
  const [leg] = buy(c, 'Cyberleg');
  svc.installCyberware(c, arm, 'left', 'average');
  svc.installCyberware(c, leg, 'left', 'average');
}

describe('readCharacterStats (#477, AS3)', () => {
  it('keeps own CPR STATs that are integers 1-20 in a null-prototype record', () => {
    const stats = readCharacterStats({ stats: { BODY: 9, REF: '8', DEX: 0, TECH: 21, COOL: 4.5, EMP: 5, constructor: 3 } });
    expect(Object.getPrototypeOf(stats)).toBeNull();
    expect({ ...stats }).toEqual({ BODY: 9, EMP: 5 });
    expect({ ...readCharacterStats({}) }).toEqual({});
    expect({ ...readCharacterStats({ stats: [9] }) }).toEqual({});
    expect({ ...readCharacterStats({ stats: Object.create({ BODY: 9 }) }) }).toEqual({});
  });
});

describe('InventoryService install with prerequisites (#477)', () => {
  it('covering with an arm and a leg on the left: no host is refused and writes nothing; host Cyberleg installs', () => {
    const c = insertCharacter();
    limbsLeft(c);
    const [skin] = buy(c, SKIN.name);
    const before = humanity(c);
    expect(() => svc.installCyberware(c, skin, 'left', 'average')).toThrow(ValidationError);
    expect(() => svc.installCyberware(c, skin, 'left', 'average')).toThrow('Choose which cyberlimb');
    expect(() => svc.installCyberware(c, skin, 'left', 'average', 'Neural Link')).toThrow('This cyberware does not fit that foundation');
    expect(humanity(c)).toBe(before);
    expect(pendingCount(c)).toBe(0);
    expect(row(skin)).toMatchObject({ equipped: 0, slot: null });

    const res = svc.installCyberware(c, skin, 'left', 'average', 'Cyberleg');
    expect(res.installed).toMatchObject({ equipped: 1, slot: 'left' });
    expect(row(skin)).toMatchObject({ equipped: 1, slot: 'left' });
    expect(itemData(skin).installed_in).toBe('Cyberleg:left');
    expect(humanity(c)).toBeLessThan(before as number);
  });

  it('host is matched canonically and stored in the catalog spelling', () => {
    const c = insertCharacter();
    limbsLeft(c);
    const [skin] = buy(c, SKIN.name);
    svc.installCyberware(c, skin, 'left', 'average', ' cyberARM ');
    expect(itemData(skin).installed_in).toBe('Cyberarm:left');
  });

  it('frame: BODY 7 is too low, a missing BODY is unknown, BODY 9 with two kits installs with no installed_in', () => {
    const low = insertCharacter({ ...FULL_STATS, BODY: 7 });
    const noBody = insertCharacter({ ...FULL_STATS, BODY: undefined });
    const ok = insertCharacter({ ...FULL_STATS, BODY: 9 });
    const frames = new Map<string, string>();
    for (const c of [low, noBody, ok]) {
      for (const kit of buy(c, KIT.name, 2)) svc.installCyberware(c, kit, undefined, 'average');
      frames.set(c, buy(c, FRAME.name)[0]);
    }
    expect(() => svc.installCyberware(low, frames.get(low)!, undefined, 'average')).toThrow('A STAT requirement is not met');
    expect(() => svc.installCyberware(noBody, frames.get(noBody)!, undefined, 'average')).toThrow('Character STAT is not set');
    expect(row(frames.get(low)!).equipped).toBe(0);

    const frame = frames.get(ok)!;
    svc.installCyberware(ok, frame, undefined, 'average');
    expect(row(frame)).toMatchObject({ equipped: 1, slot: null });
    expect(Object.prototype.hasOwnProperty.call(itemData(frame), 'installed_in')).toBe(false);
  });

  it('frame: a string BODY counts as unknown (#252)', () => {
    const c = insertCharacter({ ...FULL_STATS, BODY: '9' });
    for (const kit of buy(c, KIT.name, 2)) svc.installCyberware(c, kit, undefined, 'average');
    const [frame] = buy(c, FRAME.name);
    expect(() => svc.installCyberware(c, frame, undefined, 'average')).toThrow('Character STAT is not set');
  });

  it('frame: one kit only -> "Install the required cyberware first"', () => {
    const c = insertCharacter({ ...FULL_STATS, BODY: 9 });
    const [kit] = buy(c, KIT.name);
    svc.installCyberware(c, kit, undefined, 'average');
    const [frame] = buy(c, FRAME.name);
    expect(() => svc.installCyberware(c, frame, undefined, 'average')).toThrow('Install the required cyberware first');
  });

  it('a stale installed_in on a frame row is removed on install', () => {
    const c = insertCharacter({ ...FULL_STATS, BODY: 9 });
    for (const kit of buy(c, KIT.name, 2)) svc.installCyberware(c, kit, undefined, 'average');
    const frame = insertCw(c, FRAME.name, { installed_in: 'Cyberarm:left' });
    svc.installCyberware(c, frame, undefined, 'average');
    expect(row(frame).equipped).toBe(1);
    expect(Object.prototype.hasOwnProperty.call(itemData(frame), 'installed_in')).toBe(false);
  });

  it('meat option: a second natural arm piece on the same side is refused', () => {
    const c = insertCharacter();
    const [spurs] = buy(c, SPURS.name);
    const [blade] = buy(c, BLADE.name);
    svc.installCyberware(c, spurs, 'left', 'average');
    expect(row(spurs)).toMatchObject({ equipped: 1, slot: 'left' });
    expect(Object.prototype.hasOwnProperty.call(itemData(spurs), 'installed_in')).toBe(false);
    expect(() => svc.installCyberware(c, blade, 'left', 'average')).toThrow('A natural limb holds only one piece of cyberware');
    svc.installCyberware(c, blade, 'right', 'average');
    expect(row(blade)).toMatchObject({ equipped: 1, slot: 'right' });
  });

  it('meat option into a Cyberarm stores the cyberlimb host', () => {
    const c = insertCharacter();
    const [arm] = buy(c, 'Cyberarm');
    svc.installCyberware(c, arm, 'right', 'average');
    const [spurs] = buy(c, SPURS.name);
    svc.installCyberware(c, spurs, 'right', 'average');
    expect(itemData(spurs).installed_in).toBe('Cyberarm:right');
  });

  it('an unreadable prerequisite is refused with fixed text', () => {
    const odd = { ...CW, name: '[EXAMPLE] Odd Frame', type: 'borgware', requires: 'BODY 8 and [EXAMPLE] Unknown' };
    fs.writeFileSync(path.join(root, 'expansions', 'cyberpunk-red.json'), JSON.stringify({ cyberware: [...CATALOG, odd] }));
    gds.reloadGameData();
    const c = insertCharacter({ ...FULL_STATS, BODY: 9 });
    const [id] = buy(c, odd.name);
    expect(() => svc.installCyberware(c, id, undefined, 'average')).toThrow("This cyberware's requirements could not be read");
  });
});

describe('Humanity Loss roll with a host (#477)', () => {
  it('validates like install and refuses before any pending row is inserted', () => {
    const c = insertCharacter();
    limbsLeft(c);
    const [skin] = buy(c, SKIN.name);
    expect(() => svc.rollHumanityLossForInstall(c, skin, 'left')).toThrow('Choose which cyberlimb');
    expect(() => svc.rollHumanityLossForInstall(c, skin, 'left', 'Neural Link')).toThrow('This cyberware does not fit that foundation');
    expect(pendingCount(c)).toBe(0);

    const roll = svc.rollHumanityLossForInstall(c, skin, 'left', 'Cyberleg');
    expect(roll.needs_choice).toBe(true);
    expect(pendingCount(c)).toBe(1);
    svc.installCyberware(c, skin, 'left', 'roll', 'Cyberleg');
    expect(itemData(skin).installed_in).toBe('Cyberleg:left');
    expect(pendingCount(c)).toBe(0);
  });

  it('a STAT minimum is checked from characters.data.stats', () => {
    const c = insertCharacter({ ...FULL_STATS, BODY: 7 });
    for (const kit of buy(c, KIT.name, 2)) svc.installCyberware(c, kit, undefined, 'average');
    const [frame] = buy(c, FRAME.name);
    expect(() => svc.rollHumanityLossForInstall(c, frame)).toThrow('A STAT requirement is not met');
    expect(pendingCount(c)).toBe(0);
  });
});

describe('install error order (#477, R-A10)', () => {
  it('a character without EMP and an already-installed item gets the EMP error first', () => {
    const c = insertCharacter({ BODY: 9 });
    const arm = insertCw(c, 'Cyberarm', {}, 1, 'left');
    expect(() => svc.installCyberware(c, arm, 'left', 'average')).toThrow('Character EMP is not set');
  });

  it('unreadable character data is reported before any install rule', () => {
    const c = insertCharacter();
    const arm = insertCw(c, 'Cyberarm', {}, 1, 'left');
    raw().prepare('UPDATE characters SET data = ? WHERE id = ?').run('not json', c);
    expect(() => svc.installCyberware(c, arm, 'left', 'average')).toThrow('Character data is unreadable');
  });
});
