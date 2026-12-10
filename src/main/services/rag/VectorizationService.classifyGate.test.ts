// #340 (plan .omc/02_plans/resolved/issue-340.md): whole-document chunk classification spend controls: the off
// switch, the per-run call ceiling, the all-or-nothing per-day budget, NULL-only counting and the dedicated client.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// #436: the planner wrapped so a test can see it is not called when classification is off.
vi.mock('./classifyBatches.js', async (importOriginal) => {
  const m = await importOriginal<typeof import('./classifyBatches.js')>();
  return { ...m, planClassifyBatches: vi.fn(m.planClassifyBatches) };
});
import fs from 'fs';
import path from 'path';
import { VectorizationService } from './VectorizationService.js';
import { ChromaDBService } from './chromadb.js';
import { DatabaseService } from '../database/sqlite.js';
import { LLMClient, sanitizePrompt } from '../llm/LLMClient.js';
import type { TextChunk } from '../../../shared/types/rag.js';
import { planClassifyBatches } from './classifyBatches.js';
import {
  CLASSIFY_INVALID_LOG,
  classificationGate,
  classifyCaps,
  parseAssistCap,
  reserveClassifyCalls,
  utcDay,
} from '../recovery/llmAssist/budget.js';

const ENV_KEYS = [
  'LLM_ASSIST_MAX_ASKS_PER_DOC',
  'LLM_ASSIST_MAX_ASKS_PER_DAY',
  'LLM_CLASSIFY_MAX_CALLS_PER_IMPORT',
  'LLM_CLASSIFY_MAX_CALLS_PER_DAY',
] as const;
const saved: Record<string, string | undefined> = {};

const TEST_DB_DIR = path.join(process.env.DATA_DIR as string, 'classify-gate');
const CAMPAIGN = '00000000-0000-4000-8000-0000000003a0';
let db: DatabaseService;
let chroma: ChromaDBService;
let extraction: { complete: ReturnType<typeof vi.fn>; parseJSON: (t: string) => unknown };
let classify: { complete: ReturnType<typeof vi.fn>; parseJSON: (t: string) => unknown };
let service: VectorizationService;
let warn: ReturnType<typeof vi.spyOn>;

/** A mock CLI that classifies every item it is given as `rule`. */
function mockClient() {
  return {
    complete: vi.fn(async (_system: string, user: string) => {
      const items = JSON.parse(user) as Array<{ id: number }>;
      return { text: JSON.stringify({ results: items.map((i) => ({ id: i.id, content_type: 'rule', tags: [] })) }), provider: 'test', usage: {} };
    }),
    parseJSON: (text: string) => JSON.parse(text),
  };
}

function insertDoc(id: string): void {
  db.getDatabase().prepare(
    'INSERT INTO documents (id, campaign_id, filename, file_hash, uploaded_at, status, source_type) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(id, CAMPAIGN, `${id}.md`, `hash-${id}`, new Date().toISOString(), 'chunking', 'markdown');
}

function insertChunks(docId: string, n: number): TextChunk[] {
  const chunks: TextChunk[] = [];
  for (let i = 0; i < n; i++) {
    const id = `${docId}-c${i}`;
    db.getDatabase().prepare(
      'INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(id, docId, i, `invented text ${i}`, 1, 1, 3);
    chunks.push({ id, document_id: docId, chunk_index: i, content: `invented text ${i}`, page_start: 1, page_end: 1, token_count: 3 } as TextChunk);
  }
  return chunks;
}

const target = { scope: 'campaign' as const, campaignId: CAMPAIGN };
const nullCount = (docId: string): number =>
  (db.getDatabase().prepare('SELECT COUNT(*) AS n FROM text_chunks WHERE document_id = ? AND content_type IS NULL').get(docId) as { n: number }).n;
const budgetRow = (): number | undefined =>
  (db.getDatabase().prepare('SELECT calls FROM llm_classify_day_calls WHERE day = ?').get(utcDay(Date.now())) as { calls: number } | undefined)?.calls;
const status = (docId: string): string =>
  (db.getDatabase().prepare('SELECT status FROM documents WHERE id = ?').get(docId) as { status: string }).status;
const classifyWarns = (): string[] =>
  warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('chunk classification'));

beforeEach(() => {
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  fs.rmSync(TEST_DB_DIR, { recursive: true, force: true });
  fs.mkdirSync(TEST_DB_DIR, { recursive: true });
  db = new DatabaseService(path.join(TEST_DB_DIR, 'test.sqlite'));
  db.getDatabase().prepare(
    'INSERT INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(CAMPAIGN, 'Classify', new Date().toISOString(), 'gritty', 0.1, 0);
  chroma = {
    isHealthy: vi.fn().mockResolvedValue(true),
    addDocuments: vi.fn().mockResolvedValue(undefined),
    generateEmbeddings: vi.fn().mockResolvedValue([[0.1, 0.2, 0.3]]),
    deleteDocuments: vi.fn().mockResolvedValue(undefined),
    getOrCreateCollection: vi.fn().mockResolvedValue({}),
  } as unknown as ChromaDBService;
  extraction = mockClient();
  classify = mockClient();
  service = new VectorizationService(chroma, db, undefined, extraction as unknown as LLMClient, classify as unknown as LLMClient);
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  warn.mockRestore();
  db.close();
  fs.rmSync(TEST_DB_DIR, { recursive: true, force: true });
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

describe('classification spend controls (#340)', () => {
  it("parseAssistCap: 'abc' -> 0 with the assist log; classifyCaps: defaults 200/2000, '12', clamp 5000, 'x' -> 0 logged once, re-parsed on change", () => {
    expect(parseAssistCap('abc', 600)).toBe(0);
    expect(warn).toHaveBeenLastCalledWith('[llm-assist] invalid cap, assist disabled');
    expect(parseAssistCap('', 600)).toBe(600);
    expect(parseAssistCap('0', 600)).toBe(0);
    warn.mockClear();

    expect(classifyCaps()).toEqual({ perRun: 200, perDay: 2000 });
    process.env.LLM_CLASSIFY_MAX_CALLS_PER_IMPORT = '12';
    expect(classifyCaps().perRun).toBe(12);
    process.env.LLM_CLASSIFY_MAX_CALLS_PER_IMPORT = '999999';
    expect(classifyCaps().perRun).toBe(5000);
    process.env.LLM_CLASSIFY_MAX_CALLS_PER_IMPORT = 'x';
    expect(classifyCaps().perRun).toBe(0);
    expect(classifyCaps().perRun).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(CLASSIFY_INVALID_LOG);
    process.env.LLM_CLASSIFY_MAX_CALLS_PER_IMPORT = '7';
    expect(classifyCaps().perRun).toBe(7);
  });

  it('classificationGate: 46 calls ok; per-run 45 -> ceiling; either assist cap 0, per-run 0 or per-day 0 -> off', () => {
    expect(classificationGate(46)).toEqual({ ok: true });
    process.env.LLM_CLASSIFY_MAX_CALLS_PER_IMPORT = '45';
    expect(classificationGate(46)).toEqual({ ok: false, reason: 'ceiling' });
    delete process.env.LLM_CLASSIFY_MAX_CALLS_PER_IMPORT;
    for (const [k, v] of [['LLM_ASSIST_MAX_ASKS_PER_DAY', '0'], ['LLM_ASSIST_MAX_ASKS_PER_DOC', '0'], ['LLM_CLASSIFY_MAX_CALLS_PER_IMPORT', '0'], ['LLM_CLASSIFY_MAX_CALLS_PER_DAY', '0']]) {
      process.env[k] = v;
      expect(classificationGate(1), k).toEqual({ ok: false, reason: 'off' });
      delete process.env[k];
    }
  });

  it('reserveClassifyCalls: budget 10: 6 ok, 5 refused (row still 6), 4 ok (10); the next UTC day starts at 0', () => {
    process.env.LLM_CLASSIFY_MAX_CALLS_PER_DAY = '10';
    const raw = db.getDatabase();
    const now = Date.UTC(2026, 11, 7, 12);
    const row = (t: number) => (raw.prepare('SELECT calls FROM llm_classify_day_calls WHERE day = ?').get(utcDay(t)) as { calls: number } | undefined)?.calls;
    expect(reserveClassifyCalls(raw, 6, now)).toBe(true);
    expect(reserveClassifyCalls(raw, 5, now)).toBe(false);
    expect(row(now)).toBe(6);
    expect(reserveClassifyCalls(raw, 4, now)).toBe(true);
    expect(row(now)).toBe(10);
    const tomorrow = now + 24 * 3600 * 1000;
    expect(reserveClassifyCalls(raw, 10, tomorrow)).toBe(true);
    expect(row(tomorrow)).toBe(10);
  });

  it('migration: a v38 DB (no llm_classify_day_calls, no version 39) migrates to v40 on open', () => {
    const file = path.join(TEST_DB_DIR, 'v38.sqlite');
    const first = new DatabaseService(file);
    first.getDatabase().exec('DROP TABLE llm_classify_day_calls; DELETE FROM schema_version WHERE version >= 39;');
    expect((first.getDatabase().prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number }).v).toBe(38);
    first.close();
    const second = new DatabaseService(file);
    const raw = second.getDatabase();
    expect((raw.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number }).v).toBe(43);
    expect(raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'llm_classify_day_calls'").get()).toBeTruthy();
    second.close();
  });

  it('migration: a fresh DB is at v40 with llm_classify_day_calls', () => {
    const raw = db.getDatabase();
    expect((raw.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number }).v).toBe(43);
    expect(raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'llm_classify_day_calls'").get()).toBeTruthy();
  });

  it('vectorizeDocument with LLM_ASSIST_MAX_ASKS_PER_DAY=0: 0 classify calls, all chunks NULL, document ready', async () => {
    process.env.LLM_ASSIST_MAX_ASKS_PER_DAY = '0';
    insertDoc('d-off');
    const chunks = insertChunks('d-off', 10);
    await service.vectorizeDocument(target, 'd-off', chunks, 'd-off.md');
    expect(classify.complete).not.toHaveBeenCalled();
    expect(nullCount('d-off')).toBe(10);
    expect(status('d-off')).toBe('ready');
    expect(classifyWarns()).toEqual(['[VectorizationService] chunk classification off']);
  });

  it('60 chunks with per-run 1 (2 calls needed): 0 calls, one ceiling warning, budget untouched, ready (campaign target)', async () => {
    process.env.LLM_CLASSIFY_MAX_CALLS_PER_IMPORT = '1';
    insertDoc('d-ceil');
    const chunks = insertChunks('d-ceil', 60);
    await service.vectorizeDocument(target, 'd-ceil', chunks, 'd-ceil.md');
    expect(classify.complete).not.toHaveBeenCalled();
    expect(classifyWarns()).toEqual(['[VectorizationService] chunk classification skipped: over the per-run call ceiling']);
    expect(budgetRow()).toBeUndefined();
    expect(status('d-ceil')).toBe('ready');
  });

  it('60 chunks, defaults: the classify client gets 2 calls, the extraction client 0; budget row 2; all classified', async () => {
    insertDoc('d-ok');
    const chunks = insertChunks('d-ok', 60);
    await service.vectorizeDocument(target, 'd-ok', chunks, 'd-ok.md');
    expect(classify.complete).toHaveBeenCalledTimes(2);
    expect(extraction.complete).not.toHaveBeenCalled();
    expect(budgetRow()).toBe(2);
    expect(nullCount('d-ok')).toBe(0);
  });

  it('an empty chunk list: 0 calls, no budget row, no warning', async () => {
    insertDoc('d-empty');
    await service.vectorizeDocument(target, 'd-empty', [], 'd-empty.md');
    expect(classify.complete).not.toHaveBeenCalled();
    expect(budgetRow()).toBeUndefined();
    expect(classifyWarns()).toEqual([]);
  });

  it('repeat cost: 3 back-to-back runs over the same document cost only the first run (2 calls), budget row 2', async () => {
    insertDoc('d-rep');
    const chunks = insertChunks('d-rep', 60);
    for (let i = 0; i < 3; i++) await service.vectorizeDocument(target, 'd-rep', chunks, 'd-rep.md');
    expect(classify.complete).toHaveBeenCalledTimes(2);
    expect(budgetRow()).toBe(2);
  });

  it('NULL-only: 60 chunks with 55 already classified -> 1 call carrying only the 5 NULL chunks', async () => {
    insertDoc('d-part');
    const chunks = insertChunks('d-part', 60);
    const set = db.getDatabase().prepare("UPDATE text_chunks SET content_type = 'rule' WHERE id = ?");
    for (const c of chunks.slice(0, 55)) set.run(c.id);
    await service.vectorizeDocument(target, 'd-part', chunks, 'd-part.md');
    expect(classify.complete).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(classify.complete.mock.calls[0][1] as string) as Array<{ content: string }>;
    expect(sent.map((s) => s.content)).toEqual([55, 56, 57, 58, 59].map((i) => `invented text ${i}`));
  });

  it('over budget refused whole: per-day 3, two 60-chunk documents: first 2 calls; second 0 calls, all NULL, one budget warning, row 2', async () => {
    process.env.LLM_CLASSIFY_MAX_CALLS_PER_DAY = '3';
    insertDoc('d-b1');
    insertDoc('d-b2');
    await service.vectorizeDocument(target, 'd-b1', insertChunks('d-b1', 60), 'd-b1.md');
    await service.vectorizeDocument(target, 'd-b2', insertChunks('d-b2', 60), 'd-b2.md');
    expect(classify.complete).toHaveBeenCalledTimes(2);
    expect(nullCount('d-b2')).toBe(60);
    expect(classifyWarns()).toEqual(['[VectorizationService] chunk classification skipped: daily classification budget reached']);
    expect(budgetRow()).toBe(2);
    expect(status('d-b2')).toBe('ready');
  });
});

// #436 item 1 (plan .omc/02_plans/resolved/issue-436.md Phase 1, A1): items are bounded in serialized bytes, so 50
// worst-case items fit the 200 KiB client and whole-document call counts stay ceil(pending / 50).
describe('classification batch bytes (#436)', () => {
  it('50 chunks of 2000 C0 characters: exactly 1 batch under 200 KiB, budget row 1 == classify calls, all classified', async () => {
    const C0 = String.fromCharCode(1);
    insertDoc('d-c0');
    const chunks: TextChunk[] = [];
    for (let i = 0; i < 50; i++) {
      const id = `d-c0-c${i}`;
      const content = C0.repeat(2000);
      db.getDatabase().prepare(
        'INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(id, 'd-c0', i, content, 1, 1, 3);
      chunks.push({ id, document_id: 'd-c0', chunk_index: i, content, page_start: 1, page_end: 1, token_count: 3 } as TextChunk);
    }
    const inner = classify.complete.getMockImplementation()!;
    classify.complete.mockImplementation(async (system: string, user: string) => {
      sanitizePrompt(user, 200 * 1024); // the whole-document client's cap
      return inner(system, user);
    });
    await service.vectorizeDocument(target, 'd-c0', chunks, 'd-c0.md');
    expect(classify.complete).toHaveBeenCalledTimes(1);
    expect(Buffer.byteLength(classify.complete.mock.calls[0][1] as string)).toBeLessThanOrEqual(200 * 1024);
    expect(budgetRow()).toBe(1);
    expect(nullCount('d-c0')).toBe(0);
    expect(warn.mock.calls.some((c) => String(c[0]).includes('over prompt cap'))).toBe(false);
  });

  // Regression guard: the off switch logs the off line and never plans.
  it('off switch (LLM_CLASSIFY_MAX_CALLS_PER_DAY=0): the off line, no call, the planner not called', async () => {
    process.env.LLM_CLASSIFY_MAX_CALLS_PER_DAY = '0';
    vi.mocked(planClassifyBatches).mockClear();
    insertDoc('d-off2');
    const chunks = insertChunks('d-off2', 5);
    await service.vectorizeDocument(target, 'd-off2', chunks, 'd-off2.md');
    expect(classify.complete).not.toHaveBeenCalled();
    expect(classifyWarns()).toEqual(['[VectorizationService] chunk classification off']);
    expect(planClassifyBatches).not.toHaveBeenCalled();
    expect(nullCount('d-off2')).toBe(5);
  });

  // Regression guard (green before #436): 51 short chunks are 2 batches by item count.
  it('51 short chunks with per-run 1: 0 calls, one ceiling warning, budget untouched', async () => {
    process.env.LLM_CLASSIFY_MAX_CALLS_PER_IMPORT = '1';
    insertDoc('d-51');
    const chunks = insertChunks('d-51', 51);
    await service.vectorizeDocument(target, 'd-51', chunks, 'd-51.md');
    expect(classify.complete).not.toHaveBeenCalled();
    expect(classifyWarns()).toEqual(['[VectorizationService] chunk classification skipped: over the per-run call ceiling']);
    expect(budgetRow()).toBeUndefined();
  });
});
