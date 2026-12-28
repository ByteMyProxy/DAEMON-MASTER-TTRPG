// Issue #293 (plan: .omc/02_plans/issue-293.md, Phase 2). Harness: the InventoryService.humanity.test.ts pattern (temp dir,
// temp expansionsDir/cyberpunk-red.json with literal rows, real DatabaseService + GameDataService, InventoryService with an
// injected rng that throws when called unexpectedly and a fixed clock).
// Literal catalog rows (cost in eb, install 'clinic'):
//   Cybereye    { type:'cyberoptics', cost:100, humanity_loss:'7 (2d6)', foundational:true, slots_provided:3, max_per_character:2 }
//   Cyberarm    { type:'cyberlimbs', cost:500, humanity_loss:'7 (2d6)', foundational:true, slots_provided:4, max_per_character:2 }
//   Neural Link { type:'neuralware', cost:500, humanity_loss:'7 (2d6)', foundational:true, slots_provided:5 }
//   Virtuality  { type:'cyberoptics', cost:100, humanity_loss:'2 (1d6/2 Round up)', requires:'Cybereye', paired:true }
//   MicroOptics { type:'cyberoptics', cost:100, humanity_loss:'2 (1d6/2 Round up)', requires:'Cybereye' }
// Character: EMP 4, humanity 40, balance 1000 unless stated. Installed rows are inserted directly (equipped 1, slot)
// with item_data = the catalog row JSON, purchase_price = cost.
// Fixed texts: 404 'Inventory item not found'; 400 'Not a cyberware item', 'Item data is unreadable',
// 'Repair this cyberware before installing it', 'Repair the foundation first', 'Medical-grade cyberware has no option slots',
// 'Only destroyed cyberware can be replaced', 'Only an installed Cybereye, Cyberaudio Suite, Cyberarm or Cyberleg can be replaced',
// 'Insufficient funds', 'Item data exceeds 4096 byte limit'.
import { atListPrice } from './__fixtures__/sale.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService, type InventoryItem } from './InventoryService.js';
import { AppError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import { REPAIR_ERRORS } from '../../../shared/data/itemRepair.js';
import { SYN_ITEM_REPAIR, SYN_MEDICAL } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import { makeCyberwareLookup, readCyberware } from '../../../shared/data/cyberwareInstall.js';
import { installAverage } from './__fixtures__/installAverage.js';

const CW = { install: 'clinic' };
const CYBEREYE = { ...CW, name: 'Cybereye', type: 'cyberoptics', cost: 100, humanity_loss: '7 (2d6)', foundational: true, slots_provided: 3, max_per_character: 2 };
const CYBERARM = { ...CW, name: 'Cyberarm', type: 'cyberlimbs', cost: 500, humanity_loss: '7 (2d6)', foundational: true, slots_provided: 4, max_per_character: 2 };
const NEURAL_LINK = { ...CW, name: 'Neural Link', type: 'neuralware', cost: 500, humanity_loss: '7 (2d6)', foundational: true, slots_provided: 5 };
const VIRTUALITY = { ...CW, name: 'Virtuality', type: 'cyberoptics', cost: 100, humanity_loss: '2 (1d6/2 Round up)', requires: 'Cybereye', paired: true };
const MICRO = { ...CW, name: 'MicroOptics', type: 'cyberoptics', cost: 100, humanity_loss: '2 (1d6/2 Round up)', requires: 'Cybereye' };
const SUITE = { ...CW, name: 'Cyberaudio Suite', type: 'cyberaudio', cost: 500, humanity_loss: '7 (2d6)', foundational: true, slots_provided: 3, max_per_character: 1 };
const CATALOG = [SUITE, CYBEREYE, CYBERARM, NEURAL_LINK, VIRTUALITY, MICRO];
type CatalogRow = (typeof CATALOG)[number];

const T0 = Date.parse('2026-11-08T10:00:00.000Z');
const T0_ISO = '2026-11-08T10:00:00.000Z';
let queue: number[] = [];
const rng = vi.fn((_min: number, _max: number): number => {
  const v = queue.shift();
  if (v === undefined) throw new Error('rng exhausted');
  return v;
});

let root: string;
let db: DatabaseService;
let svc: InventoryService;

function makeService(cyberware: unknown[]): InventoryService {
  const expansionsDir = fs.mkdtempSync(path.join(root, 'expansions-'));
  fs.writeFileSync(path.join(expansionsDir, 'cyberpunk-red.json'), JSON.stringify({ cyberware, 'item-repair': SYN_ITEM_REPAIR, 'medical-services': SYN_MEDICAL }));
  const gds = new GameDataService(undefined, { expansionsDir });
  gds.init();
  return new InventoryService(db, gds, { rng, now: () => T0 });
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-cw-condition-'));
  db = new DatabaseService(path.join(root, 'test.sqlite'));
  queue = [];
  rng.mockClear();
  svc = makeService(CATALOG);
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const raw = () => db.getDatabase();

function insertCharacter(opts: { humanity?: number; balance?: number } = {}): string {
  const id = uuidv4();
  const now = new Date(T0).toISOString();
  const data = { name: 'Test', role: 'Solo', stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 5, EMP: 4 }, humanity: opts.humanity ?? 40 };
  raw().prepare('INSERT INTO characters (id, name, role, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, 'Test', 'Solo', JSON.stringify(data), now, now);
  setBalance(id, opts.balance ?? 1000);
  return id;
}

function setBalance(c: string, balance: number): void {
  raw().prepare('INSERT OR REPLACE INTO character_money (character_id, balance, updated_at) VALUES (?, ?, ?)').run(c, balance, 'x');
}
const balanceOf = (c: string): number | undefined =>
  (raw().prepare('SELECT balance FROM character_money WHERE character_id = ?').get(c) as { balance: number } | undefined)?.balance;
const charData = (c: string): string => (raw().prepare('SELECT data FROM characters WHERE id = ?').get(c) as { data: string }).data;
const humanityOf = (c: string): unknown => JSON.parse(charData(c)).humanity;
const getRow = (id: string): InventoryItem => raw().prepare('SELECT * FROM character_inventory WHERE id = ?').get(id) as InventoryItem;
const dataOf = (id: string): Record<string, unknown> => JSON.parse(getRow(id).item_data) as Record<string, unknown>;
const txRows = (c: string) => raw().prepare('SELECT * FROM character_transactions WHERE character_id = ?').all(c) as
  Array<{ type: string; amount: number; description: string; item_ids: string | null }>;
const pendingCount = (c: string): number =>
  (raw().prepare('SELECT COUNT(*) AS n FROM cyberware_hl_pending WHERE character_id = ?').get(c) as { n: number }).n;

function insertRow(c: string, o: {
  row?: CatalogRow; name?: string; category?: string; equipped?: 0 | 1; slot?: string | null; dataJson?: string; extra?: Record<string, unknown>;
  price?: number | null;
}): string {
  const id = uuidv4();
  const name = o.row?.name ?? o.name ?? 'Thing';
  const dataJson = o.dataJson ?? JSON.stringify({ ...(o.row ?? { name }), ...(o.extra ?? {}) });
  raw().prepare(`
    INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
  `).run(id, c, `${o.category ?? 'cyberware'}:${name}`, name, o.category ?? 'cyberware', dataJson,
    o.price === undefined ? (o.row?.cost ?? 100) : o.price, '2026-01-01T00:00:00.000Z', o.equipped ?? 0, o.slot ?? null);
  return id;
}

/** item_data JSON of `row` plus an ASCII pad field (and `tail` keys after it), exactly `bytes` long. */
function paddedJson(row: CatalogRow, bytes: number, tail: Record<string, unknown> = {}): string {
  const base = JSON.stringify({ ...row, pad: '', ...tail });
  const json = JSON.stringify({ ...row, pad: 'x'.repeat(bytes - base.length), ...tail });
  expect(Buffer.byteLength(json, 'utf8')).toBe(bytes);
  return json;
}

/** Runs fn; a throw must be an AppError (fixed 4xx), never a raw error. Returns the error message or 'ok'. */
function outcome(fn: () => unknown): string {
  try {
    fn();
    return 'ok';
  } catch (e) {
    expect(e).toBeInstanceOf(AppError);
    return (e as Error).message;
  }
}

function eyeSet(c: string) {
  const eyeL = insertRow(c, { row: CYBEREYE, equipped: 1, slot: 'left' });
  const eyeR = insertRow(c, { row: CYBEREYE, equipped: 1, slot: 'right' });
  const virtL = insertRow(c, { row: VIRTUALITY, equipped: 1, slot: 'left' });
  const virtR = insertRow(c, { row: VIRTUALITY, equipped: 1, slot: 'right' });
  const microL = insertRow(c, { row: MICRO, equipped: 1, slot: 'left' });
  return { eyeL, eyeR, virtL, virtR, microL };
}

const FIXED_HL = { expr: '0', choice: 'fixed', dice: [], rolled: null, total: 0, at: T0_ISO };

describe('markCyberwareDestroyed (#293)', () => {
  it('sets item_data.destroyed = true and leaves equipped/slot unchanged', () => {
    const c = insertCharacter();
    const eye = insertRow(c, { row: CYBEREYE, equipped: 1, slot: 'left' });
    expect(svc.markCyberwareDestroyed(c, eye).changed).toBe(true);
    const row = getRow(eye);
    expect(row.equipped).toBe(1);
    expect(row.slot).toBe('left');
    expect(JSON.parse(row.item_data).destroyed).toBe(true);
  });

  it('is idempotent (double click)', () => {
    const c = insertCharacter();
    const eye = insertRow(c, { row: CYBEREYE, equipped: 1, slot: 'left' });
    svc.markCyberwareDestroyed(c, eye);
    const after1 = getRow(eye).item_data;
    expect(svc.markCyberwareDestroyed(c, eye).changed).toBe(false);
    expect(getRow(eye).item_data).toBe(after1);
  });

  it('is character-scoped', () => {
    const a = insertCharacter();
    const b = insertCharacter();
    const eye = insertRow(a, { row: CYBEREYE, equipped: 1, slot: 'left' });
    const before = getRow(eye).item_data;
    expect(() => svc.markCyberwareDestroyed(b, eye)).toThrow(NotFoundError);
    expect(() => svc.markCyberwareDestroyed(b, eye)).toThrow('Inventory item not found');
    expect(getRow(eye).item_data).toBe(before);
  });

  it('rejects non-cyberware and unreadable rows with fixed text, no write', () => {
    const c = insertCharacter();
    const gun = insertRow(c, { name: 'Pistol', category: 'weapon' });
    const gunData = getRow(gun).item_data;
    expect(() => svc.markCyberwareDestroyed(c, gun)).toThrow(ValidationError);
    expect(() => svc.markCyberwareDestroyed(c, gun)).toThrow('Not a cyberware item');
    expect(getRow(gun).item_data).toBe(gunData);
    const bad = insertRow(c, { row: CYBEREYE, dataJson: '{bad' });
    expect(() => svc.markCyberwareDestroyed(c, bad)).toThrow('Item data is unreadable');
    expect(getRow(bad).item_data).toBe('{bad');
  });

  it('rejects up front a replace-eligible row whose medical-grade JSON could never fit (security S2)', () => {
    // Cybereye 4000 bytes: own mark JSON 4017 <= 4096, replace JSON 4000 + 21 + 109 = 4130 > 4096 -> refused.
    const c = insertCharacter();
    const eyeJson = paddedJson(CYBEREYE, 4000);
    const eye = insertRow(c, { row: CYBEREYE, equipped: 1, slot: 'left', dataJson: eyeJson });
    expect(() => svc.markCyberwareDestroyed(c, eye)).toThrow(ValidationError);
    expect(() => svc.markCyberwareDestroyed(c, eye)).toThrow('Item data exceeds 4096 byte limit');
    expect(getRow(eye).item_data).toBe(eyeJson);
    // Neural Link is not replace-eligible: only its own 4017 bytes are checked.
    const link = insertRow(c, { row: NEURAL_LINK, equipped: 1, dataJson: paddedJson(NEURAL_LINK, 4000) });
    expect(svc.markCyberwareDestroyed(c, link).changed).toBe(true);
    expect(Buffer.byteLength(getRow(link).item_data, 'utf8')).toBe(4017);
  });

  it('near the cap, mark -> replace -> repair each succeeds or answers a fixed 400, never a 500 or a partial write', () => {
    // Cybereye 3960 bytes: mark ok (3977); replace ok (3960 + 21 + 109 = 4090 <= 4096), balance 950.
    const c1 = insertCharacter();
    const eye1 = insertRow(c1, { row: CYBEREYE, equipped: 1, slot: 'left', dataJson: paddedJson(CYBEREYE, 3960) });
    expect(outcome(() => svc.markCyberwareDestroyed(c1, eye1))).toBe('ok');
    expect(Buffer.byteLength(getRow(eye1).item_data, 'utf8')).toBe(3977);
    expect(outcome(() => svc.replaceWithMedicalGrade(c1, eye1))).toBe('ok');
    expect(Buffer.byteLength(getRow(eye1).item_data, 'utf8')).toBe(4090);
    expect(balanceOf(c1)).toBe(950);

    // Neural Link 4000 bytes: mark ok (4017); repair ok, item_data byte-identical to the original.
    const c2 = insertCharacter();
    const linkJson = paddedJson(NEURAL_LINK, 4000);
    const link = insertRow(c2, { row: NEURAL_LINK, equipped: 1, dataJson: linkJson });
    expect(outcome(() => svc.markCyberwareDestroyed(c2, link))).toBe('ok');
    expect(outcome(() => repaired(c2, link))).toBe('ok');
    expect(getRow(link).item_data).toBe(linkJson);
    expect(balanceOf(c2)).toBe(1000);

    // Cybereye 4000 bytes: mark -> fixed 400; replace -> not destroyed; repair -> no-op.
    const c3 = insertCharacter();
    const eye3Json = paddedJson(CYBEREYE, 4000);
    const eye3 = insertRow(c3, { row: CYBEREYE, equipped: 1, slot: 'left', dataJson: eye3Json });
    const other = insertRow(c3, { row: MICRO, equipped: 1, slot: 'left' });
    const otherBefore = getRow(other);
    expect(outcome(() => svc.markCyberwareDestroyed(c3, eye3))).toBe('Item data exceeds 4096 byte limit');
    expect(outcome(() => svc.replaceWithMedicalGrade(c3, eye3))).toBe('Only destroyed cyberware can be replaced');
    expect(() => repaired(c3, eye3)).toThrow(REPAIR_ERRORS.NOT_DAMAGED);
    expect(getRow(eye3).item_data).toBe(eye3Json);
    expect(getRow(other)).toEqual(otherBefore);
    expect(balanceOf(c3)).toBe(1000);
    expect(txRows(c3)).toHaveLength(0);
  });
});

/** #495: a repair whose check succeeds, with all its hours passed. */
function repaired(c: string, id: string): void {
  svc.startRepair(c, id, 'self', () => ({ success: true }));
  svc.passRepairHours(c, 10_000, 10_000);
}

describe('repairing cyberware (#293, #495)', () => {
  it('clears the flag only when the hours are over', () => {
    const c = insertCharacter();
    const eye = insertRow(c, { row: CYBEREYE, equipped: 1, slot: 'left', extra: { destroyed: true } });
    const { rule } = svc.startRepair(c, eye, 'self', () => ({ success: true }));
    svc.passRepairHours(c, rule.hours - 1, 0);
    expect(dataOf(eye)).toMatchObject({ destroyed: true, repair_job: { hours: 1, by: 'self' } });
    svc.passRepairHours(c, 1, 0);
    expect(dataOf(eye)).not.toHaveProperty('destroyed');
    expect(dataOf(eye)).not.toHaveProperty('repair_job');
  });

  it('a working row is refused before the check', () => {
    const c = insertCharacter();
    const eye = insertRow(c, { row: CYBEREYE, equipped: 1, slot: 'left' });
    const check = vi.fn(() => ({ success: true }));
    expect(() => svc.startRepair(c, eye, 'self', check)).toThrow(REPAIR_ERRORS.NOT_DAMAGED);
    expect(check).not.toHaveBeenCalled();
  });

  it('touches no Humanity, money or rng', () => {
    const c = insertCharacter();
    const eye = insertRow(c, { row: CYBEREYE, equipped: 1, slot: 'left', extra: { destroyed: true } });
    const data = charData(c);
    repaired(c, eye);
    expect(charData(c)).toBe(data);
    expect(balanceOf(c)).toBe(1000);
    expect(rng).not.toHaveBeenCalled();
    expect(txRows(c)).toHaveLength(0);
  });

  it('repairing a foundation does not repair its options', () => {
    const c = insertCharacter();
    const eye = insertRow(c, { row: CYBEREYE, equipped: 1, slot: 'left', extra: { destroyed: true } });
    const micro = insertRow(c, { row: MICRO, equipped: 1, slot: 'left', extra: { destroyed: true } });
    repaired(c, eye);
    expect(dataOf(micro).destroyed).toBe(true);
  });

  it('is character-scoped', () => {
    const a = insertCharacter();
    const b = insertCharacter();
    const eye = insertRow(a, { row: CYBEREYE, equipped: 1, slot: 'left', extra: { destroyed: true } });
    expect(() => repaired(b, eye)).toThrow(NotFoundError);
    expect(dataOf(eye).destroyed).toBe(true);
  });

  it('repairing a destroyed medical-grade row keeps medical_grade and hl_install byte-for-byte (removes only destroyed)', () => {
    const c = insertCharacter();
    const { eyeL } = eyeSet(c);
    svc.markCyberwareDestroyed(c, eyeL);
    svc.replaceWithMedicalGrade(c, eyeL);
    const medical = getRow(eyeL).item_data;
    svc.markCyberwareDestroyed(c, eyeL);
    expect(dataOf(eyeL).destroyed).toBe(true);
    expect(svc.getRepairs(c)[0].rule).toMatchObject({ category: 'costly' }); // priced as medical-grade
    repaired(c, eyeL);
    expect(getRow(eyeL).item_data).toBe(medical);
    expect(dataOf(eyeL).medical_grade).toBe(true);
    expect(dataOf(eyeL).hl_install).toEqual(FIXED_HL);
  });
});

describe('install and uninstall with destroyed rows (#293)', () => {
  it('a destroyed row cannot be rolled for or installed', () => {
    const c = insertCharacter();
    const eye = insertRow(c, { row: CYBEREYE, extra: { destroyed: true } });
    expect(() => svc.rollHumanityLossForInstall(c, eye, 'left')).toThrow('Repair this cyberware before installing it');
    expect(() => installAverage(svc, c, eye, 'left')).toThrow('Repair this cyberware before installing it');
    expect(rng).not.toHaveBeenCalled();
    expect(humanityOf(c)).toBe(40);
    expect(pendingCount(c)).toBe(0);
  });

  it('an option cannot be installed into a destroyed foundation', () => {
    const c = insertCharacter();
    insertRow(c, { row: CYBEREYE, equipped: 1, slot: 'left', extra: { destroyed: true } });
    const micro = insertRow(c, { row: MICRO });
    expect(() => installAverage(svc, c, micro, 'left')).toThrow('Repair the foundation first');
  });

  it('uninstalling a destroyed foundation cascades its options and keeps the flag', () => {
    const c = insertCharacter();
    const eye = insertRow(c, { row: CYBEREYE, equipped: 1, slot: 'left', extra: { destroyed: true } });
    const micro = insertRow(c, { row: MICRO, equipped: 1, slot: 'left' });
    const res = svc.uninstallCyberware(c, eye);
    expect(res.uninstalled.map(r => r.id)).toEqual([eye, micro]);
    expect(dataOf(eye).destroyed).toBe(true);
  });

  it('repair then reinstall is a new #292 install', () => {
    const c = insertCharacter();
    const eye = insertRow(c, { row: CYBEREYE, extra: { destroyed: true } });
    repaired(c, eye);
    queue = [3, 4];
    expect(svc.rollHumanityLossForInstall(c, eye, 'left')).toMatchObject({ needs_choice: true, total: 7 });
    installAverage(svc, c, eye, 'left');
    expect(humanityOf(c)).toBe(33);
  });
});

describe('sellItem and destroyed rows (#293, Core p.895)', () => {
  it('a destroyed uninstalled row sells for 0', () => {
    const c = insertCharacter();
    const eye = insertRow(c, { row: CYBEREYE, extra: { destroyed: true }, price: 100 });
    expect(svc.sellItem(c, eye)).toEqual({ sellPrice: 0, newBalance: 1000 });
    expect(getRow(eye)).toBeUndefined();
    const sells = txRows(c).filter(t => t.type === 'sell');
    expect(sells).toHaveLength(1);
    expect(sells[0].amount).toBe(0);
  });

  it('a working uninstalled row sells for its price', () => {
    const c = insertCharacter();
    const eye = insertRow(c, { row: CYBEREYE, price: 100 });
    expect(svc.sellItem(c, eye, atListPrice)).toEqual({ sellPrice: 100, newBalance: 1100 });
  });

  it('an installed destroyed row still needs uninstall first', () => {
    const c = insertCharacter();
    const eye = insertRow(c, { row: CYBEREYE, equipped: 1, slot: 'left', extra: { destroyed: true } });
    expect(() => svc.sellItem(c, eye)).toThrow('Uninstall cyberware before selling');
  });
});

describe('replaceWithMedicalGrade (#293, Core p.893/p.925)', () => {
  it('charges 50eb, converts the row, returns its options to inventory', () => {
    const c = insertCharacter();
    const { eyeL, eyeR, virtL, virtR, microL } = eyeSet(c);
    svc.markCyberwareDestroyed(c, eyeL);
    const res = svc.replaceWithMedicalGrade(c, eyeL);
    expect(res.cost).toBe(50);
    expect(res.balance).toBe(950);
    expect(balanceOf(c)).toBe(950);
    const adj = txRows(c).filter(t => t.type === 'adjustment');
    expect(adj).toHaveLength(1);
    expect(adj[0]).toMatchObject({ amount: -50, description: 'Medical-grade replacement' });
    expect(JSON.parse(adj[0].item_ids as string)).toEqual([eyeL]);

    const eye = getRow(eyeL);
    expect(eye.equipped).toBe(1);
    expect(eye.slot).toBe('left');
    expect(eye.purchase_price).toBe(50);
    const data = dataOf(eyeL);
    expect(data.medical_grade).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(data, 'destroyed')).toBe(false);
    expect(data.cost).toBe(100);
    expect(data.hl_install).toEqual(FIXED_HL);
    expect(res.item.id).toBe(eyeL);

    for (const id of [microL, virtL]) {
      expect(getRow(id).equipped).toBe(0);
      expect(getRow(id).slot).toBeNull();
    }
    expect(res.uninstalled.map(r => r.id).sort()).toEqual([microL, virtL].sort());
    expect(getRow(virtR).equipped).toBe(1);
    expect(getRow(eyeR).equipped).toBe(1);
    const rows = raw().prepare(`SELECT id, item_name, item_data, equipped, slot, acquired_at FROM character_inventory WHERE character_id = ? AND item_category = 'cyberware'`).all(c);
    const states = readCyberware(rows as never, makeCyberwareLookup(CATALOG));
    expect(states.find(s => s.id === virtR)?.inactiveReason).toBe('needs_pair');
  });

  it('changes no Humanity and rolls nothing', () => {
    const c = insertCharacter();
    const { eyeL } = eyeSet(c);
    svc.markCyberwareDestroyed(c, eyeL);
    const data = charData(c);
    svc.replaceWithMedicalGrade(c, eyeL);
    expect(humanityOf(c)).toBe(40);
    expect(charData(c)).toBe(data);
    expect(rng).not.toHaveBeenCalled();
  });

  it('lifts the maximum Humanity reductions of the replaced eye and the returned options', () => {
    // before: 5 installed pieces -> 40 - 10 = 30; after: eye-r + virt-r -> 40 - 4 = 36.
    const c = insertCharacter({ humanity: 30 });
    const { eyeL } = eyeSet(c);
    svc.markCyberwareDestroyed(c, eyeL);
    svc.replaceWithMedicalGrade(c, eyeL);
    queue = [6, 6, 6];
    expect(svc.prepareTherapy(c, { kind: 'standard', by: 'clinic' })()).toMatchObject({ humanity: { after: 36, max: 36 } });
  });

  it('rejects a row that is not destroyed (also the double-click case) without charging', () => {
    const c = insertCharacter();
    const { eyeL } = eyeSet(c);
    svc.markCyberwareDestroyed(c, eyeL);
    svc.replaceWithMedicalGrade(c, eyeL);
    expect(balanceOf(c)).toBe(950);
    expect(() => svc.replaceWithMedicalGrade(c, eyeL)).toThrow('Only destroyed cyberware can be replaced');
    expect(balanceOf(c)).toBe(950);
    expect(txRows(c).filter(t => t.type === 'adjustment')).toHaveLength(1);
  });

  it('a destroyed Cyberaudio Suite becomes one medical-grade ear (#316)', () => {
    const c = insertCharacter();
    const suite = insertRow(c, { row: SUITE, equipped: 1, extra: { destroyed: true } });
    expect(svc.replaceWithMedicalGrade(c, suite)).toMatchObject({ cost: 50, balance: 950 });
    expect(dataOf(suite)).toMatchObject({ medical_grade: true });
    expect(readCyberware([getRow(suite)], makeCyberwareLookup(CATALOG as never))[0]).toMatchObject({ working: true, medicalGrade: true, instanceKey: null });
  });

  it('rejects anything but an installed Cybereye, Cyberaudio Suite, Cyberarm or Cyberleg', () => {
    const c = insertCharacter();
    const link = insertRow(c, { row: NEURAL_LINK, equipped: 1, extra: { destroyed: true } });
    const eye = insertRow(c, { row: CYBEREYE, extra: { destroyed: true } });
    const text = 'Only an installed Cybereye, Cyberaudio Suite, Cyberarm or Cyberleg can be replaced';
    expect(() => svc.replaceWithMedicalGrade(c, link)).toThrow(text);
    expect(() => svc.replaceWithMedicalGrade(c, eye)).toThrow(text);
    expect(balanceOf(c)).toBe(1000);
  });

  it('insufficient funds leaves everything unchanged', () => {
    const c = insertCharacter({ balance: 49 });
    const { eyeL, microL } = eyeSet(c);
    svc.markCyberwareDestroyed(c, eyeL);
    expect(() => svc.replaceWithMedicalGrade(c, eyeL)).toThrow('Insufficient funds');
    expect(dataOf(eyeL).destroyed).toBe(true);
    expect(getRow(microL).equipped).toBe(1);
    expect(balanceOf(c)).toBe(49);
  });

  it('is one transaction: an item_data cap failure rolls back the cascade and the charge', () => {
    // 4000 bytes ending ',"destroyed":true}': 4000 - 17 + 21 + 109 = 4113 > 4096.
    const c = insertCharacter();
    const eyeJson = paddedJson(CYBEREYE, 4000, { destroyed: true });
    expect(eyeJson.endsWith(',"destroyed":true}')).toBe(true);
    const eye = insertRow(c, { row: CYBEREYE, equipped: 1, slot: 'left', dataJson: eyeJson });
    const micro = insertRow(c, { row: MICRO, equipped: 1, slot: 'left' });
    expect(() => svc.replaceWithMedicalGrade(c, eye)).toThrow('Item data exceeds 4096 byte limit');
    expect(balanceOf(c)).toBe(1000);
    expect(getRow(micro).equipped).toBe(1);
    expect(getRow(eye).item_data).toBe(eyeJson);
    expect(txRows(c)).toHaveLength(0);
  });

  it('is character-scoped', () => {
    const a = insertCharacter();
    const b = insertCharacter();
    const eye = insertRow(a, { row: CYBEREYE, equipped: 1, slot: 'left', extra: { destroyed: true } });
    expect(() => svc.replaceWithMedicalGrade(b, eye)).toThrow(NotFoundError);
    expect(balanceOf(a)).toBe(1000);
    expect(dataOf(eye).destroyed).toBe(true);
  });

  it('a medical-grade row reinstalls with 0 Humanity Loss and no roll', () => {
    const c = insertCharacter();
    const { eyeL } = eyeSet(c);
    svc.markCyberwareDestroyed(c, eyeL);
    svc.replaceWithMedicalGrade(c, eyeL);
    svc.uninstallCyberware(c, eyeL);
    expect(svc.rollHumanityLossForInstall(c, eyeL, 'left')).toEqual({ needs_choice: false, average: 0 });
    const res = svc.installCyberware(c, eyeL, 'left', undefined, undefined, { method: 'hospital' });
    expect(res.humanity.total).toBe(0);
    expect(res.humanity.choice).toBe('fixed');
    expect(humanityOf(c)).toBe(40);
    expect(rng).not.toHaveBeenCalled();
  });

  it('an option cannot be installed into a medical-grade eye', () => {
    const c = insertCharacter();
    const { eyeL } = eyeSet(c);
    svc.markCyberwareDestroyed(c, eyeL);
    svc.replaceWithMedicalGrade(c, eyeL);
    const micro = insertRow(c, { row: MICRO });
    expect(() => installAverage(svc, c, micro, 'left')).toThrow('Medical-grade cyberware has no option slots');
  });

  it('a forged medical_grade on a non-eligible row changes nothing (isMedicalGradeRow, security S1)', () => {
    const c = insertCharacter();
    insertRow(c, { row: CYBEREYE, equipped: 1, slot: 'left' });
    insertRow(c, { row: CYBEREYE, equipped: 1, slot: 'right' });
    const micro = insertRow(c, { row: MICRO, extra: { medical_grade: true } });
    queue = [3];
    expect(svc.rollHumanityLossForInstall(c, micro, 'left')).toMatchObject({ needs_choice: true, total: 2 });
    expect(rng).toHaveBeenCalledTimes(1);
    installAverage(svc, c, micro, 'left');
    // #294 install clamp: 2 eyes + MicroOptics -> max 34; min(40 - 2, 34) = 34.
    expect(humanityOf(c)).toBe(34);
    expect(dataOf(micro).hl_install).toMatchObject({ choice: 'roll', total: 2 });

    // Forged Neural Link counts toward max: 2 eyes + Neural Link -> 40 - 6 = 34.
    const c2 = insertCharacter({ humanity: 30 });
    insertRow(c2, { row: CYBEREYE, equipped: 1, slot: 'left' });
    insertRow(c2, { row: CYBEREYE, equipped: 1, slot: 'right' });
    insertRow(c2, { row: NEURAL_LINK, equipped: 1, extra: { medical_grade: true } });
    queue = [6, 6, 6];
    expect(svc.prepareTherapy(c2, { kind: 'standard', by: 'clinic' })()).toMatchObject({ humanity: { after: 34, max: 34 } });
  });
});

describe('server-only flags (#293)', () => {
  it('checkout strips destroyed and medical_grade from catalog JSON', () => {
    svc = makeService([{ ...CYBEREYE, destroyed: true, medical_grade: true }]);
    const c = insertCharacter();
    const { items, newBalance } = svc.checkout(c, [{ itemKey: 'cyberware:Cybereye', quantity: 1 }], 'street');
    expect(newBalance).toBe(900);
    const stored = dataOf(items[0].id);
    expect(Object.prototype.hasOwnProperty.call(stored, 'destroyed')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(stored, 'medical_grade')).toBe(false);
    expect(items[0].item_data).toBe(getRow(items[0].id).item_data);
  });

  it('cloneInventory keeps both flags and install columns', () => {
    const a = insertCharacter();
    const b = insertCharacter();
    insertRow(a, { row: CYBEREYE, equipped: 1, slot: 'left', extra: { destroyed: true } });
    insertRow(a, { row: CYBEREYE, equipped: 1, slot: 'right', extra: { medical_grade: true } });
    svc.cloneInventory(a, b);
    const rows = raw().prepare('SELECT * FROM character_inventory WHERE character_id = ? ORDER BY slot').all(b) as InventoryItem[];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ slot: 'left', equipped: 1 });
    expect(JSON.parse(rows[0].item_data).destroyed).toBe(true);
    expect(rows[1]).toMatchObject({ slot: 'right', equipped: 1 });
    expect(JSON.parse(rows[1].item_data).medical_grade).toBe(true);
  });
});

// Review round 2, finding 8: readCyberware keeps the earliest row by (acquired_at, id) on a tie, so the clone
// must keep that order. Three left Cybereye rows (max one per side): 'keeps' (shared time, lowest id) is the
// valid placement; 'overflow' (shared time, highest id) and 'later' (later time, lowest id of all) are invalid.
describe('cloneInventory keeps the install tie-break order', () => {
  const SHARED = '2026-01-01T00:00:00.000Z';
  const LATER = '2026-01-02T00:00:00.000Z';

  function insertFixed(c: string, id: string, tag: string, acquiredAt: string): void {
    raw().prepare(`
      INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, 'cyberware:Cybereye', 'Cybereye', 'cyberware', ?, 1, 100, ?, 1, 'left')
    `).run(id, c, JSON.stringify({ ...CYBEREYE, tag }), acquiredAt);
  }

  function reasonsByTag(c: string): Record<string, string | undefined> {
    const rows = raw().prepare('SELECT * FROM character_inventory WHERE character_id = ?').all(c) as InventoryItem[];
    const states = readCyberware(rows, makeCyberwareLookup(CATALOG));
    const out: Record<string, string | undefined> = {};
    for (const r of rows) out[JSON.parse(r.item_data).tag] = states.find(s => s.id === r.id)?.inactiveReason;
    return out;
  }

  it('the same row keeps the valid placement after every clone', () => {
    const lib = insertCharacter();
    insertFixed(lib, '00000000-0000-4000-8000-000000000000', 'later', LATER);
    insertFixed(lib, '00000000-0000-4000-8000-000000000001', 'keeps', SHARED);
    insertFixed(lib, 'ffffffff-ffff-4fff-bfff-ffffffffffff', 'overflow', SHARED);
    const expected = { keeps: undefined, overflow: 'invalid_placement', later: 'invalid_placement' };
    expect(reasonsByTag(lib)).toEqual(expected);
    // Random ids would flip the shared-time pair half the time: 20 clones make a pass by chance ~1e-6.
    for (let i = 0; i < 20; i++) {
      const copy = insertCharacter();
      svc.cloneInventory(lib, copy);
      expect(reasonsByTag(copy)).toEqual(expected);
    }
  });
});
