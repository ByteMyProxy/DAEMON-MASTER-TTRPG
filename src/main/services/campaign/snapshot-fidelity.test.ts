import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SessionManager } from './SessionManager.js';
import { CampaignManager } from './CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { writeJsonAtomic } from '../../utils/json.js';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import type { WorldState } from '../../../shared/types/session.js';

const TEST_DIR = './test-data-snapshot-fidelity';
const TEST_DB = path.join(TEST_DIR, 'test.sqlite');

const BLANK_WORLD_STATE: WorldState = {
  character: null,
  npcs: [],
  locations: [],
  facts: [],
  reputation: { base: 0 },
  corpo_heat: { level: 0, decay: 0.1 }
};

function insertCharacter(db: DatabaseService, id: string) {
  const now = new Date().toISOString();
  db.getDatabase().prepare(
    'INSERT INTO characters (id, name, role, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, 'Test Char', 'Solo', '{}', now, now);
}

function seedInventory(db: DatabaseService, charId: string) {
  const now = new Date().toISOString();
  db.getDatabase().prepare(
    'INSERT INTO character_money (character_id, balance, updated_at) VALUES (?, ?, ?)'
  ).run(charId, 1000, now);
  db.getDatabase().prepare(
    'INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run('item-1', charId, 'pistol', 'Pistol', 'weapon', '{}', 1, 500, now, 0);
  db.getDatabase().prepare(
    'INSERT INTO character_transactions (id, character_id, type, amount, balance_after, description, item_ids, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run('tx-1', charId, 'purchase', -500, 500, 'Bought pistol', null, now);
}

let db: DatabaseService;
let campaignManager: CampaignManager;
let sessionManager: SessionManager;
let campaignId: string;

beforeEach(async () => {
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true });
  }
  fs.mkdirSync(TEST_DIR, { recursive: true });
  db = new DatabaseService(TEST_DB);
  campaignManager = new CampaignManager(db, TEST_DIR);
  sessionManager = new SessionManager(db, campaignManager, TEST_DIR);

  const campaign = await campaignManager.create({ name: 'Fidelity Campaign', tone: 'gritty' });
  campaignId = campaign.id;
});

afterEach(() => {
  db.close();
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true });
  }
});

describe('Snapshot fidelity', () => {
  // Test 1: V2 round-trip — messages and inventory survive save/restore
  it('V2 round-trip: restores messages and inventory', async () => {
    const charId = '11111111-1111-1111-1111-111111111111';
    insertCharacter(db, charId);
    seedInventory(db, charId);

    // Write world-state with library_character_id so saveSnapshot captures inventory
    const worldState: WorldState = { ...BLANK_WORLD_STATE, library_character_id: charId };
    const campaignDir = path.join(TEST_DIR, 'campaigns', campaignId);
    await writeJsonAtomic(path.join(campaignDir, 'world-state.json'), worldState, TEST_DIR);

    // Start a session and insert two messages
    const session = await sessionManager.startSession(campaignId);
    const now = new Date().toISOString();
    db.getDatabase().prepare(
      'INSERT INTO messages (id, session_id, campaign_id, role, content, metadata_json, feedback_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('msg-1', session.id, campaignId, 'player', 'Hello GM', null, null, now);
    db.getDatabase().prepare(
      'INSERT INTO messages (id, session_id, campaign_id, role, content, metadata_json, feedback_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('msg-2', session.id, campaignId, 'assistant', 'Greetings, runner', null, null, now);

    const snapshot = await sessionManager.saveSnapshot(campaignId, 'roundtrip');

    // Wipe messages and inventory to prove restore brings them back
    db.getDatabase().prepare('DELETE FROM messages WHERE session_id = ?').run(session.id);
    db.getDatabase().prepare('DELETE FROM character_inventory WHERE character_id = ?').run(charId);
    db.getDatabase().prepare('DELETE FROM character_transactions WHERE character_id = ?').run(charId);
    db.getDatabase().prepare('DELETE FROM character_money WHERE character_id = ?').run(charId);

    await sessionManager.restoreSnapshot(snapshot.id, campaignId);

    const restoredMessages = db.getDatabase().prepare(
      'SELECT id FROM messages WHERE session_id = ? ORDER BY created_at ASC'
    ).all(session.id) as { id: string }[];
    expect(restoredMessages.map(m => m.id)).toEqual(['msg-1', 'msg-2']);

    const money = db.getDatabase().prepare(
      'SELECT balance FROM character_money WHERE character_id = ?'
    ).get(charId) as { balance: number };
    expect(money.balance).toBe(1000);

    const items = db.getDatabase().prepare(
      'SELECT id FROM character_inventory WHERE character_id = ?'
    ).all(charId) as { id: string }[];
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe('item-1');

    const txs = db.getDatabase().prepare(
      'SELECT id FROM character_transactions WHERE character_id = ?'
    ).all(charId) as { id: string }[];
    expect(txs).toHaveLength(1);
  });

  // Test 2: Session clobber — sessions started after the snapshot are deleted on restore
  it('session clobber: removes sessions that started after captured_at', async () => {
    const session1 = await sessionManager.startSession(campaignId);
    await sessionManager.endSession(session1.id, 'First session');

    const snapshot = await sessionManager.saveSnapshot(campaignId, 'pre-clobber');
    const capturedAt = snapshot.created_at;

    // Insert a session that started after the snapshot
    const futureTime = new Date(new Date(capturedAt).getTime() + 2000).toISOString();
    const postSnapshotId = 'post-snap-session-1';
    db.getDatabase().prepare(
      'INSERT INTO sessions (id, campaign_id, started_at, ended_at, summary, end_reason, name, name_locked) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(postSnapshotId, campaignId, futureTime, null, null, null, null, 0);

    await sessionManager.restoreSnapshot(snapshot.id, campaignId);

    const postSession = db.getDatabase().prepare('SELECT id FROM sessions WHERE id = ?').get(postSnapshotId);
    expect(postSession).toBeUndefined();
  });

  // Test 3: Pre-snapshot session preservation — sessions before snapshot are kept
  it('session clobber: preserves sessions that started before captured_at', async () => {
    // Session started before snapshot
    const earlySession = await sessionManager.startSession(campaignId);
    await sessionManager.endSession(earlySession.id, 'Early');

    const snapshot = await sessionManager.saveSnapshot(campaignId, 'preservation');
    const capturedAt = snapshot.created_at;

    // Insert a session that started after the snapshot
    const futureTime = new Date(new Date(capturedAt).getTime() + 2000).toISOString();
    const postSnapshotId = 'post-snap-session-2';
    db.getDatabase().prepare(
      'INSERT INTO sessions (id, campaign_id, started_at, ended_at, summary, end_reason, name, name_locked) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(postSnapshotId, campaignId, futureTime, null, null, null, null, 0);

    await sessionManager.restoreSnapshot(snapshot.id, campaignId);

    // Early session still exists
    const kept = db.getDatabase().prepare('SELECT id FROM sessions WHERE id = ?').get(earlySession.id);
    expect(kept).toBeDefined();

    // Post-snapshot session is gone
    const removed = db.getDatabase().prepare('SELECT id FROM sessions WHERE id = ?').get(postSnapshotId);
    expect(removed).toBeUndefined();
  });

  // Test 4: Null library_character_id — no inventory captured or restored
  it('skips inventory when library_character_id is null', async () => {
    // world-state.json has no library_character_id (default campaign creation)
    const snapshot = await sessionManager.saveSnapshot(campaignId, 'no-inventory');

    // Should not throw — just restores world-state.json with no inventory operations
    await expect(sessionManager.restoreSnapshot(snapshot.id, campaignId)).resolves.toBeUndefined();

    const worldStatePath = path.join(TEST_DIR, 'campaigns', campaignId, 'world-state.json');
    const restored = JSON.parse(await fsp.readFile(worldStatePath, 'utf8'));
    expect(restored.character).toBeNull();
    expect(restored.npcs).toEqual([]);
  });

  // Test 5: V1 backward compatibility — raw WorldState JSON without snapshot_version
  it('restores V1 snapshot (raw WorldState) without error', async () => {
    const snapshot = await sessionManager.saveSnapshot(campaignId, 'v1-compat');
    const snapshotPath = path.join(TEST_DIR, snapshot.data_path);

    // Overwrite with raw WorldState (v1 format — no snapshot_version key)
    const v1State: WorldState = {
      character: null,
      npcs: [{ name: 'Johnny Silverhand' }],
      locations: [],
      facts: [],
      reputation: { base: 5 },
      corpo_heat: { level: 0, decay: 0.1 }
    };
    await fsp.writeFile(snapshotPath, JSON.stringify(v1State));

    await sessionManager.restoreSnapshot(snapshot.id, campaignId);

    const worldStatePath = path.join(TEST_DIR, 'campaigns', campaignId, 'world-state.json');
    const restored = JSON.parse(await fsp.readFile(worldStatePath, 'utf8'));
    expect(restored.npcs).toHaveLength(1);
    expect(restored.npcs[0].name).toBe('Johnny Silverhand');
    expect(restored.reputation.base).toBe(5);
  });

  // Test 6: Delete — positive (own campaign) and negative (wrong campaign IDOR)
  it('deleteSnapshot: deletes file and DB row when campaign matches', async () => {
    const snapshot = await sessionManager.saveSnapshot(campaignId, 'to-delete');
    const snapshotFilePath = path.join(TEST_DIR, snapshot.data_path);
    expect(fs.existsSync(snapshotFilePath)).toBe(true);

    await sessionManager.deleteSnapshot(snapshot.id, campaignId);

    expect(fs.existsSync(snapshotFilePath)).toBe(false);
    const row = db.getDatabase().prepare('SELECT id FROM snapshots WHERE id = ?').get(snapshot.id);
    expect(row).toBeUndefined();
  });

  it('deleteSnapshot: rejects when campaignId does not match (IDOR)', async () => {
    const snapshot = await sessionManager.saveSnapshot(campaignId, 'idor-delete');
    const otherCampaign = await campaignManager.create({ name: 'Other Campaign', tone: 'gritty' });

    await expect(
      sessionManager.deleteSnapshot(snapshot.id, otherCampaign.id)
    ).rejects.toThrow('not found');
  });

  // Test 7: Oversized snapshot file rejection
  it('rejects snapshot file exceeding 50MB', async () => {
    const snapshot = await sessionManager.saveSnapshot(campaignId, 'big-file');
    const snapshotFilePath = path.join(TEST_DIR, snapshot.data_path);

    // Write 51MB of zeros to trigger the size guard
    const fiftyOneMB = 51 * 1024 * 1024;
    await fsp.writeFile(snapshotFilePath, Buffer.alloc(fiftyOneMB));

    await expect(
      sessionManager.restoreSnapshot(snapshot.id, campaignId)
    ).rejects.toThrow('too large');
  });

  // Test 8: Invalid captured_at rejection
  it('rejects snapshot with invalid captured_at timestamp', async () => {
    const snapshot = await sessionManager.saveSnapshot(campaignId, 'bad-date');
    const snapshotFilePath = path.join(TEST_DIR, snapshot.data_path);

    const badEnvelope = {
      snapshot_version: 2,
      captured_at: 'not-a-valid-date',
      world_state: BLANK_WORLD_STATE,
      session: null,
      messages: [],
      inventory: null
    };
    await fsp.writeFile(snapshotFilePath, JSON.stringify(badEnvelope));

    await expect(
      sessionManager.restoreSnapshot(snapshot.id, campaignId)
    ).rejects.toThrow('Invalid captured_at');
  });

  // Test 9: Cross-campaign restore rejection (IDOR)
  it('rejects restore when campaignId does not match snapshot owner', async () => {
    const snapshot = await sessionManager.saveSnapshot(campaignId, 'idor-restore');
    const otherCampaign = await campaignManager.create({ name: 'IDOR Campaign', tone: 'gritty' });

    await expect(
      sessionManager.restoreSnapshot(snapshot.id, otherCampaign.id)
    ).rejects.toThrow('not found');
  });
});
