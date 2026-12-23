// #658: a sheet save never changes what the character bought. The stored purchase fields replace the client's (or the
// client's key is dropped), play state the wizard does not send is kept, and inventory and balance do not move.
// Real SQLite over the synthetic catalog ([EXAMPLE] rows only).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService } from '../inventory/InventoryService.js';
import { CharacterManager } from './CharacterManager.js';
import { getDataDir } from '../../utils/dataDir.js';
import { ValidationError } from '../../../shared/errors.js';
import { MAX_CHARACTER_DATA_LENGTH } from '../../../shared/schemas/character-library.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';
import {
  SYN_BODY_ARMOR, SYN_PROGRAM_CYBERDECK, SYN_WEAPON_PISTOL, writeSyntheticCore,
} from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../../shared/data/__fixtures__/legalCharacter.js';

let root: string;
let db: DatabaseService;
let manager: CharacterManager;

const base = (o: Partial<CyberpunkCharacter> = {}): CyberpunkCharacter => ({
  name: '[EXAMPLE] Vex', role: 'Solo',
  ...legalBuild({ BODY: 5, EMP: 5 }),
  hp: { current: 25, max: 25 }, ...o,
});
const pistol = { name: SYN_WEAPON_PISTOL.name, damage: '2d6', type: 'ranged', equipped: true } as never;
const deck = { name: SYN_PROGRAM_CYBERDECK.name, cost: 0, category: 'Program' };
const sp = (n: number) => ({ current: n, max: n });
const PURCHASES = ['weapons', 'armor', 'cyberware', 'gear', 'fashion'] as const;

const raw = (id: string): Record<string, unknown> =>
  JSON.parse((db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(id) as { data: string }).data);
const putRaw = (id: string, data: unknown) =>
  db.getDatabase().prepare('UPDATE characters SET data = ? WHERE id = ?').run(JSON.stringify(data), id);
const ledger = (id: string) => ({
  rows: db.getDatabase().prepare('SELECT * FROM character_inventory WHERE character_id = ? ORDER BY id').all(id),
  money: db.getDatabase().prepare('SELECT * FROM character_money WHERE character_id = ?').all(id),
});

beforeEach(() => {
  root = fs.mkdtempSync(path.join(getDataDir(), 'char-purchases-'));
  const expansionsDir = path.join(root, 'expansions');
  writeSyntheticCore(expansionsDir);
  db = new DatabaseService(path.join(root, 'test.sqlite'));
  const gds = new GameDataService(undefined, { expansionsDir });
  gds.init();
  manager = new CharacterManager(db, new InventoryService(db, gds));
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('CharacterManager.update keeps the purchases (#658)', () => {
  it('a client that changes every purchase field changes none; name, stat and skill edits are saved', async () => {
    const created = await manager.create({ data: base({
      weapons: [pistol], gear: [deck], cyberware: [],
      armor: { head_sp: sp(0), body_sp: sp(11), body_name: SYN_BODY_ARMOR.name },
      fashion: [{ name: 'Plain Weave Top', cost: 0 }],
    }) });
    const before = raw(created.id);
    const money = ledger(created.id);
    expect(money.rows.length).toBeGreaterThanOrEqual(4);

    await manager.update(created.id, { data: {
      ...base(), name: '[EXAMPLE] Renamed', stats: { ...base().stats!, REF: 7 },
      skills: [{ name: 'Stealth', level: 4, stat: 'DEX' }],
      weapons: [], gear: [deck, { ...deck, name: '[EXAMPLE] Free Deck' }],
      cyberware: [{ name: '[EXAMPLE] Free Arm', type: 'cyberlimb', humanity_cost: 0, active: true } as never],
      armor: { head_sp: sp(18), body_sp: sp(18) }, fashion: [],
    } });

    const after = raw(created.id);
    for (const f of PURCHASES) expect(after[f], f).toEqual(before[f]);
    expect(after.name).toBe('[EXAMPLE] Renamed');
    expect((after.stats as { REF: number }).REF).toBe(7);
    expect(after.skills).toEqual([{ name: 'Stealth', level: 4, stat: 'DEX' }]);
    expect(after.money).toBe(before.money);
    expect(ledger(created.id)).toEqual(money);
    expect((await manager.get(created.id))!.data.gear).toEqual(before.gear);
  });

  it('a purchase field that is not stored is dropped; one the client omits is kept', async () => {
    const created = await manager.create({ data: base({ gear: [deck] }) });
    const updated = await manager.update(created.id, { data: base({
      armor: { head_sp: sp(11), body_sp: sp(11) }, fashion: [{ name: 'Plain Weave Top', cost: 0 }], weapons: [pistol],
    }) });
    for (const f of ['armor', 'fashion', 'weapons']) {
      expect(raw(created.id), f).not.toHaveProperty(f);
      expect(updated.data, f).not.toHaveProperty(f);
    }
    expect(raw(created.id).gear).toEqual([deck]);
  });

  it('an invalid purchase shape is still refused', async () => {
    const created = await manager.create({ data: base() });
    await expect(manager.update(created.id, { data: { ...base(), weapons: 'all of them' } as never })).rejects.toThrow(ValidationError);
  });

  it('a stored legacy armor shape is saved in the current shape with the same values', async () => {
    const created = await manager.create({ data: base() });
    putRaw(created.id, { ...base(), armor: { head: 7, body: 11 } });
    await manager.update(created.id, { data: base() });
    expect(raw(created.id).armor).toEqual({ head_sp: sp(7), body_sp: sp(11) });

    putRaw(created.id, { ...base(), armor: { head_sp: sp(4), body_sp: sp(4), name: '[EXAMPLE] Old Coat' } });
    await manager.update(created.id, { data: base() });
    expect(raw(created.id).armor).toEqual({
      head_sp: sp(4), body_sp: sp(4), head_name: '[EXAMPLE] Old Coat', body_name: '[EXAMPLE] Old Coat',
    });
  });

  it('a flat legacy armor row keeps its names', async () => {
    const created = await manager.create({ data: base() });
    putRaw(created.id, { ...base(), armor: { name: '[EXAMPLE] Old Vest', head: 7, body: 11, shield_name: '[EXAMPLE] Old Shield' } });
    await manager.update(created.id, { data: base() });
    expect(raw(created.id).armor).toEqual({
      head_sp: sp(7), body_sp: sp(11), head_name: '[EXAMPLE] Old Vest', body_name: '[EXAMPLE] Old Vest', shield_name: '[EXAMPLE] Old Shield',
    });
  });

  it('ip, injuries and status are kept when the client omits them and replaced when it sends them', async () => {
    const injury = { name: '[EXAMPLE] Bruise', effect: 'Invented.', body_part: 'body' as const, treated: false };
    const created = await manager.create({ data: base({ ip: 120, critical_injuries: [injury], conditions: ['[EXAMPLE] Dazed'], stabilized: true }) });
    await manager.update(created.id, { data: base({ name: '[EXAMPLE] Renamed' }) });
    expect(raw(created.id)).toMatchObject({ name: '[EXAMPLE] Renamed', ip: 120, critical_injuries: [injury], conditions: ['[EXAMPLE] Dazed'], stabilized: true });
    await manager.update(created.id, { data: base({ ip: 60, critical_injuries: [] }) });
    expect(raw(created.id)).toMatchObject({ ip: 60, critical_injuries: [] });
  });

  it('a merge over the size limit is refused with the fixed text and writes nothing', async () => {
    const created = await manager.create({ data: base() });
    const gear = Array.from({ length: 365 }, (_, i) => `[EXAMPLE] ${i} ${'g'.repeat(150)}`);
    putRaw(created.id, { ...base(), gear });
    expect(JSON.stringify(raw(created.id)).length).toBeLessThan(MAX_CHARACTER_DATA_LENGTH);
    const before = raw(created.id);
    const lifepath = 'x'.repeat(4900);
    await expect(manager.update(created.id, { data: base({ lifepath }) })).rejects.toThrow('Character data exceeds size limit');
    expect(raw(created.id)).toEqual(before);
  });
});
