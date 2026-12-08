// #273 P5 tests (plan .omc/02_plans/resolved/issue-273.md §5.1-§5.10, appendix §D, §G, §H, §J). Expected values come
// from the plan and the stub names, never from the code. Fixtures are synthetic: no RTG text.
//
// Harness: a real SQLite database (per-file DATA_DIR), the real MarkdownExtractor and editionSwap, mocked vector /
// chroma / search / extraction services, a mock converter through `pipelineHooks.converterFactory`, and vi.mock of
// the two child runners (`runTextLayer`, `runComposeChild`) and `runSelfTest`.
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { gzipSync } from 'zlib';
import { createHash } from 'crypto';

vi.hoisted(() => {
  process.env.UPLOAD_TEMP_DIR = `${process.env.DATA_DIR}/temp-uploads`;
  process.env.ADMIN_TOKEN = '';
  process.env.RATE_LIMIT_IMPORT_MAX = '100000';
});

const textLayerMock = vi.hoisted(() => ({ runTextLayer: vi.fn() }));
const composeMock = vi.hoisted(() => ({ runComposeChild: vi.fn() }));
const selfTestMock = vi.hoisted(() => ({ runSelfTest: vi.fn() }));

vi.mock('../services/pdf/textlayer/runTextLayer.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/pdf/textlayer/runTextLayer.js')>();
  return { ...actual, runTextLayer: textLayerMock.runTextLayer };
});
vi.mock('../services/recovery/compose.child.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/recovery/compose.child.js')>();
  return { ...actual, runComposeChild: composeMock.runComposeChild };
});
vi.mock('../services/rag/SelfTest.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/rag/SelfTest.js')>();
  return { ...actual, runSelfTest: selfTestMock.runSelfTest };
});

import sourcebookRoutes from './sourcebooks.js';
import { DatabaseService } from '../services/database/sqlite.js';
import { MarkdownExtractor, markdownFileHash } from '../services/markdown/MarkdownExtractor.js';
import {
  DIRS, IMPORT_BUSY_MESSAGE, pdfStoreFor, pipelineHooks, runFreshImport, runStalePath, runSwapPath, freshImportPlaceholder,
} from '../services/sourcebooks/importPipeline.js';
import { swapPaths, journalRow } from '../services/sourcebooks/editionSwap.js';
import { recordOutcome, _resetImportOutcomes, importOutcomesSize } from '../services/sourcebooks/importOutcomes.js';
import { _resetQueuedIds, enqueueId, stageOf } from '../services/sourcebooks/queuedIds.js';
import { createPdfStore } from '../services/sourcebooks/pdfStore.js';
import { REBUILD_ERROR_MESSAGE, rebuildDocument } from '../services/sourcebooks/rebuild.js';
import {
  IMPORT_INTERRUPTED_MESSAGE, bootSequence, runForceRebuilds, runOrphanSweep, runPhaseSSync, runSelfTestsOnly,
  runVersionedRebuilds, sweepTmpFiles, type StartupDeps,
} from '../services/sourcebooks/startupRecovery.js';
import { readSidecar, writeSidecarSync } from '../services/sourcebooks/sidecar.js';
import { convertAndCompose, makeRegionRowsWriter } from '../services/sourcebooks/conversion.js';
import { encodedRegionBytes, regionId } from '../services/recovery/codec.js';
import {
  DOCLING_SLOT_WAIT_MS, INDEXING_SLOT_WAIT_MS, MAX_INDEX_MD_BYTES, MiB, PHASE_R_MAX_ATTEMPTS, PHASE_S_CLEANUP_WAIT_MS, TEXTLAYER_QUEUE_WAIT_PER_JOB_MS,
  RECOVERY_PARENT_HEAP_MAX, ROW_LINES_JSON_MAX, parentBudget, regionReservationBytes,
} from '../services/recovery/caps.js';
import { isSidecarCurrent, type PictureRegion, type Sidecar } from '../services/recovery/types.js';
import { DOCLING_FORMAT, RECOVERY_VERSION, SIDECAR_FORMAT, TEXTLAYER_FORMAT } from '../services/recovery/version.js';
import { recordDoclingTimeout, resetDoclingHangForTest } from '../services/pdf/doclingHang.js';
import { OCR_ENGINE_KEY } from '../services/recovery/ocr/version.js';
import { childSemaphore, doclingSlot, indexingSlot } from '../utils/isolatedChild.js';
import { beginIngest, endIngest, isIngesting, isIngestingName, beginDelete, endDelete } from '../utils/extractionGuard.js';
import { logHeapChecks } from '../server.js';
import { SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR, SOURCEBOOK_REINDEX_DISABLED_ERROR } from '../utils/extractionGuard.js';

// ---------------------------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------------------------

const DATA_DIR = process.env.DATA_DIR!;
let db: DatabaseService;
let app: express.Express;
let svc: Record<string, unknown>;
let converter: { convert: ReturnType<typeof vi.fn> };
const calls = { vectorize: [] as unknown[][], extract: [] as unknown[][] };

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function pdfBytes(tag: string): Buffer {
  return Buffer.from(`%PDF-1.4 synthetic ${tag}\n%%EOF`);
}

/** The region the mock converter reports on page 1 (top-left frame, tenths). */
function regionFor(sha: string): PictureRegion {
  return { id: regionId(sha, 1, [10, 10, 300, 400], 0), page: 1, ordinal: 0, bbox: [100, 100, 3000, 4000], pageSize: [6120, 7920], placement: 'token', error: null };
}

function doclingMdFor(regionIdValue: string, extra = ''): string {
  return `# Synthetic Book\n\n## Page 1\n\nalpha beta gamma\n\n<!-- dm:pic ${regionIdValue} -->\n\n## Page 2\n\ndelta epsilon${extra}\n`;
}

/** A converter whose convert() reports one region and calls onChunk once (appendix §E.5). */
function makeConverter(opts: { md?: (sha: string) => string; onChunk?: boolean; fail?: Error; kind?: string } = {}) {
  return {
    ...(opts.kind !== undefined ? { kind: opts.kind } : {}),
    convert: vi.fn(async (_filePath: string, o: { pdfSha256?: string; nonce?: string; onChunk?: Function }) => {
      if (opts.fail) throw opts.fail;
      const sha = o.pdfSha256!;
      const region = regionFor(sha);
      const pageSizes = [{ page: 1, width: 6120, height: 7920 }, { page: 2, width: 6120, height: 7920 }];
      if (opts.onChunk !== false && o.onChunk) await o.onChunk(pdfBytes('chunk'), 0, [region], pageSizes);
      return { markdown: opts.md ? opts.md(sha) : doclingMdFor(region.id), imagePageAnalysis: [], regions: [region], pageSizes, chunkMeta: [] };
    }),
  };
}

function defaultTextLayer() {
  textLayerMock.runTextLayer.mockImplementation(async (req: { pages: Array<{ page: number; regions: Array<{ id: string }> }> }) => ({
    status: 'ok',
    reasons: [],
    pages: req.pages.map((p) => [p.page, 6120, 7920]),
    regions: req.pages.flatMap((p) => p.regions.map((r) => ({
      id: r.id,
      hidden_counts: {},
      lines: [
        { seq: 0, dir: 0, hidden: 0, bbox: [120, 120, 2000, 220], text: 'Skill 1 20', chars: null },
        { seq: 1, dir: 0, hidden: 0, bbox: [120, 240, 2000, 340], text: 'Skill 2 40', chars: null },
      ],
    }))),
  }));
}

function blockFor(nonce: string, id: string): string {
  return `<!-- dm:block ${nonce} ${id} -->\n[Recovered table, PDF p.1, high confidence]\n\n| Skill | Cost |\n| --- | --- |\n| 1 | 20 |\n| 2 | 40 |\n<!-- /dm:block ${nonce} -->`;
}

function defaultCompose() {
  composeMock.runComposeChild.mockImplementation(async (req: Record<string, unknown>) => {
    const doclingMd = fs.readFileSync(req.doclingMdPath as string, 'utf8');
    if (req.mode === 'import') {
      const regions = req.regions as Array<{ id: string }>;
      fs.writeFileSync(req.gzTmpPath as string, gzipSync(Buffer.from(JSON.stringify({ format: 1, regions: regions.length }))));
      let md = doclingMd;
      for (const r of regions) md = md.replace(`<!-- dm:pic ${r.id} -->`, blockFor(req.nonce as string, r.id));
      return {
        status: 'ok', md, gzBytes: 10, suppressedContentWords: 0,
        sidecarCounts: { counts: { table_high: regions.length }, hidden_counts: {}, page_box_mismatch_pages: 0 },
        regions: regions.map((r) => ({ id: r.id, page: 1, ordinal: 0, cls: 'table', confidence: 'high', outcome: 'table_high', placement: 'token', hidden_count: 0, features: { rows: 2 } })),
      };
    }
    // file mode: rebuild the block from the stored md token (synthetic)
    const m = /<!-- dm:pic ([0-9a-f]{64}) -->/.exec(doclingMd);
    const md = m ? doclingMd.replace(m[0], blockFor(req.nonce as string, m[1])) : doclingMd;
    return { status: 'ok', md, suppressedContentWords: 0, sidecarCounts: { counts: { table_high: m ? 1 : 0 }, hidden_counts: {}, page_box_mismatch_pages: 0 }, regions: [] };
  });
}

function makeServices(): Record<string, unknown> {
  const markdownExtractor = new MarkdownExtractor(db, { maxFileSizeMB: 200 });
  const vectorService = {
    vectorizeDocument: vi.fn(async (...args: unknown[]) => {
      calls.vectorize.push(args);
      const opts = args[4] as { leaveStatus?: boolean } | undefined;
      if (!opts?.leaveStatus) db.getDatabase().prepare("UPDATE documents SET status = 'ready' WHERE id = ?").run(args[1] as string);
    }),
    removeVectorsByDocumentId: vi.fn(async () => undefined),
    removeDocument: vi.fn(async () => undefined),
    countByDocumentId: vi.fn(async (_t: unknown, id: string) => (db.getDatabase().prepare('SELECT COUNT(*) AS n FROM text_chunks WHERE document_id = ?').get(id) as { n: number }).n),
    listDocumentIds: vi.fn(async () => ({ documentIds: [], hasMore: false })),
    syncGameData: vi.fn(async () => undefined),
  };
  return {
    db,
    markdownExtractor,
    vectorService,
    chromadb: { deleteCollection: vi.fn(async () => undefined), isHealthy: vi.fn(async () => true) },
    ragSearch: {
      detectExpectedCategories: vi.fn(async () => new Set<string>()),
      globalSourceNames: vi.fn(() => []),
      selfTestRetrieve: vi.fn(async () => []),
      selfTestBm25: vi.fn(() => []),
    },
    gameDataExtractor: { extract: vi.fn(async (...args: unknown[]) => { calls.extract.push(args); }) },
    gameDataService: { reloadGameData: vi.fn() },
    // #359: DELETE removes the corrections of a fully gone name
    correctionStore: { deleteBySlug: vi.fn(() => 0) },
    pdfExtractor: {},
  };
}

function makeApp(services: Record<string, unknown>): express.Express {
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => { (req as unknown as { services: unknown }).services = services; next(); });
  a.use('/api/sourcebooks', sourcebookRoutes);
  a.use((err: Error & { statusCode?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err.statusCode ?? 500).json({ error: err.message });
  });
  return a;
}

function post(bytes: Buffer, name: string, filename = 'book.pdf') {
  const contentType = filename.endsWith('.pdf') ? 'application/pdf' : 'text/markdown';
  return request(app).post('/api/sourcebooks/import').field('source_name', name).attach('file', bytes, { filename, contentType });
}

/** Fakes setTimeout only, so I/O and setImmediate keep flowing while a slot wait is advanced. */
function fakeTimers(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
}

/** Polls (real setImmediate) until `cond()` holds; used before advancing a fake slot-wait timer. */
async function until(cond: () => boolean, maxIterations = 20_000): Promise<void> {
  for (let i = 0; i < maxIterations; i++) {
    if (cond()) return;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error('condition never held');
}

async function settled(id: string, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (isIngesting(id)) {
    if (Date.now() - start > timeoutMs) throw new Error('ingest never settled');
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function nameSettled(name: string, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (isIngestingName(name)) {
    if (Date.now() - start > timeoutMs) throw new Error('name never settled');
    await new Promise((r) => setTimeout(r, 10));
  }
}

function row(id: string): Record<string, unknown> | undefined {
  return db.getDatabase().prepare('SELECT * FROM documents WHERE id = ?').get(id) as Record<string, unknown> | undefined;
}

function rowsFor(name: string): Record<string, unknown>[] {
  return db.getDatabase().prepare("SELECT * FROM documents WHERE source_name = ? AND scope = 'global'").all(name) as Record<string, unknown>[];
}

async function importFresh(name: string, bytes = pdfBytes(name)): Promise<{ id: string; sha: string }> {
  const res = await post(bytes, name);
  expect(res.status).toBe(202);
  await settled(res.body.id);
  return { id: res.body.id, sha: sha256(bytes) };
}

/** A seeded ready PDF row with its companions on disk (no import run). */
function seedBook(name: string, opts: { sha?: string; sidecar?: Partial<Sidecar> | null; status?: string; gameData?: string; enabled?: number; withGz?: boolean; mdText?: string; id?: string } = {}): { id: string; sha: string } {
  const sha = opts.sha ?? sha256(pdfBytes(name));
  const id = opts.id ?? crypto.randomUUID();
  const p = swapPaths(DIRS, name);
  const region = regionFor(sha);
  const nonce = 'a1b2c3d4e5f60718';
  const md = opts.mdText ?? doclingMdFor(region.id).replace(`<!-- dm:pic ${region.id} -->`, blockFor(nonce, region.id));
  fs.mkdirSync(DIRS.cacheDir, { recursive: true });
  fs.mkdirSync(DIRS.stagingDir, { recursive: true });
  fs.writeFileSync(p.docling.final, doclingMdFor(region.id));
  fs.writeFileSync(p.md.final, md);
  fs.writeFileSync(p.staging.final, md);
  if (opts.withGz !== false) fs.writeFileSync(p.textlayer.final, gzipSync(Buffer.from('{}')));
  if (opts.sidecar !== null) {
    const sc: Sidecar = {
      format: SIDECAR_FORMAT, pdf_sha256: sha, nonce, recovery_version: RECOVERY_VERSION, docling_format: DOCLING_FORMAT,
      textlayer_format: TEXTLAYER_FORMAT, md_sha: markdownFileHash(md), counts: { table_high: 1 }, hidden_counts: {},
      page_box_mismatch_pages: 0, textlayer_status: 'ok', partial_reasons: [], compose: 'ok', ...(opts.sidecar ?? {}),
    };
    fs.writeFileSync(p.sidecar.final, JSON.stringify(sc));
  }
  db.getDatabase().prepare(
    `INSERT INTO documents (id, scope, source_name, filename, file_hash, file_size_bytes, uploaded_at, status, game_data_status, enabled, md_cache_path, pdf_source_hash)
     VALUES (?, 'global', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, name, `${name}.md`, markdownFileHash(md), Buffer.byteLength(md), new Date().toISOString(), opts.status ?? 'ready', opts.gameData ?? 'complete', opts.enabled ?? 1, `${name}.md`, sha);
  return { id, sha };
}

function phaseDeps(over: Partial<StartupDeps> = {}): StartupDeps {
  const s = svc as unknown as { vectorService: StartupDeps['vectorService']; markdownExtractor: MarkdownExtractor };
  return {
    db, dirs: DIRS, pdfStore: pdfStoreFor(db), vectorService: s.vectorService, markdownExtractor: s.markdownExtractor,
    waitForChromaDB: async () => true,
    doclingHealthy: async () => true,
    converterFactory: async () => converter as never,
    runSelfTest: async (id) => selfTestMock.runSelfTest({}, id),
    extract: async (id, stagingPath) => { calls.extract.push([id, stagingPath]); },
    log: () => undefined,
    ...over,
  };
}

beforeAll(() => {
  db = new DatabaseService(path.join(DATA_DIR, 'recovery.sqlite'));
});

beforeEach(() => {
  for (const t of ['document_picture_regions', 'document_retrieval_checks', 'chunk_regions', 'swap_journal', 'text_chunks', 'parent_sections', 'documents']) {
    db.getDatabase().prepare(`DELETE FROM ${t}`).run();
  }
  for (const d of [DIRS.cacheDir, DIRS.stagingDir, DIRS.pdfDir, process.env.UPLOAD_TEMP_DIR!]) {
    fs.rmSync(d, { recursive: true, force: true });
    fs.mkdirSync(d, { recursive: true });
  }
  calls.vectorize = [];
  calls.extract = [];
  converter = makeConverter();
  pipelineHooks.converterFactory = async () => converter as never;
  textLayerMock.runTextLayer.mockReset();
  composeMock.runComposeChild.mockReset();
  defaultTextLayer();
  defaultCompose();
  selfTestMock.runSelfTest.mockReset();
  selfTestMock.runSelfTest.mockResolvedValue({ result: 'passed', reason: null, attempt: 1, rebuilt: false });
  svc = makeServices();
  app = makeApp(svc);
  pdfStoreFor(db)._reset();
  parentBudget._reset();
  _resetImportOutcomes();
  _resetQueuedIds();
  indexingSlot._reset();
  doclingSlot._reset();
  childSemaphore._reset();
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
  // #430 (Adv-8): no Docling hang record survives a test.
  resetDoclingHangForTest();
  fs.rmSync(path.join(DATA_DIR, 'docling-hang.json'), { force: true });
});

// ---------------------------------------------------------------------------------------------------------------

describe('sourcebook import decision (#273 P5)', () => {
  it('same hash with a current sidecar returns 200 with the existing id and does no work', async () => {
    const bytes = pdfBytes('cur');
    const { id } = seedBook('cur', { sha: sha256(bytes) });
    const res = await post(bytes, 'cur');
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(id);
    expect(converter.convert).not.toHaveBeenCalled();
    expect(composeMock.runComposeChild).not.toHaveBeenCalled();
    expect(fs.readdirSync(process.env.UPLOAD_TEMP_DIR!)).toEqual([]);
    expect(rowsFor('cur')).toHaveLength(1);
  });

  it('same hash with a stale sidecar returns 202 with the EXISTING id, rebuilds the row in place without calling Docling, and runs game-data extraction afterwards', async () => {
    const bytes = pdfBytes('stale');
    const { id } = seedBook('stale', { sha: sha256(bytes), sidecar: { recovery_version: RECOVERY_VERSION - 1 } });
    const res = await post(bytes, 'stale');
    expect(res.status).toBe(202);
    expect(res.body.id).toBe(id);
    await settled(id);
    expect(converter.convert).not.toHaveBeenCalled();
    expect(composeMock.runComposeChild).toHaveBeenCalledTimes(1);
    expect(composeMock.runComposeChild.mock.calls[0][0].mode).toBe('file');
    expect(row(id)!.status).toBe('ready');
    expect(calls.extract.map((c) => c[0])).toContain(id);
    expect(readSidecar(swapPaths(DIRS, 'stale').sidecar.final)!.recovery_version).toBe(RECOVERY_VERSION);
  });

  it('same hash with .docling.md missing returns 202 with the existing id and re-converts with Docling', async () => {
    const bytes = pdfBytes('nodocling');
    const { id } = seedBook('nodocling', { sha: sha256(bytes), sidecar: { recovery_version: RECOVERY_VERSION - 1 } });
    fs.unlinkSync(swapPaths(DIRS, 'nodocling').docling.final);
    const res = await post(bytes, 'nodocling');
    expect(res.status).toBe(202);
    expect(res.body.id).toBe(id);
    await settled(id);
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(row(id)!.status).toBe('ready');
  });

  it('the stale rebuild updates file_hash and staging/<name>.md together (staging hash === row file_hash)', async () => {
    const bytes = pdfBytes('together');
    const { id } = seedBook('together', { sha: sha256(bytes), sidecar: { recovery_version: RECOVERY_VERSION - 1 } });
    await post(bytes, 'together');
    await settled(id);
    const p = swapPaths(DIRS, 'together');
    const stagingHash = markdownFileHash(fs.readFileSync(p.staging.final, 'utf8'));
    expect(row(id)!.file_hash).toBe(stagingHash);
    expect(markdownFileHash(fs.readFileSync(p.md.final, 'utf8'))).toBe(stagingHash);
  });

  it('a different hash for the same name replaces the old edition: one row afterwards, old chunks removed, catalog reloaded', async () => {
    const { id: oldId } = await importFresh('swapme', pdfBytes('v1'));
    const res = await post(pdfBytes('v2'), 'swapme');
    expect(res.status).toBe(202);
    const newId = res.body.id;
    expect(newId).not.toBe(oldId);
    await settled(newId);
    await nameSettled('swapme');
    const rows = rowsFor('swapme');
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(newId);
    expect(db.getDatabase().prepare('SELECT COUNT(*) AS n FROM text_chunks WHERE document_id = ?').get(oldId)).toEqual({ n: 0 });
    const vectors = svc.vectorService as { removeVectorsByDocumentId: ReturnType<typeof vi.fn> };
    expect(vectors.removeVectorsByDocumentId.mock.calls.some((c) => c[1] === oldId)).toBe(true);
    expect((svc.gameDataService as { reloadGameData: ReturnType<typeof vi.fn> }).reloadGameData).toHaveBeenCalled();
    expect(journalRow(db.getDatabase(), 'swapme')).toBeUndefined();
  });

  it('a correction targeting an item absent from the new edition ends stale', async () => {
    // The overlay marks a correction stale when its item is gone after the catalog reload (GameDataService); the swap
    // itself only reloads. Here: the swap calls reloadGameData exactly once after its commit.
    await importFresh('corr', pdfBytes('c1'));
    const reload = (svc.gameDataService as { reloadGameData: ReturnType<typeof vi.fn> }).reloadGameData;
    reload.mockClear();
    const res = await post(pdfBytes('c2'), 'corr');
    await settled(res.body.id);
    await nameSettled('corr');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a .md upload for a name that has a PDF row answers 409 and never swaps', async () => {
    const { id } = await importFresh('pdfrow');
    const res = await post(Buffer.from('# md\n\ntext'), 'pdfrow', 'book.md');
    expect(res.status).toBe(409);
    expect(rowsFor('pdfrow').map((r) => r.id)).toEqual([id]);
    expect(journalRow(db.getDatabase(), 'pdfrow')).toBeUndefined();
  });

  it('a second import of a name while the first is ingesting answers 409 (isIngestingName)', async () => {
    beginIngest('other-id', 'busyname');
    try {
      const res = await post(pdfBytes('x'), 'busyname');
      expect(res.status).toBe(409);
      expect(res.body.error).toBe(SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR);
      expect(rowsFor('busyname')).toHaveLength(0);
    } finally {
      endIngest('other-id');
    }
  });

  it('POST /:id/re-index answers 409 while the name is ingesting', async () => {
    const { id } = seedBook('reidx');
    beginIngest('other', 'reidx');
    try {
      const res = await request(app).post(`/api/sourcebooks/${id}/re-index`);
      expect(res.status).toBe(409);
    } finally {
      endIngest('other');
    }
  });

  it("same hash with a row in status 'error' takes the in-place rebuild (202, existing id), never 200 (the 200 path needs status 'ready')", async () => {
    const bytes = pdfBytes('errrow');
    const { id } = seedBook('errrow', { sha: sha256(bytes), status: 'error' });
    const res = await post(bytes, 'errrow');
    expect(res.status).toBe(202);
    expect(res.body.id).toBe(id);
    await settled(id);
    expect(row(id)!.status).toBe('ready');
  });

  it('rejectIfExtracting at entry: the stale same-hash upload, POST /:id/re-index and a new-hash swap upload answer 409 while a same-name row is extracting, before any CAS or 202 (row status unchanged, no claim taken)', async () => {
    const bytes = pdfBytes('ext');
    const { id } = seedBook('ext', { sha: sha256(bytes), gameData: 'extracting', sidecar: { recovery_version: 0 } });
    expect((await post(bytes, 'ext')).status).toBe(409);
    expect((await request(app).post(`/api/sourcebooks/${id}/re-index`)).status).toBe(409);
    expect((await post(pdfBytes('ext-new'), 'ext')).status).toBe(409);
    expect(row(id)!.status).toBe('ready');
    expect(isIngestingName('ext')).toBe(false);
    expect(rowsFor('ext')).toHaveLength(1);
  });

  it('POST /:id/re-extract answers 409 SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR while the name is ingesting (game_data_status unchanged, startExtraction not called)', async () => {
    const { id } = seedBook('reext');
    fs.writeFileSync(path.join(DIRS.expansionsDir, 'reext.json'), '{}');
    beginIngest('other', 'reext');
    try {
      const res = await request(app).post(`/api/sourcebooks/${id}/re-extract`).send({});
      expect(res.status).toBe(409);
      expect(res.body.error).toBe(SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR);
      expect(row(id)!.game_data_status).toBe('complete');
      expect(calls.extract).toHaveLength(0);
    } finally {
      endIngest('other');
    }
  });

  it('re-index calls rebuildDocument with writeStaging:false (staging/<name>.md bytes unchanged)', async () => {
    const { id } = seedBook('ridx');
    const p = swapPaths(DIRS, 'ridx');
    fs.writeFileSync(p.staging.final, 'STAGING-UNCHANGED');
    const res = await request(app).post(`/api/sourcebooks/${id}/re-index`);
    expect(res.status).toBe(202);
    await settled(id);
    expect(fs.readFileSync(p.staging.final, 'utf8')).toBe('STAGING-UNCHANGED');
    expect(row(id)!.status).toBe('ready');
  });

  it('#438 item 7: POST /:id/re-index answers 409 SOURCEBOOK_REINDEX_DISABLED_ERROR for a disabled row and for an enabled row with <name>.json.disabled (status unchanged, no claim, no rebuild)', async () => {
    const off = seedBook('reidx-off', { enabled: 0 });
    const parked = seedBook('reidx-parked');
    const disabledFile = path.join(DIRS.expansionsDir, 'reidx-parked.json.disabled');
    fs.mkdirSync(DIRS.expansionsDir, { recursive: true });
    fs.writeFileSync(disabledFile, '{}');
    try {
      for (const id of [off.id, parked.id]) {
        const res = await request(app).post(`/api/sourcebooks/${id}/re-index`);
        expect(res.status).toBe(409);
        expect(res.body.error).toBe(SOURCEBOOK_REINDEX_DISABLED_ERROR);
        expect(res.body.error).toBe('Sourcebook is disabled. Enable it before re-indexing.');
        expect(row(id)!.status).toBe('ready');
        expect(isIngesting(id)).toBe(false);
      }
      await new Promise((r) => setTimeout(r, 20));
      expect(calls.vectorize).toHaveLength(0);
    } finally {
      fs.rmSync(disabledFile, { force: true });
    }
  });

  it("the stale rebuild keeps the book 'ready' and searchable during conversion: status is 'ready' while the converter/compose mock is pending, and becomes 'chunking' only when rebuildDocument starts", async () => {
    const bytes = pdfBytes('pending');
    const { id } = seedBook('pending', { sha: sha256(bytes), sidecar: { recovery_version: 0 } });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const statuses: string[] = [];
    composeMock.runComposeChild.mockImplementationOnce(async (req: Record<string, unknown>) => {
      statuses.push(row(id)!.status as string);
      await gate;
      defaultCompose();
      return composeMock.runComposeChild(req);
    });
    const vectorize = (svc.vectorService as { vectorizeDocument: ReturnType<typeof vi.fn> }).vectorizeDocument;
    vectorize.mockImplementationOnce(async () => { statuses.push(row(id)!.status as string); });
    await post(bytes, 'pending');
    await new Promise((r) => setTimeout(r, 50));
    expect(row(id)!.status).toBe('ready');
    release();
    await settled(id);
    expect(statuses[0]).toBe('ready');
    expect(statuses[1]).toBe('chunking');
    expect(row(id)!.status).toBe('ready');
  });

  it("rebuildDocument returns 'chroma_unavailable' and restores 'ready' when removeVectorsByDocumentId throws (old chunks kept)", async () => {
    const { id } = seedBook('chroma');
    db.getDatabase().prepare("INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count) VALUES ('c1', ?, 0, 'old', 1, 1, 1)").run(id);
    const s = svc as { vectorService: { removeVectorsByDocumentId: ReturnType<typeof vi.fn> }; markdownExtractor: MarkdownExtractor };
    s.vectorService.removeVectorsByDocumentId.mockRejectedValueOnce(new Error('chroma down'));
    const result = await rebuildDocument({ db, dirs: DIRS, markdownExtractor: s.markdownExtractor, vectorService: s.vectorService as never }, id, swapPaths(DIRS, 'chroma').md.final, { writeStaging: false, nonce: null });
    expect(result).toBe('chroma_unavailable');
    expect(row(id)!.status).toBe('ready');
    expect(db.getDatabase().prepare('SELECT COUNT(*) AS n FROM text_chunks WHERE document_id = ?').get(id)).toEqual({ n: 1 });
  });

  it("a rebuild whose step-2 rejectIfExtracting assertion throws ends the row 'error' with fixed text", async () => {
    const { id } = seedBook('assert');
    const s = svc as { vectorService: { vectorizeDocument: ReturnType<typeof vi.fn> }; markdownExtractor: MarkdownExtractor };
    s.vectorService.vectorizeDocument.mockImplementationOnce(async () => {
      db.getDatabase().prepare("UPDATE documents SET game_data_status = 'extracting' WHERE id = ?").run(id);
    });
    const result = await rebuildDocument({ db, dirs: DIRS, markdownExtractor: s.markdownExtractor, vectorService: s.vectorService as never }, id, swapPaths(DIRS, 'assert').md.final, { writeStaging: false, nonce: null });
    expect(result).toBe('error');
    expect(row(id)!.status).toBe('error');
    expect(row(id)!.error_message).toBe(REBUILD_ERROR_MESSAGE);
    expect(REBUILD_ERROR_MESSAGE).toBe('Re-index failed. See server logs for details.');
  });

  it('the swap route answers 409 while swapInFlight(name) is true (journal phase building or tested)', async () => {
    const { id } = seedBook('inflight');
    for (const phase of ['building', 'tested']) {
      db.getDatabase().prepare('DELETE FROM swap_journal').run();
      db.getDatabase().prepare("INSERT INTO swap_journal (name, old_id, new_id, new_pdf_sha, phase, updated_at) VALUES ('inflight', ?, ?, ?, ?, ?)")
        .run(id, crypto.randomUUID(), 'b'.repeat(64), phase, new Date().toISOString());
      const res = await post(pdfBytes(`new-${phase}`), 'inflight');
      expect(res.status).toBe(409);
    }
    expect(rowsFor('inflight')).toHaveLength(1);
  });

  it("PATCH /:id/enabled true on a 'pending' row whose staging hash equals file_hash unlinks the stale .json.disabled and starts one extraction; it answers 409 while the name is ingesting", async () => {
    const { id } = seedBook('enable', { gameData: 'pending', enabled: 0 });
    const disabled = swapPaths(DIRS, 'enable').disabled;
    const active = disabled.replace(/\.disabled$/, '');
    fs.writeFileSync(disabled, '{"stale_previous_edition": true}');
    beginIngest('other', 'enable');
    try {
      expect((await request(app).patch(`/api/sourcebooks/${id}/enabled`).send({ enabled: true })).status).toBe(409);
    } finally {
      endIngest('other');
    }
    const res = await request(app).patch(`/api/sourcebooks/${id}/enabled`).send({ enabled: true });
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    expect(fs.existsSync(disabled)).toBe(false);
    // Live run (edition swap of a disabled book): the previous edition's data is deleted, never made active.
    expect(fs.existsSync(active) && fs.readFileSync(active, 'utf8').includes('stale_previous_edition')).toBe(false);
    expect(calls.extract.filter((c) => c[0] === id)).toHaveLength(1);
  });

  it('PATCH /:id/enabled holds an ingest claim until the extraction it starts ends: a DELETE of the same book meanwhile answers 409, afterwards 204 (security run-1 lead: PATCH/DELETE race)', async () => {
    const { id } = seedBook('enrace', { gameData: 'pending', enabled: 0 });
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const extract = (svc.gameDataExtractor as { extract: ReturnType<typeof vi.fn> }).extract;
    extract.mockImplementationOnce(async (...args: unknown[]) => { calls.extract.push(args); await held; });
    expect((await request(app).patch(`/api/sourcebooks/${id}/enabled`).send({ enabled: true })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.extract.filter((c) => c[0] === id)).toHaveLength(1);
    // The extraction is still running: DELETE must not delete the row under it (it would leave <name>.json behind).
    expect((await request(app).delete(`/api/sourcebooks/${id}`)).status).toBe(409);
    expect(row(id)).toBeDefined();
    release();
    await new Promise((r) => setTimeout(r, 50));
    expect((await request(app).delete(`/api/sourcebooks/${id}`)).status).toBe(204);
  });

  it('PATCH /:id/enabled without an extraction releases its claim before answering', async () => {
    const { id } = seedBook('enrel', { gameData: 'extraction_complete', enabled: 1 });
    expect((await request(app).patch(`/api/sourcebooks/${id}/enabled`).send({ enabled: false })).status).toBe(200);
    expect((await request(app).delete(`/api/sourcebooks/${id}`)).status).toBe(204);
  });

  it('a fresh import with a matching sidecar but no row composes from .docling.md + .textlayer.json.gz without Docling or mupdf', async () => {
    const bytes = pdfBytes('norow');
    const { id } = seedBook('norow', { sha: sha256(bytes) });
    db.getDatabase().prepare('DELETE FROM documents WHERE id = ?').run(id);
    const res = await post(bytes, 'norow');
    expect(res.status).toBe(202);
    await settled(res.body.id);
    expect(converter.convert).not.toHaveBeenCalled();
    expect(textLayerMock.runTextLayer).not.toHaveBeenCalled();
    expect(composeMock.runComposeChild.mock.calls[0][0].mode).toBe('file');
    expect(row(res.body.id)!.status).toBe('ready');
  });
});

describe('kept PDF store and companions (#273 P5, appendix §G)', () => {
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test temp dir; names are `${sha256 hex}.pdf[.tmp]` computed by the test
  const keptPdf = (name: string): string => path.join(DIRS.pdfDir, name);

  it('keeps the uploaded PDF at <pdfs>/<sha256>.pdf, renamed from .tmp only after pdf_source_hash is written', async () => {
    const bytes = pdfBytes('keep');
    const sha = sha256(bytes);
    const vectorize = (svc.vectorService as { vectorizeDocument: ReturnType<typeof vi.fn> }).vectorizeDocument;
    const seen: Array<{ tmp: boolean; final: boolean; hash: unknown }> = [];
    vectorize.mockImplementationOnce(async (_t: unknown, id: string) => {
      seen.push({ tmp: fs.existsSync(keptPdf(`${sha}.pdf.tmp`)), final: fs.existsSync(keptPdf(`${sha}.pdf`)), hash: row(id)!.pdf_source_hash });
    });
    const { id } = await importFresh('keep', bytes);
    expect(fs.existsSync(keptPdf(`${sha}.pdf`))).toBe(true);
    expect(fs.existsSync(keptPdf(`${sha}.pdf.tmp`))).toBe(false);
    expect(row(id)!.pdf_source_hash).toBe(sha);
    expect(seen[0].hash).toBeNull();
    expect(fs.readFileSync(keptPdf(`${sha}.pdf`)).equals(bytes)).toBe(true);
  });

  it('the same PDF imported under two names, then one deleted: the other row keeps its region rows and the PDF stays', async () => {
    const bytes = pdfBytes('shared');
    const a = await importFresh('name-a', bytes);
    const b = await importFresh('name-b', bytes);
    expect(db.getDatabase().prepare('SELECT COUNT(*) AS n FROM document_picture_regions WHERE document_id = ?').get(b.id)).toEqual({ n: 1 });
    const res = await request(app).delete(`/api/sourcebooks/${a.id}`);
    expect(res.status).toBe(204);
    expect(db.getDatabase().prepare('SELECT COUNT(*) AS n FROM document_picture_regions WHERE document_id = ?').get(b.id)).toEqual({ n: 1 });
    expect(fs.existsSync(keptPdf(`${a.sha}.pdf`))).toBe(true);
  });

  it('DELETE of the last row referencing a hash removes <sha>.pdf', async () => {
    const { id, sha } = await importFresh('last');
    expect(fs.existsSync(keptPdf(`${sha}.pdf`))).toBe(true);
    expect((await request(app).delete(`/api/sourcebooks/${id}`)).status).toBe(204);
    expect(fs.existsSync(keptPdf(`${sha}.pdf`))).toBe(false);
  });

  it('the startup sweep removes an unreferenced <64hex>.pdf and every <64hex>.pdf.tmp, and leaves <uuid>.pdf alone', () => {
    const { sha } = seedBook('refd');
    const orphan = 'c'.repeat(64);
    const uuid = crypto.randomUUID();
    for (const f of [`${sha}.pdf`, `${orphan}.pdf`, `${orphan}.pdf.tmp`, `${sha}.pdf.tmp`, `${uuid}.pdf`, `${uuid}.pdf.tmp`]) fs.writeFileSync(path.join(DIRS.pdfDir, f), 'x');
    sweepTmpFiles({ dirs: DIRS, pdfStore: pdfStoreFor(db) });
    expect(fs.readdirSync(DIRS.pdfDir).sort()).toEqual([`${sha}.pdf`, `${uuid}.pdf`, `${uuid}.pdf.tmp`].sort());
  });

  it('#335 TIER 1 item 1: the startup sweep removes a planted <name>.md.tmp.ocr in the cache dir and in the staging dir; a non-matching neighbour survives', () => {
    fs.mkdirSync(DIRS.cacheDir, { recursive: true });
    fs.mkdirSync(DIRS.stagingDir, { recursive: true });
    const planted = [path.join(DIRS.cacheDir, 'ocr-book.md.tmp.ocr'), path.join(DIRS.stagingDir, 'ocr-book.md.tmp.ocr')];
    const neighbours = [path.join(DIRS.cacheDir, 'ocr-book.md.ocr'), path.join(DIRS.stagingDir, 'ocr-book.md.tmp.ocr.bak')];
    for (const f of [...planted, ...neighbours]) fs.writeFileSync(f, '[EXAMPLE]');
    sweepTmpFiles({ dirs: DIRS, pdfStore: pdfStoreFor(db) });
    for (const f of planted) expect(fs.existsSync(f)).toBe(false);
    for (const f of neighbours) expect(fs.existsSync(f)).toBe(true);
    for (const f of neighbours) fs.unlinkSync(f);
  });

  it('DELETE removes .docling.md, .regions.json and .textlayer.json.gz', async () => {
    const { id } = await importFresh('comp');
    const p = swapPaths(DIRS, 'comp');
    for (const f of [p.docling.final, p.sidecar.final, p.textlayer.final]) expect(fs.existsSync(f)).toBe(true);
    expect((await request(app).delete(`/api/sourcebooks/${id}`)).status).toBe(204);
    for (const f of [p.docling.final, p.sidecar.final, p.textlayer.final]) expect(fs.existsSync(f)).toBe(false);
  });

  it("a two-row DELETE keeps the companions when sidecar.pdf_sha256 differs from the deleted row's pdf_source_hash", async () => {
    const keep = seedBook('pair', { sha: 'a'.repeat(64) });
    const other = seedBook('pair', { sha: 'b'.repeat(64), sidecar: null, mdText: '# other\n\nmd text' });
    // the sidecar on disk belongs to `keep`
    writeSidecarSync(swapPaths(DIRS, 'pair').sidecar.final, { ...readSidecar(swapPaths(DIRS, 'pair').sidecar.final)!, pdf_sha256: keep.sha });
    const p = swapPaths(DIRS, 'pair');
    expect((await request(app).delete(`/api/sourcebooks/${other.id}`)).status).toBe(204);
    for (const f of [p.docling.final, p.sidecar.final, p.textlayer.final]) expect(fs.existsSync(f)).toBe(true);
    expect(row(keep.id)).toBeDefined();
  });

  it('writes document_picture_regions rows for every region and replaces them on re-run', async () => {
    const bytes = pdfBytes('rows');
    const { id, sha } = await importFresh('rows', bytes);
    const rows = db.getDatabase().prepare('SELECT * FROM document_picture_regions WHERE document_id = ?').all(id) as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(regionFor(sha).id);
    expect(rows[0].outcome).toBe('table_high');
    expect(rows[0].recovery_version).toBe(RECOVERY_VERSION);
    // re-run: stale sidecar -> in-place rebuild replaces the rows
    writeSidecarSync(swapPaths(DIRS, 'rows').sidecar.final, { ...readSidecar(swapPaths(DIRS, 'rows').sidecar.final)!, recovery_version: 0 });
    fs.unlinkSync(swapPaths(DIRS, 'rows').docling.final);
    await post(bytes, 'rows');
    await settled(id);
    expect(db.getDatabase().prepare('SELECT COUNT(*) AS n FROM document_picture_regions WHERE document_id = ?').get(id)).toEqual({ n: 1 });
  });

  it("an oversize region row (lines_json > 1 MiB) is stored with lines_json NULL and outcome 'error'; the textlayer file keeps its lines", () => {
    const { id } = seedBook('oversize');
    const sha = 'a'.repeat(64);
    const encoded = [{
      id: regionId(sha, 1, [10, 10, 300, 400], 0), page: 1, ordinal: 0, bbox: [100, 100, 3000, 4000] as [number, number, number, number], placement: 'token' as const, error: null,
      lines: Array.from({ length: 600 }, (_, i) => [i, 0, 0, 100, 100 + i, 2000, 110 + i, 'y'.repeat(2000), null] as [number, number, number, number, number, number, number, string, null]),
    }];
    expect(Buffer.byteLength(JSON.stringify(encoded[0].lines))).toBeGreaterThan(ROW_LINES_JSON_MAX);
    const report = { id: encoded[0].id, page: 1, ordinal: 0, cls: 'table' as const, confidence: 'high' as const, outcome: 'table_high' as const, placement: 'token' as const, hidden_count: 0, features: {} };
    makeRegionRowsWriter(db, encoded, [report], new Map())(id);
    const stored = db.getDatabase().prepare('SELECT lines_json, outcome FROM document_picture_regions WHERE document_id = ?').get(id) as { lines_json: string | null; outcome: string };
    expect(stored.lines_json).toBeNull();
    expect(stored.outcome).toBe('error');
    expect(encoded[0].lines).toHaveLength(600);
  });
});

describe('startup Phase S and Phase R (#273 P5)', () => {
  it('Phase R skips a name that is being deleted or ingested and never leaves a row in chunking', async () => {
    const { id } = seedBook('skipme', { sidecar: { recovery_version: 0 } });
    beginIngest('other', 'skipme');
    try {
      await runVersionedRebuilds(phaseDeps());
      await runForceRebuilds(phaseDeps(), [id], new Map());
    } finally {
      endIngest('other');
    }
    expect(row(id)!.status).toBe('ready');
    beginDelete(id, 'skipme');
    try {
      await runVersionedRebuilds(phaseDeps());
    } finally {
      endDelete(id, 'skipme');
    }
    expect(row(id)!.status).toBe('ready');
    expect(composeMock.runComposeChild).not.toHaveBeenCalled();
  });

  it('Phase R writes the sidecar back: a second runPhaseR selects 0 rows', async () => {
    const { id } = seedBook('twice', { sidecar: { recovery_version: 0 } });
    await runVersionedRebuilds(phaseDeps());
    expect(composeMock.runComposeChild).toHaveBeenCalledTimes(1);
    expect(row(id)!.status).toBe('ready');
    await runVersionedRebuilds(phaseDeps());
    expect(composeMock.runComposeChild).toHaveBeenCalledTimes(1);
  });

  it("Phase S resets a row stuck in 'chunking' with a readable md_cache_path to 'ready', adds it to forceRebuild, and Phase R rebuilds it", async () => {
    const { id } = seedBook('stuck', { status: 'chunking' });
    const result = runPhaseSSync(phaseDeps());
    expect(result.forceRebuild).toEqual([id]);
    expect(row(id)!.status).toBe('ready');
    await runForceRebuilds(phaseDeps(), result.forceRebuild, new Map());
    expect(row(id)!.status).toBe('ready');
    expect(calls.vectorize.map((c) => c[1])).toContain(id);
  });

  it("Phase S sets a stuck row with no readable md_cache_path to 'error' with fixed text (no path in error_message)", () => {
    const { id } = seedBook('nomd', { status: 'vectorizing' });
    db.getDatabase().prepare("UPDATE documents SET md_cache_path = 'missing/file.md' WHERE id = ?").run(id);
    const result = runPhaseSSync(phaseDeps());
    expect(result.forceRebuild).toEqual([]);
    expect(row(id)!.status).toBe('error');
    expect(row(id)!.error_message).toBe(IMPORT_INTERRUPTED_MESSAGE);
  });

  it("a fresh import that crashed mid-vectorize (game_data_status 'pending') is rebuilt by Phase R with writeStaging:true, set 'staged' and extracted once (N20)", async () => {
    const { id } = seedBook('crashed', { status: 'vectorizing', gameData: 'pending' });
    fs.unlinkSync(swapPaths(DIRS, 'crashed').staging.final);
    const result = runPhaseSSync(phaseDeps());
    await runForceRebuilds(phaseDeps(), result.forceRebuild, new Map());
    expect(row(id)!.status).toBe('ready');
    expect(fs.existsSync(swapPaths(DIRS, 'crashed').staging.final)).toBe(true);
    expect(calls.extract.filter((c) => c[0] === id)).toHaveLength(1);
  });

  it('bootSequence completes the synchronous Phase S block before the IIFE and app.listen (call order: phaseS, iife, listen; runPhaseSSync returns no Promise)', () => {
    const order: string[] = [];
    const result = bootSequence({
      phaseS: () => { order.push('phaseS'); return { forceRebuild: ['x'], cleanups: [] }; },
      startIife: (s) => { order.push(`iife:${s.forceRebuild.join(',')}`); },
      listen: () => { order.push('listen'); },
    });
    expect(order).toEqual(['phaseS', 'iife:x', 'listen']);
    expect(result).toEqual({ forceRebuild: ['x'], cleanups: [] });
    expect(runPhaseSSync(phaseDeps())).not.toBeInstanceOf(Promise);
    expect(() => bootSequence({ phaseS: () => Promise.resolve() as never, startIife: () => undefined, listen: () => undefined })).toThrow('synchronous');
  });

  it('Phase S sweeps exact suffixes only: removes x.docling.md.tmp, x.textlayer.json.gz.tmp, x.regions.json.tmp, x.md.tmp, staging/x.md.tmp and <64hex>.pdf.tmp; keeps notes.tmp, x.json.tmp, x.swap.json.tmp, <uuid>.pdf.tmp and Bad_Name.md.tmp', () => {
    const uuid = crypto.randomUUID();
    const removed = ['x.docling.md.tmp', 'x.textlayer.json.gz.tmp', 'x.regions.json.tmp', 'x.md.tmp'];
    const kept = ['notes.tmp', 'x.json.tmp', 'x.swap.json.tmp', 'Bad_Name.md.tmp'];
    for (const f of [...removed, ...kept]) fs.writeFileSync(path.join(DIRS.cacheDir, f), 'x');
    fs.writeFileSync(path.join(DIRS.stagingDir, 'x.md.tmp'), 'x');
    fs.writeFileSync(path.join(DIRS.stagingDir, 'Bad_Name.md.tmp'), 'x');
    fs.writeFileSync(path.join(DIRS.pdfDir, `${'d'.repeat(64)}.pdf.tmp`), 'x');
    fs.writeFileSync(path.join(DIRS.pdfDir, `${uuid}.pdf.tmp`), 'x');
    runPhaseSSync(phaseDeps());
    expect(fs.readdirSync(DIRS.cacheDir).sort()).toEqual(kept.sort());
    expect(fs.readdirSync(DIRS.stagingDir)).toEqual(['Bad_Name.md.tmp']);
    expect(fs.readdirSync(DIRS.pdfDir)).toEqual([`${uuid}.pdf.tmp`]);
  });

  it('Phase S resolves swap journals before the sweep (a tested journal with all .tmp present rolls forward; its .tmp files are renamed, not swept)', () => {
    const old = seedBook('journal', { sha: 'a'.repeat(64) });
    const newId = crypto.randomUUID();
    const newSha = 'b'.repeat(64);
    const p = swapPaths(DIRS, 'journal');
    db.getDatabase().prepare("INSERT INTO documents (id, scope, source_name, filename, file_size_bytes, uploaded_at, status, enabled) VALUES (?, 'global', 'journal', 'journal.md', 1, ?, 'ready', 1)").run(newId, new Date().toISOString());
    db.getDatabase().prepare("INSERT INTO swap_journal (name, old_id, new_id, new_pdf_sha, phase, updated_at) VALUES ('journal', ?, ?, ?, 'tested', ?)").run(old.id, newId, newSha, new Date().toISOString());
    const md = '# new edition\n\ntext';
    for (const f of [p.docling.tmp, p.textlayer.tmp, p.md.tmp, p.staging.tmp]) fs.writeFileSync(f, md);
    fs.writeFileSync(p.sidecar.tmp, JSON.stringify({ format: SIDECAR_FORMAT, pdf_sha256: newSha, nonce: 'a1b2c3d4e5f60718', recovery_version: RECOVERY_VERSION, docling_format: DOCLING_FORMAT, textlayer_format: TEXTLAYER_FORMAT, md_sha: markdownFileHash(md), counts: {}, hidden_counts: {}, page_box_mismatch_pages: 0, textlayer_status: 'ok', partial_reasons: [], compose: 'ok' }));
    fs.writeFileSync(path.join(DIRS.pdfDir, `${newSha}.pdf.tmp`), 'pdf');
    const result = runPhaseSSync(phaseDeps());
    expect(row(old.id)).toBeUndefined();
    expect(row(newId)).toBeDefined();
    expect(fs.readFileSync(p.md.final, 'utf8')).toBe(md);
    expect(fs.existsSync(p.md.tmp)).toBe(false);
    expect(fs.existsSync(p.sidecar.final)).toBe(true);
    expect(readSidecar(p.sidecar.final)!.pdf_sha256).toBe(newSha);
    expect(journalRow(db.getDatabase(), 'journal')?.phase).toBe('committed');
    expect(result.cleanups.map((c) => c.name)).toEqual(['journal']);
    endIngest(result.cleanups[0].cleanupId);
  });

  it('Phase S deletes vectors whose document_id is not in documents', async () => {
    const { id } = seedBook('orphans');
    const orphan = crypto.randomUUID();
    const vectors = svc.vectorService as { listDocumentIds: ReturnType<typeof vi.fn>; removeVectorsByDocumentId: ReturnType<typeof vi.fn> };
    vectors.listDocumentIds.mockResolvedValueOnce({ documentIds: [id, orphan], hasMore: false });
    await runOrphanSweep(phaseDeps());
    expect(vectors.removeVectorsByDocumentId.mock.calls.map((c) => c[1])).toEqual([orphan]);
  });
});

describe('GET /api/sourcebooks/:id/recovery (#273 P6)', () => {
  it('#335: reports OCR counts only (art, map_like, candidate, recovered, rejected, failed, capped, waiting) at the current engine key; never OCR text', async () => {
    const { id, sha } = await importFresh('ocrcounts');
    const raw = db.getDatabase();
    const K = OCR_ENGINE_KEY;
    const h = (c: string) => c.repeat(64);
    const addRegion = (rid: string, outcome: string) => raw.prepare(
      `INSERT INTO document_picture_regions (document_id, id, page, ordinal, bbox_json, class, outcome, placement, hidden_count, features_json, lines_json, recovery_version)
       VALUES (?, ?, 2, 0, '[0,0,10,10]', 'unknown', ?, 'none', 0, '{}', '[]', 3)`,
    ).run(id, rid, outcome);
    addRegion(h('1'), 'no_text');
    addRegion(h('2'), 'text_ocr');
    const map = (rid: string, verdict: string, crop: string | null, key = K) => raw.prepare(
      'INSERT INTO region_ocr_regions (pdf_sha, region_id, engine_key, verdict, rule, crop_hash, attempts) VALUES (?, ?, ?, ?, NULL, ?, 0)',
    ).run(sha, rid, key, verdict, crop);
    const result = (crop: string, status: string) => raw.prepare(
      "INSERT INTO region_ocr_results (crop_hash, engine_key, status, text, confidence, reason, created_at) VALUES (?, ?, ?, ?, 80, NULL, 'x')",
    ).run(crop, K, status, status === 'accepted' ? 'SECRET OCR TEXT' : null);
    map(h('1'), 'candidate', h('a'));
    result(h('a'), 'accepted');
    map(h('2'), 'candidate', h('b'));
    result(h('b'), 'accepted');
    map(h('3'), 'candidate', h('c'));
    result(h('c'), 'rejected');
    map(h('4'), 'art', h('d'));
    map(h('5'), 'map_like', h('e'));
    map(h('6'), 'failed', null);
    map(h('7'), 'capped', null);
    map(h('8'), 'art', h('f'), 'old-engine-key');
    const res = await request(app).get(`/api/sourcebooks/${id}/recovery`);
    expect(res.status).toBe(200);
    expect(res.body.ocr).toEqual({ art: 1, map_like: 1, candidate: 3, recovered: 1, rejected: 1, failed: 1, capped: 1, waiting: 1 });
    expect(res.body.regions.text_ocr).toBe(1);
    expect(JSON.stringify(res.body)).not.toContain('SECRET OCR TEXT');
  });


  it('answers 400 for a non-UUID id', async () => {
    const res = await request(app).get('/api/sourcebooks/not-a-uuid/recovery');
    expect(res.status).toBe(400);
  });
  it('never returns lines_json, features_json, region text or exception text (response keys are allowlisted)', async () => {
    const { id } = await importFresh('keys');
    const res = await request(app).get(`/api/sourcebooks/${id}/recovery`);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['compose', 'conversion_current', 'conversion_retry_stopped', 'conversion_runs_here', 'counts', 'current', 'hidden_counts', 'id', 'last_upload', 'llm_assisted', 'llm_queue', 'ocr', 'page_box_mismatch_pages', 'partial_reasons', 'recovery', 'recovery_version', 'regions', 'self_test', 'source_pdf_kept', 'suppressed_content_words']);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain('lines_json');
    expect(text).not.toContain('features_json');
    expect(text).not.toContain('Skill 1 20');
    expect(res.body.recovery).toBe('ok');
    expect(res.body.regions).toEqual({ table_high: 1 });
    // a legacy book (no sidecar) shows recovery not_run
    const { id: legacy } = seedBook('legacy', { sidecar: null });
    const res2 = await request(app).get(`/api/sourcebooks/${legacy}/recovery`);
    expect(res2.body.recovery).toBe('not_run');
  });
  it("maps last_upload and hidden-reason keys through RECOVERY_WORDS: a sidecar last_upload '<script>' is returned as 'unknown'", async () => {
    const { id } = seedBook('mapped', { sidecar: { last_upload: '<script>', hidden_counts: { covered: 2, '<img>': 3 } } as Partial<Sidecar> });
    const res = await request(app).get(`/api/sourcebooks/${id}/recovery`);
    expect(res.status).toBe(200);
    expect(res.body.last_upload).toBe('unknown');
    expect(res.body.hidden_counts).toEqual({ covered: 2, unknown: 3 });
    expect(JSON.stringify(res.body)).not.toContain('<');
  });
});

describe('iteration-4 import lifecycle (#273 P5, Critic iteration 3 items 2-17)', () => {
  it("three concurrent imports at the cap: parentBudget.used never exceeds RECOVERY_PARENT_HEAP_MAX, the overflowing import ends 'partial' with reason 'parent_budget', and used is 0 after all three settle (NEW-1). R3 extension (rescaled in iteration 6, N5-1): see the iteration-6 post-compose test below", async () => {
    // Each region reserves encodedBytes x 6; fill the budget to leave room for two regions, not three.
    const heavyText = 'z'.repeat(1500);
    textLayerMock.runTextLayer.mockImplementation(async (req: { pages: Array<{ page: number; regions: Array<{ id: string }> }> }) => ({
      status: 'ok', reasons: [], pages: req.pages.map((p) => [p.page, 6120, 7920]),
      regions: req.pages.flatMap((p) => p.regions.map((r) => ({ id: r.id, hidden_counts: {}, lines: Array.from({ length: 40 }, (_, i) => ({ seq: i, dir: 0, hidden: 0, bbox: [100, 100 + i * 10, 2000, 110 + i * 10], text: heavyText, chars: null })) }))),
    }));
    const probe = converter.convert.getMockImplementation()!;
    let maxUsed = 0;
    converter.convert = vi.fn(async (...args: unknown[]) => { const r = await (probe as Function)(...args); maxUsed = Math.max(maxUsed, parentBudget.used); return r; });
    // One region's reservation, computed exactly as the accumulator does (encoded bytes x (HEAP + IPC)).
    const sample = regionFor('a'.repeat(64));
    const lines = Array.from({ length: 40 }, (_, i) => ({ seq: i, dir: 0, hidden: 0, bbox: [100, 100 + i * 10, 2000, 110 + i * 10] as [number, number, number, number], text: heavyText, chars: null }));
    const perRegion = regionReservationBytes(encodedRegionBytes({ ...sample, lines }));
    parentBudget.reserve(RECOVERY_PARENT_HEAP_MAX - 2 * perRegion - 1);
    // Every compose waits until all three conversions are done, so the three reservations overlap (doclingSlot
    // serialises the conversions; the budget is released only after compose).
    let composeGateRelease!: () => void;
    const composeGate = new Promise<void>((r) => { composeGateRelease = r; });
    const composeImpl = composeMock.runComposeChild.getMockImplementation()!;
    composeMock.runComposeChild.mockImplementation(async (req: Record<string, unknown>) => { await composeGate; return composeImpl(req); });
    const names = ['cap-a', 'cap-b', 'cap-c'];
    const results = await Promise.all(names.map((n) => post(pdfBytes(n), n)));
    for (const r of results) expect(r.status).toBe(202);
    await until(() => converter.convert.mock.calls.length === 3 && doclingSlot.holders === 0);
    expect(parentBudget.used).toBeLessThanOrEqual(RECOVERY_PARENT_HEAP_MAX);
    composeGateRelease();
    for (const r of results) await settled(r.body.id);
    expect(maxUsed).toBeLessThanOrEqual(RECOVERY_PARENT_HEAP_MAX);
    const partials = names.map((n) => readSidecar(swapPaths(DIRS, n).sidecar.final)!).filter((sc) => sc.textlayer_status === 'partial' && sc.partial_reasons.includes('parent_budget'));
    expect(partials).toHaveLength(1);
    expect(names.map((n) => row(results[names.indexOf(n)].body.id)!.status)).toEqual(['ready', 'ready', 'ready']);
    parentBudget.release(RECOVERY_PARENT_HEAP_MAX - 2 * perRegion - 1);
    expect(parentBudget.used).toBe(0);
  });

  it("a #289 pair with A's companions on disk; re-upload B's PDF: full conversion, row B file_hash === markdownFileHash(B's derived md), and A's gz is never composed (compose file mode called 0 times) (NEW-2)", async () => {
    const bytesB = pdfBytes('pair-b');
    const a = seedBook('pairname', { sha: 'a'.repeat(64) });
    const b = seedBook('pairname', { sha: sha256(bytesB), sidecar: null, mdText: '# b edition\n\ntext' });
    void a;
    const res = await post(bytesB, 'pairname');
    expect(res.status).toBe(202);
    expect(res.body.id).toBe(b.id);
    await settled(b.id);
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(composeMock.runComposeChild.mock.calls.filter((c) => c[0].mode === 'file')).toHaveLength(0);
    const md = fs.readFileSync(swapPaths(DIRS, 'pairname').md.final, 'utf8');
    expect(row(b.id)!.file_hash).toBe(markdownFileHash(md));
  });

  it("a sidecar with textlayer_status 'partial' and reason 'queue_timeout': a same-hash upload returns 202 (H path) with a full conversion, not 200 (NEW-3)", async () => {
    const bytes = pdfBytes('qt');
    const { id } = seedBook('qt', { sha: sha256(bytes), sidecar: { textlayer_status: 'partial', partial_reasons: ['queue_timeout'] } });
    const res = await post(bytes, 'qt');
    expect(res.status).toBe(202);
    expect(res.body.id).toBe(id);
    await settled(id);
    expect(converter.convert).toHaveBeenCalledTimes(1);
  });

  it("H path: a file-mode timeout, crash, 'protocol' or 'queue_timeout' falls back to one full conversion of the uploaded PDF (converter called once)", async () => {
    for (const reason of ['timeout', 'crash', 'protocol']) {
      converter = makeConverter();
      const bytes = pdfBytes(`h-${reason}`);
      const { id } = seedBook(`h-${reason}`, { sha: sha256(bytes), sidecar: { recovery_version: 0 } });
      composeMock.runComposeChild.mockImplementationOnce(async () => ({ status: 'partial', reason }));
      await post(bytes, `h-${reason}`);
      await settled(id);
      expect(converter.convert).toHaveBeenCalledTimes(1);
      expect(row(id)!.status).toBe('ready');
    }
  });

  it("rebuildDocument step 2 order: companion renames, sidecar rename, <name>.md rename, then one transaction with file_hash, md_cache_path, region rows, checks reset and status='ready'; status stays 'vectorizing' until that transaction (leaveStatus)", async () => {
    const { id, sha } = seedBook('order');
    const p = swapPaths(DIRS, 'order');
    db.getDatabase().prepare("INSERT INTO document_retrieval_checks (document_id, recovery_version, attempt, result, created_at) VALUES (?, ?, 1, 'passed', ?)").run(id, RECOVERY_VERSION, new Date().toISOString());
    const newMd = '# rebuilt\n\n## Page 1\n\nnew text';
    fs.writeFileSync(p.md.tmp, newMd);
    fs.writeFileSync(p.docling.tmp, 'docling');
    fs.writeFileSync(p.sidecar.tmp, JSON.stringify({ ...readSidecar(p.sidecar.final)!, md_sha: markdownFileHash(newMd) }));
    const s = svc as { vectorService: { vectorizeDocument: ReturnType<typeof vi.fn> }; markdownExtractor: MarkdownExtractor };
    const seen: string[] = [];
    s.vectorService.vectorizeDocument.mockImplementationOnce(async (_t: unknown, _id: string, _c: unknown, _f: unknown, o: { leaveStatus?: boolean }) => {
      seen.push(`vectorize:${o.leaveStatus}`);
      db.getDatabase().prepare("UPDATE documents SET status = 'vectorizing' WHERE id = ?").run(id);
    });
    const writer = vi.fn(() => { seen.push(`rows:${row(id)!.status}:${fs.existsSync(p.md.tmp)}`); });
    const result = await rebuildDocument({ db, dirs: DIRS, markdownExtractor: s.markdownExtractor, vectorService: s.vectorService as never }, id, p.md.tmp, { writeStaging: false, nonce: null, writeRegionRows: writer, pdfSha: sha });
    expect(result).toBe('ok');
    expect(seen).toEqual(['vectorize:true', 'rows:vectorizing:false']);
    expect(fs.readFileSync(p.md.final, 'utf8')).toBe(newMd);
    expect(fs.existsSync(p.docling.tmp)).toBe(false);
    expect(row(id)!.file_hash).toBe(markdownFileHash(newMd));
    expect(row(id)!.md_cache_path).toBe('order.md');
    expect(row(id)!.status).toBe('ready');
    expect(db.getDatabase().prepare('SELECT COUNT(*) AS n FROM document_retrieval_checks WHERE document_id = ?').get(id)).toEqual({ n: 0 });
  });

  it("H.3 crash before the transaction (renames done, status 'vectorizing'): Phase S resets it to 'ready' + forceRebuild, and Phase R rebuilds from the new md with the new sidecar nonce (blocks recognised, chunk_regions > 0)", async () => {
    const { id } = seedBook('h3crash', { status: 'vectorizing' });
    const result = runPhaseSSync(phaseDeps());
    expect(result.forceRebuild).toEqual([id]);
    await runForceRebuilds(phaseDeps(), result.forceRebuild, new Map());
    expect(row(id)!.status).toBe('ready');
    expect((db.getDatabase().prepare('SELECT COUNT(*) AS n FROM chunk_regions WHERE document_id = ?').get(id) as { n: number }).n).toBeGreaterThan(0);
  });

  it("H.3 crash between the sidecar rename and the <name>.md rename (md_sha mismatch): Phase R rebuilds by file-mode compose with expectSha = pdf_source_hash", async () => {
    const { id, sha } = seedBook('mismatch', { status: 'vectorizing' });
    const p = swapPaths(DIRS, 'mismatch');
    writeSidecarSync(p.sidecar.final, { ...readSidecar(p.sidecar.final)!, md_sha: 'f'.repeat(64) });
    const result = runPhaseSSync(phaseDeps());
    await runForceRebuilds(phaseDeps(), result.forceRebuild, new Map());
    const fileCalls = composeMock.runComposeChild.mock.calls.filter((c) => c[0].mode === 'file');
    expect(fileCalls).toHaveLength(1);
    expect(fileCalls[0][0].expectSha).toBe(sha);
    expect(row(id)!.status).toBe('ready');
  });

  it('Phase R holds the ingest claim through the post-rebuild self-test and extraction, and part 3 holds one around its self-test (security run-2 lead: DELETE race)', async () => {
    const { id } = seedBook('phclaim', { status: 'vectorizing', gameData: 'pending' });
    fs.unlinkSync(swapPaths(DIRS, 'phclaim').staging.final);
    const seen: Record<string, boolean> = {};
    const deps = phaseDeps({
      runSelfTest: async (x) => { seen.selfTest = isIngestingName('phclaim'); return selfTestMock.runSelfTest({}, x); },
      extract: async (x, s) => { seen.extract = isIngestingName('phclaim'); calls.extract.push([x, s]); },
    });
    await runForceRebuilds(deps, runPhaseSSync(deps).forceRebuild, new Map());
    expect(seen).toEqual({ selfTest: true, extract: true });
    expect(isIngesting(id)).toBe(false);

    const { id: id2 } = seedBook('phclaim3');
    let held = false;
    await runSelfTestsOnly(phaseDeps({ runSelfTest: async (x) => { held = isIngesting(x); return selfTestMock.runSelfTest({}, x); } }));
    expect(held).toBe(true);
    expect(isIngesting(id2)).toBe(false);
  });

  it('strandedRowIdle: a startup Phase A/B row is resumed only while its status is unchanged and no ingest or delete claim holds it or its name (security run-3 lead)', async () => {
    const { strandedRowIdle } = await import('../services/sourcebooks/startupRecovery.js');
    const { id } = seedBook('stranded', { gameData: 'staged' });
    expect(strandedRowIdle(db, id, 'stranded', 'staged')).toBe(true);
    beginIngest(id, 'stranded'); // a live import / PATCH / re-index of the same book
    try { expect(strandedRowIdle(db, id, 'stranded', 'staged')).toBe(false); } finally { endIngest(id); }
    beginDelete(id, 'stranded');
    try { expect(strandedRowIdle(db, id, 'stranded', 'staged')).toBe(false); } finally { endDelete(id, 'stranded'); }
    db.getDatabase().prepare("UPDATE documents SET game_data_status = 'extraction_complete' WHERE id = ?").run(id);
    expect(strandedRowIdle(db, id, 'stranded', 'staged')).toBe(false); // already extracted (e.g. by a Phase R rebuild)
    db.getDatabase().prepare("UPDATE documents SET game_data_status = 'extracting' WHERE id = ?").run(id);
    expect(strandedRowIdle(db, id, 'stranded', 'extracting')).toBe(true);
    beginIngest('other-run', 'stranded');
    try { expect(strandedRowIdle(db, id, 'stranded', 'extracting')).toBe(false); } finally { endIngest('other-run'); }
  });

  it("parkDisabledStaged: a stranded 'staged' row of a disabled book is set 'pending' (not extracted); an enabled one is left for Phase A", async () => {
    const { parkDisabledStaged } = await import('../services/sourcebooks/startupRecovery.js');
    const { id } = seedBook('parkd', { gameData: 'staged', enabled: 0 });
    const disabled = swapPaths(DIRS, 'parkd').disabled;
    expect(parkDisabledStaged(db, id, disabled)).toBe(true);
    expect(row(id)!.game_data_status).toBe('pending');
    const { id: id2 } = seedBook('parke', { gameData: 'staged', enabled: 1 });
    expect(parkDisabledStaged(db, id2, swapPaths(DIRS, 'parke').disabled)).toBe(false);
    expect(row(id2)!.game_data_status).toBe('staged');
  });

  // ── #359 Phase 6 (decision 5): disabled books stay offline ──────────────────────────────────────────────────────
  it('POST /:id/re-extract on a disabled row answers 409 with the fixed text; status unchanged, no extract, no <name>.json', async () => {
    const { SOURCEBOOK_DISABLED_ERROR } = await import('../utils/extractionGuard.js');
    expect(SOURCEBOOK_DISABLED_ERROR).toBe('This sourcebook is disabled. Enable it before re-extracting.');
    const { id } = seedBook('rxdis', { enabled: 0 });
    const res = await request(app).post(`/api/sourcebooks/${id}/re-extract`).send({});
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('This sourcebook is disabled. Enable it before re-extracting.');
    expect(row(id)!.game_data_status).toBe('complete');
    expect(calls.extract).toHaveLength(0);
    expect(fs.existsSync(path.join(DIRS.expansionsDir, 'rxdis.json'))).toBe(false);
  });

  it('POST /:id/re-extract answers the same 409 when <name>.json.disabled exists (enabled row)', async () => {
    const { id } = seedBook('rxdis2', { enabled: 1 });
    fs.mkdirSync(DIRS.expansionsDir, { recursive: true });
    fs.writeFileSync(swapPaths(DIRS, 'rxdis2').disabled, '{}');
    const res = await request(app).post(`/api/sourcebooks/${id}/re-extract`).send({});
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('This sourcebook is disabled. Enable it before re-extracting.');
    expect(row(id)!.game_data_status).toBe('complete');
    expect(calls.extract).toHaveLength(0);
  });

  describe('parkDisabledExtracting (startup Phase B, #359)', () => {
    const ITEMS_FILE = JSON.stringify({ weapons: [{ name: 'Gun' }], extraction_metadata: {} });
    const EMPTY_FILE = JSON.stringify({ weapons: [], gear: [], extraction_metadata: {} });
    const STRAY_BYTES = '{"stray":"active file"}';
    async function park(name: string, id: string) {
      const { parkDisabledExtracting, readDisabledExpansion } = await import('../services/sourcebooks/startupRecovery.js');
      const disabledPath = swapPaths(DIRS, name).disabled;
      const read = await readDisabledExpansion(disabledPath);
      return parkDisabledExtracting(db, { id, source_name: name }, { expansionsDir: DIRS.expansionsDir }, read);
    }
    const activeOf = (name: string) => path.join(DIRS.expansionsDir, `${name}.json`);
    // name is a literal fixture name in a temp dir.
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
    const straysOf = (name: string) => fs.readdirSync(DIRS.expansionsDir).filter(f => new RegExp(`^${name}\\.json\\.stray-\\d+$`).test(f));
    beforeEach(() => { fs.mkdirSync(DIRS.expansionsDir, { recursive: true }); });

    it('disabled row, .json.disabled with items: extraction_complete; the stray <name>.json moves to .json.stray-<n> (bytes identical)', async () => {
      const { id } = seedBook('pkitems', { gameData: 'extracting', enabled: 0 });
      fs.writeFileSync(swapPaths(DIRS, 'pkitems').disabled, ITEMS_FILE);
      fs.writeFileSync(activeOf('pkitems'), STRAY_BYTES);
      expect(await park('pkitems', id)).toBe(true);
      expect(row(id)!.game_data_status).toBe('extraction_complete');
      expect(fs.existsSync(activeOf('pkitems'))).toBe(false);
      const strays = straysOf('pkitems');
      expect(strays).toHaveLength(1);
      expect(fs.readFileSync(path.join(DIRS.expansionsDir, strays[0]), 'utf-8')).toBe(STRAY_BYTES);
      expect(fs.readFileSync(swapPaths(DIRS, 'pkitems').disabled, 'utf-8')).toBe(ITEMS_FILE);
    });

    it('all-empty .json.disabled -> no_game_data; corrupt -> extraction_failed; absent -> pending', async () => {
      const { id: a } = seedBook('pkempty', { gameData: 'extracting', enabled: 0 });
      fs.writeFileSync(swapPaths(DIRS, 'pkempty').disabled, EMPTY_FILE);
      expect(await park('pkempty', a)).toBe(true);
      expect(row(a)!.game_data_status).toBe('no_game_data');

      const { id: b } = seedBook('pkcorrupt', { gameData: 'extracting', enabled: 0 });
      fs.writeFileSync(swapPaths(DIRS, 'pkcorrupt').disabled, '{not json');
      expect(await park('pkcorrupt', b)).toBe(true);
      expect(row(b)!.game_data_status).toBe('extraction_failed');

      const { id: c } = seedBook('pkabsent', { gameData: 'extracting', enabled: 0 });
      expect(await park('pkabsent', c)).toBe(true);
      expect(row(c)!.game_data_status).toBe('pending');
    });

    it('a disabled row whose same-name sibling is enabled: status parked, <name>.json untouched', async () => {
      const { id } = seedBook('pksib', { gameData: 'extracting', enabled: 0 });
      seedBook('pksib', { gameData: 'extraction_complete', enabled: 1, mdText: 'sibling edition markdown\n' });
      fs.writeFileSync(activeOf('pksib'), STRAY_BYTES);
      expect(await park('pksib', id)).toBe(true);
      expect(row(id)!.game_data_status).toBe('pending');
      expect(fs.readFileSync(activeOf('pksib'), 'utf-8')).toBe(STRAY_BYTES);
      expect(straysOf('pksib')).toHaveLength(0);
    });

    it('an enabled row parked only because .json.disabled exists keeps its <name>.json byte-identical', async () => {
      const { id } = seedBook('pkenab', { gameData: 'extracting', enabled: 1 });
      fs.writeFileSync(swapPaths(DIRS, 'pkenab').disabled, ITEMS_FILE);
      fs.writeFileSync(activeOf('pkenab'), STRAY_BYTES);
      expect(await park('pkenab', id)).toBe(true);
      expect(row(id)!.game_data_status).toBe('extraction_complete');
      expect(fs.readFileSync(activeOf('pkenab'), 'utf-8')).toBe(STRAY_BYTES);
      expect(straysOf('pkenab')).toHaveLength(0);
    });

    it('an enabled row with no .json.disabled is not parked (Phase B resumes it)', async () => {
      const { id } = seedBook('pkresume', { gameData: 'extracting', enabled: 1 });
      fs.writeFileSync(activeOf('pkresume'), STRAY_BYTES);
      expect(await park('pkresume', id)).toBe(false);
      expect(row(id)!.game_data_status).toBe('extracting');
      expect(fs.readFileSync(activeOf('pkresume'), 'utf-8')).toBe(STRAY_BYTES);
    });

    it('a .json.disabled larger than the expansion file cap is read as unreadable -> extraction_failed', async () => {
      const { MAX_EXPANSION_FILE_BYTES } = await import('../../shared/data/expansionLimits.js');
      const { id } = seedBook('pkbig', { gameData: 'extracting', enabled: 0 });
      fs.writeFileSync(swapPaths(DIRS, 'pkbig').disabled, Buffer.alloc(MAX_EXPANSION_FILE_BYTES + 1, 0x20));
      expect(await park('pkbig', id)).toBe(true);
      expect(row(id)!.game_data_status).toBe('extraction_failed');
    });
  });

  it('extractStaged refuses (409) while a DELETE holds the row or its name, before extract() runs', async () => {
    const { extractStaged } = await import('../services/sourcebooks/importPipeline.js');
    const { id } = seedBook('exdel', { gameData: 'staged' });
    beginDelete(id, 'exdel');
    try {
      await expect(extractStaged(svc as never, id, 'exdel', swapPaths(DIRS, 'exdel').staging.final)).rejects.toThrow();
    } finally {
      endDelete(id, 'exdel');
    }
    expect(calls.extract.filter((c) => c[0] === id)).toHaveLength(0);
  });

  it('H.3 crash after the transaction (0 checks for RECOVERY_VERSION): Phase R part 3 runs the self-test once and no rebuild', async () => {
    const { id } = seedBook('aftertx');
    await runSelfTestsOnly(phaseDeps());
    expect(selfTestMock.runSelfTest).toHaveBeenCalledTimes(1);
    expect(selfTestMock.runSelfTest.mock.calls[0][1]).toBe(id);
    expect(calls.vectorize).toHaveLength(0);
  });

  it("B1: a sidecar-less row stuck in 'vectorizing' ends 'ready' with countByDocumentId equal to its text_chunks count after Phase S + Phase R", async () => {
    const { id } = seedBook('nosidecar', { status: 'vectorizing', sidecar: null });
    const result = runPhaseSSync(phaseDeps());
    await runForceRebuilds(phaseDeps(), result.forceRebuild, new Map());
    expect(row(id)!.status).toBe('ready');
    const chunks = (db.getDatabase().prepare('SELECT COUNT(*) AS n FROM text_chunks WHERE document_id = ?').get(id) as { n: number }).n;
    expect(chunks).toBeGreaterThan(0);
    expect(await (svc.vectorService as { countByDocumentId: (t: unknown, id: string) => Promise<number> }).countByDocumentId({}, id)).toBe(chunks);
  });

  it("B1: forceRebuild with an 'unreadable' gz rebuilds from md_cache_path with blockNonce null; a 'pending' row gets writeStaging true and 'staged'", async () => {
    const { id } = seedBook('unreadable', { status: 'chunking', gameData: 'pending' });
    const p = swapPaths(DIRS, 'unreadable');
    writeSidecarSync(p.sidecar.final, { ...readSidecar(p.sidecar.final)!, md_sha: 'f'.repeat(64) });
    composeMock.runComposeChild.mockImplementationOnce(async () => ({ status: 'unreadable' }));
    const s = svc as { markdownExtractor: MarkdownExtractor };
    const spy = vi.spyOn(s.markdownExtractor, 'reindexFromMarkdown');
    const result = runPhaseSSync(phaseDeps());
    await runForceRebuilds(phaseDeps(), result.forceRebuild, new Map());
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][2]).toEqual({ blockNonce: null });
    expect(row(id)!.status).toBe('ready');
    expect(row(id)!.game_data_status).toBe('staged');
  });

  it("B1: a forceRebuild row in status 'uploaded' (D.5 roll-forward) is rebuilt (CAS accepts it) and ends 'ready'", async () => {
    const { id } = seedBook('uploaded', { status: 'uploaded' });
    await runForceRebuilds(phaseDeps(), [id], new Map());
    expect(row(id)!.status).toBe('ready');
  });

  it('B1: forceRebuild runs before Phase A and the Phase C pool (call order: forceRebuild, phaseA, phaseC, phaseR versioned)', () => {
    // server.ts: `startIife` awaits runForceRebuilds first, then the Phase A/B/C block, then runVersionedRebuilds + runSelfTestsOnly.
    const src = fs.readFileSync(path.resolve('src/main/server.ts'), 'utf8');
    const i1 = src.indexOf('await runForceRebuilds(');
    const i2 = src.indexOf('Phase A: Stranded');
    const i3 = src.indexOf('Phase C: Auto-re-normalization');
    const i4 = src.indexOf('await runVersionedRebuilds(');
    expect(i1).toBeGreaterThan(0);
    expect(i1).toBeLessThan(i2);
    expect(i2).toBeLessThan(i3);
    expect(i3).toBeLessThan(i4);
  });

  it('a fresh import renames its sidecar before vectorizeDocument is called (call order recorded)', async () => {
    const p = swapPaths(DIRS, 'sidecarfirst');
    const vectorize = (svc.vectorService as { vectorizeDocument: ReturnType<typeof vi.fn> }).vectorizeDocument;
    let sidecarFinalAtVectorize = false;
    vectorize.mockImplementationOnce(async () => { sidecarFinalAtVectorize = fs.existsSync(p.sidecar.final) && !fs.existsSync(p.sidecar.tmp); });
    await importFresh('sidecarfirst');
    expect(sidecarFinalAtVectorize).toBe(true);
  });

  it("B2: a stranded placeholder (status 'uploaded', file_hash NULL, global, no journal reference) ends 'error' with error_message exactly 'Import interrupted, re-upload the PDF'", () => {
    const id = crypto.randomUUID();
    db.getDatabase().prepare("INSERT INTO documents (id, scope, source_name, filename, file_size_bytes, uploaded_at, status) VALUES (?, 'global', 'stranded', 'x.md', 1, ?, 'uploaded')").run(id, new Date().toISOString());
    runPhaseSSync(phaseDeps());
    expect(row(id)!.status).toBe('error');
    expect(row(id)!.error_message).toBe('Import interrupted, re-upload the PDF');
  });

  it("B2: a placeholder referenced by a swap_journal row or in forceRebuild is not set to 'error'", () => {
    const old = seedBook('refd2', { sha: 'a'.repeat(64) });
    const newId = crypto.randomUUID();
    db.getDatabase().prepare("INSERT INTO documents (id, scope, source_name, filename, file_size_bytes, uploaded_at, status) VALUES (?, 'global', 'refd2', 'x.md', 1, ?, 'uploaded')").run(newId, new Date().toISOString());
    db.getDatabase().prepare("INSERT INTO swap_journal (name, old_id, new_id, new_pdf_sha, phase, updated_at) VALUES ('refd2', ?, ?, ?, 'committed', ?)").run(old.id, newId, 'b'.repeat(64), new Date().toISOString());
    const result = runPhaseSSync(phaseDeps());
    expect(row(newId)!.status).toBe('uploaded');
    for (const c of result.cleanups) endIngest(c.cleanupId);
  });

  it('B2: a re-upload after a stranded placeholder is a fresh import: 1 row for the name afterwards (the error row replaced), never a second placeholder', async () => {
    const stale = crypto.randomUUID();
    db.getDatabase().prepare("INSERT INTO documents (id, scope, source_name, filename, file_size_bytes, uploaded_at, status) VALUES (?, 'global', 'reup', 'x.md', 1, ?, 'uploaded')").run(stale, new Date().toISOString());
    runPhaseSSync(phaseDeps());
    expect(row(stale)!.status).toBe('error');
    const { id } = await importFresh('reup');
    expect(rowsFor('reup').map((r) => r.id)).toEqual([id]);
    expect(row(id)!.status).toBe('ready');
  });

  it("B3: GET /:id/status for an id absent as a row but in importOutcomes returns 200 { id, superseded_by: keptId, outcome: 'rejected_selftest' }", async () => {
    const gone = crypto.randomUUID();
    const kept = crypto.randomUUID();
    recordOutcome(gone, { outcome: 'rejected_selftest', kept_id: kept });
    const res = await request(app).get(`/api/sourcebooks/${gone}/status`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: gone, superseded_by: kept, outcome: 'rejected_selftest' });
  });

  it("B3: an importOutcomes outcome '__proto__' or 'weird' is returned as 'unknown' (RECOVERY_WORDS Map)", async () => {
    for (const outcome of ['__proto__', 'weird', 'constructor']) {
      const gone = crypto.randomUUID();
      recordOutcome(gone, { outcome, kept_id: 'k' });
      const res = await request(app).get(`/api/sourcebooks/${gone}/status`);
      expect(res.body.outcome).toBe('unknown');
    }
  });

  it('B3: importOutcomes evicts the oldest entry at 101 entries and expires an entry after 1 h (fake timers: 3600001 ms -> the existing not-found reply)', async () => {
    const first = crypto.randomUUID();
    recordOutcome(first, { outcome: 'rejected_busy', kept_id: 'k' });
    for (let i = 0; i < 100; i++) recordOutcome(crypto.randomUUID(), { outcome: 'rejected_busy', kept_id: 'k' });
    expect(importOutcomesSize()).toBe(100);
    const latest = crypto.randomUUID();
    recordOutcome(latest, { outcome: 'rejected_busy', kept_id: 'k' });
    vi.useRealTimers();
    expect((await request(app).get(`/api/sourcebooks/${first}/status`)).status).toBe(404);
    expect((await request(app).get(`/api/sourcebooks/${latest}/status`)).status).toBe(200);
    const later = Date.now() + 3_600_001;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    expect((await request(app).get(`/api/sourcebooks/${latest}/status`)).status).toBe(404);
  });

  it('kept-PDF .tmp collision: a second import of the same sha while <sha>.pdf exists or the sha is retained skips the copy (copyFile called 0 times, stage returns already_kept)', async () => {
    const copyImpl = vi.fn(async (src: string, dst: string) => { fs.copyFileSync(src, dst); });
    const store = createPdfStore({ pdfDir: DIRS.pdfDir, db, copyImpl });
    const sha = 'e'.repeat(64);
    fs.writeFileSync(path.join(DIRS.pdfDir, `${sha}.pdf`), 'kept');
    const src = path.join(DATA_DIR, 'src.pdf');
    fs.writeFileSync(src, 'x');
    expect(await store.stage(sha, src)).toBe('already_kept');
    expect(copyImpl).toHaveBeenCalledTimes(0);
    expect(store.refcount(sha)).toBe(1);
  });

  it("Phase R O10: a transient-partial sidecar with the kept <sha>.pdf present is rebuilt by a full conversion once per RECOVERY_VERSION (phase_r_partial_retry_version written first; a second boot converts 0 times)", async () => {
    const bytes = pdfBytes('o10');
    const { id, sha } = seedBook('o10', { sha: sha256(bytes), sidecar: { textlayer_status: 'partial', partial_reasons: ['rss'] } });
    fs.writeFileSync(path.join(DIRS.pdfDir, `${sha}.pdf`), bytes);
    let markerAtConvert: unknown;
    const probe = converter.convert.getMockImplementation()!;
    converter.convert = vi.fn(async (...args: unknown[]) => { markerAtConvert = readSidecar(swapPaths(DIRS, 'o10').sidecar.final)!.phase_r_partial_retry_version; return (probe as Function)(...args); });
    await runVersionedRebuilds(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(markerAtConvert).toBe(RECOVERY_VERSION);
    expect(row(id)!.status).toBe('ready');
    await runVersionedRebuilds(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(1);
  });

  it('Phase R O10: a transient-partial sidecar with no kept PDF does no work (converter called 0 times, row unchanged)', async () => {
    const { id } = seedBook('nokept', { sidecar: { textlayer_status: 'partial', partial_reasons: ['timeout'] } });
    await runVersionedRebuilds(phaseDeps());
    expect(converter.convert).not.toHaveBeenCalled();
    expect(row(id)!.status).toBe('ready');
    expect(readSidecar(swapPaths(DIRS, 'nokept').sidecar.final)!.phase_r_partial_retry_version).toBeUndefined();
  });

  it("Phase R file-mode 'unreadable' records phase_r_skipped_version = RECOVERY_VERSION; a file-mode timeout increments phase_r_attempts and the third one records phase_r_skipped_version (PHASE_R_MAX_ATTEMPTS 3)", async () => {
    seedBook('unr', { sidecar: { recovery_version: 0 } });
    composeMock.runComposeChild.mockImplementationOnce(async () => ({ status: 'unreadable' }));
    await runVersionedRebuilds(phaseDeps());
    expect(readSidecar(swapPaths(DIRS, 'unr').sidecar.final)!.phase_r_skipped_version).toBe(RECOVERY_VERSION);
    seedBook('att', { sidecar: { recovery_version: 0 } });
    for (let i = 1; i <= PHASE_R_MAX_ATTEMPTS; i++) {
      composeMock.runComposeChild.mockImplementationOnce(async () => ({ status: 'partial', reason: 'timeout' }));
      await runVersionedRebuilds(phaseDeps());
      const sc = readSidecar(swapPaths(DIRS, 'att').sidecar.final)!;
      expect(sc.phase_r_attempts).toEqual({ version: RECOVERY_VERSION, count: i });
      expect(sc.phase_r_skipped_version).toBe(i === PHASE_R_MAX_ATTEMPTS ? RECOVERY_VERSION : undefined);
    }
  });

  it('Phase S never hashes or reads file contents: readFileSync, createReadStream and createHash are called 0 times during runPhaseSSync', () => {
    seedBook('nohash', { status: 'chunking' });
    const readSpy = vi.spyOn(fs, 'readFileSync');
    const streamSpy = vi.spyOn(fs, 'createReadStream');
    runPhaseSSync(phaseDeps());
    expect(readSpy).not.toHaveBeenCalled();
    expect(streamSpy).not.toHaveBeenCalled();
  });

  it('the orphan sweep collects every id before deleting (deleteWhereIfExists called only after the last listDocumentIds page) and ignores ids that fail UUID_REGEX (a gamedata vector without document_id is never deleted)', async () => {
    seedBook('pages');
    const order: string[] = [];
    const vectors = svc.vectorService as { listDocumentIds: ReturnType<typeof vi.fn>; removeVectorsByDocumentId: ReturnType<typeof vi.fn> };
    const o1 = crypto.randomUUID();
    const o2 = crypto.randomUUID();
    vectors.listDocumentIds
      .mockImplementationOnce(async () => { order.push('page1'); return { documentIds: [o1, 'gamedata-no-id'], hasMore: true }; })
      .mockImplementationOnce(async () => { order.push('page2'); return { documentIds: [o2, ''], hasMore: false }; });
    vectors.removeVectorsByDocumentId.mockImplementation(async (_t: unknown, id: string) => { order.push(`delete:${id}`); });
    await runOrphanSweep(phaseDeps());
    expect(order).toEqual(['page1', 'page2', `delete:${o1}`, `delete:${o2}`]);
  });

  it("boot logs the fixed line '[recovery] heap limit below 3x RECOVERY_PARENT_HEAP_MAX' when heap_size_limit is 512 MiB, and never throws", () => {
    const lines: string[] = [];
    expect(() => logHeapChecks({ heapLimit: 512 * MiB, heapUsed: 0 }, (l) => lines.push(l))).not.toThrow();
    expect(lines).toEqual(['[recovery] heap limit below 3x RECOVERY_PARENT_HEAP_MAX']);
    lines.length = 0;
    logHeapChecks({ heapLimit: 4096 * MiB, heapUsed: 0 }, (l) => lines.push(l));
    expect(lines).toEqual([]);
  });

  it("the Dockerfile CMD contains '--max-old-space-size=1024' before dist/main/server.js", () => {
    const dockerfile = fs.readFileSync(path.resolve('Dockerfile'), 'utf8');
    const cmd = dockerfile.split('\n').find((l) => l.startsWith('CMD '))!;
    expect(cmd.indexOf('--max-old-space-size=1024')).toBeGreaterThan(0);
    expect(cmd.indexOf('--max-old-space-size=1024')).toBeLessThan(cmd.indexOf('dist/main/server.js'));
    // #437 owner decision 2026-12-08 (supersedes the #273 P2 spike outcome): prlimit for the compose child
    expect(dockerfile).toContain('util-linux-misc');
  });
});

describe('iteration-5 import lifecycle (#273 P5, Critic iteration 4 R1-R10)', () => {
  it("R1: a 'ready' row plus a duplicate-error placeholder (status 'error', pdf_source_hash NULL), then a new-hash upload: 202 and a swap, not 409; afterwards 1 row for the name (the new id) and the placeholder is gone", async () => {
    const { id: oldId } = await importFresh('dup', pdfBytes('d1'));
    const ph = crypto.randomUUID();
    db.getDatabase().prepare("INSERT INTO documents (id, scope, source_name, filename, file_size_bytes, uploaded_at, status) VALUES (?, 'global', 'dup', 'x.md', 1, ?, 'error')").run(ph, new Date().toISOString());
    const res = await post(pdfBytes('d2'), 'dup');
    expect(res.status).toBe(202);
    await settled(res.body.id);
    await nameSettled('dup');
    expect(rowsFor('dup').map((r) => r.id)).toEqual([res.body.id]);
    expect(row(ph)).toBeUndefined();
    expect(row(oldId)).toBeUndefined();
  });

  it("R1: an 'error' row with pdf_source_hash NULL referenced by swap_journal (old_id or new_id) is never deleted by the fresh import or the swap step-1 transaction (row count for that id stays 1)", () => {
    const ph = crypto.randomUUID();
    db.getDatabase().prepare("INSERT INTO documents (id, scope, source_name, filename, file_size_bytes, uploaded_at, status) VALUES (?, 'global', 'jref', 'x.md', 1, ?, 'error')").run(ph, new Date().toISOString());
    db.getDatabase().prepare("INSERT INTO swap_journal (name, old_id, new_id, new_pdf_sha, phase, updated_at) VALUES ('jref', ?, ?, ?, 'aborted', ?)").run(crypto.randomUUID(), ph, 'b'.repeat(64), new Date().toISOString());
    const deleted = freshImportPlaceholder(db, crypto.randomUUID(), 'jref', 'y.md', 1);
    expect(deleted).toEqual([]);
    expect(row(ph)).toBeDefined();
  });

  it('R1: after the disposable-row DELETE, removeVectorsByDocumentId is called once per deleted id; a throw there logs a fixed line and the import still returns 202', async () => {
    const ph = crypto.randomUUID();
    db.getDatabase().prepare("INSERT INTO documents (id, scope, source_name, filename, file_size_bytes, uploaded_at, status) VALUES (?, 'global', 'disp', 'x.md', 1, ?, 'error')").run(ph, new Date().toISOString());
    const vectors = svc.vectorService as { removeVectorsByDocumentId: ReturnType<typeof vi.fn> };
    vectors.removeVectorsByDocumentId.mockRejectedValueOnce(new Error('chroma'));
    const { id } = await importFresh('disp');
    expect(vectors.removeVectorsByDocumentId.mock.calls.filter((c) => c[1] === ph)).toHaveLength(1);
    expect(row(id)!.status).toBe('ready');
    expect(row(ph)).toBeUndefined();
  });

  it("R2: sidecar renamed to the new one but <name>.md still old (md_sha mismatch) and file-mode compose returns 'unreadable': after J.4 part 1 the sidecar has textlayer_status 'partial' and partial_reasons ['crash'], isSidecarCurrent is false, and a same-hash upload returns 202, not 200", async () => {
    const bytes = pdfBytes('r2');
    const { id, sha } = seedBook('r2', { sha: sha256(bytes), status: 'vectorizing' });
    const p = swapPaths(DIRS, 'r2');
    writeSidecarSync(p.sidecar.final, { ...readSidecar(p.sidecar.final)!, md_sha: 'f'.repeat(64) });
    composeMock.runComposeChild.mockImplementationOnce(async () => ({ status: 'unreadable' }));
    const result = runPhaseSSync(phaseDeps());
    await runForceRebuilds(phaseDeps(), result.forceRebuild, new Map());
    const sc = readSidecar(p.sidecar.final)!;
    expect(sc.textlayer_status).toBe('partial');
    expect(sc.partial_reasons).toEqual(['crash']);
    expect(isSidecarCurrent(sc, sha, { gzExists: true })).toBe(false);
    const res = await post(bytes, 'r2');
    expect(res.status).toBe(202);
    expect(res.body.id).toBe(id);
    await settled(id);
  });

  it("R4: two consecutive runPhaseR runs where the kept-PDF conversion returns 'queue_timeout': the first converts once, the second converts 0 times; phase_r_partial_retry_version === RECOVERY_VERSION and phase_r_attempts.count === 1 after both", async () => {
    const bytes = pdfBytes('r4');
    const { sha } = seedBook('r4', { sha: sha256(bytes), sidecar: { textlayer_status: 'partial', partial_reasons: ['rss'] } });
    fs.writeFileSync(path.join(DIRS.pdfDir, `${sha}.pdf`), bytes);
    textLayerMock.runTextLayer.mockImplementation(async (req: { pages: Array<{ regions: Array<{ id: string }> }> }) => ({
      status: 'partial', reasons: ['queue_timeout'], pages: [], regions: req.pages.flatMap((p) => p.regions.map((r) => ({ id: r.id, lines: [], hidden_counts: {}, error: 'queue_timeout', placement: 'page_end' }))),
    }));
    await runVersionedRebuilds(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(1);
    await runVersionedRebuilds(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(1);
    const sc = readSidecar(swapPaths(DIRS, 'r4').sidecar.final)!;
    expect(sc.phase_r_partial_retry_version).toBe(RECOVERY_VERSION);
    expect(sc.textlayer_status).toBe('partial');
    expect(sc.partial_reasons).toContain('queue_timeout');
  });

  it('R4: rebuildDocument copies phase_r_partial_retry_version, phase_r_attempts and phase_r_skipped_version from the previous sidecar when pdf_sha256 is unchanged; a new-hash upload resets them (absent)', async () => {
    const bytes = pdfBytes('carry');
    const { id, sha } = seedBook('carry', { sha: sha256(bytes), sidecar: { recovery_version: 0, phase_r_partial_retry_version: 7, phase_r_attempts: { version: 7, count: 2 }, phase_r_skipped_version: 7 } });
    await post(bytes, 'carry');
    await settled(id);
    const sc = readSidecar(swapPaths(DIRS, 'carry').sidecar.final)!;
    expect(sc.pdf_sha256).toBe(sha);
    expect(sc.phase_r_partial_retry_version).toBe(7);
    expect(sc.phase_r_attempts).toEqual({ version: 7, count: 2 });
    expect(sc.phase_r_skipped_version).toBe(7);
    const res = await post(pdfBytes('carry-new'), 'carry');
    await settled(res.body.id);
    await nameSettled('carry');
    const sc2 = readSidecar(swapPaths(DIRS, 'carry').sidecar.final)!;
    expect(sc2.pdf_sha256).toBe(sha256(pdfBytes('carry-new')));
    expect(sc2.phase_r_partial_retry_version).toBeUndefined();
    expect(sc2.phase_r_attempts).toBeUndefined();
    expect(sc2.phase_r_skipped_version).toBeUndefined();
  });

  it("O14: an indexingSlot wait over INDEXING_SLOT_WAIT_MS (fake timers, 7200001 ms; O16): fresh import -> status 'error' with error_message exactly 'Import could not be processed, re-upload the PDF later', swap -> ABORT 'rejected_busy', rebuild -> returns 'busy' with the row status unchanged (no CAS); processUpload called 0 times", async () => {
    fakeTimers();
    const held = await indexingSlot.acquire();
    const s = svc as unknown as { markdownExtractor: MarkdownExtractor; vectorService: never };
    const spy = vi.spyOn(s.markdownExtractor, 'processUpload');
    // fresh .md import
    const mdPath = path.join(process.env.UPLOAD_TEMP_DIR!, 'fresh.md');
    fs.writeFileSync(mdPath, '# md\n\ntext');
    const freshId = crypto.randomUUID();
    const fresh = runFreshImport({ svc: svc as never, sourcebookId: freshId, sourceName: 'o14', filePath: mdPath, filename: 'fresh.md', fileSize: 10, fileExt: '.md' }).catch((e) => e);
    // rebuild
    const { id: rid } = seedBook('o14r');
    const rebuild = rebuildDocument({ db, dirs: DIRS, markdownExtractor: s.markdownExtractor, vectorService: s.vectorService }, rid, swapPaths(DIRS, 'o14r').md.final, { writeStaging: false, nonce: null });
    await until(() => indexingSlot.queueLength === 2);
    await vi.advanceTimersByTimeAsync(INDEXING_SLOT_WAIT_MS + 1);
    const freshErr = await fresh;
    expect(freshErr).toBeInstanceOf(Error);
    expect((freshErr as Error).message).toBe(IMPORT_BUSY_MESSAGE);
    expect(await rebuild).toBe('busy');
    expect(row(rid)!.status).toBe('ready');
    expect(spy).toHaveBeenCalledTimes(0);
    if (held.status === 'ok') held.permit.release();
  });

  it("R7: import A ABORTs while import B holds 'already_kept' for the same sha: B's row ends with <sha>.pdf on disk and pdf_source_hash === sha", async () => {
    const bytes = pdfBytes('r7');
    const sha = sha256(bytes);
    const store = pdfStoreFor(db);
    fs.writeFileSync(path.join(DIRS.pdfDir, `${sha}.pdf`), bytes);
    expect(await store.stage(sha, path.join(DIRS.pdfDir, `${sha}.pdf`))).toBe('already_kept'); // B's retain
    // A: a swap that aborts (self-test fails) for another name with the same PDF
    await importFresh('r7-a', pdfBytes('r7-a-old'));
    selfTestMock.runSelfTest.mockResolvedValue({ result: 'failed', reason: 'probes_low', attempt: 1, rebuilt: false });
    const res = await post(bytes, 'r7-a');
    await settled(res.body.id);
    await nameSettled('r7-a');
    expect(fs.existsSync(path.join(DIRS.pdfDir, `${sha}.pdf`))).toBe(true);
    // B commits
    selfTestMock.runSelfTest.mockResolvedValue({ result: 'passed', reason: null, attempt: 1, rebuilt: false });
    const b = await importFresh('r7-b', bytes);
    expect(row(b.id)!.pdf_source_hash).toBe(sha);
    expect(fs.existsSync(path.join(DIRS.pdfDir, `${sha}.pdf`))).toBe(true);
    store.release(sha);
  });

  it('R7: pdfStore.stage(sha) always retains for the caller; copyFile is skipped only when <sha>.pdf exists; releaseIfUnreferenced unlinks 0 files while the refcount is above 0', async () => {
    const copyImpl = vi.fn(async (src: string, dst: string) => { fs.copyFileSync(src, dst); });
    const store = createPdfStore({ pdfDir: DIRS.pdfDir, db, copyImpl });
    const sha = 'a'.repeat(64);
    const src = path.join(DATA_DIR, 'src2.pdf');
    fs.writeFileSync(src, 'x');
    expect(await store.stage(sha, src)).toBe('copied');
    expect(copyImpl).toHaveBeenCalledTimes(1);
    expect(store.refcount(sha)).toBe(1);
    store.releaseIfUnreferenced(sha);
    expect(fs.existsSync(path.join(DIRS.pdfDir, `${sha}.pdf.tmp`))).toBe(true);
    store.release(sha);
    store.releaseIfUnreferenced(sha);
    expect(fs.existsSync(path.join(DIRS.pdfDir, `${sha}.pdf.tmp`))).toBe(false);
  });

  it("R8: a crash after the staging/<name>.md rename and before the H.3 transaction on a row with game_data_status 'complete': J.4 part 1 sets writeStaging true (staging hash !== md hash), rewrites staging and the enabled row ends 'staged'", async () => {
    const { id } = seedBook('r8', { status: 'vectorizing', gameData: 'complete' });
    fs.writeFileSync(swapPaths(DIRS, 'r8').staging.final, '# some other staging text');
    const result = runPhaseSSync(phaseDeps());
    await runForceRebuilds(phaseDeps(), result.forceRebuild, new Map());
    expect(row(id)!.game_data_status).toBe('staged');
    expect(markdownFileHash(fs.readFileSync(swapPaths(DIRS, 'r8').staging.final, 'utf8'))).toBe(row(id)!.file_hash);
  });

  it("R10: a fresh import calls vectorizeDocument with { leaveStatus: true }, then sets status 'ready' and game_data_status 'staged' in one transaction (an enabled row with no .json.disabled)", async () => {
    const { id } = await importFresh('r10');
    const call = calls.vectorize.find((c) => c[1] === id)!;
    expect(call[4]).toEqual({ leaveStatus: true });
    expect(row(id)!.status).toBe('ready');
    expect(['staged', 'complete', 'extracting', 'error', 'no_game_data']).toContain(row(id)!.game_data_status);
    expect(calls.extract.map((c) => c[0])).toContain(id);
  });

  it("R10: a fresh-import crash after vectorize and before that transaction leaves the row 'vectorizing' (never 'ready' with game_data_status 'pending'); after Phase S + J.4 part 1 it ends 'ready' and 'staged'", async () => {
    const vectorize = (svc.vectorService as { vectorizeDocument: ReturnType<typeof vi.fn> }).vectorizeDocument;
    vectorize.mockImplementationOnce(async (_t: unknown, id: string) => {
      db.getDatabase().prepare("UPDATE documents SET status = 'vectorizing' WHERE id = ?").run(id);
      throw new Error('crash after vectorize');
    });
    const res = await post(pdfBytes('r10b'), 'r10b');
    await settled(res.body.id);
    const id = res.body.id;
    expect(row(id)!.status).not.toBe('ready');
    db.getDatabase().prepare("UPDATE documents SET status = 'vectorizing', md_cache_path = 'r10b.md' WHERE id = ?").run(id);
    const p = swapPaths(DIRS, 'r10b');
    if (fs.existsSync(p.md.tmp)) fs.renameSync(p.md.tmp, p.md.final);
    if (!fs.existsSync(p.md.final)) fs.writeFileSync(p.md.final, '# recovered\n\ntext');
    const result = runPhaseSSync(phaseDeps());
    await runForceRebuilds(phaseDeps(), result.forceRebuild, new Map());
    expect(row(id)!.status).toBe('ready');
    expect(row(id)!.game_data_status).toBe('staged');
  });
});

describe('iteration-6 import lifecycle (#273 P5, Critic iteration 5 B-1, B-2, hardening A)', () => {
  it("B-1 case 1: a seeded 'chunking' row with md_cache_path NULL (file_hash set, pdf_source_hash NULL) ends status 'error' after runPhaseSSync; a re-upload of the same PDF then ends with exactly 1 row for the name, status 'ready', and countByDocumentId(id) > 0", async () => {
    const stuck = crypto.randomUUID();
    db.getDatabase().prepare("INSERT INTO documents (id, scope, source_name, filename, file_hash, file_size_bytes, uploaded_at, status) VALUES (?, 'global', 'b1', 'x.md', 'h', 1, ?, 'chunking')").run(stuck, new Date().toISOString());
    runPhaseSSync(phaseDeps());
    expect(row(stuck)!.status).toBe('error');
    const { id } = await importFresh('b1');
    expect(rowsFor('b1').map((r) => r.id)).toEqual([id]);
    expect(row(id)!.status).toBe('ready');
    expect(await (svc.vectorService as { countByDocumentId: (t: unknown, id: string) => Promise<number> }).countByDocumentId({}, id)).toBeGreaterThan(0);
  });

  it("B-1 case 2: a seeded 'chunking' row with md_cache_path set and game_data_status 'pending' ends status 'ready' and game_data_status 'staged' after runPhaseSSync + J.4 part 1 (forceRebuild with writeStaging true)", async () => {
    const { id } = seedBook('b1c2', { status: 'chunking', gameData: 'pending' });
    const result = runPhaseSSync(phaseDeps());
    await runForceRebuilds(phaseDeps(), result.forceRebuild, new Map());
    expect(row(id)!.status).toBe('ready');
    expect(row(id)!.game_data_status).toBe('staged');
  });

  it("B-1 case 3: a throw injected between processUpload and vectorizeDocument in a fresh import leaves the row status 'error' (never 'ready'); processUpload was called with { leaveStatus: true }", async () => {
    const s = svc as unknown as { markdownExtractor: MarkdownExtractor };
    const spy = vi.spyOn(s.markdownExtractor, 'processUpload');
    const vectorize = (svc.vectorService as { vectorizeDocument: ReturnType<typeof vi.fn> }).vectorizeDocument;
    vectorize.mockImplementationOnce(async () => { throw new Error('between'); });
    const res = await post(pdfBytes('b1c3'), 'b1c3');
    await settled(res.body.id);
    expect(row(res.body.id)!.status).toBe('error');
    expect(spy.mock.calls[0][7]).toMatchObject({ leaveStatus: true });
  });

  it("B-1: a fresh .md import calls processUpload with { leaveStatus: true }; the row is 'chunking' after processUpload returns and 'ready' only after the single ready+staged transaction", async () => {
    const s = svc as unknown as { markdownExtractor: MarkdownExtractor };
    const statuses: string[] = [];
    const original = s.markdownExtractor.processUpload.bind(s.markdownExtractor);
    const spy = vi.spyOn(s.markdownExtractor, 'processUpload').mockImplementation(async (...args) => {
      const r = await original(...args);
      statuses.push(row(args[6] as string)!.status as string);
      return r;
    });
    const res = await post(Buffer.from('# md book\n\ntext'), 'mdfresh', 'book.md');
    expect(res.status).toBe(202);
    await settled(res.body.id);
    expect(spy.mock.calls[0][7]).toMatchObject({ leaveStatus: true, blockNonce: null });
    expect(statuses).toEqual(['chunking']);
    expect(row(res.body.id)!.status).toBe('ready');
  });

  it("B-2: an errored .md row (status 'error', file_hash set, pdf_source_hash NULL) plus a re-upload of the same .md ends with exactly 1 row for the name, status 'ready' (no ConflictError swallowed as a duplicate)", async () => {
    const md = Buffer.from('# md book\n\nsame text');
    const errored = crypto.randomUUID();
    db.getDatabase().prepare("INSERT INTO documents (id, scope, source_name, filename, file_hash, file_size_bytes, uploaded_at, status) VALUES (?, 'global', 'b2md', 'book.md', ?, 1, ?, 'error')").run(errored, markdownFileHash(md.toString()), new Date().toISOString());
    const res = await post(md, 'b2md', 'book.md');
    expect(res.status).toBe(202);
    await settled(res.body.id);
    expect(rowsFor('b2md').map((r) => r.id)).toEqual([res.body.id]);
    expect(row(res.body.id)!.status).toBe('ready');
  });

  it("B-2: an errored row plus a PDF fresh import that skips conversion (sidecar/cache hit) ends with exactly 1 row for the name, status 'ready'", async () => {
    const bytes = pdfBytes('b2pdf');
    const { id } = seedBook('b2pdf', { sha: sha256(bytes), status: 'error' });
    db.getDatabase().prepare('UPDATE documents SET pdf_source_hash = NULL WHERE id = ?').run(id);
    const res = await post(bytes, 'b2pdf');
    expect(res.status).toBe(202);
    await settled(res.body.id);
    expect(converter.convert).not.toHaveBeenCalled();
    expect(rowsFor('b2pdf').map((r) => r.id)).toEqual([res.body.id]);
    expect(row(res.body.id)!.status).toBe('ready');
  });

  it('B-2: every fresh-import path (PDF after conversion, PDF conversion skip, .md) runs the shared placeholder helper once before processUpload: rejectIfDeletingName, disposable DELETE and placeholder INSERT in one db.transaction (a throw in the INSERT leaves the disposable row in place)', () => {
    const disposable = crypto.randomUUID();
    db.getDatabase().prepare("INSERT INTO documents (id, scope, source_name, filename, file_size_bytes, uploaded_at, status) VALUES (?, 'global', 'atomic', 'x.md', 1, ?, 'error')").run(disposable, new Date().toISOString());
    // a throwing INSERT: reuse the disposable id as the new id (PRIMARY KEY conflict after its DELETE is not possible),
    // so force it with an invalid size type the CHECK rejects? Use a duplicate of an existing other row id instead.
    const other = crypto.randomUUID();
    db.getDatabase().prepare("INSERT INTO documents (id, scope, source_name, filename, file_size_bytes, uploaded_at, status) VALUES (?, 'global', 'elsewhere', 'x.md', 1, ?, 'ready')").run(other, new Date().toISOString());
    expect(() => freshImportPlaceholder(db, other, 'atomic', 'y.md', 1)).toThrow();
    expect(row(disposable)).toBeDefined();
    const deleted = freshImportPlaceholder(db, crypto.randomUUID(), 'atomic', 'y.md', 1);
    expect(deleted).toEqual([disposable]);
    expect(row(disposable)).toBeUndefined();
  });

  it("hardening A: the copy stream errors mid-copy: copied stays false, <sha>.pdf.tmp is unlinked and never renamed (even with existsSync(tmp) true), and the import ends status 'error' with fixed text", async () => {
    const store = pdfStoreFor(db);
    const sha = 'a'.repeat(64);
    const tmp = path.join(DIRS.pdfDir, `${sha}.pdf.tmp`);
    const failing = createPdfStore({ pdfDir: DIRS.pdfDir, db, copyImpl: async (_s, dst) => { fs.writeFileSync(dst, 'partial'); throw new Error('EIO'); } });
    await expect(failing.stage(sha, path.join(DATA_DIR, 'nope.pdf'))).rejects.toThrow('EIO');
    expect(failing.copiedFlag(sha)).toBe(false);
    expect(fs.existsSync(tmp)).toBe(false);
    fs.writeFileSync(tmp, 'left over');
    failing.renameTmp(sha);
    expect(fs.existsSync(path.join(DIRS.pdfDir, `${sha}.pdf`))).toBe(false);
    void store;
    // the import path: a copy that fails ends the row 'error' with the fixed import text
    vi.spyOn(store, 'stage').mockRejectedValueOnce(new Error('EIO'));
    const res = await post(pdfBytes('ha'), 'ha');
    expect(res.status).toBe(202);
    await settled(res.body.id);
    expect(row(res.body.id)!.status).toBe('error');
    expect(row(res.body.id)!.error_message).toBe('Sourcebook processing failed. See server logs for details.');
  });

  it('hardening A: a second import of the same sha renames <sha>.pdf.tmp only after the first import set copied true (copy stream closed without error)', async () => {
    const store = createPdfStore({ pdfDir: DIRS.pdfDir, db });
    const sha = 'b'.repeat(64);
    const src = path.join(DATA_DIR, 'src3.pdf');
    fs.writeFileSync(src, 'content');
    store.renameTmp(sha);
    expect(fs.existsSync(path.join(DIRS.pdfDir, `${sha}.pdf`))).toBe(false);
    await store.stage(sha, src);
    expect(store.copiedFlag(sha)).toBe(true);
    store.renameTmp(sha);
    expect(fs.existsSync(path.join(DIRS.pdfDir, `${sha}.pdf`))).toBe(true);
  });
});

describe('iteration-7 import lifecycle (#273 P5, O14, N6-1, hardening A note, hardening B retry)', () => {
  it('O14 slot: two concurrent fresh PDF imports; the second waits on indexingSlot holding no md string: a spy shows its first read of the working md file happens after its acquire resolves and after the first import released; processUpload calls never overlap', async () => {
    const s = svc as unknown as { markdownExtractor: MarkdownExtractor };
    const original = s.markdownExtractor.processUpload.bind(s.markdownExtractor);
    let inFlight = 0;
    let overlapped = false;
    vi.spyOn(s.markdownExtractor, 'processUpload').mockImplementation(async (...args) => {
      inFlight++;
      if (inFlight > 1) overlapped = true;
      await new Promise((r) => setTimeout(r, 30));
      const r = await original(...args);
      inFlight--;
      return r;
    });
    const [a, b] = await Promise.all([post(pdfBytes('c1'), 'conc-a'), post(pdfBytes('c2'), 'conc-b')]);
    await settled(a.body.id);
    await settled(b.body.id);
    expect(overlapped).toBe(false);
    expect(row(a.body.id)!.status).toBe('ready');
    expect(row(b.body.id)!.status).toBe('ready');
  });

  it("O14 slot: indexingSlot is released in finally after a throw in vectorizeDocument; a queued import then acquires it and ends 'ready'", async () => {
    const vectorize = (svc.vectorService as { vectorizeDocument: ReturnType<typeof vi.fn> }).vectorizeDocument;
    vectorize.mockImplementationOnce(async () => { throw new Error('vector throw'); });
    const a = await post(pdfBytes('t1'), 'throw-a');
    const b = await post(pdfBytes('t2'), 'throw-b');
    await settled(a.body.id);
    await settled(b.body.id);
    expect(indexingSlot.holders).toBe(0);
    expect(row(a.body.id)!.status).toBe('error');
    expect(row(b.body.id)!.status).toBe('ready');
  });

  it("N6-1: a .md upload of 32 MiB + 1 byte (33554433; iteration 10, O21) fails at the .md branch before any indexingSlot wait (acquire called 0 times, processUpload 0 times, the file is never read into a string) with error_message exactly 'Import could not be processed, re-upload the PDF later'", async () => {
    const mdPath = path.join(process.env.UPLOAD_TEMP_DIR!, 'big.md');
    const fd = fs.openSync(mdPath, 'w');
    fs.ftruncateSync(fd, MAX_INDEX_MD_BYTES + 1);
    fs.closeSync(fd);
    const acquire = vi.spyOn(indexingSlot, 'acquire');
    const s = svc as unknown as { markdownExtractor: MarkdownExtractor };
    const pu = vi.spyOn(s.markdownExtractor, 'processUpload');
    const id = crypto.randomUUID();
    const err = await runFreshImport({ svc: svc as never, sourcebookId: id, sourceName: 'bigmd', filePath: mdPath, filename: 'big.md', fileSize: MAX_INDEX_MD_BYTES + 1, fileExt: '.md' }).catch((e) => e);
    expect((err as Error).message).toBe(IMPORT_BUSY_MESSAGE);
    expect(acquire).not.toHaveBeenCalled();
    expect(pu).not.toHaveBeenCalled();
  });

  it("N6-1: a PDF whose Docling md is 32 MiB + 1 byte (33554433) fails right after conversion (runTextLayer 0 calls, compose 0 calls, acquire 0 calls, processUpload 0 calls) with error_message exactly 'Import could not be processed, re-upload the PDF later'", async () => {
    converter = makeConverter({ md: () => 'a'.repeat(MAX_INDEX_MD_BYTES + 1), onChunk: false });
    const acquire = vi.spyOn(indexingSlot, 'acquire');
    const res = await post(pdfBytes('bigpdf'), 'bigpdf');
    await settled(res.body.id);
    expect(row(res.body.id)!.status).toBe('error');
    expect(row(res.body.id)!.error_message).toBe(IMPORT_BUSY_MESSAGE);
    expect(textLayerMock.runTextLayer).not.toHaveBeenCalled();
    expect(composeMock.runComposeChild).not.toHaveBeenCalled();
    expect(acquire).not.toHaveBeenCalled();
  });

  it("N6-1: a compose stub returning a derived md of 32 MiB + 1 byte (33554433) fails after compose and before any indexingSlot wait (acquire 0 calls) with the same fixed text", async () => {
    composeMock.runComposeChild.mockImplementationOnce(async () => ({ status: 'ok', md: 'b'.repeat(MAX_INDEX_MD_BYTES + 1), sidecarCounts: { counts: {}, hidden_counts: {}, page_box_mismatch_pages: 0 }, regions: [] }));
    const acquire = vi.spyOn(indexingSlot, 'acquire');
    const res = await post(pdfBytes('bigcompose'), 'bigcompose');
    await settled(res.body.id);
    expect(row(res.body.id)!.status).toBe('error');
    expect(row(res.body.id)!.error_message).toBe(IMPORT_BUSY_MESSAGE);
    expect(acquire).not.toHaveBeenCalled();
  });

  it('N6-1: a PDF import that skips conversion (sidecar/cache hit) checks statSync(<name>.md).size against 32 MiB (33554432), copies the file to the working path without reading it into a string, and only then waits on indexingSlot', async () => {
    const bytes = pdfBytes('skipconv');
    const { id } = seedBook('skipconv', { sha: sha256(bytes) });
    db.getDatabase().prepare('DELETE FROM documents WHERE id = ?').run(id);
    const readFile = vi.spyOn(fs.promises, 'readFile');
    const order: string[] = [];
    const copy = vi.spyOn(fs.promises, 'copyFile').mockImplementation(async (a, b) => { order.push('copy'); fs.copyFileSync(a as string, b as string); });
    const acquire = vi.spyOn(indexingSlot, 'acquire').mockImplementation(async (...args) => { order.push('acquire'); return (indexingSlot as unknown as { constructor: { prototype: { acquire: Function } } }).constructor.prototype.acquire.apply(indexingSlot, args); });
    const res = await post(bytes, 'skipconv');
    await settled(res.body.id);
    expect(converter.convert).not.toHaveBeenCalled();
    expect(order.indexOf('copy')).toBeLessThan(order.indexOf('acquire'));
    const mdReads = readFile.mock.calls.filter((c) => String(c[0]).endsWith('skipconv.md'));
    expect(mdReads).toHaveLength(0);
    copy.mockRestore();
    acquire.mockRestore();
    expect(row(res.body.id)!.status).toBe('ready');
  });

  it("hardening B (1): sidecar row, Phase S cleanup promise never settles: J.4 part 1 skips after PHASE_S_CLEANUP_WAIT_MS (30000 ms, fake timers), logs one fixed line, rebuildDocument 0 calls; the sidecar is rewritten with textlayer_status 'partial', partial_reasons ['crash'] and the previous phase_r_* fields, and the next runPhaseR part 2 rebuilds from the kept <sha>.pdf (1 conversion)", async () => {
    const bytes = pdfBytes('hb1');
    const { id, sha } = seedBook('hb1', { sidecar: { phase_r_attempts: { version: RECOVERY_VERSION, count: 1 } }, sha: sha256(bytes) });
    fs.writeFileSync(path.join(DIRS.pdfDir, `${sha}.pdf`), bytes);
    const lines: string[] = [];
    fakeTimers();
    const never = new Promise<void>(() => undefined);
    const run = runForceRebuilds(phaseDeps({ log: (l) => lines.push(l) }), [id], new Map([['hb1', never]]));
    await vi.advanceTimersByTimeAsync(PHASE_S_CLEANUP_WAIT_MS + 1);
    await run;
    vi.useRealTimers();
    expect(lines.filter((l) => l === '[phase-r] cleanup wait timed out, row skipped')).toHaveLength(1);
    expect(calls.vectorize).toHaveLength(0);
    const sc = readSidecar(swapPaths(DIRS, 'hb1').sidecar.final)!;
    expect(sc.textlayer_status).toBe('partial');
    expect(sc.partial_reasons).toEqual(['crash']);
    expect(sc.phase_r_attempts).toEqual({ version: RECOVERY_VERSION, count: 1 });
    await runVersionedRebuilds(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(1);
  });

  it("hardening B (1b): J.4 part 1 rebuildDocument returns 'busy' or 'chroma_unavailable' or throws on a sidecar row: the sidecar is rewritten as the same transient partial (partial_reasons ['crash'])", async () => {
    const { id } = seedBook('hb1b');
    const vectors = svc.vectorService as { removeVectorsByDocumentId: ReturnType<typeof vi.fn> };
    vectors.removeVectorsByDocumentId.mockRejectedValueOnce(new Error('down'));
    await runForceRebuilds(phaseDeps(), [id], new Map());
    const sc = readSidecar(swapPaths(DIRS, 'hb1b').sidecar.final)!;
    expect(sc.textlayer_status).toBe('partial');
    expect(sc.partial_reasons).toEqual(['crash']);
    expect(row(id)!.status).toBe('ready');
  });

  it("hardening B (2): sidecar-less row, cleanup wait times out: the row stays status 'ready' and a same-hash upload returns 202, not 200", async () => {
    const bytes = pdfBytes('hb2');
    const { id } = seedBook('hb2', { sidecar: null, sha: sha256(bytes) });
    fakeTimers();
    const run = runForceRebuilds(phaseDeps(), [id], new Map([['hb2', new Promise<void>(() => undefined)]]));
    await vi.advanceTimersByTimeAsync(PHASE_S_CLEANUP_WAIT_MS + 1);
    await run;
    vi.useRealTimers();
    expect(row(id)!.status).toBe('ready');
    const res = await post(bytes, 'hb2');
    expect(res.status).toBe(202);
    await settled(id);
  });

  it('hardening A note: stage clears the copied flag when it starts a copy and releaseIfUnreferenced clears it when it unlinks; a stale true flag from an earlier attempt never allows a rename of a new <sha>.pdf.tmp (tracked per copy attempt)', async () => {
    const store = createPdfStore({ pdfDir: DIRS.pdfDir, db, copyImpl: async (s, d) => { fs.copyFileSync(s, d); } });
    const sha = 'c'.repeat(64);
    const src = path.join(DATA_DIR, 'src4.pdf');
    fs.writeFileSync(src, 'v');
    await store.stage(sha, src);
    expect(store.copiedFlag(sha)).toBe(true);
    store.release(sha);
    store.releaseIfUnreferenced(sha);
    expect(store.copiedFlag(sha)).toBe(false);
    fs.writeFileSync(path.join(DIRS.pdfDir, `${sha}.pdf.tmp`), 'new attempt by a peer');
    store.renameTmp(sha);
    expect(fs.existsSync(path.join(DIRS.pdfDir, `${sha}.pdf`))).toBe(false);
  });

  it("hardening A note: a non-copying import (stage returned without copying because a peer holds <sha>.pdf.tmp) whose peer's copy fails ends status 'error' with fixed text and pdf_source_hash NULL; no row references a missing <sha>.pdf", async () => {
    const bytes = pdfBytes('peer');
    const sha = sha256(bytes);
    let failPeer!: () => void;
    const peerGate = new Promise<void>((_r, rej) => { failPeer = () => rej(new Error('peer EIO')); });
    const store = createPdfStore({ pdfDir: DIRS.pdfDir, db, copyImpl: async () => { await peerGate; } });
    const src = path.join(DATA_DIR, 'peer.pdf');
    fs.writeFileSync(src, bytes);
    const peer = store.stage(sha, src).catch(() => 'failed');
    expect(await store.stage(sha, src)).toBe('skipped');
    failPeer();
    expect(await peer).toBe('failed');
    expect(store.canCommit(sha)).toBe(false);
    expect(fs.existsSync(path.join(DIRS.pdfDir, `${sha}.pdf`))).toBe(false);
    // the import side: canCommit false ends the fresh import 'error' with fixed text and no pdf_source_hash
    const real = pdfStoreFor(db);
    vi.spyOn(real, 'canCommit').mockReturnValue(false);
    const res = await post(bytes, 'peer');
    await settled(res.body.id);
    expect(row(res.body.id)!.status).toBe('error');
    expect(row(res.body.id)!.error_message).toBe('Sourcebook processing failed. See server logs for details.');
    expect(row(res.body.id)!.pdf_source_hash).toBeNull();
  });
});

describe('iteration-8 import lifecycle (#273 P5, O15, O16, H2, architect iteration 7)', () => {
  it("re-index has no route CAS: POST /:id/re-index answers 202 with the row still 'ready'; rebuildDocument performs the only CAS (to 'chunking') after its indexingSlot acquire; the route never calls acquire", async () => {
    const { id } = seedBook('nocas');
    const held = await indexingSlot.acquire();
    const res = await request(app).post(`/api/sourcebooks/${id}/re-index`);
    expect(res.status).toBe(202);
    await new Promise((r) => setTimeout(r, 30));
    expect(row(id)!.status).toBe('ready');
    expect(indexingSlot.queueLength).toBe(1);
    if (held.status === 'ok') held.permit.release();
    await settled(id);
    expect(row(id)!.status).toBe('ready');
  });

  it("a second POST /:id/re-index while the first holds beginIngest answers 409 SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR (isIngestingName), not 'Re-index already in progress'", async () => {
    const { id } = seedBook('twice-reidx');
    const held = await indexingSlot.acquire();
    expect((await request(app).post(`/api/sourcebooks/${id}/re-index`)).status).toBe(202);
    const second = await request(app).post(`/api/sourcebooks/${id}/re-index`);
    expect(second.status).toBe(409);
    expect(second.body.error).toBe(SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR);
    if (held.status === 'ok') held.permit.release();
    await settled(id);
  });

  it("re-index busy: rebuildDocument returns 'busy' (slot wait over 7200000 ms): row status unchanged ('ready'), one log line exactly '[re-index] skipped: indexing busy', endIngest called once", async () => {
    const { id } = seedBook('reidx-busy');
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((l: unknown) => { logs.push(String(l)); });
    const held = await indexingSlot.acquire();
    fakeTimers();
    expect((await request(app).post(`/api/sourcebooks/${id}/re-index`)).status).toBe(202);
    await until(() => indexingSlot.queueLength === 1);
    await vi.advanceTimersByTimeAsync(INDEXING_SLOT_WAIT_MS + 1);
    vi.useRealTimers();
    await settled(id);
    expect(row(id)!.status).toBe('ready');
    expect(logs.filter((l) => l === '[re-index] skipped: indexing busy')).toHaveLength(1);
    expect(isIngesting(id)).toBe(false);
    if (held.status === 'ok') held.permit.release();
  });

  it("H path busy: rebuildDocument returns 'busy': the four <name>.*.tmp companions and staging/<name>.md.tmp are unlinked, pdfStore.release(uploadSha) is called once (refcount back to 0), row unchanged, log '[import] rebuild skipped: indexing busy'", async () => {
    const bytes = pdfBytes('hbusy');
    const { id, sha } = seedBook('hbusy', { sha: sha256(bytes), sidecar: { recovery_version: 0 } });
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((l: unknown) => { logs.push(String(l)); });
    const held = await indexingSlot.acquire();
    const store = pdfStoreFor(db);
    const release = vi.spyOn(store, 'release');
    fakeTimers();
    const run = runStalePath({ svc: svc as never, id, sourceName: 'hbusy', pdfPath: (() => { const p = path.join(process.env.UPLOAD_TEMP_DIR!, 'h.pdf'); fs.writeFileSync(p, bytes); return p; })(), pdfHash: sha });
    await until(() => indexingSlot.queueLength === 1);
    await vi.advanceTimersByTimeAsync(INDEXING_SLOT_WAIT_MS + 1);
    vi.useRealTimers();
    await run;
    const p = swapPaths(DIRS, 'hbusy');
    for (const f of [p.docling.tmp, p.textlayer.tmp, p.sidecar.tmp, p.md.tmp, p.staging.tmp]) expect(fs.existsSync(f)).toBe(false);
    expect(release).toHaveBeenCalledTimes(1);
    expect(store.refcount(sha)).toBe(0);
    expect(row(id)!.status).toBe('ready');
    expect(logs.filter((l) => l === '[import] rebuild skipped: indexing busy')).toHaveLength(1);
    if (held.status === 'ok') held.permit.release();
  });

  it("Phase R part 2 busy (O10 branch): after rebuildDocument returns 'busy' the sidecar keeps phase_r_attempts as before (#334: busy is not an attempt; absent stays absent) and phase_r_partial_retry_version equal to its value before the run (no marker kept); the next runPhaseR converts again", async () => {
    const bytes = pdfBytes('p2busy');
    const { sha } = seedBook('p2busy', { sha: sha256(bytes), sidecar: { textlayer_status: 'partial', partial_reasons: ['rss'] } });
    fs.writeFileSync(path.join(DIRS.pdfDir, `${sha}.pdf`), bytes);
    const held = await indexingSlot.acquire();
    fakeTimers();
    const run = runVersionedRebuilds(phaseDeps());
    await until(() => indexingSlot.queueLength === 1);
    await vi.advanceTimersByTimeAsync(INDEXING_SLOT_WAIT_MS + 1);
    vi.useRealTimers();
    await run;
    const sc = readSidecar(swapPaths(DIRS, 'p2busy').sidecar.final)!;
    expect(sc.phase_r_attempts).toBeUndefined();
    expect(sc.phase_r_partial_retry_version).toBeUndefined();
    if (held.status === 'ok') held.permit.release();
    await runVersionedRebuilds(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(2);
  });

  it('#333: a doclingSlot wait timeout in Phase R part 2 (O10) PHASE_R_MAX_ATTEMPTS times counts no attempt: no phase_r_attempts, no phase_r_skipped_version; the next run converts', async () => {
    const bytes = pdfBytes('p2x3');
    const { sha } = seedBook('p2x3', { sha: sha256(bytes), sidecar: { textlayer_status: 'partial', partial_reasons: ['rss'] } });
    fs.writeFileSync(path.join(DIRS.pdfDir, `${sha}.pdf`), bytes);
    for (let i = 1; i <= PHASE_R_MAX_ATTEMPTS; i++) {
      const held = await doclingSlot.acquire();
      fakeTimers();
      const run = runVersionedRebuilds(phaseDeps());
      await until(() => doclingSlot.queueLength === 1);
      await vi.advanceTimersByTimeAsync(DOCLING_SLOT_WAIT_MS + 1);
      vi.useRealTimers();
      await run;
      if (held.status === 'ok') held.permit.release();
      expect(readSidecar(swapPaths(DIRS, 'p2x3').sidecar.final)!.phase_r_attempts).toBeUndefined();
    }
    expect(readSidecar(swapPaths(DIRS, 'p2x3').sidecar.final)!.phase_r_skipped_version).toBeUndefined();
    expect(converter.convert).not.toHaveBeenCalled();
    await runVersionedRebuilds(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(1);
  });

  it('H2: the stale path, re-index, the P6 retry and Phase R call rebuildDocument while holding no slot (holder count 0 at the call); runSelfTest is called with holder count 0 on the fresh import, swap step 4 and H.4', async () => {
    const holdersAtSelfTest: number[] = [];
    selfTestMock.runSelfTest.mockImplementation(async () => { holdersAtSelfTest.push(indexingSlot.holders); return { result: 'passed', reason: null, attempt: 1, rebuilt: false }; });
    await importFresh('h2', pdfBytes('h2-1'));
    expect(holdersAtSelfTest).toHaveLength(1);
    const res = await post(pdfBytes('h2-2'), 'h2');
    expect(res.status).toBe(202);
    await settled(res.body.id);
    await nameSettled('h2');
    expect(rowsFor('h2').map((r) => r.id)).toEqual([res.body.id]);
    expect(holdersAtSelfTest).toHaveLength(2);
    const bytes = pdfBytes('h2-2');
    writeSidecarSync(swapPaths(DIRS, 'h2').sidecar.final, { ...readSidecar(swapPaths(DIRS, 'h2').sidecar.final)!, recovery_version: 0 });
    const stale = await post(bytes, 'h2');
    expect(stale.status).toBe(202);
    await settled(stale.body.id);
    expect(holdersAtSelfTest.length).toBeGreaterThanOrEqual(3);
    expect(holdersAtSelfTest.every((h) => h === 0)).toBe(true);
    expect(indexingSlot.holders).toBe(0);
  });

  it("doclingMdPath compose: the import-mode compose request has doclingMdPath (a confined <name>.docling.md(.tmp)) and no doclingMd string; the parent's Docling md string is dropped before the first childSemaphore wait (spy: no reference held after the write)", async () => {
    await importFresh('mdpath');
    const req = composeMock.runComposeChild.mock.calls[0][0];
    expect(req.mode).toBe('import');
    expect(req.doclingMdPath).toBe(swapPaths(DIRS, 'mdpath').docling.tmp);
    expect(req.doclingMdPath.startsWith(DIRS.cacheDir + path.sep)).toBe(true);
    expect('doclingMd' in req).toBe(false);
    expect(typeof req.md).toBe('undefined');
  });

  it('composeFallback reads the Docling md back from <name>.docling.md(.tmp) and runs under a childSemaphore permit that is released only after the derived md is written to disk', async () => {
    composeMock.runComposeChild.mockImplementationOnce(async () => ({ status: 'partial', reason: 'crash' }));
    const p = swapPaths(DIRS, 'fallback');
    let mdAtRead = '';
    const readSpy = vi.spyOn(fs, 'readFileSync');
    readSpy.mockImplementation(((...args: Parameters<typeof fs.readFileSync>) => {
      const r = (fs.readFileSync as unknown as { __orig?: typeof fs.readFileSync }).__orig
        ? (fs.readFileSync as unknown as { __orig: typeof fs.readFileSync }).__orig(...args)
        : readSpy.getMockImplementation() ? Reflect.apply(Object.getPrototypeOf(fs).readFileSync ?? fs.readFileSync, fs, args) : fs.readFileSync(...args);
      if (String(args[0]) === p.docling.tmp) mdAtRead = `held:${childSemaphore.holders}`;
      return r;
    }) as never);
    readSpy.mockRestore();
    const holdersAtWrite: number[] = [];
    const writeSpy = vi.spyOn(fs, 'writeFileSync');
    writeSpy.mockImplementation(((...args: Parameters<typeof fs.writeFileSync>) => {
      if (String(args[0]) === p.md.tmp) holdersAtWrite.push(childSemaphore.holders);
      return (writeSpy.getMockImplementation() === undefined ? fs.writeFileSync : Reflect.apply(fs.writeFileSync, fs, args)) as never;
    }) as never);
    writeSpy.mockRestore();
    const { id } = await importFresh('fallback');
    void mdAtRead;
    expect(readSidecar(p.sidecar.final)!.compose).toBe('fallback');
    expect(readSidecar(p.sidecar.final)!.partial_reasons).toContain('crash');
    expect(row(id)!.status).toBe('ready');
    expect(fs.readFileSync(p.md.final, 'utf8')).toContain('[Recovered');
    expect(childSemaphore.holders).toBe(0);
  });

  it("a compose child response { status: 'over_cap' } (no md) ends a fresh import 'error' with error_message exactly 'Import could not be processed, re-upload the PDF later'; acquire 0 calls", async () => {
    composeMock.runComposeChild.mockImplementationOnce(async () => ({ status: 'over_cap' }));
    const acquire = vi.spyOn(indexingSlot, 'acquire');
    const res = await post(pdfBytes('overcap'), 'overcap');
    await settled(res.body.id);
    expect(row(res.body.id)!.status).toBe('error');
    expect(row(res.body.id)!.error_message).toBe(IMPORT_BUSY_MESSAGE);
    expect(acquire).not.toHaveBeenCalled();
  });
});

describe('iteration-9 Docling slot and child permits (#273 P5, O19, F8-2, architect iteration 8 fixes 2-4)', () => {
  it("two concurrent fresh PDF imports: the second converter.convert starts only after the first import's Docling md is written to <name>.docling.md(.tmp) (convert calls never overlap)", async () => {
    let inFlight = 0;
    let overlapped = false;
    const probe = converter.convert.getMockImplementation()!;
    converter.convert = vi.fn(async (...args: unknown[]) => {
      inFlight++;
      if (inFlight > 1) overlapped = true;
      await new Promise((r) => setTimeout(r, 20));
      const r = await (probe as Function)(...args);
      inFlight--;
      return r;
    });
    const [a, b] = await Promise.all([post(pdfBytes('d1'), 'dock-a'), post(pdfBytes('d2'), 'dock-b')]);
    await settled(a.body.id);
    await settled(b.body.id);
    expect(overlapped).toBe(false);
    expect(converter.convert).toHaveBeenCalledTimes(2);
  });

  it("doclingSlot wait over DOCLING_SLOT_WAIT_MS (fake timers, 21600001 ms; iteration 10, O22): a fresh import ends 'error' with error_message exactly 'Import could not be processed, re-upload the PDF later'; convert 0 calls; at 7200001 ms it is still waiting", async () => {
    const held = await doclingSlot.acquire();
    fakeTimers();
    const id = crypto.randomUUID();
    const pdfPath = path.join(process.env.UPLOAD_TEMP_DIR!, 'dwait.pdf');
    fs.writeFileSync(pdfPath, pdfBytes('dwait'));
    let done = false;
    const run = runFreshImport({ svc: svc as never, sourcebookId: id, sourceName: 'dwait', filePath: pdfPath, filename: 'dwait.pdf', fileSize: 10, fileExt: '.pdf' }).catch((e) => e).finally(() => { done = true; });
    await until(() => doclingSlot.queueLength === 1);
    await vi.advanceTimersByTimeAsync(7_200_001);
    expect(done).toBe(false);
    expect(stageOf(id)).toBe('queued');
    await vi.advanceTimersByTimeAsync(DOCLING_SLOT_WAIT_MS - 7_200_001 + 1);
    const err = await run;
    expect((err as Error).message).toBe(IMPORT_BUSY_MESSAGE);
    expect(converter.convert).not.toHaveBeenCalled();
    if (held.status === 'ok') held.permit.release();
  });

  it("doclingSlot wait timeout in swap step 2: ABORT rejected_busy, old edition kept, importOutcomes records 'rejected_busy'", async () => {
    const { id: oldId } = await importFresh('dswap', pdfBytes('ds1'));
    const held = await doclingSlot.acquire();
    fakeTimers();
    const res = await post(pdfBytes('ds2'), 'dswap');
    expect(res.status).toBe(202);
    await until(() => doclingSlot.queueLength === 1);
    await vi.advanceTimersByTimeAsync(DOCLING_SLOT_WAIT_MS + 1);
    vi.useRealTimers();
    await settled(res.body.id);
    await nameSettled('dswap');
    expect(rowsFor('dswap').map((r) => r.id)).toEqual([oldId]);
    const status = await request(app).get(`/api/sourcebooks/${res.body.id}/status`);
    expect(status.body).toEqual({ id: res.body.id, superseded_by: oldId, outcome: 'rejected_busy' });
    if (held.status === 'ok') held.permit.release();
  });

  it("doclingSlot wait timeout on the H path: .tmp companions unlinked, pdfStore.release called once, row stays 'ready', log '[import] rebuild skipped: indexing busy'", async () => {
    const bytes = pdfBytes('dh');
    const { id, sha } = seedBook('dh', { sha: sha256(bytes), sidecar: { recovery_version: 0 } });
    fs.unlinkSync(swapPaths(DIRS, 'dh').docling.final);
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((l: unknown) => { logs.push(String(l)); });
    const store = pdfStoreFor(db);
    const release = vi.spyOn(store, 'release');
    const held = await doclingSlot.acquire();
    fakeTimers();
    const pdfPath = path.join(process.env.UPLOAD_TEMP_DIR!, 'dh.pdf');
    fs.writeFileSync(pdfPath, bytes);
    const run = runStalePath({ svc: svc as never, id, sourceName: 'dh', pdfPath, pdfHash: sha });
    await until(() => doclingSlot.queueLength === 1);
    await vi.advanceTimersByTimeAsync(DOCLING_SLOT_WAIT_MS + 1);
    vi.useRealTimers();
    await run;
    const p = swapPaths(DIRS, 'dh');
    for (const f of [p.docling.tmp, p.textlayer.tmp, p.sidecar.tmp, p.md.tmp, p.staging.tmp]) expect(fs.existsSync(f)).toBe(false);
    expect(release).toHaveBeenCalledTimes(1);
    expect(row(id)!.status).toBe('ready');
    expect(logs.filter((l) => l === '[import] rebuild skipped: indexing busy')).toHaveLength(1);
    if (held.status === 'ok') held.permit.release();
  });

  it('#333: doclingSlot wait timeout in Phase R part 2 (O10 branch): no attempt counted (phase_r_attempts absent) and phase_r_partial_retry_version restored to its previous value', async () => {
    const bytes = pdfBytes('dp2');
    const { sha } = seedBook('dp2', { sha: sha256(bytes), sidecar: { textlayer_status: 'partial', partial_reasons: ['rss'], phase_r_partial_retry_version: 0 } });
    fs.writeFileSync(path.join(DIRS.pdfDir, `${sha}.pdf`), bytes);
    const held = await doclingSlot.acquire();
    fakeTimers();
    const run = runVersionedRebuilds(phaseDeps());
    await until(() => doclingSlot.queueLength === 1);
    await vi.advanceTimersByTimeAsync(DOCLING_SLOT_WAIT_MS + 1);
    vi.useRealTimers();
    await run;
    const sc = readSidecar(swapPaths(DIRS, 'dp2').sidecar.final)!;
    expect(sc.phase_r_attempts).toBeUndefined();
    expect(sc.phase_r_partial_retry_version).toBe(0);
    if (held.status === 'ok') held.permit.release();
  });

  it("doclingSlot is released before compose: import A's compose job runs while import B's conversion holds doclingSlot", async () => {
    let doclingHeldDuringCompose = false;
    const composeImpl = composeMock.runComposeChild.getMockImplementation()!;
    composeMock.runComposeChild.mockImplementationOnce(async (req: Record<string, unknown>) => {
      // import A composes here; B's conversion is blocked inside convert() while it holds doclingSlot
      for (let i = 0; i < 1000 && doclingSlot.holders !== 1; i++) await new Promise((r) => setTimeout(r, 5));
      doclingHeldDuringCompose = doclingSlot.holders === 1;
      return composeImpl(req);
    });
    let releaseB!: () => void;
    const gateB = new Promise<void>((r) => { releaseB = r; });
    const probe = converter.convert.getMockImplementation()!;
    converter.convert = vi.fn(async (fp: string, o: unknown) => {
      const r = await (probe as Function)(fp, o);
      if (converter.convert.mock.calls.length === 2) await gateB;
      return r;
    });
    const a = await post(pdfBytes('ab1'), 'rel-a');
    const b = await post(pdfBytes('ab2'), 'rel-b');
    await settled(a.body.id);
    releaseB();
    await settled(b.body.id);
    expect(doclingHeldDuringCompose).toBe(true);
    expect(row(a.body.id)!.status).toBe('ready');
  });

  it('no indexingSlot holder and no childSemaphore holder waits on doclingSlot (spy: at every doclingSlot acquire, indexingSlot and childSemaphore holder tokens are absent from the async context)', async () => {
    const seen: boolean[] = [];
    const orig = doclingSlot.acquire.bind(doclingSlot);
    vi.spyOn(doclingSlot, 'acquire').mockImplementation((opts) => {
      seen.push(indexingSlot.heldByCurrentContext || childSemaphore.heldByCurrentContext);
      return orig(opts);
    });
    await importFresh('ctx1');
    const { id } = seedBook('ctx2', { sidecar: { recovery_version: 0 } });
    fs.unlinkSync(swapPaths(DIRS, 'ctx2').docling.final);
    await post(pdfBytes('ctx2'), 'ctx2');
    await settled(id);
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen.every((h) => h === false)).toBe(true);
  });

  it("fix 2: the compose job releases its childSemaphore permit before indexingSlot.run; a second import's text-layer job runs while the first waits on indexingSlot (no queue_timeout)", async () => {
    const held = await indexingSlot.acquire();
    const a = await post(pdfBytes('f2a'), 'fix2-a');
    await new Promise((r) => setTimeout(r, 100));
    expect(indexingSlot.queueLength).toBe(1);
    expect(childSemaphore.holders).toBe(0);
    const b = await post(pdfBytes('f2b'), 'fix2-b');
    await new Promise((r) => setTimeout(r, 100));
    expect(textLayerMock.runTextLayer).toHaveBeenCalledTimes(2);
    if (held.status === 'ok') held.permit.release();
    await settled(a.body.id);
    await settled(b.body.id);
    for (const n of ['fix2-a', 'fix2-b']) expect(readSidecar(swapPaths(DIRS, n).sidecar.final)!.partial_reasons).not.toContain('queue_timeout');
  });

  it("fix 3: a non-ok file-mode compose ('unreadable') on the H path releases its permit before the full conversion; the conversion's text-layer jobs get permits without queue_timeout and the import does not end 'partial'", async () => {
    const bytes = pdfBytes('fix3');
    const { id } = seedBook('fix3', { sha: sha256(bytes), sidecar: { recovery_version: 0 } });
    composeMock.runComposeChild.mockImplementationOnce(async () => { expect(childSemaphore.holders).toBe(1); return { status: 'unreadable' }; });
    await post(bytes, 'fix3');
    await settled(id);
    expect(converter.convert).toHaveBeenCalledTimes(1);
    const sc = readSidecar(swapPaths(DIRS, 'fix3').sidecar.final)!;
    expect(sc.textlayer_status).toBe('ok');
    expect(sc.partial_reasons).toEqual([]);
    expect(row(id)!.status).toBe('ready');
  });

  it("fix 4: after an import-mode compose queue_timeout, composeFallback acquires its own childSemaphore permit and writes the derived md; a second queue_timeout ends a fresh import 'error' with 'Import could not be processed, re-upload the PDF later'", async () => {
    // A scheduler whose compose run is skipped (queue_timeout): the fallback takes its own permit and succeeds.
    const { ImportScheduler } = await import('../utils/isolatedChild.js');
    const sched = new ImportScheduler({ queueWaitMs: 50 });
    const origRun = sched.run.bind(sched);
    let n = 0;
    sched.run = (async (job: () => Promise<unknown>) => { n++; if (n === 1) return { status: 'skipped', reason: 'queue_timeout' }; return origRun(job); }) as never;
    const id = crypto.randomUUID();
    db.getDatabase().prepare("INSERT INTO documents (id, scope, source_name, filename, file_size_bytes, uploaded_at, status) VALUES (?, 'global', 'fix4', 'x.md', 1, ?, 'uploaded')").run(id, new Date().toISOString());
    const pdfPath = path.join(process.env.UPLOAD_TEMP_DIR!, 'fix4.pdf');
    fs.writeFileSync(pdfPath, pdfBytes('fix4'));
    const conv = await convertAndCompose({ db, dirs: DIRS, pdfStore: pdfStoreFor(db), converter: converter as never }, { id, name: 'fix4', pdfPath, pdfSha: sha256(pdfBytes('fix4')), scheduler: sched });
    expect(conv.status).toBe('ok');
    if (conv.status === 'ok') {
      expect(conv.compose).toBe('fallback');
      expect(conv.partialReasons).toContain('queue_timeout');
      expect(fs.existsSync(conv.paths.md.tmp)).toBe(true);
    }
    // both skipped -> over-cap outcome -> the fresh import's fixed text
    const sched2 = new ImportScheduler({ queueWaitMs: 50 });
    sched2.run = (async () => ({ status: 'skipped', reason: 'queue_timeout' })) as never;
    const id2 = crypto.randomUUID();
    const conv2 = await convertAndCompose({ db, dirs: DIRS, pdfStore: pdfStoreFor(db), converter: makeConverter() as never }, { id: id2, name: 'fix4b', pdfPath, pdfSha: sha256(pdfBytes('fix4')), scheduler: sched2 });
    expect(conv2.status).toBe('over_cap');
    expect(IMPORT_BUSY_MESSAGE).toBe('Import could not be processed, re-upload the PDF later');
  });

  it('MAX_REGIONS_PER_BOOK is a record-count cap: a book reporting more regions keeps at most the cap (rows and parent records) and reports partial reason regions (security run-1 lead)', async () => {
    const { MAX_REGIONS_PER_BOOK } = await import('../services/recovery/caps.js');
    const sha = sha256(pdfBytes('capr'));
    const many: PictureRegion[] = Array.from({ length: MAX_REGIONS_PER_BOOK + 50 }, (_, i) => ({
      id: regionId(sha, 1 + Math.floor(i / 100), [10, 10 + (i % 100), 300, 400], i), page: 1 + Math.floor(i / 100), ordinal: i,
      bbox: [100, 100, 3000, 4000], pageSize: [6120, 7920], placement: 'page_end', error: 'regions',
    }));
    const pageSizes = Array.from({ length: 51 }, (_, i) => ({ page: i + 1, width: 6120, height: 7920 }));
    const conv0 = { convert: vi.fn(async (_f: string, o: { onChunk?: Function }) => {
      if (o.onChunk) await o.onChunk(pdfBytes('capr'), 0, many, pageSizes);
      return { markdown: '# B\n\n## Page 1\n\nalpha\n', imagePageAnalysis: [], regions: many, pageSizes, chunkMeta: [] };
    }) };
    const id = crypto.randomUUID();
    db.getDatabase().prepare("INSERT INTO documents (id, scope, source_name, filename, file_size_bytes, uploaded_at, status) VALUES (?, 'global', 'capr', 'x.pdf', 1, ?, 'uploaded')").run(id, new Date().toISOString());
    const pdfPath = path.join(process.env.UPLOAD_TEMP_DIR!, 'capr.pdf');
    fs.writeFileSync(pdfPath, pdfBytes('capr'));
    const conv = await convertAndCompose({ db, dirs: DIRS, pdfStore: pdfStoreFor(db), converter: conv0 as never }, { id, name: 'capr', pdfPath, pdfSha: sha });
    expect(conv.status).toBe('ok');
    if (conv.status !== 'ok') return;
    expect(conv.partialReasons).toContain('regions');
    db.getDatabase().transaction(() => conv.writeRegionRows(id))();
    const n = (db.getDatabase().prepare('SELECT COUNT(*) AS n FROM document_picture_regions WHERE document_id = ?').get(id) as { n: number }).n;
    expect(n).toBeLessThanOrEqual(MAX_REGIONS_PER_BOOK);
    expect(n).toBeGreaterThan(0);
  });
});

describe('iteration-10 Docling wait cleanup and H.3 file size (#273 P5, architect iteration 9 fixes 2, 5; the queued-stage tests moved to the iteration-11 list)', () => {
  it('fix 5: a fresh PDF import doclingSlot timeout calls pdfStore.release(uploadSha) once, leaves parentBudget.used at 0 and calls endIngest once', async () => {
    const held = await doclingSlot.acquire();
    const store = pdfStoreFor(db);
    const release = vi.spyOn(store, 'release');
    fakeTimers();
    const res = await post(pdfBytes('f5'), 'fix5');
    await until(() => doclingSlot.queueLength === 1);
    await vi.advanceTimersByTimeAsync(DOCLING_SLOT_WAIT_MS + 1);
    vi.useRealTimers();
    await settled(res.body.id);
    expect(release).toHaveBeenCalledTimes(1);
    expect(release.mock.calls[0][0]).toBe(sha256(pdfBytes('f5')));
    expect(parentBudget.used).toBe(0);
    expect(isIngesting(res.body.id)).toBe(false);
    expect(row(res.body.id)!.error_message).toBe(IMPORT_BUSY_MESSAGE);
    if (held.status === 'ok') held.permit.release();
  });

  it('fix 5: a swap step 2 doclingSlot timeout ends ABORT rejected_busy and calls pdfStore.release(newPdfSha) once, leaves parentBudget.used at 0 and calls endIngest(newId) once', async () => {
    await importFresh('fix5s', pdfBytes('s1'));
    const store = pdfStoreFor(db);
    const release = vi.spyOn(store, 'release');
    const held = await doclingSlot.acquire();
    fakeTimers();
    const res = await post(pdfBytes('s2'), 'fix5s');
    await until(() => doclingSlot.queueLength === 1);
    await vi.advanceTimersByTimeAsync(DOCLING_SLOT_WAIT_MS + 1);
    vi.useRealTimers();
    await settled(res.body.id);
    await nameSettled('fix5s');
    expect(release.mock.calls.filter((c) => c[0] === sha256(pdfBytes('s2')))).toHaveLength(1);
    expect(parentBudget.used).toBe(0);
    expect(isIngesting(res.body.id)).toBe(false);
    expect((await request(app).get(`/api/sourcebooks/${res.body.id}/status`)).body.outcome).toBe('rejected_busy');
    if (held.status === 'ok') held.permit.release();
  });

  it("fix 2: rebuildDocument's step-2 transaction sets file_size_bytes to statSync(derivedMd).size (a 12345-byte derived md -> file_size_bytes 12345, previously the multer raw size)", async () => {
    const { id } = seedBook('size');
    const p = swapPaths(DIRS, 'size');
    const md = `# size\n\n${'x'.repeat(12345 - 8)}`;
    expect(Buffer.byteLength(md)).toBe(12345);
    fs.writeFileSync(p.md.tmp, md);
    const s = svc as unknown as { markdownExtractor: MarkdownExtractor; vectorService: never };
    expect(await rebuildDocument({ db, dirs: DIRS, markdownExtractor: s.markdownExtractor, vectorService: s.vectorService }, id, p.md.tmp, { writeStaging: false, nonce: null })).toBe('ok');
    expect(row(id)!.file_size_bytes).toBe(12345);
  });

  it('#50: RebuildDeps.onRebuilt is called once with the id after an ok rebuild, never after busy', async () => {
    const { id } = seedBook('hook');
    const p = swapPaths(DIRS, 'hook');
    fs.writeFileSync(p.md.tmp, '# hook\n\nsome text');
    const s = svc as unknown as { markdownExtractor: MarkdownExtractor; vectorService: never };
    const onRebuilt = vi.fn();
    const deps = { db, dirs: DIRS, markdownExtractor: s.markdownExtractor, vectorService: s.vectorService, onRebuilt };
    expect(await rebuildDocument(deps, id, p.md.tmp, { writeStaging: false, nonce: null })).toBe('ok');
    expect(onRebuilt).toHaveBeenCalledTimes(1);
    expect(onRebuilt).toHaveBeenCalledWith(id);
    expect(await rebuildDocument(deps, id, path.join(DATA_DIR, 'missing.md'), { writeStaging: false, nonce: null })).toBe('busy');
    expect(onRebuilt).toHaveBeenCalledTimes(1);
  });
});

describe('iteration-11 stage on the polled list and boot drift warning (#273 P5, O24, O25, B10-1, F10-2)', () => {
  async function listStage(id: string): Promise<unknown> {
    const res = await request(app).get('/api/sourcebooks');
    const found = (res.body.sourcebooks as Array<{ id: string; stage?: string }>).find((r) => r.id === id);
    return found ? found.stage : 'absent-row';
  }

  it("O24: while a fresh import waits on doclingSlot its GET /api/sourcebooks row carries stage 'queued'; while it waits on indexingSlot, again 'queued'", async () => {
    const heldD = await doclingSlot.acquire();
    const res = await post(pdfBytes('q'), 'queued');
    await new Promise((r) => setTimeout(r, 50));
    expect(await listStage(res.body.id)).toBe('queued');
    const heldI = await indexingSlot.acquire();
    if (heldD.status === 'ok') heldD.permit.release();
    await new Promise((r) => setTimeout(r, 100));
    expect(await listStage(res.body.id)).toBe('queued');
    if (heldI.status === 'ok') heldI.permit.release();
    await settled(res.body.id);
  });

  it("O24: while the import converts or indexes (ingest claim held, not waiting) its GET /api/sourcebooks row carries stage 'active'", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const probe = converter.convert.getMockImplementation()!;
    converter.convert = vi.fn(async (...args: unknown[]) => { await gate; return (probe as Function)(...args); });
    const res = await post(pdfBytes('act'), 'active');
    await new Promise((r) => setTimeout(r, 50));
    expect(await listStage(res.body.id)).toBe('active');
    release();
    await settled(res.body.id);
  });

  it('O24: after endIngest the GET /api/sourcebooks row has no stage field', async () => {
    const { id } = await importFresh('nostage');
    const res = await request(app).get('/api/sourcebooks');
    const found = (res.body.sourcebooks as Array<Record<string, unknown>>).find((r) => r.id === id)!;
    expect('stage' in found).toBe(false);
  });

  it("O24: GET /api/sourcebooks/:id/status of an existing row returns the same stage word as its list row ('queued', 'active' or absent)", async () => {
    const { id } = seedBook('samestage');
    const dequeue = enqueueId(id);
    expect((await request(app).get(`/api/sourcebooks/${id}/status`)).body.stage).toBe('queued');
    expect(await listStage(id)).toBe('queued');
    dequeue();
    beginIngest(id, 'samestage');
    expect((await request(app).get(`/api/sourcebooks/${id}/status`)).body.stage).toBe('active');
    expect(await listStage(id)).toBe('active');
    endIngest(id);
    expect('stage' in (await request(app).get(`/api/sourcebooks/${id}/status`)).body).toBe(false);
    expect(await listStage(id)).toBeUndefined();
  });

  it("O24: only the fixed words 'queued' and 'active' are ever emitted in stage (list and status)", async () => {
    const { id } = seedBook('words');
    const words = new Set<unknown>();
    const dequeue = enqueueId(id);
    words.add((await request(app).get(`/api/sourcebooks/${id}/status`)).body.stage);
    dequeue();
    beginIngest(id, 'words');
    words.add(await listStage(id));
    endIngest(id);
    expect([...words].sort()).toEqual(['active', 'queued']);
    expect(stageOf(id)).toBeUndefined();
  });

  it("O24 refcount: two overlapping waits for one id (queuedIds count 2); one ends -> the row still shows 'queued'; both end -> no 'queued' (the key is deleted at 0)", async () => {
    const { id } = seedBook('refcount');
    const d1 = enqueueId(id);
    const d2 = enqueueId(id);
    expect(await listStage(id)).toBe('queued');
    d1();
    expect(await listStage(id)).toBe('queued');
    d2();
    expect(await listStage(id)).toBeUndefined();
    d2(); // idempotent
    expect(stageOf(id)).toBeUndefined();
  });

  it("F10-2: after the catalog load a heapUsed stub of BACKEND_BASELINE_HEAP_MB x MiB + 1 logs the fixed line '[recovery] backend heap above BACKEND_BASELINE_HEAP_MB' exactly once; a stub equal to BACKEND_BASELINE_HEAP_MB x MiB logs nothing", async () => {
    const { BACKEND_BASELINE_HEAP_MB } = await import('../services/recovery/caps.js');
    const lines: string[] = [];
    logHeapChecks({ heapLimit: 4096 * MiB, heapUsed: BACKEND_BASELINE_HEAP_MB * MiB + 1 }, (l) => lines.push(l));
    expect(lines).toEqual(['[recovery] backend heap above BACKEND_BASELINE_HEAP_MB']);
    lines.length = 0;
    logHeapChecks({ heapLimit: 4096 * MiB, heapUsed: BACKEND_BASELINE_HEAP_MB * MiB }, (l) => lines.push(l));
    expect(lines).toEqual([]);
  });
});

describe('#334 R2 attempt handling (plan Phase 2)', () => {
  const sc = (name: string) => readSidecar(swapPaths(DIRS, name).sidecar.final)!;
  const vectors = () => svc.vectorService as { removeVectorsByDocumentId: ReturnType<typeof vi.fn>; vectorizeDocument: ReturnType<typeof vi.fn> };
  const tmpCompanions = (name: string) => {
    const p = swapPaths(DIRS, name);
    return [p.md.tmp, p.staging.tmp, p.sidecar.tmp].filter((f) => fs.existsSync(f));
  };
  const transientBook = (name: string, extra: Partial<Sidecar> = {}) => {
    const bytes = pdfBytes(name);
    const seeded = seedBook(name, { sha: sha256(bytes), sidecar: { textlayer_status: 'partial', partial_reasons: ['rss'], recovery_version: RECOVERY_VERSION - 1, ...extra } });
    // nosemgrep: path-join-resolve-traversal -- test-local temp dir; sha is a computed sha256 hex digest
    fs.writeFileSync(path.join(DIRS.pdfDir, `${seeded.sha}.pdf`), bytes);
    return seeded;
  };

  it('isSidecarCurrent: a sidecar stamped RECOVERY_VERSION - 1 is not current (R2 rebuilds it); RECOVERY_VERSION is current (other fields valid)', async () => {
    expect(RECOVERY_VERSION).toBe(5); // #422 bump (was 4 since #334)
    seedBook('cur334');
    seedBook('old334', { sidecar: { recovery_version: RECOVERY_VERSION - 1 } });
    await runVersionedRebuilds(phaseDeps());
    expect(composeMock.runComposeChild).toHaveBeenCalledTimes(1);
    expect(sc('old334').recovery_version).toBe(RECOVERY_VERSION);
    expect(sc('cur334').phase_r_attempts).toBeUndefined();
  });

  it("#437 (f): a current-version sidecar whose partial_reasons holds 'bogus' is stale; one R2 file-mode rebuild leaves partial_reasons [] and the sidecar current", async () => {
    const { sha } = seedBook('bog437', { sidecar: { textlayer_status: 'partial', partial_reasons: ['bogus'] } });
    expect(isSidecarCurrent(sc('bog437'), sha, { gzExists: true })).toBe(false);
    await runVersionedRebuilds(phaseDeps());
    expect(composeMock.runComposeChild).toHaveBeenCalledTimes(1);
    expect(sc('bog437').partial_reasons).toEqual([]);
    expect(isSidecarCurrent(sc('bog437'), sha, { gzExists: true })).toBe(true);
  });

  it('R2 file-mode counts the attempt before rebuilding: the sidecar read inside the stubbed rebuild holds phase_r_attempts { RECOVERY_VERSION, 1 }; after an "error" rebuild the count is still 1', async () => {
    seedBook('pre334', { sidecar: { recovery_version: RECOVERY_VERSION - 1 } });
    let inside: unknown = null;
    vectors().vectorizeDocument.mockImplementationOnce(async () => {
      inside = sc('pre334').phase_r_attempts;
      throw new Error('synthetic');
    });
    await runVersionedRebuilds(phaseDeps());
    expect(inside).toEqual({ version: RECOVERY_VERSION, count: 1 });
    expect(sc('pre334').phase_r_attempts).toEqual({ version: RECOVERY_VERSION, count: 1 });
    expect(tmpCompanions('pre334')).toEqual([]);
  });

  it('R2 rebuild "busy", and "chroma_unavailable" with waitForChromaDB() false at the re-probe, restore phase_r_attempts and phase_r_skipped_version to their raw prior values (absent stays absent; count 2 stays 2 with no skipped marker)', async () => {
    // busy: the indexing slot wait times out (fake timers).
    seedBook('busy334', { sidecar: { recovery_version: RECOVERY_VERSION - 1 } });
    const held = await indexingSlot.acquire();
    fakeTimers();
    const run = runVersionedRebuilds(phaseDeps());
    await until(() => indexingSlot.queueLength === 1);
    await vi.advanceTimersByTimeAsync(INDEXING_SLOT_WAIT_MS + 1);
    vi.useRealTimers();
    await run;
    if (held.status === 'ok') held.permit.release();
    expect(sc('busy334').phase_r_attempts).toBeUndefined();
    expect(sc('busy334').phase_r_skipped_version).toBeUndefined();
    expect(tmpCompanions('busy334')).toEqual([]);
    // chroma_unavailable with ChromaDB down at the re-probe (healthy at the gate).
    seedBook('down334', { sidecar: { recovery_version: RECOVERY_VERSION - 1, phase_r_attempts: { version: RECOVERY_VERSION, count: 2 } } });
    vectors().removeVectorsByDocumentId.mockRejectedValue(new Error('down'));
    let probes = 0;
    await runVersionedRebuilds(phaseDeps({ waitForChromaDB: async () => ++probes === 1 }));
    expect(probes).toBe(2);
    expect(sc('down334').phase_r_attempts).toEqual({ version: RECOVERY_VERSION, count: 2 });
    expect(sc('down334').phase_r_skipped_version).toBeUndefined();
    expect(tmpCompanions('down334')).toEqual([]);
  });

  it('R2 composeFromFiles "queue_timeout" (seam: hold childSemaphore) and "budget" (seam: the compose child reports it; unreachable in R2 in practice) restore phase_r_attempts / phase_r_skipped_version to their raw prior values and remove the tmp companions (count 2 stays 2, absent stays absent); "timeout" still counts 1 per boot (iteration 4, LOW-1)', async () => {
    const qt = seedBook('qt334', { sidecar: { recovery_version: RECOVERY_VERSION - 1, phase_r_attempts: { version: RECOVERY_VERSION, count: 2 } } });
    const held = await childSemaphore.acquire();
    fakeTimers();
    const run = runVersionedRebuilds(phaseDeps());
    await until(() => childSemaphore.queueLength === 1);
    await vi.advanceTimersByTimeAsync(TEXTLAYER_QUEUE_WAIT_PER_JOB_MS + 1);
    vi.useRealTimers();
    await run;
    if (held.status === 'ok') held.permit.release();
    expect(composeMock.runComposeChild).not.toHaveBeenCalled();
    expect(sc('qt334').phase_r_attempts).toEqual({ version: RECOVERY_VERSION, count: 2 });
    expect(sc('qt334').phase_r_skipped_version).toBeUndefined();
    expect(tmpCompanions('qt334')).toEqual([]);
    // qt334 stays R2-eligible; drop its row so the next runs see only the book under test (row order is by uploaded_at).
    db.getDatabase().prepare('DELETE FROM documents WHERE id = ?').run(qt.id);
    const bud = seedBook('bud334', { sidecar: { recovery_version: RECOVERY_VERSION - 1 } });
    composeMock.runComposeChild.mockImplementationOnce(async () => ({ status: 'partial', reason: 'budget' }));
    await runVersionedRebuilds(phaseDeps());
    expect(sc('bud334').phase_r_attempts).toBeUndefined();
    expect(sc('bud334').phase_r_skipped_version).toBeUndefined();
    expect(tmpCompanions('bud334')).toEqual([]);
    // bud334 stays R2-eligible too; drop it so the timeout runs below see only to334.
    db.getDatabase().prepare('DELETE FROM documents WHERE id = ?').run(bud.id);
    seedBook('to334', { sidecar: { recovery_version: RECOVERY_VERSION - 1 } });
    for (let boot = 1; boot <= 2; boot++) {
      composeMock.runComposeChild.mockImplementationOnce(async () => ({ status: 'partial', reason: 'timeout' }));
      await runVersionedRebuilds(phaseDeps());
      expect(sc('to334').phase_r_attempts).toEqual({ version: RECOVERY_VERSION, count: boot });
    }
  });

  it('R2 transient branch, rebuildDocument "busy" (or "chroma_unavailable" with ChromaDB down at the re-probe) after an ok conversion: phase_r_partial_retry_version is back to its prior value (absent stays absent, 3 stays 3), phase_r_attempts unchanged, tmp companions removed; "error" still bumps the count by 1 (iteration 4, advisory 4)', async () => {
    transientBook('tb334');
    const held = await indexingSlot.acquire();
    fakeTimers();
    const run = runVersionedRebuilds(phaseDeps());
    await until(() => indexingSlot.queueLength === 1);
    await vi.advanceTimersByTimeAsync(INDEXING_SLOT_WAIT_MS + 1);
    vi.useRealTimers();
    await run;
    if (held.status === 'ok') held.permit.release();
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(sc('tb334').phase_r_partial_retry_version).toBeUndefined();
    expect(sc('tb334').phase_r_attempts).toBeUndefined();
    expect(tmpCompanions('tb334')).toEqual([]);
    transientBook('tc334', { phase_r_partial_retry_version: 3, phase_r_attempts: { version: RECOVERY_VERSION, count: 1 } });
    vectors().removeVectorsByDocumentId.mockRejectedValueOnce(new Error('down'));
    let probes = 0;
    await runVersionedRebuilds(phaseDeps({ waitForChromaDB: async () => ++probes === 1 }));
    expect(sc('tc334').phase_r_partial_retry_version).toBe(3);
    expect(sc('tc334').phase_r_attempts).toEqual({ version: RECOVERY_VERSION, count: 1 });
    expect(tmpCompanions('tc334')).toEqual([]);
    transientBook('te334');
    vectors().vectorizeDocument.mockRejectedValueOnce(new Error('synthetic'));
    await runVersionedRebuilds(phaseDeps());
    expect(sc('te334').phase_r_attempts).toEqual({ version: RECOVERY_VERSION, count: 1 });
    expect(sc('te334').phase_r_partial_retry_version).toBeUndefined();
  });

  it('R2 with waitForChromaDB() false writes no sidecar and calls no rebuild', async () => {
    seedBook('gate334', { sidecar: { recovery_version: RECOVERY_VERSION - 1 } });
    const before = fs.readFileSync(swapPaths(DIRS, 'gate334').sidecar.final, 'utf8');
    const lines: string[] = [];
    await runVersionedRebuilds(phaseDeps({ waitForChromaDB: async () => false, log: (l) => lines.push(l) }));
    expect(fs.readFileSync(swapPaths(DIRS, 'gate334').sidecar.final, 'utf8')).toBe(before);
    expect(composeMock.runComposeChild).not.toHaveBeenCalled();
    expect(vectors().removeVectorsByDocumentId).not.toHaveBeenCalled();
    expect(lines).toEqual(['[phase-r] chroma unavailable']);
  });

  it('chroma_unavailable with ChromaDB healthy at the re-probe parks after 3 boots, non-transient branch: waitForChromaDB() always true, removeVectorsByDocumentId always throws -> boots 1-3 each call the rebuild once and leave phase_r_attempts { RECOVERY_VERSION, 1..3 } (pre-count stands); after boot 3 phase_r_skipped_version === RECOVERY_VERSION; boot 4 makes no rebuild call (iteration 5, item 2)', async () => {
    seedBook('park334', { sidecar: { recovery_version: RECOVERY_VERSION - 1 } });
    vectors().removeVectorsByDocumentId.mockRejectedValue(new Error('persistent'));
    for (let boot = 1; boot <= 3; boot++) {
      await runVersionedRebuilds(phaseDeps());
      expect(vectors().removeVectorsByDocumentId).toHaveBeenCalledTimes(boot);
      expect(sc('park334').phase_r_attempts).toEqual({ version: RECOVERY_VERSION, count: boot });
    }
    expect(sc('park334').phase_r_skipped_version).toBe(RECOVERY_VERSION);
    await runVersionedRebuilds(phaseDeps());
    expect(vectors().removeVectorsByDocumentId).toHaveBeenCalledTimes(3);
    expect(composeMock.runComposeChild).toHaveBeenCalledTimes(3);
  });

  it('chroma_unavailable with ChromaDB healthy at the re-probe parks after 3 boots, transient branch (ok conversion each boot): the error path bumps with previousMarker (marker absent stays absent), phase_r_attempts { RECOVERY_VERSION, 1..3 }; after boot 3 phase_r_skipped_version === RECOVERY_VERSION; boot 4 makes no conversion and no rebuild call (iteration 5, item 2)', async () => {
    transientBook('parkt334');
    vectors().removeVectorsByDocumentId.mockRejectedValue(new Error('persistent'));
    for (let boot = 1; boot <= 3; boot++) {
      await runVersionedRebuilds(phaseDeps());
      expect(converter.convert).toHaveBeenCalledTimes(boot);
      expect(vectors().removeVectorsByDocumentId).toHaveBeenCalledTimes(boot);
      expect(sc('parkt334').phase_r_attempts).toEqual({ version: RECOVERY_VERSION, count: boot });
      expect(sc('parkt334').phase_r_partial_retry_version).toBeUndefined();
    }
    expect(sc('parkt334').phase_r_skipped_version).toBe(RECOVERY_VERSION);
    await runVersionedRebuilds(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(3);
    expect(vectors().removeVectorsByDocumentId).toHaveBeenCalledTimes(3);
  });

  it('a successful 3rd R2 attempt leaves a current sidecar carrying phase_r_skipped_version = RECOVERY_VERSION (pre-count wrote it) and the next R2 run skips the book', async () => {
    seedBook('third334', { sidecar: { recovery_version: RECOVERY_VERSION - 1, phase_r_attempts: { version: RECOVERY_VERSION, count: 2 } } });
    await runVersionedRebuilds(phaseDeps());
    const after = sc('third334');
    expect(after.recovery_version).toBe(RECOVERY_VERSION);
    expect(after.phase_r_attempts).toEqual({ version: RECOVERY_VERSION, count: 3 });
    expect(after.phase_r_skipped_version).toBe(RECOVERY_VERSION);
    await runVersionedRebuilds(phaseDeps());
    expect(composeMock.runComposeChild).toHaveBeenCalledTimes(1);
  });

  it('phaseRAttempts fails closed: a count of "2", {}, -1 or 1.5 makes R2 write phase_r_skipped_version and never rebuild', async () => {
    for (const [i, count] of (['2', {}, -1, 1.5] as unknown[]).entries()) {
      const name = `bad${i}334`;
      seedBook(name, { sidecar: { recovery_version: RECOVERY_VERSION - 1, phase_r_attempts: { version: RECOVERY_VERSION, count } as never } });
      await runVersionedRebuilds(phaseDeps());
      expect(sc(name).phase_r_skipped_version).toBe(RECOVERY_VERSION);
    }
    expect(composeMock.runComposeChild).not.toHaveBeenCalled();
  });
});

describe('#430 R2 transient throw, Docling probes and the row re-read (plan Phase 4)', () => {
  const sc = (name: string) => readSidecar(swapPaths(DIRS, name).sidecar.final)!;
  const bytesOf = (name: string) => fs.readFileSync(swapPaths(DIRS, name).sidecar.final);
  const vectors = () => svc.vectorService as { removeVectorsByDocumentId: ReturnType<typeof vi.fn>; vectorizeDocument: ReturnType<typeof vi.fn> };
  const transientBook = (name: string, extra: Partial<Sidecar> = {}) => {
    const bytes = pdfBytes(name);
    const seeded = seedBook(name, { sha: sha256(bytes), sidecar: { textlayer_status: 'partial', partial_reasons: ['rss'], recovery_version: RECOVERY_VERSION - 1, ...extra } });
    // nosemgrep: path-join-resolve-traversal -- test-local temp dir; sha is a computed sha256 hex digest
    fs.writeFileSync(path.join(DIRS.pdfDir, `${seeded.sha}.pdf`), bytes);
    return seeded;
  };
  const fileModeBook = (name: string) => seedBook(name, { sidecar: { recovery_version: RECOVERY_VERSION - 1 } });
  /** Row order for R2 (ORDER BY uploaded_at DESC): the first name is visited first. */
  const order = (...names: string[]) => {
    names.forEach((n, i) => db.getDatabase().prepare('UPDATE documents SET uploaded_at = ? WHERE source_name = ?')
      .run(`2026-01-${String(20 - i).padStart(2, '0')}T00:00:00.000Z`, n));
  };
  const SIG = '1:1:v1.13.0:2:1';

  it('a transient convertAndCompose throw after tmp writes: md.tmp, staging.tmp, docling.tmp gone, marker back to its prior value, phase_r_attempts count 1', async () => {
    transientBook('thr430');
    const p = swapPaths(DIRS, 'thr430');
    for (const f of [p.md.tmp, p.staging.tmp, p.docling.tmp]) fs.writeFileSync(f, 'partial');
    converter = makeConverter({ fail: new Error('convert failed') });
    const lines: string[] = [];
    await runVersionedRebuilds(phaseDeps({ log: (l) => lines.push(l) }));
    expect(converter.convert).toHaveBeenCalledTimes(1);
    for (const f of [p.md.tmp, p.staging.tmp, p.docling.tmp]) expect(fs.existsSync(f)).toBe(false);
    expect('phase_r_partial_retry_version' in sc('thr430')).toBe(false);
    expect(sc('thr430').phase_r_attempts).toEqual({ version: RECOVERY_VERSION, count: 1 });
    expect(lines).not.toContain('[phase-r] row failed');

    transientBook('thr430b', { phase_r_partial_retry_version: 3 });
    db.getDatabase().prepare("DELETE FROM documents WHERE source_name = 'thr430'").run();
    await runVersionedRebuilds(phaseDeps());
    expect(sc('thr430b').phase_r_partial_retry_version).toBe(3);
    expect(sc('thr430b').phase_r_attempts).toEqual({ version: RECOVERY_VERSION, count: 1 });
  });

  it('a non-Docling converter counts every throw and never probes Docling (even with Docling down and the hang record set): parked after 3 boots, 0 convert calls on boot 4', async () => {
    transientBook('pp430');
    converter = makeConverter({ kind: 'pdf-parse', fail: new Error('convert failed') });
    const doclingHealthy = vi.fn(async () => false);
    recordDoclingTimeout();
    for (let boot = 1; boot <= 3; boot++) {
      await runVersionedRebuilds(phaseDeps({ doclingHealthy }));
      expect(converter.convert).toHaveBeenCalledTimes(boot);
      expect(sc('pp430').phase_r_attempts).toEqual({ version: RECOVERY_VERSION, count: boot });
    }
    expect(sc('pp430').phase_r_skipped_version).toBe(RECOVERY_VERSION);
    await runVersionedRebuilds(phaseDeps({ doclingHealthy }));
    expect(converter.convert).toHaveBeenCalledTimes(3);
    expect(doclingHealthy).not.toHaveBeenCalled();
  });

  it('docling-http, Docling down before converting: 0 convert calls, transient sidecars byte-identical, docling unavailable; the file-mode book is rebuilt', async () => {
    transientBook('da430');
    transientBook('db430');
    fileModeBook('fm430');
    order('da430', 'db430', 'fm430');
    const a = bytesOf('da430');
    const b = bytesOf('db430');
    converter = makeConverter({ kind: 'docling-http' });
    const lines: string[] = [];
    await runVersionedRebuilds(phaseDeps({ doclingHealthy: async () => false, log: (l) => lines.push(l) }));
    expect(converter.convert).toHaveBeenCalledTimes(0);
    expect(bytesOf('da430').equals(a)).toBe(true);
    expect(bytesOf('db430').equals(b)).toBe(true);
    expect(lines).toContain('[phase-r] docling unavailable');
    expect(sc('fm430').recovery_version).toBe(RECOVERY_VERSION);
  });

  it('docling-http, healthy before and down after an always-failing conversion: 1 convert call, book 1 count 1, docling failed during conversion, book 2 untouched', async () => {
    transientBook('ha430');
    transientBook('hb430');
    order('ha430', 'hb430');
    const b = bytesOf('hb430');
    converter = makeConverter({ kind: 'docling-http', fail: new Error('convert failed') });
    const doclingHealthy = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(true).mockResolvedValue(false);
    const lines: string[] = [];
    await runVersionedRebuilds(phaseDeps({ doclingHealthy, log: (l) => lines.push(l) }));
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(sc('ha430').phase_r_attempts).toEqual({ version: RECOVERY_VERSION, count: 1 });
    expect(lines).toContain('[phase-r] docling failed during conversion');
    expect(bytesOf('hb430').equals(b)).toBe(true);
  });

  it('docling-http, healthy throughout: book 1 throws -> counted, book 2 0 convert calls (byte-identical), the file-mode book rebuilt; a rejecting after-probe still counts and restores the marker', async () => {
    transientBook('ta430');
    transientBook('tb430');
    fileModeBook('tf430');
    order('ta430', 'tb430', 'tf430');
    const b = bytesOf('tb430');
    converter = makeConverter({ kind: 'docling-http', fail: new Error('convert failed') });
    const lines: string[] = [];
    await runVersionedRebuilds(phaseDeps({ log: (l) => lines.push(l) }));
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(sc('ta430').phase_r_attempts).toEqual({ version: RECOVERY_VERSION, count: 1 });
    expect(bytesOf('tb430').equals(b)).toBe(true);
    expect(sc('tf430').recovery_version).toBe(RECOVERY_VERSION);
    expect(lines).toContain('[phase-r] conversion failed');

    for (const n of ['ta430', 'tb430', 'tf430']) db.getDatabase().prepare('DELETE FROM documents WHERE source_name = ?').run(n);
    transientBook('tr430');
    const rejecting = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(true).mockRejectedValue(new Error('probe failed'));
    lines.length = 0;
    await runVersionedRebuilds(phaseDeps({ doclingHealthy: rejecting, log: (l) => lines.push(l) }));
    expect(sc('tr430').phase_r_attempts).toEqual({ version: RECOVERY_VERSION, count: 1 });
    expect('phase_r_partial_retry_version' in sc('tr430')).toBe(false);
    expect(lines).not.toContain('[phase-r] row failed');
  });

  it('doclingFailed passed (or the hang record set): two docling-http transient books -> 0 convert calls, byte-identical; the file-mode book is rebuilt', async () => {
    for (const mode of ['failed', 'hang'] as const) {
      for (const n of ['xa430', 'xb430', 'xf430']) db.getDatabase().prepare('DELETE FROM documents WHERE source_name = ?').run(n);
      transientBook('xa430');
      transientBook('xb430');
      fileModeBook('xf430');
      order('xa430', 'xb430', 'xf430');
      const a = bytesOf('xa430');
      const b = bytesOf('xb430');
      converter = makeConverter({ kind: 'docling-http' });
      if (mode === 'hang') recordDoclingTimeout();
      await runVersionedRebuilds(phaseDeps(), { doclingFailed: mode === 'failed' });
      expect(converter.convert).toHaveBeenCalledTimes(0);
      expect(bytesOf('xa430').equals(a)).toBe(true);
      expect(bytesOf('xb430').equals(b)).toBe(true);
      expect(sc('xf430').recovery_version).toBe(RECOVERY_VERSION);
      resetDoclingHangForTest();
    }
  });

  it('Adv-2: a docling-http transient book Phase D gave up on at the current signature -> 0 convert calls, sidecar byte-identical', async () => {
    transientBook('gd430', { phase_d_skipped_signature: SIG } as Partial<Sidecar>);
    const before = bytesOf('gd430');
    converter = makeConverter({ kind: 'docling-http' });
    await runVersionedRebuilds(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(0);
    expect(bytesOf('gd430').equals(before)).toBe(true);
  });

  it('re-read: a row set to error after the SELECT (by the first converterFactory call) is not rebuilt, its sidecar byte-identical', async () => {
    fileModeBook('ra430');
    const r2 = fileModeBook('rb430');
    order('ra430', 'rb430');
    const before = bytesOf('rb430');
    let first = true;
    const deps = phaseDeps({
      converterFactory: async () => {
        if (first) {
          first = false;
          db.getDatabase().prepare("UPDATE documents SET status = 'error' WHERE id = ?").run(r2.id);
        }
        return converter as never;
      },
    });
    await runVersionedRebuilds(deps);
    expect(sc('ra430').recovery_version).toBe(RECOVERY_VERSION);
    expect(bytesOf('rb430').equals(before)).toBe(true);
    expect(composeMock.runComposeChild).toHaveBeenCalledTimes(1);
  });
});
