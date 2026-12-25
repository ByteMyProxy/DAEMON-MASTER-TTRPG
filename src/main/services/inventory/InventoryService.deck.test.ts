// #567: installing takes slots and an hour, and a deck in a Cyberarm is a deck the character owns (Core PDF p.202, p.205,
// p.209, p.354, p.364-365). Real SQLite; invented [EXAMPLE] rows under the structural names Cyberarm and Cyberdeck.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService, type InventoryItem } from './InventoryService.js';
import { DECK_ERRORS } from '../../../shared/netrunning/deck.js';
import { SYN_HARDWARE, SYN_ITEM_REPAIR } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import { getDataDir } from '../../utils/dataDir.js';

const CW = { humanity_loss: '1d6', cost: 100, install: 'clinic', type: 'cyberlimbs' };
const CYBERWARE = [
  { ...CW, name: 'Cyberarm', foundational: true, slots_provided: 4, limb_type: 'arm' },
  { ...CW, name: 'Cyberdeck', requires: 'Cyberarm', slot_cost: 3, limb_type: 'arm' },
];
const P = { availability: 'premium', effect: '[EXAMPLE] Invented.' };
const PROGRAMS = [
  { ...P, name: 'Small Deck', type: 'cyberdeck', class: 'Cyberdeck', cost: 100, slots: 3 },
  { ...P, name: 'Other Deck', type: 'cyberdeck', class: 'Cyberdeck', cost: 200, slots: 4 },
  { ...P, name: 'Lamp', type: 'booster', class: 'Booster', cost: 20, slot_cost: 1, stats: { atk: 0, def: 0, rez: 7 } },
  { ...P, name: 'Hound', type: 'black_ice', class: 'Anti-Personnel Black ICE', cost: 50, slot_cost: 2, stats: { per: 1, spd: 1, atk: 1, def: 1, rez: 9 } },
  SYN_HARDWARE.drive, SYN_HARDWARE.lock,
];

let root: string;
let db: DatabaseService;
let svc: InventoryService;
let c: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(getDataDir(), 'inv-deck-'));
  const expansionsDir = path.join(root, 'expansions');
  fs.mkdirSync(expansionsDir);
  fs.writeFileSync(path.join(expansionsDir, 'cyberpunk-red.json'), JSON.stringify({ cyberware: CYBERWARE, programs: PROGRAMS, 'item-repair': SYN_ITEM_REPAIR }));
  db = new DatabaseService(path.join(root, 'test.sqlite'));
  const gds = new GameDataService(undefined, { expansionsDir });
  gds.init();
  svc = new InventoryService(db, gds);
  c = character(true);
});
afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function character(inCampaign: boolean): string {
  const id = randomUUID();
  if (inCampaign) db.getDatabase().prepare("INSERT INTO campaigns (id, name, created_at, tone) VALUES (?, '[EXAMPLE]', 'now', 'gritty')").run(id);
  db.getDatabase().prepare("INSERT INTO characters (id, name, role, campaign_id, data, created_at, updated_at) VALUES (?, '[EXAMPLE]', 'Netrunner', ?, ?, 'now', 'now')")
    .run(id, inCampaign ? id : null, JSON.stringify({ stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 5, EMP: 8 } }));
  svc.adjustBalance(id, 10000, 'test funds');
  return id;
}
const buy = (name: string, quantity = 1, who = c, category = 'programs'): string =>
  svc.checkout(who, [{ itemKey: `${category}:${name}`, quantity }], 'street').items[0].id;
const all = (who = c) => svc.getInventory(who);
const row = (id: string): InventoryItem | undefined => all().find((r) => r.id === id);
const data = (id: string) => JSON.parse(row(id)!.item_data) as { installed_on?: string; deck_job?: { kind: string }; in_cyberarm?: string; locked_to?: string; saved_on?: string };
/** Installed and its hour over. */
const ready = (id: string, deck: string) => { svc.installProgram(c, id, deck); svc.passDeckHours(c, Infinity); };

describe('install and uninstall', () => {
  it('takes the slots at once and is done after an hour, one piece an hour, in order', () => {
    const deck = buy('Small Deck');
    const [a, b] = [buy('Lamp'), buy('Hound')];
    svc.installProgram(c, a, deck);
    svc.installProgram(c, b, deck);
    expect(data(a)).toMatchObject({ installed_on: deck, deck_job: { kind: 'install' } });
    expect(() => svc.installProgram(c, buy('Lamp'), deck)).toThrow(DECK_ERRORS.NO_ROOM);
    expect(svc.passDeckHours(c, 1)).toEqual([{ name: 'Lamp', kind: 'install' }]);
    expect(data(a).deck_job).toBeUndefined();
    expect(data(b).deck_job).toBeDefined();
    svc.uninstallProgram(c, a);
    expect(svc.passDeckHours(c, 5)).toEqual([{ name: 'Hound', kind: 'install' }, { name: 'Lamp', kind: 'uninstall' }]);
    expect(row(a)).toMatchObject({ equipped: 0 });
    expect(data(a).installed_on).toBeUndefined();
    expect(svc.passDeckHours(c, 1)).toEqual([]);
  });

  it('a copy being removed keeps its slots until the hour is over', () => {
    const deck = buy('Small Deck');
    const hound = buy('Hound');
    ready(hound, deck);
    svc.uninstallProgram(c, hound);
    const next = buy('Hound');
    expect(() => svc.installProgram(c, next, deck)).toThrow(DECK_ERRORS.NO_ROOM);
    svc.passDeckHours(c, 1);
    svc.installProgram(c, next, deck);
    expect(data(next).installed_on).toBe(deck);
  });

  it('calling off an open install or uninstall is free', () => {
    const deck = buy('Small Deck');
    const lamp = buy('Lamp');
    svc.installProgram(c, lamp, deck);
    svc.uninstallProgram(c, lamp);
    expect(row(lamp)!.equipped).toBe(0);
    expect(data(lamp)).not.toHaveProperty('installed_on');
    ready(lamp, deck);
    svc.uninstallProgram(c, lamp);
    svc.uninstallProgram(c, lamp); // asking twice changes nothing
    svc.installProgram(c, lamp, deck);
    expect(data(lamp)).toMatchObject({ installed_on: deck });
    expect(data(lamp).deck_job).toBeUndefined();
  });

  it('one copy of a stack is installed, the rest stays loose', () => {
    const deck = buy('Small Deck');
    const lamps = buy('Lamp', 3);
    svc.installProgram(c, lamps, deck);
    expect(all().filter((r) => r.item_name === 'Lamp').map((r) => [r.quantity, r.equipped, r.purchase_price])).toEqual(expect.arrayContaining([[1, 1, 20], [2, 0, 20]]));
    expect(row(lamps)).toMatchObject({ quantity: 1, equipped: 1 });
  });

  it('refuses another character\'s rows, a deck as a program, and equipping a program by the old way', () => {
    const deck = buy('Small Deck');
    const lamp = buy('Lamp');
    const other = character(true);
    expect(() => svc.installProgram(other, lamp, deck)).toThrow('not found');
    expect(() => svc.installProgram(c, lamp, buy('Other Deck', 1, other))).toThrow('not found');
    expect(() => svc.installProgram(c, deck, deck)).toThrow(DECK_ERRORS.NOT_IN_CATALOG);
    expect(() => svc.uninstallProgram(c, lamp)).toThrow(DECK_ERRORS.NOT_INSTALLED);
    expect(() => svc.setEquipped(c, lamp, true)).toThrow(DECK_ERRORS.USE_THE_TAB);
    ready(lamp, deck);
    expect(() => svc.setEquipped(c, lamp, false)).toThrow(DECK_ERRORS.USE_THE_TAB);
    expect(svc.setEquipped(c, deck, true).equipped.equipped).toBe(1);
  });

  it('a character outside a campaign has no clock: done at once', () => {
    c = character(false);
    const deck = buy('Small Deck');
    const lamp = buy('Lamp');
    svc.installProgram(c, lamp, deck);
    expect(data(lamp)).toMatchObject({ installed_on: deck });
    expect(data(lamp).deck_job).toBeUndefined();
    svc.uninstallProgram(c, lamp);
    expect(row(lamp)!.equipped).toBe(0);
  });

  it('selling the deck keeps its programs, loose; selling a program frees its slots', () => {
    const deck = buy('Small Deck');
    const [a, b] = [buy('Lamp'), buy('Hound')];
    ready(a, deck);
    ready(b, deck);
    svc.sellItem(c, b);
    svc.installProgram(c, buy('Hound'), deck);
    svc.sellItem(c, deck);
    expect(all().map((r) => [r.item_name, r.equipped])).toEqual(expect.arrayContaining([['Lamp', 0], ['Hound', 0]]));
    expect(all().every((r) => !r.item_data.includes('installed_on') && !r.item_data.includes('deck_job'))).toBe(true);
  });

  it('a clone\'s programs are on the clone\'s deck, with the hours over', () => {
    const deck = buy('Small Deck');
    const lamp = buy('Lamp');
    const hound = buy('Hound');
    ready(lamp, deck);
    svc.uninstallProgram(c, lamp);
    svc.installProgram(c, hound, deck);
    const copy = character(true);
    svc.cloneInventory(c, copy);
    const rows = all(copy);
    const its = rows.find((r) => r.item_name === 'Small Deck')!.id;
    expect(its).not.toBe(deck);
    const of = (name: string) => rows.find((r) => r.item_name === name)!;
    expect(JSON.parse(of('Hound').item_data)).toMatchObject({ installed_on: its });
    expect(of('Hound').item_data).not.toContain('deck_job');
    expect(of('Lamp')).toMatchObject({ equipped: 0 });
    expect(of('Lamp').item_data).not.toContain('installed_on');
  });
});

describe('a cyberdeck in a Cyberarm (Core PDF p.364-365)', () => {
  const arm = (side: 'left' | 'right') => {
    const id = buy('Cyberarm', 1, c, 'cyberware');
    svc.installCyberware(c, id, side, 'average');
    return id;
  };
  const option = () => buy('Cyberdeck', 1, c, 'cyberware');
  const fitted = () => {
    const armId = arm('left');
    const deck = buy('Small Deck');
    const opt = option();
    svc.installCyberware(c, opt, 'left', 'average');
    return { armId, deck, opt };
  };

  it('needs a loose deck, before any Humanity is rolled', () => {
    arm('left');
    const opt = option();
    expect(() => svc.rollHumanityLossForInstall(c, opt, 'left')).toThrow(DECK_ERRORS.ARM_NEEDS_DECK);
    expect(() => svc.installCyberware(c, opt, 'left', 'average')).toThrow(DECK_ERRORS.ARM_NEEDS_DECK);
    buy('Small Deck');
    const second = buy('Other Deck');
    expect(() => svc.installCyberware(c, opt, 'left', 'average')).toThrow(DECK_ERRORS.ARM_WHICH_DECK);
    svc.setEquipped(c, second, true);
    svc.installCyberware(c, opt, 'left', 'average');
    expect(data(second).in_cyberarm).toBe('left');
  });

  it('gives one more slot, cannot be sold, and one of a stack goes in', () => {
    arm('left');
    const deck = buy('Small Deck', 2);
    svc.installCyberware(c, option(), 'left', 'average');
    expect(row(deck)).toMatchObject({ quantity: 1 });
    expect(all().filter((r) => r.item_name === 'Small Deck' && !r.item_data.includes('in_cyberarm'))).toHaveLength(1);
    for (let i = 0; i < 4; i++) svc.installProgram(c, buy('Lamp'), deck);
    expect(() => svc.installProgram(c, buy('Lamp'), deck)).toThrow(DECK_ERRORS.NO_ROOM);
    expect(() => svc.sellItem(c, deck)).toThrow(DECK_ERRORS.ARM_SALE);
  });

  it.each([
    ['the option', (f: ReturnType<typeof fitted>) => svc.uninstallCyberware(c, f.opt)],
    ['the arm', (f: ReturnType<typeof fitted>) => svc.uninstallCyberware(c, f.armId)],
  ])('taking out %s breaks the deck; its programs are recovered', (_name, takeOut) => {
    const f = fitted();
    const lamp = buy('Lamp');
    ready(lamp, f.deck);
    const loose = buy('Small Deck'); // of the same name, not touched
    takeOut(f);
    expect(row(f.deck)).toBeUndefined();
    expect(row(loose)).toBeDefined();
    expect(row(lamp)).toMatchObject({ equipped: 0 });
    expect(data(lamp)).not.toHaveProperty('installed_on');
  });

  it('a destroyed option leaves the deck there but unusable until it is repaired', () => {
    const f = fitted();
    const lamp = buy('Lamp');
    svc.markCyberwareDestroyed(c, f.opt);
    expect(() => svc.installProgram(c, lamp, f.deck)).toThrow(DECK_ERRORS.DECK_UNUSABLE);
    svc.startRepair(c, f.opt, 'self', () => ({ success: true }));
    svc.passRepairHours(c, 10_000, 10_000);
    svc.installProgram(c, lamp, f.deck);
    expect(data(lamp).installed_on).toBe(f.deck);
  });

  it('a medical-grade replacement of a destroyed arm breaks the deck in it', () => {
    const f = fitted();
    svc.markCyberwareDestroyed(c, f.armId);
    svc.replaceWithMedicalGrade(c, f.armId);
    expect(row(f.deck)).toBeUndefined();
  });

  it('each arm has its own deck', () => {
    const left = fitted();
    arm('right');
    const deck = buy('Small Deck');
    const opt = option();
    svc.installCyberware(c, opt, 'right', 'average');
    expect(data(deck).in_cyberarm).toBe('right');
    svc.uninstallCyberware(c, opt);
    expect(row(deck)).toBeUndefined();
    expect(row(left.deck)).toBeDefined();
  });
});

describe('cyberdeck hardware (#571, Core PDF p.209)', () => {
  const [DRIVE, LOCK] = [SYN_HARDWARE.drive.name, SYN_HARDWARE.lock.name];
  const put = (id: string, itemData: object, equipped = 0) =>
    db.getDatabase().prepare('UPDATE character_inventory SET item_data = ?, equipped = ? WHERE id = ?').run(JSON.stringify(itemData), equipped, id);
  /** A deck whose Backup Drive holds a program. */
  const saved = () => {
    const deck = buy('Small Deck');
    const [drive, lamp] = [buy(DRIVE), buy('Lamp')];
    ready(drive, deck);
    put(lamp, { ...data(lamp), saved_on: drive });
    return { deck, drive, lamp };
  };

  it('a saved program cannot be sold or installed as it is', () => {
    const { deck, lamp } = saved();
    expect(() => svc.sellItem(c, lamp)).toThrow(DECK_ERRORS.IN_BACKUP);
    expect(() => svc.installProgram(c, lamp, deck)).toThrow(DECK_ERRORS.IN_BACKUP);
  });

  it('taking the drive out erases it once the hour is over; calling that off does not', () => {
    const { deck, drive, lamp } = saved();
    svc.uninstallProgram(c, drive);
    svc.installProgram(c, drive, deck);
    svc.passDeckHours(c, 5);
    expect(row(lamp)).toBeDefined();
    svc.uninstallProgram(c, drive);
    expect(row(lamp)).toBeDefined();
    svc.passDeckHours(c, 1);
    expect(row(lamp)).toBeUndefined();
    expect(row(drive)!.equipped).toBe(0);
  });

  it.each(['deck', 'drive'] as const)('selling the %s erases it too', (what) => {
    const all3 = saved();
    svc.sellItem(c, all3[what]);
    expect(row(all3.lamp)).toBeUndefined();
  });

  it('a clone\'s drive holds the clone\'s program', () => {
    const { lamp } = saved();
    const to = character(true);
    svc.cloneInventory(c, to);
    const theirs = all(to);
    const drive = theirs.find((r) => r.item_name === DRIVE)!;
    expect(theirs.filter((r) => r.item_name === 'Lamp').map((r) => JSON.parse(r.item_data).saved_on)).toEqual([drive.id]);
    expect(row(lamp)).toBeDefined();
  });

  it('a DNA Lock answers to who installed it when its hour is over, or at once outside a campaign', () => {
    const deck = buy('Small Deck');
    const lock = buy(LOCK);
    svc.installProgram(c, lock, deck);
    expect(data(lock).locked_to).toBeUndefined();
    svc.passDeckHours(c, 1);
    expect(data(lock).locked_to).toBe(c);
    const lamp = buy('Lamp');
    ready(lamp, deck); // its owner goes on working on the deck
    expect(data(lamp).installed_on).toBe(deck);
    const other = character(false);
    const theirs = buy(LOCK, 1, other);
    svc.installProgram(other, theirs, buy('Small Deck', 1, other));
    expect(JSON.parse(all(other).find((r) => r.id === theirs)!.item_data).locked_to).toBe(other);
  });

  it('nobody else installs or uninstalls anything on that deck, the lock included', () => {
    const deck = buy('Small Deck');
    const lock = buy(LOCK);
    ready(lock, deck);
    put(lock, { ...data(lock), locked_to: randomUUID() }, 1);
    expect(() => svc.installProgram(c, buy('Lamp'), deck)).toThrow(DECK_ERRORS.DECK_LOCKED);
    expect(() => svc.uninstallProgram(c, lock)).toThrow(DECK_ERRORS.DECK_LOCKED);
    for (const id of [deck, lock]) expect(() => svc.sellItem(c, id)).toThrow(DECK_ERRORS.DECK_LOCKED);
    // Nor does it go into a cyberarm, where taking the option out would free what is on it
    svc.installCyberware(c, buy('Cyberarm', 1, c, 'cyberware'), 'left', 'average');
    expect(() => svc.installCyberware(c, buy('Cyberdeck', 1, c, 'cyberware'), 'left', 'average')).toThrow(DECK_ERRORS.DECK_LOCKED);
    expect(row(deck)).toBeDefined();
  });

  it('a purchase never brings a link or an owner along', () => {
    expect(data(buy(LOCK))).not.toHaveProperty('locked_to');
    expect(data(buy('Lamp'))).not.toHaveProperty('saved_on');
  });
});
