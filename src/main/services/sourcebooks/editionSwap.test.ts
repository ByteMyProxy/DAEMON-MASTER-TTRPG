// Tests for #273 (plan .omc/02_plans/resolved/issue-273.md P5 §5.5, appendix §D). Expected values come from the
// plan, not from the code. Fixtures are synthetic: no RTG text.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'crypto';
import nodeFs from 'fs';
import os from 'os';
import path from 'path';
import type Database from 'better-sqlite3';
import { DatabaseService } from '../database/sqlite.js';
import { markdownFileHash } from '../markdown/MarkdownExtractor.js';
import { ConflictError } from '../../../shared/errors.js';
import * as extractionGuard from '../../utils/extractionGuard.js';
import { FifoSlot } from '../../utils/isolatedChild.js';
import { OCR_ENGINE_KEY } from '../recovery/ocr/version.js';
import {
  abortSwap, claimSwap, cleanupVectors, replayJournalSync, rollForward, runJournalCleanups, runSwap, selectOldId, swapInFlight,
  SWAP_NAME_CONFLICT_ERROR, type JournalRow, type SwapDeps, type SwapFs, type SwapGuards, type SwapInput,
} from './editionSwap.js';

const NAME = 'synthetic-book';
const OLD = '11111111-1111-4111-8111-111111111111';
const NEW = '22222222-2222-4222-8222-222222222222';
const PREV = '33333333-3333-4333-8333-333333333333';
const OTHER = '44444444-4444-4444-8444-444444444444';
const DISP = '55555555-5555-4555-8555-555555555555';
const OLD_SHA = 'a'.repeat(64);
const NEW_SHA = 'b'.repeat(64);
const NONCE = '0123456789abcdef';
const OLD_MD = '## Page 1\nold edition text one\n\nold edition text two\n\nold edition text three\n';
const NEW_MD = '## Page 1\nnew edition text one\n\nnew edition text two\n';

let tmp: string;
let dbs: DatabaseService;
let raw: Database.Database;
let dirs: { cacheDir: string; stagingDir: string; expansionsDir: string; pdfDir: string };

const read = (p: string) => nodeFs.readFileSync(p, 'utf-8');
const exists = (p: string) => nodeFs.existsSync(p);
const cache = (f: string) => path.join(dirs.cacheDir, f); // nosemgrep: path-join-resolve-traversal -- test helper over the test temp dir, literal file names
const staging = (f: string) => path.join(dirs.stagingDir, f); // nosemgrep: path-join-resolve-traversal -- test helper over the test temp dir, literal file names
const pdf = (f: string) => path.join(dirs.pdfDir, f); // nosemgrep: path-join-resolve-traversal -- test helper over the test temp dir, literal file names
const TMP_FILES = () => [
  cache(`${NAME}.docling.md.tmp`), cache(`${NAME}.textlayer.json.gz.tmp`), cache(`${NAME}.regions.json.tmp`),
  cache(`${NAME}.md.tmp`), staging(`${NAME}.md.tmp`),
];

function insertRow(id: string, over: Record<string, unknown> = {}): void {
  const row = {
    id, scope: 'global', source_name: NAME, filename: 'synthetic.pdf', file_hash: null, uploaded_at: '2026-01-01T00:00:00.000Z',
    status: 'ready', md_cache_path: null, pdf_source_hash: null, enabled: 1, game_data_status: 'extraction_complete', ...over,
  };
  raw.prepare(
    `INSERT INTO documents (id, scope, source_name, filename, file_hash, uploaded_at, status, md_cache_path, pdf_source_hash, enabled, game_data_status)
     VALUES (@id, @scope, @source_name, @filename, @file_hash, @uploaded_at, @status, @md_cache_path, @pdf_source_hash, @enabled, @game_data_status)`,
  ).run(row);
}

function insertChunks(docId: string, n: number): void {
  const ins = raw.prepare(
    "INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count) VALUES (?, ?, ?, 'x', 1, 1, 0)",
  );
  for (let i = 0; i < n; i++) ins.run(`${docId}-c${i}`, docId, i);
}

/** The old edition: row, 3 chunks (3 vectors), companions, staging and the kept PDF. */
function seedOld(over: Record<string, unknown> = {}): void {
  insertRow(OLD, { file_hash: markdownFileHash(OLD_MD), md_cache_path: `${NAME}.md`, pdf_source_hash: OLD_SHA, ...over });
  insertChunks(OLD, 3);
  vectors.counts.set(OLD, 3);
  nodeFs.writeFileSync(cache(`${NAME}.md`), OLD_MD);
  nodeFs.writeFileSync(cache(`${NAME}.docling.md`), 'old-docling');
  nodeFs.writeFileSync(cache(`${NAME}.textlayer.json.gz`), 'old-gz');
  nodeFs.writeFileSync(cache(`${NAME}.regions.json`), JSON.stringify({ format: 1, pdf_sha256: OLD_SHA, nonce: NONCE }));
  nodeFs.writeFileSync(staging(`${NAME}.md`), OLD_MD);
  nodeFs.writeFileSync(pdf(`${OLD_SHA}.pdf`), 'old-pdf');
}

function journal(): JournalRow[] {
  return raw.prepare('SELECT * FROM swap_journal').all() as JournalRow[];
}

function rows(): Array<{ id: string; status: string; enabled: number; game_data_status: string; pdf_source_hash: string | null; file_hash: string | null; md_cache_path: string | null }> {
  return raw.prepare("SELECT * FROM documents WHERE source_name = ? ORDER BY id").all(NAME) as ReturnType<typeof rows>;
}

function sidecar(): Record<string, unknown> {
  return JSON.parse(read(cache(`${NAME}.regions.json`))) as Record<string, unknown>;
}

// ---------------------------------------------------------------------------------------------------------------
// Fakes at the declared seams
// ---------------------------------------------------------------------------------------------------------------

const vectors = {
  counts: new Map<string, number>(),
  removeCalls: [] as string[],
  vectorizeCalls: [] as string[],
  failRemove: false,
  failVectorize: false,
  onRemove: null as null | ((id: string) => void),
  onVectorize: null as null | ((id: string) => void),
  reset() {
    this.counts.clear(); this.removeCalls = []; this.vectorizeCalls = [];
    this.failRemove = false; this.failVectorize = false; this.onRemove = null; this.onVectorize = null;
  },
  async removeVectorsByDocumentId(_t: unknown, id: string) {
    this.onRemove?.(id);
    this.removeCalls.push(id);
    if (this.failRemove) throw new Error('chroma down');
    this.counts.delete(id);
  },
  async vectorizeDocument(_t: unknown, id: string, chunks: unknown[]) {
    this.onVectorize?.(id);
    this.vectorizeCalls.push(id);
    if (this.failVectorize) throw new Error('chroma down');
    this.counts.set(id, chunks.length);
    raw.prepare("UPDATE documents SET status = 'ready' WHERE id = ?").run(id);
  },
};

/** pdfStore fake (appendix §G): refcount, `copied` flag, unlink when unreferenced. */
const pdfStore = {
  refs: new Map<string, number>(),
  copied: new Set<string>(),
  reset() { this.refs.clear(); this.copied.clear(); },
  stage(sha: string) {
    this.refs.set(sha, (this.refs.get(sha) ?? 0) + 1);
    if (!exists(pdf(`${sha}.pdf`))) { nodeFs.writeFileSync(pdf(`${sha}.pdf.tmp`), 'new-pdf'); this.copied.add(sha); }
  },
  renameTmp(sha: string) {
    if (this.copied.has(sha) && exists(pdf(`${sha}.pdf.tmp`)) && !exists(pdf(`${sha}.pdf`))) {
      nodeFs.renameSync(pdf(`${sha}.pdf.tmp`), pdf(`${sha}.pdf`));
    }
  },
  canCommit(sha: string) { return exists(pdf(`${sha}.pdf`)) || this.copied.has(sha); },
  release(sha: string) { this.refs.set(sha, (this.refs.get(sha) ?? 0) - 1); },
  releaseIfUnreferenced(sha: string) {
    if ((this.refs.get(sha) ?? 0) > 0) return;
    if (raw.prepare('SELECT 1 FROM documents WHERE pdf_source_hash = ?').get(sha)) return;
    for (const f of [pdf(`${sha}.pdf`), pdf(`${sha}.pdf.tmp`)]) if (exists(f)) nodeFs.unlinkSync(f);
    this.copied.delete(sha);
  },
};

interface Harness {
  deps: SwapDeps;
  outcomes: Map<string, { outcome: string; kept_id: string }>;
  processCalls: Array<Record<string, unknown>>;
  selfTestCalls: Array<{ id: string; opts: Record<string, unknown> }>;
  extractCalls: Array<{ id: string; stagingPath: string }>;
  convertCalls: number;
  logs: string[];
  reads: string[];
  events: string[];
}

interface HarnessOpts {
  derivedMd?: string;
  textlayerStatus?: 'ok' | 'partial';
  convert?: 'ok' | 'busy' | 'throw';
  selfTest?: string;
  beforeSelfTest?: () => void;
  processThrows?: Error;
  fs?: Partial<SwapFs>;
  guards?: Partial<SwapGuards>;
  onConvert?: () => void;
  recordThrows?: boolean;
}

function harness(o: HarnessOpts = {}): Harness {
  const h: Harness = {
    outcomes: new Map(), processCalls: [], selfTestCalls: [], extractCalls: [], convertCalls: 0, logs: [], reads: [], events: [],
    deps: undefined as unknown as SwapDeps,
  };
  const fsWrap: SwapFs = {
    existsSync: nodeFs.existsSync,
    renameSync: nodeFs.renameSync,
    unlinkSync: nodeFs.unlinkSync,
    writeFileSync: nodeFs.writeFileSync,
    statSync: nodeFs.statSync,
    readFileSync: ((p: nodeFs.PathOrFileDescriptor, enc?: unknown) => {
      h.reads.push(String(p));
      return nodeFs.readFileSync(p, enc as BufferEncoding);
    }) as SwapFs['readFileSync'],
    ...o.fs,
  };
  h.deps = {
    db: dbs,
    dirs,
    fs: fsWrap,
    guards: { ...extractionGuard, ...o.guards },
    log: (line) => h.logs.push(line),
    pdfStore,
    vectors,
    recordOutcome: (id, entry) => {
      h.events.push(`record:${entry.outcome}`);
      if (o.recordThrows) throw new Error('record failed');
      h.outcomes.set(id, entry);
    },
    convert: async ({ newId, name, newPdfSha }) => {
      h.convertCalls++;
      o.onConvert?.();
      if (o.convert === 'throw') throw new Error('docling failed');
      if (o.convert === 'busy') return { status: 'busy' };
      pdfStore.stage(newPdfSha);
      const md = o.derivedMd ?? NEW_MD;
      nodeFs.writeFileSync(cache(`${name}.docling.md.tmp`), 'new-docling');
      nodeFs.writeFileSync(cache(`${name}.textlayer.json.gz.tmp`), 'new-gz');
      nodeFs.writeFileSync(cache(`${name}.regions.json.tmp`), JSON.stringify({
        format: 1, pdf_sha256: newPdfSha, nonce: NONCE, textlayer_status: o.textlayerStatus ?? 'ok',
      }));
      nodeFs.writeFileSync(cache(`${name}.md.tmp`), md);
      nodeFs.writeFileSync(staging(`${name}.md.tmp`), md);
      return {
        status: 'ok', textlayerStatus: o.textlayerStatus ?? 'ok', nonce: NONCE,
        writeRegionRows: (docId: string) => {
          raw.prepare('DELETE FROM document_picture_regions WHERE document_id = ?').run(docId);
          raw.prepare(
            `INSERT INTO document_picture_regions (document_id, id, page, ordinal, bbox_json, class, outcome, placement,
               features_json, recovery_version) VALUES (?, ?, 1, 0, '[0,0,1,1]', 'table', 'table_high', 'token', '{}', 1)`,
          ).run(docId, 'c'.repeat(64));
          void newId;
        },
      };
    },
    markdownExtractor: { processUpload: (async (
      scope: string, campaignId: string | null, sourceName: string, filePath: string, filename: string, size: number,
      id: string, opts: { blockNonce: string | null; markdownText: string; leaveStatus: boolean },
    ) => {
      const input = { scope, campaignId, sourceName, filePath, filename, size, id, ...opts };
      h.processCalls.push(input);
      if (o.processThrows) throw o.processThrows;
      const parts = input.markdownText.split('\n\n');
      const ins = raw.prepare(
        "INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count) VALUES (?, ?, ?, ?, 1, 1, 0)",
      );
      parts.forEach((c, i) => ins.run(`${input.id}-c${i}`, input.id, i, c));
      raw.prepare('UPDATE documents SET file_hash = ?, status = ?, page_count = 1 WHERE id = ?')
        .run(markdownFileHash(input.markdownText), input.leaveStatus ? 'chunking' : 'ready', input.id);
      return { document: {}, chunks: parts.map((content, i) => ({ id: `${input.id}-c${i}`, content })) } as never;
    }) as never },
    indexingSlot: new FifoSlot('testIndexingSlot', 60_000),
    runSelfTest: async (id, opts) => {
      h.selfTestCalls.push({ id, opts: { ...opts } });
      o.beforeSelfTest?.();
      return { result: o.selfTest ?? 'passed' };
    },
    extract: async (id, stagingPath) => { h.extractCalls.push({ id, stagingPath }); },
  };
  return h;
}

const INPUT: SwapInput = { newId: NEW, name: NAME, oldId: OLD, newPdfSha: NEW_SHA, filename: 'synthetic.pdf', fileSizeBytes: 1234 };

/** A swap that reached `tested` (or another phase) without running it: both rows, every `.tmp`, the journal row. */
function seedSwapState(phase: JournalRow['phase'], opts: { oldPresent?: boolean; newPresent?: boolean; tmps?: boolean } = {}): void {
  if (opts.oldPresent !== false) seedOld();
  if (opts.newPresent !== false) {
    insertRow(NEW, { file_hash: markdownFileHash(NEW_MD), uploaded_at: '2026-02-01T00:00:00.000Z' });
    insertChunks(NEW, 2);
    vectors.counts.set(NEW, 2);
  }
  if (opts.tmps !== false) {
    nodeFs.writeFileSync(cache(`${NAME}.docling.md.tmp`), 'new-docling');
    nodeFs.writeFileSync(cache(`${NAME}.textlayer.json.gz.tmp`), 'new-gz');
    nodeFs.writeFileSync(cache(`${NAME}.regions.json.tmp`), JSON.stringify({ format: 1, pdf_sha256: NEW_SHA, nonce: NONCE }));
    nodeFs.writeFileSync(cache(`${NAME}.md.tmp`), NEW_MD);
    nodeFs.writeFileSync(staging(`${NAME}.md.tmp`), NEW_MD);
    nodeFs.writeFileSync(pdf(`${NEW_SHA}.pdf.tmp`), 'new-pdf');
    pdfStore.copied.add(NEW_SHA);
  }
  raw.prepare('INSERT INTO swap_journal (name, old_id, new_id, new_pdf_sha, phase, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(NAME, OLD, NEW, NEW_SHA, phase, '2026-02-01T00:00:00.000Z');
}

function journalRowOf(): JournalRow {
  return journal()[0];
}

beforeEach(() => {
  tmp = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'swap-'));
  dirs = {
    cacheDir: path.join(tmp, 'sourcebook-md'),
    expansionsDir: path.join(tmp, 'expansions'),
    stagingDir: path.join(tmp, 'expansions', 'staging'),
    pdfDir: path.join(tmp, 'pdfs'),
  };
  for (const d of Object.values(dirs)) nodeFs.mkdirSync(d, { recursive: true });
  dbs = new DatabaseService(path.join(tmp, 'db.sqlite'));
  raw = dbs.getDatabase();
  vectors.reset();
  pdfStore.reset();
});

afterEach(() => {
  for (const id of [OLD, NEW, PREV, OTHER, DISP]) {
    while (extractionGuard.isIngesting(id)) extractionGuard.endIngest(id);
  }
  dbs.close();
  nodeFs.rmSync(tmp, { recursive: true, force: true });
});

describe('edition swap (#273 P5, Opus E)', () => {
  it("inserts a swap_journal row with phase 'building' in the same transaction as the new placeholder row (no .swap.json file is written)", async () => {
    seedOld();
    let atConvert: { journal: JournalRow[]; newRow: unknown } | null = null;
    const h = harness({ onConvert: () => { atConvert = { journal: journal(), newRow: raw.prepare('SELECT id FROM documents WHERE id = ?').get(NEW) }; } });
    await runSwap(h.deps, INPUT);
    expect(atConvert!.journal).toMatchObject([{ name: NAME, old_id: OLD, new_id: NEW, new_pdf_sha: NEW_SHA, phase: 'building' }]);
    expect(atConvert!.newRow).toEqual({ id: NEW });
    const all = (d: string): string[] => nodeFs.readdirSync(d, { recursive: true }).map(String);
    expect([...all(dirs.cacheDir), ...all(dirs.expansionsDir), ...all(dirs.pdfDir)].filter((f) => f.includes('.swap.json'))).toEqual([]);

    // Same transaction: a failing journal INSERT leaves no placeholder row either.
    raw.exec('DELETE FROM swap_journal');
    raw.exec("CREATE TRIGGER no_journal BEFORE INSERT ON swap_journal BEGIN SELECT RAISE(ABORT, 'x'); END");
    const h2 = harness();
    const out = await runSwap(h2.deps, { ...INPUT, newId: OTHER });
    expect(out).toBe('rejected_error');
    expect(raw.prepare('SELECT 1 FROM documents WHERE id = ?').get(OTHER)).toBeUndefined();
    expect(h2.convertCalls).toBe(0);
  });

  it('vectorises the new row from the in-memory derived md and never reads md_cache_path', async () => {
    seedOld();
    let mdCacheAtVectorize: unknown = 'unset';
    vectors.onVectorize = (id) => {
      mdCacheAtVectorize = (raw.prepare('SELECT md_cache_path FROM documents WHERE id = ?').get(id) as { md_cache_path: string | null }).md_cache_path;
    };
    const h = harness();
    expect(await runSwap(h.deps, INPUT)).toBe('swapped');
    expect(h.processCalls).toHaveLength(1);
    expect(h.processCalls[0].markdownText).toBe(NEW_MD);
    expect(mdCacheAtVectorize).toBeNull();
    expect(h.reads).not.toContain(cache(`${NAME}.md`));
  });

  it('a failed self-test aborts: the new row, its vectors and its .tmp files are deleted; the old row, files and vectors are unchanged; the swap_journal row is deleted', async () => {
    seedOld();
    const oldRowBefore = raw.prepare('SELECT * FROM documents WHERE id = ?').get(OLD);
    const h = harness({ selfTest: 'failed' });
    expect(await runSwap(h.deps, INPUT)).toBe('rejected_selftest');
    expect(raw.prepare('SELECT 1 FROM documents WHERE id = ?').get(NEW)).toBeUndefined();
    expect(vectors.counts.has(NEW)).toBe(false);
    for (const f of TMP_FILES()) expect(exists(f)).toBe(false);
    expect(exists(pdf(`${NEW_SHA}.pdf.tmp`))).toBe(false);
    expect(exists(pdf(`${NEW_SHA}.pdf`))).toBe(false);
    expect(raw.prepare('SELECT * FROM documents WHERE id = ?').get(OLD)).toEqual(oldRowBefore);
    expect(read(cache(`${NAME}.md`))).toBe(OLD_MD);
    expect(read(cache(`${NAME}.docling.md`))).toBe('old-docling');
    expect(read(staging(`${NAME}.md`))).toBe(OLD_MD);
    expect(exists(pdf(`${OLD_SHA}.pdf`))).toBe(true);
    expect(vectors.counts.get(OLD)).toBe(3);
    expect(journal()).toEqual([]);
  });

  it("a self-test that could not get indexingSlot ('busy') aborts as rejected_busy, not rejected_selftest (security run-3)", async () => {
    seedOld();
    const h = harness({ selfTest: 'busy' });
    expect(await runSwap(h.deps, INPUT)).toBe('rejected_busy');
    expect(raw.prepare('SELECT 1 FROM documents WHERE id = ?').get(NEW)).toBeUndefined();
    expect(journal()).toEqual([]);
  });

  it("a failed self-test records last_upload 'rejected_selftest' in the old sidecar and calls runSelfTest with retry:false", async () => {
    seedOld();
    const h = harness({ selfTest: 'failed' });
    await runSwap(h.deps, INPUT);
    expect(sidecar()).toMatchObject({ pdf_sha256: OLD_SHA, last_upload: 'rejected_selftest' });
    expect(h.selfTestCalls).toHaveLength(1);
    expect(h.selfTestCalls[0]).toMatchObject({ id: NEW, opts: { retry: false } });
  });

  it("aborts with 'rejected_busy' when isDeleting(oldId), isDeletingName, isIngesting(oldId) or rejectIfExtracting fires at the commit block", async () => {
    const cases: Array<{ label: string; opts: HarnessOpts; undo?: () => void }> = [
      { label: 'isDeleting(oldId)', opts: { guards: { isDeleting: (id: string) => id === OLD } } },
      { label: 'isDeletingName', opts: { beforeSelfTest: () => extractionGuard.beginDelete(OTHER, NAME) }, undo: () => extractionGuard.endDelete(OTHER, NAME) },
      { label: 'isIngesting(oldId)', opts: { beforeSelfTest: () => extractionGuard.beginIngest(OLD, 'elsewhere') }, undo: () => extractionGuard.endIngest(OLD) },
      { label: 'rejectIfExtracting', opts: { beforeSelfTest: () => raw.prepare("UPDATE documents SET game_data_status = 'extracting' WHERE id = ?").run(OLD) } },
    ];
    for (const c of cases) {
      raw.exec('DELETE FROM swap_journal; DELETE FROM documents;');
      vectors.reset();
      pdfStore.reset();
      seedOld();
      const h = harness(c.opts);
      const out = await runSwap(h.deps, INPUT);
      c.undo?.();
      expect({ label: c.label, out }).toEqual({ label: c.label, out: 'rejected_busy' });
      expect(rows().map((r) => r.id)).toEqual([OLD]);
      expect(sidecar().last_upload).toBe('rejected_busy');
    }
  });

  it("a throw in steps 1-4 (converter throws, vectorize with Chroma down, ConflictError) goes to ABORT with last_upload 'rejected_error': 0 rows with status 'error', the old row unchanged, the import outer catch never runs", async () => {
    const cases: Array<{ label: string; opts: HarnessOpts; before?: () => void }> = [
      { label: 'converter', opts: { convert: 'throw' } },
      { label: 'vectorize', opts: {}, before: () => { vectors.failVectorize = true; } },
      { label: 'conflict', opts: { processThrows: new ConflictError('duplicate') } },
    ];
    for (const c of cases) {
      raw.exec('DELETE FROM swap_journal; DELETE FROM documents;');
      vectors.reset();
      pdfStore.reset();
      seedOld();
      const before = raw.prepare('SELECT * FROM documents WHERE id = ?').get(OLD);
      c.before?.();
      const h = harness(c.opts);
      // Resolves (never rejects), so the route's import outer catch cannot run.
      await expect(runSwap(h.deps, INPUT)).resolves.toBe('rejected_error');
      expect(raw.prepare("SELECT COUNT(*) AS n FROM documents WHERE status = 'error'").get()).toEqual({ n: 0 });
      expect(raw.prepare('SELECT * FROM documents WHERE id = ?').get(OLD)).toEqual(before);
      expect(rows().map((r) => r.id)).toEqual([OLD]);
      expect(sidecar().last_upload).toBe('rejected_error');
      expect(journal()).toEqual([]);
    }
  });

  it("writes swap_journal phase 'committed' inside the 5(c) transaction: a throw injected after the old-row DELETE rolls back both (old row present, phase still 'tested')", () => {
    seedSwapState('tested');
    raw.exec("CREATE TRIGGER fail_commit BEFORE UPDATE OF md_cache_path ON documents BEGIN SELECT RAISE(ABORT, 'x'); END");
    const h = harness();
    expect(() => rollForward(h.deps, journalRowOf())).toThrow();
    expect(raw.prepare('SELECT 1 FROM documents WHERE id = ?').get(OLD)).toEqual({ 1: 1 });
    expect(journalRowOf().phase).toBe('tested');
  });

  it("a renameSync throw in 5(d) rolls forward: the new row is kept (1 row, the new id), phase stays 'committed', ABORT is never called", async () => {
    seedOld();
    const h = harness({
      fs: {
        renameSync: (from: nodeFs.PathLike, to: nodeFs.PathLike) => {
          if (String(from) === cache(`${NAME}.md.tmp`)) throw new Error('EIO');
          nodeFs.renameSync(from, to);
        },
      },
    });
    expect(await runSwap(h.deps, INPUT)).toBe('swapped');
    expect(rows().map((r) => r.id)).toEqual([NEW]);
    expect(journalRowOf().phase).toBe('committed');
    expect([...h.outcomes.values()]).toEqual([]);
    expect(h.events.filter((e) => e.startsWith('record:rejected'))).toEqual([]);
  });

  it("ABORT with phase 'committed' or the old row absent calls rollForward instead and never deletes the new row", async () => {
    seedSwapState('committed', { oldPresent: false });
    const h = harness();
    expect(await abortSwap(h.deps, INPUT, 'rejected_error')).toBe('swapped');
    expect(rows().map((r) => r.id)).toEqual([NEW]);

    raw.exec('DELETE FROM swap_journal; DELETE FROM documents;');
    seedSwapState('building', { oldPresent: false });
    const h2 = harness();
    expect(await abortSwap(h2.deps, INPUT, 'rejected_busy')).toBe('swapped');
    expect(rows().map((r) => r.id)).toEqual([NEW]);
    expect(rows()[0].pdf_source_hash).toBe(NEW_SHA);
    expect(h2.outcomes.size).toBe(0);
  });

  it('removes the old vectors by document_id after the row cascade: countByDocumentId(oldId) === 0 although 0 text_chunks rows remain (removeDocument would delete nothing)', async () => {
    seedOld();
    let chunksAtRemove = -1;
    vectors.onRemove = (id) => {
      if (id === OLD) chunksAtRemove = (raw.prepare('SELECT COUNT(*) AS n FROM text_chunks WHERE document_id = ?').get(OLD) as { n: number }).n;
    };
    await runSwap(harness().deps, INPUT);
    expect(chunksAtRemove).toBe(0);
    expect(vectors.counts.get(OLD) ?? 0).toBe(0);
    expect(vectors.counts.get(NEW)).toBe(2);
  });

  it('calls removeVectorsByDocumentId(old) only after the commit transaction (call order: commit, then removeVectorsByDocumentId)', async () => {
    seedOld();
    let stateAtRemove: { phase: string; oldRow: unknown } | null = null;
    vectors.onRemove = (id) => {
      if (id === OLD) stateAtRemove = { phase: journalRowOf().phase, oldRow: raw.prepare('SELECT 1 FROM documents WHERE id = ?').get(OLD) };
    };
    await runSwap(harness().deps, INPUT);
    expect(stateAtRemove).toEqual({ phase: 'committed', oldRow: undefined });
  });

  it("keeps the swap_journal row 'committed' when removeVectorsByDocumentId throws (Chroma down) and still runs the PDF release and extraction", async () => {
    seedOld();
    vectors.onVectorize = () => { vectors.failRemove = true; };
    const h = harness();
    expect(await runSwap(h.deps, INPUT)).toBe('swapped');
    expect(journalRowOf().phase).toBe('committed');
    expect(exists(pdf(`${OLD_SHA}.pdf`))).toBe(false);
    expect(h.extractCalls).toEqual([{ id: NEW, stagingPath: staging(`${NAME}.md`) }]);
  });

  it('a successful swap leaves one row, staging hash === new row file_hash, the old PDF unlinked at refcount 0, extract(newId) called once, swap_journal empty', async () => {
    seedOld();
    const h = harness();
    expect(await runSwap(h.deps, INPUT)).toBe('swapped');
    const r = rows();
    expect(r.map((x) => x.id)).toEqual([NEW]);
    expect(markdownFileHash(read(staging(`${NAME}.md`)))).toBe(r[0].file_hash);
    expect(r[0]).toMatchObject({ status: 'ready', md_cache_path: `${NAME}.md`, pdf_source_hash: NEW_SHA, game_data_status: 'staged' });
    expect(exists(pdf(`${OLD_SHA}.pdf`))).toBe(false);
    expect(exists(pdf(`${NEW_SHA}.pdf`))).toBe(true);
    expect(pdfStore.refs.get(NEW_SHA)).toBe(0);
    expect(h.extractCalls).toEqual([{ id: NEW, stagingPath: staging(`${NAME}.md`) }]);
    expect(journal()).toEqual([]);
    for (const f of TMP_FILES()) expect(exists(f)).toBe(false);
    expect(read(cache(`${NAME}.md`))).toBe(NEW_MD);
    expect(extractionGuard.isIngesting(NEW)).toBe(false);
  });

  it("derived md markdownFileHash (LF-normalised, MarkdownExtractor.ts:18) equal to the old row's file_hash: ADOPT, no processUpload call, 1 row with the old id, pdf_source_hash = new sha, last_upload 'adopted_same_text', 0 vector writes", async () => {
    seedOld();
    const h = harness({ derivedMd: OLD_MD });
    expect(await runSwap(h.deps, INPUT)).toBe('adopted_same_text');
    expect(h.processCalls).toEqual([]);
    expect(rows().map((r) => [r.id, r.pdf_source_hash])).toEqual([[OLD, NEW_SHA]]);
    expect(sidecar()).toMatchObject({ pdf_sha256: NEW_SHA, last_upload: 'adopted_same_text' });
    expect(vectors.vectorizeCalls).toEqual([]);
    expect(vectors.removeCalls).toEqual([]);
    expect(vectors.counts.get(OLD)).toBe(3);
    expect(exists(pdf(`${NEW_SHA}.pdf`))).toBe(true);
    expect(exists(pdf(`${OLD_SHA}.pdf`))).toBe(false);
    expect(h.extractCalls).toEqual([]);
  });

  it("derived md sha256 equal to another same-name row's file_hash aborts with 'rejected_error' (no ConflictError reaches the route)", async () => {
    seedOld();
    insertRow(OTHER, { file_hash: markdownFileHash(NEW_MD), status: 'ready' });
    const h = harness();
    await expect(runSwap(h.deps, INPUT)).resolves.toBe('rejected_error');
    expect(h.processCalls).toEqual([]);
    expect(h.outcomes.get(NEW)).toEqual({ outcome: 'rejected_error', kept_id: OLD });
    expect(rows().map((r) => r.id)).toEqual([OLD, OTHER]);
  });

  it("carries enabled over: old enabled=0 -> new row enabled=0, game_data_status 'pending', extract() not called", async () => {
    seedOld({ enabled: 0 });
    let enabledAtBuild: unknown;
    const h = harness({ onConvert: () => { enabledAtBuild = raw.prepare('SELECT enabled FROM documents WHERE id = ?').get(NEW); } });
    expect(await runSwap(h.deps, INPUT)).toBe('swapped');
    expect(enabledAtBuild).toEqual({ enabled: 0 });
    expect(rows()[0]).toMatchObject({ id: NEW, enabled: 0, game_data_status: 'pending' });
    expect(h.extractCalls).toEqual([]);
  });

  it("skips extraction when <name>.json.disabled exists although enabled=1 (game_data_status 'pending')", async () => {
    seedOld();
    nodeFs.writeFileSync(path.join(dirs.expansionsDir, `${NAME}.json.disabled`), '{}');
    const h = harness();
    expect(await runSwap(h.deps, INPUT)).toBe('swapped');
    expect(rows()[0]).toMatchObject({ id: NEW, enabled: 1, game_data_status: 'pending' });
    expect(h.extractCalls).toEqual([]);
  });

  it("selectOldId picks the newest ready-or-error PDF row (uploaded_at DESC, id) when it is the only same-name global row", () => {
    insertRow(OLD, { status: 'error', pdf_source_hash: OLD_SHA });
    expect(selectOldId(raw, NAME)).toBe(OLD);
    raw.prepare("UPDATE documents SET status = 'ready'").run();
    expect(selectOldId(raw, NAME)).toBe(OLD);
    // A disposable placeholder does not count as a second row.
    insertRow(DISP, { status: 'error', uploaded_at: '2026-03-01T00:00:00.000Z' });
    expect(selectOldId(raw, NAME)).toBe(OLD);
    // A row without a PDF hash, or in another status, is never selected.
    raw.exec('DELETE FROM documents');
    insertRow(OLD, { status: 'chunking', pdf_source_hash: OLD_SHA });
    expect(selectOldId(raw, NAME)).toBeNull();
  });

  it('a pending cleanup row for the name is cleaned (vectors deleted, row removed) before step 1 inserts the new journal row', async () => {
    seedOld();
    raw.prepare("INSERT INTO swap_journal (name, old_id, new_id, new_pdf_sha, phase, updated_at) VALUES (?, ?, ?, ?, 'committed', ?)")
      .run(NAME, PREV, OLD, OLD_SHA, '2026-01-01T00:00:00.000Z');
    vectors.counts.set(PREV, 4);
    let atConvert: JournalRow[] = [];
    const h = harness({ onConvert: () => { atConvert = journal(); } });
    expect(await runSwap(h.deps, INPUT)).toBe('swapped');
    expect(vectors.counts.has(PREV)).toBe(false);
    expect(vectors.removeCalls[0]).toBe(PREV);
    expect(atConvert).toMatchObject([{ old_id: OLD, new_id: NEW, phase: 'building' }]);
  });

  it("ADOPT compares markdownFileHash, never a raw sha256: derived md with CRLF line endings whose LF form equals the old file_hash -> ADOPT (raw sha256 would differ)", async () => {
    seedOld();
    const crlf = OLD_MD.replace(/\n/g, '\r\n');
    expect(crypto.createHash('sha256').update(crlf).digest('hex')).not.toBe(markdownFileHash(OLD_MD));
    const h = harness({ derivedMd: crlf });
    expect(await runSwap(h.deps, INPUT)).toBe('adopted_same_text');
    expect(rows().map((r) => r.id)).toEqual([OLD]);
  });

  it("ADOPT requires textlayer_status 'ok': a starved conversion (partial, reason queue_timeout) with 0 blocks and identical text -> ABORT 'rejected_partial', old row and old pdf_source_hash kept, last_upload 'rejected_partial' (NEW-3)", async () => {
    seedOld();
    const h = harness({ derivedMd: OLD_MD, textlayerStatus: 'partial' });
    expect(await runSwap(h.deps, INPUT)).toBe('rejected_partial');
    expect(rows().map((r) => [r.id, r.pdf_source_hash])).toEqual([[OLD, OLD_SHA]]);
    expect(sidecar()).toMatchObject({ pdf_sha256: OLD_SHA, last_upload: 'rejected_partial' });
    expect(h.outcomes.get(NEW)).toEqual({ outcome: 'rejected_partial', kept_id: OLD });
    expect(exists(pdf(`${OLD_SHA}.pdf`))).toBe(true);
    expect(exists(pdf(`${NEW_SHA}.pdf.tmp`))).toBe(false);
  });

  it("ADOPT sets swap_journal phase 'adopting' in the same transaction that deletes the placeholder row; the journal row still exists after the transaction", async () => {
    seedOld();
    let atFirstRename: { journal: JournalRow[]; placeholder: unknown; oldSha: unknown } | null = null;
    const h = harness({
      derivedMd: OLD_MD,
      fs: {
        renameSync: (from: nodeFs.PathLike, to: nodeFs.PathLike) => {
          atFirstRename ??= {
            journal: journal(),
            placeholder: raw.prepare('SELECT 1 FROM documents WHERE id = ?').get(NEW),
            oldSha: raw.prepare('SELECT pdf_source_hash FROM documents WHERE id = ?').get(OLD),
          };
          nodeFs.renameSync(from, to);
        },
      },
    });
    expect(await runSwap(h.deps, INPUT)).toBe('adopted_same_text');
    expect(atFirstRename!.journal).toMatchObject([{ phase: 'adopting', new_id: NEW }]);
    expect(atFirstRename!.placeholder).toBeUndefined();
    expect(atFirstRename!.oldSha).toEqual({ pdf_source_hash: NEW_SHA });
    // Same transaction: a throw in it leaves the placeholder and the 'building' phase.
    raw.exec('DELETE FROM swap_journal; DELETE FROM documents;');
    vectors.reset();
    pdfStore.reset();
    seedOld();
    raw.exec("CREATE TRIGGER fail_adopt BEFORE UPDATE OF pdf_source_hash ON documents BEGIN SELECT RAISE(ABORT, 'x'); END");
    let journalAtRollback: JournalRow[] = [];
    vectors.onRemove = () => { journalAtRollback = journal(); };
    const h2 = harness({ derivedMd: OLD_MD });
    expect(await runSwap(h2.deps, INPUT)).toBe('rejected_error');
    expect(journalAtRollback).toMatchObject([{ phase: 'aborted' }]);
    expect(rows().map((r) => [r.id, r.pdf_source_hash])).toEqual([[OLD, OLD_SHA]]);
  });

  it("ADOPT order: transaction, then companion and <sha>.pdf.tmp renames, sidecar rename, staging/<name>.md.tmp unlinked, then the journal row deleted last (call order recorded)", async () => {
    seedOld();
    const events: string[] = [];
    const h = harness({
      derivedMd: OLD_MD,
      fs: {
        renameSync: (from: nodeFs.PathLike, to: nodeFs.PathLike) => { events.push(`rename:${path.basename(String(from))}`); nodeFs.renameSync(from, to); },
        unlinkSync: (p: nodeFs.PathLike) => { events.push(`unlink:${path.relative(tmp, String(p))}`); nodeFs.unlinkSync(p); },
      },
    });
    const origRecord = h.deps.recordOutcome;
    h.deps.recordOutcome = (id, e) => { events.push(`record:${e.outcome}:journal=${journal().length}`); origRecord(id, e); };
    const origRename = pdfStore.renameTmp.bind(pdfStore);
    h.deps.pdfStore = { ...pdfStore, renameTmp: (sha: string) => { events.push('rename:pdf'); origRename(sha); }, canCommit: pdfStore.canCommit.bind(pdfStore), release: pdfStore.release.bind(pdfStore), releaseIfUnreferenced: pdfStore.releaseIfUnreferenced.bind(pdfStore) };
    expect(await runSwap(h.deps, INPUT)).toBe('adopted_same_text');
    const sidecarAt = events.indexOf(`rename:${NAME}.regions.json.tmp`);
    const stagingAt = events.indexOf(`unlink:${path.join('expansions', 'staging', `${NAME}.md.tmp`)}`);
    const recordAt = events.findIndex((e) => e.startsWith('record:adopted_same_text'));
    for (const f of [`${NAME}.docling.md.tmp`, `${NAME}.textlayer.json.gz.tmp`, `${NAME}.md.tmp`]) {
      expect(events.indexOf(`rename:${f}`)).toBeGreaterThanOrEqual(0);
      expect(events.indexOf(`rename:${f}`)).toBeLessThan(sidecarAt);
    }
    expect(events.indexOf('rename:pdf')).toBeLessThan(sidecarAt);
    expect(sidecarAt).toBeLessThan(stagingAt);
    expect(stagingAt).toBeLessThan(recordAt);
    expect(events[recordAt]).toBe('record:adopted_same_text:journal=1');
    expect(journal()).toEqual([]);
    expect(read(staging(`${NAME}.md`))).toBe(OLD_MD);
  });

  it("swapInFlight is true for phase 'adopting' (and building, tested); false for committed and aborted", () => {
    const expected: Record<string, boolean> = { building: true, tested: true, adopting: true, committed: false, aborted: false };
    for (const [phase, inFlight] of Object.entries(expected)) {
      raw.exec('DELETE FROM swap_journal');
      raw.prepare('INSERT INTO swap_journal (name, old_id, new_id, new_pdf_sha, phase, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(NAME, OLD, NEW, NEW_SHA, phase, 'x');
      expect({ phase, inFlight: swapInFlight(raw, NAME) }).toEqual({ phase, inFlight });
    }
    expect(swapInFlight(raw, 'other-name')).toBe(false);
  });

  it("selectOldId throws ConflictError when the name has more than one global row (a #289 pair): the route answers 409 with the fixed text and writes nothing (0 journal rows, 0 new rows)", () => {
    insertRow(OLD, { pdf_source_hash: OLD_SHA, file_hash: 'f'.repeat(64) });
    insertRow(OTHER, { pdf_source_hash: 'c'.repeat(64), file_hash: 'e'.repeat(64) });
    let caught: unknown;
    try { selectOldId(raw, NAME); } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(ConflictError);
    expect((caught as ConflictError).statusCode).toBe(409);
    expect((caught as ConflictError).message).toBe(SWAP_NAME_CONFLICT_ERROR);
    expect(SWAP_NAME_CONFLICT_ERROR).toBe('Another sourcebook uses this name; delete it first');
    expect(() => claimSwap(harness().deps, NEW, NAME)).toThrow(SWAP_NAME_CONFLICT_ERROR);
    expect(journal()).toEqual([]);
    expect(rows().map((r) => r.id)).toEqual([OLD, OTHER]);
    expect(extractionGuard.isIngestingName(NAME)).toBe(false);
  });

  it('step 0 order: guards, beginIngest(newId, name), swapInFlight and selectOldId re-checked synchronously, then await cleanupVectors (call order recorded; no await before beginIngest)', async () => {
    seedOld();
    raw.prepare("INSERT INTO swap_journal (name, old_id, new_id, new_pdf_sha, phase, updated_at) VALUES (?, ?, ?, ?, 'aborted', 'x')")
      .run(NAME, OLD, PREV, OLD_SHA);
    const events: string[] = [];
    const rec = <K extends keyof SwapGuards>(k: K) => ((...args: unknown[]) => {
      events.push(k);
      return (extractionGuard[k] as (...a: unknown[]) => unknown)(...args);
    }) as SwapGuards[K];
    const guards: Partial<SwapGuards> = {
      isIngestingName: rec('isIngestingName'), rejectIfDeletingName: rec('rejectIfDeletingName'),
      rejectIfExtracting: rec('rejectIfExtracting'), beginIngest: rec('beginIngest'),
    };
    const h = harness({ guards });
    const proxied = new Proxy(raw, {
      get(target, prop) {
        if (prop === 'prepare') {
          return (sql: string) => {
            if (sql.includes("phase IN ('building','tested','adopting')")) events.push('swapInFlight');
            if (sql.includes('pdf_source_hash IS NOT NULL')) events.push('selectOldId');
            return target.prepare(sql);
          };
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    h.deps.db = { getDatabase: () => proxied };
    vectors.onRemove = (id) => events.push(`cleanup:${id}`);
    const oldId = claimSwap(h.deps, NEW, NAME);
    expect(oldId).toBe(OLD);
    expect(events).toEqual(['isIngestingName', 'rejectIfDeletingName', 'rejectIfExtracting', 'beginIngest', 'swapInFlight', 'selectOldId']);
    expect(extractionGuard.isIngesting(NEW)).toBe(true);
    await runSwap(h.deps, { ...INPUT, oldId: oldId! });
    expect(events.indexOf(`cleanup:${PREV}`)).toBeGreaterThan(events.indexOf('selectOldId'));
    expect(extractionGuard.isIngesting(NEW)).toBe(false);
  });

  it("ADOPT records importOutcomes(newId, { outcome: 'adopted_same_text', kept_id: oldId }); ABORT records the reason ('rejected_selftest', 'rejected_busy', 'rejected_error', 'rejected_partial') with kept_id oldId", async () => {
    const cases: Array<{ want: string; opts: HarnessOpts }> = [
      { want: 'adopted_same_text', opts: { derivedMd: OLD_MD } },
      { want: 'rejected_selftest', opts: { selfTest: 'failed' } },
      { want: 'rejected_busy', opts: { convert: 'busy' } },
      { want: 'rejected_error', opts: { convert: 'throw' } },
      { want: 'rejected_partial', opts: { derivedMd: OLD_MD, textlayerStatus: 'partial' } },
    ];
    for (const c of cases) {
      raw.exec('DELETE FROM swap_journal; DELETE FROM documents;');
      vectors.reset();
      pdfStore.reset();
      seedOld();
      const h = harness(c.opts);
      expect(await runSwap(h.deps, INPUT)).toBe(c.want);
      expect(h.outcomes.get(NEW)).toEqual({ outcome: c.want, kept_id: OLD });
    }
  });

  it('a doclingSlot timeout in step 2 (busy) releases the PDF retain once and ends the ingest claim', async () => {
    seedOld();
    extractionGuard.beginIngest(NEW, NAME);
    const releases: string[] = [];
    const h = harness({ convert: 'busy', onConvert: () => pdfStore.stage(NEW_SHA) });
    h.deps.pdfStore = { ...h.deps.pdfStore, release: (sha: string) => { releases.push(sha); pdfStore.release(sha); } };
    expect(await runSwap(h.deps, INPUT)).toBe('rejected_busy');
    expect(releases).toEqual([NEW_SHA]);
    expect(extractionGuard.isIngesting(NEW)).toBe(false);
  });

  it("a step-0 cleanupVectors throw records 'rejected_error' in importOutcomes and writes nothing", async () => {
    seedOld();
    raw.prepare("INSERT INTO swap_journal (name, old_id, new_id, new_pdf_sha, phase, updated_at) VALUES (?, ?, ?, ?, 'aborted', 'x')")
      .run(NAME, OLD, PREV, OLD_SHA);
    vectors.failRemove = true;
    const h = harness();
    expect(await runSwap(h.deps, INPUT)).toBe('rejected_error');
    expect(h.outcomes.get(NEW)).toEqual({ outcome: 'rejected_error', kept_id: OLD });
    expect(journal()).toMatchObject([{ new_id: PREV, phase: 'aborted' }]);
    expect(rows().map((r) => r.id)).toEqual([OLD]);
    expect(h.convertCalls).toBe(0);
  });
});

describe('swap journal replay at startup (#273 Phase S, appendix §D.5)', () => {
  function core(over: HarnessOpts = {}) {
    return harness(over).deps;
  }

  it("phase 'building' with the old row present rolls back: the new row and its .tmp files are deleted, never set to error", () => {
    seedSwapState('building');
    const d = core();
    replayJournalSync(d);
    expect(rows().map((r) => r.id)).toEqual([OLD]);
    expect(raw.prepare("SELECT COUNT(*) AS n FROM documents WHERE status = 'error'").get()).toEqual({ n: 0 });
    for (const f of TMP_FILES()) expect(exists(f)).toBe(false);
    expect(journalRowOf().phase).toBe('aborted');
  });

  it('#335 TIER 1 item 2: the roll back (unlinkTmps) also removes a planted <name>.md.tmp.ocr pair (cache and staging)', () => {
    seedSwapState('building');
    const planted = [cache(`${NAME}.md.tmp.ocr`), staging(`${NAME}.md.tmp.ocr`)];
    for (const f of planted) nodeFs.writeFileSync(f, '[EXAMPLE]');
    replayJournalSync(core());
    expect(journalRowOf().phase).toBe('aborted');
    for (const f of planted) expect(exists(f)).toBe(false);
  });

  it("phase 'tested' with every .tmp present and the old row present rolls forward: one row (the new id), files renamed, phase 'committed'", () => {
    seedSwapState('tested');
    replayJournalSync(core());
    expect(rows().map((r) => r.id)).toEqual([NEW]);
    expect(read(cache(`${NAME}.md`))).toBe(NEW_MD);
    expect(read(staging(`${NAME}.md`))).toBe(NEW_MD);
    expect(exists(pdf(`${NEW_SHA}.pdf`))).toBe(true);
    for (const f of TMP_FILES()) expect(exists(f)).toBe(false);
    expect(journalRowOf().phase).toBe('committed');
  });

  it("phase 'tested' with a .tmp file missing rolls back to the old edition", () => {
    seedSwapState('tested');
    nodeFs.unlinkSync(cache(`${NAME}.textlayer.json.gz.tmp`));
    replayJournalSync(core());
    expect(rows().map((r) => r.id)).toEqual([OLD]);
    expect(read(cache(`${NAME}.md`))).toBe(OLD_MD);
    expect(journalRowOf().phase).toBe('aborted');
  });

  it("rolls forward when the old row is absent: phase 'tested', old row deleted -> new row kept (1 row, the new id)", () => {
    seedSwapState('tested', { oldPresent: false });
    replayJournalSync(core());
    expect(rows().map((r) => r.id)).toEqual([NEW]);
    expect(journalRowOf().phase).toBe('committed');
  });

  it("phase 'building' with the old row absent and <name>.md.tmp present rolls forward and adds the new id to forceRebuild", () => {
    seedSwapState('building', { oldPresent: false });
    const out = replayJournalSync(core());
    expect(out.forceRebuild).toEqual([NEW]);
    expect(rows().map((r) => r.id)).toEqual([NEW]);
    expect(journalRowOf().phase).toBe('committed');
  });

  it("phase 'committed' finishes the renames and the cleanup idempotently (running replay twice gives the same state)", async () => {
    seedSwapState('committed', { oldPresent: false });
    vectors.counts.set(OLD, 3);
    const d = { ...core(), waitForChromaDB: async () => true };
    const snapshot = () => ({
      rows: rows(), journal: journal(), md: read(cache(`${NAME}.md`)), tmps: TMP_FILES().map(exists), pdf: exists(pdf(`${NEW_SHA}.pdf`)),
      oldVectors: vectors.counts.get(OLD) ?? 0,
    });
    for (const p of runJournalCleanups(d, replayJournalSync(d).cleanups).values()) await p;
    const first = snapshot();
    expect(first.journal).toEqual([]);
    expect(first.oldVectors).toBe(0);
    expect(first.md).toBe(NEW_MD);
    for (const p of runJournalCleanups(d, replayJournalSync(d).cleanups).values()) await p;
    expect(snapshot()).toEqual(first);
  });

  it("an invalid journal row (non-UUID id, non-64-hex sha, or a new row whose source_name differs) is deleted with a fixed log line and 0 documents rows change", () => {
    seedOld();
    insertRow(NEW, { source_name: 'other-name' });
    const before = raw.prepare('SELECT * FROM documents ORDER BY id').all();
    const ins = raw.prepare('INSERT INTO swap_journal (name, old_id, new_id, new_pdf_sha, phase, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
    ins.run('bad-id', 'not-a-uuid', NEW, NEW_SHA, 'building', 'x');
    ins.run('bad-sha', OLD, PREV, 'z'.repeat(64), 'building', 'x');
    ins.run(NAME, OLD, NEW, NEW_SHA, 'building', 'x');
    const h = harness();
    replayJournalSync(h.deps);
    expect(journal()).toEqual([]);
    expect(h.logs).toEqual(Array(3).fill('[phase-s] journal row invalid, deleted'));
    expect(raw.prepare('SELECT * FROM documents ORDER BY id').all()).toEqual(before);
  });

  it('keeps the journal row when Chroma stays unhealthy after waitForChromaDB, and releases the cleanup claim (isIngestingName false afterwards)', async () => {
    seedSwapState('aborted', { newPresent: false, tmps: false });
    const d = { ...core(), waitForChromaDB: async () => false };
    const out = replayJournalSync(d);
    expect(extractionGuard.isIngestingName(NAME)).toBe(true);
    for (const p of runJournalCleanups(d, out.cleanups).values()) await p;
    expect(journal()).toMatchObject([{ phase: 'aborted' }]);
    expect(extractionGuard.isIngestingName(NAME)).toBe(false);
  });

  it('holds beginIngest for the name from the synchronous block until the vector cleanup settles (an import during cleanup -> 409)', async () => {
    seedSwapState('aborted', { newPresent: false, tmps: false });
    let healthy!: (v: boolean) => void;
    const d = { ...core(), waitForChromaDB: () => new Promise<boolean>((r) => { healthy = r; }) };
    const pending = runJournalCleanups(d, replayJournalSync(d).cleanups);
    expect(() => claimSwap(d, OTHER, NAME)).toThrow(ConflictError);
    healthy(true);
    await pending.get(NAME);
    expect(journal()).toEqual([]);
    expect(extractionGuard.isIngestingName(NAME)).toBe(false);
    expect(claimSwap(d, OTHER, NAME)).toBe(OLD);
    extractionGuard.endIngest(OTHER);
  });

  it("phase 'adopting' at startup: redoes the companion and <sha>.pdf.tmp renames, renames <name>.regions.json.tmp, unlinks staging/<name>.md.tmp and deletes the journal row; the kept PDF <newsha>.pdf exists afterwards", () => {
    seedSwapState('adopting', { newPresent: false });
    raw.prepare('UPDATE documents SET pdf_source_hash = ? WHERE id = ?').run(NEW_SHA, OLD);
    replayJournalSync(core());
    expect(read(cache(`${NAME}.docling.md`))).toBe('new-docling');
    expect(read(cache(`${NAME}.textlayer.json.gz`))).toBe('new-gz');
    expect(sidecar().pdf_sha256).toBe(NEW_SHA);
    expect(exists(staging(`${NAME}.md.tmp`))).toBe(false);
    expect(read(staging(`${NAME}.md`))).toBe(OLD_MD);
    expect(exists(pdf(`${NEW_SHA}.pdf`))).toBe(true);
    expect(journal()).toEqual([]);
    expect(rows().map((r) => r.id)).toEqual([OLD]);
  });

  it("a throw while replaying one journal row (renameSync throws) logs '[phase-s] journal row skipped', the next row is still replayed, and runPhaseSSync returns normally", () => {
    // Row 1 (name 'a-book'): committed with a pending rename that keeps failing. Row 2 (NAME): building -> roll back.
    // #430: the committed edition (OTHER) must exist; a committed row whose new edition is gone is dropped instead.
    seedSwapState('building');
    insertRow(OTHER, { source_name: 'a-book' });
    const aTmp = cache('a-book.md.tmp');
    nodeFs.writeFileSync(aTmp, 'x');
    raw.prepare("INSERT INTO swap_journal (name, old_id, new_id, new_pdf_sha, phase, updated_at) VALUES ('a-book', ?, ?, ?, 'committed', 'x')")
      .run(PREV, OTHER, 'c'.repeat(64));
    const h = harness({
      fs: {
        renameSync: (from: nodeFs.PathLike, to: nodeFs.PathLike) => {
          if (String(from) === aTmp) throw new Error('EIO');
          nodeFs.renameSync(from, to);
        },
      },
    });
    expect(() => replayJournalSync(h.deps)).not.toThrow();
    expect(h.logs).toContain('[phase-s] journal row skipped');
    expect(raw.prepare("SELECT phase FROM swap_journal WHERE name = 'a-book'").get()).toEqual({ phase: 'committed' });
    expect(raw.prepare('SELECT phase FROM swap_journal WHERE name = ?').get(NAME)).toEqual({ phase: 'aborted' });
    expect(rows().map((r) => r.id)).toEqual([OLD]);
  });

  it("a 'building' row whose roll back threw is set to 'aborted', so swapInFlight(name) is false and an import of the name is not 409'd by it", () => {
    seedSwapState('building');
    raw.exec("CREATE TRIGGER no_delete BEFORE DELETE ON documents BEGIN SELECT RAISE(ABORT, 'x'); END");
    const h = harness();
    const out = replayJournalSync(h.deps);
    expect(h.logs).toContain('[phase-s] journal row skipped');
    expect(journalRowOf().phase).toBe('aborted');
    expect(swapInFlight(raw, NAME)).toBe(false);
    // The cleanup claim is the only thing that blocks the name until the cleanup settles.
    expect(out.cleanups).toEqual([{ name: NAME, newId: NEW, cleanupId: NEW, phase: 'aborted' }]);
  });
});

describe('iteration-5 swap robustness (#273 P5, Critic iteration 4 R1, R6)', () => {
  it("R6 (i): ABORT on a journal row in phase 'adopting' calls finishAdopt: 0 .tmp files unlinked, importOutcomes records 'adopted_same_text' (never 'rejected_error'), the journal row is deleted", async () => {
    seedSwapState('adopting', { newPresent: false });
    raw.prepare('UPDATE documents SET pdf_source_hash = ? WHERE id = ?').run(NEW_SHA, OLD);
    const unlinked: string[] = [];
    const h = harness({ fs: { unlinkSync: (p: nodeFs.PathLike) => { unlinked.push(String(p)); nodeFs.unlinkSync(p); } } });
    expect(await abortSwap(h.deps, INPUT, 'rejected_error')).toBe('adopted_same_text');
    // Every companion .tmp was renamed into place, none unlinked (only the unchanged staging copy is dropped).
    expect(unlinked.filter((p) => p.startsWith(dirs.cacheDir))).toEqual([]);
    expect(read(cache(`${NAME}.docling.md`))).toBe('new-docling');
    expect(sidecar().pdf_sha256).toBe(NEW_SHA);
    expect(h.outcomes.get(NEW)).toEqual({ outcome: 'adopted_same_text', kept_id: OLD });
    expect(journal()).toEqual([]);
  });

  it("R6 (ii): a Phase S replay of an 'adopting' row that throws logs '[phase-s] journal row skipped' and deletes the journal row, so swapInFlight(name) is false afterwards", () => {
    seedSwapState('adopting', { newPresent: false });
    const h = harness({ recordThrows: true });
    replayJournalSync(h.deps);
    expect(h.logs).toContain('[phase-s] journal row skipped');
    expect(journal()).toEqual([]);
    expect(swapInFlight(raw, NAME)).toBe(false);
  });

  it("R1: the swap step-1 transaction deletes the name's isDisposablePlaceholder rows together with the swap_journal 'building' INSERT (one transaction; a throw in it leaves both unchanged)", async () => {
    seedOld();
    insertRow(DISP, { status: 'error', uploaded_at: '2026-03-01T00:00:00.000Z' });
    vectors.counts.set(DISP, 1);
    let atConvert: { disp: unknown; journal: JournalRow[] } | null = null;
    const h = harness({ onConvert: () => { atConvert = { disp: raw.prepare('SELECT 1 FROM documents WHERE id = ?').get(DISP), journal: journal() }; } });
    expect(await runSwap(h.deps, INPUT)).toBe('swapped');
    expect(atConvert!.disp).toBeUndefined();
    expect(atConvert!.journal).toMatchObject([{ phase: 'building' }]);
    expect(vectors.counts.has(DISP)).toBe(false);

    raw.exec('DELETE FROM swap_journal; DELETE FROM documents;');
    vectors.reset();
    pdfStore.reset();
    seedOld();
    insertRow(DISP, { status: 'error', uploaded_at: '2026-03-01T00:00:00.000Z' });
    raw.exec("CREATE TRIGGER no_journal BEFORE INSERT ON swap_journal BEGIN SELECT RAISE(ABORT, 'x'); END");
    expect(await runSwap(harness().deps, INPUT)).toBe('rejected_error');
    expect(raw.prepare('SELECT 1 FROM documents WHERE id = ?').get(DISP)).toEqual({ 1: 1 });
    expect(journal()).toEqual([]);
  });

  it('a journal-referenced error row is never treated as disposable', async () => {
    seedOld();
    insertRow(DISP, { status: 'error', uploaded_at: '2026-03-01T00:00:00.000Z' });
    raw.prepare("INSERT INTO swap_journal (name, old_id, new_id, new_pdf_sha, phase, updated_at) VALUES ('other-book', ?, ?, ?, 'aborted', 'x')")
      .run(PREV, DISP, NEW_SHA);
    expect(() => selectOldId(raw, NAME)).toThrow(SWAP_NAME_CONFLICT_ERROR);
  });
});

describe('iteration-6 swap step 3 (#273 P5, Critic iteration 5 B-1)', () => {
  it("swap step 3 calls processUpload with { leaveStatus: true }: the new row is 'chunking' until vectorizeDocument runs, never 'ready' from processUpload", async () => {
    seedOld();
    let statusAtVectorize: unknown;
    vectors.onVectorize = (id) => { statusAtVectorize = raw.prepare('SELECT status FROM documents WHERE id = ?').get(id); };
    const h = harness();
    expect(await runSwap(h.deps, INPUT)).toBe('swapped');
    expect(h.processCalls[0]).toMatchObject({ id: NEW, leaveStatus: true, blockNonce: NONCE });
    expect(statusAtVectorize).toEqual({ status: 'chunking' });
  });
});

describe('roll-forward keeps the new edition OCR mappings (#335 hardening 4)', () => {
  it('crash-recovery roll-forward with no claim held on the new sha does not sweep the new edition mappings', () => {
    seedSwapState('tested');
    const regionId = 'c'.repeat(64);
    raw.prepare(
      `INSERT INTO document_picture_regions (document_id, id, page, ordinal, bbox_json, class, outcome, placement, features_json, recovery_version)
       VALUES (?, ?, 1, 0, '[0,0,10,10]', 'table', 'kept', 'token', '{}', 1)`,
    ).run(NEW, regionId);
    raw.prepare(
      "INSERT INTO region_ocr_regions (pdf_sha, region_id, engine_key, verdict, rule, crop_hash, attempts) VALUES (?, ?, ?, 'art', 'tones', NULL, 0)",
    ).run(NEW_SHA, regionId, OCR_ENGINE_KEY); // #437: the sweep deletes rows of any other key
    const h = harness();
    // Phase S crash recovery holds no claim: refcount is 0 for every sha.
    const store = Object.assign(Object.create(pdfStore), { refcount: () => 0 });
    rollForward({ ...h.deps, pdfStore: store }, journalRowOf());
    expect(raw.prepare('SELECT COUNT(*) AS n FROM region_ocr_regions WHERE pdf_sha = ?').get(NEW_SHA)).toEqual({ n: 1 });
  });

  const mapping = (sha: string, regionId: string): void => {
    raw.prepare(
      "INSERT INTO region_ocr_regions (pdf_sha, region_id, engine_key, verdict, rule, crop_hash, attempts) VALUES (?, ?, ?, 'art', 'tones', NULL, 0)",
    ).run(sha, regionId, OCR_ENGINE_KEY);
  };
  const count = (sha: string): unknown => raw.prepare('SELECT COUNT(*) AS n FROM region_ocr_regions WHERE pdf_sha = ?').get(sha);

  it('with no claim held: the old edition mappings are removed and a new-sha mapping with no region row is removed (step 2)', () => {
    seedSwapState('tested');
    const kept = 'c'.repeat(64);
    const stale = 'd'.repeat(64);
    raw.prepare(
      `INSERT INTO document_picture_regions (document_id, id, page, ordinal, bbox_json, class, outcome, placement, features_json, recovery_version)
       VALUES (?, ?, 1, 0, '[0,0,10,10]', 'table', 'kept', 'token', '{}', 1)`,
    ).run(NEW, kept);
    mapping(OLD_SHA, 'e'.repeat(64));
    mapping(NEW_SHA, kept);
    mapping(NEW_SHA, stale);
    const store = Object.assign(Object.create(pdfStore), { refcount: () => 0 });
    rollForward({ ...harness().deps, pdfStore: store }, journalRowOf());
    expect(count(OLD_SHA)).toEqual({ n: 0 });
    expect(raw.prepare('SELECT region_id FROM region_ocr_regions WHERE pdf_sha = ?').all(NEW_SHA)).toEqual([{ region_id: kept }]);
  });

  it('claim held on the new sha (main path): new mappings are kept even without a region row; the old edition mappings still go', () => {
    seedSwapState('tested');
    mapping(OLD_SHA, 'e'.repeat(64));
    mapping(NEW_SHA, 'd'.repeat(64));
    const store = Object.assign(Object.create(pdfStore), { refcount: (sha: string) => (sha === NEW_SHA ? 1 : 0) });
    rollForward({ ...harness().deps, pdfStore: store }, journalRowOf());
    expect(count(NEW_SHA)).toEqual({ n: 1 });
    expect(count(OLD_SHA)).toEqual({ n: 0 });
  });
});

describe('#430 item 1: a committed journal row whose new edition was deleted (plan Phase 5, A1, A2)', () => {
  const FINALS = () => [
    cache(`${NAME}.md`), cache(`${NAME}.docling.md`), cache(`${NAME}.textlayer.json.gz`), cache(`${NAME}.regions.json`),
    staging(`${NAME}.md`),
  ];

  it("phase 'committed' with new_id (and old_id) gone: replay creates no finals, unlinks the .tmp set, the journal and cleanups are empty", async () => {
    seedSwapState('committed', { oldPresent: false, newPresent: false });
    const d = { ...core(), waitForChromaDB: async () => true };
    const out = replayJournalSync(d);
    expect(out.cleanups).toEqual([]);
    for (const p of runJournalCleanups(d, out.cleanups).values()) await p;
    for (const f of FINALS()) expect(exists(f)).toBe(false);
    for (const f of TMP_FILES()) expect(exists(f)).toBe(false);
    expect(journal()).toEqual([]);
  });

  it('fresh-import variant: a final md already written by a later import of the name is kept', () => {
    seedSwapState('committed', { oldPresent: false, newPresent: false });
    nodeFs.writeFileSync(cache(`${NAME}.md`), 'fresh');
    replayJournalSync(core());
    expect(read(cache(`${NAME}.md`))).toBe('fresh');
    for (const f of TMP_FILES()) expect(exists(f)).toBe(false);
    expect(journal()).toEqual([]);
  });

  it("phase 'tested' with both old_id and new_id gone rolls back: 'aborted', no finals, no .tmp", () => {
    seedSwapState('tested', { oldPresent: false, newPresent: false });
    replayJournalSync(core());
    expect(journalRowOf().phase).toBe('aborted');
    for (const f of FINALS()) expect(exists(f)).toBe(false);
    for (const f of TMP_FILES()) expect(exists(f)).toBe(false);
  });

  it('cleanupVectors on a committed row whose new_id is gone renames nothing and drops the row', async () => {
    seedSwapState('committed', { oldPresent: false, newPresent: false });
    const row = journalRowOf();
    await cleanupVectors({ ...core(), vectors }, row);
    for (const f of FINALS()) expect(exists(f)).toBe(false);
    expect(journal()).toEqual([]);
  });

  function core(over: HarnessOpts = {}) {
    return harness(over).deps;
  }
});
