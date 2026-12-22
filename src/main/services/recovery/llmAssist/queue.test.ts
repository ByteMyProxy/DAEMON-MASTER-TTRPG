// #332 Phase 4: queue, spend control, lifecycle, Phase L (plan .omc/02_plans/resolved/issue-332.md, iteration 5;
// milestone REQUIRED items 1 and 3). Expected values come from the plan's success criteria. The LLM is mocked at the
// LLMClient seam (duck-typed `{ complete, parseJSON }`); no live calls. Real SQLite in a temp dir, a real
// VectorizationService over a mock Chroma client, fake timers for every timer the queue owns.
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';

// F1: every applicable-answer query must call the one builder; wrap it so the calls are visible.
vi.mock('./eligibility.js', async (importOriginal) => {
  const m = await importOriginal<typeof import('./eligibility.js')>();
  return { ...m, applicableAnswerWhere: vi.fn(m.applicableAnswerWhere) };
});
vi.mock('./replace.js', async (importOriginal) => {
  const m = await importOriginal<typeof import('./replace.js')>();
  return { ...m, applyAcceptedAnswers: vi.fn(m.applyAcceptedAnswers) };
});
vi.mock('./journal.js', async (importOriginal) => {
  const m = await importOriginal<typeof import('./journal.js')>();
  return { ...m, replayPatchJournal: vi.fn(m.replayPatchJournal), patchRepairSet: vi.fn(m.patchRepairSet) };
});
vi.mock('./cache.js', async (importOriginal) => {
  const m = await importOriginal<typeof import('./cache.js')>();
  return { ...m, backfillContentHashes: vi.fn(m.backfillContentHashes), sweepOrphanAnswers: vi.fn(m.sweepOrphanAnswers) };
});
vi.mock('../../sourcebooks/startupRecovery.js', async (importOriginal) => {
  const m = await importOriginal<typeof import('../../sourcebooks/startupRecovery.js')>();
  return { ...m, runForceRebuilds: vi.fn(m.runForceRebuilds) };
});
vi.mock('../../sourcebooks/editionSwap.js', async (importOriginal) => {
  const m = await importOriginal<typeof import('../../sourcebooks/editionSwap.js')>();
  return { ...m, runSwap: vi.fn(m.runSwap) };
});
vi.mock('../../maps/mapPass.js', async (importOriginal) => {
  const m = await importOriginal<typeof import('../../maps/mapPass.js')>();
  return { ...m, scheduleMapPass: vi.fn(async () => undefined) };
});
vi.mock('./budget.js', async (importOriginal) => {
  const m = await importOriginal<typeof import('./budget.js')>();
  return { ...m, takeDayAsk: vi.fn(m.takeDayAsk) };
});
vi.mock('./queue.js', async (importOriginal) => {
  const m = await importOriginal<typeof import('./queue.js')>();
  return { ...m, configureRegionAssist: vi.fn(m.configureRegionAssist), scheduleRegionAssist: vi.fn(m.scheduleRegionAssist) };
});

import type { LLMClient } from '../../llm/LLMClient.js';
import { CLI_MODEL } from '../../llm/LLMClient.js';
import { _resetGmActivity, gmActivityBegin } from '../../llm/gmActivity.js';
import { DatabaseService } from '../../database/sqlite.js';
import { MarkdownExtractor, markdownFileHash } from '../../markdown/MarkdownExtractor.js';
import type { ChromaDBService } from '../../rag/chromadb.js';
import { VectorizationService } from '../../rag/VectorizationService.js';
import { makeRegionRowsWriter } from '../../sourcebooks/conversion.js';
import { runSwap, swapPaths, type SwapDirs } from '../../sourcebooks/editionSwap.js';
import { runSwapPath } from '../../sourcebooks/importPipeline.js';
import { runForceRebuilds, type StartupDeps } from '../../sourcebooks/startupRecovery.js';
import { beginDelete, beginIngest, endDelete, endIngest, isIngesting } from '../../../utils/extractionGuard.js';
import { indexingSlot } from '../../../utils/isolatedChild.js';
import { encodeRegion } from '../codec.js';
import { compose } from '../compose.js';
import { tableLines } from '../format.js';
import { picToken, type RegionRecord, type TextLine } from '../types.js';
import { DOCLING_FORMAT, RECOVERY_VERSION, SIDECAR_FORMAT, TEXTLAYER_FORMAT } from '../version.js';
import { backfillContentHashes, sweepOrphanAnswers } from './cache.js';
import { applicableAnswerWhere } from './eligibility.js';
import { hashFromEncoded, hashFromTextLines } from './hash.js';
import { patchRepairSet, replayPatchJournal } from './journal.js';
import { overlayRows } from './overlay.js';
import { PROBE_PROMPT, PROMPT_VERSION } from './prompt.js';
import { LLM_ASSIST_MAX_ATTEMPTS, LLM_ASSIST_PROBE_MAX_MS, LLM_ASSIST_PROBE_MS } from '../caps.js';
import { takeDayAsk } from './budget.js';
import { applyAcceptedAnswers, type ApplyResult, type ReplaceDeps } from './replace.js';
import {
  _pendingClassificationsForTests,
  _resetRegionAssistForTests,
  _whenRegionAssistIdleForTests,
  configureRegionAssist,
  regionAssistStatus,
  reopenCaptionAnswers,
  reopenOutageFailures,
  runPhaseL,
  scheduleRegionAssist,
} from './queue.js';

const FAKE = { toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] as const };
const NONCE = 'a1b2c3d4e5f60718';
const SHA = 'b'.repeat(64);
const NAME = 'book';
const DOC = '11111111-1111-4111-8111-111111111111';
const DOC_B = '22222222-2222-4222-8222-222222222222';
const DOC_C = '33333333-3333-4333-8333-333333333333';
const DOC_X = '44444444-4444-4444-8444-444444444444';
const DOC_E = '88888888-8888-4888-8888-888888888888';
const LABEL_P3 = '[Recovered table, PDF p.3, LLM-assisted, verified]';
const T = (v: number): number => Math.round(v * 10);
const rid = (name: string): string => createHash('sha256').update(name).digest('hex');
const noop = (): void => undefined;

let seq = 0;
function line(text: string, x: number, baseline: number): TextLine {
  const size = 10;
  const w = 0.5 * size;
  return {
    seq: seq++, dir: 0, hidden: 0,
    bbox: [T(x), T(baseline - 0.8 * size), T(x + Math.max(1, text.length) * w), T(baseline + 0.2 * size)],
    text,
    chars: [...text].map((c, i) => ({ c, x0: T(x + i * w), x1: T(x + (i + 1) * w), baseline: T(baseline), size: T(size), flags: 0 })),
  };
}
function regionRec(name: string, page: number, lines: TextLine[], ordinal = 0): RegionRecord {
  return { id: rid(name), page, ordinal, bbox: [T(40), T(80), T(580), T(760)], pageSize: [T(612), T(792)], placement: 'token', error: null, lines };
}

// Fixture F (plan Phase 1), shifted down by `dy` so every region has its own content hash.
function fLines(dy = 0): TextLine[] {
  return [line('Roll', 60, 110 + dy), line('Result', 110, 110 + dy), line('1-3', 60, 120 + dy), line('Gang fight', 110, 120 + dy),
    line('4-6', 60, 130 + dy), line('Corp raid', 110, 130 + dy)];
}
const F_TABLE = tableLines(['Roll', 'Result'], [['1-3', 'Gang fight'], ['4-6', 'Corp raid']]).join('\n');
const F_SWAPPED = tableLines(['Roll', 'Result'], [['1-3', 'Corp raid'], ['4-6', 'Gang fight']]).join('\n');
const answer = (markdown: string): string => JSON.stringify({ class: 'table', markdown });

// Region R of the real book (as in replace.test.ts): a two-column table of 25 rows, class `table`, `lines_low`.
const WORDS = ('alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec '
  + 'romeo sierra tango uniform victor whiskey xray yankee zulu amber basalt cobalt dune ember fjord granite harbor iris '
  + 'jade kelp lagoon marble nectar onyx pebble quartz reef slate tundra umber violet willow').split(' ');
function cellText(i: number): string {
  if (i === 0) return 'Gang roster alpha';
  return [0, 1, 2].map((j) => WORDS[(i * 3 + j) % WORDS.length] + (j === 0 ? String(i) : '')).join(' ');
}
const R_CELLS: string[][] = Array.from({ length: 25 }, (_, r) => [cellText(2 * r), cellText(2 * r + 1)]);
function rLines(): TextLine[] {
  const maxLen = Math.max(...R_CELLS.map((c) => c[0].length));
  return R_CELLS.flatMap((row, r) => [line(row[0], 60, 100 + r * 10), line(row[1], 60 + maxLen * 5 + 30, 100 + r * 10)]);
}
const R_TABLE = tableLines(R_CELLS[0], R_CELLS.slice(1)).join('\n');
const R2_TABLE = tableLines(['Dice', 'Event'], [['1-3', 'Street race'], ['4-6', 'Bar brawl']]).join('\n');
function r2Lines(): TextLine[] {
  return [line('Dice', 60, 110), line('Event', 110, 110), line('1-3', 60, 120), line('Street race', 110, 120),
    line('4-6', 60, 130), line('Bar brawl', 110, 130)];
}
const FILLER_A = 'The quick narrator walks along the neon boulevard while rain falls on chrome towers. '.repeat(17);
const FILLER_B = 'Somewhere below the overpass a courier counts the minutes until the market opens. '.repeat(17);

interface Env {
  root: string;
  dirs: SwapDirs;
  db: DatabaseService;
}
interface Book {
  md: string;
  r: RegionRecord;
  r2: RegionRecord | null;
}

const openDbs: DatabaseService[] = [];
const roots: string[] = [];

function makeEnv(): Env {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dm332-queue-'));
  roots.push(root);
  const dirs: SwapDirs = {
    cacheDir: path.join(root, 'sourcebook-md'), stagingDir: path.join(root, 'expansions', 'staging'),
    expansionsDir: path.join(root, 'expansions'), pdfDir: path.join(root, 'pdfs'),
  };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const db = new DatabaseService(path.join(root, 'db.sqlite'));
  openDbs.push(db);
  return { root, dirs, db };
}

const q = (e: Env) => e.db.getDatabase();

function insertDoc(e: Env, id: string, name: string, o: { sha?: string | null; fileHash?: string; gds?: string; uploadedAt?: string } = {}): void {
  q(e).prepare(
    `INSERT INTO documents (id, scope, source_name, filename, file_hash, file_size_bytes, uploaded_at, status, game_data_status, enabled, md_cache_path, pdf_source_hash)
     VALUES (?, 'global', ?, ?, ?, 1, ?, 'ready', ?, 1, ?, ?)`,
  ).run(id, name, `${name}.pdf`, o.fileHash ?? createHash('sha256').update(id).digest('hex'), o.uploadedAt ?? '2026-11-25T00:00:00.000Z',
    o.gds ?? 'extraction_complete', `${name}.md`, o.sha === undefined ? null : o.sha);
}

interface SynthRegion {
  key: string;
  cls: string;
  outcome: string;
  /** null -> `lines_json` NULL (a region over the row cap). */
  lines?: TextLine[] | null;
  ordinal?: number;
}

/** Region rows written directly: class and outcome chosen, hashes as the import writer computes them. */
function insertRegions(e: Env, docId: string, regions: SynthRegion[]): Record<string, string> {
  const ids: Record<string, string> = {};
  const ins = q(e).prepare(
    `INSERT INTO document_picture_regions (document_id, id, page, ordinal, bbox_json, class, outcome, placement, hidden_count, features_json,
       lines_json, recovery_version, content_hash, kept_hash) VALUES (?, ?, 3, ?, ?, ?, ?, 'token', 0, '{}', ?, ?, ?, ?)`,
  );
  regions.forEach((r, i) => {
    const rec = regionRec(`${docId}-${r.key}`, 3, r.lines === undefined ? fLines(i * 40) : (r.lines ?? fLines(i * 40)), r.ordinal ?? i);
    const enc = encodeRegion(rec);
    const json = r.lines === null ? null : JSON.stringify(enc.lines);
    const hash = r.lines === null ? null : hashFromEncoded(enc.lines);
    ins.run(docId, rec.id, rec.ordinal, JSON.stringify(enc.bbox), r.cls, r.outcome, json, RECOVERY_VERSION, hash, hash);
    ids[r.key] = rec.id;
  });
  return ids;
}

/** The plan's doc: 2 askable regions, 1 `table_high`, 1 `stat_block`, 1 `error`. */
const STANDARD: SynthRegion[] = [
  { key: 'a1', cls: 'table', outcome: 'lines_low' },
  { key: 'a2', cls: 'unknown', outcome: 'table_medium' },
  { key: 'high', cls: 'table', outcome: 'table_high' },
  { key: 'stat', cls: 'stat_block', outcome: 'lines_low' },
  { key: 'err', cls: 'table', outcome: 'error', lines: null },
];

function insertAnswerRow(e: Env, contentHash: string, markdown: string, o: { model?: string; pv?: number } = {}): void {
  q(e).prepare(
    "INSERT INTO region_llm_answers (content_hash, prompt_version, model, status, markdown, reason, created_at) VALUES (?, ?, ?, 'accepted', ?, NULL, '2026-11-25T00:00:00.000Z')",
  ).run(contentHash, o.pv ?? 1, o.model ?? 'm', markdown);
}

const contentHashOf = (e: Env, docId: string, regionId: string): string =>
  q(e).prepare('SELECT content_hash FROM document_picture_regions WHERE document_id = ? AND id = ?').pluck().get(docId, regionId) as string;
const answers = (e: Env) =>
  q(e).prepare('SELECT content_hash, status, reason, markdown FROM region_llm_answers ORDER BY created_at, content_hash').all() as Array<{
    content_hash: string; status: string; reason: string | null; markdown: string | null; }>;
const regionRow = (e: Env, docId: string, regionId: string) =>
  q(e).prepare('SELECT outcome, llm_note, class FROM document_picture_regions WHERE document_id = ? AND id = ?').get(docId, regionId) as {
    outcome: string; llm_note: string | null; class: string; };
const docAsks = (e: Env, docId: string): number | undefined =>
  q(e).prepare('SELECT asks FROM llm_assist_doc_asks WHERE document_id = ?').pluck().get(docId) as number | undefined;
const dayAsksTotal = (e: Env): number =>
  (q(e).prepare('SELECT COALESCE(SUM(asks), 0) FROM llm_assist_day_asks').pluck().get() as number);

/** A real book: compose output on disk, sidecar, staging, region rows, chunks (as replace.test.ts). */
function buildBook(e: Env, o: { r2?: boolean; lines?: TextLine[] } = {}): Book {
  const r = regionRec('R', 3, o.lines ?? rLines());
  const r2 = o.r2 ? regionRec('R2', 4, r2Lines()) : null;
  const regions = r2 ? [r, r2] : [r];
  const tok = (page: number): string[] => regions.filter((x) => x.page === page).flatMap((x) => [picToken(x.id), '']);
  const doclingMd = ['## Page 3', '', FILLER_A, '', ...tok(3), FILLER_B, '', '## Page 4', '', ...tok(4), 'End of the chapter.', ''].join('\n');
  const out = compose(doclingMd, { regions }, RECOVERY_VERSION, NONCE);
  const md = out.md;
  const p = swapPaths(e.dirs, NAME);
  fs.writeFileSync(p.md.final, md);
  fs.writeFileSync(p.staging.final, md);
  fs.writeFileSync(p.sidecar.final, JSON.stringify({
    format: SIDECAR_FORMAT, pdf_sha256: SHA, nonce: NONCE, recovery_version: RECOVERY_VERSION, docling_format: DOCLING_FORMAT,
    textlayer_format: TEXTLAYER_FORMAT, md_sha: markdownFileHash(md), counts: out.counts, hidden_counts: {}, page_box_mismatch_pages: 0,
    textlayer_status: 'ok', partial_reasons: [], compose: 'ok', suppressed_content_words: 0, phase_r_attempts: { version: RECOVERY_VERSION, count: 1 },
  }));
  insertDoc(e, DOC, NAME, { sha: SHA, fileHash: markdownFileHash(md) });
  makeRegionRowsWriter(e.db, regions.map((x) => encodeRegion(x)), out.regions, new Map())(DOC);
  return { md, r, r2 };
}

async function indexBook(e: Env, b: Book): Promise<void> {
  await new MarkdownExtractor(e.db).reindexFromMarkdown(DOC, b.md, { blockNonce: NONCE });
  q(e).prepare("UPDATE documents SET status = 'ready' WHERE id = ?").run(DOC);
}

async function realBook(e: Env, o: { r2?: boolean; answer?: boolean; lines?: TextLine[] } = {}): Promise<Book> {
  const b = buildBook(e, o);
  await indexBook(e, b);
  if (o.answer !== false) insertAnswerRow(e, hashFromTextLines(b.r.lines), R_TABLE);
  return b;
}

type Reply = string | Error;
/** A reply callback also receives the system and user prompts (#416: the probe is told apart by its system prompt). */
function llmMock(replies: Reply[] | ((n: number, system: string, user: string) => Reply | Promise<Reply>)) {
  let n = 0;
  const complete = vi.fn(async (s: string, u: string) => {
    const got = typeof replies === 'function' ? replies(n, s, u) : replies[Math.min(n, replies.length - 1)];
    n++;
    const r = got instanceof Promise ? await got : got;
    if (r instanceof Error) throw r;
    return { text: r, provider: 'claude-cli', model: CLI_MODEL } as unknown as Awaited<ReturnType<LLMClient['complete']>>;
  });
  return { complete, parseJSON: (t: string): unknown => JSON.parse(t) };
}

function chromaMock() {
  const state = { healthy: true };
  const chroma = {
    isHealthy: vi.fn(async () => state.healthy),
    generateEmbeddings: vi.fn(async (texts: string[]) => texts.map(() => [0.1, 0.2])),
    addDocuments: vi.fn(async (_c: string, _d: string[], _m: unknown[], _ids: string[]) => undefined),
    deleteDocuments: vi.fn(async (_c: string, _ids: string[]) => undefined),
  };
  return { chroma, state };
}

function setup(e: Env, llm: ReturnType<typeof llmMock>, o: { maxMdBytes?: number } = {}) {
  const { chroma, state } = chromaMock();
  // The classification CLI (A16) at the same seam: every call counted.
  const classifyLlm = { complete: vi.fn(async () => ({ text: JSON.stringify({ results: [] }) })), parseJSON: (t: string): unknown => JSON.parse(t) };
  const vs = new VectorizationService(chroma as unknown as ChromaDBService, e.db, undefined, classifyLlm as unknown as LLMClient);
  const replaceDeps: ReplaceDeps = { db: e.db, dirs: e.dirs, vectorService: vs, markdownExtractor: new MarkdownExtractor(e.db), log: noop, maxMdBytes: o.maxMdBytes };
  const startupDeps: StartupDeps = {
    db: e.db, dirs: e.dirs, pdfStore: { renameTmp: vi.fn(), refcount: () => 0 } as unknown as StartupDeps['pdfStore'],
    vectorService: {
      removeVectorsByDocumentId: vi.fn(async () => undefined), listDocumentIds: vi.fn(async () => []), vectorizeDocument: vi.fn(async () => undefined),
    } as unknown as StartupDeps['vectorService'],
    markdownExtractor: new MarkdownExtractor(e.db),
    waitForChromaDB: async () => true,
    converterFactory: async () => { throw new Error('no converter in tests'); },
    runSelfTest: async () => undefined,
    extract: async () => undefined,
    log: noop,
  };
  configureRegionAssist({ db: e.db, llm, replaceDeps, startupDeps, log: noop });
  return { chroma, state, classifyLlm, replaceDeps, startupDeps };
}

/** Lets every pending drain and detached promise settle (setImmediate is not faked). */
async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) {
    await _whenRegionAssistIdleForTests();
    await new Promise((r) => setImmediate(r));
  }
}
async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
}

const applySpy = vi.mocked(applyAcceptedAnswers);

beforeEach(() => {
  _resetRegionAssistForTests();
  _resetGmActivity();
  delete process.env.LLM_ASSIST_MAX_ASKS_PER_DAY;
  delete process.env.LLM_ASSIST_MAX_ASKS_PER_DOC;
  vi.clearAllMocks();
});
afterEach(() => {
  _resetRegionAssistForTests();
  endDelete(DOC, NAME); // a no-op unless a test left its DELETE claim
  for (const id of [DOC, DOC_X]) while (isIngesting(id)) endIngest(id);
  vi.useRealTimers();
  indexingSlot._reset();
  for (const db of openDbs.splice(0)) db.close();
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true });
  delete process.env.LLM_ASSIST_MAX_ASKS_PER_DAY;
  delete process.env.LLM_ASSIST_MAX_ASKS_PER_DOC;
});

describe('#332 Phase 4: queue, spend control, lifecycle, Phase L', () => {
  it('asks only eligible regions', async () => {
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    insertRegions(e, DOC, STANDARD);
    const llm = llmMock([answer(F_TABLE)]);
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(2);
    expect(answers(e).map((a) => a.status)).toEqual(['accepted', 'accepted']);
  });

  it('never asks a region twice', async () => {
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    insertRegions(e, DOC, STANDARD);
    const llm = llmMock([answer(F_TABLE)]);
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(2);
    await scheduleRegionAssist(DOC);
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(2);
  });

  it('is a no-op when not configured and before Phase L opens the gate', async () => {
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    insertRegions(e, DOC, STANDARD);
    const llm = llmMock([answer(F_TABLE)]);
    await scheduleRegionAssist(DOC); // not configured: resolves at once
    await runPhaseL();
    expect(regionAssistStatus()).toBe('idle');
    setup(e, llm);
    void scheduleRegionAssist(DOC); // configured, gate closed
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(0);
    await runPhaseL();
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(2);
  });

  it('pauses only for a claimed extraction (S3)', async () => {
    vi.useFakeTimers(FAKE);
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    insertRegions(e, DOC, STANDARD);
    insertDoc(e, DOC_X, 'other', { gds: 'extracting' });
    beginIngest(DOC_X, 'other');
    const llm = llmMock([answer(F_TABLE)]);
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(0);
    expect(regionAssistStatus()).toBe('paused');
    endIngest(DOC_X); // the row stays 'extracting' with no claim: stranded, never pauses
    await advance(600_000);
    expect(llm.complete).toHaveBeenCalledTimes(2);
    expect(regionAssistStatus()).toBe('idle');
  });

  it('never pauses for a stranded extracting row (S3)', async () => {
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    insertRegions(e, DOC, STANDARD);
    insertDoc(e, DOC_X, 'other', { gds: 'extracting' });
    const llm = llmMock([answer(F_TABLE)]);
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(2);
  });

  it('yields to GM chat (S1)', async () => {
    vi.useFakeTimers(FAKE);
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    insertRegions(e, DOC, STANDARD);
    const llm = llmMock([answer(F_TABLE)]);
    setup(e, llm);
    const end = gmActivityBegin();
    await runPhaseL();
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(0);
    expect(regionAssistStatus()).toBe('paused');
    await advance(30_000);
    end();
    await advance(119_000);
    expect(llm.complete).toHaveBeenCalledTimes(0);
    await advance(1_000);
    expect(llm.complete).toHaveBeenCalledTimes(2);
  });

  it('stops at the per-document cap (S1)', async () => {
    process.env.LLM_ASSIST_MAX_ASKS_PER_DOC = '1';
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    insertRegions(e, DOC, STANDARD);
    const llm = llmMock([answer(F_TABLE)]);
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(1);
    expect(regionAssistStatus()).toBe('budget');
    expect(docAsks(e, DOC)).toBe(1);

    _resetRegionAssistForTests();
    const llm2 = llmMock([answer(F_TABLE)]);
    setup(e, llm2);
    await runPhaseL();
    await scheduleRegionAssist(DOC);
    await settle();
    expect(llm2.complete).toHaveBeenCalledTimes(0);
    expect(docAsks(e, DOC)).toBe(1);
  });

  it('stops at the per-day cap until the next UTC day (S1)', async () => {
    process.env.LLM_ASSIST_MAX_ASKS_PER_DAY = '1';
    vi.useFakeTimers(FAKE);
    vi.setSystemTime(new Date('2026-11-27T23:00:00.000Z'));
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    insertRegions(e, DOC, STANDARD);
    const llm = llmMock([answer(F_TABLE)]);
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(1);
    expect(regionAssistStatus()).toBe('budget');
    await advance(3_600_000 - 1);
    expect(llm.complete).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(llm.complete).toHaveBeenCalledTimes(2);
    expect(q(e).prepare("SELECT asks FROM llm_assist_day_asks WHERE day = '2026-11-28'").pluck().get()).toBe(1);
  });

  it('never re-asks a region accepted under an older key (S1)', async () => {
    const e = makeEnv();
    insertDoc(e, DOC, NAME, { sha: 'c'.repeat(64) });
    const ids = insertRegions(e, DOC, STANDARD);
    const old = contentHashOf(e, DOC, ids.a1);
    // An older key: the current prompt version under another model.
    insertAnswerRow(e, old, F_TABLE, { model: 'claude-older' });
    const llm = llmMock([answer(F_TABLE)]);
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(1);
    expect(overlayRows(q(e), { pdfSha: 'c'.repeat(64) }).map((r) => r.regionId)).toContain(ids.a1);
  });

  it('drops the rest of a deleted or swapping doc (S2)', async () => {
    for (const lock of ['delete', 'swap'] as const) {
      _resetRegionAssistForTests();
      const e = makeEnv();
      insertDoc(e, DOC, NAME);
      insertRegions(e, DOC, STANDARD);
      const llm = llmMock((n) => {
        if (n === 0) {
          if (lock === 'delete') beginDelete(DOC, NAME);
          else {
            q(e).prepare("INSERT INTO swap_journal (name, old_id, new_id, new_pdf_sha, phase, updated_at) VALUES (?, ?, ?, ?, 'building', '2026-11-27T00:00:00.000Z')")
              .run(NAME, DOC, DOC_B, SHA);
          }
        }
        return answer(F_TABLE);
      });
      setup(e, llm);
      await runPhaseL();
      await settle();
      expect(llm.complete).toHaveBeenCalledTimes(1);
      expect(answers(e)).toHaveLength(0);
      // The one counter write is the first ask's own takeAsk, before the lock.
      expect(docAsks(e, DOC)).toBe(1);
      expect(dayAsksTotal(e)).toBe(1);
      if (lock === 'delete') endDelete(DOC, NAME);
    }
  });

  it('backs off on CLI throws and caches cli_error (S3)', async () => {
    vi.useFakeTimers(FAKE);
    const t0 = Date.parse('2026-11-27T10:00:00.000Z');
    vi.setSystemTime(t0);
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    const ids = insertRegions(e, DOC, STANDARD);
    const at: number[] = [];
    const llm = llmMock(() => {
      at.push(Date.now() - t0);
      return new Error('cli down');
    });
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(at).toEqual([0]);
    await advance(59_999);
    expect(at).toEqual([0]);
    await advance(1);
    expect(at).toEqual([0, 60_000]);
    await advance(239_999);
    expect(at).toEqual([0, 60_000]);
    await advance(1);
    // Third throw of region a1 (t0 + 60 s + 240 s): cached failed/cli_error; region a2 is asked next.
    expect(at.slice(0, 3)).toEqual([0, 60_000, 300_000]);
    expect(answers(e).filter((a) => a.content_hash === contentHashOf(e, DOC, ids.a1)))
      .toEqual([expect.objectContaining({ status: 'failed', reason: 'cli_error', markdown: null })]);
    expect(regionAssistStatus()).not.toBe('cli_unavailable');
    await advance(300_000);
    expect(at).toEqual([0, 60_000, 300_000, 300_000, 360_000, 600_000]);
    expect(answers(e).map((a) => `${a.status}/${a.reason}`)).toEqual(['failed/cli_error', 'failed/cli_error']);
    expect(regionAssistStatus()).toBe('cli_unavailable');
  });

  it('pauses after 3 consecutive not_json answers (S3)', async () => {
    const three = [{ key: 'a1', cls: 'table', outcome: 'lines_low' }, { key: 'a2', cls: 'table', outcome: 'lines_low' },
      { key: 'a3', cls: 'table', outcome: 'table_medium' }];
    let e = makeEnv();
    insertDoc(e, DOC, NAME);
    insertRegions(e, DOC, three);
    let llm = llmMock(['not json']);
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(3);
    expect(regionAssistStatus()).toBe('cli_unavailable');
    expect(answers(e)).toHaveLength(0);

    _resetRegionAssistForTests();
    e = makeEnv();
    insertDoc(e, DOC, NAME);
    const ids = insertRegions(e, DOC, three);
    llm = llmMock(['not json', 'not json', answer(F_TABLE)]);
    setup(e, llm);
    await runPhaseL();
    await settle();
    const byHash = new Map(answers(e).map((a) => [a.content_hash, `${a.status}/${a.reason}`]));
    expect(byHash.get(contentHashOf(e, DOC, ids.a1))).toBe('failed/not_json');
    expect(byHash.get(contentHashOf(e, DOC, ids.a2))).toBe('failed/not_json');
    expect(byHash.get(contentHashOf(e, DOC, ids.a3))).toBe('accepted/null');
    expect(regionAssistStatus()).toBe('idle');
  });

  it('caches rejected and accepted answers', async () => {
    let e = makeEnv();
    insertDoc(e, DOC, NAME);
    const ids = insertRegions(e, DOC, [{ key: 'a1', cls: 'table', outcome: 'lines_low' }]);
    let llm = llmMock([answer(F_SWAPPED)]);
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(answers(e)).toEqual([{ content_hash: contentHashOf(e, DOC, ids.a1), status: 'rejected', reason: 'row_order', markdown: null }]);
    expect(llm.complete).toHaveBeenCalledTimes(3); // #673: cached only after 3 rejected tries

    _resetRegionAssistForTests();
    e = makeEnv();
    const b = await realBook(e, { answer: false });
    llm = llmMock([answer(R_TABLE)]);
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(1);
    expect(answers(e)).toEqual([{ content_hash: hashFromTextLines(b.r.lines), status: 'accepted', reason: null, markdown: R_TABLE }]);
    expect(regionRow(e, DOC, b.r.id).outcome).toBe('table_llm');
    expect(fs.readFileSync(swapPaths(e.dirs, NAME).md.final, 'utf8')).toContain(`${LABEL_P3}\n${R_TABLE}\n`);
  });

  it('retries a busy replacement after the claim ends (B1)', async () => {
    vi.useFakeTimers(FAKE);
    let e = makeEnv();
    let b = await realBook(e);
    beginIngest(DOC_X, NAME); // another run holds the name
    setup(e, llmMock([answer(R_TABLE)]));
    await runPhaseL();
    await settle();
    applySpy.mockClear();
    void scheduleRegionAssist(DOC);
    await settle();
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(await applySpy.mock.results[0].value).toBe('busy');
    endIngest(DOC_X);
    await advance(30_000);
    expect(applySpy).toHaveBeenCalledTimes(2);
    expect(await applySpy.mock.results[1].value).toBe('ok');
    expect(regionRow(e, DOC, b.r.id).outcome).toBe('table_llm');

    // Held throughout: 1 + LLM_ASSIST_BUSY_RETRIES attempts, then it stops.
    _resetRegionAssistForTests();
    indexingSlot._reset();
    e = makeEnv();
    b = await realBook(e);
    beginIngest(DOC_X, NAME);
    setup(e, llmMock([answer(R_TABLE)]));
    await runPhaseL();
    await settle();
    applySpy.mockClear();
    void scheduleRegionAssist(DOC);
    await settle();
    await advance(90_000);
    expect(applySpy).toHaveBeenCalledTimes(4);
    await advance(60_000);
    expect(applySpy).toHaveBeenCalledTimes(4);
    expect(regionRow(e, DOC, b.r.id).outcome).toBe('lines_low');
    endIngest(DOC_X);
  });

  it('reads one lines_json per ask (B4)', async () => {
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    insertRegions(e, DOC, STANDARD);
    const database = q(e);
    let reads = 0;
    const realPrepare = database.prepare.bind(database);
    vi.spyOn(database, 'prepare').mockImplementation(((sql: string) => {
      const stmt = realPrepare(sql);
      if (!/^\s*SELECT\s+lines_json/i.test(sql)) return stmt;
      for (const m of ['get', 'all', 'iterate'] as const) {
        const orig = (stmt as unknown as Record<string, (...a: unknown[]) => unknown>)[m].bind(stmt);
        (stmt as unknown as Record<string, unknown>)[m] = (...a: unknown[]) => {
          reads++;
          return orig(...a);
        };
      }
      return stmt;
    }) as typeof database.prepare);
    const llm = llmMock([answer(F_TABLE)]);
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(2);
    expect(reads).toBe(2);
  });

  it('runs Phase L repairs and skips idle books', async () => {
    let e = makeEnv();
    await realBook(e);
    const sidecarPath = swapPaths(e.dirs, NAME).sidecar.final;
    const sc = JSON.parse(fs.readFileSync(sidecarPath, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(sidecarPath, JSON.stringify({ ...sc, md_sha: 'f'.repeat(64) }));
    vi.mocked(runForceRebuilds).mockResolvedValueOnce(undefined);
    const { startupDeps } = setup(e, llmMock([answer(R_TABLE)]));
    await runPhaseL();
    await settle();
    expect(runForceRebuilds).toHaveBeenCalledWith(startupDeps, [DOC], expect.any(Map));

    // Nothing askable or applicable: no slot.
    _resetRegionAssistForTests();
    e = makeEnv();
    const b = await realBook(e, { answer: false });
    q(e).prepare("UPDATE document_picture_regions SET outcome = 'table_high' WHERE document_id = ? AND id = ?").run(DOC, b.r.id);
    const llm = llmMock([answer(R_TABLE)]);
    setup(e, llm);
    const slot = vi.spyOn(indexingSlot, 'run');
    await runPhaseL();
    await settle();
    expect(slot).not.toHaveBeenCalled();
    expect(llm.complete).not.toHaveBeenCalled();
  });

  it('wires the queue only outside tests', async () => {
    vi.mocked(configureRegionAssist).mockClear();
    expect(process.env.NODE_ENV).toBe('test');
    const server = await import('../../../server.js');
    expect(server.default).toBeTruthy();
    expect(configureRegionAssist).toHaveBeenCalledTimes(0);
  }, 60_000);

  it('is off at a cap of 0 (S1 off switch)', async () => {
    for (const env of ['LLM_ASSIST_MAX_ASKS_PER_DAY', 'LLM_ASSIST_MAX_ASKS_PER_DOC'] as const) {
      _resetRegionAssistForTests();
      delete process.env.LLM_ASSIST_MAX_ASKS_PER_DAY;
      delete process.env.LLM_ASSIST_MAX_ASKS_PER_DOC;
      process.env[env] = '0';
      const e = makeEnv();
      insertDoc(e, DOC, NAME);
      insertRegions(e, DOC, STANDARD);
      const llm = llmMock([answer(F_TABLE)]);
      setup(e, llm);
      await runPhaseL();
      await scheduleRegionAssist(DOC);
      await settle();
      expect(llm.complete).toHaveBeenCalledTimes(0);
      expect(regionAssistStatus()).toBe('budget');
      expect(docAsks(e, DOC)).toBeUndefined();
    }

    // _PER_DOC=0 with a cached accepted answer: applied, no CLI call of any kind (R3).
    _resetRegionAssistForTests();
    applySpy.mockClear();
    delete process.env.LLM_ASSIST_MAX_ASKS_PER_DAY;
    process.env.LLM_ASSIST_MAX_ASKS_PER_DOC = '0';
    const e = makeEnv();
    const b = await realBook(e);
    const llm = llmMock([answer(R_TABLE)]);
    const { classifyLlm } = setup(e, llm);
    await runPhaseL();
    await settle();
    await Promise.all(_pendingClassificationsForTests());
    expect(regionRow(e, DOC, b.r.id).outcome).toBe('table_llm');
    expect(applySpy.mock.calls.filter((c) => c[1] === DOC)).toHaveLength(1); // step 6 only: not scheduled at cap 0
    expect(llm.complete).toHaveBeenCalledTimes(0);
    expect(classifyLlm.complete).toHaveBeenCalledTimes(0);
    const newIds = q(e).prepare('SELECT chunk_id FROM chunk_regions WHERE document_id = ? AND region_id = ?').pluck().all(DOC, b.r.id) as string[];
    expect(newIds.length).toBeGreaterThan(0);
    for (const id of newIds) {
      expect(q(e).prepare('SELECT content_type FROM text_chunks WHERE id = ?').pluck().get(id)).toBeNull();
    }
  });

  it('computes the Phase L repair set before the journal replay', async () => {
    const e = makeEnv();
    const b = await realBook(e);
    const { deps: firstDeps, chroma: firstChroma } = (() => {
      const { chroma } = chromaMock();
      const vs = new VectorizationService(chroma as unknown as ChromaDBService, e.db);
      return { deps: { db: e.db, dirs: e.dirs, vectorService: vs, markdownExtractor: new MarkdownExtractor(e.db), log: noop } as ReplaceDeps, chroma };
    })();
    // The crash: renames done, the commit transaction fails (journal 'pending', file_hash old).
    const database = q(e);
    const realPrepare = database.prepare.bind(database);
    const prep = vi.spyOn(database, 'prepare').mockImplementation(((sql: string) => {
      if (sql.includes("SET state = 'committed'")) throw new Error('simulated crash');
      return realPrepare(sql);
    }) as typeof database.prepare);
    expect(await applyAcceptedAnswers(firstDeps, DOC)).toBe('error');
    prep.mockRestore();
    const mdNow = fs.readFileSync(swapPaths(e.dirs, NAME).md.final, 'utf8');
    expect(mdNow).not.toBe(b.md);
    expect(database.prepare('SELECT state FROM llm_patch_journal WHERE document_id = ?').pluck().get(DOC)).toBe('pending');
    expect(database.prepare('SELECT file_hash FROM documents WHERE id = ?').pluck().get(DOC)).toBe(markdownFileHash(b.md));
    const addIds = JSON.parse(database.prepare('SELECT add_ids_json FROM llm_patch_journal').pluck().get() as string) as string[];
    expect(firstChroma.addDocuments).toHaveBeenCalledTimes(1);

    const order: string[] = [];
    const actualJournal = await vi.importActual<typeof import('./journal.js')>('./journal.js');
    vi.mocked(patchRepairSet).mockImplementationOnce((deps) => {
      order.push('repair');
      return actualJournal.patchRepairSet(deps);
    });
    vi.mocked(replayPatchJournal).mockImplementationOnce(async (deps) => {
      order.push('replay');
      return actualJournal.replayPatchJournal(deps);
    });
    const { chroma } = setup(e, llmMock([answer(R_TABLE)]));
    await runPhaseL();
    await settle();
    expect(order).toEqual(['repair', 'replay']);
    expect(vi.mocked(patchRepairSet).mock.results[0].value).toContain(DOC);
    expect(runForceRebuilds).toHaveBeenCalledWith(expect.anything(), expect.arrayContaining([DOC]), expect.any(Map));
    // The replay removed the pending adds.
    expect(chroma.deleteDocuments).toHaveBeenCalledWith(expect.any(String), addIds);

    // Chunks == a full reindex of the md on disk, in a fresh database.
    const finalMd = fs.readFileSync(swapPaths(e.dirs, NAME).md.final, 'utf8');
    const ref = makeEnv();
    insertDoc(ref, DOC, NAME, { sha: SHA, fileHash: markdownFileHash(finalMd) });
    await new MarkdownExtractor(ref.db).reindexFromMarkdown(DOC, finalMd, { blockNonce: NONCE });
    const contents = (x: Env): string[] =>
      q(x).prepare('SELECT content FROM text_chunks WHERE document_id = ? ORDER BY chunk_index').pluck().all(DOC) as string[];
    expect(contents(e)).toEqual(contents(ref));
    expect(contents(e)).toHaveLength(contents(ref).length);
  });

  it('triggers after the enable claim and the swap claim end', async () => {
    const sched = vi.mocked(scheduleRegionAssist);
    const seen: Array<{ id: string; ingesting: boolean }> = [];
    sched.mockImplementation(async (id: string) => {
      seen.push({ id, ingesting: isIngesting(id) });
    });
    try {
      const server = await import('../../../server.js');
      vi.stubEnv('ADMIN_TOKEN', ''); // after the import: server.ts loads .env
      const id = '55555555-5555-4555-8555-555555555555';
      server.db.getDatabase().prepare(
        `INSERT INTO documents (id, scope, source_name, filename, file_hash, file_size_bytes, uploaded_at, status, game_data_status, enabled)
         VALUES (?, 'global', 'trigger-book', 'trigger-book.pdf', ?, 1, '2026-11-25T00:00:00.000Z', 'ready', 'extraction_complete', 0)`,
      ).run(id, 'd'.repeat(64));
      const res = await request(server.default).patch(`/api/sourcebooks/${id}/enabled`).send({ enabled: true });
      expect(res.status).toBe(200);
      expect(seen).toEqual([{ id, ingesting: false }]);

      const newId = '66666666-6666-4666-8666-666666666666';
      const oldId = '77777777-7777-4777-8777-777777777777';
      const svc = { db: server.db } as unknown as Parameters<typeof runSwapPath>[0]['svc'];
      const input = { svc, newId, oldId, sourceName: 'swap-book', pdfPath: path.join(os.tmpdir(), 'dm332-absent.pdf'), pdfHash: SHA, filename: 'x.pdf', fileSize: 1 };
      for (const [outcome, expected] of [['swapped', newId], ['adopted_same_text', oldId], ['rejected_selftest', null]] as const) {
        seen.length = 0;
        vi.mocked(runSwap).mockResolvedValueOnce(outcome);
        beginIngest(newId, 'swap-book');
        await runSwapPath(input);
        expect(seen).toEqual(expected === null ? [] : [{ id: expected, ingesting: false }]);
        expect(isIngesting(newId)).toBe(false);
      }
    } finally {
      vi.unstubAllEnvs();
      const m = await vi.importActual<typeof import('./queue.js')>('./queue.js');
      sched.mockImplementation(m.scheduleRegionAssist);
    }
  }, 60_000);

  it('stops the fallback poll after an over_cap cycle (R1)', async () => {
    vi.useFakeTimers(FAKE);
    const e = makeEnv();
    const b = await realBook(e, { answer: false });
    setup(e, llmMock([answer(R_TABLE)]), { maxMdBytes: Buffer.byteLength(b.md) });
    await runPhaseL();
    await settle();
    expect(applySpy).toHaveBeenCalled();
    expect(await applySpy.mock.results[applySpy.mock.results.length - 1].value).toBe('skipped');
    expect(regionRow(e, DOC, b.r.id).llm_note).toBe('inapplicable');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops the fallback poll for a fallback sidecar (R1)', async () => {
    vi.useFakeTimers(FAKE);
    const e = makeEnv();
    const b = await realBook(e);
    const sidecarPath = swapPaths(e.dirs, NAME).sidecar.final;
    fs.writeFileSync(sidecarPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(sidecarPath, 'utf8')), compose: 'fallback' }));
    const llm = llmMock([answer(R_TABLE)]);
    setup(e, llm);
    await runPhaseL();
    await scheduleRegionAssist(DOC);
    await settle();
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(await applySpy.mock.results[0].value).toBe('nothing');
    expect(regionRow(e, DOC, b.r.id).llm_note).toBe('inapplicable');
    expect(llm.complete).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('drops a doc from the poll after 3 error or nothing cycles (R1, F1, F5)', async () => {
    for (const result of ['error', 'nothing'] as ApplyResult[]) {
      _resetRegionAssistForTests();
      vi.useFakeTimers(FAKE);
      const e = makeEnv();
      await realBook(e);
      applySpy.mockClear();
      applySpy.mockResolvedValue(result);
      setup(e, llmMock([answer(R_TABLE)]));
      await runPhaseL();
      await settle();
      expect(applySpy).toHaveBeenCalledTimes(1); // Phase L step 6 (not a poll cycle)
      expect(vi.getTimerCount()).toBe(1);
      for (let cycle = 1; cycle <= 3; cycle++) {
        await advance(600_000);
        expect(applySpy).toHaveBeenCalledTimes(1 + cycle);
      }
      expect(vi.getTimerCount()).toBe(0);
      await advance(1_800_000);
      expect(applySpy).toHaveBeenCalledTimes(4);
      // A trigger resets the counter: the doc is polled again.
      await scheduleRegionAssist(DOC);
      await settle();
      expect(applySpy).toHaveBeenCalledTimes(5);
      expect(vi.getTimerCount()).toBe(1);
      await advance(600_000);
      expect(applySpy).toHaveBeenCalledTimes(6);
      applySpy.mockReset();
      const actual = await vi.importActual<typeof import('./replace.js')>('./replace.js');
      applySpy.mockImplementation(actual.applyAcceptedAnswers);
      vi.useRealTimers();
    }
  });

  it('keeps polling a busy doc without counting it (R1(d), F5)', async () => {
    vi.useFakeTimers(FAKE);
    const e = makeEnv();
    await realBook(e);
    applySpy.mockResolvedValue('busy');
    try {
      setup(e, llmMock([answer(R_TABLE)]));
      await runPhaseL();
      await settle();
      expect(applySpy).toHaveBeenCalledTimes(1);
      for (let cycle = 1; cycle <= 3; cycle++) {
        // Poll at 600 s, 1200 s, 1800 s; each cycle is the poll's apply plus LLM_ASSIST_BUSY_RETRIES retries 30 s apart.
        await advance(cycle === 1 ? 690_000 : 600_000);
        expect(applySpy).toHaveBeenCalledTimes(1 + 4 * cycle);
      }
      expect(vi.getTimerCount()).toBe(1);
      // The counter is still 0: it takes 3 more no-progress cycles to drop the doc.
      applySpy.mockResolvedValue('error');
      await advance(600_000);
      await advance(600_000);
      expect(vi.getTimerCount()).toBe(1);
      await advance(600_000);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      const actual = await vi.importActual<typeof import('./replace.js')>('./replace.js');
      applySpy.mockImplementation(actual.applyAcceptedAnswers);
    }
  });

  it('wakes a queue paused for extraction on schedule (R5)', async () => {
    vi.useFakeTimers(FAKE);
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    insertRegions(e, DOC, STANDARD);
    insertDoc(e, DOC_X, 'other', { gds: 'extracting' });
    insertDoc(e, DOC_B, 'idle-book');
    beginIngest(DOC_X, 'other');
    const llm = llmMock([answer(F_TABLE)]);
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(0);
    expect(regionAssistStatus()).toBe('paused');
    endIngest(DOC_X);
    await scheduleRegionAssist(DOC_B);
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(2);
  });

  it('unrefs every timer and clears them on reset (R4)', async () => {
    process.env.LLM_ASSIST_MAX_ASKS_PER_DAY = '1';
    vi.useFakeTimers(FAKE);
    vi.setSystemTime(new Date('2026-11-27T10:00:00.000Z'));
    const created: NodeJS.Timeout[] = [];
    const realSetTimeout = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      const t = realSetTimeout(fn, ms);
      created.push(t);
      return t;
    }) as typeof setTimeout);
    const e = makeEnv();
    const b = await realBook(e, { answer: false });
    // B: one askable region whose CLI call throws (backoff). C: askable after the day cap is used (UTC midnight).
    insertDoc(e, DOC_B, 'book-b', { uploadedAt: '2026-11-26T00:00:00.000Z' });
    insertRegions(e, DOC_B, [{ key: 'b1', cls: 'table', outcome: 'lines_low' }]);
    insertDoc(e, DOC_C, 'book-c', { uploadedAt: '2026-11-26T00:00:01.000Z' });
    insertRegions(e, DOC_C, [{ key: 'c1', cls: 'table', outcome: 'lines_low' }]);
    // The real book's region is not askable (only applicable, once its answer exists).
    q(e).prepare("UPDATE documents SET uploaded_at = '2026-11-27T00:00:00.000Z' WHERE id = ?").run(DOC);
    const llm = llmMock(() => new Error('cli down'));
    const { classifyLlm } = setup(e, llm);
    insertAnswerRow(e, hashFromTextLines(b.r.lines), R_TABLE);
    beginIngest(DOC_X, NAME); // the real book's apply is busy: B1 retry and the fallback poll
    await runPhaseL();
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(1); // B asked (throws: backoff), C over the day cap (UTC midnight)
    void scheduleRegionAssist(DOC); // busy -> B1 retry in 30 s
    await settle();
    // E: a GM request now in flight; a new askable doc pauses on it (paused re-poll).
    const endGm = gmActivityBegin();
    insertDoc(e, DOC_E, 'book-e');
    insertRegions(e, DOC_E, [{ key: 'e1', cls: 'table', outcome: 'lines_low' }]);
    await scheduleRegionAssist(DOC_E);
    await settle();
    expect(regionAssistStatus()).toBe('paused');
    // backoff (60 s), UTC midnight, B1 retry (30 s), fallback poll (600 s), paused re-poll (120 s)
    expect(vi.getTimerCount()).toBe(5);
    // The B1 retry applies the real book once the claim ends; its classification then waits on the GM request (F7).
    endIngest(DOC_X);
    await advance(30_000);
    expect(regionRow(e, DOC, b.r.id).outcome).toBe('table_llm');
    const classifying = _pendingClassificationsForTests();
    expect(classifying).toHaveLength(1);
    expect(vi.getTimerCount()).toBeGreaterThanOrEqual(4);
    expect(created.length).toBeGreaterThanOrEqual(6);
    for (const t of created) expect(t.hasRef()).toBe(false);
    let resolved = false;
    void Promise.all(classifying).then(() => {
      resolved = true;
    });
    _resetRegionAssistForTests();
    await settle();
    expect(vi.getTimerCount()).toBe(0);
    expect(resolved).toBe(true);
    expect(classifyLlm.complete).toHaveBeenCalledTimes(0);
    endGm();
    spy.mockRestore();
  });

  it('skips the Phase L replay while Chroma is unhealthy (R7)', async () => {
    vi.useFakeTimers(FAKE);
    const e = makeEnv();
    const b = await realBook(e);
    q(e).prepare(
      "INSERT INTO llm_patch_journal (document_id, source_name, state, add_ids_json, delete_ids_json, created_at) VALUES (?, ?, 'committed', '[]', ?, '2026-11-26T00:00:00.000Z')",
    ).run(DOC, NAME, JSON.stringify(['old-1', 'old-2']));
    const { state, chroma, replaceDeps } = setup(e, llmMock([answer(R_TABLE)]));
    state.healthy = false;
    await runPhaseL();
    await settle();
    expect(replayPatchJournal).not.toHaveBeenCalled();
    expect(q(e).prepare('SELECT COUNT(*) FROM llm_patch_journal').pluck().get()).toBe(1);
    expect(regionRow(e, DOC, b.r.id).outcome).toBe('lines_low');
    expect(vi.getTimerCount()).toBe(1); // the doc stays polled
    state.healthy = true;
    expect(await applyAcceptedAnswers(replaceDeps, DOC)).toBe('ok');
    expect(chroma.deleteDocuments).toHaveBeenCalledWith(expect.any(String), ['old-1', 'old-2']);
    expect(regionRow(e, DOC, b.r.id).outcome).toBe('table_llm');
    expect(q(e).prepare('SELECT COUNT(*) FROM llm_patch_journal').pluck().get()).toBe(0);
  });

  it('stops the poll after one cycle for a class mismatch or NULL lines_json (R1(e))', async () => {
    vi.useFakeTimers(FAKE);
    const e = makeEnv();
    insertDoc(e, DOC, NAME, { sha: 'c'.repeat(64) });
    const ids = insertRegions(e, DOC, [
      { key: 'stat', cls: 'stat_block', outcome: 'lines_low' },
      { key: 'big', cls: 'table', outcome: 'lines_low', lines: null },
    ]);
    insertAnswerRow(e, contentHashOf(e, DOC, ids.stat), F_TABLE);
    // The NULL-lines region carries no content hash; an answer for the hash its lines would have is never polled.
    insertAnswerRow(e, hashFromEncoded(encodeRegion(regionRec(`${DOC}-big`, 3, fLines(40), 1)).lines), F_TABLE);
    const llm = llmMock([answer(F_TABLE)]);
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(await applySpy.mock.results[0].value).toBe('nothing');
    expect(regionRow(e, DOC, ids.stat).llm_note).toBe('inapplicable');
    expect(regionRow(e, DOC, ids.big).llm_note).toBeNull();
    expect(llm.complete).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('runs Phase L in the F8 order and skips capped docs when scheduling', async () => {
    process.env.LLM_ASSIST_MAX_ASKS_PER_DOC = '5';
    const e = makeEnv();
    const b = await realBook(e, { r2: true }); // R answered (applicable), R2 askable
    expect(regionRow(e, DOC, b.r2!.id)).toMatchObject({ class: 'table', outcome: 'lines_low' }); // fixture precondition
    q(e).prepare('INSERT INTO llm_assist_doc_asks (document_id, asks) VALUES (?, 5)').run(DOC);
    insertDoc(e, DOC_B, 'book-b', { uploadedAt: '2026-11-26T00:00:00.000Z' });
    insertRegions(e, DOC_B, [{ key: 'b1', cls: 'table', outcome: 'lines_low' }]);
    const order: string[] = [];
    const push = (s: string): void => {
      if (order[order.length - 1] !== s) order.push(s);
    };
    const actualCache = await vi.importActual<typeof import('./cache.js')>('./cache.js');
    const actualJournal = await vi.importActual<typeof import('./journal.js')>('./journal.js');
    const actualStartup = await vi.importActual<typeof import('../../sourcebooks/startupRecovery.js')>('../../sourcebooks/startupRecovery.js');
    const actualReplace = await vi.importActual<typeof import('./replace.js')>('./replace.js');
    vi.mocked(backfillContentHashes).mockImplementation((db, id) => (push('backfill'), actualCache.backfillContentHashes(db, id)));
    vi.mocked(patchRepairSet).mockImplementation((deps) => (push('repair'), actualJournal.patchRepairSet(deps)));
    vi.mocked(replayPatchJournal).mockImplementation(async (deps) => (push('replay'), actualJournal.replayPatchJournal(deps)));
    vi.mocked(runForceRebuilds).mockImplementation(async (d, ids, m) => (push('force'), actualStartup.runForceRebuilds(d, ids, m)));
    vi.mocked(sweepOrphanAnswers).mockImplementation((db) => (push('sweep'), actualCache.sweepOrphanAnswers(db)));
    applySpy.mockImplementation(async (d, id, o) => (push(`apply:${id === DOC ? 'A' : 'B'}`), actualReplace.applyAcceptedAnswers(d, id, o)));
    try {
      const llm = llmMock(() => (push('schedule'), answer(F_TABLE)));
      setup(e, llm);
      await runPhaseL();
      await settle();
      // First occurrence of each step (the queue's own run backfills again before it asks).
      const firsts = order.filter((x, i) => order.indexOf(x) === i);
      expect(firsts.slice(0, 7)).toEqual(['backfill', 'repair', 'replay', 'force', 'sweep', 'apply:A', 'schedule']);
      expect(firsts[7]).toBe('apply:B'); // the queue's apply after B's ask
      expect(regionRow(e, DOC, b.r.id).outcome).toBe('table_llm');
      // Only doc B was asked: doc A is at its per-doc cap.
      expect(llm.complete).toHaveBeenCalledTimes(1);
      expect(applySpy.mock.calls.filter((c) => c[1] === DOC)).toHaveLength(1); // step 6 only: A never queued
      expect(docAsks(e, DOC)).toBe(5);
      expect(docAsks(e, DOC_B)).toBe(1);
    } finally {
      vi.mocked(backfillContentHashes).mockImplementation(actualCache.backfillContentHashes);
      vi.mocked(patchRepairSet).mockImplementation(actualJournal.patchRepairSet);
      vi.mocked(replayPatchJournal).mockImplementation(actualJournal.replayPatchJournal);
      vi.mocked(runForceRebuilds).mockImplementation(actualStartup.runForceRebuilds);
      vi.mocked(sweepOrphanAnswers).mockImplementation(actualCache.sweepOrphanAnswers);
      applySpy.mockImplementation(actualReplace.applyAcceptedAnswers);
    }
  });

  it('builds the poll and Phase L step 6 queries from the one predicate (F1)', async () => {
    vi.useFakeTimers(FAKE);
    const e = makeEnv();
    await realBook(e);
    beginIngest(DOC_X, NAME); // apply stays busy, so the doc stays applicable for the poll
    try {
      setup(e, llmMock([answer(R_TABLE)]));
      const spy = vi.mocked(applicableAnswerWhere);
      spy.mockClear();
      await runPhaseL(); // Phase L step 6, then the poll query arming the timer (REQUIRED item 3)
      await settle();
      const phaseL = spy.mock.calls.filter((c) => c[1].unapplied);
      expect(phaseL.length).toBeGreaterThanOrEqual(2);
      spy.mockClear();
      await advance(600_000); // one poll cycle
      expect(spy.mock.calls.length).toBeGreaterThan(0);
      for (const c of spy.mock.calls.filter((x) => x[1].unapplied)) expect(c).toEqual(['r', { unapplied: true }]);
      // Same doc set as overlayRows (the applied-or-not predicate) minus applied rows.
      const viaOverlay = [...new Set(overlayRows(q(e), { pdfSha: SHA }).map((r) => r.documentId))];
      expect(viaOverlay).toEqual([DOC]);
      expect(applySpy.mock.calls.map((c) => c[1])).toEqual(expect.arrayContaining([DOC]));
    } finally {
      endIngest(DOC_X);
    }
  });

  it('opens the gate while classification waits on GM chat (REQUIRED item 1)', async () => {
    vi.useFakeTimers(FAKE);
    const e = makeEnv();
    const b = await realBook(e, { r2: true }); // R applied in step 6, R2 askable
    const llm = llmMock([answer(R2_TABLE)]);
    const { classifyLlm } = setup(e, llm);
    const endGm = gmActivityBegin();
    let done = false;
    void runPhaseL().then(() => {
      done = true;
    });
    await advance(5_000);
    expect(done).toBe(true);
    expect(regionRow(e, DOC, b.r.id).outcome).toBe('table_llm');
    expect(regionAssistStatus()).toBe('paused'); // the gate is open: R2 was scheduled and waits on the GM request
    expect(_pendingClassificationsForTests()).toHaveLength(1);
    expect(classifyLlm.complete).toHaveBeenCalledTimes(0);
    endGm();
    await advance(119_000);
    expect(classifyLlm.complete).toHaveBeenCalledTimes(0);
    expect(llm.complete).toHaveBeenCalledTimes(0);
    await advance(2_000);
    expect(classifyLlm.complete.mock.calls.length).toBeGreaterThan(0);
    expect(llm.complete).toHaveBeenCalledTimes(1);
  });

  it('arms the fallback poll when Phase L step 6 is busy (REQUIRED item 3)', async () => {
    vi.useFakeTimers(FAKE);
    const e = makeEnv();
    const b = await realBook(e);
    beginIngest(DOC_X, NAME);
    setup(e, llmMock([answer(R_TABLE)]));
    await runPhaseL();
    await settle();
    expect(await applySpy.mock.results[0].value).toBe('busy');
    expect(vi.getTimerCount()).toBe(1);
    endIngest(DOC_X);
    await advance(600_000);
    expect(regionRow(e, DOC, b.r.id).outcome).toBe('table_llm');
    expect(vi.getTimerCount()).toBe(0);
  });
});

// #416 (plan .omc/02_plans/resolved/issue-416.md Phase 1; milestone 2026-12-07_issue-416-ralplan-review.md): the
// `cli_unavailable` probe and recovery. Expected values come from the plan's success criteria.
describe('#416: the queue recovers after a CLI outage', () => {
  const T0 = Date.parse('2026-11-27T10:00:00.000Z');
  const PROBE = LLM_ASSIST_PROBE_MS;
  const OK = '{"ok":true}';
  const probeCalls = (llm: ReturnType<typeof llmMock>): number =>
    llm.complete.mock.calls.filter((c) => c[0] === PROBE_PROMPT.system).length;
  const statuses = (e: Env): string[] => answers(e).map((a) => `${a.status}/${a.reason}`);

  /** Regions throw while `state.down`, else answer F_TABLE; the probe answers `probeReply(k)` (k-th probe). */
  function outageLlm(probeReply: (k: number) => Reply | Promise<Reply> = () => OK) {
    const state = { down: true, probes: 0, regions: 0 };
    const llm = llmMock((_n, system) => {
      if (system === PROBE_PROMPT.system) return probeReply(state.probes++);
      state.regions++;
      return state.down ? new Error('cli down') : answer(F_TABLE);
    });
    return { llm, state };
  }

  /** The cli_error outage of the S3 test: two regions cached `failed/cli_error`, paused at T0 + 600 s. */
  async function enterOutage(): Promise<void> {
    await runPhaseL();
    await settle();
    await advance(60_000);
    await advance(240_000);
    await advance(300_000);
    expect(regionAssistStatus()).toBe('cli_unavailable');
  }

  function outageEnv(): Env {
    vi.useFakeTimers(FAKE);
    vi.setSystemTime(T0);
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    insertRegions(e, DOC, STANDARD);
    return e;
  }

  function insertRow(e: Env, hash: string, status: 'accepted' | 'rejected' | 'failed', reason: string | null, model: string = CLI_MODEL): void {
    q(e).prepare(
      "INSERT INTO region_llm_answers (content_hash, prompt_version, model, status, markdown, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, '2026-11-25T00:00:00.000Z')",
    ).run(hash, PROMPT_VERSION, model, status, status === 'accepted' ? F_TABLE : null, reason);
  }

  it('arms one probe on a cli_error pause, none before LLM_ASSIST_PROBE_MS; {"ok":true} re-opens both rows and re-asks both regions', async () => {
    const e = outageEnv();
    const { llm, state } = outageLlm();
    setup(e, llm);
    await enterOutage();
    expect(vi.getTimerCount()).toBe(1); // 0 without the outage (the S3 test's queue ends with no timer) + the probe
    expect(statuses(e)).toEqual(['failed/cli_error', 'failed/cli_error']);
    const dayBefore = dayAsksTotal(e);
    const docBefore = docAsks(e, DOC) as number;
    state.down = false;
    await advance(PROBE - 1);
    expect(probeCalls(llm)).toBe(0);
    expect(regionAssistStatus()).toBe('cli_unavailable');
    await advance(1);
    expect(probeCalls(llm)).toBe(1);
    expect(regionAssistStatus()).not.toBe('cli_unavailable');
    expect(statuses(e)).toEqual(['accepted/null', 'accepted/null']);
    expect(state.regions).toBe(6 + 2);
    // The probe: one day ask, no doc ask; the two re-asks: one of each.
    expect(dayAsksTotal(e)).toBe(dayBefore + 1 + 2);
    expect(docAsks(e, DOC)).toBe(docBefore + 2);
  });

  it('a throwing probe keeps the pause and doubles the delay up to LLM_ASSIST_PROBE_MAX_MS', async () => {
    const e = outageEnv();
    const { llm } = outageLlm(() => new Error('still down'));
    setup(e, llm);
    await enterOutage();
    const minute = 60_000;
    const delays = [15, 30, 60, 120, 240, 360, 360].map((m) => m * minute);
    expect(delays[delays.length - 1]).toBe(LLM_ASSIST_PROBE_MAX_MS);
    for (const [i, d] of delays.entries()) {
      await advance(d - 1);
      expect(probeCalls(llm)).toBe(i);
      await advance(1);
      expect(probeCalls(llm)).toBe(i + 1);
      expect(regionAssistStatus()).toBe('cli_unavailable');
    }
  });

  it('a probe answering prose or JSON without ok: true is a failure and doubles the delay', async () => {
    const e = outageEnv();
    const replies = ['the CLI says hello', '{"ok":false}', '[{"ok":true}]', OK];
    const { llm, state } = outageLlm((k) => replies[k]);
    setup(e, llm);
    await enterOutage();
    state.down = false;
    for (const [i, d] of [PROBE, 2 * PROBE, 4 * PROBE].entries()) {
      await advance(d - 1);
      expect(probeCalls(llm)).toBe(i);
      await advance(1);
      expect(probeCalls(llm)).toBe(i + 1);
      expect(regionAssistStatus()).toBe('cli_unavailable');
    }
    await advance(8 * PROBE - 1);
    expect(probeCalls(llm)).toBe(3);
    await advance(1);
    expect(probeCalls(llm)).toBe(4);
    expect(regionAssistStatus()).not.toBe('cli_unavailable');
  });

  it('a used-up day cap makes no CLI call and defers the next probe to the next UTC midnight', async () => {
    process.env.LLM_ASSIST_MAX_ASKS_PER_DAY = '6'; // the outage's six region asks use it up
    const e = outageEnv();
    const { llm, state } = outageLlm();
    setup(e, llm);
    await enterOutage();
    expect(dayAsksTotal(e)).toBe(6);
    state.down = false;
    await advance(PROBE);
    expect(probeCalls(llm)).toBe(0);
    expect(regionAssistStatus()).toBe('cli_unavailable');
    const toMidnight = Date.parse('2026-11-28T00:00:00.000Z') - Date.now();
    await advance(toMidnight - 1);
    expect(probeCalls(llm)).toBe(0);
    await advance(1);
    expect(probeCalls(llm)).toBe(1);
    expect(regionAssistStatus()).not.toBe('cli_unavailable');
  });

  it('a day cap of 0 or an invalid cap (abc) never calls the CLI', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(noop);
    try {
      for (const cap of ['0', 'abc']) {
        _resetRegionAssistForTests();
        delete process.env.LLM_ASSIST_MAX_ASKS_PER_DAY;
        const e = outageEnv();
        const { llm, state } = outageLlm();
        setup(e, llm);
        await enterOutage();
        process.env.LLM_ASSIST_MAX_ASKS_PER_DAY = cap;
        state.down = false;
        for (let i = 0; i < 12; i++) await advance(LLM_ASSIST_PROBE_MAX_MS);
        expect(probeCalls(llm)).toBe(0);
        expect(llm.complete).toHaveBeenCalledTimes(6);
        expect(regionAssistStatus()).toBe('cli_unavailable');
        vi.useRealTimers();
      }
    } finally {
      warn.mockRestore();
    }
  });

  it('a GM request in flight or a claimed extraction at probe time: no CLI call, re-armed with the same delay', async () => {
    for (const block of ['gm', 'extraction'] as const) {
      _resetRegionAssistForTests();
      _resetGmActivity();
      const e = outageEnv();
      const { llm, state } = outageLlm();
      setup(e, llm);
      await enterOutage();
      state.down = false;
      let end: () => void;
      if (block === 'gm') end = gmActivityBegin();
      else {
        insertDoc(e, DOC_X, 'other', { gds: 'extracting' });
        beginIngest(DOC_X, 'other');
        end = () => endIngest(DOC_X);
      }
      await advance(PROBE);
      expect(probeCalls(llm)).toBe(0);
      expect(regionAssistStatus()).toBe('cli_unavailable');
      end();
      await advance(PROBE - 1);
      expect(probeCalls(llm)).toBe(0);
      await advance(1);
      expect(probeCalls(llm)).toBe(1);
      expect(regionAssistStatus()).not.toBe('cli_unavailable');
      vi.useRealTimers();
    }
  });

  it('a not_json pause writes no rows; a good probe caches the 3 held regions failed/not_json and asks none of them again', async () => {
    vi.useFakeTimers(FAKE);
    vi.setSystemTime(T0);
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    insertRegions(e, DOC, [{ key: 'a1', cls: 'table', outcome: 'lines_low' }, { key: 'a2', cls: 'table', outcome: 'lines_low' },
      { key: 'a3', cls: 'table', outcome: 'table_medium' }]);
    let regions = 0;
    const llm = llmMock((_n, system) => {
      if (system === PROBE_PROMPT.system) return OK;
      regions++;
      return 'not json';
    });
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(regions).toBe(3);
    expect(regionAssistStatus()).toBe('cli_unavailable');
    expect(answers(e)).toHaveLength(0);
    await advance(PROBE);
    expect(probeCalls(llm)).toBe(1);
    expect(statuses(e)).toEqual(['failed/not_json', 'failed/not_json', 'failed/not_json']);
    expect(regions).toBe(3);
    expect(regionAssistStatus()).not.toBe('cli_unavailable');
  });

  it('a good probe followed by prose answers pauses again with a 2x delay; a region JSON answer resets it to the base', async () => {
    vi.useFakeTimers(FAKE);
    vi.setSystemTime(T0);
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    insertRegions(e, DOC, Array.from({ length: 10 }, (_, i) => ({ key: `r${i}`, cls: 'table', outcome: 'lines_low' })));
    let k = 0;
    const llm = llmMock((_n, system) => {
      if (system === PROBE_PROMPT.system) return OK;
      return k++ === 6 ? answer(F_TABLE) : 'not json';
    });
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(k).toBe(3);
    expect(regionAssistStatus()).toBe('cli_unavailable');
    await advance(PROBE); // good probe; regions 4-6 answer prose -> paused again
    expect(probeCalls(llm)).toBe(1);
    expect(k).toBe(6);
    expect(regionAssistStatus()).toBe('cli_unavailable');
    await advance(2 * PROBE - 1);
    expect(probeCalls(llm)).toBe(1);
    await advance(1); // good probe; region 7 answers JSON (reset), regions 8-10 prose -> paused again
    expect(probeCalls(llm)).toBe(2);
    expect(k).toBe(10);
    expect(regionAssistStatus()).toBe('cli_unavailable');
    await advance(PROBE - 1);
    expect(probeCalls(llm)).toBe(2);
    await advance(1);
    expect(probeCalls(llm)).toBe(3);
    expect(regionAssistStatus()).not.toBe('cli_unavailable');
    expect(statuses(e).filter((x) => x === 'failed/not_json')).toHaveLength(9);
  });

  it('a poison pair is re-opened once per process: bounded region calls across 4 probe periods, rows end failed/cli_error', async () => {
    vi.useFakeTimers(FAKE);
    vi.setSystemTime(T0);
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    const toxic = (dy: number): TextLine[] => [line('Toxin', 60, 110 + dy), line('Vial', 110, 110 + dy), line('Spill', 60, 120 + dy)];
    const ids = insertRegions(e, DOC, [
      { key: 'p1', cls: 'table', outcome: 'lines_low', lines: toxic(0) },
      { key: 'p2', cls: 'table', outcome: 'lines_low', lines: toxic(40) },
      { key: 'g', cls: 'table', outcome: 'lines_low', lines: fLines(80) },
    ]);
    let poison = 0;
    const llm = llmMock((_n, system, user) => {
      if (system === PROBE_PROMPT.system) return OK;
      if (user.includes('Toxin')) {
        poison++;
        return new Error('cli down');
      }
      return answer(F_TABLE);
    });
    setup(e, llm);
    await runPhaseL();
    await settle();
    const step = 5 * 60_000;
    for (let t = 0; t < 4 * LLM_ASSIST_PROBE_MAX_MS; t += step) await advance(step);
    expect(poison).toBeLessThanOrEqual(2 * 2 * LLM_ASSIST_MAX_ATTEMPTS);
    const byHash = new Map(answers(e).map((a) => [a.content_hash, `${a.status}/${a.reason}`]));
    expect(byHash.get(contentHashOf(e, DOC, ids.p1))).toBe('failed/cli_error');
    expect(byHash.get(contentHashOf(e, DOC, ids.p2))).toBe('failed/cli_error');
    expect(byHash.get(contentHashOf(e, DOC, ids.g))).toBe('accepted/null');
    expect(regionAssistStatus()).not.toBe('cli_unavailable');
    expect(reopenOutageFailures(q(e))).toBe(0);
  });

  it('Phase L re-opens only the current-key failed/cli_error row, asks its region, and never re-opens that hash again', async () => {
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    const ids = insertRegions(e, DOC, [
      { key: 'a', cls: 'table', outcome: 'lines_low' }, { key: 'b', cls: 'table', outcome: 'lines_low' },
      { key: 'c', cls: 'table', outcome: 'lines_low' }, { key: 'd', cls: 'table', outcome: 'lines_low' },
    ]);
    const h = (k: string): string => contentHashOf(e, DOC, ids[k]);
    insertRow(e, h('a'), 'failed', 'cli_error');
    insertRow(e, h('b'), 'failed', 'not_json');
    insertRow(e, h('c'), 'rejected', 'row_order');
    insertRow(e, h('d'), 'accepted', null);
    // An older key: the current prompt version under another model.
    insertRow(e, h('d'), 'failed', 'cli_error', 'claude-older');
    const llm = llmMock([answer(F_TABLE)]);
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(1);
    const rows = q(e).prepare('SELECT content_hash, model, status, reason FROM region_llm_answers').all() as Array<{
      content_hash: string; model: string; status: string; reason: string | null; }>;
    const of = (k: string, model: string = CLI_MODEL) => rows.filter((r) => r.content_hash === h(k) && r.model === model).map((r) => `${r.status}/${r.reason}`);
    expect(of('a')).toEqual(['accepted/null']);
    expect(of('b')).toEqual(['failed/not_json']);
    expect(of('c')).toEqual(['rejected/row_order']);
    expect(of('d')).toEqual(['accepted/null']);
    expect(of('d', 'claude-older')).toEqual(['failed/cli_error']);
    // The same hash failing again later in this process is not re-opened.
    q(e).prepare('DELETE FROM region_llm_answers WHERE content_hash = ? AND model = ?').run(h('a'), CLI_MODEL);
    insertRow(e, h('a'), 'failed', 'cli_error');
    expect(reopenOutageFailures(q(e))).toBe(0);
    expect(q(e).prepare('SELECT status || \'/\' || reason FROM region_llm_answers WHERE content_hash = ? AND model = ?').pluck().get(h('a'), CLI_MODEL))
      .toBe('failed/cli_error');
  });

  it('a re-open deletes only the current-key failed/cli_error row: an older-key accepted row of the same hash survives', () => {
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    const ids = insertRegions(e, DOC, [{ key: 'x', cls: 'table', outcome: 'lines_low' }]);
    const hash = contentHashOf(e, DOC, ids.x);
    insertRow(e, hash, 'failed', 'cli_error');
    insertRow(e, hash, 'accepted', null, 'claude-older');
    expect(reopenOutageFailures(q(e))).toBe(1);
    expect(q(e).prepare('SELECT model, status FROM region_llm_answers').all()).toEqual([{ model: 'claude-older', status: 'accepted' }]);
  });

  it('a reset during an in-flight probe: the late reply writes nothing, arms nothing and leaves the new generation alone', async () => {
    const e1 = outageEnv();
    let release1!: (r: Reply) => void;
    const o1 = outageLlm(() => new Promise<Reply>((r) => { release1 = r; }));
    setup(e1, o1.llm);
    await enterOutage();
    await advance(PROBE);
    expect(probeCalls(o1.llm)).toBe(1); // in flight
    _resetRegionAssistForTests();
    expect(vi.getTimerCount()).toBe(0);

    const e2 = makeEnv();
    insertDoc(e2, DOC, NAME);
    insertRegions(e2, DOC, STANDARD);
    let release2!: (r: Reply) => void;
    const o2 = outageLlm(() => new Promise<Reply>((r) => { release2 = r; }));
    setup(e2, o2.llm);
    await enterOutage();
    await advance(PROBE);
    expect(probeCalls(o2.llm)).toBe(1); // the new generation's probe, in flight
    const timers = vi.getTimerCount();

    release1(OK);
    await settle();
    expect(statuses(e1)).toEqual(['failed/cli_error', 'failed/cli_error']);
    expect(o1.state.regions).toBe(6);
    expect(vi.getTimerCount()).toBe(timers);
    expect(regionAssistStatus()).toBe('cli_unavailable');

    o2.state.down = false;
    release2(OK);
    await settle();
    expect(regionAssistStatus()).not.toBe('cli_unavailable');
    expect(statuses(e2)).toEqual(['accepted/null', 'accepted/null']);
    expect(probeCalls(o2.llm)).toBe(1);
  });

  it('a throw inside the probe (takeDayAsk) never rejects: still paused, re-armed, and a later probe recovers', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const e = outageEnv();
      const { llm, state } = outageLlm();
      setup(e, llm);
      await enterOutage();
      state.down = false;
      vi.mocked(takeDayAsk).mockImplementationOnce(() => {
        throw new Error('db locked');
      });
      await advance(PROBE);
      expect(probeCalls(llm)).toBe(0);
      expect(regionAssistStatus()).toBe('cli_unavailable');
      expect(vi.getTimerCount()).toBe(1);
      await advance(PROBE);
      expect(probeCalls(llm)).toBe(1);
      expect(regionAssistStatus()).not.toBe('cli_unavailable');
      await new Promise((r) => setImmediate(r));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

// #436 (plan .omc/02_plans/resolved/issue-436.md Phases 3 and 4; milestone 2026-12-08_issue-436-ralplan-review.md
// advisories 2 and 7): held prose regions, attempts across a recovery, no classification spend while cli_unavailable.
// Expected values come from the plan; fixture text is invented.
describe('#436: held regions, attempts across recovery, classification during an outage', () => {
  const T0 = Date.parse('2026-11-27T10:00:00.000Z');
  const OK = '{"ok":true}';
  const lines3 = (word: string, dy = 0): TextLine[] => [line(word, 60, 110 + dy), line('Cell', 110, 110 + dy), line('Row', 60, 120 + dy)];
  const statusOf = (e: Env, hash: string): string[] =>
    answers(e).filter((a) => a.content_hash === hash).map((a) => `${a.status}/${a.reason}`);

  it('a held prose region is not re-asked when its doc is re-enqueued (backoff) before a JSON answer', async () => {
    vi.useFakeTimers(FAKE);
    vi.setSystemTime(T0);
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    const ids = insertRegions(e, DOC, [
      { key: 'A', cls: 'table', outcome: 'lines_low', lines: lines3('Prosaic') },
      { key: 'B', cls: 'table', outcome: 'lines_low', lines: fLines(80) },
    ]);
    let aAsks = 0;
    let bAsks = 0;
    const llm = llmMock((_n, _system, user) => {
      if (user.includes('Prosaic')) {
        aAsks++;
        return 'not json';
      }
      bAsks++;
      return bAsks === 1 ? new Error('cli down') : answer(F_TABLE);
    });
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect([aAsks, bAsks]).toEqual([1, 1]); // A held (1, no pause), B threw once (backoff 60 s)
    await advance(60_000);
    expect(bAsks).toBe(2);
    expect(aAsks).toBe(1);
    // B's JSON answer flushed the held A.
    expect(statusOf(e, contentHashOf(e, DOC, ids.A))).toEqual(['failed/not_json']);
    expect(statusOf(e, contentHashOf(e, DOC, ids.B))).toEqual(['accepted/null']);
  });

  it('cross-doc: the same text held in DOC_X is still asked in DOC_B, and DOC_B\'s JSON answer is cached accepted', async () => {
    const e = makeEnv();
    insertDoc(e, DOC_X, 'bookx', { uploadedAt: '2026-11-24T00:00:00.000Z' });
    insertDoc(e, DOC_B, 'booky');
    const idsX = insertRegions(e, DOC_X, [{ key: 's', cls: 'table', outcome: 'lines_low', lines: fLines(0) }]);
    const idsB = insertRegions(e, DOC_B, [{ key: 's', cls: 'table', outcome: 'lines_low', lines: fLines(0) }]);
    const hash = contentHashOf(e, DOC_B, idsB.s);
    expect(contentHashOf(e, DOC_X, idsX.s)).toBe(hash); // fixture precondition: one content hash in both docs
    let calls = 0;
    const llm = llmMock(() => (calls++ === 0 ? 'not json' : answer(F_TABLE)));
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(calls).toBe(2);
    expect(statusOf(e, hash)).toEqual(['accepted/null']);
  });

  it('a recovery keeps per-region attempts: a region with 2 throws before the pause is cached failed/cli_error after 1 more call', async () => {
    vi.useFakeTimers(FAKE);
    vi.setSystemTime(T0);
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    insertRegions(e, DOC, STANDARD);
    const state = { down: true };
    let rCalls = 0;
    const llm = llmMock((_n, system, user) => {
      if (system === PROBE_PROMPT.system) return OK;
      if (user.includes('Static')) {
        rCalls++;
        return new Error('cli down');
      }
      return state.down ? new Error('cli down') : answer(F_TABLE);
    });
    setup(e, llm);
    // The S3 outage timeline: a1 throws at 0, 60 s, 300 s (cached); a2 at 300 s, 360 s, 600 s (cached, pause).
    await runPhaseL();
    await settle();
    await advance(60_000);
    await advance(240_000);
    await advance(100_000);
    const s = Date.now() - T0;
    expect(s > 300_000 && s < 540_000).toBe(true); // R's run straddles the pause (open interval, advisory 7)
    insertDoc(e, DOC_X, 'bookx');
    const idsR = insertRegions(e, DOC_X, [{ key: 'r', cls: 'table', outcome: 'lines_low', lines: lines3('Static') }]);
    void scheduleRegionAssist(DOC_X);
    await settle();
    expect(rCalls).toBe(1);
    await advance(60_000);
    expect(rCalls).toBe(2);
    await advance(600_000 - (Date.now() - T0));
    expect(regionAssistStatus()).toBe('cli_unavailable');
    expect(rCalls).toBe(2);
    state.down = false;
    await advance(LLM_ASSIST_PROBE_MS); // good probe: recovery
    expect(regionAssistStatus()).not.toBe('cli_unavailable');
    expect(rCalls).toBe(3);
    expect(statusOf(e, contentHashOf(e, DOC_X, idsR.r))).toEqual(['failed/cli_error']);
    await advance(300_000);
    expect(rCalls).toBe(3);
  });

  it('note (a): an apply while the queue is cli_unavailable makes no classification call and takes no day ask', async () => {
    vi.useFakeTimers(FAKE);
    vi.setSystemTime(T0);
    const e = makeEnv();
    insertDoc(e, DOC_X, 'bookx');
    insertRegions(e, DOC_X, STANDARD);
    const llm = llmMock((_n, system) => (system === PROBE_PROMPT.system ? OK : new Error('cli down')));
    const { classifyLlm } = setup(e, llm);
    await runPhaseL();
    await settle();
    await advance(60_000);
    await advance(240_000);
    await advance(300_000);
    expect(regionAssistStatus()).toBe('cli_unavailable');
    // Seeded after the pause: a real book with an accepted answer for R.
    const b = await realBook(e);
    const dayBefore = dayAsksTotal(e);
    void scheduleRegionAssist(DOC);
    await settle();
    expect(regionRow(e, DOC, b.r.id).outcome).toBe('table_llm'); // the apply ran (step 7 reached)
    expect(_pendingClassificationsForTests()).toHaveLength(0);
    expect(classifyLlm.complete).not.toHaveBeenCalled();
    expect(dayAsksTotal(e)).toBe(dayBefore); // day asks are the probes' only (none yet)
  });
});

// #397 (plan .omc/02_plans/resolved/issue-397.md Phases 1-2, S3, A8b, R1, R2): askability counts encoded lines, the
// stored markdown carries the captions, and Phase L re-opens caption answers an older build marked inapplicable.
// Invented [EXAMPLE] text only.
describe('#397: segments, captions and the caption roll-forward', () => {
  /** One horizontal line `Zed 12 34` with a wide gap before `12` (S1 shape, in points). */
  function splitLine(x: number, baseline: number): TextLine {
    const size = 10;
    const glyphs: Array<[string, number]> = [['Z', x], ['e', x + 6], ['d', x + 12], ['1', x + 50], ['2', x + 55], ['3', x + 64], ['4', x + 69]];
    return {
      seq: seq++, dir: 0, hidden: 0,
      bbox: [T(x), T(baseline - 0.8 * size), T(x + 74), T(baseline + 0.2 * size)],
      text: 'Zed 12 34',
      chars: glyphs.map(([c, gx]) => ({ c, x0: T(gx), x1: T(gx + 5), baseline: T(baseline), size: T(size), flags: 0 })),
    };
  }
  /** Fixture C in points: the title line, then a 2 x 3 table 10 pt apart (like F, rendered as lines). */
  function cLines(): TextLine[] {
    return [line('Example Gizmo Prices', 60, 100), line('Item', 60, 120), line('Cost', 110, 120),
      line('Widget', 60, 130), line('10eb', 110, 130), line('Sprocket', 60, 140), line('20eb', 110, 140)];
  }
  const C_TABLE = ['| Item | Cost |', '| --- | --- |', '| Widget | 10eb |', '| Sprocket | 20eb |'];
  const C_MD = ['Example Gizmo Prices', ...C_TABLE].join('\n');
  const noteOf = (e: Env, id: string): string | null => regionRow(e, DOC, id).llm_note;
  const setInapplicable = (e: Env, id: string): void => {
    q(e).prepare("UPDATE document_picture_regions SET llm_note = 'inapplicable' WHERE document_id = ? AND id = ?").run(DOC, id);
  };

  it('S3: a single split line is never asked; with a second line the region is asked', async () => {
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    insertRegions(e, DOC, [{ key: 'one', cls: 'table', outcome: 'lines_low', lines: [splitLine(60, 110)] }]);
    let llm = llmMock([answer(F_TABLE)]);
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(llm.complete).not.toHaveBeenCalled();
    expect(answers(e)).toEqual([]);

    _resetRegionAssistForTests();
    const e2 = makeEnv();
    insertDoc(e2, DOC, NAME);
    insertRegions(e2, DOC, [{ key: 'two', cls: 'table', outcome: 'lines_low', lines: [splitLine(60, 110), line('Foo', 60, 130)] }]);
    llm = llmMock([answer(F_TABLE)]);
    setup(e2, llm);
    await runPhaseL();
    await settle();
    expect(llm.complete).toHaveBeenCalled();
  });

  it('stores the captions (safeCell) above the table', async () => {
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    const ids = insertRegions(e, DOC, [{ key: 'c', cls: 'table', outcome: 'lines_low', lines: cLines() }]);
    setup(e, llmMock([answer(C_TABLE.join('\n'))]));
    await runPhaseL();
    await settle();
    expect(answers(e)).toEqual([{ content_hash: contentHashOf(e, DOC, ids.c), status: 'accepted', reason: null,
      markdown: 'Example Gizmo Prices\n| Item | Cost |\n| --- | --- |\n| Widget | 10eb |\n| Sprocket | 20eb |' }]);
  });

  it('A8b/R1: Phase L re-opens an inapplicable caption answer and applies it in the same pass', async () => {
    const e = makeEnv();
    const b = await realBook(e, { lines: cLines(), answer: false });
    expect(regionRow(e, DOC, b.r.id).outcome).toMatch(/^(lines_low|table_medium)$/);
    insertAnswerRow(e, hashFromTextLines(b.r.lines), C_MD);
    setInapplicable(e, b.r.id);
    const llm = llmMock([answer(C_TABLE.join('\n'))]);
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(noteOf(e, b.r.id)).toBeNull();
    expect(regionRow(e, DOC, b.r.id).outcome).toBe('table_llm');
    expect(fs.readFileSync(swapPaths(e.dirs, NAME).md.final, 'utf8')).toContain(`${LABEL_P3}\n${C_MD}\n`);
    expect(llm.complete).not.toHaveBeenCalled();
  });

  it('A8b: a v1 table answer and a bad caption stay inapplicable', async () => {
    let e = makeEnv();
    let b = await realBook(e);
    setInapplicable(e, b.r.id);
    setup(e, llmMock([answer(R_TABLE)]));
    expect(reopenCaptionAnswers(q(e))).toBe(0);
    await runPhaseL();
    await settle();
    expect(noteOf(e, b.r.id)).toBe('inapplicable');
    expect(regionRow(e, DOC, b.r.id).outcome).toBe('lines_low');

    _resetRegionAssistForTests();
    indexingSlot._reset();
    e = makeEnv();
    b = await realBook(e, { lines: cLines(), answer: false });
    insertAnswerRow(e, hashFromTextLines(b.r.lines), ['#X', ...C_TABLE].join('\n'));
    setInapplicable(e, b.r.id);
    setup(e, llmMock([answer(C_TABLE.join('\n'))]));
    expect(reopenCaptionAnswers(q(e))).toBe(0);
    await runPhaseL();
    await settle();
    expect(noteOf(e, b.r.id)).toBe('inapplicable');
  });

  it('a caption answer of a region whose kept hash differs is not re-opened', async () => {
    const e = makeEnv();
    const b = await realBook(e, { lines: cLines(), answer: false });
    insertAnswerRow(e, hashFromTextLines(b.r.lines), C_MD);
    setInapplicable(e, b.r.id);
    q(e).prepare('UPDATE document_picture_regions SET kept_hash = ? WHERE document_id = ? AND id = ?').run('f'.repeat(64), DOC, b.r.id);
    expect(reopenCaptionAnswers(q(e))).toBe(0);
    expect(noteOf(e, b.r.id)).toBe('inapplicable');
  });

  it('R2: a re-opened caption answer whose ink does not match the block ends inapplicable again after one pass', async () => {
    const e = makeEnv();
    const b = await realBook(e, { lines: cLines(), answer: false });
    insertAnswerRow(e, hashFromTextLines(b.r.lines), ['Example Gizmo Pricesx', ...C_TABLE].join('\n'));
    setInapplicable(e, b.r.id);
    setup(e, llmMock([answer(C_TABLE.join('\n'))]));
    expect(reopenCaptionAnswers(q(e))).toBe(1);
    expect(noteOf(e, b.r.id)).toBeNull();
    setInapplicable(e, b.r.id);
    await runPhaseL();
    await settle();
    expect(noteOf(e, b.r.id)).toBe('inapplicable');
    expect(regionRow(e, DOC, b.r.id).outcome).not.toBe('table_llm');
  });
});

// #397 Phase 3 (plan .omc/02_plans/resolved/issue-397.md, Phase 3 success criteria): PROMPT_VERSION 2 re-asks the
// rejected and failed v1 regions once; an accepted v1 answer is never re-asked and keeps applying.
describe('#397 Phase 3: the v2 re-ask', () => {
  it('asks exactly the 2 non-accepted v1 hashes once; the accepted v1 answer is untouched; a second pass asks nothing', async () => {
    expect(PROMPT_VERSION).toBe(2);
    const e = makeEnv();
    const sha = 'c'.repeat(64);
    insertDoc(e, DOC, NAME, { sha });
    const ids = insertRegions(e, DOC, [
      { key: 'rej', cls: 'table', outcome: 'lines_low' },
      { key: 'fail', cls: 'table', outcome: 'lines_low' },
      { key: 'acc', cls: 'table', outcome: 'lines_low' },
    ]);
    const h = (k: string): string => contentHashOf(e, DOC, ids[k]);
    const seed = q(e).prepare(
      "INSERT INTO region_llm_answers (content_hash, prompt_version, model, status, markdown, reason, created_at) VALUES (?, 1, ?, ?, ?, ?, '2026-11-25T00:00:00.000Z')",
    );
    seed.run(h('rej'), CLI_MODEL, 'rejected', null, 'cell_order');
    seed.run(h('fail'), CLI_MODEL, 'failed', null, 'cli_error');
    seed.run(h('acc'), CLI_MODEL, 'accepted', F_SWAPPED, null);
    const llm = llmMock([answer(F_TABLE)]);
    setup(e, llm);
    await runPhaseL();
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(2);
    expect(docAsks(e, DOC)).toBe(2);
    const v2 = q(e).prepare("SELECT content_hash FROM region_llm_answers WHERE prompt_version = 2 AND status = 'accepted' ORDER BY content_hash").pluck().all();
    expect(v2).toEqual([h('rej'), h('fail')].sort());
    expect(q(e).prepare('SELECT prompt_version, status, markdown FROM region_llm_answers WHERE content_hash = ?').all(h('acc')))
      .toEqual([{ prompt_version: 1, status: 'accepted', markdown: F_SWAPPED }]);
    const acc = overlayRows(q(e), { pdfSha: sha }).find((r) => r.regionId === ids.acc);
    expect(acc?.markdown).toBe(F_SWAPPED);

    await runPhaseL();
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(2);
    expect(docAsks(e, DOC)).toBe(2);
  });
});

// #673: one rejected answer no longer decides a region: it is asked again, at most 3 times in all.
describe('#673: a guard-rejected region is asked again', () => {
  const T0 = Date.parse('2026-11-27T10:00:00.000Z');
  const ONE: SynthRegion[] = [{ key: 'a', cls: 'table', outcome: 'lines_low' }];
  const TWO: SynthRegion[] = [...ONE, { key: 'b', cls: 'table', outcome: 'lines_low', lines: r2Lines() }];
  const GOOD = answer(F_TABLE);
  const BAD = answer(F_SWAPPED);
  const isB = (user: string): boolean => user.includes('Dice');
  const asked = (llm: ReturnType<typeof llmMock>): string =>
    llm.complete.mock.calls.filter((c) => c[0] !== PROBE_PROMPT.system).map((c) => (isB(c[1]) ? 'B' : 'A')).join('');
  const statuses = (e: Env): string[] => answers(e).map((a) => `${a.status}/${a.reason}`);
  function docEnv(regions: SynthRegion[]): { e: Env; ids: Record<string, string> } {
    const e = makeEnv();
    insertDoc(e, DOC, NAME);
    return { e, ids: insertRegions(e, DOC, regions) };
  }
  async function start(e: Env, llm: ReturnType<typeof llmMock>): Promise<void> {
    setup(e, llm);
    await runPhaseL();
    await settle();
  }

  it('a good second answer is accepted; both asks are paid', async () => {
    const { e } = docEnv(ONE);
    const llm = llmMock([BAD, GOOD]);
    await start(e, llm);
    expect(statuses(e)).toEqual(['accepted/null']);
    expect(llm.complete).toHaveBeenCalledTimes(2);
    expect(docAsks(e, DOC)).toBe(2);
    expect(dayAsksTotal(e)).toBe(2);
  });

  it('three rejected answers are cached once, with the last reason, and never asked again', async () => {
    const { e } = docEnv(ONE);
    const llm = llmMock([BAD, BAD, answer('no table here')]);
    await start(e, llm);
    expect(llm.complete).toHaveBeenCalledTimes(3);
    expect(statuses(e)).toEqual(['rejected/not_single_table']);
    await scheduleRegionAssist(DOC);
    await settle();
    expect(llm.complete).toHaveBeenCalledTimes(3);
  });

  it('every region gets its first ask before any gets another one', async () => {
    const { e } = docEnv(TWO);
    const llm = llmMock((n, _s, user) => (isB(user) ? answer(R2_TABLE) : n === 0 ? BAD : GOOD));
    await start(e, llm);
    expect(asked(llm)).toBe('ABA');
    expect(statuses(e)).toEqual(['accepted/null', 'accepted/null']);
  });

  it('two regions with the same text share the three tries', async () => {
    const { e } = docEnv([{ ...ONE[0], lines: fLines() }, { ...ONE[0], key: 'twin', lines: fLines() }]);
    const llm = llmMock([BAD]);
    await start(e, llm);
    expect(llm.complete).toHaveBeenCalledTimes(3);
    expect(statuses(e)).toEqual(['rejected/row_order']);
  });

  it('the per-document cap still ends the asks', async () => {
    process.env.LLM_ASSIST_MAX_ASKS_PER_DOC = '2';
    const { e } = docEnv(ONE);
    const llm = llmMock([BAD]);
    await start(e, llm);
    expect(llm.complete).toHaveBeenCalledTimes(2);
    expect(answers(e)).toEqual([]);
    expect(regionAssistStatus()).toBe('budget');
  });

  it('the per-day cap defers the third try to the next UTC day; the count continues', async () => {
    process.env.LLM_ASSIST_MAX_ASKS_PER_DAY = '2';
    vi.useFakeTimers(FAKE);
    vi.setSystemTime(new Date('2026-11-27T23:00:00.000Z'));
    const { e } = docEnv(ONE);
    const llm = llmMock([BAD]);
    await start(e, llm);
    expect(llm.complete).toHaveBeenCalledTimes(2);
    expect(answers(e)).toEqual([]);
    await advance(3_600_000);
    expect(llm.complete).toHaveBeenCalledTimes(3);
    expect(statuses(e)).toEqual(['rejected/row_order']);
  });

  it('GM chat between two tries pauses the queue; the count continues after it', async () => {
    vi.useFakeTimers(FAKE);
    vi.setSystemTime(T0);
    const { e } = docEnv(ONE);
    let end: () => void = noop;
    const llm = llmMock((n) => {
      if (n === 0) end = gmActivityBegin();
      return BAD;
    });
    await start(e, llm);
    expect(llm.complete).toHaveBeenCalledTimes(1);
    expect(regionAssistStatus()).toBe('paused');
    end();
    await advance(119_000);
    expect(llm.complete).toHaveBeenCalledTimes(1);
    await advance(1_000);
    expect(llm.complete).toHaveBeenCalledTimes(3);
    expect(statuses(e)).toEqual(['rejected/row_order']);
  });

  it('after a pause a region never asked goes before a rejected one', async () => {
    vi.useFakeTimers(FAKE);
    vi.setSystemTime(T0);
    const { e } = docEnv(TWO);
    let end: () => void = noop;
    const llm = llmMock((n, _s, user) => {
      if (n === 0) end = gmActivityBegin();
      return isB(user) ? answer(R2_TABLE) : n === 0 ? BAD : GOOD;
    });
    await start(e, llm);
    expect(asked(llm)).toBe('A');
    end();
    await advance(120_000);
    expect(asked(llm)).toBe('ABA');
    expect(statuses(e)).toEqual(['accepted/null', 'accepted/null']);
  });

  it('an outage neither renews nor uses the tries (#436)', async () => {
    vi.useFakeTimers(FAKE);
    vi.setSystemTime(T0);
    const { e, ids } = docEnv(TWO);
    let down = false;
    let aAsks = 0;
    const llm = llmMock((_n, system, user) => {
      if (system === PROBE_PROMPT.system) return '{"ok":true}';
      if (down) return new Error('cli down');
      if (isB(user)) return answer(F_TABLE); // not B's own text: rejected too
      aAsks++;
      return BAD;
    });
    // A and B are each rejected twice (ABAB), then the CLI goes down.
    const complete = llm.complete.getMockImplementation()!;
    llm.complete.mockImplementation(async (s: string, u: string) => {
      const r = await complete(s, u);
      if (asked(llm).length === 4) down = true;
      return r;
    });
    await start(e, llm);
    expect(asked(llm).slice(0, 4)).toBe('ABAB');
    await advance(60_000);
    await advance(240_000);
    await advance(300_000);
    expect(regionAssistStatus()).toBe('cli_unavailable');
    expect(statuses(e)).toEqual(['failed/cli_error', 'failed/cli_error']);
    down = false;
    llm.complete.mockImplementation(complete);
    const before = asked(llm);
    await advance(LLM_ASSIST_PROBE_MS);
    expect([...asked(llm).slice(before.length)].sort().join('')).toBe('AB'); // exactly one more ask per region
    expect(aAsks).toBe(3);
    expect(answers(e).find((a) => a.content_hash === contentHashOf(e, DOC, ids.a))).toMatchObject({ status: 'rejected', reason: 'row_order' });
  });

  it('prose on a second try is held as before: nothing is cached', async () => {
    const { e } = docEnv(ONE);
    const llm = llmMock([BAD, 'not json']);
    await start(e, llm);
    expect(llm.complete).toHaveBeenCalledTimes(2);
    expect(answers(e)).toEqual([]);
    expect(regionAssistStatus()).toBe('idle');
  });

  it('a CLI error on a second try backs off, then the count continues', async () => {
    vi.useFakeTimers(FAKE);
    vi.setSystemTime(T0);
    const { e } = docEnv(ONE);
    const llm = llmMock([BAD, new Error('cli down'), BAD, BAD]);
    await start(e, llm);
    expect(llm.complete).toHaveBeenCalledTimes(2);
    await advance(60_000);
    expect(llm.complete).toHaveBeenCalledTimes(4);
    expect(statuses(e)).toEqual(['rejected/row_order']);
  });

  it('a document deleted during a rejected answer is not asked again [guard]', async () => {
    const { e } = docEnv(ONE);
    const llm = llmMock(() => {
      beginDelete(DOC, NAME);
      return BAD;
    });
    await start(e, llm);
    expect(llm.complete).toHaveBeenCalledTimes(1);
    expect(answers(e)).toEqual([]);
  });

  it('an accepted table over the size cap is cached at once: size is not a bad draw [guard]', async () => {
    // 40 columns, 700 one-cell rows: a short answer whose padded table is over 64 KiB
    const head = Array.from({ length: 40 }, (_, i) => `h${i}`);
    const first = Array.from({ length: 700 }, (_, i) => `r${i}`);
    const lines = [...head.map((h, i) => line(h, 50 + i * 20, 100)), ...first.map((t, i) => line(t, 50, 115 + i))];
    const { e } = docEnv([{ ...ONE[0], lines }]);
    const md = [`| ${head.join(' | ')} |`, `|${'---|'.repeat(40)}`, ...first.map((t) => `| ${t} |`)].join('\n');
    const llm = llmMock([answer(md)]);
    await start(e, llm);
    expect(llm.complete).toHaveBeenCalledTimes(1);
    expect(statuses(e)).toEqual(['rejected/too_large']);
  });
});
