// #464 Phase 2: the extractor records the md the catalog came from (extraction_metadata.source_md_hash) and the
// md-change retry debt (documents.gd_retry_md_hash / gd_retry_count) in the outage end's single finally statement.
// Real extractor, real filesystem under the per-file temp DATA_DIR (never ./data), real in-memory SQLite documents table
// (the hand-built table of GameDataExtractor.outage.test.ts); only the LLM is mocked. Expected values come from the
// approved plan (.omc/02_plans/issue-464.md, A2/A4/A5) and its milestone amendments, never from running the code.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'fs/promises';
import path from 'path';
import { GameDataExtractor, VALID_CATEGORIES } from './GameDataExtractor.js';
import { getDataDir } from '../utils/dataDir.js';
import { markdownFileHash } from './markdown/MarkdownExtractor.js';
import { OUTAGE_ERROR, OUTAGE_KEPT_MESSAGE } from '../utils/expansionMetadata.js';

const ID = '12345678-1234-4234-8234-123456789012';
const EXPANSIONS = path.resolve(getDataDir(), 'expansions');
const STAGING = path.join(EXPANSIONS, 'staging');
const VALIDATION_PROMPT_START = 'You are a Cyberpunk Red rules accuracy reviewer';
// [EXAMPLE] invented rows
const WEAPON = { name: 'Kept Pistol', type: 'ranged', damage: '2d6', rof: 2, cost: 50, availability: 'everyday' };
const CYBERWARE = { name: 'Kept Chip', type: 'neuralware', humanity_loss: '0', cost: 100, description: 'Chip.', install: 'mall', availability: 'costly' };
const PROSE = '# Sourcebook\nContent here.';
const PROSE2 = '# Sourcebook\nOther content here.';
const H = 'a'.repeat(64);   // an owed md hash (not the staging md)
const H0 = 'b'.repeat(64);  // the kept file's recorded md hash (not the staging md)

let seq = 0;
let slug = '';
let stagingPath = '';
let outputPath = '';
let raw: Database.Database;

const categoryOf = (sys: string): string | null => /Extract only (\S+) items/.exec(sys)?.[1] ?? null;

/** documents row entering extract() in `status`, with a preset debt. */
function makeDb(status: 'staged' | 'extracting', debt: { hash: string | null; count: number } = { hash: null, count: 0 }) {
  raw = new Database(':memory:');
  raw.exec(`CREATE TABLE documents (id TEXT PRIMARY KEY, game_data_status TEXT, error_message TEXT,
    extraction_categories_done INTEGER, extraction_categories_total INTEGER,
    gd_retry_md_hash TEXT, gd_retry_count INTEGER NOT NULL DEFAULT 0)`);
  raw.prepare('INSERT INTO documents (id, game_data_status, gd_retry_md_hash, gd_retry_count) VALUES (?, ?, ?, ?)')
    .run(ID, status, debt.hash, debt.count);
  return { getDatabase: () => raw };
}
const debt = () => raw.prepare('SELECT gd_retry_md_hash AS hash, gd_retry_count AS count FROM documents WHERE id = ?').get(ID) as
  { hash: string | null; count: number };
const row = () => raw.prepare('SELECT game_data_status AS status, error_message AS message FROM documents WHERE id = ?').get(ID) as
  { status: string; message: string | null };

function makeLlm(answer: (category: string) => string | Promise<string>) {
  return {
    complete: vi.fn().mockImplementation(async (sys: string) => {
      if (sys.startsWith(VALIDATION_PROMPT_START)) return { text: 'NO_ISSUES', provider: 'cli' };
      return { text: await answer(categoryOf(sys) ?? '?'), provider: 'cli' };
    }),
    parseJSON: vi.fn().mockImplementation((text: string) => JSON.parse(text)),
  };
}
const reject = (): never => { throw new Error('CLI not logged in'); };
const answerWeapons = (c: string) => (c === 'weapons' ? JSON.stringify([WEAPON]) : '[]');

/** A previous expansion file with items; `hash` undefined = a legacy file without source_md_hash. */
function previousFile(hash?: string) {
  const meta: Record<string, unknown> = Object.fromEntries(VALID_CATEGORIES.map(c =>
    [c, { status: 'success', count: c === 'weapons' || c === 'cyberware' ? 1 : 0 }]));
  meta.extracted_at = '2026-01-01T00:00:00.000Z';
  meta.normalization_version = 2;
  if (hash !== undefined) meta.source_md_hash = hash;
  const file: Record<string, unknown> = { sourcebook: slug, version: '1.0', extraction_metadata: meta };
  for (const c of VALID_CATEGORIES) file[c] = c === 'weapons' ? [WEAPON] : c === 'cyberware' ? [CYBERWARE] : [];
  return file;
}
const writePrevious = async (hash?: string): Promise<string> => {
  const json = JSON.stringify(previousFile(hash));
  await fs.writeFile(outputPath, json, 'utf-8');
  return json;
};
const writtenMeta = async () => JSON.parse(await fs.readFile(outputPath, 'utf-8')).extraction_metadata as Record<string, unknown>;

beforeEach(async () => {
  seq++;
  slug = `mdretry-test-${process.pid}-${seq}`;
  stagingPath = path.join(STAGING, `${slug}.md`); // nosemgrep: path-join-resolve-traversal -- slug is built in this test from the pid and a counter
  outputPath = path.join(EXPANSIONS, `${slug}.json`); // nosemgrep: path-join-resolve-traversal -- slug is built in this test from the pid and a counter
  await fs.mkdir(STAGING, { recursive: true });
  await fs.writeFile(stagingPath, PROSE, 'utf-8');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (raw?.open) raw.close();
  await fs.rm(stagingPath, { force: true });
  await fs.rm(outputPath, { force: true });
});

const MD = () => markdownFileHash(PROSE);

describe('#464 source_md_hash and the md-change retry debt', () => {
  it('1. a full successful run writes source_md_hash = markdownFileHash(staging) and clears a debt', async () => {
    const outcome = await new GameDataExtractor(makeDb('extracting', { hash: H, count: 2 }) as any, makeLlm(answerWeapons) as any)
      .extract(ID, stagingPath);
    expect(outcome).toEqual({ wrote: true, outage: false });
    expect((await writtenMeta()).source_md_hash).toBe(MD());
    expect(debt()).toEqual({ hash: null, count: 0 });
  });

  it('2. outage entering staged over a kept file whose hash differs: byte-identical, KEPT, debt (mdHash, 0)', async () => {
    const before = await writePrevious(H0);
    const outcome = await new GameDataExtractor(makeDb('staged') as any, makeLlm(reject) as any).extract(ID, stagingPath);
    expect(outcome).toEqual({ wrote: false, outage: true });
    expect(await fs.readFile(outputPath, 'utf-8')).toBe(before);
    expect(row()).toEqual({ status: 'extraction_complete', message: OUTAGE_KEPT_MESSAGE });
    expect(debt()).toEqual({ hash: MD(), count: 0 });
  });

  it('3. (regression guard, #415) outage entering extracting over a file of the same md: no debt', async () => {
    await writePrevious(MD());
    await new GameDataExtractor(makeDb('extracting') as any, makeLlm(reject) as any).extract(ID, stagingPath);
    expect(row()).toEqual({ status: 'extraction_complete', message: OUTAGE_KEPT_MESSAGE });
    expect(debt()).toEqual({ hash: null, count: 0 });
  });

  it.each([
    ['staged', { hash: MD(), count: 0 }],
    ['extracting', { hash: null, count: 0 }],
  ] as const)('4. legacy kept file (no hash), outage entering %s', async (status, expected) => {
    await writePrevious(undefined);
    await new GameDataExtractor(makeDb(status) as any, makeLlm(reject) as any).extract(ID, stagingPath);
    expect(debt()).toEqual(expected);
  });

  it('5. existing debt (H, 2), staged entry: the same md keeps the count; a new md replaces it and resets', async () => {
    await fs.writeFile(stagingPath, PROSE2, 'utf-8');
    const h = markdownFileHash(PROSE2);
    await writePrevious(H0);
    await new GameDataExtractor(makeDb('staged', { hash: h, count: 2 }) as any, makeLlm(reject) as any).extract(ID, stagingPath);
    expect(debt()).toEqual({ hash: h, count: 2 });
    raw.close();
    await new GameDataExtractor(makeDb('staged', { hash: H, count: 2 }) as any, makeLlm(reject) as any).extract(ID, stagingPath);
    expect(debt()).toEqual({ hash: h, count: 0 });
  });

  it('6. (cap bypass) a non-staged outage over a changed md never touches an existing debt; creates one only when none', async () => {
    await fs.writeFile(stagingPath, PROSE2, 'utf-8');
    await writePrevious(H0);
    await new GameDataExtractor(makeDb('extracting', { hash: H, count: 2 }) as any, makeLlm(reject) as any).extract(ID, stagingPath);
    expect(debt()).toEqual({ hash: H, count: 2 });
    raw.close();
    await new GameDataExtractor(makeDb('extracting') as any, makeLlm(reject) as any).extract(ID, stagingPath);
    expect(debt()).toEqual({ hash: markdownFileHash(PROSE2), count: 0 });
  });

  it('7a. a targeted run over a subset carries the snapshot hash (or none) and leaves the debt', async () => {
    await writePrevious(H0);
    await new GameDataExtractor(makeDb('extracting', { hash: H, count: 1 }) as any, makeLlm(answerWeapons) as any)
      .extract(ID, stagingPath, ['weapons', 'cyberware']);
    expect((await writtenMeta()).source_md_hash).toBe(H0);
    expect(debt()).toEqual({ hash: H, count: 1 });
    raw.close();
    await writePrevious(undefined);
    await new GameDataExtractor(makeDb('extracting', { hash: H, count: 1 }) as any, makeLlm(answerWeapons) as any)
      .extract(ID, stagingPath, ['weapons', 'cyberware']);
    expect(await writtenMeta()).not.toHaveProperty('source_md_hash');
    expect(debt()).toEqual({ hash: H, count: 1 });
  });

  it('7b. targeted all-categories keepSnapshotOnFailure run with one kept (failed) category, no outage: hash written, debt cleared', async () => {
    await writePrevious(H0);
    const outcome = await new GameDataExtractor(makeDb('extracting', { hash: H, count: 1 }) as any,
      makeLlm(c => (c === 'weapons' ? reject() : '[]')) as any)
      .extract(ID, stagingPath, [...VALID_CATEGORIES], undefined, { keepSnapshotOnFailure: true });
    expect(outcome).toEqual({ wrote: true, outage: false });
    const file = JSON.parse(await fs.readFile(outputPath, 'utf-8'));
    expect(file.weapons).toEqual([WEAPON]); // kept from the snapshot
    expect(file.extraction_metadata.source_md_hash).toBe(MD());
    expect(debt()).toEqual({ hash: null, count: 0 });
  });

  it('8. no previous file outage (OUTAGE_ERROR) and a thrown run leave the debt untouched', async () => {
    await new GameDataExtractor(makeDb('staged', { hash: H, count: 1 }) as any, makeLlm(reject) as any).extract(ID, stagingPath);
    expect(row()).toEqual({ status: 'extraction_failed', message: OUTAGE_ERROR });
    expect(debt()).toEqual({ hash: H, count: 1 });
    raw.close();
    await fs.writeFile(outputPath, '{ not json', 'utf-8');
    await expect(new GameDataExtractor(makeDb('staged', { hash: H, count: 1 }) as any, makeLlm(answerWeapons) as any)
      .extract(ID, stagingPath, ['weapons'])).rejects.toThrow();
    expect(row().status).toBe('error');
    expect(await fs.readFile(outputPath, 'utf-8')).toBe('{ not json');
    expect(debt()).toEqual({ hash: H, count: 1 });
  });

  it('9. a checkpoint written mid-run keeps the previous file hash, never the new md hash', async () => {
    await writePrevious(H0);
    let release!: () => void;
    const held = new Promise<void>(r => { release = r; });
    const run = new GameDataExtractor(makeDb('staged') as any,
      makeLlm(async c => { if (c === 'weapons') { await held; return JSON.stringify([WEAPON]); } return '[]'; }) as any)
      .extract(ID, stagingPath);
    let checkpoint: Record<string, unknown> | undefined;
    await vi.waitFor(async () => {
      const meta = await writtenMeta();
      expect(meta.extracted_at).not.toBe('2026-01-01T00:00:00.000Z');
      checkpoint = meta;
    }, { timeout: 5000 });
    expect(checkpoint!.source_md_hash).toBe(H0);
    release();
    await run;
    expect((await writtenMeta()).source_md_hash).toBe(MD());
  });

  it('amendment 7: a staged outage whose kept file already holds this md clears an existing debt', async () => {
    await writePrevious(MD());
    await new GameDataExtractor(makeDb('staged', { hash: H, count: 2 }) as any, makeLlm(reject) as any).extract(ID, stagingPath);
    expect(row()).toEqual({ status: 'extraction_complete', message: OUTAGE_KEPT_MESSAGE });
    expect(debt()).toEqual({ hash: null, count: 0 });
  });
});
