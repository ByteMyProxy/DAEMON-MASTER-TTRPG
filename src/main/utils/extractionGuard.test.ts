import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { rejectIfExtracting, EXTRACTION_IN_PROGRESS_ERROR } from './extractionGuard.js';
import { ConflictError } from '../../shared/errors.js';

describe('rejectIfExtracting', () => {
  let raw: Database.Database;
  const db = { getDatabase: () => raw };

  beforeEach(() => {
    raw = new Database(':memory:');
    raw.exec('CREATE TABLE documents (id TEXT, scope TEXT, source_name TEXT, game_data_status TEXT)');
  });

  it('throws a 409 ConflictError with fixed text while the global book is extracting', () => {
    raw.prepare("INSERT INTO documents VALUES ('1', 'global', 'test-book', 'extracting')").run();
    let caught: unknown;
    try { rejectIfExtracting(db, 'test-book'); } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(ConflictError);
    expect((caught as ConflictError).statusCode).toBe(409);
    expect((caught as ConflictError).message).toBe(EXTRACTION_IN_PROGRESS_ERROR);
  });

  it('does not throw when the book is not extracting', () => {
    raw.prepare("INSERT INTO documents VALUES ('1', 'global', 'test-book', 'extraction_complete')").run();
    expect(() => rejectIfExtracting(db, 'test-book')).not.toThrow();
  });

  it('does not throw when no document has that source_name', () => {
    expect(() => rejectIfExtracting(db, 'unknown-book')).not.toThrow();
  });

  it('ignores campaign-scoped rows and other books', () => {
    raw.prepare("INSERT INTO documents VALUES ('1', 'campaign', 'test-book', 'extracting')").run();
    raw.prepare("INSERT INTO documents VALUES ('2', 'global', 'other-book', 'extracting')").run();
    expect(() => rejectIfExtracting(db, 'test-book')).not.toThrow();
  });

  it('binds the slug as a parameter (an SQL-looking slug matches nothing)', () => {
    raw.prepare("INSERT INTO documents VALUES ('1', 'global', 'test-book', 'extracting')").run();
    expect(() => rejectIfExtracting(db, "x' OR '1'='1")).not.toThrow();
  });
});
