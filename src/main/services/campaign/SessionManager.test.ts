import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SessionManager } from './SessionManager.js';
import { CampaignManager } from './CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';

const TEST_DIR = './test-data-session';
const TEST_DB = path.join(TEST_DIR, 'test.sqlite');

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

  // Create a test campaign
  const campaign = await campaignManager.create({ name: 'Test Campaign', tone: 'gritty' });
  campaignId = campaign.id;
});

afterEach(() => {
  db.close();
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true });
  }
});

describe('SessionManager - sessions', () => {
  it('starts a session', async () => {
    const session = await sessionManager.startSession(campaignId);

    expect(session.id).toBeTruthy();
    expect(session.campaign_id).toBe(campaignId);
    expect(session.started_at).toBeTruthy();
    expect(session.ended_at).toBeNull();
    expect(session.summary).toBeNull();
  });

  it('updates campaign last_played on session start', async () => {
    await sessionManager.startSession(campaignId);
    const campaign = await campaignManager.get(campaignId);

    expect(campaign!.last_played).toBeTruthy();
  });

  it('ends a session with summary', async () => {
    const session = await sessionManager.startSession(campaignId);
    await sessionManager.endSession(session.id, 'Explored Night City');

    const ended = db.getDatabase().prepare(
      'SELECT * FROM sessions WHERE id = ?'
    ).get(session.id) as any;

    expect(ended.ended_at).toBeTruthy();
    expect(ended.summary).toBe('Explored Night City');
  });

  it('increments session count on end', async () => {
    const session = await sessionManager.startSession(campaignId);
    await sessionManager.endSession(session.id, 'Done');

    const campaign = await campaignManager.get(campaignId);
    expect(campaign!.session_count).toBe(1);
  });

  it('does not increment session_count for new_chat end_reason', async () => {
    const session = await sessionManager.startSession(campaignId);
    await sessionManager.endSession(session.id, '', 'new_chat');

    const campaign = await campaignManager.get(campaignId);
    expect(campaign!.session_count).toBe(0);
  });

  it('stores end_reason on session end', async () => {
    const session = await sessionManager.startSession(campaignId);
    await sessionManager.endSession(session.id, 'summary', 'new_chat');

    const row = db.getDatabase().prepare('SELECT end_reason FROM sessions WHERE id = ?').get(session.id) as { end_reason: string };
    expect(row.end_reason).toBe('new_chat');
  });

  it('includes new fields in startSession result', async () => {
    const session = await sessionManager.startSession(campaignId);
    expect(session.end_reason).toBeNull();
    expect(session.name).toBeNull();
    expect(session.name_locked).toBe(false);
  });

  it('getActiveSession returns the active session', async () => {
    const session = await sessionManager.startSession(campaignId);
    const active = await sessionManager.getActiveSession(campaignId);
    expect(active?.id).toBe(session.id);
  });

  it('getActiveSession returns null after session ended', async () => {
    const session = await sessionManager.startSession(campaignId);
    await sessionManager.endSession(session.id, '');
    const active = await sessionManager.getActiveSession(campaignId);
    expect(active).toBeNull();
  });

  it('listSessions returns all sessions for a campaign', async () => {
    const s1 = await sessionManager.startSession(campaignId);
    await sessionManager.endSession(s1.id, '');
    const s2 = await sessionManager.startSession(campaignId);

    const list = await sessionManager.listSessions(campaignId);
    expect(list.length).toBe(2);
    const ids = list.map(s => s.id);
    expect(ids).toContain(s1.id);
    expect(ids).toContain(s2.id);
  });

  it('renameSession locks name', async () => {
    const session = await sessionManager.startSession(campaignId);
    await sessionManager.renameSession(session.id, 'My Session');

    const s = await sessionManager.getSession(session.id);
    expect(s?.name).toBe('My Session');
    expect(s?.name_locked).toBe(true);
  });

  it('autoNameSession respects name_locked', async () => {
    const session = await sessionManager.startSession(campaignId);
    await sessionManager.renameSession(session.id, 'Locked Name');
    await sessionManager.autoNameSession(session.id, 'Auto Name');

    const s = await sessionManager.getSession(session.id);
    expect(s?.name).toBe('Locked Name');
  });

  it('autoNameSession sets name when not locked', async () => {
    const session = await sessionManager.startSession(campaignId);
    await sessionManager.autoNameSession(session.id, 'Auto Name');

    const s = await sessionManager.getSession(session.id);
    expect(s?.name).toBe('Auto Name');
  });

  it('throws on session start with nonexistent campaign', async () => {
    await expect(
      sessionManager.startSession('nonexistent')
    ).rejects.toThrow('not found');
  });

  it('throws on ending nonexistent session', async () => {
    await expect(
      sessionManager.endSession('nonexistent', 'summary')
    ).rejects.toThrow('not found');
  });
});

describe('SessionManager - security', () => {
  it('rejects snapshot names with path separators', async () => {
    await expect(
      sessionManager.saveSnapshot(campaignId, '../evil')
    ).rejects.toThrow('invalid characters');
  });

  it('rejects snapshot names with null bytes', async () => {
    await expect(
      sessionManager.saveSnapshot(campaignId, 'test\0name')
    ).rejects.toThrow('invalid characters');
  });

  it('rejects oversized snapshot names', async () => {
    await expect(
      sessionManager.saveSnapshot(campaignId, 'a'.repeat(101))
    ).rejects.toThrow('1-100 characters');
  });

  it('rejects empty snapshot names', async () => {
    await expect(
      sessionManager.saveSnapshot(campaignId, '')
    ).rejects.toThrow('1-100 characters');
  });

  it('rejects oversized session summaries', async () => {
    const session = await sessionManager.startSession(campaignId);
    await expect(
      sessionManager.endSession(session.id, 'x'.repeat(5001))
    ).rejects.toThrow('5000 characters');
  });
});

describe('SessionManager - snapshots', () => {
  it('saves a snapshot', async () => {
    const snapshot = await sessionManager.saveSnapshot(campaignId, 'quicksave');

    expect(snapshot.id).toBeTruthy();
    expect(snapshot.campaign_id).toBe(campaignId);
    expect(snapshot.name).toBe('quicksave');
    expect(snapshot.data_path).toContain('saves');
  });

  it('creates snapshot file on disk', async () => {
    const snapshot = await sessionManager.saveSnapshot(campaignId, 'save1');
    const fullPath = path.join(TEST_DIR, snapshot.data_path);
    expect(fs.existsSync(fullPath)).toBe(true);
  });

  it('restores snapshot to world state', async () => {
    // Modify world state first
    const campaignDir = path.join(TEST_DIR, 'campaigns', campaignId);
    const worldStatePath = path.join(campaignDir, 'world-state.json');

    // Save snapshot of initial state
    const snapshot = await sessionManager.saveSnapshot(campaignId, 'before-change');

    // Modify the world state
    const modified = {
      character: { name: 'V' },
      npcs: [{ name: 'Johnny' }],
      locations: [],
      facts: ['fact1'],
      reputation: { base: 10 },
      corpo_heat: { level: 5, decay: 0.1 }
    };
    await fsp.writeFile(worldStatePath, JSON.stringify(modified));

    // Restore snapshot
    await sessionManager.restoreSnapshot(snapshot.id, campaignId);

    // Verify world state was restored
    const restored = JSON.parse(await fsp.readFile(worldStatePath, 'utf8'));
    expect(restored.character).toBeNull();
    expect(restored.npcs).toEqual([]);
  });

  it('rejects invalid snapshot data on restore', async () => {
    // Create a snapshot with valid data first
    const snapshot = await sessionManager.saveSnapshot(campaignId, 'valid');

    // Corrupt the snapshot file with invalid data
    const snapshotPath = path.join(TEST_DIR, snapshot.data_path);
    await fsp.writeFile(snapshotPath, JSON.stringify({ invalid: 'data' }));

    // Restore should fail validation
    await expect(
      sessionManager.restoreSnapshot(snapshot.id, campaignId)
    ).rejects.toThrow(/^Invalid snapshot$/);
    await fsp.writeFile(snapshotPath, '{"secret');
    await expect(sessionManager.restoreSnapshot(snapshot.id, campaignId)).rejects.toThrow('Snapshot data not found');
  });

  it('a snapshot whose row cannot be written leaves no file', async () => {
    const saves = path.join(TEST_DIR, 'campaigns', campaignId, 'saves');
    const before = await fsp.readdir(saves).catch(() => []);
    db.getDatabase().exec("CREATE TRIGGER no_row BEFORE INSERT ON snapshots BEGIN SELECT RAISE(ABORT, 'no'); END");
    await expect(sessionManager.saveSnapshot(campaignId, 'gone')).rejects.toThrow('no');
    db.getDatabase().exec('DROP TRIGGER no_row');
    expect(await fsp.readdir(saves)).toEqual(before);
  });

  it('lists snapshots for a campaign', async () => {
    await sessionManager.saveSnapshot(campaignId, 'save1');
    await sessionManager.saveSnapshot(campaignId, 'save2');

    const snapshots = await sessionManager.listSnapshots(campaignId);
    expect(snapshots).toHaveLength(2);
  });

  it('throws on snapshot with nonexistent campaign', async () => {
    await expect(
      sessionManager.saveSnapshot('nonexistent', 'test')
    ).rejects.toThrow('not found');
  });

  it('throws on restoring nonexistent snapshot', async () => {
    await expect(
      sessionManager.restoreSnapshot('nonexistent', campaignId)
    ).rejects.toThrow('not found');
  });

  it('round-trips beat_chart through save and restore', async () => {
    const session = await sessionManager.startSession(campaignId);
    const chart = JSON.stringify({
      beats: [
        { type: 'hook', subtype: 'ambush', summary: 'Gang hits the crew.', completed: true },
        { type: 'climax', subtype: 'showdown', summary: 'The last fight.', completed: false, kind: 'Final Battle' },
        { type: 'resolution', subtype: 'aftermath', summary: 'Everybody gets home.', completed: false, kind: 'Happy Ending' },
      ],
      current_index: 1,
      session_start_iso: '2026-03-27T00:00:00.000Z',
    });

    // Write beat_chart directly to the session row
    const rawDb = db.getDatabase();
    rawDb.prepare('UPDATE sessions SET beat_chart = ? WHERE id = ?').run(chart, session.id);

    // Save snapshot (captures active session including beat_chart)
    const snapshot = await sessionManager.saveSnapshot(campaignId, 'with-chart');

    // Clear the beat_chart
    rawDb.prepare('UPDATE sessions SET beat_chart = NULL WHERE id = ?').run(session.id);
    const cleared = rawDb.prepare('SELECT beat_chart FROM sessions WHERE id = ?').get(session.id) as { beat_chart: string | null };
    expect(cleared.beat_chart).toBeNull();

    // #632: a file can hold anything; only what a chart may have comes back
    const file = path.join(TEST_DIR, snapshot.data_path);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('\\"current_index\\":1', '\\"extra\\":\\"[EXAMPLE]\\",\\"current_index\\":1'));
    expect(fs.readFileSync(file, 'utf8')).toContain('[EXAMPLE]');

    // Restore snapshot — beat_chart must be recovered
    await sessionManager.restoreSnapshot(snapshot.id, campaignId);

    const restored = rawDb.prepare('SELECT beat_chart FROM sessions WHERE id = ?').get(session.id) as { beat_chart: string | null };
    expect(restored.beat_chart).toBe(chart);
  });
});
