import { v4 as uuidv4 } from 'uuid';
import path from 'path';
import Ajv from 'ajv';
import { DatabaseService } from '../database/sqlite.js';
import { CampaignManager } from './CampaignManager.js';
import { writeJsonAtomic, readJson } from '../../utils/json.js';
import { ValidationError, NotFoundError } from '../../../shared/errors.js';
import { WorldStateSchema } from '../../../shared/schemas/world-state.js';
import type { Session, Snapshot, WorldState } from '../../../shared/types/session.js';

// M-1: Compile validator once at module level, not per request
const ajv = new Ajv();
const validateWorldState = ajv.compile(WorldStateSchema);

export class SessionManager {
  private db: DatabaseService;
  private campaignManager: CampaignManager;
  private dataDir: string;

  constructor(
    db: DatabaseService,
    campaignManager: CampaignManager,
    dataDir: string = './data'
  ) {
    this.db = db;
    this.campaignManager = campaignManager;
    this.dataDir = dataDir;
  }

  async startSession(campaignId: string): Promise<Session> {
    const campaign = await this.campaignManager.get(campaignId);
    if (!campaign) {
      throw new NotFoundError('Campaign');
    }

    const session: Session = {
      id: uuidv4(),
      campaign_id: campaignId,
      started_at: new Date().toISOString(),
      ended_at: null,
      summary: null
    };

    const stmt = this.db.getDatabase().prepare(`
      INSERT INTO sessions (id, campaign_id, started_at, ended_at, summary)
      VALUES (?, ?, ?, ?, ?)
    `);
    stmt.run(session.id, session.campaign_id, session.started_at, session.ended_at, session.summary);

    const updateStmt = this.db.getDatabase().prepare(
      'UPDATE campaigns SET last_played = ? WHERE id = ?'
    );
    updateStmt.run(session.started_at, campaignId);

    return session;
  }

  async endSession(sessionId: string, summary: string): Promise<void> {
    if (summary && summary.length > 5000) {
      throw new ValidationError('Session summary must be ≤5000 characters');
    }

    const session = this.db.getDatabase().prepare(
      'SELECT campaign_id FROM sessions WHERE id = ?'
    ).get(sessionId) as { campaign_id: string } | undefined;

    if (!session) {
      throw new NotFoundError('Session');
    }

    const stmt = this.db.getDatabase().prepare(`
      UPDATE sessions SET ended_at = ?, summary = ? WHERE id = ?
    `);
    stmt.run(new Date().toISOString(), summary, sessionId);

    this.db.getDatabase().prepare(
      'UPDATE campaigns SET session_count = session_count + 1 WHERE id = ?'
    ).run(session.campaign_id);
  }

  async saveSnapshot(campaignId: string, name: string): Promise<Snapshot> {
    if (!name || name.length < 1 || name.length > 100) {
      throw new ValidationError('Snapshot name must be 1-100 characters');
    }
    if (name.includes('/') || name.includes('\\') || name.includes('..') || name.includes('\0')) {
      throw new ValidationError('Snapshot name contains invalid characters');
    }

    const campaign = await this.campaignManager.get(campaignId);
    if (!campaign) {
      throw new NotFoundError('Campaign');
    }

    const campaignDir = path.join(this.dataDir, 'campaigns', campaignId); // nosemgrep: path-join-resolve-traversal -- campaignId validated by DB lookup above; readJson/writeJsonAtomic enforce containment via validatePath
    const worldState = await readJson<WorldState>(
      path.join(campaignDir, 'world-state.json'), // nosemgrep: path-join-resolve-traversal
      { character: null, npcs: [], locations: [], facts: [], reputation: { base: 0 }, corpo_heat: { level: 0, decay: 0.1 } },
      this.dataDir
    );

    const timestamp = new Date().toISOString().replace(/:/g, '-');
    const snapshotId = uuidv4();
    const filename = `${timestamp}_${name}.json`;
    const snapshotPath = path.join(campaignDir, 'saves', filename); // nosemgrep: path-join-resolve-traversal -- filename uses ISO timestamp + name validated (no /\.. chars) above; writeJsonAtomic enforces containment
    const relativePath = path.join('campaigns', campaignId, 'saves', filename); // nosemgrep: path-join-resolve-traversal

    await writeJsonAtomic(snapshotPath, worldState, this.dataDir);

    const snapshot: Snapshot = {
      id: snapshotId,
      campaign_id: campaignId,
      name,
      created_at: new Date().toISOString(),
      data_path: relativePath
    };

    const stmt = this.db.getDatabase().prepare(`
      INSERT INTO snapshots (id, campaign_id, name, created_at, data_path)
      VALUES (?, ?, ?, ?, ?)
    `);
    stmt.run(snapshot.id, snapshot.campaign_id, snapshot.name, snapshot.created_at, snapshot.data_path);

    return snapshot;
  }

  // TIER 1 Fix #5 - Snapshot Validation with ajv
  async restoreSnapshot(snapshotId: string): Promise<void> {
    const snapshot = this.db.getDatabase().prepare(
      'SELECT * FROM snapshots WHERE id = ?'
    ).get(snapshotId) as Snapshot | undefined;

    if (!snapshot) {
      throw new NotFoundError('Snapshot');
    }

    const snapshotPath = path.join(this.dataDir, snapshot.data_path); // nosemgrep: path-join-resolve-traversal -- data_path written by saveSnapshot (server-controlled); readJson enforces containment via validatePath
    const rawData = await readJson<unknown>(snapshotPath, null, this.dataDir);

    if (rawData === null) {
      throw new ValidationError('Snapshot data not found');
    }

    // Runtime validation with pre-compiled validator (M-1)
    if (!validateWorldState(rawData)) {
      throw new ValidationError(
        `Invalid snapshot: ${ajv.errorsText(validateWorldState.errors)}`
      );
    }

    const worldState = rawData as WorldState;
    const campaignDir = path.join(this.dataDir, 'campaigns', snapshot.campaign_id); // nosemgrep: path-join-resolve-traversal -- campaign_id from DB row written by server; writeJsonAtomic enforces containment via validatePath
    await writeJsonAtomic(
      path.join(campaignDir, 'world-state.json'), // nosemgrep: path-join-resolve-traversal
      worldState,
      this.dataDir
    );
  }

  async getSession(sessionId: string): Promise<Session | null> {
    const row = this.db.getDatabase().prepare(
      'SELECT id, campaign_id, started_at, ended_at, summary FROM sessions WHERE id = ?'
    ).get(sessionId) as Session | undefined;
    return row ?? null;
  }

  async getActiveSession(campaignId: string): Promise<Session | null> {
    const stmt = this.db.getDatabase().prepare(`
      SELECT id, campaign_id, started_at, ended_at, summary FROM sessions
      WHERE campaign_id = ? AND ended_at IS NULL
      ORDER BY started_at DESC
      LIMIT 1
    `);
    const row = stmt.get(campaignId) as Session | undefined;
    return row ?? null;
  }

  async listSnapshots(campaignId: string): Promise<Snapshot[]> {
    const stmt = this.db.getDatabase().prepare(`
      SELECT * FROM snapshots WHERE campaign_id = ? ORDER BY created_at DESC
    `);
    return stmt.all(campaignId) as Snapshot[];
  }
}
