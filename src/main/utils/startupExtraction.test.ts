// #285: startup re-normalization claims a book with a compare-and-swap and puts its OWN status back on every skip
// (before, every skipped extraction_failed book was rewritten to extraction_complete on each restart).
// Real SQLite (in memory) and real temp files; expected values are hand-written from the plan/milestone.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { claimForRenorm, strandedDoneStatus } from './startupExtraction.js';

const CURRENT = 5;

describe('claimForRenorm', () => {
  let raw: Database.Database;
  let root: string;
  let expansionDir: string;
  let stagingDir: string;

  const statusOf = (id: string) =>
    (raw.prepare('SELECT game_data_status AS s FROM documents WHERE id = ?').get(id) as { s: string }).s;
  const addDoc = (id: string, source: string, status: string) =>
    raw.prepare("INSERT INTO documents (id, scope, source_name, game_data_status) VALUES (?, 'global', ?, ?)").run(id, source, status);
  const writeExpansion = (source: string, version: number | undefined) =>
    fs.writeFileSync(path.join(expansionDir, `${source}.json`), JSON.stringify({
      extraction_metadata: version === undefined ? {} : { normalization_version: version },
    }));
  const doc = (id: string, source_name: string, game_data_status: string) => ({ id, source_name, game_data_status });
  const dirs = () => ({ expansionDir, stagingDir });

  beforeEach(() => {
    raw = new Database(':memory:');
    raw.exec('CREATE TABLE documents (id TEXT PRIMARY KEY, scope TEXT, source_name TEXT, game_data_status TEXT)');
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'startup-extraction-'));
    expansionDir = path.join(root, 'expansions');
    stagingDir = path.join(root, 'expansions', 'staging');
    fs.mkdirSync(stagingDir, { recursive: true });
  });

  afterEach(() => {
    raw.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('a failed book at the current version is skipped and STAYS extraction_failed', async () => {
    addDoc('1', 'book-a', 'extraction_failed');
    writeExpansion('book-a', CURRENT);

    const job = await claimForRenorm(raw, doc('1', 'book-a', 'extraction_failed'), dirs(), CURRENT);

    expect(job).toBeNull();
    expect(statusOf('1')).toBe('extraction_failed');
  });

  it('a complete book at the current version is skipped and stays extraction_complete', async () => {
    addDoc('1', 'book-a', 'extraction_complete');
    writeExpansion('book-a', CURRENT);

    expect(await claimForRenorm(raw, doc('1', 'book-a', 'extraction_complete'), dirs(), CURRENT)).toBeNull();
    expect(statusOf('1')).toBe('extraction_complete');
  });

  it('an unreadable expansion file restores the book\'s own status', async () => {
    addDoc('1', 'book-a', 'extraction_failed');
    fs.writeFileSync(path.join(expansionDir, 'book-a.json'), '{');

    expect(await claimForRenorm(raw, doc('1', 'book-a', 'extraction_failed'), dirs(), CURRENT)).toBeNull();
    expect(statusOf('1')).toBe('extraction_failed');
  });

  it('a missing expansion file (ENOENT, for example a disabled book) restores the book\'s own status', async () => {
    addDoc('1', 'book-a', 'extraction_complete');

    expect(await claimForRenorm(raw, doc('1', 'book-a', 'extraction_complete'), dirs(), CURRENT)).toBeNull();
    expect(statusOf('1')).toBe('extraction_complete');
  });

  it('a source_name that escapes the expansion directory is refused and the status restored', async () => {
    addDoc('1', '../outside', 'extraction_failed');

    expect(await claimForRenorm(raw, doc('1', '../outside', 'extraction_failed'), dirs(), CURRENT)).toBeNull();
    expect(statusOf('1')).toBe('extraction_failed');
  });

  it('a compare-and-swap mismatch (row changed since it was read) returns null and leaves the row untouched', async () => {
    addDoc('1', 'book-a', 'extraction_complete'); // the row is now complete ...
    writeExpansion('book-a', CURRENT - 1);

    // ... but the caller read it as extraction_failed
    expect(await claimForRenorm(raw, doc('1', 'book-a', 'extraction_failed'), dirs(), CURRENT)).toBeNull();
    expect(statusOf('1')).toBe('extraction_complete');
  });

  it('an outdated version returns a job with the staging path and leaves the row at extracting', async () => {
    addDoc('1', 'book-a', 'extraction_failed');
    writeExpansion('book-a', CURRENT - 1);

    const job = await claimForRenorm(raw, doc('1', 'book-a', 'extraction_failed'), dirs(), CURRENT);

    expect(job).toEqual({
      id: '1',
      source_name: 'book-a',
      stagingFilePath: path.join(stagingDir, 'book-a.md'),
      version: CURRENT - 1,
    });
    expect(statusOf('1')).toBe('extracting');
  });

  it('a file without normalization_version counts as version 0 and is queued', async () => {
    addDoc('1', 'book-a', 'extraction_complete');
    writeExpansion('book-a', undefined);

    const job = await claimForRenorm(raw, doc('1', 'book-a', 'extraction_complete'), dirs(), CURRENT);

    expect(job?.version).toBe(0);
    expect(statusOf('1')).toBe('extracting');
  });

  it('the restore does not overwrite a row that is no longer extracting', async () => {
    addDoc('1', 'book-a', 'extraction_failed');
    writeExpansion('book-a', CURRENT);
    // Another writer finishes the book between the claim and the skip: simulate it with a trigger on the claim
    raw.exec(`CREATE TRIGGER race AFTER UPDATE ON documents WHEN NEW.game_data_status = 'extracting'
      BEGIN UPDATE documents SET game_data_status = 'error' WHERE id = NEW.id; END`);

    expect(await claimForRenorm(raw, doc('1', 'book-a', 'extraction_failed'), dirs(), CURRENT)).toBeNull();
    expect(statusOf('1')).toBe('error'); // not rewritten back to extraction_failed
  });
});

describe('strandedDoneStatus', () => {
  it('is no_game_data when every category array is empty or missing', () => {
    expect(strandedDoneStatus({ weapons: [], gear: [], skills: [] })).toBe('no_game_data');
    expect(strandedDoneStatus({})).toBe('no_game_data');
  });

  it('is extraction_complete when any category array holds an item', () => {
    expect(strandedDoneStatus({ weapons: [], 'critical-injuries': [{ name: 'x' }] })).toBe('extraction_complete');
  });

  it('is extraction_complete for an unparsable shape (never claims "no data" without evidence)', () => {
    expect(strandedDoneStatus(null)).toBe('extraction_complete');
    expect(strandedDoneStatus('oops')).toBe('extraction_complete');
  });
});
