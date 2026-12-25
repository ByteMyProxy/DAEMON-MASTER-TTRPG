// Issue #293 (plan: .omc/02_plans/issue-293.md, Phase 2). Harness: snapshot-fidelity.test.ts ('snapshot cyberware install
// state (#288)' block: real DatabaseService/CampaignManager/SessionManager, character assigned to the campaign) plus an
// InventoryService over a temp expansionsDir with literal Cybereye/MicroOptics rows; the flags are set through
// InventoryService.markCyberwareDestroyed / replaceWithMedicalGrade (not raw SQL). All files live in a temp dir.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import Ajv from 'ajv';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService } from '../inventory/InventoryService.js';
import { CampaignManager } from './CampaignManager.js';
import { SessionManager } from './SessionManager.js';
import { SnapshotEnvelopeSchema } from '../../../shared/schemas/snapshot-envelope.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';

const CYBEREYE = { name: 'Cybereye', type: 'cyberoptics', cost: 100, install: 'clinic', humanity_loss: '7 (2d6)', foundational: true, slots_provided: 3, max_per_character: 2 };
const MICRO = { name: 'MicroOptics', type: 'cyberoptics', cost: 100, install: 'clinic', humanity_loss: '2 (1d6/2 Round up)', requires: 'Cybereye' };
const CHAR_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LIB = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

let root: string;
let db: DatabaseService;
let inventory: InventoryService;
let campaignManager: CampaignManager;
let sessionManager: SessionManager;
let campaignId: string;

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-condition-snapshot-'));
  db = new DatabaseService(path.join(root, 'test.sqlite'));
  const expansionsDir = path.join(root, 'expansions');
  fs.mkdirSync(expansionsDir);
  fs.writeFileSync(path.join(expansionsDir, 'cyberpunk-red.json'), JSON.stringify({ cyberware: [CYBEREYE, MICRO] }));
  const gds = new GameDataService(undefined, { expansionsDir });
  gds.init();
  inventory = new InventoryService(db, gds);
  campaignManager = new CampaignManager(db, root, inventory);
  sessionManager = new SessionManager(db, campaignManager, root);
  campaignId = (await campaignManager.create({ name: 'Condition Campaign', tone: 'gritty' })).id;
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const raw = () => db.getDatabase();

function insertCharacter(id: string, campaign: string | null): void {
  const now = new Date().toISOString();
  raw().prepare('INSERT INTO characters (id, name, role, data, created_at, updated_at, campaign_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, 'Test Char', 'Solo', '{}', now, now, campaign);
  raw().prepare('INSERT INTO character_money (character_id, balance, updated_at) VALUES (?, ?, ?)').run(id, 1000, now);
}

function insertEye(charId: string, id: string, slot: 'left' | 'right'): void {
  raw().prepare(
    'INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(id, charId, 'cyberware:Cybereye', 'Cybereye', 'cyberware', JSON.stringify(CYBEREYE), 1, 100, '2026-01-01T00:00:00.000Z', 1, slot);
}

type Row = { item_data: string; equipped: number; slot: string | null; purchase_price: number | null };
const rowOf = (id: string): Row =>
  raw().prepare('SELECT item_data, equipped, slot, purchase_price FROM character_inventory WHERE id = ?').get(id) as Row;

/** CHAR_A in the campaign: eye-l destroyed, eye-r medical-grade. */
function flaggedEyes(): void {
  insertCharacter(CHAR_A, campaignId);
  insertEye(CHAR_A, 'eye-l', 'left');
  insertEye(CHAR_A, 'eye-r', 'right');
  inventory.markCyberwareDestroyed(CHAR_A, 'eye-l');
  inventory.markCyberwareDestroyed(CHAR_A, 'eye-r');
  inventory.replaceWithMedicalGrade(CHAR_A, 'eye-r');
}

describe('destroyed / medical-grade state across snapshots and assignment (#293)', () => {
  it('snapshot save -> change -> restore brings back both flags and the install columns', async () => {
    flaggedEyes();
    const snap = await sessionManager.saveSnapshot(campaignId, 'condition');
    raw().prepare("UPDATE character_inventory SET item_data = json_remove(item_data, '$.destroyed') WHERE id = 'eye-l'").run(); // repaired
    inventory.uninstallCyberware(CHAR_A, 'eye-r');
    expect(JSON.parse(rowOf('eye-l').item_data).destroyed).toBeUndefined();
    expect(rowOf('eye-r').equipped).toBe(0);

    await sessionManager.restoreSnapshot(snap.id, campaignId);
    const l = rowOf('eye-l');
    expect(JSON.parse(l.item_data).destroyed).toBe(true);
    expect(l).toMatchObject({ equipped: 1, slot: 'left' });
    const r = rowOf('eye-r');
    expect(JSON.parse(r.item_data).medical_grade).toBe(true);
    expect(r).toMatchObject({ equipped: 1, slot: 'right', purchase_price: 50 });
  });

  it('the envelope version is unchanged', async () => {
    flaggedEyes();
    const snap = await sessionManager.saveSnapshot(campaignId, 'condition-version');
    const written = JSON.parse(await fsp.readFile(path.join(root, snap.data_path), 'utf8'));
    expect(written.snapshot_version).toBe(5);
    expect(new Ajv().compile(SnapshotEnvelopeSchema)(written)).toBe(true);
  });

  it('assigning a library character to a campaign carries the flags (cloneInventory)', async () => {
    insertCharacter(LIB, null);
    insertEye(LIB, 'lib-eye', 'left');
    inventory.markCyberwareDestroyed(LIB, 'lib-eye');
    const character = { name: 'Test Char', role: 'Solo' } as unknown as CyberpunkCharacter;
    await campaignManager.assignCharacter(campaignId, character, LIB);
    const copy = raw().prepare(
      `SELECT ci.item_data, ci.equipped, ci.slot FROM character_inventory ci JOIN characters c ON c.id = ci.character_id
       WHERE c.campaign_id = ? AND ci.item_name = 'Cybereye'`
    ).all(campaignId) as Row[];
    expect(copy).toHaveLength(1);
    expect(JSON.parse(copy[0].item_data).destroyed).toBe(true);
    expect(copy[0]).toMatchObject({ equipped: 1, slot: 'left' });
  });
});
