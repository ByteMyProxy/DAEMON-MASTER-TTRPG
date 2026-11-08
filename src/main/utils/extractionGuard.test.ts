import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import {
  rejectIfExtracting, EXTRACTION_IN_PROGRESS_ERROR,
  beginDelete, endDelete, isDeleting, isDeletingName, rejectIfDeletingName,
  deleteBlocker, rejectIfNameBusyForDelete, beginIngest, endIngest, isIngesting, isIngestingName,
} from './extractionGuard.js';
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

const DELETING_TEXT = 'Sourcebook is being deleted.';
const EXTRACTING_TEXT = 'Game data extraction in progress for this sourcebook. Try again when it finishes.';
const IMPORTING_TEXT = 'A sourcebook with this name is being imported or re-indexed. Try again when it finishes.';

function caughtFrom(fn: () => void): unknown {
  try { fn(); } catch (e) { return e; }
  return undefined;
}

function expectConflict(fn: () => void, message: string): void {
  const caught = caughtFrom(fn);
  expect(caught).toBeInstanceOf(ConflictError);
  expect((caught as ConflictError).statusCode).toBe(409);
  expect((caught as ConflictError).message).toBe(message);
}

// #289 Phase 1 (plan: .omc/02_plans/resolved/issue-289.md). The module is imported statically, so its Sets/Maps persist
// across tests in this file: the afterEach releases every claim the tests below make.
describe('name-keyed delete tracking (#289)', () => {
  afterEach(() => {
    endDelete('a', 'dup-book');
    endDelete('a', 'a-book');
    while (isIngesting('a')) endIngest('a');
  });

  function makeDb(): { raw: Database.Database; db: { getDatabase(): Database.Database } } {
    const raw = new Database(':memory:');
    raw.exec('CREATE TABLE documents (id TEXT, scope TEXT, source_name TEXT, status TEXT, game_data_status TEXT)');
    return { raw, db: { getDatabase: () => raw } };
  }

  it('beginDelete(id, name) marks the name; endDelete(id, name) clears it', () => {
    beginDelete('a', 'dup-book');
    expect(isDeletingName('dup-book')).toBe(true);
    endDelete('a', 'dup-book');
    expect(isDeletingName('dup-book')).toBe(false);
  });

  it('rejectIfDeletingName throws a 409 ConflictError with the fixed text while the name is claimed', () => {
    beginDelete('a', 'dup-book');
    expectConflict(() => rejectIfDeletingName('dup-book'), DELETING_TEXT);
  });

  it('beginDelete rejects a second id that shares the name and leaves the first claim intact', () => {
    beginDelete('a', 'dup-book');
    expectConflict(() => beginDelete('b', 'dup-book'), DELETING_TEXT);
    expect(isDeleting('b')).toBe(false);
    expect(isDeleting('a')).toBe(true);
    expect(isDeletingName('dup-book')).toBe(true);
  });

  it('an unmatched endDelete never clears another holder\'s name claim (refcount)', () => {
    beginDelete('a', 'dup-book');
    endDelete('other', 'dup-book');
    expect(isDeletingName('dup-book')).toBe(true);
  });

  it('names are independent', () => {
    beginDelete('a', 'a-book');
    expect(isDeletingName('b-book')).toBe(false);
    expect(() => rejectIfDeletingName('b-book')).not.toThrow();
  });

  it('rejectIfNameBusyForDelete: extracting row (DB-based), import states only with a live ingest claim', () => {
    // extracting row: the row itself counts (as in rejectIfExtracting)
    {
      const { raw, db } = makeDb();
      raw.prepare("INSERT INTO documents VALUES ('1', 'global', 'dup-book', 'ready', 'extracting')").run();
      expectConflict(() => rejectIfNameBusyForDelete(db, 'dup-book', '1'), EXTRACTING_TEXT);
      expectConflict(() => rejectIfNameBusyForDelete(db, 'dup-book', '2'), EXTRACTING_TEXT);
      expect(deleteBlocker(db, 'dup-book', '1')).toBe('extract');
    }
    // Import states of another row. CHANGED (final epic review L4): they used to block on the DB status alone, so a row
    // stranded by a crash blocked every sibling DELETE forever. After a restart nothing runs, so without a live ingest
    // claim they are not busy; with a claim for the name they are.
    const importRows: Array<[string, string]> = [
      ['uploaded', 'pending'], ['chunking', 'pending'], ['vectorizing', 'pending'], ['ready', 'staged'],
    ];
    for (const [status, gds] of importRows) {
      const { raw, db } = makeDb();
      raw.prepare("INSERT INTO documents VALUES ('2', 'global', 'dup-book', ?, ?)").run(status, gds);
      // stale (no live run in this process): not busy
      expect(() => rejectIfNameBusyForDelete(db, 'dup-book', '1'), `${status}/${gds}`).not.toThrow();
      expect(deleteBlocker(db, 'dup-book', '1')).toBeNull();
      // live run for the name: busy
      beginIngest('2', 'dup-book');
      expectConflict(() => rejectIfNameBusyForDelete(db, 'dup-book', '1'), IMPORTING_TEXT);
      expect(deleteBlocker(db, 'dup-book', '1')).toBe('import');
      endIngest('2');
    }
    // both present: a stale import row does not mask the extracting row
    {
      const { raw, db } = makeDb();
      raw.prepare("INSERT INTO documents VALUES ('2', 'global', 'dup-book', 'uploaded', 'pending')").run();
      raw.prepare("INSERT INTO documents VALUES ('3', 'global', 'dup-book', 'ready', 'extracting')").run();
      expect(deleteBlocker(db, 'dup-book', '1')).toBe('extract');
      expectConflict(() => rejectIfNameBusyForDelete(db, 'dup-book', '1'), EXTRACTING_TEXT);
    }
    // other scope, other name, non-busy states
    const quietRows: Array<[string, string, string, string, string]> = [
      ['3', 'campaign', 'dup-book', 'uploaded', 'pending'],
      ['4', 'global', 'other-book', 'uploaded', 'pending'],
      ['2', 'global', 'dup-book', 'error', 'pending'],
      ['2', 'global', 'dup-book', 'ready', 'extraction_complete'],
    ];
    for (const row of quietRows) {
      const { raw, db } = makeDb();
      raw.prepare('INSERT INTO documents VALUES (?, ?, ?, ?, ?)').run(...row);
      expect(() => rejectIfNameBusyForDelete(db, 'dup-book', '1')).not.toThrow();
      expect(deleteBlocker(db, 'dup-book', '1')).toBeNull();
    }
  });

  it('ingest claims: refcounted per id, and deleteBlocker answers import for the own id while it is claimed', () => {
    expect(isIngesting('a')).toBe(false);
    beginIngest('a', 'a-book');
    beginIngest('a', 'a-book');
    endIngest('a');
    expect(isIngesting('a')).toBe(true);
    endIngest('a');
    expect(isIngesting('a')).toBe(false);
    expect(() => endIngest('a')).not.toThrow();
    expect(isIngesting('a')).toBe(false);
    // claimed under another name, so only the own-id check can make 'dup-book' busy here
    beginIngest('a', 'a-book');
    expect(isIngesting('b')).toBe(false);

    const { raw, db } = makeDb();
    raw.prepare("INSERT INTO documents VALUES ('a', 'global', 'dup-book', 'ready', 'extraction_complete')").run();
    expect(deleteBlocker(db, 'dup-book', 'a')).toBe('import');
    expectConflict(() => rejectIfNameBusyForDelete(db, 'dup-book', 'a'), IMPORTING_TEXT);
    expect(deleteBlocker(db, 'dup-book', 'b')).toBeNull();
    endIngest('a');
    expect(deleteBlocker(db, 'dup-book', 'a')).toBeNull();
    expect(() => rejectIfNameBusyForDelete(db, 'dup-book', 'a')).not.toThrow();
  });

  it('ingest claims are name-aware: a live run for the name blocks a DELETE of any same-name id without a query', () => {
    const get = vi.fn().mockReturnValue(undefined);
    const prepare = vi.fn(() => ({ get }));
    const db = { getDatabase: () => ({ prepare }) as unknown as Database.Database };

    beginIngest('a', 'dup-book');
    expect(deleteBlocker(db, 'dup-book', 'b')).toBe('import');
    expectConflict(() => rejectIfNameBusyForDelete(db, 'dup-book', 'b'), IMPORTING_TEXT);
    expect(prepare).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
    // other names are not affected: one query, no row, not busy
    expect(deleteBlocker(db, 'other-book', 'b')).toBeNull();
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenLastCalledWith('other-book');

    // two overlapping claims on one id: the name stays busy until both are released
    beginIngest('a', 'dup-book');
    endIngest('a');
    expect(deleteBlocker(db, 'dup-book', 'b')).toBe('import');
    expect(get).toHaveBeenCalledTimes(1);
    endIngest('a');
    expect(isIngesting('a')).toBe(false);

    // released: back to the single query
    expect(deleteBlocker(db, 'dup-book', 'b')).toBeNull();
    expect(get).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenLastCalledWith('dup-book');
    // an unmatched endIngest for another id never clears a live name claim
    beginIngest('a', 'dup-book');
    endIngest('c');
    expect(deleteBlocker(db, 'dup-book', 'b')).toBe('import');
    expect(get).toHaveBeenCalledTimes(2);
    endIngest('a');
  });

  it('isIngestingName follows the refcounted name claims', () => {
    expect(isIngestingName('dup-book')).toBe(false);
    beginIngest('a', 'dup-book');
    beginIngest('b', 'dup-book');
    expect(isIngestingName('dup-book')).toBe(true);
    expect(isIngestingName('other-book')).toBe(false);
    endIngest('a');
    expect(isIngestingName('dup-book')).toBe(true);
    endIngest('b');
    expect(isIngestingName('dup-book')).toBe(false);
  });
});
