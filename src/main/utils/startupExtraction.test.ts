// #285: startup re-normalization claims a book with a compare-and-swap and puts its OWN status back on every skip
// (before, every skipped extraction_failed book was rewritten to extraction_complete on each restart).
// Real SQLite (in memory) and real temp files; expected values are hand-written from the plan/milestone.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  claimForRenorm, phaseBSplit, strandedDoneStatus, pickRenormRows, readStagingHash, PHASE_B_RESUME_OPTIONS, phaseBResumeTargets,
  resumeStrandedExtraction, runOutageRetries, runRenormJob, type PhaseCState, readStrandedExpansion, phaseBPlan,
  retryOwed, outageRetryCandidate, OUTAGE_RETRY_MAX_ATTEMPTS, resumeStagedExtraction,
} from './startupExtraction.js';
import fsp from 'fs/promises';
import { GameDataExtractor } from '../services/GameDataExtractor.js';
import { markdownFileHash } from '../services/markdown/MarkdownExtractor.js';
import { execFileSync } from 'child_process';
import { CATALOG_CATEGORIES } from '../../shared/types/gamedata.js';
import { OUTAGE_ERROR, OUTAGE_KEPT_MESSAGE } from './expansionMetadata.js';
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

  it('a pre-lifepath file with 11 success entries resumes lifepath (and, the later situational-modifiers, role-templates and net-architecture) only', () => {
    const meta = Object.fromEntries(ELEVEN.map(c => [c, { status: 'success', count: 0 }]));
    const { done, pending } = phaseBSplit(meta);
    expect(pending).toEqual(['lifepath', 'situational-modifiers', 'role-templates', 'net-architecture', 'item-repair', 'medical-services', 'range-table', 'special-moves', 'economy', 'hazards', 'npc-stat-blocks', 'encounters', 'role-abilities']);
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

  it('server.ts resumes through resumeStrandedExtraction and phaseBPlan (phaseBResumeTargets), never a bare extract call', () => {
    const src = fs.readFileSync(path.resolve('src/main/server.ts'), 'utf-8');
    const count = (needle: string) => src.split(needle).length - 1;
    expect(count('resumeStrandedExtraction(gameDataExtractor, doc.id, stagingFilePath, targetCategories)')).toBe(1);
    // #395: the Phase B decision moved into phaseBPlan, which calls phaseBResumeTargets with the decoded size
    expect(count('phaseBPlan(await readStrandedExpansion(jsonPath))')).toBe(1);
    const helpers = fs.readFileSync(path.resolve('src/main/utils/startupExtraction.ts'), 'utf-8');
    expect(helpers.split('phaseBResumeTargets(read.value, pending, read.bytes)').length - 1).toBe(1);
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

// #415: the no-file outage retry (Phase C pass 2). Expected values are hand-written from the plan's Tests section.
describe('claimForRenorm outageRetry mode and Phase C pass 2 (#415)', () => {
  let raw: Database.Database;
  let root: string;
  let expansionDir: string;
  let stagingDir: string;

  const rowOf = (id: string) =>
    raw.prepare('SELECT game_data_status AS s, error_message AS m FROM documents WHERE id = ?').get(id) as { s: string; m: string | null };
  const addDoc = (id: string, source: string, status: string, opts: { enabled?: number; message?: string | null } = {}) =>
    raw.prepare("INSERT INTO documents (id, scope, source_name, game_data_status, enabled, error_message) VALUES (?, 'global', ?, ?, ?, ?)")
      .run(id, source, status, opts.enabled ?? 1, opts.message === undefined ? OUTAGE_ERROR : opts.message);
  // Fixture names are literals in a temp dir; no external input reaches these paths.
  const staging = (source: string) => fs.writeFileSync(path.join(stagingDir, `${source}.md`), '# Book'); // nosemgrep: path-join-resolve-traversal
  const json = (source: string, text: string) => fs.writeFileSync(path.join(expansionDir, `${source}.json`), text); // nosemgrep: path-join-resolve-traversal
  const doc = (id: string, source_name: string, game_data_status = 'extraction_failed') => ({ id, source_name, game_data_status });
  const dirs = () => ({ expansionDir, stagingDir });
  const retry = (d: ReturnType<typeof doc>) => claimForRenorm(raw, d, dirs(), CURRENT, CURRENT_UPGRADE, { outageRetry: true });
  const expectJob = (job: unknown, id: string, source: string) => {
    // Fixture names are literals in a temp dir; no external input reaches this path.
    expect(job).toEqual({ id, source_name: source, stagingFilePath: path.join(stagingDir, `${source}.md`), version: 0, reason: 'outage_retry' }); // nosemgrep: path-join-resolve-traversal
    expect(rowOf(id).s).toBe('extracting');
  };
  const currentFile = JSON.stringify({
    weapons: [{ name: 'Kept' }],
    extraction_metadata: { normalization_version: CURRENT, upgrade_version: CURRENT_UPGRADE, weapons: { status: 'success', count: 1 }, lifepath: { status: 'success', count: 0 } },
  });

  beforeEach(() => {
    raw = new Database(':memory:');
    raw.exec('CREATE TABLE documents (id TEXT PRIMARY KEY, scope TEXT, source_name TEXT, game_data_status TEXT, enabled INTEGER NOT NULL DEFAULT 1, error_message TEXT, gd_retry_md_hash TEXT, gd_retry_count INTEGER NOT NULL DEFAULT 0)');
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'outage-retry-'));
    expansionDir = path.join(root, 'expansions');
    stagingDir = path.join(root, 'expansions', 'staging');
    fs.mkdirSync(stagingDir, { recursive: true });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    raw.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('extraction_failed + no JSON + staging + enabled -> a full outage_retry job (also with error_message NULL)', async () => {
    addDoc('1', 'book-a', 'extraction_failed');
    addDoc('2', 'book-b', 'extraction_failed', { message: null });
    staging('book-a');
    staging('book-b');
    expectJob(await retry(doc('1', 'book-a')), '1', 'book-a');
    expectJob(await retry(doc('2', 'book-b')), '2', 'book-b');
  });

  it('an unparseable or non-shaped JSON counts as no file -> the same job', async () => {
    addDoc('1', 'book-a', 'extraction_failed');
    addDoc('2', 'book-b', 'extraction_failed');
    staging('book-a');
    staging('book-b');
    json('book-a', '{');
    json('book-b', JSON.stringify({ weapons: {} }));
    expectJob(await retry(doc('1', 'book-a')), '1', 'book-a');
    expectJob(await retry(doc('2', 'book-b')), '2', 'book-b');
  });

  it('A4: a parked-invalid book re-enabled (unusable .json from the rename, no .json.disabled) -> a full job', async () => {
    addDoc('1', 'book-a', 'extraction_failed', { message: null });
    staging('book-a');
    json('book-a', 'not json at all');
    expectJob(await retry(doc('1', 'book-a')), '1', 'book-a');
  });

  it.each([
    ['a disabled row', (id: string) => raw.prepare('UPDATE documents SET enabled = 0 WHERE id = ?').run(id)],
    ['a .json.disabled present', () => fs.writeFileSync(path.join(expansionDir, 'book-a.json.disabled'), currentFile)],
    ['the staging file missing', () => fs.rmSync(path.join(stagingDir, 'book-a.md'))],
  ] as const)('%s -> null, status restored', async (_label, arrange) => {
    addDoc('1', 'book-a', 'extraction_failed');
    staging('book-a');
    arrange('1');
    expect(await retry(doc('1', 'book-a'))).toBeNull();
    expect(rowOf('1')).toEqual({ s: 'extraction_failed', m: OUTAGE_ERROR });
  });

  it('a candidate disabled between pass 1 and pass 2 (the pass-1 row said enabled; the DB now says 0) -> null, restored', async () => {
    addDoc('1', 'book-a', 'extraction_failed');
    staging('book-a');
    const pass1Row = { ...doc('1', 'book-a'), enabled: 1 };
    raw.prepare('UPDATE documents SET enabled = 0 WHERE id = ?').run('1'); // PATCH /:id/enabled after pass 1
    expect(await retry(pass1Row)).toBeNull();
    expect(rowOf('1').s).toBe('extraction_failed');
  });

  it('status extraction_complete -> null, status restored', async () => {
    addDoc('1', 'book-a', 'extraction_complete', { message: null });
    staging('book-a');
    expect(await retry(doc('1', 'book-a', 'extraction_complete'))).toBeNull();
    expect(rowOf('1').s).toBe('extraction_complete');
  });

  it('default mode: extraction_failed + no JSON -> null (unchanged behaviour)', async () => {
    addDoc('1', 'book-a', 'extraction_failed');
    staging('book-a');
    expect(await claimForRenorm(raw, doc('1', 'book-a'), dirs(), CURRENT, CURRENT_UPGRADE)).toBeNull();
    expect(rowOf('1').s).toBe('extraction_failed');
  });

  it('extraction_complete + OUTAGE_KEPT_MESSAGE + a current JSON -> null in both modes (the marker forces nothing)', async () => {
    addDoc('1', 'book-a', 'extraction_complete', { message: OUTAGE_KEPT_MESSAGE });
    staging('book-a');
    json('book-a', currentFile);
    expect(await claimForRenorm(raw, doc('1', 'book-a', 'extraction_complete'), dirs(), CURRENT, CURRENT_UPGRADE)).toBeNull();
    expect(await retry(doc('1', 'book-a', 'extraction_complete'))).toBeNull();
    expect(rowOf('1')).toEqual({ s: 'extraction_complete', m: OUTAGE_KEPT_MESSAGE });
  });

  it('runRenormJob reads gear for its texts alone, unless every costed category is needed (#608)', async () => {
    const extract = vi.fn().mockResolvedValue({ wrote: true, outage: false });
    const run = (categories?: string[]) => runRenormJob({ id: '9', source_name: 'b', stagingFilePath: '/s/b.md', version: 1, categories } as never,
      { extractor: { extract } as never, state: { outageSeen: false } as never, onWrote: vi.fn() });
    await run(['gear', 'economy']);
    expect(extract.mock.calls[0][4]).toEqual({ keepSnapshotOnFailure: true, gearTextsOnly: true });
    await run(['economy']);
    await run([...CATALOG_CATEGORIES]);
    for (const n of [1, 2]) expect(extract.mock.calls[n][4]).toEqual({ keepSnapshotOnFailure: true });
    await run();
    expect(extract.mock.calls[3][4]).toBeUndefined();
  });

  describe('runOutageRetries / runRenormJob (pass 2 with a stub extractor)', () => {
    const stub = (...outcomes: Array<{ wrote: boolean; outage: boolean }>) => {
      const queue = [...outcomes];
      return { extract: vi.fn().mockImplementation(async () => queue.shift()) };
    };
    const deps = (extractor: { extract: unknown }, state: PhaseCState, onWrote = vi.fn(), busy = () => false) =>
      ({ database: raw, dirs: dirs(), extractor: extractor as any, state, busy, onWrote });

    beforeEach(() => {
      addDoc('1', 'book-a', 'extraction_failed');
      addDoc('2', 'book-b', 'extraction_failed');
      staging('book-a');
      staging('book-b');
    });

    it('the first retry returns outage -> the second candidate is never claimed (its status untouched)', async () => {
      const ex = stub({ wrote: false, outage: true }, { wrote: true, outage: false });
      const state: PhaseCState = { outageSeen: false };
      const onWrote = vi.fn();
      await runOutageRetries([doc('1', 'book-a'), doc('2', 'book-b')], deps(ex, state, onWrote));
      expect(ex.extract).toHaveBeenCalledTimes(1);
      expect(ex.extract).toHaveBeenCalledWith('1', path.join(stagingDir, 'book-a.md')); // full run, no keep option
      expect(state.outageSeen).toBe(true);
      expect(rowOf('2')).toEqual({ s: 'extraction_failed', m: OUTAGE_ERROR });
      expect(onWrote).not.toHaveBeenCalled(); // wrote: false skips reloadAndSync
    });

    it('a pool job\'s outage prevents every retry claim', async () => {
      const state: PhaseCState = { outageSeen: false };
      const onWrote = vi.fn();
      await runRenormJob({ id: '9', source_name: 'other', stagingFilePath: '/s/other.md', version: 1, categories: ['programs'] },
        { extractor: stub({ wrote: false, outage: true }) as any, state, onWrote });
      expect(state.outageSeen).toBe(true);
      expect(onWrote).not.toHaveBeenCalled();
      const ex = stub();
      await runOutageRetries([doc('1', 'book-a'), doc('2', 'book-b')], deps(ex, state));
      expect(ex.extract).not.toHaveBeenCalled();
      expect(rowOf('1').s).toBe('extraction_failed');
      expect(rowOf('2').s).toBe('extraction_failed');
    });

    it('successful retries run one at a time and each reloads the catalog; a busy name is skipped', async () => {
      const ex = stub({ wrote: true, outage: false });
      const state: PhaseCState = { outageSeen: false };
      const onWrote = vi.fn();
      await runOutageRetries([doc('1', 'book-a'), doc('2', 'book-b')], deps(ex, state, onWrote, d => d.source_name === 'book-a'));
      expect(ex.extract).toHaveBeenCalledTimes(1);
      expect(ex.extract).toHaveBeenCalledWith('2', path.join(stagingDir, 'book-b.md'));
      expect(onWrote).toHaveBeenCalledTimes(1);
      expect(rowOf('1').s).toBe('extraction_failed'); // busy: never claimed
    });
  });
});

// #464 Phase 3: Phase C pass 2 retries a book whose md changed and whose re-extraction hit an LLM outage (owed record in
// documents.gd_retry_md_hash / gd_retry_count), counting each claim, at most OUTAGE_RETRY_MAX_ATTEMPTS per md version.
// Real SQLite (in memory), real files under the per-file DATA_DIR (the extractor's own staging/expansions dirs).
describe('Phase C pass 2 md-change retry (#464)', () => {
  const H = 'c'.repeat(64);
  const expansionDir = path.resolve(getDataDir(), 'expansions');
  const stagingDir = path.join(expansionDir, 'staging');
  let raw: Database.Database;
  let seq = 0;
  let name = '';

  const add = (status: string, debt: { hash: string | null; count: number }, opts: { enabled?: number; message?: string | null } = {}) =>
    raw.prepare(`INSERT INTO documents (id, scope, source_name, game_data_status, enabled, error_message, gd_retry_md_hash, gd_retry_count)
      VALUES ('1', 'global', ?, ?, ?, ?, ?, ?)`).run(name, status, opts.enabled ?? 1,
      opts.message === undefined ? OUTAGE_KEPT_MESSAGE : opts.message, debt.hash, debt.count);
  const rowOf = () => raw.prepare(`SELECT game_data_status AS s, error_message AS m, gd_retry_md_hash AS h, gd_retry_count AS c
    FROM documents WHERE id = '1'`).get() as { s: string; m: string | null; h: string | null; c: number };
  // Fixture names are built in this test from the pid and a counter; no external input reaches these paths.
  const stagingFile = () => path.join(stagingDir, `${name}.md`); // nosemgrep: path-join-resolve-traversal
  const jsonFile = () => path.join(expansionDir, `${name}.json`); // nosemgrep: path-join-resolve-traversal
  const currentFile = (hash = 'd'.repeat(64)) => JSON.stringify({
    sourcebook: name, version: '1.0',
    weapons: [{ name: 'Kept Pistol', type: 'ranged', damage: '2d6', rof: 2, cost: 50, availability: 'everyday' }],
    extraction_metadata: {
      normalization_version: CURRENT, upgrade_version: CURRENT_UPGRADE, extracted_at: '2026-01-01T00:00:00.000Z',
      source_md_hash: hash,
      ...Object.fromEntries(CATALOG_CATEGORIES.map(c => [c, { status: 'success', count: c === 'weapons' ? 1 : 0 }])),
    },
  });
  const doc = (status = 'extraction_complete') => ({ id: '1', source_name: name, game_data_status: status });
  const dirs = () => ({ expansionDir, stagingDir });
  const retry = (status = 'extraction_complete') => claimForRenorm(raw, doc(status), dirs(), CURRENT, CURRENT_UPGRADE, { outageRetry: true });
  const owedJob = () => ({
    id: '1', source_name: name, stagingFilePath: stagingFile(), version: 0, categories: [...CATALOG_CATEGORIES], reason: 'md_change_retry',
  });

  beforeEach(() => {
    seq++;
    name = `mdretry-c-${process.pid}-${seq}`;
    raw = new Database(':memory:');
    raw.exec(`CREATE TABLE documents (id TEXT PRIMARY KEY, scope TEXT, source_name TEXT, game_data_status TEXT,
      enabled INTEGER NOT NULL DEFAULT 1, error_message TEXT, extraction_categories_done INTEGER, extraction_categories_total INTEGER,
      gd_retry_md_hash TEXT, gd_retry_count INTEGER NOT NULL DEFAULT 0)`);
    fs.mkdirSync(stagingDir, { recursive: true });
    fs.writeFileSync(stagingFile(), '# Book v1\nText.');
    fs.writeFileSync(jsonFile(), currentFile());
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    raw.close();
    for (const f of [stagingFile(), jsonFile(), `${jsonFile()}.disabled`]) fs.rmSync(f, { force: true });
  });

  it('2. a KEPT row owing a retry (H, 0): retry mode returns the all-categories job and counts 1; default mode null', async () => {
    add('extraction_complete', { hash: H, count: 0 });
    expect(await claimForRenorm(raw, doc(), dirs(), CURRENT, CURRENT_UPGRADE)).toBeNull();
    expect(rowOf()).toMatchObject({ s: 'extraction_complete', c: 0 });
    expect(await retry()).toEqual(owedJob());
    expect(rowOf()).toMatchObject({ s: 'extracting', h: H, c: 1 });
  });

  it('2b. an extraction_failed row with a usable file and an owed record gets the same owed job', async () => {
    add('extraction_failed', { hash: H, count: 2 });
    expect(await retry('extraction_failed')).toEqual(owedJob());
    expect(rowOf()).toMatchObject({ s: 'extracting', c: 3 });
  });

  it.each([
    ['count at the cap (3)', () => raw.prepare("UPDATE documents SET gd_retry_count = 3 WHERE id = '1'").run()],
    ['a disabled row', () => raw.prepare("UPDATE documents SET enabled = 0 WHERE id = '1'").run()],
    ['a .json.disabled present', () => fs.writeFileSync(`${jsonFile()}.disabled`, currentFile())],
    ['the staging file missing', () => fs.rmSync(stagingFile())],
    ['an unparseable JSON (no-file rule needs extraction_failed)', () => fs.writeFileSync(jsonFile(), '{')],
    ['an oversize JSON', () => fs.writeFileSync(jsonFile(), `{"pad":"${'x'.repeat(MAX_EXPANSION_FILE_BYTES)}"}`)],
  ] as const)('3. %s -> null, count unchanged, status restored', async (_l, arrange) => {
    add('extraction_complete', { hash: H, count: 0 });
    arrange();
    const before = rowOf().c;
    expect(await retry()).toBeNull();
    expect(rowOf()).toMatchObject({ s: 'extraction_complete', m: OUTAGE_KEPT_MESSAGE, c: before });
  });

  it('4. the record changed between candidate pick and claim (hash NULL, count over the cap) -> null, restored', async () => {
    add('extraction_complete', { hash: H, count: 0 });
    const picked = { ...doc(), gd_retry_md_hash: H, gd_retry_count: 0, enabled: 1 };
    expect(outageRetryCandidate(picked)).toBe(true);
    raw.prepare("UPDATE documents SET gd_retry_md_hash = NULL WHERE id = '1'").run();
    expect(await claimForRenorm(raw, picked, dirs(), CURRENT, CURRENT_UPGRADE, { outageRetry: true })).toBeNull();
    expect(rowOf()).toMatchObject({ s: 'extraction_complete', h: null, c: 0 });
    raw.prepare("UPDATE documents SET gd_retry_md_hash = ?, gd_retry_count = 7 WHERE id = '1'").run(H);
    expect(await claimForRenorm(raw, picked, dirs(), CURRENT, CURRENT_UPGRADE, { outageRetry: true })).toBeNull();
    expect(rowOf()).toMatchObject({ s: 'extraction_complete', c: 7 });
  });

  it('4b. the status left extracting during the claim\'s awaits -> the count UPDATE changes 0 rows -> null, count unchanged', async () => {
    add('extraction_complete', { hash: H, count: 0 });
    const realStat = fsp.stat.bind(fsp);
    vi.spyOn(fsp, 'stat').mockImplementation((async (p: Parameters<typeof fsp.stat>[0]) => {
      if (String(p) === stagingFile()) raw.prepare("UPDATE documents SET game_data_status = 'error' WHERE id = '1'").run(); // another writer
      return realStat(p);
    }) as typeof fsp.stat);
    expect(await retry()).toBeNull();
    expect(rowOf()).toMatchObject({ s: 'error', c: 0 });
  });

  describe('runOutageRetries with owed books', () => {
    const deps = (extractor: { extract: unknown }, state: PhaseCState, busy = () => false) =>
      ({ database: raw, dirs: dirs(), extractor: extractor as any, state, busy, onWrote: vi.fn() });

    it('5. an owed job calls extract(id, path, CATALOG_CATEGORIES, undefined, { keepSnapshotOnFailure: true }); its outage stops the pass', async () => {
      add('extraction_complete', { hash: H, count: 0 });
      const ex = { extract: vi.fn().mockResolvedValue({ wrote: false, outage: true }) };
      const state: PhaseCState = { outageSeen: false };
      const other = { id: '2', source_name: `${name}-b`, game_data_status: 'extraction_failed' };
      raw.prepare("INSERT INTO documents (id, scope, source_name, game_data_status) VALUES ('2', 'global', ?, 'extraction_failed')").run(other.source_name);
      await runOutageRetries([doc(), other], deps(ex, state));
      expect(ex.extract).toHaveBeenCalledTimes(1);
      expect(ex.extract).toHaveBeenCalledWith('1', stagingFile(), [...CATALOG_CATEGORIES], undefined, { keepSnapshotOnFailure: true });
      expect(state.outageSeen).toBe(true);
      expect((raw.prepare("SELECT game_data_status AS s FROM documents WHERE id = '2'").get() as { s: string }).s).toBe('extraction_failed');
    });

    it('8. a busy name is skipped: no claim, no count', async () => {
      add('extraction_complete', { hash: H, count: 0 });
      const ex = { extract: vi.fn() };
      await runOutageRetries([doc()], deps(ex, { outageSeen: false }, () => true));
      expect(ex.extract).not.toHaveBeenCalled();
      expect(rowOf()).toMatchObject({ s: 'extraction_complete', c: 0 });
    });

    it('6. (cap bypass) 3 boots with the md rewritten between them and a real extractor whose LLM rejects: count 1, 2, 3; the 4th claim is null', async () => {
      const mdHash = markdownFileHash('# Book v1\nText.');
      add('extraction_complete', { hash: mdHash, count: 0 });
      const llm = {
        complete: vi.fn().mockRejectedValue(new Error('CLI not logged in')),
        parseJSON: vi.fn().mockImplementation((t: string) => JSON.parse(t)),
      };
      const extractor = new GameDataExtractor({ getDatabase: () => raw } as any, llm as any);
      for (let boot = 1; boot <= 3; boot++) {
        const state: PhaseCState = { outageSeen: false };
        await runOutageRetries([doc()], deps(extractor, state));
        expect(state.outageSeen).toBe(true);
        expect(rowOf()).toEqual({ s: 'extraction_complete', m: OUTAGE_KEPT_MESSAGE, h: mdHash, c: boot });
        fs.writeFileSync(stagingFile(), `# Book v${boot + 1}\nText.`); // e.g. a #332 staging rewrite between boots
      }
      const spy = vi.spyOn(extractor, 'extract');
      expect(outageRetryCandidate({ ...doc(), enabled: 1, gd_retry_md_hash: rowOf().h, gd_retry_count: rowOf().c })).toBe(false);
      await runOutageRetries([doc()], deps(extractor, { outageSeen: false }));
      expect(spy).not.toHaveBeenCalled();
      expect(rowOf()).toMatchObject({ s: 'extraction_complete', c: 3 });
    });
  });

  it('7. retryOwed / outageRetryCandidate tables', () => {
    expect(OUTAGE_RETRY_MAX_ATTEMPTS).toBe(3);
    expect(retryOwed(H, 0)).toBe(true);
    expect(retryOwed(H, 2)).toBe(true);
    for (const c of [3, -1, 1.5, '1', NaN, null]) expect(retryOwed(H, c)).toBe(false);
    for (const h of ['c'.repeat(63), 'C'.repeat(64), 42, null]) expect(retryOwed(h, 0)).toBe(false);
    const base = { game_data_status: 'extraction_complete', enabled: 1, gd_retry_md_hash: H as unknown, gd_retry_count: 0 as unknown };
    expect(outageRetryCandidate({ ...base, game_data_status: 'extraction_failed', gd_retry_md_hash: null })).toBe(true);
    expect(outageRetryCandidate(base)).toBe(true);
    expect(outageRetryCandidate({ ...base, gd_retry_md_hash: null })).toBe(false);
    expect(outageRetryCandidate({ ...base, gd_retry_count: 3 })).toBe(false);
    expect(outageRetryCandidate({ ...base, enabled: 0 })).toBe(false);
    expect(outageRetryCandidate({ ...base, game_data_status: 'extraction_failed', enabled: 0 })).toBe(false);
  });
});

// #464 Phase 4 (item 2): Phase A's resume of a stranded 'staged' book reloads the catalog only when a file was written.
describe('resumeStagedExtraction (#464)', () => {
  it.each([
    ['wrote: false (outage)', { wrote: false, outage: true }, 0],
    ['wrote: true', { wrote: true, outage: false }, 1],
    ['undefined (stub)', undefined, 1],
  ] as const)('%s -> onWrote calls as expected; extract(id, stagingPath)', async (_l, outcome, calls) => {
    const extractor = { extract: vi.fn().mockResolvedValue(outcome) };
    const onWrote = vi.fn();
    await resumeStagedExtraction(extractor as any, 'id-1', '/staging/book.md', onWrote);
    expect(extractor.extract).toHaveBeenCalledWith('id-1', '/staging/book.md');
    expect(onWrote).toHaveBeenCalledTimes(calls);
  });
});

// #395 item 5: Phase B reads <name>.json through one fd (no symlink, no FIFO, bounded, decoded-size cap) and decides in a
// pure function. Temp files live under the per-file DATA_DIR.
describe('readStrandedExpansion (#395)', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(getDataDir(), 'stranded-read-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('a valid JSON file of cap + 1 bytes is oversize (never parsed)', async () => {
    const p = path.join(dir, 'big.json');
    const head = '{"a":"';
    fs.writeFileSync(p, head + 'x'.repeat(MAX_EXPANSION_FILE_BYTES + 1 - head.length - 2) + '"}');
    expect(fs.statSync(p).size).toBe(MAX_EXPANSION_FILE_BYTES + 1);
    expect(await readStrandedExpansion(p)).toEqual({ kind: 'oversize' });
  });

  it('invalid UTF-8 under the cap on disk that decodes over the cap is oversize', async () => {
    const p = path.join(dir, 'grow.json');
    const total = MAX_EXPANSION_FILE_BYTES - 10;
    const body = Buffer.alloc(total - 8, 0xff);
    fs.writeFileSync(p, Buffer.concat([Buffer.from('{"a":"'), body, Buffer.from('"}')]));
    expect(fs.statSync(p).size).toBe(total);
    expect(await readStrandedExpansion(p)).toEqual({ kind: 'oversize' });
  });

  it('a FIFO is unreadable and returns promptly (never blocks, never parsed)', async () => {
    const p = path.join(dir, 'fifo.json');
    execFileSync('mkfifo', [p]); // throws (test fails, never skips) when it cannot be created
    expect(fs.statSync(p).isFIFO()).toBe(true);
    expect(await readStrandedExpansion(p)).toEqual({ kind: 'unreadable' });
  });

  it('a symlink to a valid file is unreadable (O_NOFOLLOW)', async () => {
    const target = path.join(dir, 'real.json');
    fs.writeFileSync(target, '{"weapons":[]}');
    const link = path.join(dir, 'link.json');
    fs.symlinkSync(target, link);
    expect(await readStrandedExpansion(link)).toEqual({ kind: 'unreadable' });
  });

  it('a small valid file is parsed with its decoded byte count; missing is absent; bad JSON is unreadable', async () => {
    const p = path.join(dir, 'ok.json');
    const text = '{"name":"\u00e9","x":"é"}';
    fs.writeFileSync(p, text);
    expect(await readStrandedExpansion(p)).toEqual({ kind: 'parsed', value: { name: 'é', x: 'é' }, bytes: Buffer.byteLength(text, 'utf8') });
    expect(await readStrandedExpansion(path.join(dir, 'missing.json'))).toEqual({ kind: 'absent' });
    const bad = path.join(dir, 'bad.json');
    fs.writeFileSync(bad, '{bad');
    expect(await readStrandedExpansion(bad)).toEqual({ kind: 'unreadable' });
  });
});

describe('phaseBPlan (#395)', () => {
  const file = (statusOf: (c: string) => string) => {
    const meta: Record<string, unknown> = { extracted_at: '2026-01-01T00:00:00.000Z' };
    const f: Record<string, unknown> = {};
    for (const c of CATALOG_CATEGORIES) { meta[c] = { status: statusOf(c), count: 0 }; f[c] = []; }
    f.weapons = [{ name: 'Example Pistol [EXAMPLE]', cost: 10 }];
    (meta.weapons as Record<string, unknown>).count = 1;
    f.extraction_metadata = meta;
    return f;
  };

  it('oversize -> full run (unusable), even when every category would be done', () => {
    expect(phaseBPlan({ kind: 'oversize' })).toEqual({ action: 'full', why: 'unusable' });
  });

  it('absent and unreadable -> full run with that reason', () => {
    expect(phaseBPlan({ kind: 'absent' })).toEqual({ action: 'full', why: 'absent' });
    expect(phaseBPlan({ kind: 'unreadable' })).toEqual({ action: 'full', why: 'unreadable' });
  });

  it('parsed with every category done -> status correction', () => {
    expect(phaseBPlan({ kind: 'parsed', value: file(() => 'success'), bytes: 100 })).toEqual({ action: 'status', status: 'extraction_complete' });
  });

  it('parsed with pending categories -> targeted run over them', () => {
    const f = file(c => (c === 'gear' || c === 'lifepath' ? 'failed' : 'success'));
    expect(phaseBPlan({ kind: 'parsed', value: f, bytes: 100 })).toEqual({
      action: 'targeted', categories: ['gear', 'lifepath'],
      done: CATALOG_CATEGORIES.filter(c => c !== 'gear' && c !== 'lifepath'), pending: ['gear', 'lifepath'],
    });
  });

  it('parsed with pending categories but not snapshot-shaped -> full run (unusable)', () => {
    const f = file(c => (c === 'gear' ? 'failed' : 'success'));
    f.weapons = 'not-an-array';
    expect(phaseBPlan({ kind: 'parsed', value: f, bytes: 100 })).toEqual({ action: 'full', why: 'unusable' });
  });
});
