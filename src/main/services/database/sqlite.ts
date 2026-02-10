import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

export class DatabaseService {
  private db: Database.Database;

  constructor(dbPath: string = './data/database.sqlite') {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    this.db = new Database(dbPath);
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('journal_mode = WAL');  // TIER 1 Fix #7e
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_version (
        version INTEGER PRIMARY KEY
      )
    `);

    const version = this.db.prepare(
      'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1'
    ).get() as { version: number } | undefined;

    const currentVersion = version?.version || 0;

    if (currentVersion < 1) {
      this.migrateToV1();
    }
  }

  private migrateToV1(): void {
    this.db.exec(`
      CREATE TABLE campaigns (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_played TEXT,
        session_count INTEGER DEFAULT 0,
        character_name TEXT,
        tone TEXT NOT NULL,
        corpo_heat_decay REAL NOT NULL DEFAULT 0.1,
        reputation_base INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        summary TEXT,
        FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE
      );

      CREATE TABLE snapshots (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        data_path TEXT NOT NULL,
        FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE
      );

      CREATE INDEX idx_campaigns_last_played ON campaigns(last_played);
      CREATE INDEX idx_sessions_campaign ON sessions(campaign_id);
      CREATE INDEX idx_snapshots_campaign ON snapshots(campaign_id);

      INSERT INTO schema_version (version) VALUES (1);
    `);
  }

  getDatabase(): Database.Database {
    return this.db;
  }

  close(): void {
    this.db.close();
  }
}
