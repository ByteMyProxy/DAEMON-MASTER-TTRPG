// #285: startup re-normalization claims a book with a compare-and-swap and puts its OWN status back on every skip
// (before, every skipped extraction_failed book was rewritten to extraction_complete on each restart).
// Real SQLite (in memory) and real temp files; expected values are hand-written from the plan/milestone.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { claimForRenorm, phaseBSplit, strandedDoneStatus, pickRenormRows, readStagingHash, PHASE_B_RESUME_OPTIONS, phaseBResumeTargets, resumeStrandedExtraction } from './startupExtraction.js';
import { MAX_EXPANSION_FILE_BYTES } from '../../shared/data/expansionLimits.js';
import { getDataDir } from './dataDir.js';

const CURRENT = 5;
// #358: these fixtures carry lifepath metadata and no duplicate or stat-less rows, so no upgrade signal fires.
const CURRENT_UPGRADE = 1;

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
    // source is a literal fixture name in a temp dir; no external input reaches this path.
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
    fs.writeFileSync(path.join(expansionDir, `${source}.json`), JSON.stringify({
      extraction_metadata: version === undefined ? {} : { normalization_version: version, lifepath: { status: 'success', count: 0 } },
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

    const job = await claimForRenorm(raw, doc('1', 'book-a', 'extraction_failed'), dirs(), CURRENT, CURRENT_UPGRADE);

    expect(job).toBeNull();
    expect(statusOf('1')).toBe('extraction_failed');
  });

  it('a complete book at the current version is skipped and stays extraction_complete', async () => {
    addDoc('1', 'book-a', 'extraction_complete');
    writeExpansion('book-a', CURRENT);

    expect(await claimForRenorm(raw, doc('1', 'book-a', 'extraction_complete'), dirs(), CURRENT, CURRENT_UPGRADE)).toBeNull();
    expect(statusOf('1')).toBe('extraction_complete');
  });

  it('an unreadable expansion file restores the book\'s own status', async () => {
    addDoc('1', 'book-a', 'extraction_failed');
    fs.writeFileSync(path.join(expansionDir, 'book-a.json'), '{');

    expect(await claimForRenorm(raw, doc('1', 'book-a', 'extraction_failed'), dirs(), CURRENT, CURRENT_UPGRADE)).toBeNull();
    expect(statusOf('1')).toBe('extraction_failed');
  });

  it('a missing expansion file (ENOENT, for example a disabled book) restores the book\'s own status', async () => {
    addDoc('1', 'book-a', 'extraction_complete');

    expect(await claimForRenorm(raw, doc('1', 'book-a', 'extraction_complete'), dirs(), CURRENT, CURRENT_UPGRADE)).toBeNull();
    expect(statusOf('1')).toBe('extraction_complete');
  });

  it('a source_name that escapes the expansion directory is refused and the status restored', async () => {
    addDoc('1', '../outside', 'extraction_failed');

    expect(await claimForRenorm(raw, doc('1', '../outside', 'extraction_failed'), dirs(), CURRENT, CURRENT_UPGRADE)).toBeNull();
    expect(statusOf('1')).toBe('extraction_failed');
  });

  it('a compare-and-swap mismatch (row changed since it was read) returns null and leaves the row untouched', async () => {
    addDoc('1', 'book-a', 'extraction_complete'); // the row is now complete ...
    writeExpansion('book-a', CURRENT - 1);

    // ... but the caller read it as extraction_failed
    expect(await claimForRenorm(raw, doc('1', 'book-a', 'extraction_failed'), dirs(), CURRENT, CURRENT_UPGRADE)).toBeNull();
    expect(statusOf('1')).toBe('extraction_complete');
  });

  it('an outdated version returns a job with the staging path and leaves the row at extracting', async () => {
    addDoc('1', 'book-a', 'extraction_failed');
    writeExpansion('book-a', CURRENT - 1);

    const job = await claimForRenorm(raw, doc('1', 'book-a', 'extraction_failed'), dirs(), CURRENT, CURRENT_UPGRADE);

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

    const job = await claimForRenorm(raw, doc('1', 'book-a', 'extraction_complete'), dirs(), CURRENT, CURRENT_UPGRADE);

    expect(job?.version).toBe(0);
    expect(statusOf('1')).toBe('extracting');
  });

  it('the restore does not overwrite a row that is no longer extracting', async () => {
    addDoc('1', 'book-a', 'extraction_failed');
    writeExpansion('book-a', CURRENT);
    // Another writer finishes the book between the claim and the skip: simulate it with a trigger on the claim
    raw.exec(`CREATE TRIGGER race AFTER UPDATE ON documents WHEN NEW.game_data_status = 'extracting'
      BEGIN UPDATE documents SET game_data_status = 'error' WHERE id = NEW.id; END`);

    expect(await claimForRenorm(raw, doc('1', 'book-a', 'extraction_failed'), dirs(), CURRENT, CURRENT_UPGRADE)).toBeNull();
    expect(statusOf('1')).toBe('error'); // not rewritten back to extraction_failed
  });
});

// Final epic review (M2): Phase C used to claim and run every same-name row, so two extractors ran on one
// staging/<name>.md -> <name>.json. At most one row per source_name is queued now.
// Hashes are independent literals: printf '<text>' | sha256sum (the LF form, which markdownFileHash also uses for CRLF).
const V1_MD = 'renorm staging v1\n';
const V1_HASH = '12166e0e6aa0e54e69e128bd9853f76b1f8da6eac34848e3641cdc70a0368ec8';
const V2_HASH = '93eb6fc1a94d26cebb29bdc708c679c56af2aa2c2eebc636182bf55769e00019';

describe('pickRenormRows', () => {
  const row = (id: string, source_name: string, file_hash: string | null, uploaded_at: string | null) =>
    ({ id, source_name, game_data_status: 'extraction_complete', file_hash, uploaded_at });

  it('keeps the row whose file_hash matches the staging hash, even when it is not the newest', () => {
    const rows = [
      row('a', 'dup-book', V1_HASH, '2026-01-01T00:00:00.000Z'),
      row('b', 'dup-book', V2_HASH, '2026-02-01T00:00:00.000Z'),
    ];
    const picked = pickRenormRows(rows, name => (name === 'dup-book' ? V1_HASH : null));
    expect(picked.map(r => r.id)).toEqual(['a']);
  });

  it('falls back to the newest row (uploaded_at DESC, then id) when no hash matches or the staging file is unreadable', () => {
    const rows = [
      row('b', 'dup-book', V1_HASH, '2026-01-01T00:00:00.000Z'),
      row('d', 'dup-book', null, '2026-03-01T00:00:00.000Z'),
      row('c', 'dup-book', null, '2026-03-01T00:00:00.000Z'),
      row('e', 'dup-book', null, null),
    ];
    expect(pickRenormRows(rows, () => V2_HASH).map(r => r.id)).toEqual(['c']);
    expect(pickRenormRows(rows, () => null).map(r => r.id)).toEqual(['c']);
  });

  it('a NULL file_hash never matches an unreadable staging file', () => {
    const rows = [row('a', 'dup-book', null, '2026-01-01T00:00:00.000Z'), row('b', 'dup-book', V1_HASH, '2026-02-01T00:00:00.000Z')];
    expect(pickRenormRows(rows, () => null).map(r => r.id)).toEqual(['b']);
  });

  it('picks one row per source_name and keeps the input order of names', () => {
    const rows = [
      row('x', 'book-x', null, '2026-01-01T00:00:00.000Z'),
      row('a', 'dup-book', V1_HASH, '2026-01-01T00:00:00.000Z'),
      row('y', 'book-y', null, '2026-01-01T00:00:00.000Z'),
      row('b', 'dup-book', V2_HASH, '2026-02-01T00:00:00.000Z'),
    ];
    const hashes: Record<string, string | null> = { 'dup-book': V2_HASH, 'book-x': null, 'book-y': null };
    expect(pickRenormRows(rows, name => hashes[name] ?? null).map(r => r.id)).toEqual(['x', 'b', 'y']);
  });
});

describe('readStagingHash', () => {
  const ONE_MIB = 1048576;
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'staging-hash-')); });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

  it('hashes the LF-normalized staging text (a CRLF file hashes like its LF form)', async () => {
    fs.writeFileSync(path.join(root, 'dup-book.md'), V1_MD);
    fs.writeFileSync(path.join(root, 'crlf-book.md'), V1_MD.replace(/\n/g, '\r\n'));
    expect(await readStagingHash(root, 'dup-book', ONE_MIB)).toBe(V1_HASH);
    expect(await readStagingHash(root, 'crlf-book', ONE_MIB)).toBe(V1_HASH);
  });

  it('is null for a missing file or bytes that are not valid UTF-8', async () => {
    fs.writeFileSync(path.join(root, 'bad-book.md'), Buffer.from([0xff, 0xfe, 0xfd]));
    expect(await readStagingHash(root, 'missing-book', ONE_MIB)).toBeNull();
    expect(await readStagingHash(root, 'bad-book', ONE_MIB)).toBeNull();
  });

  // Second fix pass (security INFO): the same size cap as DELETE (MarkdownExtractor maxExtractedTextBytes); a file above
  // it is never read and never matches. V1_MD is 18 bytes.
  it('hashes a file exactly at the cap and is null one byte above it', async () => {
    fs.writeFileSync(path.join(root, 'dup-book.md'), V1_MD);
    expect(await readStagingHash(root, 'dup-book', 18)).toBe(V1_HASH);
    expect(await readStagingHash(root, 'dup-book', 17)).toBeNull();
  });

  it('is null for a sparse staging file larger than the cap (temp file under getDataDir())', async () => {
    const dir = fs.mkdtempSync(path.join(getDataDir(), 'staging-cap-'));
    try {
      const file = path.join(dir, 'big-book.md');
      fs.writeFileSync(file, V1_MD);
      await fs.promises.truncate(file, ONE_MIB + 1);
      expect(fs.statSync(file).size).toBe(1048577);
      expect(await readStagingHash(dir, 'big-book', ONE_MIB)).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Phase C selection + claim (pickRenormRows then claimForRenorm on the picked row only)', () => {
  let raw: Database.Database;
  let root: string;
  let expansionDir: string;
  let stagingDir: string;

  beforeEach(() => {
    raw = new Database(':memory:');
    raw.exec('CREATE TABLE documents (id TEXT PRIMARY KEY, scope TEXT, source_name TEXT, game_data_status TEXT, file_hash TEXT, uploaded_at TEXT)');
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'startup-renorm-pick-'));
    expansionDir = path.join(root, 'expansions');
    stagingDir = path.join(expansionDir, 'staging');
    fs.mkdirSync(stagingDir, { recursive: true });
  });

  afterEach(() => {
    raw.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('two same-name outdated rows: only the staging owner is claimed; the other keeps its own status', async () => {
    const insert = raw.prepare("INSERT INTO documents VALUES (?, 'global', 'dup-book', ?, ?, ?)");
    insert.run('owner', 'extraction_failed', V1_HASH, '2026-01-01T00:00:00.000Z');
    insert.run('newer', 'extraction_complete', V2_HASH, '2026-02-01T00:00:00.000Z');
    fs.writeFileSync(path.join(expansionDir, 'dup-book.json'), JSON.stringify({ extraction_metadata: { normalization_version: CURRENT - 1 } }));
    fs.writeFileSync(path.join(stagingDir, 'dup-book.md'), V1_MD);

    const candidates = raw.prepare('SELECT id, source_name, game_data_status, file_hash, uploaded_at FROM documents').all() as
      Array<{ id: string; source_name: string; game_data_status: string; file_hash: string | null; uploaded_at: string | null }>;
    const hash = await readStagingHash(stagingDir, 'dup-book', 1048576);
    const picked = pickRenormRows(candidates, () => hash);
    const jobs = [];
    for (const doc of picked) jobs.push(await claimForRenorm(raw, doc, { expansionDir, stagingDir }, CURRENT, CURRENT_UPGRADE));

    expect(jobs.map(j => j?.id)).toEqual(['owner']);
    const status = (id: string) => (raw.prepare('SELECT game_data_status AS s FROM documents WHERE id = ?').get(id) as { s: string }).s;
    expect(status('owner')).toBe('extracting');
    expect(status('newer')).toBe('extraction_complete');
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

  // #307: the decision uses the reconciled metadata, like the extractor's final-status rule.
  it('is extraction_failed for an all-empty file whose success entry recorded items (legacy pre-#281 shape)', () => {
    expect(strandedDoneStatus({ weapons: [], extraction_metadata: { weapons: { status: 'success', count: 3 } } })).toBe('extraction_failed');
  });

  it('is no_game_data for an all-empty file whose entries are success with count 0', () => {
    expect(strandedDoneStatus({ weapons: [], extraction_metadata: { weapons: { status: 'success', count: 0 } } })).toBe('no_game_data');
  });

  it('is extraction_failed for an all-empty file with a non-success entry', () => {
    expect(strandedDoneStatus({
      weapons: [], gear: [],
      extraction_metadata: { weapons: { status: 'success', count: 0 }, gear: { status: 'failed', count: 0 } },
    })).toBe('extraction_failed');
  });

  it('is extraction_complete when items are present, whatever the metadata says', () => {
    expect(strandedDoneStatus({ weapons: [{ name: 'x' }], extraction_metadata: { weapons: { status: 'success', count: 5 } } })).toBe('extraction_complete');
  });

  it('does not mutate its input (frozen metadata is fine)', () => {
    const entry = Object.freeze({ status: 'success', count: 3 });
    const meta = Object.freeze({ weapons: entry });
    const input = { weapons: [], extraction_metadata: meta };
    expect(strandedDoneStatus(input)).toBe('extraction_failed');
    expect(input.extraction_metadata).toBe(meta);
    expect(input.extraction_metadata.weapons.status).toBe('success');
  });
});

describe('phaseBSplit (#260 T1-A8)', () => {
  const ELEVEN = ['weapons', 'cyberware', 'gear', 'armor', 'fashion', 'programs', 'vehicles', 'skills', 'critical-injuries', 'ammunition', 'weapon-attachments'];

  it('a pre-lifepath file with 11 success entries resumes lifepath only', () => {
    const meta = Object.fromEntries(ELEVEN.map(c => [c, { status: 'success', count: 0 }]));
    const { done, pending } = phaseBSplit(meta);
    expect(pending).toEqual(['lifepath']);
    expect([...done].sort()).toEqual([...ELEVEN].sort());
  });

  it('non-success, missing and malformed entries are pending; a non-object is all pending', () => {
    const { pending } = phaseBSplit({ weapons: { status: 'failed' }, armor: 'success', lifepath: { status: 'success' } });
    expect(pending).toContain('weapons');
    expect(pending).toContain('armor');
    expect(pending).not.toContain('lifepath');
    expect(phaseBSplit(null).done).toEqual([]);
  });
});

// #364: a Phase B resume keeps a failed or empty category's previous rows, like a startup upgrade run.
describe('Phase B resume options (#364)', () => {
  it('PHASE_B_RESUME_OPTIONS is frozen and sets keepSnapshotOnFailure: true', () => {
    expect(PHASE_B_RESUME_OPTIONS).toEqual({ keepSnapshotOnFailure: true });
    expect(Object.isFrozen(PHASE_B_RESUME_OPTIONS)).toBe(true);
  });

  it('server.ts resumes through resumeStrandedExtraction and phaseBResumeTargets, never a bare extract call', () => {
    const src = fs.readFileSync(path.resolve('src/main/server.ts'), 'utf-8');
    const count = (needle: string) => src.split(needle).length - 1;
    expect(count('resumeStrandedExtraction(gameDataExtractor, doc.id, stagingFilePath, targetCategories)')).toBe(1);
    expect(count("phaseBResumeTargets(parsedFile, pendingCats, Buffer.byteLength(raw, 'utf8'))")).toBe(1);
    expect(src).not.toContain('gameDataExtractor.extract(doc.id, stagingFilePath');
  });

  it('phaseBResumeTargets returns a copy of pending for a snapshot-readable file, else undefined', () => {
    const pending = ['programs', 'lifepath'] as const;
    const ok = phaseBResumeTargets({ weapons: [], extraction_metadata: {} }, pending, MAX_EXPANSION_FILE_BYTES);
    expect(ok).toEqual(['programs', 'lifepath']);
    expect(ok).not.toBe(pending);
    expect(phaseBResumeTargets({ weapons: [] }, pending, MAX_EXPANSION_FILE_BYTES + 1)).toBeUndefined();
    expect(phaseBResumeTargets({ weapons: [] }, pending, NaN)).toBeUndefined();
    for (const bad of [null, [], 'x']) expect(phaseBResumeTargets(bad, pending, 10)).toBeUndefined();
    expect(phaseBResumeTargets({ extraction_metadata: 'x' }, pending, 10)).toBeUndefined();
    expect(phaseBResumeTargets({}, pending, 10)).toEqual(['programs', 'lifepath']);
    expect(phaseBResumeTargets({ weapons: {} }, pending, 10)).toBeUndefined();
    expect(phaseBResumeTargets({ 'critical-injuries': 'x' }, pending, 10)).toBeUndefined();
    expect(phaseBResumeTargets({}, [], 10)).toBeUndefined();
  });

  it('resumeStrandedExtraction always passes PHASE_B_RESUME_OPTIONS and propagates rejection', async () => {
    const ex = { extract: vi.fn().mockResolvedValue(undefined) };
    await resumeStrandedExtraction(ex as any, 'id-1', '/s.md', ['programs']);
    expect(ex.extract).toHaveBeenCalledTimes(1);
    expect(ex.extract).toHaveBeenLastCalledWith('id-1', '/s.md', ['programs'], undefined, PHASE_B_RESUME_OPTIONS);
    await resumeStrandedExtraction(ex as any, 'id-1', '/s.md', undefined);
    expect(ex.extract).toHaveBeenLastCalledWith('id-1', '/s.md', undefined, undefined, PHASE_B_RESUME_OPTIONS);
    ex.extract.mockRejectedValueOnce(new Error('boom'));
    await expect(resumeStrandedExtraction(ex as any, 'id-1', '/s.md', undefined)).rejects.toThrow('boom');
  });
});
