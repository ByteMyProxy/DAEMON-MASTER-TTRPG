// #333 Phase 1 (plan .omc/02_plans/resolved/issue-333.md, Phase 1): conversion stamps and the predicates.
// Expected values come from the plan, not the code: literals only ('1:1:v1.13.0:2:1', 'v1.13.0', 1), never recomputed
// from the constants under test.
//
// Harness (as sourcebooks.recovery.test.ts): a real SQLite database (per-file DATA_DIR), the real MarkdownExtractor
// and editionSwap, mocked vector / chroma / search / extraction services, a mock converter through
// `pipelineHooks.converterFactory`, and vi.mock of the two child runners (`runTextLayer`, `runComposeChild`).
// No Docling, mupdf or LLM call is made: the DoclingHttpConverter tests stub `fetch` and qpdf (`child_process`).
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { gzipSync } from 'zlib';
import { createHash } from 'crypto';
import { spawnSync } from 'child_process';

vi.hoisted(() => {
  process.env.UPLOAD_TEMP_DIR = `${process.env.DATA_DIR}/temp-uploads`;
  process.env.ADMIN_TOKEN = '';
  process.env.RATE_LIMIT_IMPORT_MAX = '100000';
});

const textLayerMock = vi.hoisted(() => ({ runTextLayer: vi.fn() }));
const composeMock = vi.hoisted(() => ({ runComposeChild: vi.fn() }));

vi.mock('../pdf/textlayer/runTextLayer.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../pdf/textlayer/runTextLayer.js')>();
  return { ...actual, runTextLayer: textLayerMock.runTextLayer };
});
vi.mock('./compose.child.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./compose.child.js')>();
  return { ...actual, runComposeChild: composeMock.runComposeChild };
});

import sourcebookRoutes from '../../routes/sourcebooks.js';
import { DatabaseService } from '../database/sqlite.js';
import { MarkdownExtractor, markdownFileHash } from '../markdown/MarkdownExtractor.js';
import { DIRS, pdfStoreFor, pipelineHooks, runStalePath } from '../sourcebooks/importPipeline.js';
import { swapPaths } from '../sourcebooks/editionSwap.js';
import { _resetImportOutcomes } from '../sourcebooks/importOutcomes.js';
import { _resetQueuedIds } from '../sourcebooks/queuedIds.js';
import { carryPhaseRFields } from '../sourcebooks/sidecar.js';
import { composeFromFiles, convertAndCompose, unlinkTmpCompanions, type ConversionDeps } from '../sourcebooks/conversion.js';
import { regionId } from './codec.js';
import { PHASE_R_MAX_ATTEMPTS, parentBudget } from './caps.js';
import {
  conversionReusable, conversionSignature, isConversionCurrent, isSidecarCurrent, phaseDAttempts, phaseDSkipped, phaseRAttempts,
  type PictureRegion, type Sidecar,
} from './types.js';
import { DOCLING_SERVE_VERSION, RECOVERY_VERSION } from './version.js';
import { activeConverterKind, createPdfConverter } from '../pdf/index.js';
import type { PdfConverter } from '../pdf/PdfConverter.js';
import { childSemaphore, doclingSlot, indexingSlot } from '../../utils/isolatedChild.js';
import { isIngesting } from '../../utils/extractionGuard.js';

// ---------------------------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------------------------

const DATA_DIR = process.env.DATA_DIR!;
const SHA = 'a'.repeat(64);
const NONCE = 'a1b2c3d4e5f60718';
let db: DatabaseService;
let app: express.Express;
let svc: Record<string, unknown>;
const savedEnv = { PDF_CONVERTER: process.env.PDF_CONVERTER, DOCLING_URL: process.env.DOCLING_URL };

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function pdfBytes(tag: string): Buffer {
  return Buffer.from(`%PDF-1.4 synthetic ${tag}\n%%EOF`);
}

function regionFor(sha: string): PictureRegion {
  return { id: regionId(sha, 1, [10, 10, 300, 400], 0), page: 1, ordinal: 0, bbox: [100, 100, 3000, 4000], pageSize: [6120, 7920], placement: 'token', error: null };
}

function doclingMdFor(regionIdValue: string): string {
  return `# Synthetic Book\n\n## Page 1\n\nalpha beta gamma\n\n<!-- dm:pic ${regionIdValue} -->\n\n## Page 2\n\ndelta epsilon\n`;
}

type ConvertFn = (filePath: string, o: { pdfSha256?: string; nonce?: string; onChunk?: Function }) => Promise<unknown>;

const defaultConvert: ConvertFn = async (_filePath, o) => {
  const sha = o.pdfSha256!;
  const region = regionFor(sha);
  const pageSizes = [{ page: 1, width: 6120, height: 7920 }, { page: 2, width: 6120, height: 7920 }];
  if (o.onChunk) await o.onChunk(pdfBytes('chunk'), 0, [region], pageSizes);
  return { markdown: doclingMdFor(region.id), imagePageAnalysis: [], regions: [region], pageSizes, chunkMeta: [] };
};

/** A mock converter with a `kind` (the plan's shared `mockConverter(kind, convert)` helper). */
function mockConverter(kind: PdfConverter['kind'] = 'docling-http', convert: ConvertFn = defaultConvert) {
  return { kind, convert: vi.fn(convert) };
}

function defaultTextLayer() {
  textLayerMock.runTextLayer.mockImplementation(async (req: { pages: Array<{ page: number; regions: Array<{ id: string }> }> }) => ({
    status: 'ok',
    reasons: [],
    pages: req.pages.map((p) => [p.page, 6120, 7920]),
    regions: req.pages.flatMap((p) => p.regions.map((r) => ({
      id: r.id,
      hidden_counts: {},
      lines: [{ seq: 0, dir: 0, hidden: 0, bbox: [120, 120, 2000, 220], text: 'Skill 1 20', chars: null }],
    }))),
  }));
}

function blockFor(nonce: string, id: string): string {
  return `<!-- dm:block ${nonce} ${id} -->\n[Recovered table, PDF p.1, high confidence]\n\n| Skill | Cost |\n| --- | --- |\n| 1 | 20 |\n<!-- /dm:block ${nonce} -->`;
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
        regions: regions.map((r) => ({ id: r.id, page: 1, ordinal: 0, cls: 'table', confidence: 'high', outcome: 'table_high', placement: 'token', hidden_count: 0, features: { rows: 1 } })),
      };
    }
    const m = /<!-- dm:pic ([0-9a-f]{64}) -->/.exec(doclingMd);
    const md = m ? doclingMd.replace(m[0], blockFor(req.nonce as string, m[1])) : doclingMd;
    return { status: 'ok', md, suppressedContentWords: 0, sidecarCounts: { counts: { table_high: m ? 1 : 0 }, hidden_counts: {}, page_box_mismatch_pages: 0 }, regions: [] };
  });
}

function makeServices(): Record<string, unknown> {
  const markdownExtractor = new MarkdownExtractor(db, { maxFileSizeMB: 200 });
  const vectorService = {
    vectorizeDocument: vi.fn(async (...args: unknown[]) => {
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
    gameDataExtractor: { extract: vi.fn(async () => undefined) },
    gameDataService: { reloadGameData: vi.fn() },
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

async function settled(id: string, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (isIngesting(id)) {
    if (Date.now() - start > timeoutMs) throw new Error('ingest never settled');
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** A sidecar current in every recovery field, bound to `sha`, at the literal current recovery version (3). */
function baseSidecar(sha: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: 1, pdf_sha256: sha, nonce: NONCE, recovery_version: RECOVERY_VERSION, docling_format: 1, textlayer_format: 1,
    md_sha: 'x', counts: { table_high: 1 }, hidden_counts: {}, page_box_mismatch_pages: 0, textlayer_status: 'ok',
    partial_reasons: [], compose: 'ok', ...over,
  };
}

/** A seeded ready PDF row with its companions on disk (no import run). */
function seedBook(name: string, sidecar: Record<string, unknown>, sha: string): { id: string; sha: string } {
  const id = crypto.randomUUID();
  const p = swapPaths(DIRS, name);
  const region = regionFor(sha);
  const md = doclingMdFor(region.id).replace(`<!-- dm:pic ${region.id} -->`, blockFor(NONCE, region.id));
  fs.mkdirSync(DIRS.cacheDir, { recursive: true });
  fs.mkdirSync(DIRS.stagingDir, { recursive: true });
  fs.writeFileSync(p.docling.final, doclingMdFor(region.id));
  fs.writeFileSync(p.md.final, md);
  fs.writeFileSync(p.staging.final, md);
  fs.writeFileSync(p.textlayer.final, gzipSync(Buffer.from('{}')));
  fs.writeFileSync(p.sidecar.final, JSON.stringify({ ...sidecar, md_sha: markdownFileHash(md) }));
  db.getDatabase().prepare(
    `INSERT INTO documents (id, scope, source_name, filename, file_hash, file_size_bytes, uploaded_at, status, game_data_status, enabled, md_cache_path, pdf_source_hash)
     VALUES (?, 'global', ?, ?, ?, ?, ?, 'ready', 'complete', 1, ?, ?)`,
  ).run(id, name, `${name}.md`, markdownFileHash(md), Buffer.byteLength(md), new Date().toISOString(), `${name}.md`, sha);
  return { id, sha };
}

function conversionDeps(converter: unknown, log: (l: string) => void = () => undefined): ConversionDeps {
  return { db, dirs: DIRS, pdfStore: pdfStoreFor(db), converter: converter as PdfConverter, log };
}

/** Writes a synthetic upload into temp-uploads and returns its path and sha. */
function upload(tag: string): { pdfPath: string; sha: string } {
  const bytes = pdfBytes(tag);
  // nosemgrep: path-join-resolve-traversal -- test-local upload temp dir; tag is a fixed test literal
  const pdfPath = path.join(process.env.UPLOAD_TEMP_DIR!, `${tag}.pdf`);
  fs.writeFileSync(pdfPath, bytes);
  return { pdfPath, sha: sha256(bytes) };
}

async function convertOnce(name: string, converter: unknown, extra: { nonce?: string } = {}, log?: (l: string) => void) {
  const { pdfPath, sha } = upload(name);
  try {
    const out = await convertAndCompose(conversionDeps(converter, log), { id: crypto.randomUUID(), name, pdfPath, pdfSha: sha, carry: null, ...extra });
    if (out.status !== 'ok') throw new Error(`conversion ${out.status}`);
    const sidecar = JSON.parse(fs.readFileSync(out.paths.sidecar.tmp, 'utf8')) as Record<string, unknown>;
    const md = fs.readFileSync(out.paths.md.tmp, 'utf8');
    return { out, sidecar, md };
  } finally {
    pdfStoreFor(db).release(sha);
  }
}

function setEnv(env: { PDF_CONVERTER?: string; DOCLING_URL?: string }): void {
  delete process.env.PDF_CONVERTER;
  delete process.env.DOCLING_URL;
  if (env.PDF_CONVERTER !== undefined) process.env.PDF_CONVERTER = env.PDF_CONVERTER;
  if (env.DOCLING_URL !== undefined) process.env.DOCLING_URL = env.DOCLING_URL;
}

beforeAll(() => {
  db = new DatabaseService(path.join(DATA_DIR, 'conversion.sqlite'));
});

beforeEach(() => {
  for (const t of ['document_picture_regions', 'document_retrieval_checks', 'chunk_regions', 'swap_journal', 'text_chunks', 'parent_sections', 'documents']) {
    db.getDatabase().prepare(`DELETE FROM ${t}`).run();
  }
  for (const d of [DIRS.cacheDir, DIRS.stagingDir, DIRS.pdfDir, process.env.UPLOAD_TEMP_DIR!]) {
    fs.rmSync(d, { recursive: true, force: true });
    fs.mkdirSync(d, { recursive: true });
  }
  pipelineHooks.converterFactory = async () => mockConverter() as never;
  textLayerMock.runTextLayer.mockReset();
  composeMock.runComposeChild.mockReset();
  defaultTextLayer();
  defaultCompose();
  svc = makeServices();
  app = makeApp(svc);
  pdfStoreFor(db)._reset();
  parentBudget._reset();
  _resetImportOutcomes();
  _resetQueuedIds();
  indexingSlot._reset();
  doclingSlot._reset();
  childSemaphore._reset();
});

afterEach(() => {
  setEnv(savedEnv);
  vi.unstubAllGlobals();
  vi.doUnmock('child_process');
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------------------------------------------

describe('#333 P1 conversion stamps', () => {
  it('a sidecar with no stamps and docling_format 1 / textlayer_format 1 is conversion-stale since #423 (absent = CONVERSION_BASELINE, converter_version 1 < 2)', () => {
    expect(isConversionCurrent({ docling_format: 1, textlayer_format: 1 })).toBe(false);
    expect(isConversionCurrent({ docling_format: 1, textlayer_format: 1, converter_kind: 'docling-http', docling_version: 'v1.13.0', converter_version: 2, textlayer_version: 1 })).toBe(true);
  });

  it('converter_version 0, docling_version "v1.12.0", textlayer_version 2 or docling_format 0 each make the sidecar conversion-stale', () => {
    const base = { docling_format: 1, textlayer_format: 1 };
    expect(isConversionCurrent({ ...base, converter_version: 0 })).toBe(false);
    expect(isConversionCurrent({ ...base, docling_version: 'v1.12.0' })).toBe(false);
    expect(isConversionCurrent({ ...base, textlayer_version: 2 })).toBe(false);
    expect(isConversionCurrent({ ...base, docling_format: 0 })).toBe(false);
  });

  it('a known non-docling sidecar is out of scope: converter_kind "pdf-parse" or "claude-docling" with converter_version 0, docling_format 0 -> true', () => {
    expect(isConversionCurrent({ converter_kind: 'pdf-parse', converter_version: 0, docling_format: 0 })).toBe(true);
    expect(isConversionCurrent({ converter_kind: 'claude-docling', converter_version: 0, docling_format: 0 })).toBe(true);
  });

  it('an unknown converter_kind fails closed: null, "x", "unknown" or 7 (formats 1/1) -> isConversionCurrent false', () => {
    for (const kind of [null, 'x', 'unknown', 7]) {
      expect(isConversionCurrent({ converter_kind: kind, docling_format: 1, textlayer_format: 1 })).toBe(false);
    }
  });

  it("conversionReusable({ converter_version: 0, docling_format: 1, textlayer_format: 1 }, 'pdf-parse') -> true; with 'docling-http' -> false", () => {
    const sc = { converter_version: 0, docling_format: 1, textlayer_format: 1 };
    expect(conversionReusable(sc, 'pdf-parse')).toBe(true);
    expect(conversionReusable(sc, 'docling-http')).toBe(false);
  });

  it('isSidecarCurrent is the recovery predicate only: docling_format 0 + converter_version 0 -> true; recovery_version 0 -> false', () => {
    expect(isSidecarCurrent(baseSidecar(SHA, { docling_format: 0, converter_version: 0 }), SHA, { gzExists: true })).toBe(true);
    expect(isSidecarCurrent(baseSidecar(SHA, { recovery_version: 0 }), SHA, { gzExists: true })).toBe(false);
  });

  it("conversionSignature() === '1:1:v1.13.0:2:1'", () => {
    expect(conversionSignature()).toBe('1:1:v1.13.0:2:1');
  });

  it("phaseDAttempts validates the counter: { signature: '1:1:v1.13.0:2:1', count: {} | '2' | -1 } -> 3; other signature -> 0; count 1 -> 1; phaseDSkipped with a non-string -> false", () => {
    const sig = '1:1:v1.13.0:2:1';
    expect(phaseDAttempts({ phase_d_attempts: { signature: sig, count: {} } }, sig)).toBe(3);
    expect(phaseDAttempts({ phase_d_attempts: { signature: sig, count: '2' } }, sig)).toBe(3);
    expect(phaseDAttempts({ phase_d_attempts: { signature: sig, count: -1 } }, sig)).toBe(3);
    expect(phaseDAttempts({ phase_d_attempts: { signature: '0:1:v1.13.0:1:1', count: 2 } }, sig)).toBe(0);
    expect(phaseDAttempts({ phase_d_attempts: { signature: sig, count: 1 } }, sig)).toBe(1);
    expect(phaseDSkipped({ phase_d_skipped_signature: 7 }, sig)).toBe(false);
    expect(phaseDSkipped({ phase_d_skipped_signature: sig }, sig)).toBe(true);
  });

  it("convertAndCompose stamps converter_kind 'docling-http', docling_version 'v1.13.0', converter_version 2, textlayer_version 1, formats 1/1; kind 'pdf-parse' -> converter_kind 'pdf-parse' and no docling_version key; a kind-less mock -> no converter_kind key, formats 1/1, and '[conversion] converter kind missing' logged exactly once across two conversions", async () => {
    const docling = await convertOnce('stamp-docling', mockConverter('docling-http'));
    expect(docling.sidecar).toMatchObject({
      converter_kind: 'docling-http', docling_version: 'v1.13.0', converter_version: 2, textlayer_version: 1, docling_format: 1, textlayer_format: 1,
    });

    const parse = await convertOnce('stamp-parse', mockConverter('pdf-parse'));
    expect(parse.sidecar.converter_kind).toBe('pdf-parse');
    expect('docling_version' in parse.sidecar).toBe(false);
    expect(parse.sidecar.docling_format).toBe(1);
    expect(parse.sidecar.textlayer_format).toBe(1);

    // The once-only flag is module state: a fresh conversion module (the vi.mock'd child runners still apply).
    vi.resetModules();
    const fresh = await import('../sourcebooks/conversion.js');
    const lines: string[] = [];
    const log = (l: string) => { lines.push(l); };
    for (const name of ['kindless-1', 'kindless-2']) {
      const { pdfPath, sha } = upload(name);
      try {
        const out = await fresh.convertAndCompose(
          { db, dirs: DIRS, pdfStore: pdfStoreFor(db), converter: { convert: vi.fn(defaultConvert) } as unknown as PdfConverter, log },
          { id: crypto.randomUUID(), name, pdfPath, pdfSha: sha, carry: null },
        );
        expect(out.status).toBe('ok');
        if (out.status !== 'ok') return;
        const sc = JSON.parse(fs.readFileSync(out.paths.sidecar.tmp, 'utf8')) as Record<string, unknown>;
        expect('converter_kind' in sc).toBe(false);
        expect('docling_version' in sc).toBe(false);
        expect(sc.docling_format).toBe(1);
        expect(sc.textlayer_format).toBe(1);
      } finally {
        pdfStoreFor(db).release(sha);
      }
    }
    expect(lines.filter((l) => l === '[conversion] converter kind missing')).toHaveLength(1);
  });

  it("convertAndCompose with nonce 'a1b2c3d4e5f60718' writes it in the sidecar and every block line; nonce 'zz' (invalid) -> a different 16-hex nonce", async () => {
    const reused = await convertOnce('nonce-ok', mockConverter('docling-http'), { nonce: 'a1b2c3d4e5f60718' });
    expect(reused.sidecar.nonce).toBe('a1b2c3d4e5f60718');
    const blockLines = reused.md.split('\n').filter((l) => l.includes('dm:block'));
    expect(blockLines.length).toBeGreaterThan(0);
    for (const l of blockLines) expect(l).toContain('a1b2c3d4e5f60718');

    const invalid = await convertOnce('nonce-bad', mockConverter('docling-http'), { nonce: 'zz' });
    expect(invalid.sidecar.nonce).toMatch(/^[0-9a-f]{16}$/);
    expect(invalid.sidecar.nonce).not.toBe('zz');
    expect(invalid.sidecar.nonce).not.toBe('a1b2c3d4e5f60718');
    for (const l of invalid.md.split('\n').filter((x) => x.includes('dm:block'))) expect(l).toContain(invalid.sidecar.nonce as string);
  });

  it('composeFromFiles carries the previous conversion keys: previous { docling_format: 0, converter_version: 0 } -> tmp sidecar docling_format 0, converter_version 0, no docling_version / converter_kind key, recovery_version = the literal current value', async () => {
    const sha = sha256(pdfBytes('carry'));
    seedBook('carry', baseSidecar(sha, { docling_format: 0, converter_version: 0 }), sha);
    const out = await composeFromFiles(conversionDeps(mockConverter('docling-http')), { name: 'carry', expectSha: sha });
    expect(out.status).toBe('ok');
    const sc = JSON.parse(fs.readFileSync(swapPaths(DIRS, 'carry').sidecar.tmp, 'utf8')) as Record<string, unknown>;
    expect(sc.docling_format).toBe(0);
    expect(sc.converter_version).toBe(0);
    expect(sc.textlayer_format).toBe(1);
    expect('docling_version' in sc).toBe(false);
    expect('converter_kind' in sc).toBe(false);
    expect(sc.recovery_version).toBe(RECOVERY_VERSION);
  });

  it("compose pin: within the docling: service, /^\\s*image:\\s*ghcr\\.io\\/docling-project\\/docling-serve(?:-cu\\d+)?:([^@\\s#]+)/m matches exactly once and equals 'v1.13.0' and DOCLING_SERVE_VERSION", () => {
    const compose = fs.readFileSync(path.resolve(process.cwd(), 'docker-compose.yml'), 'utf8');
    const start = compose.search(/^ {2}docling:\s*$/m);
    expect(start).toBeGreaterThanOrEqual(0);
    const rest = compose.slice(start + 1);
    const next = rest.search(/^(?: {2}[^\s#]|\S)/m);
    const block = next === -1 ? compose.slice(start) : compose.slice(start, start + 1 + next);
    const matches = [...block.matchAll(/^\s*image:\s*ghcr\.io\/docling-project\/docling-serve(?:-cu\d+)?:([^@\s#]+)/gm)];
    expect(matches).toHaveLength(1);
    expect(matches[0][1]).toBe('v1.13.0');
    expect(matches[0][1]).toBe(DOCLING_SERVE_VERSION);
  });

  it("activeConverterKind() agrees with createPdfConverter() for PDF_CONVERTER=docling-http / pdf-parse / claude-docling, DOCLING_URL only, pdf-parse + DOCLING_URL, bogus + DOCLING_URL (expected: docling-http, other, other, docling-http, other, docling-http)", async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const cases: Array<[{ PDF_CONVERTER?: string; DOCLING_URL?: string }, 'docling-http' | 'other']> = [
      [{ PDF_CONVERTER: 'docling-http' }, 'docling-http'],
      [{ PDF_CONVERTER: 'pdf-parse' }, 'other'],
      [{ PDF_CONVERTER: 'claude-docling' }, 'other'],
      [{ DOCLING_URL: 'http://d:5001' }, 'docling-http'],
      [{ PDF_CONVERTER: 'pdf-parse', DOCLING_URL: 'http://d:5001' }, 'other'],
      [{ PDF_CONVERTER: 'bogus', DOCLING_URL: 'http://d:5001' }, 'docling-http'],
    ];
    for (const [env, expected] of cases) {
      setEnv(env);
      expect(activeConverterKind()).toBe(expected);
      const c = await createPdfConverter();
      expect(c.kind === 'docling-http' ? 'docling-http' : 'other').toBe(expected);
    }
  });

  it('#458: with no PDF_CONVERTER and no DOCLING_URL, a `claude` on PATH is never auto-selected or spawned: kind pdf-parse; PDF_CONVERTER=claude-docling still gives kind claude-docling', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const binDir = fs.mkdtempSync(path.join(DATA_DIR, 'fake-claude-'));
    const marker = path.join(binDir, 'spawned');
    fs.writeFileSync(path.join(binDir, 'claude'), `#!/bin/sh\ntouch '${marker}'\nexit 0\n`, { mode: 0o755 });
    const savedPath = process.env.PATH;
    try {
      process.env.PATH = `${binDir}${path.delimiter}${savedPath ?? ''}`;
      // The fake must be runnable here, or the assertions below could pass on a host where no `claude` can run.
      expect(spawnSync('claude', ['--version']).status).toBe(0);
      expect(fs.existsSync(marker)).toBe(true);
      fs.unlinkSync(marker);

      setEnv({});
      expect(activeConverterKind()).toBe('other');
      const c = await createPdfConverter();
      expect(c.kind).toBe('pdf-parse');
      expect(fs.existsSync(marker)).toBe(false);

      setEnv({ PDF_CONVERTER: 'claude-docling' });
      expect((await createPdfConverter()).kind).toBe('claude-docling');
    } finally {
      process.env.PATH = savedPath;
      fs.rmSync(binDir, { recursive: true, force: true });
    }
  });

  it('H path (tests set PDF_CONVERTER explicitly): a same-hash re-upload of a ready book whose sidecar has converter_version 0 runs a full conversion (convert 1 call) on a docling-http host; on a pdf-parse host -> cached reply, 0 convert calls', async () => {
    const bytes = pdfBytes('hpath');
    const sha = sha256(bytes);

    setEnv({ PDF_CONVERTER: 'docling-http' });
    const { id } = seedBook('hpath', baseSidecar(sha, { converter_version: 0 }), sha);
    const docling = mockConverter('docling-http');
    pipelineHooks.converterFactory = async () => docling as never;
    const res = await request(app).post('/api/sourcebooks/import').field('source_name', 'hpath').attach('file', bytes, { filename: 'book.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(202);
    expect(res.body.id).toBe(id);
    await settled(id);
    expect(docling.convert).toHaveBeenCalledTimes(1);

    // pdf-parse host: the same conversion-stale sidecar is reused (cached reply, no conversion).
    db.getDatabase().prepare('DELETE FROM documents').run();
    const p = swapPaths(DIRS, 'hpath');
    for (const f of [p.docling.final, p.md.final, p.staging.final, p.textlayer.final, p.sidecar.final]) fs.rmSync(f, { force: true });
    setEnv({ PDF_CONVERTER: 'pdf-parse' });
    const seeded = seedBook('hpath', baseSidecar(sha, { converter_version: 0 }), sha);
    const parse = mockConverter('pdf-parse');
    pipelineHooks.converterFactory = async () => parse as never;
    const cached = await request(app).post('/api/sourcebooks/import').field('source_name', 'hpath').attach('file', bytes, { filename: 'book.pdf', contentType: 'application/pdf' });
    expect(cached.status).toBe(200);
    expect(cached.body).toMatchObject({ id: seeded.id, cached: true });
    expect(parse.convert).toHaveBeenCalledTimes(0);
  });

  it('runStalePath: a sidecar with converter_version 0 -> full conversion (convert 1 call) on a docling-http host; file mode (0 convert calls) on a pdf-parse host; converterFactory called exactly 1 time in each case', async () => {
    for (const kind of ['docling-http', 'pdf-parse'] as const) {
      setEnv({ PDF_CONVERTER: kind });
      const name = kind === 'docling-http' ? 'stale-docling' : 'stale-parse';
      const { pdfPath, sha } = upload(name);
      const { id } = seedBook(name, baseSidecar(sha, { converter_version: 0 }), sha);
      const conv = mockConverter(kind);
      const factory = vi.fn(async () => conv as never);
      pipelineHooks.converterFactory = factory;
      composeMock.runComposeChild.mockClear();
      await runStalePath({ svc: svc as never, id, sourceName: name, pdfPath, pdfHash: sha });
      expect(factory).toHaveBeenCalledTimes(1);
      const fileModeCalls = composeMock.runComposeChild.mock.calls.filter((c) => (c[0] as { mode: string }).mode === 'file').length;
      if (kind === 'docling-http') {
        expect(conv.convert).toHaveBeenCalledTimes(1);
        expect(fileModeCalls).toBe(0);
      } else {
        expect(conv.convert).toHaveBeenCalledTimes(0);
        expect(fileModeCalls).toBe(1);
      }
    }
  });

  it('phase_d_attempts and phase_d_skipped_signature are carried by carryPhaseRFields like the phase_r_* fields', () => {
    const from = {
      phase_r_attempts: { version: RECOVERY_VERSION, count: 1 },
      phase_d_attempts: { signature: '1:1:v1.13.0:2:1', count: 2 },
      phase_d_skipped_signature: '1:1:v1.13.0:2:1',
    };
    const into: Record<string, unknown> = {};
    carryPhaseRFields(into, from);
    expect(into).toEqual(from);
    const cleared: Record<string, unknown> = { phase_d_attempts: { signature: 'x', count: 1 }, phase_d_skipped_signature: 'x' };
    carryPhaseRFields(cleared, null);
    expect('phase_d_attempts' in cleared).toBe(false);
    expect('phase_d_skipped_signature' in cleared).toBe(false);
  });

  // ---- DoclingHttpConverter (env set first, then vi.resetModules() + dynamic import; qpdf and fetch stubbed) ----

  const PAGE = { document: { md_content: '## Page 1\n\nx', json_content: { pictures: [], pages: { '1': { size: { width: 100, height: 200 } } } } }, status: 'success' };

  function fetchResponse(body: unknown) {
    const json = JSON.stringify(body);
    return { ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => new TextEncoder().encode(json).buffer, text: async () => json };
  }

  /** qpdf stub: `--show-npages` answers `pages`; a split writes a small file at its output path (the last arg). */
  async function loadConverter(pages: number, splits: string[] = []) {
    vi.resetModules();
    vi.doMock('child_process', () => ({
      execFile: vi.fn((_cmd: string, args: string[], cb: (err: Error | null, stdout: string, stderr: string) => void) => {
        if (args.includes('--show-npages')) return cb(null, `${pages}\n`, '');
        const out = args[args.length - 1];
        splits.push(out);
        fs.writeFileSync(out, '%PDF-chunk');
        return cb(null, '', '');
      }),
    }));
    return import('../pdf/DoclingHttpConverter.js');
  }

  it('DoclingHttpConverter path validation (fetch mocked, PDF_DIR / UPLOAD_TEMP_DIR = temp dirs): <PDF_DIR>/<64 hex>.pdf accepted; <PDF_DIR>/x.pdf, <PDF_DIR>/<64 hex>.pdf.tmp, <PDF_DIR>/sub/<64 hex>.pdf, <PDF_DIR>/../etc/<64 hex>.pdf and /etc/<64 hex>.pdf rejected (fetch not called); a temp-uploads path still accepted', async () => {
    const pdfDir = process.env.PDF_DIR!;
    const uploads = process.env.UPLOAD_TEMP_DIR!;
    const hex = 'b'.repeat(64);
    const { DoclingHttpConverter } = await loadConverter(1);
    const fetchMock = vi.fn(async () => fetchResponse(PAGE));
    vi.stubGlobal('fetch', fetchMock);

    const kept = path.join(pdfDir, `${hex}.pdf`);
    fs.writeFileSync(kept, '%PDF-kept');
    await new DoclingHttpConverter().convert(kept);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const rejected = [
      path.join(pdfDir, 'x.pdf'),
      path.join(pdfDir, `${hex}.pdf.tmp`),
      path.join(pdfDir, 'sub', `${hex}.pdf`),
      `${pdfDir}/../etc/${hex}.pdf`,
      `/etc/${hex}.pdf`,
    ];
    fs.mkdirSync(path.join(pdfDir, 'sub'), { recursive: true });
    for (const f of rejected.slice(0, 3)) fs.writeFileSync(f, '%PDF-other');
    for (const f of rejected) {
      fetchMock.mockClear();
      await expect(new DoclingHttpConverter().convert(f)).rejects.toThrow('file path outside allowed directory');
      expect(fetchMock).not.toHaveBeenCalled();
    }

    // A symlink named like a kept PDF that points outside PDF_DIR is refused (lstat, no follow).
    const outside = path.join(uploads, 'elsewhere.pdf');
    fs.writeFileSync(outside, '%PDF-elsewhere');
    const link = path.join(pdfDir, `${'d'.repeat(64)}.pdf`);
    fs.symlinkSync(outside, link);
    fetchMock.mockClear();
    await expect(new DoclingHttpConverter().convert(link)).rejects.toThrow('file path outside allowed directory');
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockClear();
    const up = path.join(uploads, 'upload.pdf');
    fs.writeFileSync(up, '%PDF-upload');
    await new DoclingHttpConverter().convert(up);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('chunk scratch (UPLOAD_TEMP_DIR / PDF_DIR set first, then vi.resetModules() + dynamic import): converting a > 50-page PDF from <PDF_DIR>/<64 hex>.pdf leaves PDF_DIR with only that file and no chunks-* dir in UPLOAD_TEMP_DIR, on success and when fetch throws mid-chunk', async () => {
    const pdfDir = process.env.PDF_DIR!;
    const uploads = process.env.UPLOAD_TEMP_DIR!;
    const hex = 'c'.repeat(64);
    const kept = path.join(pdfDir, `${hex}.pdf`);
    fs.writeFileSync(kept, '%PDF-kept-large');
    const splits: string[] = [];
    const { DoclingHttpConverter } = await loadConverter(120, splits);
    const noScratch = () => {
      expect(fs.readdirSync(pdfDir)).toEqual([`${hex}.pdf`]);
      expect(fs.readdirSync(uploads).filter((n) => n.startsWith('chunks-'))).toEqual([]);
    };

    vi.stubGlobal('fetch', vi.fn(async () => fetchResponse(PAGE)));
    await new DoclingHttpConverter().convert(kept);
    expect(splits).toHaveLength(3);
    for (const s of splits) expect(path.basename(path.dirname(s)).startsWith('chunks-') && path.dirname(path.dirname(s)) === path.resolve(uploads)).toBe(true);
    noScratch();

    splits.length = 0;
    let n = 0;
    // Chunk 2's sidecar keeps dropping the connection: all 3 attempts fail (#311 retry), with /health answering.
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).endsWith('/health')) return { ok: true, status: 200 };
      n += 1;
      if (n >= 2) throw new Error('fetch failed');
      return fetchResponse(PAGE);
    }));
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    let outcome: string | undefined;
    void new DoclingHttpConverter().convert(kept).then(() => { outcome = 'resolved'; }, (e: Error) => { outcome = e.message; });
    // Real file I/O runs between the faked retry waits: yield to the event loop, then advance the clock. Bounded by real
    // elapsed time (only setTimeout is faked), not an iteration count: under full-suite load the I/O needs more turns.
    const deadline = Date.now() + 20_000;
    while (outcome === undefined && Date.now() < deadline) {
      await new Promise(r => setImmediate(r));
      await vi.advanceTimersByTimeAsync(5_000);
    }
    vi.useRealTimers();
    expect(outcome).toBe('fetch failed');
    expect(n).toBe(4);
    expect(splits).toHaveLength(2);
    noScratch();
  }, 30_000);

  it("doclingBaseUrl(): DOCLING_URL unset -> 'http://docling:5001'; 'http://d:5001/' -> 'http://d:5001' (probe URL 'http://d:5001/health')", async () => {
    const { doclingBaseUrl } = await import('../pdf/DoclingHttpConverter.js');
    setEnv({});
    expect(doclingBaseUrl()).toBe('http://docling:5001');
    setEnv({ DOCLING_URL: 'http://d:5001/' });
    expect(doclingBaseUrl()).toBe('http://d:5001');
    expect(`${doclingBaseUrl()}/health`).toBe('http://d:5001/health');
  });
});

describe('#334 phaseRAttempts', () => {
  it('phaseRAttempts fails closed: count "2", {}, -1, 1.5 -> 3 (PHASE_R_MAX_ATTEMPTS); other version -> 0; count 1 -> 1', () => {
    const at = (a: unknown) => phaseRAttempts({ phase_r_attempts: a });
    expect(PHASE_R_MAX_ATTEMPTS).toBe(3);
    for (const count of ['2', {}, -1, 1.5, null, Number.NaN]) expect(at({ version: RECOVERY_VERSION, count })).toBe(PHASE_R_MAX_ATTEMPTS);
    expect(at({ version: RECOVERY_VERSION - 1, count: 2 })).toBe(0);
    expect(at({ version: String(RECOVERY_VERSION), count: 2 })).toBe(0);
    expect(at({ version: RECOVERY_VERSION, count: 1 })).toBe(1);
    expect(at(undefined)).toBe(0);
    expect(at([1])).toBe(0);
    expect(phaseRAttempts(null)).toBe(0);
  });
});
