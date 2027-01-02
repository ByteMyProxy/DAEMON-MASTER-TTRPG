import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { DatabaseService } from './sqlite.js';
import { MAX_CHARACTER_DATA_LENGTH } from '../../../shared/schemas/character-library.js';
import fs from 'fs';
import path from 'path';

// Under the per-file DATA_DIR (vitest.setup.ts), never a fixed cwd path: two concurrent runs from the same checkout
// shared `./test-data-db` and failed with `disk I/O error`.
const TEST_DB_DIR = path.join(process.env.DATA_DIR as string, 'test-data-db');
const TEST_DB = path.join(TEST_DB_DIR, 'test.sqlite');

beforeEach(() => {
  if (fs.existsSync(TEST_DB_DIR)) {
    fs.rmSync(TEST_DB_DIR, { recursive: true });
  }
});

afterEach(() => {
  if (fs.existsSync(TEST_DB_DIR)) {
    fs.rmSync(TEST_DB_DIR, { recursive: true });
  }
});

describe('DatabaseService - schema', () => {
  it('creates all tables on first run', () => {
    const db = new DatabaseService(TEST_DB);

    const tables = db.getDatabase().prepare(
      "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
    ).all() as { name: string }[];

    const tableNames = tables.map(t => t.name);
    expect(tableNames).toContain('campaigns');
    expect(tableNames).toContain('sessions');
    expect(tableNames).toContain('snapshots');
    expect(tableNames).toContain('schema_version');

    db.close();
  });

  it('tracks schema version', () => {
    const db = new DatabaseService(TEST_DB);

    const version = db.getDatabase().prepare(
      'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1'
    ).get() as { version: number };

    expect(version.version).toBe(73);
    db.close();
  });

  it('adds section_title and section_path columns in v2 migration', () => {
    const db = new DatabaseService(TEST_DB);

    const columns = db.getDatabase().prepare(
      'PRAGMA table_info(text_chunks)'
    ).all() as Array<{ name: string }>;

    const columnNames = columns.map(c => c.name);
    expect(columnNames).toContain('section_title');
    expect(columnNames).toContain('section_path');

    db.close();
  });

  it('creates v2 RAG tables', () => {
    const db = new DatabaseService(TEST_DB);

    const tables = db.getDatabase().prepare(
      "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
    ).all() as { name: string }[];

    const tableNames = tables.map(t => t.name);
    expect(tableNames).toContain('documents');
    expect(tableNames).toContain('text_chunks');

    db.close();
  });

  it('creates v2 indexes', () => {
    const db = new DatabaseService(TEST_DB);

    const indexes = db.getDatabase().prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND sql IS NOT NULL"
    ).all() as { name: string }[];

    const indexNames = indexes.map(i => i.name);
    expect(indexNames).toContain('idx_documents_campaign');
    expect(indexNames).toContain('idx_documents_hash');
    expect(indexNames).toContain('idx_text_chunks_document');
    expect(indexNames).toContain('idx_text_chunks_unique');

    db.close();
  });

  it('enables WAL journal mode', () => {
    const db = new DatabaseService(TEST_DB);

    const result = db.getDatabase().prepare(
      'PRAGMA journal_mode'
    ).get() as { journal_mode: string };

    expect(result.journal_mode).toBe('wal');
    db.close();
  });

  it('enables foreign keys', () => {
    const db = new DatabaseService(TEST_DB);

    const result = db.getDatabase().prepare(
      'PRAGMA foreign_keys'
    ).get() as { foreign_keys: number };

    expect(result.foreign_keys).toBe(1);
    db.close();
  });

  it('creates indexes', () => {
    const db = new DatabaseService(TEST_DB);

    const indexes = db.getDatabase().prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND sql IS NOT NULL"
    ).all() as { name: string }[];

    const indexNames = indexes.map(i => i.name);
    expect(indexNames).toContain('idx_campaigns_last_played');
    expect(indexNames).toContain('idx_sessions_campaign');
    expect(indexNames).toContain('idx_snapshots_campaign');

    db.close();
  });

  it('creates v3 entities table', () => {
    const db = new DatabaseService(TEST_DB);

    const tables = db.getDatabase().prepare(
      "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
    ).all() as { name: string }[];

    const tableNames = tables.map(t => t.name);
    expect(tableNames).toContain('entities');

    db.close();
  });

  it('creates v3 indexes', () => {
    const db = new DatabaseService(TEST_DB);

    const indexes = db.getDatabase().prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND sql IS NOT NULL"
    ).all() as { name: string }[];

    const indexNames = indexes.map(i => i.name);
    expect(indexNames).toContain('idx_entities_document');
    expect(indexNames).toContain('idx_entities_type');
    expect(indexNames).toContain('idx_entities_name');
    expect(indexNames).toContain('idx_entities_dedup');

    db.close();
  });

  it('creates v4 characters table', () => {
    const db = new DatabaseService(TEST_DB);

    const tables = db.getDatabase().prepare(
      "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
    ).all() as { name: string }[];

    const tableNames = tables.map(t => t.name);
    expect(tableNames).toContain('characters');

    db.close();
  });

  it('creates v4 indexes', () => {
    const db = new DatabaseService(TEST_DB);

    const indexes = db.getDatabase().prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND sql IS NOT NULL"
    ).all() as { name: string }[];

    const indexNames = indexes.map(i => i.name);
    expect(indexNames).toContain('idx_characters_name');
    expect(indexNames).toContain('idx_characters_role');

    db.close();
  });
});

describe('DatabaseService - security', () => {
  it('prevents SQL injection in campaign names', () => {
    const db = new DatabaseService(TEST_DB);
    const malicious = "'; DROP TABLE campaigns; --";

    const stmt = db.getDatabase().prepare(
      'INSERT INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)'
    );
    expect(() => {
      stmt.run('test-id', malicious, new Date().toISOString(), 'gritty', 0.1, 0);
    }).not.toThrow();

    // Verify table still exists and data is stored correctly
    const result = db.getDatabase().prepare(
      'SELECT name FROM campaigns WHERE id = ?'
    ).get('test-id') as { name: string };

    expect(result.name).toBe(malicious);
    db.close();
  });

  it('enforces foreign key constraints', () => {
    const db = new DatabaseService(TEST_DB);

    expect(() => {
      db.getDatabase().prepare(
        'INSERT INTO sessions (id, campaign_id, started_at) VALUES (?, ?, ?)'
      ).run('session-1', 'nonexistent-campaign', new Date().toISOString());
    }).toThrow();

    db.close();
  });

  it('cascades deletes from campaigns to sessions', () => {
    const db = new DatabaseService(TEST_DB);
    const now = new Date().toISOString();

    // Create campaign
    db.getDatabase().prepare(
      'INSERT INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('camp-1', 'Test', now, 'gritty', 0.1, 0);

    // Create session linked to campaign
    db.getDatabase().prepare(
      'INSERT INTO sessions (id, campaign_id, started_at) VALUES (?, ?, ?)'
    ).run('sess-1', 'camp-1', now);

    // Delete campaign
    db.getDatabase().prepare('DELETE FROM campaigns WHERE id = ?').run('camp-1');

    // Verify session was cascade deleted
    const session = db.getDatabase().prepare(
      'SELECT * FROM sessions WHERE id = ?'
    ).get('sess-1');

    expect(session).toBeUndefined();
    db.close();
  });

  it('cascades deletes from campaigns to documents', () => {
    const db = new DatabaseService(TEST_DB);
    const now = new Date().toISOString();

    db.getDatabase().prepare(
      'INSERT INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('camp-1', 'Test', now, 'gritty', 0.1, 0);

    db.getDatabase().prepare(
      'INSERT INTO documents (id, campaign_id, filename, file_hash, uploaded_at, source_type) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('doc-1', 'camp-1', 'test.pdf', 'abc123', now, 'pdf');

    db.getDatabase().prepare('DELETE FROM campaigns WHERE id = ?').run('camp-1');

    const doc = db.getDatabase().prepare(
      'SELECT * FROM documents WHERE id = ?'
    ).get('doc-1');

    expect(doc).toBeUndefined();
    db.close();
  });

  it('cascades deletes from documents to text_chunks', () => {
    const db = new DatabaseService(TEST_DB);
    const now = new Date().toISOString();

    db.getDatabase().prepare(
      'INSERT INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('camp-1', 'Test', now, 'gritty', 0.1, 0);

    db.getDatabase().prepare(
      'INSERT INTO documents (id, campaign_id, filename, file_hash, uploaded_at, source_type) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('doc-1', 'camp-1', 'test.pdf', 'abc123', now, 'pdf');

    db.getDatabase().prepare(
      'INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('chunk-1', 'doc-1', 0, 'test content', 1, 1);

    db.getDatabase().prepare('DELETE FROM documents WHERE id = ?').run('doc-1');

    const chunk = db.getDatabase().prepare(
      'SELECT * FROM text_chunks WHERE id = ?'
    ).get('chunk-1');

    expect(chunk).toBeUndefined();
    db.close();
  });

  it('enforces unique compound index on text_chunks', () => {
    const db = new DatabaseService(TEST_DB);
    const now = new Date().toISOString();

    db.getDatabase().prepare(
      'INSERT INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('camp-1', 'Test', now, 'gritty', 0.1, 0);

    db.getDatabase().prepare(
      'INSERT INTO documents (id, campaign_id, filename, file_hash, uploaded_at, source_type) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('doc-1', 'camp-1', 'test.pdf', 'abc123', now, 'pdf');

    db.getDatabase().prepare(
      'INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('chunk-1', 'doc-1', 0, 'content a', 1, 1);

    expect(() => {
      db.getDatabase().prepare(
        'INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end) VALUES (?, ?, ?, ?, ?, ?)'
      ).run('chunk-2', 'doc-1', 0, 'content b', 1, 1);
    }).toThrow();

    db.close();
  });

  it('enforces unique constraint on entities (document_id, name, entity_type)', () => {
    const db = new DatabaseService(TEST_DB);
    const now = new Date().toISOString();

    db.getDatabase().prepare(
      'INSERT INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('camp-1', 'Test', now, 'gritty', 0.1, 0);

    db.getDatabase().prepare(
      'INSERT INTO documents (id, campaign_id, filename, file_hash, uploaded_at, source_type) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('doc-1', 'camp-1', 'test.pdf', 'abc123', now, 'pdf');

    db.getDatabase().prepare(
      'INSERT INTO entities (id, document_id, name, entity_type, description, properties, source_text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('ent-1', 'doc-1', 'Johnny Silverhand', 'npc', 'A rockerboy', '{}', 'source text', now);

    // INSERT OR IGNORE should silently skip duplicate
    const result = db.getDatabase().prepare(
      'INSERT OR IGNORE INTO entities (id, document_id, name, entity_type, description, properties, source_text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('ent-2', 'doc-1', 'Johnny Silverhand', 'npc', 'Different desc', '{}', 'source text', now);

    expect(result.changes).toBe(0);

    // Direct INSERT should throw
    expect(() => {
      db.getDatabase().prepare(
        'INSERT INTO entities (id, document_id, name, entity_type, description, properties, source_text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run('ent-3', 'doc-1', 'Johnny Silverhand', 'npc', 'Yet another desc', '{}', 'source text', now);
    }).toThrow();

    db.close();
  });

  it('cascades deletes from documents to entities', () => {
    const db = new DatabaseService(TEST_DB);
    const now = new Date().toISOString();

    db.getDatabase().prepare(
      'INSERT INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('camp-1', 'Test', now, 'gritty', 0.1, 0);

    db.getDatabase().prepare(
      'INSERT INTO documents (id, campaign_id, filename, file_hash, uploaded_at, source_type) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('doc-1', 'camp-1', 'test.pdf', 'abc123', now, 'pdf');

    db.getDatabase().prepare(
      'INSERT INTO entities (id, document_id, name, entity_type, description, properties, source_text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('ent-1', 'doc-1', 'Arasaka', 'corporation', 'A megacorp', '{}', 'source text', now);

    db.getDatabase().prepare('DELETE FROM documents WHERE id = ?').run('doc-1');

    const entity = db.getDatabase().prepare(
      'SELECT * FROM entities WHERE id = ?'
    ).get('ent-1');

    expect(entity).toBeUndefined();
    db.close();
  });

  it('sets chunk_id to NULL when text_chunk is deleted', () => {
    const db = new DatabaseService(TEST_DB);
    const now = new Date().toISOString();

    db.getDatabase().prepare(
      'INSERT INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('camp-1', 'Test', now, 'gritty', 0.1, 0);

    db.getDatabase().prepare(
      'INSERT INTO documents (id, campaign_id, filename, file_hash, uploaded_at, source_type) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('doc-1', 'camp-1', 'test.pdf', 'abc123', now, 'pdf');

    db.getDatabase().prepare(
      'INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('chunk-1', 'doc-1', 0, 'test content', 1, 1);

    db.getDatabase().prepare(
      'INSERT INTO entities (id, document_id, chunk_id, name, entity_type, description, properties, source_text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('ent-1', 'doc-1', 'chunk-1', 'Night City', 'location', 'A city', '{}', 'source text', now);

    // Delete the chunk directly (not via cascade)
    db.getDatabase().prepare('DELETE FROM text_chunks WHERE id = ?').run('chunk-1');

    const entity = db.getDatabase().prepare(
      'SELECT * FROM entities WHERE id = ?'
    ).get('ent-1') as { chunk_id: string | null };

    expect(entity).toBeDefined();
    expect(entity.chunk_id).toBeNull();
    db.close();
  });

  it('rejects invalid entity_type via CHECK constraint', () => {
    const db = new DatabaseService(TEST_DB);
    const now = new Date().toISOString();

    db.getDatabase().prepare(
      'INSERT INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('camp-1', 'Test', now, 'gritty', 0.1, 0);

    db.getDatabase().prepare(
      'INSERT INTO documents (id, campaign_id, filename, file_hash, uploaded_at, source_type) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('doc-1', 'camp-1', 'test.pdf', 'abc123', now, 'pdf');

    expect(() => {
      db.getDatabase().prepare(
        'INSERT INTO entities (id, document_id, name, entity_type, description, properties, source_text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run('ent-1', 'doc-1', 'Test', 'vehicle', 'Invalid type', '{}', 'source text', now);
    }).toThrow();

    db.close();
  });

  it('rejects source_text exceeding 5000 characters via CHECK constraint', () => {
    const db = new DatabaseService(TEST_DB);
    const now = new Date().toISOString();

    db.getDatabase().prepare(
      'INSERT INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('camp-1', 'Test', now, 'gritty', 0.1, 0);

    db.getDatabase().prepare(
      'INSERT INTO documents (id, campaign_id, filename, file_hash, uploaded_at, source_type) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('doc-1', 'camp-1', 'test.pdf', 'abc123', now, 'pdf');

    const longText = 'x'.repeat(5001);

    expect(() => {
      db.getDatabase().prepare(
        'INSERT INTO entities (id, document_id, name, entity_type, description, properties, source_text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run('ent-1', 'doc-1', 'Test', 'npc', 'A test', '{}', longText, now);
    }).toThrow();

    db.close();
  });
});

describe('DatabaseService - migrations', () => {
  it('handles reopening existing database', () => {
    // First open creates schema
    const db1 = new DatabaseService(TEST_DB);
    db1.close();

    // Second open should not error
    const db2 = new DatabaseService(TEST_DB);
    const version = db2.getDatabase().prepare(
      'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1'
    ).get() as { version: number };

    expect(version.version).toBe(73);
    db2.close();
  });

  it('v20 migration: creates parent_sections table and parent_chunk_id column', () => {
    const db = new DatabaseService(TEST_DB);
    const dbInstance = db.getDatabase();

    // parent_sections table exists with correct columns
    const tables = (dbInstance.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as Array<{ name: string }>).map(r => r.name);
    expect(tables).toContain('parent_sections');

    const psColumns = (dbInstance.prepare('PRAGMA table_info(parent_sections)').all() as Array<{ name: string }>).map(c => c.name);
    expect(psColumns).toContain('id');
    expect(psColumns).toContain('document_id');
    expect(psColumns).toContain('content');
    expect(psColumns).toContain('section_header');
    expect(psColumns).toContain('section_path');
    expect(psColumns).toContain('page_start');
    expect(psColumns).toContain('page_end');

    // text_chunks has parent_chunk_id column
    const tcColumns = (dbInstance.prepare('PRAGMA table_info(text_chunks)').all() as Array<{ name: string }>).map(c => c.name);
    expect(tcColumns).toContain('parent_chunk_id');

    // ON DELETE SET NULL: deleting parent_sections row nulls the FK
    const docId = 'test-doc-v20-' + Date.now();
    dbInstance.prepare(`INSERT INTO documents (id, scope, source_name, filename, file_hash, page_count, file_size_bytes, uploaded_at, status, source_type) VALUES (?, 'global', 'test-v20', 'test.md', 'hash-v20-' + ?, 0, 0, '2026-01-01T00:00:00Z', 'ready', 'markdown')`).run(docId, Date.now());
    const psId = 'ps-' + Date.now();
    dbInstance.prepare(`INSERT INTO parent_sections (id, document_id, content, page_start, page_end) VALUES (?, ?, 'test content', 1, 1)`).run(psId, docId);
    const chunkId = 'chunk-' + Date.now();
    dbInstance.prepare(`INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count, parent_chunk_id) VALUES (?, ?, 0, 'child content', 1, 1, 5, ?)`).run(chunkId, docId, psId);

    // Delete parent — chunk should have parent_chunk_id set to NULL
    dbInstance.prepare('DELETE FROM parent_sections WHERE id = ?').run(psId);
    const chunk = dbInstance.prepare('SELECT parent_chunk_id FROM text_chunks WHERE id = ?').get(chunkId) as { parent_chunk_id: string | null };
    expect(chunk.parent_chunk_id).toBeNull();

    db.close();
  });

  it('V22 migration: adds slot column to character_inventory', () => {
    const db = new DatabaseService(TEST_DB);
    const columns = (db.getDatabase().prepare('PRAGMA table_info(character_inventory)').all() as Array<{ name: string }>).map(c => c.name);
    expect(columns).toContain('slot');
    db.close();
  });

  it('V23 migration: adds campaign_id column to characters and creates unique index', () => {
    const db = new DatabaseService(TEST_DB);
    const columns = (db.getDatabase().prepare('PRAGMA table_info(characters)').all() as Array<{ name: string }>).map(c => c.name);
    expect(columns).toContain('campaign_id');
    const indexes = (db.getDatabase().prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='characters'").all() as Array<{ name: string }>).map(i => i.name);
    expect(indexes).toContain('idx_characters_campaign_unique');
    expect(indexes).toContain('idx_characters_campaign');
    db.close();
  });

  it('V24 migration: adds source_character_id column to characters', () => {
    const db = new DatabaseService(TEST_DB);
    const columns = (db.getDatabase().prepare('PRAGMA table_info(characters)').all() as Array<{ name: string }>).map(c => c.name);
    expect(columns).toContain('source_character_id');
    db.close();
  });

  it('V25 migration: schema version is 30 (V26+V27+V28+V29+V30 run after V25) and migration runs without error', () => {
    const db = new DatabaseService(TEST_DB);
    const ver = db.getDatabase().prepare('SELECT version FROM schema_version ORDER BY version DESC LIMIT 1').get() as { version: number };
    expect(ver.version).toBe(73);
    db.close();
  });

  it('V73 migration: an NPC from before it is nobody\'s fan, and the mark is 0 or 1 (#504)', () => {
    let db = new DatabaseService(TEST_DB);
    db.getDatabase().exec("ALTER TABLE npcs DROP COLUMN fan; DELETE FROM schema_version WHERE version >= 73; INSERT INTO campaigns (id, name, tone, created_at) VALUES ('v73', '[EXAMPLE]', 'gritty', 'now'); INSERT INTO npcs (id, campaign_id, name, relationship, first_met, created_at, updated_at) VALUES ('n73', 'v73', '[EXAMPLE] Ada', 'neutral', 'here', 'now', 'now')");
    db.close();
    db = new DatabaseService(TEST_DB);
    expect(db.getDatabase().prepare("SELECT fan FROM npcs WHERE id = 'n73'").get()).toEqual({ fan: 0 });
    expect(() => db.getDatabase().prepare("UPDATE npcs SET fan = 2 WHERE id = 'n73'").run()).toThrow(/CHECK/);
    db.close();
  });

  it('adds processing_started_at and stage_timings_json columns in v5 migration', () => {
    const db = new DatabaseService(TEST_DB);

    const columns = db.getDatabase().prepare(
      'PRAGMA table_info(documents)'
    ).all() as Array<{ name: string }>;

    const columnNames = columns.map(c => c.name);
    expect(columnNames).toContain('processing_started_at');
    expect(columnNames).toContain('stage_timings_json');

    db.close();
  });

  it('adds enabled column with default 1 in v6 migration', () => {
    const db = new DatabaseService(TEST_DB);

    const columns = db.getDatabase().prepare(
      'PRAGMA table_info(documents)'
    ).all() as Array<{ name: string; dflt_value: string | null }>;

    const enabledCol = columns.find(c => c.name === 'enabled');
    expect(enabledCol).toBeDefined();
    expect(enabledCol?.dflt_value).toBe('1');

    db.close();
  });

  it('adds end_reason, name, name_locked columns in v14 migration', () => {
    const db = new DatabaseService(TEST_DB);

    const columns = db.getDatabase().prepare(
      'PRAGMA table_info(sessions)'
    ).all() as Array<{ name: string; dflt_value: string | null; notnull: number }>;

    const columnNames = columns.map(c => c.name);
    expect(columnNames).toContain('end_reason');
    expect(columnNames).toContain('name');
    expect(columnNames).toContain('name_locked');

    const nameLocked = columns.find(c => c.name === 'name_locked');
    expect(nameLocked?.dflt_value).toBe('0');
    expect(nameLocked?.notnull).toBe(1);

    db.close();
  });

  it('creates chunks_fts FTS5 virtual table in v3 migration', () => {
    const db = new DatabaseService(TEST_DB);

    const row = db.getDatabase().prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name='chunks_fts'`
    ).get() as { name: string } | undefined;

    expect(row?.name).toBe('chunks_fts');
    db.close();
  });

  it('INSERT trigger populates chunks_fts when text_chunks row is added', () => {
    const db = new DatabaseService(TEST_DB);
    const now = new Date().toISOString();

    db.getDatabase().prepare(
      `INSERT INTO documents (id, filename, file_hash, uploaded_at, status, source_type, scope, source_name)
       VALUES ('doc-fts-1', 'test.pdf', 'h1', ?, 'ready', 'pdf', 'global', 'test-source')`
    ).run(now);

    db.getDatabase().prepare(
      `INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count)
       VALUES ('tc-fts-1', 'doc-fts-1', 0, 'netrunner hacking', 1, 1, 10)`
    ).run();

    const ftsRow = db.getDatabase().prepare(
      `SELECT chunk_id FROM chunks_fts WHERE chunks_fts MATCH '"netrunner"'`
    ).get() as { chunk_id: string } | undefined;

    expect(ftsRow?.chunk_id).toBe('tc-fts-1');
    db.close();
  });

  it('DELETE trigger removes chunks_fts row when text_chunks row is deleted', () => {
    const db = new DatabaseService(TEST_DB);
    const now = new Date().toISOString();

    db.getDatabase().prepare(
      `INSERT INTO documents (id, filename, file_hash, uploaded_at, status, source_type, scope, source_name)
       VALUES ('doc-fts-2', 'test.pdf', 'h2', ?, 'ready', 'pdf', 'global', 'test-source')`
    ).run(now);

    db.getDatabase().prepare(
      `INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count)
       VALUES ('tc-fts-2', 'doc-fts-2', 0, 'cyberpunk rules', 1, 1, 10)`
    ).run();

    // Verify it was added
    const before = db.getDatabase().prepare(
      `SELECT chunk_id FROM chunks_fts WHERE chunks_fts MATCH '"cyberpunk"'`
    ).get();
    expect(before).toBeTruthy();

    db.getDatabase().prepare(`DELETE FROM text_chunks WHERE id = 'tc-fts-2'`).run();

    const after = db.getDatabase().prepare(
      `SELECT chunk_id FROM chunks_fts WHERE chunks_fts MATCH '"cyberpunk"'`
    ).get();
    expect(after).toBeUndefined();
    db.close();
  });

  it('V19: adds content_type and tags columns to text_chunks', () => {
    const db = new DatabaseService(TEST_DB);

    const columns = db.getDatabase().prepare(
      'PRAGMA table_info(text_chunks)'
    ).all() as Array<{ name: string }>;

    const columnNames = columns.map(c => c.name);
    expect(columnNames).toContain('content_type');
    expect(columnNames).toContain('tags');

    db.close();
  });

  it('V19: creates idx_text_chunks_content_type index', () => {
    const db = new DatabaseService(TEST_DB);

    const row = db.getDatabase().prepare(
      `SELECT name FROM sqlite_master WHERE type='index' AND name='idx_text_chunks_content_type'`
    ).get() as { name: string } | undefined;

    expect(row?.name).toBe('idx_text_chunks_content_type');
    db.close();
  });

  it('V26: schema version is at least 26 after migration', () => {
    const db = new DatabaseService(TEST_DB);

    const version = db.getDatabase().prepare(
      'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1'
    ).get() as { version: number };

    expect(version.version).toBeGreaterThanOrEqual(26);
    db.close();
  });

  it('V26: pipe-table backfill SQL correctly identifies markdown table rows', () => {
    // Verify the V26 UPDATE pattern works correctly against live schema.
    // (Migration runs at construction on an empty DB; here we test the SQL logic directly.)
    const db = new DatabaseService(TEST_DB);
    const docId = '00000000-0000-4000-8000-000000000099';
    const now = new Date().toISOString();

    db.getDatabase().prepare(
      'INSERT INTO documents (id, filename, file_hash, uploaded_at, status, source_type, scope, source_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(docId, 'test.pdf', 'hash-v26', now, 'ready', 'pdf', 'global', 'v26-test');

    // Insert as 'lore' to simulate the pre-migration misclassification
    db.getDatabase().prepare(
      'INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count, content_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('v26-pipe-table', docId, 0, '| Name | Class | ATK | DEF |', 1, 2, 10, 'lore');
    db.getDatabase().prepare(
      'INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count, content_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('v26-prose', docId, 1, 'Night City is a dangerous place full of chrome and despair.', 1, 2, 10, 'lore');

    // Run the V26 pipe-table UPDATE directly to verify the SQL pattern
    db.getDatabase().exec(`
      UPDATE text_chunks
      SET content_type = 'table'
      WHERE content_type IN ('lore', 'other')
        AND content LIKE '%|%|%'
    `);

    const pipeChunk = db.getDatabase().prepare('SELECT content_type FROM text_chunks WHERE id = ?').get('v26-pipe-table') as { content_type: string };
    const proseChunk = db.getDatabase().prepare('SELECT content_type FROM text_chunks WHERE id = ?').get('v26-prose') as { content_type: string };

    expect(pipeChunk.content_type).toBe('table');   // pipe-table pattern matched
    expect(proseChunk.content_type).toBe('lore');    // prose not affected

    db.close();
  });

  it('V26: TOC backfill SQL correctly identifies table-of-contents chunks', () => {
    const db = new DatabaseService(TEST_DB);
    const docId = '00000000-0000-4000-8000-000000000098';
    const now = new Date().toISOString();

    db.getDatabase().prepare(
      'INSERT INTO documents (id, filename, file_hash, uploaded_at, status, source_type, scope, source_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(docId, 'toc.pdf', 'hash-toc', now, 'ready', 'pdf', 'global', 'toc-test');

    db.getDatabase().prepare(
      'INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count, content_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('v26-toc', docId, 5, '## contents | NeverFadeAway......5 | Introduction......8', 1, 2, 20, 'lore');
    db.getDatabase().prepare(
      'INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count, content_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('v26-non-toc', docId, 40, 'Night City contains many valuable contents for scavengers.', 1, 2, 10, 'lore');

    // Run the V26 TOC UPDATE directly
    db.getDatabase().exec(`
      UPDATE text_chunks
      SET content_type = 'index'
      WHERE (content_type IS NULL OR content_type IN ('lore', 'other', 'table'))
        AND (
          (chunk_index < 30 AND LOWER(content) LIKE '%contents%')
          OR LOWER(COALESCE(section_title, '')) LIKE '%contents%'
          OR LOWER(COALESCE(section_title, '')) LIKE '%index%'
        )
    `);

    const tocChunk = db.getDatabase().prepare('SELECT content_type FROM text_chunks WHERE id = ?').get('v26-toc') as { content_type: string };
    const nonTocChunk = db.getDatabase().prepare('SELECT content_type FROM text_chunks WHERE id = ?').get('v26-non-toc') as { content_type: string };

    expect(tocChunk.content_type).toBe('index');    // low chunk_index + 'contents' → tagged
    expect(nonTocChunk.content_type).toBe('lore');  // chunk_index >= 30 → not affected

    db.close();
  });

  it('V27: schema version advances (V30 now latest)', () => {
    const db = new DatabaseService(TEST_DB);

    const version = db.getDatabase().prepare(
      'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1'
    ).get() as { version: number };

    expect(version.version).toBe(73);
    db.close();
  });

  it('V28: text_chunks has content_hash column with index', () => {
    const db = new DatabaseService(TEST_DB);
    const dbInstance = db.getDatabase();

    const columns = dbInstance.prepare(
      "SELECT name FROM pragma_table_info('text_chunks')"
    ).all() as Array<{ name: string }>;
    expect(columns.map(c => c.name)).toContain('content_hash');

    // Index exists
    const indexes = dbInstance.prepare(
      "SELECT name FROM pragma_index_list('text_chunks')"
    ).all() as Array<{ name: string }>;
    expect(indexes.map(i => i.name)).toContain('idx_text_chunks_hash');

    db.close();
  });

  it('V27: migration NULLs all existing parent_chunk_id values', () => {
    // DatabaseService constructor runs all migrations (including V27) before this body executes.
    // We verify the SQL pattern by inserting a chunk with a non-null parent_chunk_id,
    // re-running the V27 UPDATE, and confirming the value is NULL.
    const db = new DatabaseService(TEST_DB);
    const dbInstance = db.getDatabase();
    const docId = 'test-doc-v27';
    const psId = 'test-ps-v27';
    const chunkId = 'test-chunk-v27';

    // NOTE: source_name is required for scope='global' rows (CHECK constraint at sqlite.ts:250-252)
    dbInstance.prepare(
      `INSERT INTO documents (id, scope, source_name, filename, file_hash, page_count, file_size_bytes, uploaded_at, status) VALUES (?, 'global', 'v27-test', 'test.md', 'abc27', 1, 100, '2026-01-01', 'ready')`
    ).run(docId);
    dbInstance.prepare(
      `INSERT INTO parent_sections (id, document_id, content, page_start, page_end) VALUES (?, ?, 'section content', 1, 1)`
    ).run(psId, docId);
    dbInstance.prepare(
      `INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count, parent_chunk_id) VALUES (?, ?, 0, 'chunk content', 1, 1, 5, ?)`
    ).run(chunkId, docId, psId);

    // Re-run the V27 UPDATE to verify the SQL pattern is correct
    dbInstance.exec(`UPDATE text_chunks SET parent_chunk_id = NULL`);

    const chunk = dbInstance.prepare('SELECT parent_chunk_id FROM text_chunks WHERE id = ?').get(chunkId) as { parent_chunk_id: string | null };
    expect(chunk.parent_chunk_id).toBeNull();

    db.close();
  });

  it('V29: ip_session_moments table exists with correct columns and index', () => {
    const db = new DatabaseService(TEST_DB);
    const dbInstance = db.getDatabase();

    const columns = dbInstance.prepare(
      "SELECT name FROM pragma_table_info('ip_session_moments')"
    ).all() as Array<{ name: string }>;
    const colNames = columns.map(c => c.name);
    expect(colNames).toContain('id');
    expect(colNames).toContain('campaign_id');
    expect(colNames).toContain('session_id');
    expect(colNames).toContain('playstyle');
    expect(colNames).toContain('tier');
    expect(colNames).toContain('note');
    expect(colNames).toContain('created_at');

    const indexes = dbInstance.prepare(
      "SELECT name FROM pragma_index_list('ip_session_moments')"
    ).all() as Array<{ name: string }>;
    expect(indexes.map(i => i.name)).toContain('idx_ip_moments_session');

    db.close();
  });

  it('V29: ip_history table exists with correct columns and index', () => {
    const db = new DatabaseService(TEST_DB);
    const dbInstance = db.getDatabase();

    const columns = dbInstance.prepare(
      "SELECT name FROM pragma_table_info('ip_history')"
    ).all() as Array<{ name: string }>;
    const colNames = columns.map(c => c.name);
    expect(colNames).toContain('id');
    expect(colNames).toContain('campaign_id');
    expect(colNames).toContain('session_id');
    expect(colNames).toContain('type');
    expect(colNames).toContain('warrior_ip');
    expect(colNames).toContain('socializer_ip');
    expect(colNames).toContain('explorer_ip');
    expect(colNames).toContain('roleplayer_ip');
    expect(colNames).toContain('group_ip');
    expect(colNames).toContain('total_ip');
    expect(colNames).toContain('skill_name');
    expect(colNames).toContain('skill_level_from');
    expect(colNames).toContain('skill_level_to');
    expect(colNames).toContain('notes');
    expect(colNames).toContain('created_at');

    const indexes = dbInstance.prepare(
      "SELECT name FROM pragma_index_list('ip_history')"
    ).all() as Array<{ name: string }>;
    expect(indexes.map(i => i.name)).toContain('idx_ip_history_campaign');

    db.close();
  });

  it('V29: schema version is at least 29', () => {
    const db = new DatabaseService(TEST_DB);
    const version = db.getDatabase().prepare(
      'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1'
    ).get() as { version: number };
    expect(version.version).toBeGreaterThanOrEqual(29);
    db.close();
  });

  it('V30: session_beats table exists with correct columns and index', () => {
    const db = new DatabaseService(TEST_DB);
    const dbInstance = db.getDatabase();

    const columns = dbInstance.prepare(
      "SELECT name FROM pragma_table_info('session_beats')"
    ).all() as Array<{ name: string }>;
    const colNames = columns.map(c => c.name);
    expect(colNames).toContain('id');
    expect(colNames).toContain('campaign_id');
    expect(colNames).toContain('session_id');
    expect(colNames).toContain('type');
    expect(colNames).toContain('description');
    expect(colNames).toContain('outcome');
    expect(colNames).toContain('created_at');

    const indexes = dbInstance.prepare(
      "SELECT name FROM pragma_index_list('session_beats')"
    ).all() as Array<{ name: string }>;
    expect(indexes.map(i => i.name)).toContain('idx_session_beats_session');

    db.close();
  });

  it('V30: schema version is 30', () => {
    const db = new DatabaseService(TEST_DB);
    const version = db.getDatabase().prepare(
      'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1'
    ).get() as { version: number };
    expect(version.version).toBe(73);
    db.close();
  });

  it('V32: sessions table has beat_chart column (nullable)', () => {
    const db = new DatabaseService(TEST_DB);
    const dbInstance = db.getDatabase();

    const columns = dbInstance.prepare(
      "SELECT name FROM pragma_table_info('sessions')"
    ).all() as Array<{ name: string }>;
    const colNames = columns.map(c => c.name);
    expect(colNames).toContain('beat_chart');

    db.close();
  });

  it('V32: schema version is 32', () => {
    const db = new DatabaseService(TEST_DB);
    const version = db.getDatabase().prepare(
      'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1'
    ).get() as { version: number };
    expect(version.version).toBe(73);
    db.close();
  });

  it('V32: new sessions have beat_chart = NULL by default', () => {
    const db = new DatabaseService(TEST_DB);
    const dbInstance = db.getDatabase();

    dbInstance.prepare(
      "INSERT INTO campaigns (id, name, tone, created_at, last_played, session_count) VALUES (?, ?, ?, ?, ?, ?)"
    ).run('test-campaign-id', 'Test Campaign', 'gritty', new Date().toISOString(), new Date().toISOString(), 0);

    dbInstance.prepare(
      "INSERT INTO sessions (id, campaign_id, started_at, ended_at, summary, end_reason, name, name_locked, beat_chart) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run('test-session-id', 'test-campaign-id', new Date().toISOString(), null, null, null, null, 0, null);

    const row = dbInstance.prepare('SELECT beat_chart FROM sessions WHERE id = ?').get('test-session-id') as { beat_chart: string | null };
    expect(row.beat_chart).toBeNull();

    db.close();
  });
});

// Issue #288 (plan: .omc/02_plans/issue-288.md, Phase 2). Stubs: fail until migrateToV33 exists.
// Seam: open DatabaseService(TEST_DB), insert a character + rows, DELETE FROM schema_version WHERE version >= 33 (#292: V34 must re-run too),
// close, reopen (migrate() re-runs V33 in the constructor).
describe('V33: seeded cyberware rows move to equipped/slot (#288)', () => {
  type Row = { id: string; equipped: number; slot: string | null; item_data: string };

  function setupRows(rows: Array<{ id: string; category?: string; data: string; equipped: 0 | 1; slot: string | null }>): void {
    const db = new DatabaseService(TEST_DB);
    const raw = db.getDatabase();
    const now = '2026-01-01T00:00:00.000Z';
    raw.prepare('INSERT INTO characters (id, name, role, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('char-1', 'Test', 'Solo', '{}', now, now);
    const insert = raw.prepare(`
      INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, 'char-1', ?, ?, ?, ?, 1, 0, ?, ?, ?)
    `);
    for (const r of rows) insert.run(r.id, `k:${r.id}`, r.id, r.category ?? 'cyberware', r.data, now, r.equipped, r.slot);
    raw.prepare('DELETE FROM schema_version WHERE version >= 33').run();
    db.close();
  }

  function readRow(db: DatabaseService, id: string): Row {
    return db.getDatabase().prepare('SELECT id, equipped, slot, item_data FROM character_inventory WHERE id = ?').get(id) as Row;
  }

  it('backfills seeded rows and leaves market rows and already-sided rows alone', () => {
    const rows = [
      { id: 'opt-right', data: JSON.stringify({ humanity_cost: 2, installed_in: 'Cybereye:right' }), equipped: 0 as const, slot: null },
      { id: 'eye-toggled', data: JSON.stringify({ humanity_cost: 7, location: 'left' }), equipped: 1 as const, slot: null },
      { id: 'inactive', data: JSON.stringify({ humanity_cost: 2, active: false, location: 'left' }), equipped: 1 as const, slot: null },
      { id: 'market', data: JSON.stringify({ humanity_loss: '2d6' }), equipped: 0 as const, slot: null },
      { id: 'sided', data: JSON.stringify({ humanity_cost: 7, location: 'right' }), equipped: 1 as const, slot: 'left' },
      { id: 'armor', category: 'armor', data: JSON.stringify({ humanity_cost: 1 }), equipped: 0 as const, slot: null },
    ];
    setupRows(rows);
    const db = new DatabaseService(TEST_DB);
    expect(readRow(db, 'opt-right')).toMatchObject({ equipped: 1, slot: 'right' });
    expect(readRow(db, 'eye-toggled')).toMatchObject({ equipped: 1, slot: 'left' });
    expect(readRow(db, 'inactive')).toMatchObject({ equipped: 0, slot: null });
    expect(readRow(db, 'market')).toMatchObject({ equipped: 0, slot: null });
    expect(readRow(db, 'sided')).toMatchObject({ equipped: 1, slot: 'left' });
    expect(readRow(db, 'armor')).toMatchObject({ equipped: 0, slot: null });
    for (const r of rows) expect(readRow(db, r.id).item_data).toBe(r.data);
    db.close();
  });

  it('a malformed item_data row does not abort boot and is left unchanged', () => {
    setupRows([
      { id: 'bad', data: 'not json', equipped: 0, slot: null },
      { id: 'good', data: JSON.stringify({ humanity_cost: 7, location: 'left' }), equipped: 0, slot: null },
    ]);
    let db: DatabaseService | undefined;
    expect(() => { db = new DatabaseService(TEST_DB); }).not.toThrow();
    const v33 = db!.getDatabase().prepare('SELECT version FROM schema_version WHERE version = 33').get();
    expect(v33).toBeDefined();
    expect(readRow(db!, 'bad')).toMatchObject({ equipped: 0, slot: null, item_data: 'not json' });
    expect(readRow(db!, 'good')).toMatchObject({ equipped: 1, slot: 'left' });
    db!.close();
  });

  it('V33 runs once: a later uninstall of a seeded row survives a reopen', () => {
    setupRows([{ id: 'eye', data: JSON.stringify({ humanity_cost: 7, location: 'left' }), equipped: 0, slot: null }]);
    const first = new DatabaseService(TEST_DB);
    expect(readRow(first, 'eye')).toMatchObject({ equipped: 1, slot: 'left' });
    first.getDatabase().prepare('UPDATE character_inventory SET equipped = 0, slot = NULL WHERE id = ?').run('eye');
    first.close();
    const second = new DatabaseService(TEST_DB);
    expect(readRow(second, 'eye')).toMatchObject({ equipped: 0, slot: null });
    second.close();
  });
});

// Issue #292 (plan: .omc/02_plans/issue-292.md, Phase 2): V34 cyberware_hl_pending, PRIMARY KEY (character_id, item_key),
// FK to characters only. On implementation the six toBe(33) schema-version assertions above become 34; the V33
// re-run deletes above already use `version >= 33` so V33 and V34 both re-run (V34 is idempotent).
describe('V34 cyberware_hl_pending (#292)', () => {
  const now = '2026-01-01T00:00:00.000Z';
  function addCharacter(db: DatabaseService, id: string): void {
    db.getDatabase().prepare('INSERT INTO characters (id, name, role, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, 'Test', 'Solo', '{}', now, now);
  }
  function addPending(db: DatabaseService, over: Partial<Record<string, unknown>> = {}): void {
    const r = { character_id: 'char-1', item_key: 'cyberware:neural link', inventory_id: 'inv-1', expr: '7 (2d6)',
      dice: '[3,4]', total: 7, average: 7, created_at: now, expires_at: now, ...over };
    db.getDatabase().prepare(`INSERT INTO cyberware_hl_pending (character_id, item_key, inventory_id, expr, dice, total, average, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(r.character_id, r.item_key, r.inventory_id, r.expr, r.dice, r.total, r.average, r.created_at, r.expires_at);
  }
  const countPending = (db: DatabaseService): number =>
    (db.getDatabase().prepare('SELECT COUNT(*) AS n FROM cyberware_hl_pending').get() as { n: number }).n;

  // fresh DB -> schema_version 34; columns character_id, item_key, inventory_id, expr, dice, total, average,
  // created_at, expires_at; PK (character_id, item_key)
  it('creates the pending-roll table', () => {
    const db = new DatabaseService(TEST_DB);
    const v = db.getDatabase().prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number };
    expect(v.v).toBe(73);
    const cols = db.getDatabase().prepare('PRAGMA table_info(cyberware_hl_pending)').all() as Array<{ name: string; pk: number }>;
    expect(cols.map(c => c.name)).toEqual(['character_id', 'item_key', 'inventory_id', 'expr', 'dice', 'total', 'average', 'created_at', 'expires_at']);
    expect(cols.filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk).map(c => c.name)).toEqual(['character_id', 'item_key']);
    db.close();
  });
  // insert a pending row, DELETE the character_inventory row named in inventory_id -> pending row still there
  // (no inventory FK: sell/rebuy/restore keep the roll); DELETE the character -> pending row gone (cascade)
  it('survives inventory row delete and cascades on character delete', () => {
    const db = new DatabaseService(TEST_DB);
    addCharacter(db, 'char-1');
    db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at)
      VALUES ('inv-1', 'char-1', 'cyberware:neural link', 'Neural Link', 'cyberware', '{}', 1, 0, ?)`).run(now);
    addPending(db);
    db.getDatabase().prepare("DELETE FROM character_inventory WHERE id = 'inv-1'").run();
    expect(countPending(db)).toBe(1);
    db.getDatabase().prepare("DELETE FROM characters WHERE id = 'char-1'").run();
    expect(countPending(db)).toBe(0);
    db.close();
  });
  // total 101, average -1, expr of 51 chars, item_key '' or 201 chars -> CHECK error; second row for the same
  // (character_id, item_key) -> PK error; same item_key for another character -> allowed
  it('enforces range/length checks and one row per (character, item_key)', () => {
    const db = new DatabaseService(TEST_DB);
    addCharacter(db, 'char-1');
    addCharacter(db, 'char-2');
    expect(() => addPending(db, { total: 101 })).toThrow(/CHECK/);
    expect(() => addPending(db, { average: -1 })).toThrow(/CHECK/);
    expect(() => addPending(db, { expr: 'x'.repeat(51) })).toThrow(/CHECK/);
    expect(() => addPending(db, { item_key: '' })).toThrow(/CHECK/);
    expect(() => addPending(db, { item_key: 'k'.repeat(201) })).toThrow(/CHECK/);
    addPending(db);
    expect(() => addPending(db)).toThrow(/UNIQUE|PRIMARY/);
    addPending(db, { character_id: 'char-2' });
    expect(countPending(db)).toBe(2);
    db.close();
  });
  // DELETE FROM schema_version WHERE version >= 33, close, reopen -> no error, version 34, existing pending row kept
  it('V34 re-runs idempotently', () => {
    const first = new DatabaseService(TEST_DB);
    addCharacter(first, 'char-1');
    addPending(first);
    first.getDatabase().prepare('DELETE FROM schema_version WHERE version >= 33').run();
    first.close();
    let second: DatabaseService | undefined;
    expect(() => { second = new DatabaseService(TEST_DB); }).not.toThrow();
    const v = second!.getDatabase().prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number };
    expect(v.v).toBe(73);
    expect(countPending(second!)).toBe(1);
    second!.close();
  });
});

// Issue #273 (plan .omc/02_plans/issue-273.md P4, appendix D.1): V35 picture regions, retrieval checks, chunk_regions,
// swap_journal and pdf_page_* columns. Synthetic rows only.
describe('V35 picture-region recovery (#273)', () => {
  const now = '2026-01-01T00:00:00.000Z';
  const HEX64 = 'a'.repeat(64);
  const HEX64B = 'b'.repeat(64);
  function addDoc(db: DatabaseService, id: string): void {
    db.getDatabase().prepare(`INSERT INTO documents (id, scope, campaign_id, source_name, filename, file_hash, uploaded_at, status)
      VALUES (?, 'global', NULL, ?, 'book.md', ?, ?, 'ready')`).run(id, `src-${id}`, `hash-${id}`, now);
  }
  function addChunk(db: DatabaseService, id: string, docId: string, idx: number): void {
    db.getDatabase().prepare(`INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count)
      VALUES (?, ?, ?, 'x', 1, 1, 1)`).run(id, docId, idx);
  }
  function addRegion(db: DatabaseService, docId: string, id: string, over: Record<string, unknown> = {}): void {
    const r = { page: 3, ordinal: 0, bbox_json: '[0,0,10,10]', class: 'table', outcome: 'table_high', placement: 'token',
      hidden_count: 0, features_json: '{}', lines_json: null as string | null, recovery_version: 1, ...over };
    db.getDatabase().prepare(`INSERT INTO document_picture_regions (document_id, id, page, ordinal, bbox_json, class, outcome,
      placement, hidden_count, features_json, lines_json, recovery_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(docId, id, r.page, r.ordinal, r.bbox_json, r.class, r.outcome, r.placement, r.hidden_count, r.features_json,
        r.lines_json, r.recovery_version);
  }
  function addJournal(db: DatabaseService, over: Record<string, unknown> = {}): void {
    const r = { name: 'book', old_id: 'old', new_id: 'new', new_pdf_sha: HEX64, phase: 'building', updated_at: now, ...over };
    db.getDatabase().prepare('INSERT INTO swap_journal (name, old_id, new_id, new_pdf_sha, phase, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(r.name, r.old_id, r.new_id, r.new_pdf_sha, r.phase, r.updated_at);
  }
  const columns = (db: DatabaseService, table: string): string[] =>
    (db.getDatabase().prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
  const count = (db: DatabaseService, table: string): number =>
    (db.getDatabase().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  it('creates the four tables and the pdf_page_* columns on a fresh DB (version 35)', () => {
    const db = new DatabaseService(TEST_DB);
    const v = db.getDatabase().prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number };
    expect(v.v).toBe(73);
    for (const t of ['document_picture_regions', 'document_retrieval_checks', 'chunk_regions', 'swap_journal']) {
      expect(columns(db, t).length).toBeGreaterThan(0);
    }
    expect(columns(db, 'swap_journal')).toEqual(['name', 'old_id', 'new_id', 'new_pdf_sha', 'phase', 'updated_at']);
    for (const t of ['text_chunks', 'parent_sections']) {
      expect(columns(db, t)).toEqual(expect.arrayContaining(['pdf_page_start', 'pdf_page_end']));
    }
    db.close();
  });

  it('migrates a v34 DB to v35 and re-runs idempotently, keeping rows', () => {
    const first = new DatabaseService(TEST_DB);
    addDoc(first, 'd1');
    addRegion(first, 'd1', HEX64);
    addJournal(first);
    // Simulate a v34 DB: drop the v35 version row (the tables stay; V35 must tolerate them and the columns).
    first.getDatabase().prepare('DELETE FROM schema_version WHERE version >= 35').run();
    first.close();
    let second: DatabaseService | undefined;
    expect(() => { second = new DatabaseService(TEST_DB); }).not.toThrow();
    const v = second!.getDatabase().prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number };
    expect(v.v).toBe(73);
    expect(count(second!, 'document_picture_regions')).toBe(1);
    expect(count(second!, 'swap_journal')).toBe(1);
    second!.close();
  });

  it('upgrades a real v34 schema (no v35 tables, no pdf_page_* columns)', () => {
    const first = new DatabaseService(TEST_DB);
    const raw = first.getDatabase();
    raw.exec(`DROP TABLE chunk_regions; DROP TABLE document_picture_regions; DROP TABLE document_retrieval_checks;
      DROP TABLE swap_journal;
      ALTER TABLE text_chunks DROP COLUMN pdf_page_start; ALTER TABLE text_chunks DROP COLUMN pdf_page_end;
      ALTER TABLE parent_sections DROP COLUMN pdf_page_start; ALTER TABLE parent_sections DROP COLUMN pdf_page_end;`);
    raw.prepare('DELETE FROM schema_version WHERE version >= 35').run();
    expect(columns(first, 'text_chunks')).not.toContain('pdf_page_start');
    first.close();
    const second = new DatabaseService(TEST_DB);
    expect(columns(second, 'text_chunks')).toEqual(expect.arrayContaining(['pdf_page_start', 'pdf_page_end']));
    expect(columns(second, 'chunk_regions')).toEqual(['chunk_id', 'document_id', 'region_id']);
    second.close();
  });

  it('document_picture_regions has the composite PK (document_id, id): the same region id in two documents is allowed', () => {
    const db = new DatabaseService(TEST_DB);
    addDoc(db, 'd1');
    addDoc(db, 'd2');
    addRegion(db, 'd1', HEX64);
    addRegion(db, 'd2', HEX64);
    expect(() => addRegion(db, 'd1', HEX64)).toThrow(/UNIQUE|PRIMARY/);
    expect(() => addRegion(db, 'd1', HEX64B, { features_json: 'x'.repeat(65537) })).toThrow(/CHECK/);
    expect(() => addRegion(db, 'd1', HEX64B, { lines_json: 'x'.repeat(1048577) })).toThrow(/CHECK/);
    expect(() => addRegion(db, 'd1', HEX64B, { placement: 'elsewhere' })).toThrow(/CHECK/);
    addRegion(db, 'd1', HEX64B, { lines_json: 'x'.repeat(1048576) });
    db.getDatabase().prepare("DELETE FROM documents WHERE id = 'd1'").run();
    expect(count(db, 'document_picture_regions')).toBe(1);
    db.close();
  });

  it('document_retrieval_checks: attempt 1-3, PK (document_id, recovery_version, attempt), cascade', () => {
    const db = new DatabaseService(TEST_DB);
    addDoc(db, 'd1');
    const ins = db.getDatabase().prepare(`INSERT INTO document_retrieval_checks (document_id, recovery_version, attempt, result, reason, created_at)
      VALUES ('d1', 1, ?, 'passed', NULL, ?)`);
    ins.run(1, now);
    ins.run(3, now);
    expect(() => ins.run(4, now)).toThrow(/CHECK/);
    expect(() => ins.run(0, now)).toThrow(/CHECK/);
    expect(() => ins.run(1, now)).toThrow(/UNIQUE|PRIMARY/);
    db.getDatabase().prepare("DELETE FROM documents WHERE id = 'd1'").run();
    expect(count(db, 'document_retrieval_checks')).toBe(0);
    db.close();
  });

  it('swap_journal CHECKs: phase allowlist, 64-char sha, one row per name', () => {
    const db = new DatabaseService(TEST_DB);
    for (const phase of ['building', 'tested', 'adopting', 'committed', 'aborted']) {
      addJournal(db, { name: `n-${phase}`, phase });
    }
    expect(() => addJournal(db, { name: 'x', phase: 'done' })).toThrow(/CHECK/);
    expect(() => addJournal(db, { name: 'y', new_pdf_sha: 'a'.repeat(63) })).toThrow(/CHECK/);
    expect(() => addJournal(db, { name: 'n-building' })).toThrow(/UNIQUE|PRIMARY/);
    expect(count(db, 'swap_journal')).toBe(5);
    db.close();
  });

  it('chunk_regions cascades on chunk delete and on document delete', () => {
    const db = new DatabaseService(TEST_DB);
    addDoc(db, 'd1');
    addChunk(db, 'c1', 'd1', 0);
    addChunk(db, 'c2', 'd1', 1);
    const ins = db.getDatabase().prepare('INSERT INTO chunk_regions (chunk_id, document_id, region_id) VALUES (?, ?, ?)');
    ins.run('c1', 'd1', HEX64);
    ins.run('c2', 'd1', HEX64);
    expect(() => ins.run('c1', 'd1', HEX64)).toThrow(/UNIQUE|PRIMARY/);
    db.getDatabase().prepare("DELETE FROM text_chunks WHERE id = 'c1'").run();
    expect(count(db, 'chunk_regions')).toBe(1);
    db.getDatabase().prepare("DELETE FROM documents WHERE id = 'd1'").run();
    expect(count(db, 'chunk_regions')).toBe(0);
    db.close();
  });
});

// Issue #50 (plan .omc/02_plans/resolved/issue-50.md Phase 1): V36 document_maps. Synthetic rows only.
describe('V36 document_maps (#50)', () => {
  const now = '2026-01-01T00:00:00.000Z';
  const HEX64 = 'a'.repeat(64);
  const HEX64B = 'b'.repeat(64);
  function addDoc(db: DatabaseService, id: string): void {
    db.getDatabase().prepare(`INSERT INTO documents (id, scope, campaign_id, source_name, filename, file_hash, uploaded_at, status)
      VALUES (?, 'global', NULL, ?, 'book.md', ?, ?, 'ready')`).run(id, `src-${id}`, `hash-${id}`, now);
  }
  function addMap(db: DatabaseService, docId: string, regionId: string, over: Record<string, unknown> = {}): void {
    const r = { page: 29, title: 'NIGHT CITY', labels_json: '[]', markers_json: '[]', image_status: 'pending',
      attempts: 0, width: null as number | null, height: null as number | null, render_version: 1, ...over };
    db.getDatabase().prepare(`INSERT INTO document_maps (document_id, region_id, page, title, labels_json, markers_json,
      image_status, attempts, width, height, render_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(docId, regionId, r.page, r.title, r.labels_json, r.markers_json, r.image_status, r.attempts, r.width,
        r.height, r.render_version);
  }
  const count = (db: DatabaseService): number =>
    (db.getDatabase().prepare('SELECT COUNT(*) AS n FROM document_maps').get() as { n: number }).n;

  it('creates document_maps and its (document_id, page) index on a fresh DB (version 36)', () => {
    const db = new DatabaseService(TEST_DB);
    const v = db.getDatabase().prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number };
    expect(v.v).toBe(73);
    const cols = (db.getDatabase().prepare('PRAGMA table_info(document_maps)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toEqual(['document_id', 'region_id', 'page', 'title', 'labels_json', 'markers_json', 'image_status',
      'attempts', 'width', 'height', 'render_version']);
    const idx = (db.getDatabase().prepare('PRAGMA index_info(idx_document_maps_doc)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(idx).toEqual(['document_id', 'page']);
    db.close();
  });

  it('migrates a v35 DB to v36 and re-runs idempotently, keeping rows', () => {
    const first = new DatabaseService(TEST_DB);
    addDoc(first, 'd1');
    addMap(first, 'd1', HEX64);
    first.getDatabase().prepare('DELETE FROM schema_version WHERE version >= 36').run();
    first.close();
    let second: DatabaseService | undefined;
    expect(() => { second = new DatabaseService(TEST_DB); }).not.toThrow();
    const v = second!.getDatabase().prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number };
    expect(v.v).toBe(73);
    expect(count(second!)).toBe(1);
    second!.close();
  });

  it('upgrades a real v35 schema (no document_maps table)', () => {
    const first = new DatabaseService(TEST_DB);
    first.getDatabase().exec('DROP TABLE document_maps');
    first.getDatabase().prepare('DELETE FROM schema_version WHERE version >= 36').run();
    first.close();
    const second = new DatabaseService(TEST_DB);
    addDoc(second, 'd1');
    expect(() => addMap(second, 'd1', HEX64)).not.toThrow();
    second.close();
  });

  it('PK (document_id, region_id), CHECKs and ON DELETE CASCADE', () => {
    const db = new DatabaseService(TEST_DB);
    addDoc(db, 'd1');
    addDoc(db, 'd2');
    addMap(db, 'd1', HEX64);
    addMap(db, 'd2', HEX64);
    expect(() => addMap(db, 'd1', HEX64)).toThrow(/UNIQUE|PRIMARY/);
    expect(() => addMap(db, 'd1', 'a'.repeat(63))).toThrow(/CHECK/);
    expect(() => addMap(db, 'd1', HEX64B, { page: 0 })).toThrow(/CHECK/);
    expect(() => addMap(db, 'd1', HEX64B, { title: '' })).toThrow(/CHECK/);
    expect(() => addMap(db, 'd1', HEX64B, { title: 'x'.repeat(201) })).toThrow(/CHECK/);
    expect(() => addMap(db, 'd1', HEX64B, { labels_json: 'x'.repeat(65536) })).toThrow(/CHECK/);
    expect(() => addMap(db, 'd1', HEX64B, { markers_json: 'x'.repeat(65536) })).toThrow(/CHECK/);
    expect(() => addMap(db, 'd1', HEX64B, { image_status: 'done' })).toThrow(/CHECK/);
    expect(() => addMap(db, 'd1', HEX64B, { attempts: -1 })).toThrow(/CHECK/);
    expect(() => addMap(db, 'nope', HEX64B)).toThrow(/FOREIGN KEY/);
    addMap(db, 'd1', 'c'.repeat(64), { image_status: 'ready', width: 625, height: 417 });
    addMap(db, 'd1', 'd'.repeat(64), { image_status: 'failed', attempts: 2 });
    addMap(db, 'd1', 'e'.repeat(64), { image_status: 'too_large' });
    addMap(db, 'd1', HEX64B, { title: 'x'.repeat(200), labels_json: 'x'.repeat(65535), markers_json: 'x'.repeat(65535) });
    expect(count(db)).toBe(6);
    db.getDatabase().prepare("DELETE FROM documents WHERE id = 'd1'").run();
    expect(count(db)).toBe(1);
    db.close();
  });
});

// Issue #332 (plan .omc/02_plans/resolved/issue-332.md Phase 1; milestone REQUIRED item 3): V37 LLM region assist.
describe('V37 region_llm_answers, region hash columns, spend counters, patch journal (#332)', () => {
  const V37_TABLES = ['region_llm_answers', 'llm_assist_doc_asks', 'llm_assist_day_asks', 'llm_patch_journal'];
  const tables = (db: DatabaseService): string[] =>
    (db.getDatabase().prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((t) => t.name);
  const regionCols = (db: DatabaseService): string[] =>
    (db.getDatabase().prepare('PRAGMA table_info(document_picture_regions)').all() as Array<{ name: string }>).map((c) => c.name);
  const maxVersion = (db: DatabaseService): number =>
    (db.getDatabase().prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number }).v;

  it('creates the v37 tables, index and region columns on a fresh DB', () => {
    const db = new DatabaseService(TEST_DB);
    expect(maxVersion(db)).toBe(73);
    for (const t of V37_TABLES) expect(tables(db)).toContain(t);
    expect(regionCols(db)).toEqual(expect.arrayContaining(['content_hash', 'kept_hash', 'llm_note']));
    const idx = (db.getDatabase().prepare('PRAGMA index_info(idx_dpr_content_hash)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(idx).toEqual(['content_hash']);
    db.close();
  });

  it('migrateToV37 run twice is a no-op (IF NOT EXISTS, guarded ALTER), keeping rows', () => {
    const first = new DatabaseService(TEST_DB);
    first.getDatabase().prepare(`INSERT INTO region_llm_answers (content_hash, prompt_version, model, status, markdown, reason, created_at)
      VALUES (?, 1, 'm', 'rejected', NULL, 'row_order', '2026-01-01T00:00:00.000Z')`).run('a'.repeat(64));
    first.getDatabase().prepare('DELETE FROM schema_version WHERE version >= 37').run();
    first.close();
    let second: DatabaseService | undefined;
    expect(() => { second = new DatabaseService(TEST_DB); }).not.toThrow();
    expect(maxVersion(second!)).toBe(73);
    expect(regionCols(second!).filter((c) => c === 'content_hash')).toHaveLength(1);
    expect((second!.getDatabase().prepare('SELECT COUNT(*) AS n FROM region_llm_answers').get() as { n: number }).n).toBe(1);
    second!.close();
  });

  it('upgrades a v36 schema (no v37 tables, no region columns)', () => {
    const first = new DatabaseService(TEST_DB);
    const raw = first.getDatabase();
    raw.exec('DROP INDEX idx_dpr_content_hash');
    for (const c of ['content_hash', 'kept_hash', 'llm_note']) raw.exec(`ALTER TABLE document_picture_regions DROP COLUMN ${c}`);
    for (const t of V37_TABLES) raw.exec(`DROP TABLE ${t}`);
    raw.prepare('DELETE FROM schema_version WHERE version >= 37').run();
    first.close();
    const second = new DatabaseService(TEST_DB);
    expect(maxVersion(second)).toBe(73);
    for (const t of V37_TABLES) expect(tables(second)).toContain(t);
    expect(regionCols(second)).toEqual(expect.arrayContaining(['content_hash', 'kept_hash', 'llm_note']));
    second.close();
  });
});

// Issue #335 (plan .omc/02_plans/resolved/issue-335.md Phase 3, D3): V38 OCR result cache and region mapping.
describe('V38 region_ocr_results and region_ocr_regions (#335)', () => {
  const H = 'a'.repeat(64);
  const K = 'tesseract.js@7.0.0;eng@1.0.0/4.0.0_best_int;oem1;psm6;ocr1';
  const maxVersion = (db: DatabaseService): number =>
    (db.getDatabase().prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number }).v;
  const tables = (db: DatabaseService): string[] =>
    (db.getDatabase().prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((t) => t.name);
  const insertResult = (db: DatabaseService, status: string, text: string | null) => db.getDatabase().prepare(
    'INSERT INTO region_ocr_results (crop_hash, engine_key, status, text, confidence, reason, created_at) VALUES (?, ?, ?, ?, 80, NULL, ?)',
  ).run(H, K, status, text, '2026-12-03T00:00:00.000Z');

  it('creates both tables on a fresh DB (current version 41)', () => {
    const db = new DatabaseService(TEST_DB);
    expect(maxVersion(db)).toBe(73);
    expect(tables(db)).toEqual(expect.arrayContaining(['region_ocr_results', 'region_ocr_regions']));
    db.close();
  });

  it("a 'failed' status in region_ocr_results violates the CHECK; accepted needs text, rejected has none", () => {
    const db = new DatabaseService(TEST_DB);
    expect(() => insertResult(db, 'failed', null)).toThrow(/CHECK/);
    expect(() => insertResult(db, 'accepted', null)).toThrow(/CHECK/);
    expect(() => insertResult(db, 'rejected', 'x')).toThrow(/CHECK/);
    expect(() => insertResult(db, 'accepted', 'x'.repeat(4097))).toThrow(/CHECK/);
    expect(() => insertResult(db, 'accepted', 'Alpha 10 2')).not.toThrow();
    expect(() => db.getDatabase().prepare(
      "INSERT INTO region_ocr_regions (pdf_sha, region_id, engine_key, verdict, rule, crop_hash, attempts) VALUES (?, ?, ?, 'table', NULL, NULL, 0)",
    ).run(H, H, K)).toThrow(/CHECK/);
    db.close();
  });

  it('upgrades a v37 database (no OCR tables) and keeps existing rows; a second run is a no-op', () => {
    const first = new DatabaseService(TEST_DB);
    const raw = first.getDatabase();
    raw.exec('DROP TABLE region_ocr_results');
    raw.exec('DROP TABLE region_ocr_regions');
    raw.prepare('DELETE FROM schema_version WHERE version >= 38').run();
    first.close();
    const second = new DatabaseService(TEST_DB);
    expect(maxVersion(second)).toBe(73);
    expect(tables(second)).toEqual(expect.arrayContaining(['region_ocr_results', 'region_ocr_regions']));
    insertResult(second, 'accepted', 'Alpha 10 2');
    second.getDatabase().prepare('DELETE FROM schema_version WHERE version >= 38').run();
    second.close();
    const third = new DatabaseService(TEST_DB);
    expect(maxVersion(third)).toBe(73);
    expect((third.getDatabase().prepare('SELECT COUNT(*) AS n FROM region_ocr_results').get() as { n: number }).n).toBe(1);
    third.close();
  });
});

// Issue #464 (plan .omc/02_plans/issue-464.md Phase 1, milestone amendment 1): V40 documents retry-debt columns.
describe('V40 documents.gd_retry_md_hash / gd_retry_count (#464)', () => {
  const H = 'a'.repeat(64);
  const maxVersion = (db: DatabaseService): number =>
    (db.getDatabase().prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number }).v;
  const docCols = (db: DatabaseService): string[] =>
    (db.getDatabase().prepare('PRAGMA table_info(documents)').all() as Array<{ name: string }>).map((c) => c.name);
  const insertDoc = (db: DatabaseService, id: string) => db.getDatabase().prepare(
    "INSERT INTO documents (id, scope, source_name, filename, file_hash, uploaded_at) VALUES (?, 'global', ?, 'f.pdf', 'h', 'now')",
  ).run(id, `bk-${id}`);
  const setDebt = (db: DatabaseService, id: string, hash: unknown, count: unknown) => db.getDatabase().prepare(
    'UPDATE documents SET gd_retry_md_hash = ?, gd_retry_count = ? WHERE id = ?',
  ).run(hash, count, id);

  it('a fresh DB (current version 41) has both V40 columns defaulting to NULL / 0', () => {
    const db = new DatabaseService(TEST_DB);
    expect(maxVersion(db)).toBe(73);
    expect(docCols(db)).toEqual(expect.arrayContaining(['gd_retry_md_hash', 'gd_retry_count']));
    insertDoc(db, 'd1');
    const row = db.getDatabase().prepare('SELECT gd_retry_md_hash AS h, gd_retry_count AS c FROM documents WHERE id = ?').get('d1');
    expect(row).toEqual({ h: null, c: 0 });
    db.close();
  });

  it('the CHECKs refuse a malformed hash or count and accept a valid record', () => {
    const db = new DatabaseService(TEST_DB);
    insertDoc(db, 'd1');
    expect(() => setDebt(db, 'd1', 'a'.repeat(63), 0)).toThrow(/CHECK/);
    expect(() => setDebt(db, 'd1', 'a'.repeat(63) + 'g', 0)).toThrow(/CHECK/);
    expect(() => setDebt(db, 'd1', 'a'.repeat(63) + 'A', 0)).toThrow(/CHECK/);
    expect(() => setDebt(db, 'd1', Buffer.from(H), 0)).toThrow(/CHECK/); // a 64-byte BLOB is not a text hash
    expect(() => setDebt(db, 'd1', H, -1)).toThrow(/CHECK/);
    expect(() => setDebt(db, 'd1', H, 'x')).toThrow(/CHECK/);
    expect(() => setDebt(db, 'd1', H, 2)).not.toThrow();
    expect(() => setDebt(db, 'd1', null, 0)).not.toThrow();
    db.close();
  });

  it('upgrades a v39 database (no columns) and keeps rows; re-running V40 (version >= 39 deleted) is a no-op', () => {
    const first = new DatabaseService(TEST_DB);
    const raw = first.getDatabase();
    insertDoc(first, 'd1');
    raw.exec('ALTER TABLE documents DROP COLUMN gd_retry_md_hash');
    raw.exec('ALTER TABLE documents DROP COLUMN gd_retry_count');
    raw.prepare('DELETE FROM schema_version WHERE version >= 40').run();
    first.close();
    const second = new DatabaseService(TEST_DB);
    expect(maxVersion(second)).toBe(73);
    expect(docCols(second)).toEqual(expect.arrayContaining(['gd_retry_md_hash', 'gd_retry_count']));
    setDebt(second, 'd1', H, 1);
    second.getDatabase().prepare('DELETE FROM schema_version WHERE version >= 39').run();
    second.close();
    let third: DatabaseService | undefined;
    expect(() => { third = new DatabaseService(TEST_DB); }).not.toThrow();
    expect(maxVersion(third!)).toBe(73);
    expect(docCols(third!).filter((c) => c === 'gd_retry_md_hash')).toHaveLength(1);
    expect(third!.getDatabase().prepare('SELECT gd_retry_md_hash AS h, gd_retry_count AS c FROM documents WHERE id = ?').get('d1'))
      .toEqual({ h: H, c: 1 });
    third!.close();
  });
});

// Issue #270 (plan .omc/02_plans/resolved/issue-270.md Phase 2): V41 equips never-touched seeded armor rows.
describe('V41 seeded armor equip (#270)', () => {
  const maxVersion = (db: DatabaseService): number =>
    (db.getDatabase().prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number }).v;
  let n = 0;
  const addChar = (db: DatabaseService, campaignId: string | null = null): string => {
    const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    db.getDatabase().prepare(
      "INSERT INTO characters (id, name, role, data, campaign_id, created_at, updated_at) VALUES (?, 'T', 'Solo', '{}', ?, 'now', 'now')",
    ).run(id, campaignId);
    return id;
  };
  const addRow = (db: DatabaseService, characterId: string, opts: {
    itemData: string; equipped: 0 | 1; slot: string | null; at?: string; category?: string;
  }): string => {
    const id = `10000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    db.getDatabase().prepare(`INSERT INTO character_inventory
      (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, 'armor:example', 'Example', ?, ?, 1, NULL, ?, ?, ?)`)
      .run(id, characterId, opts.category ?? 'armor', opts.itemData, opts.at ?? '2026-01-01T00:00:00.000Z', opts.equipped, opts.slot);
    return id;
  };
  const row = (db: DatabaseService, id: string) =>
    db.getDatabase().prepare('SELECT equipped, slot, item_data FROM character_inventory WHERE id = ?').get(id) as
      { equipped: number; slot: string | null; item_data: string };
  const snapshotRows = (db: DatabaseService) =>
    db.getDatabase().prepare('SELECT id, equipped, slot, item_data FROM character_inventory ORDER BY id').all();
  /** Close, roll the version back below 41 and reopen: V41 runs again. */
  const rerun = (db: DatabaseService): DatabaseService => {
    db.getDatabase().prepare('DELETE FROM schema_version WHERE version >= 41').run();
    db.close();
    return new DatabaseService(TEST_DB);
  };
  const seed = (slot: string) => JSON.stringify({ name: 'Example', slot });

  it('equips never-touched seeded rows unless an equipped worn row conflicts; leaves shields, NULL slots and non-armor alone', () => {
    let db = new DatabaseService(TEST_DB);
    expect(maxVersion(db)).toBe(73);
    const raw = db.getDatabase();
    raw.prepare("INSERT INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES ('c-1', 'C', 'now', 'gritty', 0.1, 0)").run();
    // a: library character (no campaign), never-touched seeded body row
    const a = addChar(db);
    const aBody = addRow(db, a, { itemData: seed('body'), equipped: 0, slot: 'body' });
    // b: campaign character, seeded body + equipped bought body (column slot) -> stays unequipped; seeded head equips
    const b = addChar(db, 'c-1');
    addRow(db, b, { itemData: JSON.stringify({ name: 'Bought', covers: ['body'] }), equipped: 1, slot: 'body' });
    const bBody = addRow(db, b, { itemData: seed('body'), equipped: 0, slot: 'body' });
    const bHead = addRow(db, b, { itemData: seed('head'), equipped: 0, slot: 'head' });
    // c: seeded set + any equipped worn row (head, NULL column slot, covers head) -> stays unequipped
    const c = addChar(db);
    addRow(db, c, { itemData: JSON.stringify({ name: 'Helm', covers: ['head'] }), equipped: 1, slot: null });
    const cSet = addRow(db, c, { itemData: seed('set'), equipped: 0, slot: 'set' });
    // d: equipped NULL-slot row whose item_data.slot is body blocks a seeded body; an equipped shield blocks nothing
    const d = addChar(db);
    addRow(db, d, { itemData: JSON.stringify({ name: 'Old', slot: 'body' }), equipped: 1, slot: null });
    addRow(db, d, { itemData: JSON.stringify({ name: 'Board', hp: 10, covers: ['body'] }), equipped: 1, slot: 'shield' });
    const dBody = addRow(db, d, { itemData: seed('body'), equipped: 0, slot: 'body' });
    const dHead = addRow(db, d, { itemData: seed('head'), equipped: 0, slot: 'head' });
    // e: shield candidate, NULL-slot candidate, non-armor candidate -> untouched
    const e = addChar(db);
    const eShield = addRow(db, e, { itemData: JSON.stringify({ name: 'Board', hp: 10, covers: ['body'], slot: 'body' }), equipped: 0, slot: 'body' });
    const eNull = addRow(db, e, { itemData: seed('body'), equipped: 0, slot: null });
    const eGear = addRow(db, e, { itemData: seed('body'), equipped: 0, slot: 'body', category: 'gear' });
    // f: two seeded body rows: the first (acquired_at order) equips and blocks the second
    const f = addChar(db);
    const fFirst = addRow(db, f, { itemData: seed('body'), equipped: 0, slot: 'body', at: '2026-01-01T00:00:00.000Z' });
    const fSecond = addRow(db, f, { itemData: seed('body'), equipped: 0, slot: 'body', at: '2026-01-02T00:00:00.000Z' });
    const before = snapshotRows(db);

    db = rerun(db);
    expect(maxVersion(db)).toBe(73);
    expect(row(db, aBody).equipped).toBe(1);
    expect(row(db, bBody).equipped).toBe(0);
    expect(row(db, bHead).equipped).toBe(1);
    expect(row(db, cSet).equipped).toBe(0);
    expect(row(db, dBody).equipped).toBe(0);
    expect(row(db, dHead).equipped).toBe(1);
    expect(row(db, eShield).equipped).toBe(0);
    expect(row(db, eNull).equipped).toBe(0);
    expect(row(db, eGear).equipped).toBe(0);
    expect(row(db, fFirst).equipped).toBe(1);
    expect(row(db, fSecond).equipped).toBe(0);
    // never touches item_data or the slot column, never unequips
    const after = snapshotRows(db) as Array<{ id: string; equipped: number; slot: string | null; item_data: string }>;
    for (const [i, r] of (before as typeof after).entries()) {
      expect(after[i].item_data).toBe(r.item_data);
      expect(after[i].slot).toBe(r.slot);
      if (r.equipped === 1) expect(after[i].equipped).toBe(1);
    }

    // second run changes nothing
    const once = snapshotRows(db);
    db = rerun(db);
    expect(snapshotRows(db)).toEqual(once);
    db.close();
  });

  it('a malformed candidate item_data is left untouched without throwing; a malformed equipped row blocks (fail closed)', () => {
    let db = new DatabaseService(TEST_DB);
    const BAD = ['null', '[]', '5', '{'];
    const candidates: string[] = [];
    const blocked: string[] = [];
    for (const bad of BAD) {
      const x = addChar(db);
      candidates.push(addRow(db, x, { itemData: bad, equipped: 0, slot: 'body' }));
      const y = addChar(db);
      addRow(db, y, { itemData: bad, equipped: 1, slot: null });
      blocked.push(addRow(db, y, { itemData: seed('head'), equipped: 0, slot: 'head' }));
    }
    db.getDatabase().prepare('DELETE FROM schema_version WHERE version >= 41').run();
    db.close();
    expect(() => { db = new DatabaseService(TEST_DB); }).not.toThrow();
    expect(maxVersion(db)).toBe(73);
    BAD.forEach((bad, i) => {
      expect(row(db, candidates[i])).toEqual({ equipped: 0, slot: 'body', item_data: bad });
      expect(row(db, blocked[i]).equipped).toBe(0);
    });
    db.close();
  });
});

// Issue #272 (plan .omc/02_plans/resolved/issue-272.md Phase 2): V42 encounters and encounter_combatants.
describe('V42 encounters (#272)', () => {
  const maxVersion = (db: DatabaseService): number =>
    (db.getDatabase().prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number }).v;
  const names = (db: DatabaseService, type: string): string[] =>
    (db.getDatabase().prepare('SELECT name FROM sqlite_master WHERE type = ? ORDER BY name').all(type) as { name: string }[])
      .map((r) => r.name);
  const CAMPAIGN = '00000000-0000-4000-8000-000000000042';
  const ENCOUNTER = '00000000-0000-4000-8000-000000000043';

  it('a fresh DB is at v42 with both tables and their indexes', () => {
    const db = new DatabaseService(TEST_DB);
    expect(maxVersion(db)).toBe(73);
    expect(names(db, 'table')).toEqual(expect.arrayContaining(['encounters', 'encounter_combatants']));
    expect(names(db, 'index')).toEqual(expect.arrayContaining(['idx_encounters_one_active', 'idx_combatants_one_player', 'idx_combatants_encounter']));
    db.close();
  });

  it('a v41 DB migrates with existing rows intact; a second run is a no-op', () => {
    let db = new DatabaseService(TEST_DB);
    const raw = db.getDatabase();
    raw.prepare("INSERT INTO campaigns (id, name, created_at, tone) VALUES (?, '[EXAMPLE] C', 'now', 'gritty')").run(CAMPAIGN);
    // back to v41: no v42 tables, no v42 version row
    raw.exec('DROP TABLE encounter_combatants; DROP TABLE encounters;');
    raw.prepare('DELETE FROM schema_version WHERE version >= 42').run();
    db.close();

    db = new DatabaseService(TEST_DB);
    expect(maxVersion(db)).toBe(73);
    expect(db.getDatabase().prepare('SELECT name FROM campaigns WHERE id = ?').get(CAMPAIGN)).toEqual({ name: '[EXAMPLE] C' });
    db.getDatabase().prepare("INSERT INTO encounters (id, campaign_id, status, created_at, updated_at) VALUES (?, ?, 'active', 'now', 'now')")
      .run(ENCOUNTER, CAMPAIGN);
    db.getDatabase().prepare(`INSERT INTO encounter_combatants (id, encounter_id, kind, name, sort, created_at)
      VALUES ('p-1', ?, 'player', 'P', 0, 'now')`).run(ENCOUNTER);

    // re-running V42 over existing tables changes nothing
    db.getDatabase().prepare('DELETE FROM schema_version WHERE version >= 42').run();
    db.close();
    db = new DatabaseService(TEST_DB);
    expect(maxVersion(db)).toBe(73);
    expect(db.getDatabase().prepare('SELECT COUNT(*) AS n FROM encounter_combatants WHERE encounter_id = ?').get(ENCOUNTER)).toEqual({ n: 1 });
    db.close();
    db = new DatabaseService(TEST_DB);
    expect((db.getDatabase().prepare('SELECT COUNT(*) AS n FROM schema_version WHERE version = 42').get() as { n: number }).n).toBe(1);
    db.close();
  });

  it('CHECK constraints refuse a bad status, kind, empty name and defeated outside 0/1', () => {
    const db = new DatabaseService(TEST_DB);
    const raw = db.getDatabase();
    raw.prepare("INSERT INTO campaigns (id, name, created_at, tone) VALUES (?, 'C', 'now', 'gritty')").run(CAMPAIGN);
    expect(() => raw.prepare("INSERT INTO encounters (id, campaign_id, status, created_at, updated_at) VALUES ('e-x', ?, 'paused', 'now', 'now')")
      .run(CAMPAIGN)).toThrow(/CHECK/);
    raw.prepare("INSERT INTO encounters (id, campaign_id, status, created_at, updated_at) VALUES (?, ?, 'active', 'now', 'now')").run(ENCOUNTER, CAMPAIGN);
    const add = raw.prepare(`INSERT INTO encounter_combatants (id, encounter_id, kind, name, defeated, sort, created_at)
      VALUES (?, ?, ?, ?, ?, 1, 'now')`);
    expect(() => add.run('c-1', ENCOUNTER, 'boss', 'N', 0)).toThrow(/CHECK/);
    expect(() => add.run('c-2', ENCOUNTER, 'npc', '', 0)).toThrow(/CHECK/);
    expect(() => add.run('c-3', ENCOUNTER, 'npc', 'x'.repeat(101), 0)).toThrow(/CHECK/);
    expect(() => add.run('c-4', ENCOUNTER, 'npc', 'N', 2)).toThrow(/CHECK/);
    db.close();
  });
});

// Issue #470 (plan .omc/02_plans/resolved/issue-470.md Assumption 13): V44 equips seeded wizard weapons.
describe('V44 seeded weapon equip (#470)', () => {
  const maxVersion = (db: DatabaseService): number =>
    (db.getDatabase().prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number }).v;
  let n = 0;
  const addChar = (db: DatabaseService): string => {
    const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    db.getDatabase().prepare(
      "INSERT INTO characters (id, name, role, data, campaign_id, created_at, updated_at) VALUES (?, 'T', 'Solo', '{}', NULL, 'now', 'now')",
    ).run(id);
    return id;
  };
  const addRow = (db: DatabaseService, characterId: string, itemData: string, category = 'weapon', equipped: 0 | 1 = 0): string => {
    const id = `20000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    db.getDatabase().prepare(`INSERT INTO character_inventory
      (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, 'weapon:example', '[EXAMPLE] Pistol', ?, ?, 1, NULL, '2026-01-01T00:00:00.000Z', ?, NULL)`)
      .run(id, characterId, category, itemData, equipped);
    return id;
  };
  const snapshot = (db: DatabaseService) =>
    db.getDatabase().prepare('SELECT id, equipped, slot, item_data FROM character_inventory ORDER BY id').all() as
      Array<{ id: string; equipped: number; slot: string | null; item_data: string }>;
  const equippedOf = (db: DatabaseService, id: string): number =>
    (db.getDatabase().prepare('SELECT equipped FROM character_inventory WHERE id = ?').get(id) as { equipped: number }).equipped;
  const rerun = (db: DatabaseService): DatabaseService => {
    db.getDatabase().prepare('DELETE FROM schema_version WHERE version >= 44').run();
    db.close();
    return new DatabaseService(TEST_DB);
  };

  it('equips only weapon rows with an own item_data.equipped === true; a second run is a no-op', () => {
    let db = new DatabaseService(TEST_DB);
    expect(maxVersion(db)).toBe(73);
    const c = addChar(db);
    const seeded = addRow(db, c, JSON.stringify({ name: '[EXAMPLE] Pistol', equipped: true }));
    const seededPlural = addRow(db, c, JSON.stringify({ name: '[EXAMPLE] Pistol', equipped: true }), 'weapons');
    const notEquipped = addRow(db, c, JSON.stringify({ name: '[EXAMPLE] Pistol', equipped: false }));
    const catalogRow = addRow(db, c, JSON.stringify({ name: '[EXAMPLE] Pistol', damage: '2d6' }), 'weapons');
    const truthy = addRow(db, c, JSON.stringify({ name: '[EXAMPLE] Pistol', equipped: 1 }));
    const inherited = addRow(db, c, '{"__proto__":{"equipped":true}}');
    const bad = ['null', '[]', '{'].map((d) => addRow(db, c, d));
    const gear = addRow(db, c, JSON.stringify({ name: '[EXAMPLE] Rope', equipped: true }), 'gear');
    const before = snapshot(db);

    db = rerun(db);
    expect(maxVersion(db)).toBe(73);
    expect(equippedOf(db, seeded)).toBe(1);
    expect(equippedOf(db, seededPlural)).toBe(1);
    for (const id of [notEquipped, catalogRow, truthy, inherited, ...bad, gear]) expect(equippedOf(db, id)).toBe(0);
    const after = snapshot(db);
    for (const [i, r] of before.entries()) {
      expect(after[i].item_data).toBe(r.item_data);
      expect(after[i].slot).toBe(r.slot);
    }

    const once = snapshot(db);
    db = rerun(db);
    expect(snapshot(db)).toEqual(once);
    expect((db.getDatabase().prepare('SELECT COUNT(*) AS n FROM schema_version WHERE version = 44').get() as { n: number }).n).toBe(1);
    db.close();
  });
});

// Issue #649: V45 adds NPC weapon quality/jam and the armor penalty to encounter combatants.
describe('V45 NPC weapons and armor penalty (#649)', () => {
  const maxVersion = (db: DatabaseService): number =>
    (db.getDatabase().prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number }).v;

  it('v44 -> v45 keeps existing combatants with weapons NULL and penalty 0, checks the range, and is safe to run twice', () => {
    let db = new DatabaseService(TEST_DB);
    const raw = () => db.getDatabase();
    raw().prepare("INSERT INTO campaigns (id, name, created_at, tone) VALUES ('c45', '[EXAMPLE]', 'now', 'gritty')").run();
    raw().prepare("INSERT INTO encounters (id, campaign_id, status, created_at, updated_at) VALUES ('e45', 'c45', 'active', 'now', 'now')").run();
    raw().prepare(`INSERT INTO encounter_combatants (id, encounter_id, kind, name, stats, hp_current, hp_max, sort, created_at)
      VALUES ('n45', 'e45', 'npc', '[EXAMPLE] Ganger', '{"REF":6}', 20, 20, 1, 'now')`).run();
    raw().exec('ALTER TABLE encounter_combatants DROP COLUMN weapons');
    raw().exec('ALTER TABLE encounter_combatants DROP COLUMN armor_penalty');
    raw().prepare('DELETE FROM schema_version WHERE version >= 45').run();
    db.close();

    db = new DatabaseService(TEST_DB);
    expect(maxVersion(db)).toBe(73);
    expect(raw().prepare("SELECT name, stats, hp_current, weapons, armor_penalty FROM encounter_combatants WHERE id = 'n45'").get())
      .toEqual({ name: '[EXAMPLE] Ganger', stats: '{"REF":6}', hp_current: 20, weapons: null, armor_penalty: 0 });
    const set = raw().prepare("UPDATE encounter_combatants SET armor_penalty = ? WHERE id = 'n45'");
    expect(() => set.run(-11)).toThrow(/CHECK/);
    expect(() => set.run(1)).toThrow(/CHECK/);
    set.run(-10);

    raw().prepare('DELETE FROM schema_version WHERE version >= 45').run();
    db.close();
    db = new DatabaseService(TEST_DB);
    expect(maxVersion(db)).toBe(73);
    expect(raw().prepare("SELECT armor_penalty FROM encounter_combatants WHERE id = 'n45'").get()).toEqual({ armor_penalty: -10 });
    db.close();
  });
});

// Issue #580: V48 adds the STATs lowered for an hour to encounter combatants.
it('v47 -> v48 keeps existing combatants with timed_penalties NULL, and is safe to run twice (#580)', () => {
  let db = new DatabaseService(TEST_DB);
  const raw = () => db.getDatabase();
  const penalties = () => raw().prepare("SELECT name, timed_penalties FROM encounter_combatants WHERE id = 'n48'").get();
  raw().prepare("INSERT INTO campaigns (id, name, created_at, tone) VALUES ('c48', '[EXAMPLE]', 'now', 'gritty')").run();
  raw().prepare("INSERT INTO encounters (id, campaign_id, status, created_at, updated_at) VALUES ('e48', 'c48', 'active', 'now', 'now')").run();
  raw().prepare(`INSERT INTO encounter_combatants (id, encounter_id, kind, name, stats, hp_current, hp_max, sort, created_at)
    VALUES ('n48', 'e48', 'npc', '[EXAMPLE] Ganger', '{"REF":6}', 20, 20, 1, 'now')`).run();
  raw().exec('ALTER TABLE encounter_combatants DROP COLUMN timed_penalties');
  for (const value of [null, '[]']) {
    raw().prepare('DELETE FROM schema_version WHERE version >= 48').run();
    db.close();
    db = new DatabaseService(TEST_DB);
    expect(penalties()).toEqual({ name: '[EXAMPLE] Ganger', timed_penalties: value });
    raw().prepare("UPDATE encounter_combatants SET timed_penalties = '[]' WHERE id = 'n48'").run();
  }
  db.close();
});

// Issue #528: V56 adds the ambush a fight began with to encounters.
it('v55 -> v56 keeps existing encounters without an ambush, and is safe to run twice (#528)', () => {
  let db = new DatabaseService(TEST_DB);
  const raw = () => db.getDatabase();
  const stored = () => raw().prepare("SELECT status, ambush FROM encounters WHERE id = 'e56'").get();
  raw().prepare("INSERT INTO campaigns (id, name, created_at, tone) VALUES ('c56', '[EXAMPLE]', 'now', 'gritty')").run();
  raw().prepare("INSERT INTO encounters (id, campaign_id, status, created_at, updated_at) VALUES ('e56', 'c56', 'active', 'now', 'now')").run();
  raw().exec('ALTER TABLE encounters DROP COLUMN ambush');
  for (const value of [null, '{}']) {
    raw().prepare('DELETE FROM schema_version WHERE version >= 56').run();
    db.close();
    db = new DatabaseService(TEST_DB);
    expect(stored()).toEqual({ status: 'active', ambush: value });
    raw().prepare("UPDATE encounters SET ambush = '{}' WHERE id = 'e56'").run();
  }
  db.close();
});

// Issue #488: V46 gives every stored character a full Luck Pool.
it('v45 -> v46 fills current Luck once and leaves unusable rows as they are (#488)', () => {
  let db = new DatabaseService(TEST_DB);
  const raw = () => db.getDatabase();
  const insert = (id: string, data: string) => raw().prepare(
    "INSERT INTO characters (id, name, role, data, created_at, updated_at) VALUES (?, '[EXAMPLE]', 'Solo', ?, 'now', 'now')",
  ).run(id, data);
  const rows: Record<string, object> = {
    full: { stats: { LUCK: 6 }, note: 'kept' },
    spent: { stats: { LUCK: 6 }, current_luck: 2 },
    over: { stats: { LUCK: 6 }, current_luck: 9 },
    noStat: { stats: { REF: 5 } },
    long: { stats: { LUCK: 6 }, pad: 'x'.repeat(MAX_CHARACTER_DATA_LENGTH - 40) },
  };
  for (const [id, data] of Object.entries(rows)) insert(id, JSON.stringify(data));
  insert('broken', '{not json');
  const text = (id: string) => (raw().prepare('SELECT data FROM characters WHERE id = ?').get(id) as { data: string }).data;
  const read = (id: string) => JSON.parse((raw().prepare('SELECT data FROM characters WHERE id = ?').get(id) as { data: string }).data) as Record<string, unknown>;
  for (let run = 0; run < 2; run++) {
    raw().prepare('DELETE FROM schema_version WHERE version >= 46').run();
    db.close();
    db = new DatabaseService(TEST_DB);
    expect(read('full')).toEqual({ ...rows.full, current_luck: 6 });
    expect(read('spent')).toEqual(rows.spent);
    expect(read('over').current_luck).toBe(6);
    expect(read('noStat')).toEqual(rows.noStat);
    expect(read('long')).toEqual(rows.long);
    expect(text('broken')).toBe('{not json');
  }
  db.close();
});

// Issue #501: V72 turns the bare Role Ability rank into a record of its gains.
it('v71 -> v72 records the gains of every stored rank and leaves unusable rows as they are (#501)', () => {
  let db = new DatabaseService(TEST_DB);
  const raw = () => db.getDatabase();
  const gains = (n: number) => Array.from({ length: n }, () => ({}));
  const rows: Record<string, object> = {
    four: { role: 'Solo', role_ability_rank: 4, note: 'kept' },
    low: { role: 'Tech', role_ability_rank: 1 },
    done: { role: 'Tech', role_ability_rank: 2, role_ranks: [{ role: 'Tech', gains: [{ picks: ['own'] }, {}] }] },
    none: { role: 'Solo' },
    wrong: { role: 'Solo', role_ability_rank: 42 },
    long: { role: 'Solo', role_ability_rank: 4, pad: 'x'.repeat(MAX_CHARACTER_DATA_LENGTH - 60) },
  };
  const insert = (id: string, data: string) => raw().prepare("INSERT INTO characters (id, name, role, data, created_at, updated_at) VALUES (?, '[EXAMPLE]', 'Solo', ?, 'now', 'now')").run(id, data);
  for (const [id, data] of Object.entries(rows)) insert(id, JSON.stringify(data));
  insert('broken', '{not json');
  const text = (id: string) => raw().prepare('SELECT data FROM characters WHERE id = ?').pluck().get(id) as string;
  for (let run = 0; run < 2; run++) {
    raw().prepare('DELETE FROM schema_version WHERE version >= 72').run();
    db.close();
    db = new DatabaseService(TEST_DB);
    expect(JSON.parse(text('four'))).toEqual({ ...rows.four, role_ranks: [{ role: 'Solo', gains: gains(4) }] });
    expect(JSON.parse(text('low'))).toEqual({ ...rows.low, role_ranks: [{ role: 'Tech', gains: gains(1) }] });
    for (const id of ['done', 'none', 'wrong', 'long']) expect(JSON.parse(text(id))).toEqual(rows[id]);
    expect(text('broken')).toBe('{not json');
  }
  db.close();
});

// Issue #567: V47 links an installed program to its deck.
it('v46 -> v47 links equipped programs to the deck of their own character, and is safe to run twice (#567)', () => {
  let db = new DatabaseService(TEST_DB);
  const raw = () => db.getDatabase();
  for (const id of ['a', 'b']) {
    raw().prepare("INSERT INTO characters (id, name, role, data, created_at, updated_at) VALUES (?, '[EXAMPLE]', 'Netrunner', '{}', 'now', 'now')").run(id);
  }
  const insert = (id: string, owner: string, category: string, data: string, equipped: number, quantity = 1) => raw().prepare(`
    INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
    VALUES (?, ?, 'k', '[EXAMPLE]', ?, ?, ?, 100, 'now', ?, NULL)`).run(id, owner, category, data, quantity, equipped);
  insert('deck-a', 'a', 'programs', '{"type":"cyberdeck"}', 1);
  insert('stack', 'a', 'programs', '{"type":"booster"}', 1, 3);
  insert('coat', 'a', 'gear', '{}', 1);
  insert('orphan', 'b', 'programs', '{"type":"booster"}', 1); // no deck
  const rows = () => raw().prepare("SELECT id, character_id, quantity, purchase_price, equipped, item_data FROM character_inventory ORDER BY character_id, item_data DESC, equipped DESC").all() as Record<string, unknown>[];
  for (let run = 0; run < 2; run++) {
    raw().prepare('DELETE FROM schema_version WHERE version >= 47').run();
    db.close();
    db = new DatabaseService(TEST_DB);
    const now = rows();
    const own = { character_id: 'a', quantity: 1, purchase_price: 100, equipped: 1 };
    expect(now).toHaveLength(5);
    expect(now).toEqual(expect.arrayContaining([
      { ...own, id: 'deck-a', item_data: '{"type":"cyberdeck"}' },
      { ...own, id: 'stack', item_data: '{"type":"booster","installed_on":"deck-a"}' },
      { ...own, id: expect.stringMatching(/^[0-9a-f-]{36}$/), quantity: 2, equipped: 0, item_data: '{"type":"booster"}' },
      { ...own, id: 'coat', item_data: '{}' },
      { ...own, character_id: 'b', id: 'orphan', equipped: 0, item_data: '{"type":"booster"}' },
    ]));
  }
  db.close();
});

// Issue #615: V59 gives an NPC a Role and the rank of its Role Ability.
it('v58 -> v59 keeps the NPCs, bounds the rank, and is safe to run twice (#615)', () => {
  let db = new DatabaseService(TEST_DB);
  const raw = () => db.getDatabase();
  raw().prepare("INSERT INTO campaigns (id, name, tone, created_at, last_played) VALUES ('c', '[EXAMPLE]', 'neon-noir', 'now', 'now')").run();
  raw().prepare("INSERT INTO npcs (id, campaign_id, name, relationship, first_met, position, created_at, updated_at) VALUES ('n', 'c', '[EXAMPLE]', 'neutral', 'here', 'Fixer', 'now', 'now')").run();
  raw().exec('ALTER TABLE npcs DROP COLUMN role_ability_rank; ALTER TABLE npcs DROP COLUMN role');
  const reopen = () => {
    raw().prepare('DELETE FROM schema_version WHERE version >= 59').run();
    db.close();
    db = new DatabaseService(TEST_DB);
  };
  const read = () => raw().prepare("SELECT name, position, role, role_ability_rank FROM npcs WHERE id = 'n'").get();
  reopen();
  expect(read()).toEqual({ name: '[EXAMPLE]', position: 'Fixer', role: null, role_ability_rank: null });
  raw().prepare("UPDATE npcs SET role = 'Fixer', role_ability_rank = 5").run();
  reopen();
  expect(read()).toMatchObject({ role: 'Fixer', role_ability_rank: 5 });
  expect(() => raw().prepare('UPDATE npcs SET role_ability_rank = 11').run()).toThrow(/CHECK/);
  db.close();
});

// Issue #618: V60 gives a campaign its in-game moment.
it('v59 -> v60 keeps the campaigns, starts without a date, and is safe to run twice (#618)', () => {
  let db = new DatabaseService(TEST_DB);
  db.getDatabase().prepare("INSERT INTO campaigns (id, name, tone, created_at, last_played) VALUES ('c', '[EXAMPLE]', 'neon-noir', 'now', 'now')").run();
  db.getDatabase().exec('ALTER TABLE campaigns DROP COLUMN game_time');
  const reopen = () => {
    db.getDatabase().prepare('DELETE FROM schema_version WHERE version >= 60').run();
    db.close();
    db = new DatabaseService(TEST_DB);
    return db.getDatabase().prepare("SELECT name, game_time FROM campaigns WHERE id = 'c'").get();
  };
  expect(reopen()).toEqual({ name: '[EXAMPLE]', game_time: null });
  db.getDatabase().prepare("UPDATE campaigns SET game_time = '2045-02-03T04'").run();
  expect(reopen()).toEqual({ name: '[EXAMPLE]', game_time: '2045-02-03T04' });
  db.close();
});

// Review round 2, finding 7: the one shared character data limit is the characters.data CHECK bound.
describe('characters.data size limit', () => {
  it('MAX_CHARACTER_DATA_LENGTH is the CHECK(length(data) <= 65536) bound', () => {
    expect(MAX_CHARACTER_DATA_LENGTH).toBe(65536);
    const db = new DatabaseService(TEST_DB);
    const insert = db.getDatabase().prepare(
      "INSERT INTO characters (id, name, role, data, created_at, updated_at) VALUES (?, 'T', 'Solo', ?, 'now', 'now')",
    );
    const json = (length: number) => JSON.stringify({ pad: 'x'.repeat(length - 10) });
    expect(json(MAX_CHARACTER_DATA_LENGTH)).toHaveLength(65536);
    expect(() => insert.run('at-limit', json(MAX_CHARACTER_DATA_LENGTH))).not.toThrow();
    expect(() => insert.run('over-limit', json(MAX_CHARACTER_DATA_LENGTH + 1))).toThrow(/CHECK constraint failed/);
    db.close();
  });
});

// Issue #626: V62 keeps who lost a Facedown to whom, and an NPC's Reputation.
it('v61 -> v62 keeps campaigns and fighters, bounds the Reputation, and is safe to run twice (#626)', () => {
  let db = new DatabaseService(TEST_DB);
  const raw = () => db.getDatabase();
  const columns = (table: string) => (raw().prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
  raw().prepare("INSERT INTO campaigns (id, name, tone, created_at, last_played) VALUES ('p62', '[EXAMPLE]', 'gritty', 'now', 'now')").run();
  raw().exec('ALTER TABLE campaigns DROP COLUMN facedown; ALTER TABLE encounter_combatants DROP COLUMN reputation');
  for (let i = 0; i < 2; i++) {
    raw().prepare('DELETE FROM schema_version WHERE version >= 62').run();
    db.close();
    db = new DatabaseService(TEST_DB);
    expect(raw().prepare("SELECT name, facedown FROM campaigns WHERE id = 'p62'").get()).toEqual({ name: '[EXAMPLE]', facedown: null });
    expect(columns('encounter_combatants')).toContain('reputation');
  }
  raw().prepare("DELETE FROM campaigns WHERE id = 'p62'").run();
  db.close();
});

// Issue #622: V61 lets the ledger hold what the character earns.
it('v60 -> v61 keeps the ledger in its order and takes income and barter, nothing else (#622)', () => {
  let db = new DatabaseService(TEST_DB);
  const raw = () => db.getDatabase();
  raw().prepare("INSERT INTO characters (id, name, role, data, created_at, updated_at) VALUES ('c61', '[EXAMPLE]', 'Solo', '{}', 'now', 'now')").run();
  const add = (id: string, type: string) => raw().prepare("INSERT INTO character_transactions (id, character_id, type, amount, balance_after, description, item_ids, created_at) VALUES (?, 'c61', ?, 5, 5, 'x', NULL, 'now')").run(id, type);
  for (const [id, type] of [['z', 'seed'], ['a', 'purchase'], ['m', 'sell']]) add(id, type);
  raw().prepare('DELETE FROM schema_version WHERE version >= 61').run();
  db.close();
  db = new DatabaseService(TEST_DB);
  expect(raw().prepare('SELECT id, type FROM character_transactions ORDER BY rowid').all()).toEqual([{ id: 'z', type: 'seed' }, { id: 'a', type: 'purchase' }, { id: 'm', type: 'sell' }]);
  add('i', 'income'); add('b', 'barter');
  expect(() => add('q', 'gift')).toThrow(/CHECK/);
  expect(() => raw().prepare("INSERT INTO character_transactions (id, character_id, type, amount, balance_after, description, created_at) VALUES ('q', 'nobody', 'income', 1, 1, 'x', 'now')").run()).toThrow(/FOREIGN KEY/);
  expect(raw().prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_transactions_character'").all()).toHaveLength(1);
  raw().prepare("DELETE FROM characters WHERE id = 'c61'").run();
  expect(raw().prepare('SELECT COUNT(*) AS n FROM character_transactions').get()).toEqual({ n: 0 });
  db.close();
});

// Issue #628: V63 gives a session one award.
it('v62 -> v63 refuses a second award of a session, and leaves an install that has some alone (#628)', () => {
  let db = new DatabaseService(TEST_DB);
  const raw = () => db.getDatabase();
  const add = (id: string, session: string | null, type = 'earn') =>
    raw().prepare("INSERT INTO ip_history (id, campaign_id, session_id, type, total_ip, created_at) VALUES (?, 'p63', ?, ?, 10, 'now')").run(id, session, type);
  const reopen = () => {
    raw().prepare('DELETE FROM schema_version WHERE version >= 63').run();
    db.close();
    db = new DatabaseService(TEST_DB);
  };
  raw().prepare("INSERT INTO campaigns (id, name, tone, created_at, last_played) VALUES ('p63', '[EXAMPLE]', 'gritty', 'now', 'now')").run();
  add('a', 's1'); add('b', 's2'); add('c', null, 'spend'); add('d', null, 'spend');
  expect(() => add('e', 's1')).toThrow(/UNIQUE/);
  reopen();
  expect(() => add('e', 's1')).toThrow(/UNIQUE/);
  raw().exec('DROP INDEX idx_ip_history_award');
  add('e', 's1');
  reopen();
  expect(raw().prepare('SELECT COUNT(*) AS n FROM ip_history').get()).toEqual({ n: 5 });
  expect(raw().prepare('SELECT MAX(version) AS v FROM schema_version').get()).toEqual({ v: 73 });
  expect(raw().prepare("SELECT name FROM sqlite_master WHERE name = 'idx_ip_history_award'").all()).toEqual([]);
  raw().prepare("DELETE FROM campaigns WHERE id = 'p63'").run();
  raw().exec("CREATE UNIQUE INDEX idx_ip_history_award ON ip_history(campaign_id, session_id) WHERE type = 'earn'");
  db.close();
});

// Issue #812: V64 marks a restore that is under way.
it('v63 -> v64 adds the mark of a restore, twice without harm (#812)', () => {
  let db = new DatabaseService(TEST_DB);
  const raw = () => db.getDatabase();
  raw().prepare("INSERT INTO campaigns (id, name, tone, created_at, last_played) VALUES ('p64', '[EXAMPLE]', 'gritty', 'now', 'now')").run();
  raw().exec('ALTER TABLE campaigns DROP COLUMN restoring');
  for (let i = 0; i < 2; i++) {
    raw().prepare('DELETE FROM schema_version WHERE version >= 64').run();
    db.close();
    db = new DatabaseService(TEST_DB);
    expect(raw().prepare("SELECT name, restoring FROM campaigns WHERE id = 'p64'").get()).toEqual({ name: '[EXAMPLE]', restoring: null });
  }
  raw().prepare("DELETE FROM campaigns WHERE id = 'p64'").run();
  db.close();
});

// Issue #643: V65 adds the lines and veils of a campaign.
it('v64 -> v65 gives an older campaign empty lines and veils, twice without harm (#643)', () => {
  let db = new DatabaseService(TEST_DB);
  const raw = () => db.getDatabase();
  raw().prepare("INSERT INTO campaigns (id, name, tone, created_at, last_played) VALUES ('p65', '[EXAMPLE]', 'gritty', 'now', 'now')").run();
  raw().exec('ALTER TABLE campaigns DROP COLUMN lines; ALTER TABLE campaigns DROP COLUMN veils');
  const reopen = () => {
    raw().prepare('DELETE FROM schema_version WHERE version >= 65').run();
    db.close();
    db = new DatabaseService(TEST_DB);
  };
  const row = () => raw().prepare("SELECT name, lines, veils FROM campaigns WHERE id = 'p65'").get();
  reopen();
  expect(row()).toEqual({ name: '[EXAMPLE]', lines: '[]', veils: '[]' });
  raw().prepare("UPDATE campaigns SET lines = '[\"a\"]' WHERE id = 'p65'").run();
  reopen();
  expect(row()).toEqual({ name: '[EXAMPLE]', lines: '["a"]', veils: '[]' });
  raw().prepare("DELETE FROM campaigns WHERE id = 'p65'").run();
  db.close();
});

// Issue #25: V66 adds what the world reader has read, and marks its entries.
it('v65 -> v66 adds world_reads and entities.read_version, twice without harm, and the reads go with their book (#25)', () => {
  let db = new DatabaseService(TEST_DB);
  const raw = () => db.getDatabase();
  raw().exec('DROP TABLE world_reads; ALTER TABLE entities DROP COLUMN read_version');
  raw().prepare("INSERT INTO documents (id, scope, source_name, filename, file_hash, uploaded_at, status) VALUES ('d66', 'global', 'd66', 'x.pdf', 'h66', 'now', 'ready')").run();
  raw().prepare("INSERT INTO entities (id, document_id, name, entity_type, description, source_text, created_at) VALUES ('e66', 'd66', '[EXAMPLE]', 'gear', '', '', 'now')").run();
  for (let i = 0; i < 2; i++) {
    raw().prepare('DELETE FROM schema_version WHERE version >= 66').run();
    db.close();
    db = new DatabaseService(TEST_DB);
    expect(raw().prepare("SELECT name, read_version FROM entities WHERE id = 'e66'").get()).toEqual({ name: '[EXAMPLE]', read_version: null });
    raw().prepare("INSERT OR IGNORE INTO world_reads (document_id, chunk_hash, version, done) VALUES ('d66', 'x', 1, 1)").run();
  }
  expect(raw().prepare('SELECT COUNT(*) FROM world_reads').pluck().get()).toBe(1);
  raw().prepare("DELETE FROM documents WHERE id = 'd66'").run();
  expect(raw().prepare('SELECT COUNT(*) FROM world_reads').pluck().get()).toBe(0);
  db.close();
});

it('v66 -> v67 adds encounters.trauma_team, twice without harm, and keeps the fights (#542)', () => {
  let db = new DatabaseService(TEST_DB);
  const raw = () => db.getDatabase();
  raw().exec('ALTER TABLE encounters DROP COLUMN trauma_team');
  raw().prepare("INSERT INTO campaigns (id, name, tone, created_at) VALUES ('c67', '[EXAMPLE]', 'gritty', 'now')").run();
  raw().prepare("INSERT INTO encounters (id, campaign_id, status, created_at, updated_at) VALUES ('e67', 'c67', 'active', 'now', 'now')").run();
  for (let i = 0; i < 2; i++) {
    raw().prepare('DELETE FROM schema_version WHERE version >= 67').run();
    db.close();
    db = new DatabaseService(TEST_DB);
    expect(raw().prepare("SELECT status, trauma_team FROM encounters WHERE id = 'e67'").get()).toEqual({ status: 'active', trauma_team: null });
  }
  db.close();
});

it('v67 -> v68 adds npcs.stat_block, twice without harm, and keeps the NPCs (#634)', () => {
  let db = new DatabaseService(TEST_DB);
  const raw = () => db.getDatabase();
  raw().exec('ALTER TABLE npcs DROP COLUMN stat_block');
  raw().prepare("INSERT INTO campaigns (id, name, tone, created_at) VALUES ('c68', '[EXAMPLE]', 'gritty', 'now')").run();
  raw().prepare("INSERT INTO npcs (id, campaign_id, name, relationship, first_met, created_at, updated_at) VALUES ('n68', 'c68', '[EXAMPLE] Bo', 'neutral', 'here', 'now', 'now')").run();
  for (let i = 0; i < 2; i++) {
    raw().prepare('DELETE FROM schema_version WHERE version >= 68').run();
    db.close();
    db = new DatabaseService(TEST_DB);
    expect(raw().prepare("SELECT name, stat_block FROM npcs WHERE id = 'n68'").get()).toEqual({ name: '[EXAMPLE] Bo', stat_block: null });
  }
  db.close();
});

it('v68 -> v69 adds encounters.npc_groups, twice without harm, and keeps the fights (#635)', () => {
  let db = new DatabaseService(TEST_DB);
  const raw = () => db.getDatabase();
  raw().exec('ALTER TABLE encounters DROP COLUMN npc_groups');
  raw().prepare("INSERT INTO campaigns (id, name, tone, created_at) VALUES ('c69', '[EXAMPLE]', 'gritty', 'now')").run();
  raw().prepare("INSERT INTO encounters (id, campaign_id, status, created_at, updated_at) VALUES ('e69', 'c69', 'active', 'now', 'now')").run();
  for (let i = 0; i < 2; i++) {
    raw().prepare('DELETE FROM schema_version WHERE version >= 69').run();
    db.close();
    db = new DatabaseService(TEST_DB);
    expect(raw().prepare("SELECT status, npc_groups FROM encounters WHERE id = 'e69'").get()).toEqual({ status: 'active', npc_groups: null });
  }
  db.close();
});

it('v69 -> v70 adds encounters.corp_police, twice without harm, and keeps the fights (#640)', () => {
  let db = new DatabaseService(TEST_DB);
  const raw = () => db.getDatabase();
  raw().exec('ALTER TABLE encounters DROP COLUMN corp_police');
  raw().prepare("INSERT INTO campaigns (id, name, tone, created_at) VALUES ('c70', '[EXAMPLE]', 'gritty', 'now')").run();
  raw().prepare("INSERT INTO encounters (id, campaign_id, status, created_at, updated_at) VALUES ('e70', 'c70', 'active', 'now', 'now')").run();
  for (let i = 0; i < 2; i++) {
    raw().prepare('DELETE FROM schema_version WHERE version >= 70').run();
    db.close();
    db = new DatabaseService(TEST_DB);
    expect(raw().prepare("SELECT status, corp_police FROM encounters WHERE id = 'e70'").get()).toEqual({ status: 'active', corp_police: null });
  }
  db.close();
});

it('v70 -> v71 adds characters.patron_hold, twice without harm, and keeps the characters (#641)', () => {
  let db = new DatabaseService(TEST_DB);
  const raw = () => db.getDatabase();
  raw().exec('ALTER TABLE characters DROP COLUMN patron_hold');
  raw().prepare("INSERT INTO characters (id, name, role, data, created_at, updated_at) VALUES ('p71', '[EXAMPLE]', 'Solo', '{}', 'now', 'now')").run();
  for (let i = 0; i < 2; i++) {
    raw().prepare('DELETE FROM schema_version WHERE version >= 71').run();
    db.close();
    db = new DatabaseService(TEST_DB);
    expect(raw().prepare("SELECT name, data, patron_hold FROM characters WHERE id = 'p71'").get()).toEqual({ name: '[EXAMPLE]', data: '{}', patron_hold: null });
  }
  db.close();
});
