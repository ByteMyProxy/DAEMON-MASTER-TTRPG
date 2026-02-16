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

    if (currentVersion < 2) {
      this.migrateToV2();
    }

    if (currentVersion < 3) {
      this.migrateToV3();
    }

    if (currentVersion < 4) {
      this.migrateToV4();
    }

    if (currentVersion < 5) {
      this.migrateToV5();
    }

    if (currentVersion < 6) {
      this.migrateToV6();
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

  private migrateToV2(): void {
    this.db.exec(`
      CREATE TABLE documents (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL,
        filename TEXT NOT NULL,
        file_hash TEXT NOT NULL,
        page_count INTEGER NOT NULL DEFAULT 0,
        file_size_bytes INTEGER NOT NULL DEFAULT 0,
        uploaded_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'uploaded',
        error_message TEXT,
        source_type TEXT NOT NULL DEFAULT 'pdf' CHECK(source_type IN ('pdf', 'markdown')),
        FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE
      );

      CREATE TABLE text_chunks (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        content TEXT NOT NULL,
        page_start INTEGER NOT NULL,
        page_end INTEGER NOT NULL,
        token_count INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
      );

      CREATE INDEX idx_documents_campaign ON documents(campaign_id);
      CREATE INDEX idx_documents_hash ON documents(file_hash);
      CREATE INDEX idx_text_chunks_document ON text_chunks(document_id);
      CREATE UNIQUE INDEX idx_text_chunks_unique ON text_chunks(document_id, chunk_index);

      INSERT INTO schema_version (version) VALUES (2);
    `);
  }

  private migrateToV3(): void {
    this.db.exec(`
      CREATE TABLE entities (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL,
        chunk_id TEXT,
        name TEXT NOT NULL CHECK(length(name) <= 500),
        entity_type TEXT NOT NULL CHECK(entity_type IN ('npc', 'location', 'corporation', 'gear')),
        description TEXT NOT NULL CHECK(length(description) <= 5000),
        properties TEXT NOT NULL DEFAULT '{}' CHECK(length(properties) <= 10240),
        source_text TEXT NOT NULL CHECK(length(source_text) <= 5000),
        created_at TEXT NOT NULL,
        FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE,
        FOREIGN KEY (chunk_id) REFERENCES text_chunks(id) ON DELETE SET NULL
      );

      CREATE INDEX idx_entities_document ON entities(document_id);
      CREATE INDEX idx_entities_type ON entities(entity_type);
      CREATE INDEX idx_entities_name ON entities(name);
      CREATE UNIQUE INDEX idx_entities_dedup ON entities(document_id, name, entity_type);

      INSERT INTO schema_version (version) VALUES (3);
    `);
  }

  private migrateToV4(): void {
    this.db.exec(`
      CREATE TABLE characters (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
        role TEXT NOT NULL CHECK(role IN ('Solo','Netrunner','Tech','Medtech','Media','Exec','Lawman','Fixer','Nomad','Rockerboy')),
        data TEXT NOT NULL CHECK(length(data) <= 65536),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX idx_characters_name ON characters(name);
      CREATE INDEX idx_characters_role ON characters(role);

      INSERT INTO schema_version (version) VALUES (4);
    `);
  }

  private migrateToV5(): void {
    this.db.exec(`
      ALTER TABLE characters ADD COLUMN origin TEXT DEFAULT NULL
        CHECK(origin IS NULL OR origin IN ('template', 'exported'));

      INSERT INTO schema_version (version) VALUES (5);
    `);
  }

  private migrateToV6(): void {
    // Check if pdf_documents table exists (legacy DB that needs migration)
    const tableExists = this.db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='pdf_documents'"
    ).get();

    if (tableExists) {
      // Legacy DB: perform rename migration (atomic transaction for crash safety)
      this.db.exec(`
        BEGIN TRANSACTION;

        -- Rename pdf_documents -> documents via CREATE + INSERT + DROP (SQLite lacks ALTER TABLE RENAME with constraints)
        CREATE TABLE documents (
          id TEXT PRIMARY KEY,
          campaign_id TEXT NOT NULL,
          filename TEXT NOT NULL,
          file_hash TEXT NOT NULL,
          page_count INTEGER NOT NULL DEFAULT 0,
          file_size_bytes INTEGER NOT NULL DEFAULT 0,
          uploaded_at TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'uploaded',
          error_message TEXT,
          source_type TEXT NOT NULL DEFAULT 'pdf' CHECK(source_type IN ('pdf', 'markdown')),
          FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE
        );

        -- Copy data from old table, setting source_type='pdf' for all existing records
        INSERT INTO documents SELECT
          id, campaign_id, filename, file_hash, page_count, file_size_bytes,
          uploaded_at, status, error_message,
          'pdf' as source_type
        FROM pdf_documents;

        -- Recreate text_chunks with FK pointing to documents(id) instead of pdf_documents(id)
        CREATE TABLE text_chunks_new (
          id TEXT PRIMARY KEY,
          document_id TEXT NOT NULL,
          chunk_index INTEGER NOT NULL,
          content TEXT NOT NULL,
          page_start INTEGER NOT NULL,
          page_end INTEGER NOT NULL,
          token_count INTEGER NOT NULL DEFAULT 0,
          FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
        );
        INSERT INTO text_chunks_new SELECT * FROM text_chunks;
        DROP TABLE text_chunks;
        ALTER TABLE text_chunks_new RENAME TO text_chunks;

        -- Recreate entities with FK pointing to documents(id) instead of pdf_documents(id)
        CREATE TABLE entities_new (
          id TEXT PRIMARY KEY,
          document_id TEXT NOT NULL,
          chunk_id TEXT,
          name TEXT NOT NULL CHECK(length(name) <= 500),
          entity_type TEXT NOT NULL CHECK(entity_type IN ('npc', 'location', 'corporation', 'gear')),
          description TEXT NOT NULL CHECK(length(description) <= 5000),
          properties TEXT NOT NULL DEFAULT '{}' CHECK(length(properties) <= 10240),
          source_text TEXT NOT NULL CHECK(length(source_text) <= 5000),
          created_at TEXT NOT NULL,
          FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE,
          FOREIGN KEY (chunk_id) REFERENCES text_chunks(id) ON DELETE SET NULL
        );
        INSERT INTO entities_new SELECT * FROM entities;
        DROP TABLE entities;
        ALTER TABLE entities_new RENAME TO entities;

        -- Drop old pdf_documents table
        DROP TABLE pdf_documents;

        -- Recreate all indexes on new tables
        CREATE INDEX idx_documents_campaign ON documents(campaign_id);
        CREATE INDEX idx_documents_hash ON documents(file_hash);
        CREATE INDEX idx_text_chunks_document ON text_chunks(document_id);
        CREATE UNIQUE INDEX idx_text_chunks_unique ON text_chunks(document_id, chunk_index);
        CREATE INDEX idx_entities_document ON entities(document_id);
        CREATE INDEX idx_entities_type ON entities(entity_type);
        CREATE INDEX idx_entities_name ON entities(name);
        CREATE UNIQUE INDEX idx_entities_dedup ON entities(document_id, name, entity_type);

        COMMIT;
      `);
    }
    // else: Fresh DB created with documents table from v2 - no migration needed

    this.db.exec(`INSERT INTO schema_version (version) VALUES (6);`);
  }

  getDatabase(): Database.Database {
    return this.db;
  }

  close(): void {
    this.db.close();
  }
}
