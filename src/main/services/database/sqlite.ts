import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { getDataDir } from '../../utils/dataDir.js';
import { isSeededCyberwareShape, seededInstallColumns } from '../../../shared/data/cyberwareInstall.js';
import { shieldRowHp } from '../../../shared/data/shields.js';
import { ownValue, parseJsonObject } from '../../../shared/utils/rawObject.js';
import { legacyDeckLinks, type LinkRow } from '../../../shared/netrunning/deck.js';
import { readRoleRanks, storeRoleRanks } from '../../../shared/rules/roleRanks.js';
import { currentLuck } from '../../../shared/rules/luck.js';
import { MAX_CHARACTER_DATA_LENGTH } from '../../../shared/schemas/character-library.js';

export class DatabaseService {
  private db: Database.Database;
  private dbPath: string;

  constructor(dbPath: string = `${getDataDir()}/database.sqlite`) {
    this.dbPath = dbPath;
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    this.db = new Database(dbPath);
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('journal_mode = WAL');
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
    if (currentVersion < 7) {
      this.migrateToV7();
    }
    if (currentVersion < 8) {
      this.migrateToV8();
    }
    if (currentVersion < 9) {
      this.migrateToV9();
    }
    if (currentVersion < 10) {
      this.migrateToV10();
    }
    if (currentVersion < 11) {
      this.migrateToV11();
    }
    if (currentVersion < 12) {
      this.migrateToV12();
    }
    if (currentVersion < 13) {
      this.migrateToV13();
    }
    if (currentVersion < 14) {
      this.migrateToV14();
    }
    if (currentVersion < 15) {
      this.migrateToV15();
    }
    if (currentVersion < 16) {
      this.migrateToV16();
    }
    if (currentVersion < 17) {
      this.migrateToV17();
    }
    if (currentVersion < 18) {
      this.migrateToV18();
    }
    if (currentVersion < 19) {
      this.migrateToV19();
    }
    if (currentVersion < 20) {
      this.migrateToV20();
    }
    if (currentVersion < 21) {
      this.migrateToV21();
    }
    if (currentVersion < 22) {
      this.migrateToV22();
    }
    if (currentVersion < 23) {
      this.migrateToV23();
    }
    if (currentVersion < 24) {
      this.migrateToV24();
    }
    if (currentVersion < 25) {
      this.migrateToV25();
    }
    if (currentVersion < 26) {
      this.migrateToV26();
    }
    if (currentVersion < 27) {
      this.migrateToV27();
    }
    if (currentVersion < 28) {
      this.migrateToV28();
    }
    if (currentVersion < 29) {
      this.migrateToV29();
    }
    if (currentVersion < 30) {
      this.migrateToV30();
    }
    if (currentVersion < 31) {
      this.migrateToV31();
    }
    if (currentVersion < 32) {
      this.migrateToV32();
    }
    if (currentVersion < 33) {
      this.migrateToV33();
    }
    if (currentVersion < 34) {
      this.migrateToV34();
    }
    if (currentVersion < 35) {
      this.migrateToV35();
    }
    if (currentVersion < 36) {
      this.migrateToV36();
    }
    if (currentVersion < 37) {
      this.migrateToV37();
    }
    if (currentVersion < 38) {
      this.migrateToV38();
    }
    if (currentVersion < 39) {
      this.migrateToV39();
    }
    if (currentVersion < 40) {
      this.migrateToV40();
    }
    if (currentVersion < 41) {
      this.migrateToV41();
    }
    if (currentVersion < 42) {
      this.migrateToV42();
    }
    if (currentVersion < 43) {
      this.migrateToV43();
    }
    if (currentVersion < 44) {
      this.migrateToV44();
    }
    if (currentVersion < 45) {
      this.migrateToV45();
    }
    if (currentVersion < 46) {
      this.migrateToV46();
    }
    if (currentVersion < 47) {
      this.migrateToV47();
    }
    if (currentVersion < 48) {
      this.migrateToV48();
    }
    if (currentVersion < 49) {
      this.migrateToV49();
    }
    if (currentVersion < 50) {
      this.migrateToV50();
    }
    if (currentVersion < 51) {
      this.migrateToV51();
    }
    if (currentVersion < 52) {
      this.migrateToV52();
    }
    if (currentVersion < 53) {
      this.migrateToV53();
    }
    if (currentVersion < 54) {
      this.migrateToV54();
    }
    if (currentVersion < 55) {
      this.migrateToV55();
    }
    if (currentVersion < 56) {
      this.migrateToV56();
    }
    if (currentVersion < 57) {
      this.migrateToV57();
    }
    if (currentVersion < 58) {
      this.migrateToV58();
    }
    if (currentVersion < 59) {
      this.migrateToV59();
    }
    if (currentVersion < 60) {
      this.migrateToV60();
    }
    if (currentVersion < 61) {
      this.migrateToV61();
    }
    if (currentVersion < 62) {
      this.migrateToV62();
    }
    if (currentVersion < 63) {
      this.migrateToV63();
    }
    if (currentVersion < 64) {
      this.migrateToV64();
    }
    if (currentVersion < 65) {
      this.migrateToV65();
    }
    if (currentVersion < 66) {
      this.migrateToV66();
    }
    if (currentVersion < 67) {
      this.migrateToV67();
    }
    if (currentVersion < 68) {
      this.migrateToV68();
    }
    if (currentVersion < 69) {
      this.migrateToV69();
    }
    if (currentVersion < 70) {
      this.migrateToV70();
    }
    if (currentVersion < 71) {
      this.migrateToV71();
    }
    if (currentVersion < 72) {
      this.migrateToV72();
    }
    if (currentVersion < 73) {
      this.migrateToV73();
    }
  }

  private migrateToV14(): void {
    this.db.transaction(() => {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN end_reason TEXT`);
      this.db.exec(`ALTER TABLE sessions ADD COLUMN name TEXT`);
      this.db.exec(`ALTER TABLE sessions ADD COLUMN name_locked INTEGER NOT NULL DEFAULT 0`);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(14);
    })();
  }

  private migrateToV15(): void {
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS gamedata_corrections (
          id TEXT PRIMARY KEY,
          sourcebook_slug TEXT NOT NULL,
          category TEXT NOT NULL,
          item_name TEXT NOT NULL,
          field TEXT NOT NULL,
          old_value TEXT NOT NULL,
          new_value TEXT NOT NULL,
          source TEXT NOT NULL,
          approved_at TEXT NOT NULL,
          applied_at TEXT,
          stale INTEGER NOT NULL DEFAULT 0,
          stale_reason TEXT
        );
        CREATE INDEX idx_corrections_slug_cat ON gamedata_corrections(sourcebook_slug, category);
        CREATE INDEX idx_corrections_active ON gamedata_corrections(stale, approved_at);
      `);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(15);
    })();
  }

  private migrateToV16(): void {
    this.db.transaction(() => {
      this.db.exec(`ALTER TABLE gamedata_corrections ADD COLUMN correction_type TEXT NOT NULL DEFAULT 'field_patch'`);
      this.db.exec(`ALTER TABLE gamedata_corrections ADD COLUMN item_json TEXT`);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(16);
    })();
  }

  private migrateToV13(): void {
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY,
          campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          role TEXT NOT NULL CHECK(role IN ('player', 'assistant')),
          content TEXT NOT NULL,
          metadata_json TEXT,
          feedback_json TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX idx_messages_campaign ON messages(campaign_id);
        CREATE INDEX idx_messages_session ON messages(session_id, created_at);
      `);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(13);
    })();
  }

  private migrateToV1(): void {
    this.db.exec(`
      -- Campaigns and sessions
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

      -- Characters
      CREATE TABLE characters (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
        role TEXT NOT NULL CHECK(role IN ('Solo','Netrunner','Tech','Medtech','Media','Exec','Lawman','Fixer','Nomad','Rockerboy')),
        data TEXT NOT NULL CHECK(length(data) <= 65536),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        origin TEXT DEFAULT NULL
          CHECK(origin IS NULL OR origin IN ('template', 'exported'))
      );

      CREATE INDEX idx_characters_name ON characters(name);
      CREATE INDEX idx_characters_role ON characters(role);

      -- RAG: documents (scope-aware from day one)
      -- Invariant enforced by CHECK:
      --   campaign docs: scope='campaign', campaign_id NOT NULL, source_name IS NULL
      --   global docs:   scope='global',   campaign_id IS NULL,  source_name NOT NULL
      CREATE TABLE documents (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL DEFAULT 'campaign'
          CHECK(scope IN ('campaign', 'global')),
        campaign_id TEXT,
        source_name TEXT
          CHECK(source_name IS NULL OR (length(source_name) BETWEEN 1 AND 45)),
        filename TEXT NOT NULL,
        file_hash TEXT NOT NULL,
        page_count INTEGER NOT NULL DEFAULT 0,
        file_size_bytes INTEGER NOT NULL DEFAULT 0,
        uploaded_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'uploaded',
        error_message TEXT,
        source_type TEXT NOT NULL DEFAULT 'pdf'
          CHECK(source_type IN ('pdf', 'markdown')),
        CHECK(
          (scope = 'campaign' AND campaign_id IS NOT NULL AND source_name IS NULL)
          OR
          (scope = 'global' AND campaign_id IS NULL AND source_name IS NOT NULL)
        ),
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

      CREATE TABLE entities (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL,
        chunk_id TEXT,
        name TEXT NOT NULL CHECK(length(name) <= 500),
        entity_type TEXT NOT NULL
          CHECK(entity_type IN ('npc', 'location', 'corporation', 'gear')),
        description TEXT NOT NULL CHECK(length(description) <= 5000),
        properties TEXT NOT NULL DEFAULT '{}'
          CHECK(length(properties) <= 10240),
        source_text TEXT NOT NULL CHECK(length(source_text) <= 5000),
        created_at TEXT NOT NULL,
        FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE,
        FOREIGN KEY (chunk_id) REFERENCES text_chunks(id) ON DELETE SET NULL
      );

      -- Documents indexes
      CREATE INDEX idx_documents_campaign ON documents(campaign_id);
      CREATE INDEX idx_documents_scope ON documents(scope);
      CREATE INDEX idx_documents_source_name ON documents(source_name);
      CREATE INDEX idx_documents_hash ON documents(file_hash);
      -- Global dedup: prevent uploading same file twice for same source.
      -- NULLs are always distinct in SQLite unique indexes, so campaign docs are unaffected.
      CREATE UNIQUE INDEX idx_documents_global_dedup ON documents(source_name, file_hash);

      -- Text chunks indexes
      CREATE INDEX idx_text_chunks_document ON text_chunks(document_id);
      CREATE UNIQUE INDEX idx_text_chunks_unique ON text_chunks(document_id, chunk_index);

      -- Entities indexes
      CREATE INDEX idx_entities_document ON entities(document_id);
      CREATE INDEX idx_entities_type ON entities(entity_type);
      CREATE INDEX idx_entities_name ON entities(name);
      CREATE UNIQUE INDEX idx_entities_dedup ON entities(document_id, name, entity_type);

      INSERT INTO schema_version (version) VALUES (1);
    `);
  }

  private migrateToV2(): void {
    // PRAGMA foreign_keys cannot be changed inside a transaction (SQLite limitation).
    // Disable before the transaction so we can DROP text_chunks (referenced by entities).
    this.db.exec('PRAGMA foreign_keys = OFF');
    const migrate = this.db.transaction(() => {
      // ALTER TABLE cannot add CHECK constraints in SQLite, so we use the
      // recommended rename-recreate-drop pattern to get DB-level length enforcement.
      this.db.exec(`
        CREATE TABLE text_chunks_new (
          id TEXT PRIMARY KEY,
          document_id TEXT NOT NULL,
          chunk_index INTEGER NOT NULL,
          content TEXT NOT NULL,
          page_start INTEGER NOT NULL,
          page_end INTEGER NOT NULL,
          token_count INTEGER NOT NULL DEFAULT 0,
          section_title TEXT CHECK(length(section_title) <= 500),
          section_path TEXT CHECK(length(section_path) <= 1000),
          FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
        )
      `);
      this.db.exec(`
        INSERT INTO text_chunks_new
          SELECT id, document_id, chunk_index, content, page_start, page_end, token_count, NULL, NULL
          FROM text_chunks
      `);
      this.db.exec('DROP TABLE text_chunks');
      this.db.exec('ALTER TABLE text_chunks_new RENAME TO text_chunks');
      this.db.exec('CREATE INDEX idx_text_chunks_document ON text_chunks(document_id)');
      this.db.exec('CREATE UNIQUE INDEX idx_text_chunks_unique ON text_chunks(document_id, chunk_index)');
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(2);
    });
    try {
      migrate();
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON');
    }
  }

  private migrateToV3(): void {
    // No FK constraints affected; no rename-recreate needed.
    // Regular FTS5 table (not external content) for simplicity.
    // INSERT/DELETE triggers keep it in sync with text_chunks automatically,
    // including cascade deletes (SQLite fires triggers for cascaded rows).
    this.db.transaction(() => {
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
          content,
          chunk_id UNINDEXED,
          document_id UNINDEXED,
          tokenize='porter unicode61'
        )
      `);
      this.db.exec(`
        CREATE TRIGGER IF NOT EXISTS text_chunks_ai
        AFTER INSERT ON text_chunks BEGIN
          INSERT INTO chunks_fts(content, chunk_id, document_id)
          VALUES (new.content, new.id, new.document_id);
        END
      `);
      this.db.exec(`
        CREATE TRIGGER IF NOT EXISTS text_chunks_ad
        AFTER DELETE ON text_chunks BEGIN
          DELETE FROM chunks_fts WHERE chunk_id = old.id;
        END
      `);
      // Backfill existing chunks (upgrade path for existing databases)
      this.db.exec(`
        INSERT INTO chunks_fts(content, chunk_id, document_id)
        SELECT content, id, document_id FROM text_chunks
      `);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(3);
    })();
  }

  private migrateToV4(): void {
    // Simple ALTER TABLE — no FK constraints affected, no rename-recreate needed.
    // DEFAULT 'pending' backfills existing rows (campaign docs effectively ignore this column).
    this.db.transaction(() => {
      this.db.exec(`
        ALTER TABLE documents ADD COLUMN game_data_status TEXT NOT NULL DEFAULT 'pending'
      `);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(4);
    })();
  }

  private migrateToV5(): void {
    // Adds two nullable columns to documents for pipeline timing instrumentation.
    // processing_started_at: ISO timestamp recorded when processSourcebook begins,
    //   used to compute elapsed_seconds for in-progress imports.
    // stage_timings_json: JSON blob written on pipeline completion with per-stage
    //   breakdown (pdf_conversion_ms, chunking_ms, vectorization_ms, game_data_ms, total_ms).
    // Both are nullable — existing rows and non-sourcebook documents (campaign docs)
    // will have NULL values, which the status endpoint handles gracefully.
    this.db.transaction(() => {
      this.db.exec(`ALTER TABLE documents ADD COLUMN processing_started_at TEXT`);
      this.db.exec(`ALTER TABLE documents ADD COLUMN stage_timings_json TEXT`);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(5);
    })();
  }

  private migrateToV6(): void {
    // enabled: controls whether expansion file is served in catalog.
    // File is physically renamed (.json.disabled) on disable, but DB tracks
    // canonical state for API responses. DEFAULT 1 = enabled.
    this.db.transaction(() => {
      this.db.exec(`ALTER TABLE documents ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1`);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(6);
    })();
  }

  private migrateToV7(): void {
    // Per-category progress for the GameDataExtractor pipeline.
    // extraction_categories_total: set to VALID_CATEGORIES.length (currently 5) at extraction start.
    // extraction_categories_done: incremented as each parallel category completes.
    // Both nullable — NULL means extraction not yet started or not applicable (campaign docs).
    // Reset to NULL on re-extraction via POST /:id/re-extract.
    this.db.transaction(() => {
      this.db.exec(`ALTER TABLE documents ADD COLUMN extraction_categories_done INTEGER`);
      this.db.exec(`ALTER TABLE documents ADD COLUMN extraction_categories_total INTEGER`);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(7);
    })();
  }

  private migrateToV8(): void {
    // md_cache_path: filesystem path to persisted Docling markdown output.
    // NULL until first successful PDF conversion with caching enabled.
    // pdf_source_hash: SHA-256 hex of the source PDF file.
    // Used for cache invalidation: hash mismatch on re-import evicts cache and re-runs Docling.
    // Both nullable — only relevant for PDF-origin global sourcebooks.
    this.db.transaction(() => {
      this.db.exec(`ALTER TABLE documents ADD COLUMN md_cache_path TEXT`);
      this.db.exec(`ALTER TABLE documents ADD COLUMN pdf_source_hash TEXT`);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(8);
    })();
  }

  private migrateToV9(): void {
    // document_image_pages: stores image detection metadata per page per document.
    // Produced by DoclingHttpConverter when do_picture_classification is used.
    // Consumed by future issue #50 (map page ingestion).
    // A3: UNIQUE INDEX on (document_id, page_no) follows pattern of idx_text_chunks_unique
    // to prevent duplicate rows on sourcebook re-import.
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE document_image_pages (
          id TEXT PRIMARY KEY,
          document_id TEXT NOT NULL,
          page_no INTEGER NOT NULL,
          picture_area_ratio REAL NOT NULL CHECK(picture_area_ratio BETWEEN 0.0 AND 1.0),
          is_image_dominant INTEGER NOT NULL CHECK(is_image_dominant IN (0, 1)),
          classifier_label TEXT,
          bbox_l REAL,
          bbox_t REAL,
          bbox_r REAL,
          bbox_b REAL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
        );
        CREATE UNIQUE INDEX idx_document_image_pages_unique
          ON document_image_pages(document_id, page_no);
        CREATE INDEX idx_document_image_pages_dominant
          ON document_image_pages(document_id, is_image_dominant);
      `);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(9);
    })();
  }

  private migrateToV10(): void {
    // file_hash NOT NULL → nullable. Allows placeholder INSERT before Docling conversion,
    // so status polling returns 'error' (not 404) when Docling fails on large PDFs.
    // SQLite NULL uniqueness: two rows with (same source_name, NULL file_hash) do NOT
    // conflict on idx_documents_global_dedup — no index change needed.
    this.db.exec('PRAGMA foreign_keys = OFF');
    const migrate = this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE documents_new (
          id TEXT PRIMARY KEY,
          scope TEXT NOT NULL DEFAULT 'campaign'
            CHECK(scope IN ('campaign', 'global')),
          campaign_id TEXT,
          source_name TEXT
            CHECK(source_name IS NULL OR (length(source_name) BETWEEN 1 AND 45)),
          filename TEXT NOT NULL,
          file_hash TEXT,
          page_count INTEGER NOT NULL DEFAULT 0,
          file_size_bytes INTEGER NOT NULL DEFAULT 0,
          uploaded_at TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'uploaded',
          error_message TEXT,
          source_type TEXT NOT NULL DEFAULT 'pdf'
            CHECK(source_type IN ('pdf', 'markdown')),
          game_data_status TEXT NOT NULL DEFAULT 'pending',
          processing_started_at TEXT,
          stage_timings_json TEXT,
          enabled INTEGER NOT NULL DEFAULT 1,
          extraction_categories_done INTEGER,
          extraction_categories_total INTEGER,
          md_cache_path TEXT,
          pdf_source_hash TEXT,
          CHECK(
            (scope = 'campaign' AND campaign_id IS NOT NULL AND source_name IS NULL)
            OR
            (scope = 'global' AND campaign_id IS NULL AND source_name IS NOT NULL)
          ),
          FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE
        )
      `);
      this.db.exec(`INSERT INTO documents_new SELECT * FROM documents`);
      this.db.exec(`DROP TABLE documents`);
      this.db.exec(`ALTER TABLE documents_new RENAME TO documents`);
      // SEC: Hardcoded index definitions instead of re-executing SQL read from sqlite_master.
      // Reading arbitrary sql strings from sqlite_master and exec()ing them avoids injection
      // only by convention, not by structure — any tampered index definition would execute.
      // Hardcoding eliminates that attack surface entirely. (A03 — defence-in-depth)
      this.db.exec('CREATE INDEX idx_documents_campaign ON documents(campaign_id)');
      this.db.exec('CREATE INDEX idx_documents_scope ON documents(scope)');
      this.db.exec('CREATE INDEX idx_documents_source_name ON documents(source_name)');
      this.db.exec('CREATE INDEX idx_documents_hash ON documents(file_hash)');
      // idx_documents_global_dedup: no WHERE clause — matches original V1 definition.
      // SQLite treats NULL as distinct in unique indexes, so two placeholder rows
      // with (source_name, file_hash=NULL) do NOT conflict. Correct by design.
      this.db.exec('CREATE UNIQUE INDEX idx_documents_global_dedup ON documents(source_name, file_hash)');
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(10);
    });
    try {
      migrate();
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON');
    }
  }

  private migrateToV11(): void {
    // Four new tables for normalized inventory, money, transaction ledger, and wishlist.
    // V11 only creates new tables — no ALTER TABLE or DROP — so the simpler transaction
    // pattern from V3-V9 applies (no need to disable foreign_keys).
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS character_money (
          character_id TEXT PRIMARY KEY REFERENCES characters(id) ON DELETE CASCADE,
          balance INTEGER NOT NULL DEFAULT 0 CHECK(balance >= 0),
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS character_inventory (
          id TEXT PRIMARY KEY,
          character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
          item_key TEXT NOT NULL,
          item_name TEXT NOT NULL,
          item_category TEXT NOT NULL,
          item_data TEXT NOT NULL,
          quantity INTEGER NOT NULL DEFAULT 1 CHECK(quantity >= 1),
          purchase_price INTEGER,
          acquired_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS character_transactions (
          id TEXT PRIMARY KEY,
          character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
          type TEXT NOT NULL CHECK(type IN ('purchase','sell','adjustment','seed')),
          amount INTEGER NOT NULL,
          balance_after INTEGER NOT NULL,
          description TEXT NOT NULL,
          item_ids TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS character_wishlist (
          id TEXT PRIMARY KEY,
          character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
          item_key TEXT NOT NULL,
          item_name TEXT NOT NULL,
          item_data TEXT NOT NULL,
          added_at TEXT NOT NULL,
          UNIQUE(character_id, item_key)
        );

        CREATE INDEX idx_inventory_character ON character_inventory(character_id);
        CREATE INDEX idx_transactions_character ON character_transactions(character_id);
        CREATE INDEX idx_wishlist_character ON character_wishlist(character_id);
      `);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(11);
    })();
  }

  private migrateToV12(): void {
    // Add equipped column to character_inventory (0 = unequipped, 1 = equipped).
    // ALTER TABLE cannot be wrapped in the same transaction as the schema_version insert
    // on some SQLite builds, so we use two separate transactions here.
    this.db.exec(`ALTER TABLE character_inventory ADD COLUMN equipped INTEGER NOT NULL DEFAULT 0`);
    this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(12);
  }

  private migrateToV17(): void {
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS npcs (
          id TEXT PRIMARY KEY,
          campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          relationship TEXT NOT NULL CHECK(relationship IN ('friendly','neutral','hostile','allied','enemy')),
          attitude_score INTEGER NOT NULL DEFAULT 0,
          organization TEXT,
          position TEXT,
          first_met TEXT NOT NULL,
          last_interaction TEXT,
          backstory TEXT,
          personality_traits TEXT NOT NULL DEFAULT '[]',
          plot_hooks TEXT NOT NULL DEFAULT '[]',
          favors_owed INTEGER NOT NULL DEFAULT 0,
          notes TEXT,
          stats TEXT NOT NULL DEFAULT '{}',
          skills TEXT NOT NULL DEFAULT '{}',
          created_by TEXT NOT NULL DEFAULT 'player' CHECK(created_by IN ('ai','player','manual')),
          ai_generated_at TEXT,
          tags TEXT NOT NULL DEFAULT '[]',
          pinned INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX idx_npcs_campaign_id ON npcs(campaign_id);

        CREATE TABLE IF NOT EXISTS npc_relations (
          id TEXT PRIMARY KEY,
          campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
          source_npc_id TEXT NOT NULL REFERENCES npcs(id) ON DELETE CASCADE,
          target_npc_id TEXT,
          target_label TEXT,
          relation_type TEXT NOT NULL CHECK(length(relation_type) > 0),
          attitude_score INTEGER NOT NULL DEFAULT 0,
          description TEXT,
          visibility TEXT NOT NULL DEFAULT 'public' CHECK(visibility IN ('public','private')),
          pinned INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS npc_interactions (
          id TEXT PRIMARY KEY,
          campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
          npc_id TEXT NOT NULL REFERENCES npcs(id) ON DELETE CASCADE,
          session_id TEXT,
          summary TEXT NOT NULL,
          outcome TEXT,
          created_at TEXT NOT NULL
        );

        CREATE VIRTUAL TABLE IF NOT EXISTS npcs_fts USING fts5(
          name,
          backstory,
          notes,
          tags,
          content='npcs',
          content_rowid='rowid'
        );

        CREATE TRIGGER IF NOT EXISTS npcs_fts_insert AFTER INSERT ON npcs BEGIN
          INSERT INTO npcs_fts(rowid, name, backstory, notes, tags)
          VALUES (new.rowid, new.name, new.backstory, new.notes, new.tags);
        END;

        CREATE TRIGGER IF NOT EXISTS npcs_fts_update AFTER UPDATE ON npcs BEGIN
          INSERT INTO npcs_fts(npcs_fts, rowid, name, backstory, notes, tags)
          VALUES ('delete', old.rowid, old.name, old.backstory, old.notes, old.tags);
          INSERT INTO npcs_fts(rowid, name, backstory, notes, tags)
          VALUES (new.rowid, new.name, new.backstory, new.notes, new.tags);
        END;

        CREATE TRIGGER IF NOT EXISTS npcs_fts_delete AFTER DELETE ON npcs BEGIN
          INSERT INTO npcs_fts(npcs_fts, rowid, name, backstory, notes, tags)
          VALUES ('delete', old.rowid, old.name, old.backstory, old.notes, old.tags);
        END;
      `);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(17);
    })();
  }

  private migrateToV18(): void {
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS campaign_intel (
          id TEXT PRIMARY KEY,
          campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
          source TEXT NOT NULL DEFAULT 'manual' CHECK(source IN ('netrun','mission','manual')),
          source_ref TEXT CHECK(source_ref IS NULL OR length(source_ref) > 0),
          description TEXT NOT NULL CHECK(length(description) > 0),
          estimated_value TEXT CHECK(estimated_value IS NULL OR length(estimated_value) > 0),
          loot_type TEXT CHECK(loot_type IS NULL OR length(loot_type) > 0),
          hot INTEGER NOT NULL DEFAULT 0,
          acquired_at TEXT NOT NULL CHECK(length(acquired_at) > 0),
          attributed_npc_id TEXT REFERENCES npcs(id) ON DELETE SET NULL,
          attributed_at TEXT,
          resolved_at TEXT,
          created_at TEXT NOT NULL
        );

        CREATE INDEX idx_campaign_intel_campaign ON campaign_intel(campaign_id);
        CREATE INDEX idx_campaign_intel_npc ON campaign_intel(attributed_npc_id);
      `);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(18);
    })();
  }

  // V19: repair migration for databases that migrated V14→V17→V18 before V15/V16 were added
  // to the chain (issue #54 pre-rebase). Creates gamedata_corrections with full schema
  // (V15 columns + V16 additions) using IF NOT EXISTS — no-op on properly-migrated DBs.
  private migrateToV19(): void {
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS gamedata_corrections (
          id TEXT PRIMARY KEY,
          sourcebook_slug TEXT NOT NULL,
          category TEXT NOT NULL,
          item_name TEXT NOT NULL,
          field TEXT NOT NULL,
          old_value TEXT NOT NULL,
          new_value TEXT NOT NULL,
          source TEXT NOT NULL,
          approved_at TEXT NOT NULL,
          applied_at TEXT,
          stale INTEGER NOT NULL DEFAULT 0,
          stale_reason TEXT,
          correction_type TEXT NOT NULL DEFAULT 'field_patch',
          item_json TEXT
        );
      `);
      // Indexes — IF NOT EXISTS not supported for indexes, use a guard
      const hasIdx = this.db.prepare(
        "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_corrections_slug_cat'"
      ).get();
      if (!hasIdx) {
        this.db.exec(`CREATE INDEX idx_corrections_slug_cat ON gamedata_corrections(sourcebook_slug, category)`);
        this.db.exec(`CREATE INDEX idx_corrections_active ON gamedata_corrections(stale, approved_at)`);
      }
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(19);
    })();
  }

  private migrateToV20(): void {
    this.db.transaction(() => {
      this.db.exec(`
        ALTER TABLE text_chunks ADD COLUMN content_type TEXT;
        ALTER TABLE text_chunks ADD COLUMN tags TEXT;
        CREATE INDEX idx_text_chunks_content_type ON text_chunks(content_type);
      `);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(20);
    })();
  }

  private migrateToV21(): void {
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS parent_sections (
          id             TEXT PRIMARY KEY,
          document_id    TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          content        TEXT NOT NULL,
          section_header TEXT,
          section_path   TEXT,
          page_start     INTEGER NOT NULL,
          page_end       INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_parent_sections_document
          ON parent_sections(document_id);
        ALTER TABLE text_chunks
          ADD COLUMN parent_chunk_id TEXT REFERENCES parent_sections(id) ON DELETE SET NULL;
        CREATE INDEX IF NOT EXISTS idx_text_chunks_parent
          ON text_chunks(parent_chunk_id);
      `);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(21);
    })();
  }

  private migrateToV22(): void {
    this.db.transaction(() => {
      this.db.exec(`ALTER TABLE character_inventory ADD COLUMN slot TEXT;`);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(22);
    })();
  }

  private migrateToV23(): void {
    this.db.transaction(() => {
      // Add campaign_id discriminator to characters table.
      // NULL = library character. Non-null = campaign-scoped copy.
      // Campaign copies use origin=NULL; identified by campaign_id IS NOT NULL.
      // (Existing CHECK constraint only allows origin IN (NULL, 'template', 'exported').)
      this.db.exec(`ALTER TABLE characters ADD COLUMN campaign_id TEXT`);
      this.db.exec(`CREATE INDEX idx_characters_campaign ON characters(campaign_id)`);
      // Enforce one campaign copy per campaign — prevents duplicate rows from concurrent lazy migrations.
      this.db.exec(`CREATE UNIQUE INDEX idx_characters_campaign_unique ON characters(campaign_id) WHERE campaign_id IS NOT NULL`);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(23);
    })();
  }

  private migrateToV24(): void {
    this.db.transaction(() => {
      // Add column with UUID length CHECK constraint
      this.db.exec(
        `ALTER TABLE characters ADD COLUMN source_character_id TEXT CHECK(source_character_id IS NULL OR length(source_character_id) = 36)`
      );

      // dataDir derived from dbPath (convention: <dataDir>/database.sqlite).
      const dataDir = path.dirname(this.dbPath);
      const resolvedDataDir = path.resolve(dataDir);

      // --- Case 1: Campaigns that already have a DB row ---
      const existingRows = this.db.prepare(
        'SELECT id, campaign_id FROM characters WHERE campaign_id IS NOT NULL'
      ).all() as { id: string; campaign_id: string }[];

      const updateStmt = this.db.prepare(
        'UPDATE characters SET source_character_id = ? WHERE id = ?'
      );

      const processedCampaignIds = new Set<string>();

      for (const row of existingRows) {
        processedCampaignIds.add(row.campaign_id);
        try {
          const wsPath = path.join(dataDir, 'campaigns', row.campaign_id, 'world-state.json');
          const resolvedWsPath = path.resolve(wsPath);
          // Path traversal protection: ensure resolved path is within dataDir
          if (!resolvedWsPath.startsWith(resolvedDataDir + path.sep)) continue;

          const content = fs.readFileSync(wsPath, 'utf8');
          const state = JSON.parse(content) as {
            library_character_id?: string;
            campaign_character_id?: string;
            [key: string]: unknown;
          };

          // Backfill source_character_id
          if (state.library_character_id) {
            updateStmt.run(state.library_character_id, row.id);
          }

          // Strip legacy fields from world-state.json (atomic write)
          if (state.library_character_id !== undefined || state.campaign_character_id !== undefined) {
            delete state.library_character_id;
            delete state.campaign_character_id;
            const tmpPath = `${wsPath}.tmp.${process.pid}`;
            fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
            fs.renameSync(tmpPath, wsPath);
          }
        } catch { /* file missing or unreadable -- leave source_character_id NULL */ }
      }

      // --- Case 2: Campaigns with world-state.json but NO DB row (pre-#206) ---
      const campaignsDir = path.join(dataDir, 'campaigns');
      const resolvedCampaignsDir = path.resolve(campaignsDir);
      if (fs.existsSync(campaignsDir)) {
        const campaignDirs = fs.readdirSync(campaignsDir, { withFileTypes: true });
        const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        for (const dir of campaignDirs) {
          if (!dir.isDirectory()) continue;
          if (!UUID_RE.test(dir.name)) continue;
          if (processedCampaignIds.has(dir.name)) continue;

          try {
            const wsPath = path.join(campaignsDir, dir.name, 'world-state.json');
            const resolvedWsPath = path.resolve(wsPath);
            if (!resolvedWsPath.startsWith(resolvedCampaignsDir + path.sep)) continue;
            if (!fs.existsSync(wsPath)) continue;

            const content = fs.readFileSync(wsPath, 'utf8');
            const state = JSON.parse(content) as {
              character?: { name?: string; role?: string } | null;
              library_character_id?: string;
              campaign_character_id?: string;
              [key: string]: unknown;
            };

            // Only create a row if there's an actual character assigned
            if (state.character && state.library_character_id) {
              const now = new Date().toISOString();
              const newId = uuidv4();
              this.db.prepare(
                `INSERT INTO characters (id, name, role, data, origin, campaign_id, source_character_id, created_at, updated_at)
                 VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)`
              ).run(
                newId,
                state.character.name ?? 'Unknown',
                state.character.role ?? 'Solo',
                JSON.stringify(state.character),
                dir.name,
                state.library_character_id,
                now, now
              );
            }

            // Strip legacy fields from world-state.json (atomic write)
            if (state.library_character_id !== undefined || state.campaign_character_id !== undefined) {
              delete state.library_character_id;
              delete state.campaign_character_id;
              const tmpPath = `${wsPath}.tmp.${process.pid}`;
              fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
              fs.renameSync(tmpPath, wsPath);
            }
          } catch { /* skip unreadable directories */ }
        }
      }

      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(24);
    })();
  }

  /**
   * V25: Back-fill campaign character inventory for rows created by V24 Case 2.
   *
   * V24 created campaign_id rows for pre-V23 campaigns but did not clone
   * inventory from the library source character. Those campaign chars have
   * zero items, zero balance, and zero transactions. On export the clone from
   * campaign char → new library char was wiping the wizard-seeded gear and
   * replacing it with nothing.
   *
   * This migration finds those "bare" campaign chars and copies inventory,
   * balance, and transactions from their source (library) character so that:
   *   - In-game market purchases continue to land on the campaign char (correct)
   *   - Export produces a character that includes both wizard gear and new purchases
   */
  private migrateToV25(): void {
    this.db.transaction(() => {
      const bareRows = this.db.prepare(`
        SELECT c.id AS campaign_char_id, c.source_character_id
        FROM characters c
        WHERE c.campaign_id IS NOT NULL
          AND c.source_character_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM character_inventory   WHERE character_id = c.id)
          AND NOT EXISTS (SELECT 1 FROM character_money        WHERE character_id = c.id)
          AND NOT EXISTS (SELECT 1 FROM character_transactions WHERE character_id = c.id)
      `).all() as { campaign_char_id: string; source_character_id: string }[];

      const now = new Date().toISOString();

      for (const row of bareRows) {
        const fromId = row.source_character_id;
        const toId = row.campaign_char_id;

        // Copy inventory items
        const items = this.db.prepare(
          'SELECT item_key, item_name, item_category, item_data, quantity, purchase_price, slot, equipped, acquired_at FROM character_inventory WHERE character_id = ?'
        ).all(fromId) as Array<{ item_key: string; item_name: string; item_category: string; item_data: string | null; quantity: number; purchase_price: number | null; slot: string | null; equipped: 0 | 1; acquired_at: string }>;

        const insertItem = this.db.prepare(
          'INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, slot, equipped, acquired_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        for (const item of items) {
          insertItem.run(uuidv4(), toId, item.item_key, item.item_name, item.item_category, item.item_data, item.quantity, item.purchase_price, item.slot, item.equipped, item.acquired_at);
        }

        // Copy balance
        const money = this.db.prepare(
          'SELECT balance FROM character_money WHERE character_id = ?'
        ).get(fromId) as { balance: number } | undefined;
        if (money !== undefined) {
          this.db.prepare(
            'INSERT INTO character_money (character_id, balance, updated_at) VALUES (?, ?, ?)'
          ).run(toId, money.balance, now);
        }

        // Copy transactions
        const txns = this.db.prepare(
          'SELECT type, amount, balance_after, description, item_ids, created_at FROM character_transactions WHERE character_id = ? ORDER BY created_at ASC'
        ).all(fromId) as Array<{ type: string; amount: number; balance_after: number; description: string | null; item_ids: string | null; created_at: string }>;
        const VALID_TXN_TYPES = new Set(['purchase', 'sell', 'adjustment', 'seed']);
        const insertTxn = this.db.prepare(
          'INSERT INTO character_transactions (id, character_id, type, amount, balance_after, description, item_ids, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        );
        for (const txn of txns) {
          const txnType = VALID_TXN_TYPES.has(txn.type) ? txn.type : 'adjustment';
          insertTxn.run(uuidv4(), toId, txnType, txn.amount, txn.balance_after, txn.description, txn.item_ids, txn.created_at);
        }
      }

      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(25);
    })();
  }

  private migrateToV26(): void {
    this.db.transaction(() => {
      // Option A: reclassify pipe-table chunks misclassified as lore/other → table.
      // Pattern '%|%|%' reliably identifies markdown table rows (at least two pipe chars).
      this.db.exec(`
        UPDATE text_chunks
        SET content_type = 'table'
        WHERE content_type IN ('lore', 'other')
          AND content LIKE '%|%|%'
      `);

      // Option D: tag TOC/index/navigational chunks → index.
      // Targets low-indexed chunks with table-of-contents patterns, or section_title signals.
      // These chunks match every query broadly but contain no rule content.
      this.db.exec(`
        UPDATE text_chunks
        SET content_type = 'index'
        WHERE (content_type IS NULL OR content_type IN ('lore', 'other', 'table'))
          AND (
            (chunk_index < 30 AND LOWER(content) LIKE '%contents%')
            OR LOWER(COALESCE(section_title, '')) LIKE '%contents%'
            OR LOWER(COALESCE(section_title, '')) LIKE '%index%'
          )
      `);

      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(26);
    })();
  }

  private migrateToV27(): void {
    this.db.transaction(() => {
      // Clear wrong parent_chunk_id assignments caused by chunking.ts offset map desync (issue #213).
      // resolveParentSections() skips the content swap for NULL parents, returning correct raw
      // chunk content from ChromaDB/FTS5. Re-index individual sourcebooks via POST /:id/re-index
      // to restore enriched parent-section context after upgrading.
      console.warn('[V27] Clearing all parent_chunk_id values to fix offset-map desync (issue #213). Re-index sourcebooks to restore parent-section enrichment.');
      this.db.exec(`UPDATE text_chunks SET parent_chunk_id = NULL`);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(27);
    })();
  }

  private migrateToV28(): void {
    this.db.transaction(() => {
      this.db.exec(`ALTER TABLE text_chunks ADD COLUMN content_hash TEXT`);
      this.db.exec(`CREATE INDEX idx_text_chunks_hash ON text_chunks(content_hash) WHERE content_hash IS NOT NULL`);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(28);
    })();
  }

  private migrateToV29(): void {
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE ip_session_moments (
          id TEXT PRIMARY KEY,
          campaign_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          playstyle TEXT NOT NULL CHECK (playstyle IN ('warrior','socializer','explorer','roleplayer')),
          tier INTEGER NOT NULL CHECK (tier IN (10,20,30,40,50,60,70,80)),
          note TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE
        );
        CREATE INDEX idx_ip_moments_session ON ip_session_moments(campaign_id, session_id);
        CREATE TABLE ip_history (
          id TEXT PRIMARY KEY,
          campaign_id TEXT NOT NULL,
          session_id TEXT,
          type TEXT NOT NULL CHECK (type IN ('earn','spend')),
          warrior_ip INTEGER,
          socializer_ip INTEGER,
          explorer_ip INTEGER,
          roleplayer_ip INTEGER,
          group_ip INTEGER,
          total_ip INTEGER NOT NULL,
          skill_name TEXT,
          skill_level_from INTEGER,
          skill_level_to INTEGER,
          notes TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE
        );
        CREATE INDEX idx_ip_history_campaign ON ip_history(campaign_id, created_at DESC);
      `);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(29);
    })();
  }

  private migrateToV32(): void {
    this.db.transaction(() => {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN beat_chart TEXT`);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(32);
    })();
  }

  /**
   * #288: wizard-seeded cyberware kept its install state in item_data (`active`, `location`, `installed_in`)
   * with `slot = NULL`. Move it to the columns (forward-only). Row by row in TS so a malformed item_data row
   * is skipped instead of aborting boot; item_data is never modified; `equipped` is not filtered (the old
   * GearTab toggle may have set it).
   */
  private migrateToV33(): void {
    this.db.transaction(() => {
      const rows = this.db
        .prepare(`SELECT id, item_data FROM character_inventory WHERE item_category = 'cyberware' AND slot IS NULL`)
        .all() as Array<{ id: string; item_data: string | null }>;
      const update = this.db.prepare('UPDATE character_inventory SET equipped = ?, slot = ? WHERE id = ?');
      for (const row of rows) {
        let parsed: unknown;
        try {
          parsed = typeof row.item_data === 'string' ? JSON.parse(row.item_data) : null;
        } catch {
          continue;
        }
        if (!isSeededCyberwareShape(parsed)) continue;
        const cols = seededInstallColumns(parsed);
        update.run(cols.equipped, cols.slot, row.id);
      }
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(33);
    })();
  }

  /**
   * #292: server-held Humanity Loss rolls waiting for the player's roll/average choice. Keyed on the character and the
   * canonical cyberware key ('cyberware:' + canonicalCyberwareName(item_name)); FK to characters only, so selling,
   * rebuying or restoring an inventory row never deletes a living roll. `inventory_id` is informational.
   * Idempotent (IF NOT EXISTS / OR IGNORE) because the V33 re-run seams delete `version >= 33`.
   */
  private migrateToV34(): void {
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS cyberware_hl_pending (
          character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
          item_key TEXT NOT NULL CHECK(length(item_key) BETWEEN 11 AND 200),
          inventory_id TEXT NOT NULL CHECK(length(inventory_id) <= 64),
          expr TEXT NOT NULL CHECK(length(expr) BETWEEN 1 AND 50),
          dice TEXT NOT NULL CHECK(length(dice) <= 64),
          total INTEGER NOT NULL CHECK(total BETWEEN 0 AND 100),
          average INTEGER NOT NULL CHECK(average BETWEEN 0 AND 100),
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          PRIMARY KEY (character_id, item_key)
        )
      `);
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(34);
    })();
  }

  /**
   * #273 (plan P4): picture-region recovery. Idempotent (`IF NOT EXISTS`, column-existence checks) so it re-runs.
   * - `document_picture_regions`: capped projection of the textlayer gz (O4), PK (document_id, id).
   * - `document_retrieval_checks`: the self-test attempts per recovery version.
   * - `chunk_regions`: which recovered block(s) a chunk contains (R8).
   * - `swap_journal`: the edition-swap phases (O8, appendix D.1); no foreign keys, both rows can vanish.
   * - `pdf_page_start/end` on `text_chunks` and `parent_sections`: absolute PDF pages, NULL for legacy rows.
   */
  private migrateToV35(): void {
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS document_picture_regions (
          document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          id TEXT NOT NULL CHECK(length(id) = 64),
          page INTEGER NOT NULL CHECK(page >= 1),
          ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
          bbox_json TEXT NOT NULL CHECK(length(bbox_json) <= 256),
          class TEXT NOT NULL CHECK(length(class) BETWEEN 1 AND 32),
          outcome TEXT NOT NULL CHECK(length(outcome) BETWEEN 1 AND 32),
          placement TEXT NOT NULL CHECK(placement IN ('token', 'page_end', 'none')),
          hidden_count INTEGER NOT NULL DEFAULT 0 CHECK(hidden_count >= 0),
          features_json TEXT NOT NULL CHECK(length(features_json) <= 65536),
          lines_json TEXT CHECK(lines_json IS NULL OR length(lines_json) <= 1048576),
          recovery_version INTEGER NOT NULL,
          PRIMARY KEY (document_id, id)
        );
        CREATE TABLE IF NOT EXISTS document_retrieval_checks (
          document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          recovery_version INTEGER NOT NULL,
          attempt INTEGER NOT NULL CHECK(attempt BETWEEN 1 AND 3),
          result TEXT NOT NULL CHECK(length(result) BETWEEN 1 AND 32),
          reason TEXT CHECK(reason IS NULL OR length(reason) <= 200),
          created_at TEXT NOT NULL,
          PRIMARY KEY (document_id, recovery_version, attempt)
        );
        CREATE TABLE IF NOT EXISTS chunk_regions (
          chunk_id TEXT NOT NULL REFERENCES text_chunks(id) ON DELETE CASCADE,
          document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          region_id TEXT NOT NULL CHECK(length(region_id) = 64),
          PRIMARY KEY (chunk_id, region_id)
        );
        CREATE INDEX IF NOT EXISTS idx_chunk_regions_document ON chunk_regions(document_id);
        CREATE TABLE IF NOT EXISTS swap_journal (
          name TEXT PRIMARY KEY,
          old_id TEXT NOT NULL,
          new_id TEXT NOT NULL,
          new_pdf_sha TEXT NOT NULL CHECK (length(new_pdf_sha) = 64),
          phase TEXT NOT NULL CHECK (phase IN ('building','tested','adopting','committed','aborted')),
          updated_at TEXT NOT NULL
        );
      `);
      const hasColumn = (table: string, column: string): boolean =>
        (this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === column);
      for (const table of ['text_chunks', 'parent_sections']) {
        for (const column of ['pdf_page_start', 'pdf_page_end']) {
          if (!hasColumn(table, column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} INTEGER`);
        }
      }
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(35);
    })();
  }

  /**
   * #50 (plan .omc/02_plans/resolved/issue-50.md Phase 1): derived map records, regenerable from
   * `document_picture_regions` and the kept PDF. Idempotent (`IF NOT EXISTS`) so it re-runs.
   */
  private migrateToV36(): void {
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS document_maps (
          document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          region_id TEXT NOT NULL CHECK (length(region_id) = 64),
          page INTEGER NOT NULL CHECK (page >= 1),
          title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
          labels_json TEXT NOT NULL CHECK (length(labels_json) < 65536),
          markers_json TEXT NOT NULL CHECK (length(markers_json) < 65536),
          image_status TEXT NOT NULL CHECK (image_status IN ('pending','ready','failed','too_large')),
          attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
          width INTEGER,
          height INTEGER,
          render_version INTEGER NOT NULL,
          PRIMARY KEY (document_id, region_id)
        );
        CREATE INDEX IF NOT EXISTS idx_document_maps_doc ON document_maps(document_id, page);
      `);
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(36);
    })();
  }

  /**
   * #332 (plan .omc/02_plans/resolved/issue-332.md Phase 1): cached LLM answers for recovered picture regions, the
   * region hash columns, the persisted spend counters and the per-document patch journal. Idempotent (`IF NOT
   * EXISTS`, `ALTER` guarded by `PRAGMA table_info`) so it re-runs.
   */
  private migrateToV37(): void {
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS region_llm_answers (
          content_hash TEXT NOT NULL CHECK (length(content_hash) = 64),
          prompt_version INTEGER NOT NULL CHECK (prompt_version >= 1),
          model TEXT NOT NULL CHECK (length(model) BETWEEN 1 AND 64),
          status TEXT NOT NULL CHECK (status IN ('accepted','rejected','failed')),
          markdown TEXT CHECK (markdown IS NULL OR length(markdown) <= 65536),
          reason TEXT CHECK (reason IS NULL OR length(reason) <= 32),
          created_at TEXT NOT NULL,
          CHECK ((status = 'accepted') = (markdown IS NOT NULL)),
          PRIMARY KEY (content_hash, prompt_version, model)
        );
      `);
      const hasColumn = (column: string): boolean =>
        (this.db.prepare('PRAGMA table_info(document_picture_regions)').all() as Array<{ name: string }>).some((c) => c.name === column);
      const columns: Array<[string, string]> = [
        ['content_hash', 'TEXT CHECK (content_hash IS NULL OR length(content_hash) = 64)'],
        ['kept_hash', 'TEXT CHECK (kept_hash IS NULL OR length(kept_hash) = 64)'],
        ['llm_note', "TEXT CHECK (llm_note IS NULL OR llm_note IN ('inapplicable','kept_mismatch'))"],
      ];
      for (const [column, decl] of columns) {
        if (!hasColumn(column)) this.db.exec(`ALTER TABLE document_picture_regions ADD COLUMN ${column} ${decl}`);
      }
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS idx_dpr_content_hash ON document_picture_regions(content_hash);
        CREATE TABLE IF NOT EXISTS llm_assist_doc_asks (
          document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
          asks INTEGER NOT NULL CHECK (asks >= 0)
        );
        CREATE TABLE IF NOT EXISTS llm_assist_day_asks (
          day TEXT PRIMARY KEY CHECK (length(day) = 10),
          asks INTEGER NOT NULL CHECK (asks >= 0)
        );
        CREATE TABLE IF NOT EXISTS llm_patch_journal (
          document_id TEXT PRIMARY KEY,
          source_name TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('pending','committed')),
          add_ids_json TEXT NOT NULL CHECK (length(add_ids_json) <= 1048576),
          delete_ids_json TEXT NOT NULL CHECK (length(delete_ids_json) <= 1048576),
          created_at TEXT NOT NULL
        );
      `);
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(37);
    })();
  }

  // #335 (plan .omc/02_plans/resolved/issue-335.md Phase 3, A8, D3): the OCR result cache keyed by crop content
  // hash + engine key (accepted | rejected only; an engine failure is never stored here) and the per-PDF region
  // mapping keyed by (pdf_sha, region_id, engine_key). Additive: dropping them loses cached OCR text only.
  private migrateToV38(): void {
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS region_ocr_results (
          crop_hash TEXT NOT NULL CHECK (length(crop_hash) = 64),
          engine_key TEXT NOT NULL CHECK (length(engine_key) BETWEEN 1 AND 128),
          status TEXT NOT NULL CHECK (status IN ('accepted','rejected')),
          text TEXT CHECK (text IS NULL OR length(text) <= 4096),
          confidence REAL CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 100)),
          reason TEXT CHECK (reason IS NULL OR length(reason) <= 32),
          created_at TEXT NOT NULL,
          CHECK ((status = 'accepted') = (text IS NOT NULL)),
          PRIMARY KEY (crop_hash, engine_key)
        );
        CREATE TABLE IF NOT EXISTS region_ocr_regions (
          pdf_sha TEXT NOT NULL CHECK (length(pdf_sha) = 64),
          region_id TEXT NOT NULL CHECK (length(region_id) = 64),
          engine_key TEXT NOT NULL CHECK (length(engine_key) BETWEEN 1 AND 128),
          verdict TEXT NOT NULL CHECK (verdict IN ('candidate','art','map_like','failed','capped')),
          rule TEXT CHECK (rule IS NULL OR length(rule) <= 32),
          crop_hash TEXT CHECK (crop_hash IS NULL OR length(crop_hash) = 64),
          attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
          PRIMARY KEY (pdf_sha, region_id, engine_key)
        );
        CREATE INDEX IF NOT EXISTS idx_ror_crop_hash ON region_ocr_regions(crop_hash, engine_key);
      `);
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(38);
    })();
  }

  // #340 (plan .omc/02_plans/resolved/issue-340.md): the per-UTC-day budget of whole-document chunk classification
  // calls (import, re-index, swap, rebuild, manual vectorize), reserved all or nothing before any call. Separate from
  // the region-assist counters (llm_assist_day_asks). Additive.
  private migrateToV39(): void {
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS llm_classify_day_calls (
          day TEXT PRIMARY KEY CHECK (length(day) = 10),
          calls INTEGER NOT NULL CHECK (calls >= 0)
        );
      `);
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(39);
    })();
  }

  // #464 (plan .omc/02_plans/issue-464.md Phase 1, A3): the md-change retry debt of a game-data extraction outage.
  // `gd_retry_md_hash` is the staging md hash a retry is owed for, `gd_retry_count` the automatic retries claimed for
  // it. Idempotent (ALTER guarded by `PRAGMA table_info`, INSERT OR IGNORE) so it re-runs.
  private migrateToV40(): void {
    this.db.transaction(() => {
      const hasColumn = (column: string): boolean =>
        (this.db.prepare('PRAGMA table_info(documents)').all() as Array<{ name: string }>).some((c) => c.name === column);
      const columns: Array<[string, string]> = [
        ['gd_retry_md_hash', "TEXT CHECK (gd_retry_md_hash IS NULL OR (typeof(gd_retry_md_hash) = 'text' AND length(gd_retry_md_hash) = 64 AND gd_retry_md_hash NOT GLOB '*[^0-9a-f]*'))"],
        ['gd_retry_count', "INTEGER NOT NULL DEFAULT 0 CHECK (typeof(gd_retry_count) = 'integer' AND gd_retry_count >= 0)"],
      ];
      for (const [column, decl] of columns) {
        if (!hasColumn(column)) this.db.exec(`ALTER TABLE documents ADD COLUMN ${column} ${decl}`);
      }
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(40);
    })();
  }

  // #270 (plan .omc/02_plans/resolved/issue-270.md Phase 2): wizard armor is worn at creation. Equips never-touched
  // seeded armor rows (equipped = 0 with a head/body/set column slot: only the seed leaves that shape; unequip, evict and
  // restore NULL the slot) unless an equipped non-shield armor row of the same character conflicts. Only flips
  // `equipped` 0 -> 1: never touches item_data or the slot, never unequips. item_data is read only through
  // parseJsonObject: a malformed candidate is skipped (one fixed log line), a malformed equipped row blocks (fail
  // closed). Idempotent (a second run finds no conflict-free candidate it has not already equipped).
  private migrateToV41(): void {
    type Row = { id: string; character_id: string; item_category: string; item_data: string | null; slot: string | null };
    this.db.transaction(() => {
      const candidates = this.db.prepare(`SELECT id, character_id, item_category, item_data, slot FROM character_inventory
        WHERE item_category = 'armor' AND equipped = 0 AND slot IN ('head', 'body', 'set')
        ORDER BY character_id, acquired_at, id`).all() as Row[];
      const equippedOf = this.db.prepare(`SELECT id, character_id, item_category, item_data, slot FROM character_inventory
        WHERE character_id = ? AND item_category = 'armor' AND equipped = 1`);
      const equip = this.db.prepare('UPDATE character_inventory SET equipped = 1 WHERE id = ? AND character_id = ? AND equipped = 0');
      const locations = (slot: string): string[] => (slot === 'set' ? ['head', 'body'] : [slot]);
      // Locations an equipped row may cover; null = unreadable (fail closed: conflicts with everything).
      const heldBy = (row: Row): string[] | null => {
        const data = parseJsonObject(row.item_data);
        if (data === null) return null;
        if (row.slot === 'head' || row.slot === 'body' || row.slot === 'set') return locations(row.slot);
        const held = new Set<string>();
        const covers = ownValue(data, 'covers');
        if (Array.isArray(covers)) for (const c of covers) if (c === 'head' || c === 'body') held.add(c);
        const itemSlot = ownValue(data, 'slot');
        if (itemSlot === 'head' || itemSlot === 'body' || itemSlot === 'set') for (const l of locations(itemSlot)) held.add(l);
        return [...held];
      };
      let malformed = 0;
      for (const row of candidates) {
        if (parseJsonObject(row.item_data) === null) { malformed++; continue; }
        if (shieldRowHp({ item_category: row.item_category, item_data: row.item_data as string })) continue;
        const wanted = locations(row.slot as string);
        const conflict = (equippedOf.all(row.character_id) as Row[]).some((e) => {
          if (parseJsonObject(e.item_data) === null) return true;
          if (shieldRowHp({ item_category: e.item_category, item_data: e.item_data as string })) return false;
          const held = heldBy(e);
          return held === null || held.some((l) => wanted.includes(l));
        });
        if (!conflict) equip.run(row.id, row.character_id);
      }
      if (malformed > 0) console.warn(`[DatabaseService] v41: ${malformed} seeded armor row(s) with unreadable item_data left unequipped`);
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(41);
    })();
  }

  // #272 (plan .omc/02_plans/resolved/issue-272.md Phase 2): encounters and their combatants. At most one active
  // encounter per campaign and one player row per encounter (partial unique indexes). The player row keeps
  // stats/skills/hp/armor/injuries NULL: it resolves live from the world-state character. Idempotent (IF NOT EXISTS).
  private migrateToV42(): void {
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS encounters (
          id TEXT PRIMARY KEY,
          campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
          status TEXT NOT NULL CHECK(status IN ('active','ended')),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_encounters_one_active ON encounters(campaign_id) WHERE status = 'active';
        CREATE TABLE IF NOT EXISTS encounter_combatants (
          id TEXT PRIMARY KEY,
          encounter_id TEXT NOT NULL REFERENCES encounters(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK(kind IN ('player','npc')),
          name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
          npc_id TEXT REFERENCES npcs(id) ON DELETE SET NULL,
          stats TEXT,
          skills TEXT,
          hp_current INTEGER,
          hp_max INTEGER,
          armor TEXT,
          critical_injuries TEXT,
          death_save_penalty INTEGER NOT NULL DEFAULT 0,
          defeated INTEGER NOT NULL DEFAULT 0 CHECK(defeated IN (0,1)),
          sort INTEGER NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_combatants_one_player ON encounter_combatants(encounter_id) WHERE kind = 'player';
        CREATE INDEX IF NOT EXISTS idx_combatants_encounter ON encounter_combatants(encounter_id, sort);
      `);
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(42);
    })();
  }

  /**
   * #469: Initiative per combatant and the turn state per encounter. `initiative` NULL = not rolled; `initiative_roll`
   * is the JSON roll record; `round` NULL = Initiative not rolled; `active_combatant_id` has no FK (written only from
   * ids of that encounter); `turn_version` is the next-turn compare-and-swap token. Each column is added only when absent.
   */
  private migrateToV43(): void {
    this.db.transaction(() => {
      const hasColumn = (table: string, column: string): boolean =>
        (this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === column);
      const columns: Array<[string, string, string]> = [
        ['encounter_combatants', 'initiative', 'INTEGER CHECK (initiative IS NULL OR initiative BETWEEN -100 AND 100)'],
        ['encounter_combatants', 'initiative_roll', 'TEXT'],
        ['encounters', 'round', 'INTEGER CHECK (round IS NULL OR round >= 1)'],
        ['encounters', 'active_combatant_id', 'TEXT'],
        ['encounters', 'turn_version', 'INTEGER NOT NULL DEFAULT 0 CHECK (turn_version >= 0)'],
      ];
      for (const [table, column, decl] of columns) {
        if (!hasColumn(table, column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
      }
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(43);
    })();
  }

  // #470 (plan .omc/02_plans/resolved/issue-470.md Assumption 13): the wizard seed stored `item_data.equipped: true` on
  // weapon rows but left the column at its default 0, so seeded weapons were never "equipped" for an attack. Equips
  // only rows whose parsed item_data has an own `equipped === true`; unreadable rows are skipped (counted, fixed log).
  // Weapons have no hand slot, so there is no conflict check. Safe to run twice.
  private migrateToV44(): void {
    type Row = { id: string; character_id: string; item_data: string | null };
    this.db.transaction(() => {
      const candidates = this.db.prepare(`SELECT id, character_id, item_data FROM character_inventory
        WHERE item_category IN ('weapon', 'weapons') AND equipped = 0`).all() as Row[];
      const equip = this.db.prepare('UPDATE character_inventory SET equipped = 1 WHERE id = ? AND character_id = ? AND equipped = 0');
      let malformed = 0;
      for (const row of candidates) {
        const data = parseJsonObject(row.item_data);
        if (data === null) { malformed++; continue; }
        if (ownValue(data, 'equipped') === true) equip.run(row.id, row.character_id);
      }
      if (malformed > 0) console.warn(`[DatabaseService] v44: ${malformed} weapon row(s) with unreadable item_data left unequipped`);
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(44);
    })();
  }

  // #649: NPC weapon quality and jam per armed attack kind (`weapons` JSON, NULL = standard and not jammed) and the
  // GM-entered worst worn-armor penalty. ADD COLUMN only, so existing rows are kept. Safe to run twice.
  private migrateToV45(): void {
    this.db.transaction(() => {
      const existing = new Set(
        (this.db.prepare('PRAGMA table_info(encounter_combatants)').all() as Array<{ name: string }>).map((c) => c.name),
      );
      if (!existing.has('weapons')) this.db.exec('ALTER TABLE encounter_combatants ADD COLUMN weapons TEXT');
      if (!existing.has('armor_penalty')) {
        this.db.exec(`ALTER TABLE encounter_combatants ADD COLUMN armor_penalty INTEGER NOT NULL DEFAULT 0
          CHECK (armor_penalty BETWEEN -10 AND 0)`);
      }
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(45);
    })();
  }

  // #488: every stored character gets a full Luck Pool (`data.current_luck`), as the server writes it from now on.
  // Rows with a usable stored value, without a LUCK STAT or with unreadable data are left as they are. Safe to run twice.
  private migrateToV46(): void {
    this.db.transaction(() => {
      const rows = this.db.prepare('SELECT id, data FROM characters').all() as Array<{ id: string; data: string }>;
      const update = this.db.prepare('UPDATE characters SET data = ? WHERE id = ?');
      for (const row of rows) {
        const data = parseJsonObject(row.data);
        const luck = currentLuck(data);
        if (data === null || luck === null || ownValue(data, 'current_luck') === luck) continue;
        const json = JSON.stringify({ ...data, current_luck: luck });
        if (json.length <= MAX_CHARACTER_DATA_LENGTH) update.run(json, row.id); // else absent, which also means full
      }
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(46);
    })();
  }

  /** #567: an installed program is linked to its deck (`legacyDeckLinks`); before, only `equipped` said it was on one. */
  private migrateToV47(): void {
    this.db.transaction(() => {
      const owners = this.db.prepare("SELECT DISTINCT character_id AS id FROM character_inventory WHERE item_category = 'programs'").all() as Array<{ id: string }>;
      const select = this.db.prepare("SELECT * FROM character_inventory WHERE character_id = ? AND item_category = 'programs'");
      const update = this.db.prepare('UPDATE character_inventory SET item_data = ?, equipped = ?, quantity = ? WHERE id = ?');
      const insert = this.db.prepare(`
        INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
        VALUES (@id, @character_id, @item_key, @item_name, @item_category, @item_data, @quantity, @purchase_price, @acquired_at, @equipped, @slot)
      `);
      for (const { id } of owners) {
        const { changed, added } = legacyDeckLinks(select.all(id) as LinkRow[], uuidv4);
        for (const row of changed) update.run(row.item_data, row.equipped, row.quantity, row.id);
        for (const row of added) insert.run(row);
      }
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(47);
    })();
  }

  /** #580: STATs of an NPC lowered for an hour (`readTimedPenalties`); NULL = none. */
  private migrateToV48(): void {
    this.db.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(encounter_combatants)').all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === 'timed_penalties')) this.db.exec('ALTER TABLE encounter_combatants ADD COLUMN timed_penalties TEXT');
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(48);
    })();
  }

  /** #581: the place of a Defense in the Initiative queue (`CombatantView.defense_spot`); NULL = no Defense. */
  private migrateToV49(): void {
    this.db.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(encounter_combatants)').all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === 'defense_spot')) this.db.exec('ALTER TABLE encounter_combatants ADD COLUMN defense_spot TEXT');
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(49);
    })();
  }

  /** #519: the Attack Action of a combatant in a Round (`readTurnAction`); NULL = not used. */
  private migrateToV50(): void {
    this.db.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(encounter_combatants)').all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === 'turn_action')) this.db.exec('ALTER TABLE encounter_combatants ADD COLUMN turn_action TEXT');
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(50);
    })();
  }

  /** #523: how many of their own Turns still have to end before a combatant no longer has to get to cover (`must_take_cover`); 0 = nothing. */
  private migrateToV51(): void {
    this.db.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(encounter_combatants)').all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === 'take_cover')) this.db.exec('ALTER TABLE encounter_combatants ADD COLUMN take_cover INTEGER NOT NULL DEFAULT 0');
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(51);
    })();
  }

  /** #524: a blast that missed and has not landed yet (`readBlast`); NULL = none. */
  private migrateToV52(): void {
    this.db.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(encounters)').all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === 'blast')) this.db.exec('ALTER TABLE encounters ADD COLUMN blast TEXT');
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(52);
    })();
  }

  /** #525: the shield a combatant carries (`readShield`); NULL = none. */
  private migrateToV53(): void {
    this.db.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(encounter_combatants)').all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === 'shield')) this.db.exec('ALTER TABLE encounter_combatants ADD COLUMN shield TEXT');
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(53);
    })();
  }

  /** #526: who holds whom (`readGrapples`), and what else is the matter with a combatant (`readConditions`); NULL = nothing. */
  private migrateToV54(): void {
    this.db.transaction(() => {
      for (const [table, column] of [['encounters', 'grapples'], ['encounter_combatants', 'conditions']] as const) {
        const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
        if (!columns.some((c) => c.name === column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
      }
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(54);
    })();
  }

  /** #527: what a combatant hit, tried and faced this Round (`readTurnLog`); NULL = nothing. */
  private migrateToV55(): void {
    this.db.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(encounter_combatants)').all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === 'turn_log')) this.db.exec('ALTER TABLE encounter_combatants ADD COLUMN turn_log TEXT');
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(55);
    })();
  }

  /** #528: the ambush a fight began with (`readAmbush`); NULL = none. */
  private migrateToV56(): void {
    this.db.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(encounters)').all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === 'ambush')) this.db.exec('ALTER TABLE encounters ADD COLUMN ambush TEXT');
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(56);
    })();
  }

  /** #787: the Turn the GM plays for an NPC (`readEnemyTurn`); NULL = none. */
  private migrateToV57(): void {
    this.db.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(encounters)').all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === 'enemy_turn')) this.db.exec('ALTER TABLE encounters ADD COLUMN enemy_turn TEXT');
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(57);
    })();
  }

  /**
   * #789: what undoing a Turn needs, all of it gone with the next Turn (`TurnUndoService`). `turn_undo`: the world state and the rows as they
   * were when the Turn began. `turn_files`: Architecture files as they were before something in the Turn changed them. `turn_dice`: its dice in
   * order; `used = 0` after an undo, so they come again.
   */
  private migrateToV58(): void {
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS turn_undo (
          campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE,
          id TEXT NOT NULL,
          turn TEXT NOT NULL,
          schema INTEGER NOT NULL,
          world TEXT NOT NULL,
          rows TEXT NOT NULL,
          restoring INTEGER NOT NULL DEFAULT 0 CHECK(restoring IN (0,1))
        );
        CREATE TABLE IF NOT EXISTS turn_files (
          campaign_id TEXT NOT NULL REFERENCES turn_undo(campaign_id) ON DELETE CASCADE,
          path TEXT NOT NULL,
          content TEXT,
          PRIMARY KEY (campaign_id, path)
        );
        CREATE TABLE IF NOT EXISTS turn_dice (
          n INTEGER PRIMARY KEY AUTOINCREMENT,
          campaign_id TEXT NOT NULL REFERENCES turn_undo(campaign_id) ON DELETE CASCADE,
          stream TEXT NOT NULL,
          lo INTEGER NOT NULL,
          hi INTEGER NOT NULL,
          value INTEGER NOT NULL,
          used INTEGER NOT NULL DEFAULT 1 CHECK(used IN (0,1))
        );
        CREATE INDEX IF NOT EXISTS idx_turn_dice_next ON turn_dice(campaign_id, stream, lo, hi, used, n);
      `);
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(58);
    })();
  }

  /** #615: the Role of an NPC (one of CYBERPUNK_ROLES) and the rank of its Role Ability; NULL = none, not entered. */
  private migrateToV59(): void {
    this.db.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(npcs)').all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === 'role')) this.db.exec('ALTER TABLE npcs ADD COLUMN role TEXT');
      if (!columns.some((c) => c.name === 'role_ability_rank')) {
        this.db.exec('ALTER TABLE npcs ADD COLUMN role_ability_rank INTEGER CHECK(role_ability_rank IS NULL OR role_ability_rank BETWEEN 1 AND 10)');
      }
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(59);
    })();
  }

  /** #618: the in-game moment of a campaign (`YYYY-MM-DDTHH`, `shared/rules/calendar.ts`); NULL = the start of the game. */
  private migrateToV60(): void {
    this.db.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(campaigns)').all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === 'game_time')) this.db.exec('ALTER TABLE campaigns ADD COLUMN game_time TEXT');
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(60);
    })();
  }

  /** #542: the call for Trauma Team of a fight (`shared/combat/traumaCall.ts`), JSON, server-only. */
  private migrateToV67(): void {
    this.db.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(encounters)').all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === 'trauma_team')) this.db.exec('ALTER TABLE encounters ADD COLUMN trauma_team TEXT');
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(67);
    })();
  }

  /** #634: what an NPC made from a stat block keeps of it next to their own STATs and Skills (`src/shared/combat/statBlocks.ts`, `NpcBlock`); NULL for all others. */
  private migrateToV68(): void {
    this.db.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(npcs)').all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === 'stat_block')) this.db.exec('ALTER TABLE npcs ADD COLUMN stat_block TEXT');
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(68);
    })();
  }

  /** #635: which NPC rows of a fight came as one group and what is different about them (`shared/combat/encounterGroup.ts`), JSON, server-only. */
  private migrateToV69(): void {
    this.db.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(encounters)').all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === 'npc_groups')) this.db.exec('ALTER TABLE encounters ADD COLUMN npc_groups TEXT');
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(69);
    })();
  }

  /** #640: when Corporate police come to this fight, and that they have (`src/shared/combat/corpPolice.ts`); server-only. NULL: nobody comes. */
  private migrateToV70(): void {
    this.db.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(encounters)').all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === 'corp_police')) this.db.exec('ALTER TABLE encounters ADD COLUMN corp_police TEXT');
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(70);
    })();
  }

  /** #501: the bare Role Ability rank becomes a record of its gains (`shared/rules/roleRanks.ts`). A row without a usable rank stays without one. Safe to run twice. */
  private migrateToV72(): void {
    this.db.transaction(() => {
      const update = this.db.prepare('UPDATE characters SET data = ? WHERE id = ?');
      for (const row of this.db.prepare('SELECT id, data FROM characters').all() as Array<{ id: string; data: string }>) {
        const data = parseJsonObject(row.data);
        const ranks = readRoleRanks(data);
        if (data === null || ranks.length === 0) continue;
        storeRoleRanks(data, ranks);
        const json = JSON.stringify(data);
        if (json.length <= MAX_CHARACTER_DATA_LENGTH) update.run(json, row.id); // else `readRoleRanks` derives it each time
      }
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(72);
    })();
  }

  /** #504: whether an NPC is a fan of the campaign's character (`src/shared/rules/charismaticImpact.ts`). */
  private migrateToV73(): void {
    this.db.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(npcs)').all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === 'fan')) this.db.exec('ALTER TABLE npcs ADD COLUMN fan INTEGER NOT NULL DEFAULT 0 CHECK(fan IN (0, 1))');
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(73);
    })();
  }

  /** #641: the patron's hidden hold (`src/main/services/character/patronHold.ts`). The GM's only: no answer to the player may have it. */
  private migrateToV71(): void {
    this.db.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(characters)').all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === 'patron_hold')) this.db.exec('ALTER TABLE characters ADD COLUMN patron_hold TEXT');
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(71);
    })();
  }

  /**
   * #25: which lore chunks the world reader has read (`services/world/WorldReader.ts`), by content hash, so a re-index
   * pays for nothing twice; `entities.read_version` marks its rows (NULL = the older extract route's).
   */
  private migrateToV66(): void {
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS world_reads (
          document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          chunk_hash TEXT NOT NULL,
          version INTEGER NOT NULL,
          done INTEGER NOT NULL DEFAULT 0 CHECK(done IN (0, 1)),
          attempts INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (document_id, chunk_hash)
        );
      `);
      const columns = this.db.prepare('PRAGMA table_info(entities)').all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === 'read_version')) this.db.exec('ALTER TABLE entities ADD COLUMN read_version INTEGER');
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(66);
    })();
  }

  /** #643: the player's lines and veils (`shared/rules/tableRules.ts`), each a JSON list of strings. */
  private migrateToV65(): void {
    this.db.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(campaigns)').all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === 'lines')) this.db.exec("ALTER TABLE campaigns ADD COLUMN lines TEXT NOT NULL DEFAULT '[]'");
      if (!columns.some((c) => c.name === 'veils')) this.db.exec("ALTER TABLE campaigns ADD COLUMN veils TEXT NOT NULL DEFAULT '[]'");
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(65);
    })();
  }

  /** #812: the snapshot that is being restored (`SessionManager.resumeRestores`); NULL = none. */
  private migrateToV64(): void {
    this.db.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(campaigns)').all() as Array<{ name: string }>;
      if (!columns.some((c) => c.name === 'restoring')) this.db.exec('ALTER TABLE campaigns ADD COLUMN restoring TEXT');
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(64);
    })();
  }

  /** #628: one I.P. award per session. An install that already has a session with two keeps its rows and goes without the index; `IpService.recordAward` checks as well. */
  private migrateToV63(): void {
    this.db.transaction(() => {
      const twice = this.db.prepare("SELECT 1 FROM ip_history WHERE type = 'earn' AND session_id IS NOT NULL GROUP BY campaign_id, session_id HAVING COUNT(*) > 1 LIMIT 1").get();
      if (!twice) this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_ip_history_award ON ip_history(campaign_id, session_id) WHERE type = 'earn'");
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(63);
    })();
  }

  /** #626: who lost a Facedown to whom (`shared/combat/facedown.ts`), and an NPC's Reputation in the fight (NULL = nobody entered one). */
  private migrateToV62(): void {
    this.db.transaction(() => {
      const has = (table: 'campaigns' | 'encounter_combatants', name: string) => (this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === name);
      if (!has('campaigns', 'facedown')) this.db.exec('ALTER TABLE campaigns ADD COLUMN facedown TEXT');
      if (!has('encounter_combatants', 'reputation')) {
        this.db.exec('ALTER TABLE encounter_combatants ADD COLUMN reputation INTEGER CHECK(reputation IS NULL OR reputation BETWEEN -10 AND 10)');
      }
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(62);
    })();
  }

  /** #622: ledger entries for what the character earns (`income`); `barter` is for #122. A CHECK can only change with its table. */
  private migrateToV61(): void {
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE character_transactions_v61 (
          id TEXT PRIMARY KEY,
          character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
          type TEXT NOT NULL CHECK(type IN ('purchase','sell','adjustment','seed','income','barter')),
          amount INTEGER NOT NULL,
          balance_after INTEGER NOT NULL,
          description TEXT NOT NULL,
          item_ids TEXT,
          created_at TEXT NOT NULL
        );
        INSERT INTO character_transactions_v61 (id, character_id, type, amount, balance_after, description, item_ids, created_at)
          SELECT id, character_id, type, amount, balance_after, description, item_ids, created_at FROM character_transactions ORDER BY rowid;
        DROP TABLE character_transactions;
        ALTER TABLE character_transactions_v61 RENAME TO character_transactions;
        CREATE INDEX idx_transactions_character ON character_transactions(character_id);
      `);
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version) VALUES (?)').run(61);
    })();
  }

  private migrateToV31(): void {
    // Add session_id FK to session_beats (SQLite requires full table recreation to add FKs).
    this.db.pragma('foreign_keys = OFF');
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE session_beats_v31 (
          id TEXT PRIMARY KEY,
          campaign_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          type TEXT NOT NULL CHECK (type IN ('goal_set','goal_shift','beat_resolved')),
          description TEXT NOT NULL,
          outcome TEXT CHECK (outcome IN ('success','partial','failure')),
          created_at TEXT NOT NULL,
          FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE,
          FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
        );
        INSERT INTO session_beats_v31 SELECT * FROM session_beats;
        DROP TABLE session_beats;
        ALTER TABLE session_beats_v31 RENAME TO session_beats;
        CREATE INDEX idx_session_beats_session ON session_beats(campaign_id, session_id);
      `);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(31);
    })();
    this.db.pragma('foreign_keys = ON');
  }

  private migrateToV30(): void {
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE session_beats (
          id TEXT PRIMARY KEY,
          campaign_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          type TEXT NOT NULL CHECK (type IN ('goal_set','goal_shift','beat_resolved')),
          description TEXT NOT NULL,
          outcome TEXT CHECK (outcome IN ('success','partial','failure')),
          created_at TEXT NOT NULL,
          FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE,
          FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
        );
        CREATE INDEX idx_session_beats_session ON session_beats(campaign_id, session_id);
      `);
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(30);
    })();
  }

  getDatabase(): Database.Database {
    return this.db;
  }

  close(): void {
    this.db.close();
  }
}
