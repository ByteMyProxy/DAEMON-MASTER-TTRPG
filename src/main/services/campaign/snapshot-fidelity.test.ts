import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { makeOlder } from './__fixtures__/olderSnapshot.js';
import { SessionManager } from './SessionManager.js';
import { CampaignManager } from './CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { EncounterService } from '../combat/EncounterService.js';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import type { WorldState } from '../../../shared/types/session.js';
import { updateJson } from '../../utils/json.js';
import Ajv from 'ajv';
import { SnapshotEnvelopeSchema } from '../../../shared/schemas/snapshot-envelope.js';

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
    'INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run('item-1', charId, 'pistol', 'Pistol', 'weapon', '{}', 1, 500, now, 0, null);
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

    // Associate charId with campaignId so saveSnapshot finds it via DB query
    db.getDatabase().prepare('UPDATE characters SET campaign_id = ? WHERE id = ?').run(campaignId, charId);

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

  it('a Critical Injury for a minute comes back only into the fight it was dealt in (#584)', async () => {
    const file = path.join(TEST_DIR, 'campaigns', campaignId, 'world-state.json');
    const encounters = new EncounterService(db);
    const fight = encounters.start(campaignId, 'V').encounter.id;
    const injury = { name: '[EXAMPLE] Dulled', effect: 'x', body_part: 'head', treated: false };
    const both = [injury, { ...injury, until: { encounter: fight, round: 21 } }];
    const world = JSON.parse(fs.readFileSync(file, 'utf-8'));
    fs.writeFileSync(file, JSON.stringify({ ...world, character: { ...world.character, critical_injuries: both } }));
    const snapshot = await sessionManager.saveSnapshot(campaignId, 'fight');
    const restored = async () => {
      await sessionManager.restoreSnapshot(snapshot.id, campaignId);
      return JSON.parse(fs.readFileSync(file, 'utf-8')).character.critical_injuries;
    };
    expect(await restored()).toEqual(both);
    encounters.end(campaignId);
    expect(await restored()).toEqual(both); // the fight is on again
    encounters.end(campaignId);
    makeOlder(TEST_DIR, snapshot.data_path);
    expect(await restored()).toEqual([injury]);
  });

  it('programs come back on their deck with their open hour; those of a snapshot from before the links go on the deck (#567)', async () => {
    const charId = '11111111-1111-1111-1111-111111111111';
    insertCharacter(db, charId);
    db.getDatabase().prepare('UPDATE characters SET campaign_id = ? WHERE id = ?').run(campaignId, charId);
    const insert = (id: string, data: object, equipped: number) => db.getDatabase().prepare(`
      INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, 'k', '[EXAMPLE]', 'programs', ?, 1, 100, 'now', ?, NULL)`).run(id, charId, JSON.stringify(data), equipped);
    const job = { installed_on: 'deck', deck_job: { kind: 'install', order: 1 } };
    insert('deck', { type: 'cyberdeck' }, 0);
    insert('linked', job, 1);
    insert('old', {}, 1); // equipped, no link: as before v47
    await sessionManager.startSession(campaignId);
    const snapshot = await sessionManager.saveSnapshot(campaignId, 'deck');
    db.getDatabase().prepare('DELETE FROM character_inventory').run();
    await sessionManager.restoreSnapshot(snapshot.id, campaignId);
    const rows = db.getDatabase().prepare('SELECT id, equipped, item_data FROM character_inventory ORDER BY id').all() as { id: string; equipped: number; item_data: string }[];
    expect(rows.map((r) => [r.id, r.equipped, JSON.parse(r.item_data)])).toEqual([
      ['deck', 0, { type: 'cyberdeck' }], ['linked', 1, job], ['old', 1, { installed_on: 'deck' }],
    ]);
  });

  it.each([['v2', 12.5, 10], ['v2', -2, 0], ['v1', 12.5, 10]])('#625: a %s snapshot with an old Reputation counter of %s still comes back, as level %s', async (kind, base, level) => {
    const snapshot = await sessionManager.saveSnapshot(campaignId, 'old');
    const file = path.join(TEST_DIR, snapshot.data_path);
    const envelope = JSON.parse(await fsp.readFile(file, 'utf8'));
    envelope.world_state.reputation = { base };
    await fsp.writeFile(file, JSON.stringify(kind === 'v1' ? envelope.world_state : envelope));
    await sessionManager.restoreSnapshot(snapshot.id, campaignId);
    const world = JSON.parse(await fsp.readFile(path.join(TEST_DIR, 'campaigns', campaignId, 'world-state.json'), 'utf8'));
    expect(world.reputation).toEqual({ base: level });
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

  // Test 4: No campaign character row — no inventory captured or restored
  it('skips inventory when no campaign character row exists', async () => {
    // DB has no characters row with campaign_id = campaignId (default campaign creation)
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

// Issue #288 (plan: .omc/02_plans/issue-288.md, Phase 2). Stubs: fail until snapshot_version 4 captures/restores `slot`
// and restore of a version < 4 envelope normalizes seeded cyberware rows with seededInstallColumns.
describe('snapshot cyberware install state (#288)', () => {
  const CHAR_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const CHAR_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const validateEnvelope = new Ajv().compile(SnapshotEnvelopeSchema);
  let snapCounter = 0;

  type Row = { id: string; character_id: string; equipped: number; slot: string | null };

  function assignA(): void {
    insertCharacter(db, CHAR_A);
    db.getDatabase().prepare('UPDATE characters SET campaign_id = ? WHERE id = ?').run(campaignId, CHAR_A);
  }

  function item(id: string, category: string, data: unknown, equipped: 0 | 1, opts: { slot?: string | null; acquired_at?: string; character_id?: string } = {}) {
    return {
      id,
      character_id: opts.character_id ?? CHAR_A,
      item_key: `k:${id}`,
      item_name: id,
      item_category: category,
      item_data: typeof data === 'string' ? data : JSON.stringify(data),
      quantity: 1,
      purchase_price: 100,
      acquired_at: opts.acquired_at ?? '2026-01-01T00:00:00.000Z',
      equipped,
      ...(opts.slot !== undefined ? { slot: opts.slot } : {}),
    };
  }

  function envelope(version: 2 | 3 | 4, items: unknown[], extra: Record<string, unknown> = {}) {
    return {
      snapshot_version: version,
      captured_at: new Date().toISOString(),
      world_state: BLANK_WORLD_STATE,
      session: null,
      messages: [],
      inventory: { character_id: CHAR_A, balance: 1000, items, transactions: [], wishlist: [] },
      ...extra,
    };
  }

  async function writeSnapshot(env: unknown): Promise<string> {
    const snap = await sessionManager.saveSnapshot(campaignId, `hand-${++snapCounter}`);
    await fsp.writeFile(path.join(TEST_DIR, snap.data_path), JSON.stringify(env));
    return snap.id;
  }

  async function restoreEnvelope(env: unknown): Promise<void> {
    const id = await writeSnapshot(env);
    await sessionManager.restoreSnapshot(id, campaignId);
  }

  function row(id: string): Row | undefined {
    return db.getDatabase().prepare('SELECT id, character_id, equipped, slot FROM character_inventory WHERE id = ?').get(id) as Row | undefined;
  }

  function count(table: string, charId: string): number {
    return (db.getDatabase().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE character_id = ?`).get(charId) as { n: number }).n;
  }

  it('rows of a snapshot go to the campaign it belongs to, whatever campaign the file names', async () => {
    const other = (await campaignManager.create({ name: 'Other', tone: 'gritty' })).id;
    const now = new Date().toISOString();
    const npc = { id: 'n1', campaign_id: other, name: '[EXAMPLE] Fixer', relationship: 'neutral', attitude_score: 0, created_by: 'player', pinned: 0, tags: '[]', created_at: now, updated_at: now };
    const pad = (o: object) => ({ organization: null, position: null, first_met: now, last_interaction: null, backstory: null, personality_traits: '[]', plot_hooks: '[]', favors_owed: 0, notes: null, stats: '{}', skills: '{}', ai_generated_at: null, ...o });
    await restoreEnvelope({
      ...envelope(4, []), inventory: null,
      npc_state: {
        npcs: [pad(npc)], npc_relations: [], npc_interactions: [],
        campaign_intel: [{ id: 'i1', campaign_id: other, source: 'manual', source_ref: null, description: '[EXAMPLE] Shard', estimated_value: null, loot_type: null, hot: 0, acquired_at: now, attributed_npc_id: null, attributed_at: null, resolved_at: null, created_at: now }],
      },
    });
    for (const table of ['npcs', 'campaign_intel']) {
      expect(db.getDatabase().prepare(`SELECT campaign_id FROM ${table}`).all()).toEqual([{ campaign_id: campaignId }]);
    }
  });

  it('brings back the Role and rank of an NPC; one from before v59 leaves them, a wrong rank is dropped (#615)', async () => {
    const raw = db.getDatabase();
    const read = () => raw.prepare("SELECT name, role, role_ability_rank FROM npcs WHERE id = 'n1'").get();
    raw.prepare("INSERT INTO npcs (id, campaign_id, name, relationship, first_met, role, role_ability_rank, created_at, updated_at) VALUES ('n1', ?, '[EXAMPLE] A', 'neutral', 'here', 'Fixer', 5, 'now', 'now')").run(campaignId);
    const snap = await sessionManager.saveSnapshot(campaignId, 'roles');
    const file = path.join(TEST_DIR, snap.data_path);
    raw.prepare("UPDATE npcs SET name = '[EXAMPLE] B', role = 'Solo', role_ability_rank = 2").run();
    await sessionManager.restoreSnapshot(snap.id, campaignId);
    expect(read()).toEqual({ name: '[EXAMPLE] A', role: 'Fixer', role_ability_rank: 5 });

    const env = JSON.parse(await fsp.readFile(file, 'utf8')) as { npc_state: { npcs: Record<string, unknown>[] } };
    const stored = env.npc_state.npcs[0];
    env.npc_state.npcs = [{ ...stored, role_ability_rank: 99 }];
    await fsp.writeFile(file, JSON.stringify(env));
    await sessionManager.restoreSnapshot(snap.id, campaignId);
    expect(read()).toMatchObject({ role: 'Fixer', role_ability_rank: null });

    const { role: _role, role_ability_rank: _rank, ...older } = stored;
    env.npc_state.npcs = [older];
    await fsp.writeFile(file, JSON.stringify(env));
    raw.prepare("UPDATE npcs SET role = 'Nomad', role_ability_rank = 3").run();
    await sessionManager.restoreSnapshot(snap.id, campaignId);
    expect(read()).toEqual({ name: '[EXAMPLE] A', role: 'Nomad', role_ability_rank: 3 });
  });

  it('brings back what an NPC keeps of a stat block; one from before v68 leaves it, a broken one is dropped (#634)', async () => {
    const raw = db.getDatabase();
    const read = () => (raw.prepare("SELECT stat_block FROM npcs WHERE id = 'n1'").get() as { stat_block: string | null }).stat_block;
    const block = (hp: number) => JSON.stringify({ block: '[EXAMPLE] Dock Rowdy', hp, armor: { name: 'Padded Vest', head: 0, body: 7 }, weapons: [{ name: 'Practice Baton', damage: '2d6' }] });
    const set = (json: string | null) => raw.prepare('UPDATE npcs SET stat_block = ?').run(json);
    raw.prepare("INSERT INTO npcs (id, campaign_id, name, relationship, first_met, created_at, updated_at) VALUES ('n1', ?, '[EXAMPLE] A', 'neutral', 'here', 'now', 'now')").run(campaignId);
    set(block(26));
    const snap = await sessionManager.saveSnapshot(campaignId, 'blocks');
    const file = path.join(TEST_DIR, snap.data_path);
    set(null);
    await sessionManager.restoreSnapshot(snap.id, campaignId);
    expect(JSON.parse(read()!)).toEqual(JSON.parse(block(26)));

    const env = JSON.parse(await fsp.readFile(file, 'utf8')) as { npc_state: { npcs: Record<string, unknown>[] } };
    const { stat_block: _block, ...older } = env.npc_state.npcs[0];
    env.npc_state.npcs = [older];
    await fsp.writeFile(file, JSON.stringify(env));
    set(block(31));
    await sessionManager.restoreSnapshot(snap.id, campaignId);
    expect(JSON.parse(read()!)).toEqual(JSON.parse(block(31)));

    env.npc_state.npcs = [{ ...older, stat_block: '{"hp":"lots"}' }];
    await fsp.writeFile(file, JSON.stringify(env));
    await sessionManager.restoreSnapshot(snap.id, campaignId);
    expect(read()).toBeNull();
  });

  it('a snapshot whose session id is a session of another campaign changes nothing there', async () => {
    const other = (await campaignManager.create({ name: 'Other', tone: 'gritty' })).id;
    const theirs = await sessionManager.startSession(other);
    db.getDatabase().prepare("UPDATE sessions SET name = 'theirs', ended_at = '2026-01-01' WHERE id = ?").run(theirs.id);
    const session = { id: theirs.id, campaign_id: campaignId, started_at: new Date().toISOString(), ended_at: null, summary: null, end_reason: null, name: 'mine', name_locked: 0, beat_chart: null };
    await expect(restoreEnvelope({ ...envelope(4, []), inventory: null, session })).rejects.toThrow();
    expect(db.getDatabase().prepare('SELECT name, ended_at FROM sessions WHERE id = ?').get(theirs.id)).toEqual({ name: 'theirs', ended_at: '2026-01-01' });
  });

  it('v4 round-trip keeps slot on a cyberware row', async () => {
    assignA();
    db.getDatabase().prepare(
      'INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('eye', CHAR_A, 'cyberware:Cybereye', 'Cybereye', 'cyberware', JSON.stringify({ name: 'Cybereye', humanity_loss: '2d6' }), 1, 100, '2026-01-01T00:00:00.000Z', 1, 'left');
    const snap = await sessionManager.saveSnapshot(campaignId, 'v4-roundtrip');
    const written = JSON.parse(await fsp.readFile(path.join(TEST_DIR, snap.data_path), 'utf8'));
    expect(written.snapshot_version).toBe(7);
    expect(written.inventory.items[0].slot).toBe('left');
    expect(validateEnvelope(written)).toBe(true);
    const { slot: _slot, ...noSlot } = written.inventory.items[0];
    expect(validateEnvelope({ ...written, inventory: { ...written.inventory, items: [noSlot] } })).toBe(true);

    db.getDatabase().prepare('UPDATE character_inventory SET equipped = 0, slot = NULL WHERE id = ?').run('eye');
    await sessionManager.restoreSnapshot(snap.id, campaignId);
    expect(row('eye')).toMatchObject({ equipped: 1, slot: 'left' });
  });

  it('v4 envelope with a slot value outside the enum is rejected', async () => {
    assignA();
    seedInventory(db, CHAR_A);
    const id = await writeSnapshot(envelope(4, [item('wing-item', 'cyberware', {}, 1, { slot: 'wing' })]));
    await expect(sessionManager.restoreSnapshot(id, campaignId)).rejects.toThrow('Invalid snapshot envelope');
    expect(row('item-1')).toMatchObject({ equipped: 0, slot: null });
    expect(row('wing-item')).toBeUndefined();
    // control: the same envelope with an enum slot is accepted
    await restoreEnvelope(envelope(4, [item('wing-item', 'cyberware', {}, 1, { slot: 'left' })]));
    expect(row('wing-item')).toMatchObject({ equipped: 1, slot: 'left' });
  });

  it('v4 restore drops a slot on the wrong category and keeps at most one equipped armor row per slot', async () => {
    assignA();
    const shield = { hp: 10, covers: ['body'] };
    await restoreEnvelope(envelope(4, [
      item('weapon', 'weapon', {}, 1, { slot: 'mount-1' }),
      item('glove', 'weapons', {}, 1, { slot: 'left' }), // #609: the arm a glove is on
      item('glove-off', 'weapons', {}, 0, { slot: 'left' }),
      item('cw', 'cyberware', {}, 1, { slot: 'shield' }),
      item('armor-right', 'armor', { sp: 11, covers: ['body'] }, 1, { slot: 'right' }),
      item('s1', 'armor', shield, 1, { slot: 'shield', acquired_at: '2026-01-01T00:00:00.000Z' }),
      item('s2', 'armor', shield, 1, { slot: 'shield', acquired_at: '2026-01-02T00:00:00.000Z' }),
      item('head-off', 'armor', { sp: 11, covers: ['head'] }, 0, { slot: 'head' }),
    ]));
    expect(row('weapon')).toMatchObject({ equipped: 1, slot: null });
    expect(row('glove')).toMatchObject({ equipped: 1, slot: 'left' });
    expect(row('glove-off')).toMatchObject({ equipped: 0, slot: null });
    expect(row('cw')).toMatchObject({ equipped: 1, slot: null });
    expect(row('armor-right')).toMatchObject({ slot: null });
    expect(row('s1')).toMatchObject({ equipped: 1, slot: 'shield' });
    expect(row('s2')).toMatchObject({ equipped: 0, slot: null });
    expect(row('head-off')).toMatchObject({ equipped: 0, slot: null });
  });

  it('v4 restore keeps equipped armor rows with a NULL slot (no dedupe on NULL)', async () => {
    assignA();
    await restoreEnvelope(envelope(4, [
      item('a1', 'armor', { sp: 11, covers: ['head', 'body'] }, 1, { slot: null }),
      item('a2', 'armor', { sp: 7, covers: ['head', 'body'] }, 1, { slot: null }),
    ]));
    expect(row('a1')).toMatchObject({ equipped: 1, slot: null });
    expect(row('a2')).toMatchObject({ equipped: 1, slot: null });
  });

  it("v4 restore keeps slot 'shield' only on a shield row", async () => {
    assignA();
    await restoreEnvelope(envelope(4, [
      item('not-shield', 'armor', { sp: 11, covers: ['body'] }, 1, { slot: 'shield' }),
      item('real-shield', 'armor', { hp: 10, covers: ['body'] }, 1, { slot: 'shield' }),
    ]));
    expect(row('not-shield')).toMatchObject({ equipped: 1, slot: null });
    expect(row('real-shield')).toMatchObject({ equipped: 1, slot: 'shield' });
  });

  it("equipped shields dedupe on key 'shield' whatever their slot (v3 and v4); NULL-slot non-shield armor is exempt", async () => {
    assignA();
    for (const version of [3, 4] as const) {
      const slotOpt = version === 4 ? { slot: null } : {};
      await restoreEnvelope(envelope(version, [
        item('h1', 'armor', { hp: 10 }, 1, { ...slotOpt, acquired_at: '2026-01-01T00:00:00.000Z' }),
        item('h2', 'armor', { hp: 10 }, 1, { ...slotOpt, acquired_at: '2026-01-02T00:00:00.000Z' }),
        item('a1', 'armor', { sp: 11, covers: ['head', 'body'] }, 1, slotOpt),
        item('a2', 'armor', { sp: 7, covers: ['head', 'body'] }, 1, slotOpt),
      ]));
      expect(row('h1')).toMatchObject({ equipped: 1, slot: 'shield' });
      expect(row('h2')).toMatchObject({ equipped: 0, slot: null });
      expect(row('a1')).toMatchObject({ equipped: 1, slot: null });
      expect(row('a2')).toMatchObject({ equipped: 1, slot: null });
    }
  });

  it('restore rejects an envelope whose inventory belongs to another character', async () => {
    assignA();
    seedInventory(db, CHAR_A);
    const other = await campaignManager.create({ name: 'Other', tone: 'gritty' });
    insertCharacter(db, CHAR_B);
    db.getDatabase().prepare('UPDATE characters SET campaign_id = ? WHERE id = ?').run(other.id, CHAR_B);
    db.getDatabase().prepare(
      'INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('b-item', CHAR_B, 'k', 'B Item', 'gear', '{}', 1, 1, '2026-01-01T00:00:00.000Z', 0);

    const session = await sessionManager.startSession(campaignId);
    db.getDatabase().prepare(
      'INSERT INTO messages (id, session_id, campaign_id, role, content, metadata_json, feedback_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('msg-keep', session.id, campaignId, 'player', 'hi', null, null, new Date().toISOString());

    const env = envelope(4, [item('evil', 'gear', {}, 0, { character_id: CHAR_B })], {
      session: { ...session, ended_at: null },
      messages: [],
    });
    (env.inventory as { character_id: string }).character_id = CHAR_B;
    const id = await writeSnapshot(env);
    const worldStatePath = path.join(TEST_DIR, 'campaigns', campaignId, 'world-state.json');
    await fsp.writeFile(worldStatePath, JSON.stringify({ facts: ['before-restore'] }));
    const sessionsBefore = db.getDatabase().prepare('SELECT id, ended_at FROM sessions WHERE campaign_id = ?').all(campaignId);

    await expect(sessionManager.restoreSnapshot(id, campaignId))
      .rejects.toThrow('Snapshot inventory does not belong to this campaign');

    expect(row('b-item')).toBeDefined();
    expect(row('evil')).toBeUndefined();
    expect(row('item-1')).toMatchObject({ character_id: CHAR_A });
    expect(count('character_transactions', CHAR_A)).toBe(1);
    expect(db.getDatabase().prepare('SELECT id, ended_at FROM sessions WHERE campaign_id = ?').all(campaignId)).toEqual(sessionsBefore);
    expect(db.getDatabase().prepare('SELECT id FROM messages WHERE session_id = ?').all(session.id)).toEqual([{ id: 'msg-keep' }]);
    expect(JSON.parse(await fsp.readFile(worldStatePath, 'utf8'))).toEqual({ facts: ['before-restore'] });
  });

  it('ownership check runs only when envelope.inventory is present: a no-character campaign restores', async () => {
    await restoreEnvelope({
      ...envelope(4, []),
      inventory: null,
      world_state: { ...BLANK_WORLD_STATE, npcs: [{ name: 'Rogue' }] },
    });
    const restored = JSON.parse(await fsp.readFile(path.join(TEST_DIR, 'campaigns', campaignId, 'world-state.json'), 'utf8'));
    expect(restored.npcs[0].name).toBe('Rogue');
    expect((db.getDatabase().prepare('SELECT COUNT(*) AS n FROM character_inventory').get() as { n: number }).n).toBe(0);
  });

  it('restore ignores per-row character_id and writes every row to the verified campaign character', async () => {
    assignA();
    const other = await campaignManager.create({ name: 'Other', tone: 'gritty' });
    insertCharacter(db, CHAR_B);
    db.getDatabase().prepare('UPDATE characters SET campaign_id = ? WHERE id = ?').run(other.id, CHAR_B);
    seedInventory(db, CHAR_B);
    db.getDatabase().prepare(
      'INSERT INTO character_wishlist (id, character_id, item_key, item_name, item_data, added_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('b-wish', CHAR_B, 'k:b', 'B Wish', '{}', '2026-01-01T00:00:00.000Z');
    const before = ['character_inventory', 'character_transactions', 'character_wishlist', 'character_money'].map(t => count(t, CHAR_B));

    const env = envelope(4, [item('x-item', 'gear', {}, 0, { character_id: CHAR_B })]);
    env.inventory.balance = 777;
    (env.inventory as { transactions: unknown[] }).transactions = [{
      id: 'x-tx', character_id: CHAR_B, type: 'adjustment', amount: 1, balance_after: 777, description: 'x', item_ids: null, created_at: '2026-01-01T00:00:00.000Z',
    }];
    (env.inventory as { wishlist: unknown[] }).wishlist = [{
      id: 'x-wish', character_id: CHAR_B, item_key: 'k:x', item_name: 'X', item_data: '{}', added_at: '2026-01-01T00:00:00.000Z',
    }];
    await restoreEnvelope(env);

    expect(row('x-item')).toMatchObject({ character_id: CHAR_A });
    expect((db.getDatabase().prepare('SELECT character_id FROM character_transactions WHERE id = ?').get('x-tx') as { character_id: string }).character_id).toBe(CHAR_A);
    expect((db.getDatabase().prepare('SELECT character_id FROM character_wishlist WHERE id = ?').get('x-wish') as { character_id: string }).character_id).toBe(CHAR_A);
    expect((db.getDatabase().prepare('SELECT balance FROM character_money WHERE character_id = ?').get(CHAR_A) as { balance: number }).balance).toBe(777);
    expect(['character_inventory', 'character_transactions', 'character_wishlist', 'character_money'].map(t => count(t, CHAR_B))).toEqual(before);
    expect((db.getDatabase().prepare('SELECT balance FROM character_money WHERE character_id = ?').get(CHAR_B) as { balance: number }).balance).toBe(1000);
  });

  it('v4 restore trusts the columns: an uninstalled seeded row stays uninstalled', async () => {
    assignA();
    db.getDatabase().prepare(
      'INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('seeded-eye', CHAR_A, 'cyberware:Cybereye', 'Cybereye', 'cyberware',
      JSON.stringify({ name: 'Cybereye', humanity_cost: 7, active: true, location: 'left' }), 1, 100, '2026-01-01T00:00:00.000Z', 0, null);
    const snap = await sessionManager.saveSnapshot(campaignId, 'v4-trust');
    await sessionManager.restoreSnapshot(snap.id, campaignId);
    expect(row('seeded-eye')).toMatchObject({ equipped: 0, slot: null });
  });

  it('v3 envelope: a seeded row installed_in Cybereye:left restores as equipped 1, slot left', async () => {
    assignA();
    await restoreEnvelope(envelope(3, [
      item('seeded-opt', 'cyberware', { humanity_cost: 3, installed_in: 'Cybereye:left' }, 0),
      item('market-eye', 'cyberware', { humanity_loss: '2d6' }, 1),
    ]));
    expect(row('seeded-opt')).toMatchObject({ equipped: 1, slot: 'left' });
    // #294: a pre-v4 non-seeded cyberware row has no captured side, so it restores owned but uninstalled.
    expect(row('market-eye')).toMatchObject({ equipped: 0, slot: null });
  });

  it('pre-v4 envelope: an equipped non-seeded cyberware row restores owned but uninstalled; seeded rows and v4 are unchanged', async () => {
    assignA();
    await restoreEnvelope(envelope(3, [
      item('market-cybereye', 'cyberware', { name: 'Cybereye', humanity_loss: '2d6' }, 1),
      item('wizard-eye', 'cyberware', { name: 'Cybereye', humanity_cost: 7, location: 'left' }, 1),
      item('gear-row', 'gear', {}, 1),
    ]));
    expect(row('market-cybereye')).toMatchObject({ equipped: 0, slot: null });
    expect(row('wizard-eye')).toMatchObject({ equipped: 1, slot: 'left' });
    expect(row('gear-row')).toMatchObject({ equipped: 1, slot: null });

    await restoreEnvelope(envelope(2, [item('market-v2', 'cyberware', { humanity_loss: '2d6' }, 1)]));
    expect(row('market-v2')).toMatchObject({ equipped: 0, slot: null });

    await restoreEnvelope(envelope(4, [
      item('market-v4', 'cyberware', { name: 'Cybereye', humanity_loss: '2d6' }, 1, { slot: 'right' }),
      item('market-v4-noslot', 'cyberware', { humanity_loss: '2d6' }, 1, { slot: null }),
    ]));
    expect(row('market-v4')).toMatchObject({ equipped: 1, slot: 'right' });
    expect(row('market-v4-noslot')).toMatchObject({ equipped: 1, slot: null });
  });

  it('chain: pre-V33 snapshot file -> DB upgrade -> restore gives the same columns as V33', async () => {
    assignA();
    const insert = db.getDatabase().prepare(
      'INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    const inactive = { humanity_cost: 2, active: false, location: 'right' };
    const eyeRight = { humanity_cost: 7, location: 'right' };
    insert.run('inactive', CHAR_A, 'k:i', 'Inactive', 'cyberware', JSON.stringify(inactive), 1, 1, '2026-01-01T00:00:00.000Z', 0, null);
    insert.run('eye-right', CHAR_A, 'k:e', 'Cybereye', 'cyberware', JSON.stringify(eyeRight), 1, 1, '2026-01-01T00:00:00.000Z', 1, null);
    db.getDatabase().prepare('DELETE FROM schema_version WHERE version >= 33').run();
    // A pre-#288 build wrote v3 envelopes from these pre-V33 columns (no slot key).
    const id = await writeSnapshot(envelope(3, [item('inactive', 'cyberware', inactive, 0), item('eye-right', 'cyberware', eyeRight, 1)]));

    db.close();
    db = new DatabaseService(TEST_DB);
    campaignManager = new CampaignManager(db, TEST_DIR);
    sessionManager = new SessionManager(db, campaignManager, TEST_DIR);
    const afterV33 = { inactive: row('inactive'), eye: row('eye-right') };
    expect(afterV33.inactive).toMatchObject({ equipped: 0, slot: null });
    expect(afterV33.eye).toMatchObject({ equipped: 1, slot: 'right' });

    await sessionManager.restoreSnapshot(id, campaignId);
    expect(row('inactive')).toEqual(afterV33.inactive);
    expect(row('eye-right')).toEqual(afterV33.eye);
  });
});

describe('world-state writes beside a running update (epic #675)', () => {
  it('an update already running cannot write its older copy over a restored snapshot', async () => {
    const snapshot = await sessionManager.saveSnapshot(campaignId, 'before-updates');
    const file = path.join(TEST_DIR, 'campaigns', campaignId, 'world-state.json');
    const touch = (i: number) => updateJson<WorldState>(file, (s) => ({ ...s, facts: [`late ${i}`] as never }), BLANK_WORLD_STATE, TEST_DIR);
    // Updates queued before the restore finish before its write, so the snapshot's own facts win.
    const updates = Array.from({ length: 30 }, (_, i) => touch(i));
    await sessionManager.restoreSnapshot(snapshot.id, campaignId);
    await Promise.all(updates);
    expect((JSON.parse(await fsp.readFile(file, 'utf-8')) as WorldState).facts).toEqual([]);
  });

  it('a failed inventory clone leaves no campaign character behind', async () => {
    const failing = new CampaignManager(db, TEST_DIR, { cloneInventory: () => { throw new Error('clone failed'); } } as never);
    const libraryId = '22222222-2222-4222-8222-222222222222';
    insertCharacter(db, libraryId);
    await expect(failing.assignCharacter(campaignId, { name: '[EXAMPLE] V', role: 'Solo' } as never, libraryId)).rejects.toThrow('clone failed');
    expect(db.getDatabase().prepare('SELECT COUNT(*) AS n FROM characters WHERE campaign_id = ?').get(campaignId)).toEqual({ n: 0 });
  });
});
