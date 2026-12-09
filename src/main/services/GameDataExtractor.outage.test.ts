// #415: an extraction run in which the LLM gives no usable response writes no catalog file, never ends a fresh import
// extraction_complete and never opens the core gate. Real filesystem under the per-file temp DATA_DIR (never ./data)
// and a real in-memory SQLite documents table; only the LLM (and, where named, the vector search) is mocked.
// Expected values come from the approved plan (.omc/02_plans/resolved/issue-415.md) and its ralplan milestone, never
// from running the code.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import { GameDataExtractor, isLlmOutage, outageKeptStatus } from './GameDataExtractor.js';
import { GameDataService } from './GameDataService.js';
import { getDataDir } from '../utils/dataDir.js';
import { MAX_EXPANSION_FILE_BYTES } from '../../shared/data/expansionLimits.js';
import {
  GAME_DATA_ERROR_MESSAGE, OUTAGE_ERROR, OUTAGE_KEPT_MESSAGE, STAGING_MISSING_MESSAGE, SUSPICIOUS_REASON_LLM_FAILED,
  projectStatusMetadata,
} from '../utils/expansionMetadata.js';
import { IMPORT_BUSY_MESSAGE } from './sourcebooks/importPipeline.js';
import type { ExtractionMetadata } from '../../shared/types/rag.js';

const ID = '12345678-1234-4234-8234-123456789012';
const EXPANSIONS = path.resolve(getDataDir(), 'expansions');
const STAGING = path.join(EXPANSIONS, 'staging');

const WEAPON = { name: 'Kept Pistol', type: 'ranged', damage: '2d6', rof: 2, cost: 50, availability: 'everyday' };
const CYBERWARE = { name: 'Kept Chip', type: 'neuralware', humanity_loss: '0', cost: 100, description: 'Chip.', install: 'mall', availability: 'costly' };
const PROSE = '# Sourcebook\nContent here.';
// [EXAMPLE] invented armor table: parsed in code (table rows), with a description long enough to be validated.
const ARMOR_TABLE = [
  '## Page 1',
  '| Armor Type | Armor Description | Damage Stopping Power (SP) | Armor Penalty (Minimum 0) | Cost |',
  '|---|---|---|---|---|',
  '| Example Weave | Example woven body armor | 11 | 0 | 100eb (Premium) |',
].join('\n');
// [EXAMPLE] invented gear table: its description column is a validated field (VALIDATION_FIELDS gear).
const GEAR_TABLE = [
  '| Name | Description &Data | Cost |',
  '|---|---|---|',
  '| Example Agent | Example personal assistant that schedules calls | 100eb (Premium) |',
].join('\n');
const VALIDATION_PROMPT_START = 'You are a Cyberpunk Red rules accuracy reviewer';

let seq = 0;
let slug = '';
let stagingPath = '';
let outputPath = '';
let raw: Database.Database;

const categoryOf = (sys: string): string | null => /Extract only (\S+) items/.exec(sys)?.[1] ?? null;

function makeDb(errorMessage: string | null = null) {
  raw = new Database(':memory:');
  raw.exec(`CREATE TABLE documents (id TEXT PRIMARY KEY, game_data_status TEXT, error_message TEXT,
    extraction_categories_done INTEGER, extraction_categories_total INTEGER,
    gd_retry_md_hash TEXT, gd_retry_count INTEGER NOT NULL DEFAULT 0)`);
  raw.prepare("INSERT INTO documents (id, game_data_status, error_message) VALUES (?, 'staged', ?)").run(ID, errorMessage);
  return { getDatabase: () => raw };
}
const row = () => raw.prepare('SELECT game_data_status AS status, error_message AS message FROM documents WHERE id = ?').get(ID) as
  { status: string; message: string | null };

/** `answer(category)` returns the text (or a promise of it), or throws to simulate complete() rejecting. */
function makeLlm(answer: (category: string) => string | Promise<string>) {
  const calls = { extraction: 0, validation: 0 };
  const llm = {
    complete: vi.fn().mockImplementation(async (sys: string) => {
      if (sys.startsWith(VALIDATION_PROMPT_START)) {
        calls.validation++;
        return { text: 'NO_ISSUES', provider: 'cli' };
      }
      calls.extraction++;
      return { text: await answer(categoryOf(sys) ?? '?'), provider: 'cli' };
    }),
    parseJSON: vi.fn().mockImplementation((text: string) => JSON.parse(text)),
  };
  return { llm, calls };
}
const reject = (): never => { throw new Error('CLI not logged in'); };

/** A vector search answering one sourcebook PDF chunk above VALIDATION_MIN_SCORE, so validation would really ask. */
function pdfVectorService() {
  return {
    search: vi.fn().mockResolvedValue([{
      chunk_id: 'c0', content: 'Example woven body armor that stops most small arms fire.', score: 0.9,
      metadata: { filename: 'example-book.pdf', document_id: '', chunk_index: 0, page_start: 1, page_end: 1 },
    }]),
  };
}

const exists = (p: string) => fs.access(p).then(() => true, () => false);

function previousFile(extra: Record<string, unknown> = {}) {
  return {
    sourcebook: slug,
    version: '1.0',
    extraction_metadata: {
      weapons: { status: 'success', count: 1 },
      cyberware: { status: 'success', count: 1 },
      gear: { status: 'success', count: 0 },
      armor: { status: 'success', count: 0 },
      fashion: { status: 'success', count: 0 },
      programs: { status: 'success', count: 0 },
      vehicles: { status: 'success', count: 0 },
      skills: { status: 'success', count: 0 },
      'critical-injuries': { status: 'success', count: 0 },
      ammunition: { status: 'success', count: 0 },
      'weapon-attachments': { status: 'success', count: 0 },
      lifepath: { status: 'success', count: 0 },
      extracted_at: '2026-01-01T00:00:00.000Z',
      normalization_version: 2,
    },
    weapons: [WEAPON], cyberware: [CYBERWARE], gear: [], armor: [], fashion: [], programs: [], vehicles: [],
    skills: [], 'critical-injuries': [], ammunition: [], 'weapon-attachments': [], lifepath: [],
    ...extra,
  };
}

function setSlug(name: string) {
  slug = name;
  stagingPath = path.join(STAGING, `${slug}.md`); // nosemgrep: path-join-resolve-traversal -- slug is built in this test from the pid and a counter
  outputPath = path.join(EXPANSIONS, `${slug}.json`); // nosemgrep: path-join-resolve-traversal -- slug is built in this test from the pid and a counter
}

beforeEach(async () => {
  seq++;
  setSlug(`outage-test-${process.pid}-${seq}`);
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

describe('LLM outage during extraction (#415)', () => {
  it('fresh import, every complete() rejects: no file, extraction_failed + OUTAGE_ERROR, 1-4 calls, 0 validation calls', async () => {
    await fs.writeFile(stagingPath, `${ARMOR_TABLE}\n\n${GEAR_TABLE}`, 'utf-8');
    const { llm, calls } = makeLlm(() => reject());
    const outcome = await new GameDataExtractor(makeDb() as any, llm as any, pdfVectorService() as any).extract(ID, stagingPath);

    expect(outcome).toEqual({ wrote: false, outage: true });
    expect(await exists(outputPath)).toBe(false);
    expect(row()).toEqual({ status: 'extraction_failed', message: OUTAGE_ERROR });
    expect(calls.extraction).toBeGreaterThanOrEqual(1);
    expect(calls.extraction).toBeLessThanOrEqual(4);
    expect(calls.validation).toBe(0);
  });

  it('control: the same book with answering calls does run validation (the 0 above is not vacuous)', async () => {
    await fs.writeFile(stagingPath, `${ARMOR_TABLE}\n\n${GEAR_TABLE}`, 'utf-8');
    const { llm, calls } = makeLlm(() => '[]');
    const outcome = await new GameDataExtractor(makeDb() as any, llm as any, pdfVectorService() as any).extract(ID, stagingPath);

    expect(outcome).toEqual({ wrote: true, outage: false });
    expect(calls.validation).toBeGreaterThan(0);
  });

  it('B1: a late answer after the breaker skipped chunks is still an outage; no checkpoint is ever written', async () => {
    let release!: () => void;
    const held = new Promise<void>(r => { release = r; });
    let n = 0;
    const { llm, calls } = makeLlm(async () => {
      n++;
      if (n === 2) { await held; return JSON.stringify([CYBERWARE]); } // the 2nd call (cyberware) answers late
      return reject();
    });
    const warn = vi.mocked(console.warn);
    const run = new GameDataExtractor(makeDb() as any, llm as any).extract(ID, stagingPath);
    await vi.waitFor(() => expect(warn.mock.calls.some(c => String(c[0]).startsWith('[GameDataExtractor] No LLM response after'))).toBe(true), { timeout: 5000 });
    release();
    const outcome = await run;

    expect(outcome).toEqual({ wrote: false, outage: true });
    expect(calls.extraction).toBe(4); // 3 rejected + the late one; every later chunk was skipped
    expect(await exists(outputPath)).toBe(false);
    const line = warn.mock.calls.find(c => String(c[0]).startsWith('[GameDataExtractor] LLM unavailable'))!;
    // args: sourceName, attempted, responded, rejected, skipped
    expect(line.slice(2)).toEqual([4, 1, 3, expect.any(Number)]);
    expect(line[5] as number).toBeGreaterThan(0);
    expect(row()).toEqual({ status: 'extraction_failed', message: OUTAGE_ERROR });
  });

  it('empty-text answers on every call are an outage', async () => {
    const { llm, calls } = makeLlm(() => '');
    const outcome = await new GameDataExtractor(makeDb() as any, llm as any).extract(ID, stagingPath);
    expect(outcome).toEqual({ wrote: false, outage: true });
    expect(calls.extraction).toBeLessThanOrEqual(4);
    expect(await exists(outputPath)).toBe(false);
    expect(row()).toEqual({ status: 'extraction_failed', message: OUTAGE_ERROR });
  });

  describe('previous file', () => {
    const runOver = async (file: unknown, targets?: string[], keep?: boolean) => {
      const before = JSON.stringify(file);
      await fs.writeFile(outputPath, before, 'utf-8');
      const { llm } = makeLlm(() => reject());
      const outcome = await new GameDataExtractor(makeDb() as any, llm as any)
        .extract(ID, stagingPath, targets as any, undefined, keep ? { keepSnapshotOnFailure: true } : undefined);
      expect(outcome).toEqual({ wrote: false, outage: true });
      expect(await fs.readFile(outputPath, 'utf-8')).toBe(before); // byte-identical
      return row();
    };

    it.each([
      ['full run', undefined, false],
      ['targeted run', ['weapons', 'cyberware'], false],
      ['targeted run with keepSnapshotOnFailure', ['weapons', 'cyberware'], true],
    ] as const)('with items, %s: file byte-identical, extraction_complete + OUTAGE_KEPT_MESSAGE', async (_l, targets, keep) => {
      expect(await runOver(previousFile(), targets ? [...targets] : undefined, keep))
        .toEqual({ status: 'extraction_complete', message: OUTAGE_KEPT_MESSAGE });
    });

    it('with no items: byte-identical, extraction_failed + OUTAGE_KEPT_MESSAGE', async () => {
      expect(await runOver(previousFile({ weapons: [], cyberware: [] })))
        .toEqual({ status: 'extraction_failed', message: OUTAGE_KEPT_MESSAGE });
    });

    it('with items but a failed category: byte-identical, extraction_failed + OUTAGE_KEPT_MESSAGE', async () => {
      const file = previousFile();
      (file.extraction_metadata as Record<string, unknown>).programs = { status: 'failed', count: 0, error: 'Category extraction failed' };
      expect(await runOver(file)).toEqual({ status: 'extraction_failed', message: OUTAGE_KEPT_MESSAGE });
    });

    it('with items and a suspicious category (a working book): stays extraction_complete + OUTAGE_KEPT_MESSAGE', async () => {
      const file = previousFile();
      (file.extraction_metadata as Record<string, unknown>).gear = { status: 'suspicious', count: 0, suspicious_reason: 'x' };
      expect(await runOver(file)).toEqual({ status: 'extraction_complete', message: OUTAGE_KEPT_MESSAGE });
    });

    it('oversized (unreadable as a snapshot): untouched, extraction_failed + OUTAGE_ERROR', async () => {
      const big = JSON.stringify({ ...previousFile(), padding: 'x'.repeat(MAX_EXPANSION_FILE_BYTES) });
      await fs.writeFile(outputPath, big, 'utf-8');
      const { llm } = makeLlm(() => reject());
      await new GameDataExtractor(makeDb() as any, llm as any).extract(ID, stagingPath);
      expect(fsSync.statSync(outputPath).size).toBe(Buffer.byteLength(big));
      expect(await fs.readFile(outputPath, 'utf-8')).toBe(big);
      expect(row()).toEqual({ status: 'extraction_failed', message: OUTAGE_ERROR });
    });
  });

  describe('error_message is touched only when it holds a game-data owned text', () => {
    it.each([GAME_DATA_ERROR_MESSAGE, STAGING_MISSING_MESSAGE, OUTAGE_KEPT_MESSAGE])('an outage replaces %j', async (old) => {
      const { llm } = makeLlm(() => reject());
      await new GameDataExtractor(makeDb(old) as any, llm as any).extract(ID, stagingPath);
      expect(row()).toEqual({ status: 'extraction_failed', message: OUTAGE_ERROR });
    });

    it.each([OUTAGE_ERROR, OUTAGE_KEPT_MESSAGE, GAME_DATA_ERROR_MESSAGE])('a later successful run clears %j', async (old) => {
      const { llm } = makeLlm(c => (c === 'weapons' ? JSON.stringify([WEAPON]) : '[]'));
      await new GameDataExtractor(makeDb(old) as any, llm as any).extract(ID, stagingPath);
      expect(row()).toEqual({ status: 'extraction_complete', message: null });
    });

    it('IMPORT_BUSY_MESSAGE is never overwritten (outage end) or cleared (success end)', async () => {
      const outage = makeLlm(() => reject());
      await new GameDataExtractor(makeDb(IMPORT_BUSY_MESSAGE) as any, outage.llm as any).extract(ID, stagingPath);
      expect(row()).toEqual({ status: 'extraction_failed', message: IMPORT_BUSY_MESSAGE });
      raw.close();

      const ok = makeLlm(c => (c === 'weapons' ? JSON.stringify([WEAPON]) : '[]'));
      await new GameDataExtractor(makeDb(IMPORT_BUSY_MESSAGE) as any, ok.llm as any).extract(ID, stagingPath);
      expect(row()).toEqual({ status: 'extraction_complete', message: IMPORT_BUSY_MESSAGE });
    });
  });

  it('a chunk-less run (targeted fashion with a complete price table) is not an outage and writes the file', async () => {
    const head = '|  | Bottoms | Top | Jacket | Footwear | Jewelry | Mirrorshades | Glasses | Contact Lenses | Hats |';
    const cells = ' 50eb (Costly) | 20eb (Everyday) | 50eb (Costly) | 20eb (Everyday) | 50eb (Costly) | 20eb (Everyday) | 20eb (Everyday) | 10eb (Cheap) | 10eb (Cheap) |';
    await fs.writeFile(stagingPath, ['## Fashion', '', head, '|---|---|---|---|---|---|---|---|---|---|',
      '| Gang Colors |  |  |  |  |  |  |  |  |  |', `| Dangerous Violent Rebellious |${cells}`].join('\n'), 'utf-8');
    const { llm, calls } = makeLlm(() => reject());
    const outcome = await new GameDataExtractor(makeDb() as any, llm as any).extract(ID, stagingPath, ['fashion']);

    expect(calls.extraction).toBe(0);
    expect(outcome).toEqual({ wrote: true, outage: false });
    expect(JSON.parse(await fs.readFile(outputPath, 'utf-8')).fashion).toHaveLength(9);
  });

  it('one category loses every LLM chunk but has table rows: suspicious with SUSPICIOUS_REASON_LLM_FAILED, no error', async () => {
    await fs.writeFile(stagingPath, `${ARMOR_TABLE}\n\nWidget Cost: 10eb`, 'utf-8');
    const { llm } = makeLlm(c => (c === 'armor' ? reject() : c === 'weapons' ? JSON.stringify([WEAPON]) : '[]'));
    const outcome = await new GameDataExtractor(makeDb() as any, llm as any).extract(ID, stagingPath);

    expect(outcome).toEqual({ wrote: true, outage: false });
    const meta = JSON.parse(await fs.readFile(outputPath, 'utf-8')).extraction_metadata;
    expect(meta.armor).toMatchObject({ status: 'suspicious', suspicious_reason: SUSPICIOUS_REASON_LLM_FAILED, auto_retried: true });
    expect(meta.armor.count).toBeGreaterThan(0);
    expect(meta.armor).not.toHaveProperty('error');
    expect(row()).toEqual({ status: 'extraction_complete', message: null });
  });

  it('projectStatusMetadata keeps the new reason', () => {
    const out = projectStatusMetadata({
      armor: { status: 'suspicious', count: 1, suspicious_reason: SUSPICIOUS_REASON_LLM_FAILED },
    } as unknown as ExtractionMetadata) as unknown as Record<string, Record<string, unknown>>;
    expect(out.armor.suspicious_reason).toBe(SUSPICIOUS_REASON_LLM_FAILED);
  });

  it('core status after a fresh-import outage is never loaded (not_imported)', async () => {
    await fs.rm(stagingPath, { force: true });
    setSlug('cyberpunk-red');
    await fs.writeFile(stagingPath, ARMOR_TABLE, 'utf-8');
    const { llm } = makeLlm(() => reject());
    await new GameDataExtractor(makeDb() as any, llm as any).extract(ID, stagingPath);

    expect(await exists(outputPath)).toBe(false);
    const svc = new GameDataService(undefined, { expansionsDir: EXPANSIONS });
    svc.reloadGameData();
    expect(svc.getCoreStatus()).toBe('not_imported');
  });

  it('isLlmOutage: no response, or skipped chunks; a chunk-less run never is', () => {
    expect(isLlmOutage({ attempted: 0, responded: 0, skipped: 0 })).toBe(false);
    expect(isLlmOutage({ attempted: 3, responded: 0, skipped: 0 })).toBe(true);
    expect(isLlmOutage({ attempted: 4, responded: 1, skipped: 2 })).toBe(true);
    expect(isLlmOutage({ attempted: 4, responded: 1, skipped: 0 })).toBe(false);
  });

  it('outageKeptStatus: a missing entry (except lifepath) is partial; no metadata object is a legacy, clean file', () => {
    const items = { weapons: Object.freeze([WEAPON]) };
    const allSuccess = Object.fromEntries(['weapons', 'cyberware', 'gear', 'armor', 'fashion', 'programs', 'vehicles', 'skills',
      'critical-injuries', 'ammunition', 'weapon-attachments'].map(c => [c, { status: 'success', count: c === 'weapons' ? 1 : 0 }]));
    expect(outageKeptStatus({ items, metadata: allSuccess as any, hasMetadata: true })).toBe('extraction_complete');
    const { programs: _p, ...missingPrograms } = allSuccess;
    expect(outageKeptStatus({ items, metadata: missingPrograms as any, hasMetadata: true })).toBe('extraction_failed');
    expect(outageKeptStatus({ items, metadata: {}, hasMetadata: false })).toBe('extraction_complete');
  });
});
