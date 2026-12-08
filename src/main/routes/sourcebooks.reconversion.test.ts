// #333 Phase 2 (plan .omc/02_plans/resolved/issue-333.md, Phase 2): startup Phase D (runReconversions) and the
// R2/R3 ownership rules. Harness as sourcebooks.recovery.test.ts (per-file DATA_DIR, real SQLite, real
// MarkdownExtractor, mocked vectors, vi.mock of runTextLayer, the compose child and SelfTest); the converter is a mock
// with kind 'docling-http' unless stated; convertAndCompose / composeFromFiles are spied (real implementation by
// default). A sidecar seeded with converter_version 0 stands for a code bump. Expected values are literals (signature
// '1:1:v1.13.0:2:1', recovery version 3, nonce 'a1b2c3d4e5f60718'), never recomputed from the constants. No live
// Docling or LLM.
import { describe, it, expect, vi, beforeEach, beforeAll, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { gzipSync } from 'zlib';
import { createHash } from 'crypto';

vi.hoisted(() => {
  process.env.UPLOAD_TEMP_DIR = `${process.env.DATA_DIR}/temp-uploads`;
  process.env.ADMIN_TOKEN = '';
});

const textLayerMock = vi.hoisted(() => ({ runTextLayer: vi.fn() }));
const composeMock = vi.hoisted(() => ({ runComposeChild: vi.fn() }));
const selfTestMock = vi.hoisted(() => ({ runSelfTest: vi.fn() }));
const real = vi.hoisted(() => ({} as { convertAndCompose: (...a: unknown[]) => Promise<unknown>; composeFromFiles: (...a: unknown[]) => Promise<unknown> }));
const convSpy = vi.hoisted(() => ({ convertAndCompose: vi.fn(), composeFromFiles: vi.fn() }));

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
vi.mock('../services/sourcebooks/conversion.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/sourcebooks/conversion.js')>();
  real.convertAndCompose = actual.convertAndCompose as never;
  real.composeFromFiles = actual.composeFromFiles as never;
  return { ...actual, convertAndCompose: convSpy.convertAndCompose, composeFromFiles: convSpy.composeFromFiles };
});

import { DatabaseService } from '../services/database/sqlite.js';
import { MarkdownExtractor, markdownFileHash } from '../services/markdown/MarkdownExtractor.js';
import { DIRS, pdfStoreFor } from '../services/sourcebooks/importPipeline.js';
import { swapPaths } from '../services/sourcebooks/editionSwap.js';
import { _resetQueuedIds } from '../services/sourcebooks/queuedIds.js';
import { rebuildDocument } from '../services/sourcebooks/rebuild.js';
import {
  runForceRebuilds, runReconversions, runSelfTestsOnly, runVersionedRebuilds, type StartupDeps,
} from '../services/sourcebooks/startupRecovery.js';
import { readSidecar } from '../services/sourcebooks/sidecar.js';
import { regionId } from '../services/recovery/codec.js';
import { parentBudget } from '../services/recovery/caps.js';
import type { PictureRegion, Sidecar } from '../services/recovery/types.js';
import type { PdfConverter } from '../services/pdf/PdfConverter.js';
import { DoclingMdOverCapError } from '../services/pdf/DoclingHttpConverter.js';
import { childSemaphore, doclingSlot, indexingSlot } from '../utils/isolatedChild.js';
import { beginDelete, beginIngest, endDelete, endIngest, isIngesting } from '../utils/extractionGuard.js';
import { RECOVERY_VERSION } from '../services/recovery/version.js';
import {
  doclingHangSeen, endCarriedHang, loadDoclingHang, recordDoclingTimeout, resetDoclingHangForTest,
} from '../services/pdf/doclingHang.js';

// ---------------------------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------------------------

const DATA_DIR = process.env.DATA_DIR!;
const SIG = '1:1:v1.13.0:2:1';
const NONCE = 'a1b2c3d4e5f60718';
let db: DatabaseService;
let markdownExtractor: MarkdownExtractor;
let vectorService: {
  vectorizeDocument: ReturnType<typeof vi.fn>;
  removeVectorsByDocumentId: ReturnType<typeof vi.fn>;
  listDocumentIds: ReturnType<typeof vi.fn>;
};
let converter: { kind: PdfConverter['kind']; convert: ReturnType<typeof vi.fn> };
let extractCalls: unknown[][];

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function pdfBytes(tag: string): Buffer {
  return Buffer.from(`%PDF-1.4 synthetic ${tag}\n%%EOF`);
}

function regionFor(sha: string): PictureRegion {
  return { id: regionId(sha, 1, [10, 10, 300, 400], 0), page: 1, ordinal: 0, bbox: [100, 100, 3000, 4000], pageSize: [6120, 7920], placement: 'token', error: null };
}

function doclingMdFor(regionIdValue: string, extra = ''): string {
  return `# Synthetic Book\n\n## Page 1\n\nalpha beta gamma\n\n<!-- dm:pic ${regionIdValue} -->\n\n## Page 2\n\ndelta epsilon${extra}\n`;
}

function blockFor(nonce: string, id: string): string {
  return `<!-- dm:block ${nonce} ${id} -->\n[Recovered table, PDF p.1, high confidence]\n\n| Skill | Cost |\n| --- | --- |\n| 1 | 20 |\n| 2 | 40 |\n<!-- /dm:block ${nonce} -->`;
}

type ConvertFn = (filePath: string, o: { pdfSha256?: string; nonce?: string; onChunk?: Function }) => Promise<unknown>;

function convertWith(extra = ''): ConvertFn {
  return async (_filePath, o) => {
    const sha = o.pdfSha256!;
    const region = regionFor(sha);
    const pageSizes = [{ page: 1, width: 6120, height: 7920 }, { page: 2, width: 6120, height: 7920 }];
    if (o.onChunk) await o.onChunk(pdfBytes('chunk'), 0, [region], pageSizes);
    return { markdown: doclingMdFor(region.id, extra), imagePageAnalysis: [], regions: [region], pageSizes, chunkMeta: [] };
  };
}

/** The plan's shared helper: a mock converter with a `kind`. */
function mockConverter(kind: PdfConverter['kind'] = 'docling-http', convert: ConvertFn = convertWith()) {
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
      lines: [
        { seq: 0, dir: 0, hidden: 0, bbox: [120, 120, 2000, 220], text: 'Skill 1 20', chars: null },
        { seq: 1, dir: 0, hidden: 0, bbox: [120, 240, 2000, 340], text: 'Skill 2 40', chars: null },
      ],
    }))),
  }));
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
    const m = /<!-- dm:pic ([0-9a-f]{64}) -->/.exec(doclingMd);
    const md = m ? doclingMd.replace(m[0], blockFor(req.nonce as string, m[1])) : doclingMd;
    return { status: 'ok', md, suppressedContentWords: 0, sidecarCounts: { counts: { table_high: m ? 1 : 0 }, hidden_counts: {}, page_box_mismatch_pages: 0 }, regions: [] };
  });
}

function row(id: string): Record<string, unknown> | undefined {
  return db.getDatabase().prepare('SELECT * FROM documents WHERE id = ?').get(id) as Record<string, unknown> | undefined;
}

function sidecarOf(name: string): (Sidecar & Record<string, unknown>) {
  return readSidecar(swapPaths(DIRS, name).sidecar.final)!;
}

function sidecarBytes(name: string): Buffer {
  return fs.readFileSync(swapPaths(DIRS, name).sidecar.final);
}

/** The five `.tmp` companions of a name: none may be left behind. */
function tmpLeft(name: string): string[] {
  const p = swapPaths(DIRS, name);
  return [p.docling.tmp, p.textlayer.tmp, p.sidecar.tmp, p.md.tmp, p.staging.tmp].filter((f) => fs.existsSync(f));
}

/**
 * A seeded ready PDF row with its companions on disk; the derived md equals what the mock conversion produces with
 * the seeded nonce. `kept` (default true) writes the kept `<sha>.pdf`.
 */
function seedBook(name: string, opts: { sidecar?: Record<string, unknown>; status?: string; gameData?: string; enabled?: number; kept?: boolean } = {}): { id: string; sha: string } {
  const bytes = pdfBytes(name);
  const sha = sha256(bytes);
  const id = crypto.randomUUID();
  const p = swapPaths(DIRS, name);
  const region = regionFor(sha);
  const md = doclingMdFor(region.id).replace(`<!-- dm:pic ${region.id} -->`, blockFor(NONCE, region.id));
  fs.writeFileSync(p.docling.final, doclingMdFor(region.id));
  fs.writeFileSync(p.md.final, md);
  fs.writeFileSync(p.staging.final, md);
  fs.writeFileSync(p.textlayer.final, gzipSync(Buffer.from('{"seeded":true}')));
  const sc = {
    format: 1, pdf_sha256: sha, nonce: NONCE, recovery_version: RECOVERY_VERSION, docling_format: 1, textlayer_format: 1,
    md_sha: markdownFileHash(md), counts: { table_high: 1 }, hidden_counts: {}, page_box_mismatch_pages: 0,
    textlayer_status: 'ok', partial_reasons: [], compose: 'ok', ...(opts.sidecar ?? {}),
  };
  fs.writeFileSync(p.sidecar.final, JSON.stringify(sc));
  // nosemgrep: path-join-resolve-traversal -- test-local temp dir; sha is a computed sha256 hex digest
  if (opts.kept !== false) fs.writeFileSync(path.join(DIRS.pdfDir, `${sha}.pdf`), bytes);
  db.getDatabase().prepare(
    `INSERT INTO documents (id, scope, source_name, filename, file_hash, file_size_bytes, uploaded_at, status, game_data_status, enabled, md_cache_path, pdf_source_hash)
     VALUES (?, 'global', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, name, `${name}.md`, markdownFileHash(md), Buffer.byteLength(md), new Date().toISOString(), opts.status ?? 'ready', opts.gameData ?? 'complete', opts.enabled ?? 1, `${name}.md`, sha);
  return { id, sha };
}

const STALE = { converter_version: 0 };
/** #423: the stamps of a book converted at the current versions (an absent stamp is CONVERSION_BASELINE, stale since #423). */
const CURRENT_STAMP = { converter_kind: 'docling-http', docling_version: 'v1.13.0', converter_version: 2, textlayer_version: 1 };

function phaseDeps(over: Partial<StartupDeps> = {}, lines: string[] = []): StartupDeps {
  return {
    db, dirs: DIRS, pdfStore: pdfStoreFor(db), vectorService: vectorService as unknown as StartupDeps['vectorService'], markdownExtractor,
    waitForChromaDB: async () => true,
    doclingHealthy: async () => true,
    converterFactory: async () => converter as never,
    runSelfTest: async (id) => selfTestMock.runSelfTest({}, id),
    extract: async (id, stagingPath) => { extractCalls.push([id, stagingPath]); },
    log: (l) => lines.push(l),
    ...over,
  };
}

/** Wraps the next convertAndCompose so its region-row writer throws once (a step-2 failure after the renames). */
function regionRowsThrowOnce(): void {
  convSpy.convertAndCompose.mockImplementationOnce(async (...args: unknown[]) => {
    const r = await real.convertAndCompose(...args) as { status: string; writeRegionRows?: (id: string) => void };
    if (r.status === 'ok' && r.writeRegionRows) {
      const w = r.writeRegionRows;
      let thrown = false;
      r.writeRegionRows = (id: string) => {
        if (!thrown) { thrown = true; throw new Error('region rows failed'); }
        w(id);
      };
    }
    return r;
  });
}

beforeAll(() => {
  db = new DatabaseService(path.join(DATA_DIR, 'reconversion.sqlite'));
});

beforeEach(() => {
  for (const t of ['region_llm_answers', 'document_picture_regions', 'document_retrieval_checks', 'chunk_regions', 'swap_journal', 'text_chunks', 'parent_sections', 'documents']) {
    db.getDatabase().prepare(`DELETE FROM ${t}`).run();
  }
  for (const d of [DIRS.expansionsDir, DIRS.cacheDir, DIRS.stagingDir, DIRS.pdfDir, process.env.UPLOAD_TEMP_DIR!]) {
    fs.rmSync(d, { recursive: true, force: true });
    fs.mkdirSync(d, { recursive: true });
  }
  extractCalls = [];
  converter = mockConverter('docling-http');
  textLayerMock.runTextLayer.mockReset();
  composeMock.runComposeChild.mockReset();
  defaultTextLayer();
  defaultCompose();
  selfTestMock.runSelfTest.mockReset();
  selfTestMock.runSelfTest.mockResolvedValue({ result: 'passed', reason: null, attempt: 1, rebuilt: false });
  convSpy.convertAndCompose.mockReset();
  convSpy.convertAndCompose.mockImplementation((...a: unknown[]) => real.convertAndCompose(...a));
  convSpy.composeFromFiles.mockReset();
  convSpy.composeFromFiles.mockImplementation((...a: unknown[]) => real.composeFromFiles(...a));
  markdownExtractor = new MarkdownExtractor(db, { maxFileSizeMB: 200 });
  vectorService = {
    vectorizeDocument: vi.fn(async () => undefined),
    removeVectorsByDocumentId: vi.fn(async () => undefined),
    listDocumentIds: vi.fn(async () => ({ documentIds: [], hasMore: false })),
  };
  pdfStoreFor(db)._reset();
  parentBudget._reset();
  _resetQueuedIds();
  indexingSlot._reset();
  doclingSlot._reset();
  childSemaphore._reset();
});

// #430 (Adv-8): no Docling hang record survives a test.
const HANG_FILE = path.join(DATA_DIR, 'docling-hang.json');
afterEach(() => {
  resetDoclingHangForTest();
  fs.rmSync(HANG_FILE, { force: true });
});

// ---------------------------------------------------------------------------------------------------------------

describe('#333 P2 Phase D runReconversions', () => {
  it('a stale stamp with the kept <sha>.pdf: convert 1 call, row ready, converter_version 2, no phase_d_attempts key, onRebuilt and runSelfTest once, claimed = selfTestedIds = {id}; a second run still 1 call', async () => {
    const { id } = seedBook('stale', { sidecar: STALE });
    const onRebuilt = vi.fn();
    const lines: string[] = [];
    const d = await runReconversions(phaseDeps({ onRebuilt }, lines));
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(row(id)!.status).toBe('ready');
    const sc = sidecarOf('stale');
    expect(sc.converter_version).toBe(2);
    expect(sc.docling_version).toBe('v1.13.0');
    expect(sc.converter_kind).toBe('docling-http');
    expect('phase_d_attempts' in sc).toBe(false);
    expect(onRebuilt).toHaveBeenCalledTimes(1);
    expect(onRebuilt).toHaveBeenCalledWith(id);
    expect(selfTestMock.runSelfTest).toHaveBeenCalledTimes(1);
    expect([...d.claimed]).toEqual([id]);
    expect([...d.selfTestedIds]).toEqual([id]);
    expect(lines).toContain('[phase-d] converted');
    expect(tmpLeft('stale')).toEqual([]);
    // R3 does not self-test again a row Phase D self-tested this boot.
    await runSelfTestsOnly(phaseDeps(), { skipIds: d.selfTestedIds });
    expect(selfTestMock.runSelfTest).toHaveBeenCalledTimes(1);
    const d2 = await runReconversions(phaseDeps({ onRebuilt }));
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(d2.claimed.size).toBe(0);
  });

  it('a failed attempt write (sidecar unwritable) leaves no ingest claim and claims nothing: 0 convert calls, not ingesting, logs row failed', async () => {
    const { id } = seedBook('unwritable', { sidecar: STALE });
    const sidecarTmp = `${swapPaths(DIRS, 'unwritable').sidecar.final}.tmp`;
    fs.mkdirSync(sidecarTmp); // writeSidecarSync's tmp write now fails (EISDIR)
    try {
      const lines: string[] = [];
      const d = await runReconversions(phaseDeps({}, lines));
      expect(converter.convert).not.toHaveBeenCalled();
      expect(isIngesting(id)).toBe(false); // a DELETE or re-index of this book is not refused until restart
      expect(d.claimed.has(id)).toBe(false); // so R2 still owns it this boot
      expect(lines).toContain('[phase-d] row failed');
    } finally {
      fs.rmSync(sidecarTmp, { recursive: true, force: true });
    }
  });

  it('deploy converts nothing: a sidecar with the current stamps (formats 1/1) and a kept PDF -> 0 convert calls, sidecar byte-identical', async () => {
    seedBook('nostamp', { sidecar: CURRENT_STAMP });
    const before = sidecarBytes('nostamp');
    const d = await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(0);
    expect(sidecarBytes('nostamp').equals(before)).toBe(true);
    expect(d.claimed.size).toBe(0);
  });

  it('two stale books are converted one at a time (max in-flight converts 1) and both end converter_version 2', async () => {
    seedBook('twoa', { sidecar: STALE });
    seedBook('twob', { sidecar: STALE });
    let inFlight = 0;
    let maxInFlight = 0;
    const base = convertWith();
    converter = mockConverter('docling-http', async (f, o) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      try {
        return await base(f, o);
      } finally {
        inFlight--;
      }
    });
    await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(2);
    expect(maxInFlight).toBe(1);
    expect(sidecarOf('twoa').converter_version).toBe(2);
    expect(sidecarOf('twob').converter_version).toBe(2);
  });

  it("active converter kind 'pdf-parse' -> 0 convert calls, sidecar byte-identical, empty sets; converterFactory called exactly 1 time", async () => {
    seedBook('pp', { sidecar: STALE });
    const before = sidecarBytes('pp');
    converter = mockConverter('pdf-parse');
    const converterFactory = vi.fn(async () => converter as never);
    const d = await runReconversions(phaseDeps({ converterFactory }));
    expect(converter.convert).toHaveBeenCalledTimes(0);
    expect(sidecarBytes('pp').equals(before)).toBe(true);
    expect(d.claimed.size).toBe(0);
    expect(d.selfTestedIds.size).toBe(0);
    expect(converterFactory).toHaveBeenCalledTimes(1);
  });

  it("a sidecar with converter_kind 'claude-docling' and converter_version 0 -> 0 convert calls", async () => {
    seedBook('cd', { sidecar: { converter_kind: 'claude-docling', converter_version: 0 } });
    const before = sidecarBytes('cd');
    await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(0);
    expect(sidecarBytes('cd').equals(before)).toBe(true);
  });

  it('waitForChromaDB false -> 0 convert calls, sidecar byte-identical', async () => {
    seedBook('nochroma', { sidecar: STALE });
    const before = sidecarBytes('nochroma');
    const d = await runReconversions(phaseDeps({ waitForChromaDB: async () => false }));
    expect(converter.convert).toHaveBeenCalledTimes(0);
    expect(sidecarBytes('nochroma').equals(before)).toBe(true);
    expect(d.claimed.size).toBe(0);
  });

  it('doclingHealthy false before the loop -> 0 convert calls, sidecar byte-identical', async () => {
    seedBook('nodocling', { sidecar: STALE });
    const before = sidecarBytes('nodocling');
    const lines: string[] = [];
    const d = await runReconversions(phaseDeps({ doclingHealthy: async () => false }, lines));
    expect(converter.convert).toHaveBeenCalledTimes(0);
    expect(sidecarBytes('nodocling').equals(before)).toBe(true);
    expect(d.claimed.size).toBe(0);
    expect(lines).toContain('[phase-d] docling unavailable');
  });

  it('#430: convert throws and doclingHealthy then returns false (two stale books) -> book 1 counted (count 2), tmp removed, book 2 never converted, 3 probes, doclingFailed', async () => {
    const seeded = { signature: SIG, count: 1 };
    seedBook('outa', { sidecar: { ...STALE, phase_d_attempts: seeded } });
    seedBook('outb', { sidecar: { ...STALE, phase_d_attempts: seeded } });
    // outa is newer (ORDER BY uploaded_at DESC): it is converted first.
    db.getDatabase().prepare("UPDATE documents SET uploaded_at = '2026-01-02T00:00:00.000Z' WHERE source_name = 'outa'").run();
    db.getDatabase().prepare("UPDATE documents SET uploaded_at = '2026-01-01T00:00:00.000Z' WHERE source_name = 'outb'").run();
    const beforeB = sidecarBytes('outb');
    converter = mockConverter('docling-http', async () => { throw new Error('docling went away'); });
    const doclingHealthy = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValue(false);
    const lines: string[] = [];
    const d = await runReconversions(phaseDeps({ doclingHealthy }, lines));
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(doclingHealthy).toHaveBeenCalledTimes(3); // loop, per-book before, after the throw
    expect(d.claimed.size).toBe(1);
    expect(d.doclingFailed).toBe(true);
    expect(sidecarOf('outa').phase_d_attempts).toEqual({ signature: '1:1:v1.13.0:2:1', count: 2 });
    expect(sidecarOf('outa').phase_d_skipped_signature).toBeUndefined();
    expect(sidecarBytes('outb').equals(beforeB)).toBe(true);
    expect(tmpLeft('outa')).toEqual([]);
    expect(tmpLeft('outb')).toEqual([]);
    expect(lines).toContain('[phase-d] docling failed during conversion');
  });

  it('#430: Docling down at the per-book probe (or the probe rejects) -> 0 convert calls, attempts equal the seeded value, docling unavailable', async () => {
    for (const before of [async () => false, async () => { throw new Error('probe failed'); }]) {
      for (const n of ['downa', 'downb']) {
        db.getDatabase().prepare('DELETE FROM documents WHERE source_name = ?').run(n);
      }
      const seeded = { signature: SIG, count: 1 };
      seedBook('downa', { sidecar: { ...STALE, phase_d_attempts: seeded } });
      seedBook('downb', { sidecar: { ...STALE, phase_d_attempts: seeded } });
      const beforeB = sidecarBytes('downb');
      const doclingHealthy = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(true).mockImplementation(before as () => Promise<boolean>);
      const lines: string[] = [];
      const d = await runReconversions(phaseDeps({ doclingHealthy }, lines));
      expect(converter.convert).toHaveBeenCalledTimes(0);
      expect(sidecarOf('downa').phase_d_attempts).toEqual({ signature: '1:1:v1.13.0:2:1', count: 1 });
      expect(sidecarOf('downb').phase_d_attempts).toEqual({ signature: '1:1:v1.13.0:2:1', count: 1 });
      expect(sidecarBytes('downb').equals(beforeB)).toBe(true);
      expect(d.doclingFailed).toBe(false);
      expect(lines).toContain('[phase-d] docling unavailable');
    }
  });

  it('#430: Docling healthy throughout, book 1 throws -> counted, row failed, loop stops (book 2 0 convert calls, attempts unchanged)', async () => {
    seedBook('h1', { sidecar: STALE });
    seedBook('h2', { sidecar: STALE });
    db.getDatabase().prepare("UPDATE documents SET uploaded_at = '2026-01-02T00:00:00.000Z' WHERE source_name = 'h1'").run();
    db.getDatabase().prepare("UPDATE documents SET uploaded_at = '2026-01-01T00:00:00.000Z' WHERE source_name = 'h2'").run();
    const before2 = sidecarBytes('h2');
    converter = mockConverter('docling-http', async () => { throw new Error('bad pdf'); });
    const lines: string[] = [];
    const d = await runReconversions(phaseDeps({}, lines));
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(sidecarOf('h1').phase_d_attempts).toEqual({ signature: '1:1:v1.13.0:2:1', count: 1 });
    expect(sidecarBytes('h2').equals(before2)).toBe(true);
    expect(d.doclingFailed).toBe(true);
    expect(lines).toContain('[phase-d] row failed');
  });

  it('#430: fail() throws at the cap (sidecar.tmp is a directory) -> attempt not recorded, book 2 never converted', async () => {
    seedBook('f1', { sidecar: { ...STALE, phase_d_attempts: { signature: SIG, count: 2 } } });
    seedBook('f2', { sidecar: STALE });
    db.getDatabase().prepare("UPDATE documents SET uploaded_at = '2026-01-02T00:00:00.000Z' WHERE source_name = 'f1'").run();
    db.getDatabase().prepare("UPDATE documents SET uploaded_at = '2026-01-01T00:00:00.000Z' WHERE source_name = 'f2'").run();
    const before2 = sidecarBytes('f2');
    converter = mockConverter('docling-http', async () => {
      fs.mkdirSync(swapPaths(DIRS, 'f1').sidecar.tmp);
      throw new Error('bad pdf');
    });
    const lines: string[] = [];
    try {
      await runReconversions(phaseDeps({}, lines));
    } finally {
      fs.rmSync(swapPaths(DIRS, 'f1').sidecar.tmp, { recursive: true, force: true });
    }
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(lines).toContain('[phase-d] attempt not recorded');
    expect(sidecarOf('f1').phase_d_skipped_signature).toBeUndefined();
    expect(sidecarBytes('f2').equals(before2)).toBe(true);
  });

  it('a busy name (ingest claim held by another row, beginDelete, or a swap in flight) is skipped: 0 convert calls, sidecar byte-identical', async () => {
    const { id } = seedBook('busy', { sidecar: STALE });
    const before = sidecarBytes('busy');
    const other = crypto.randomUUID();
    beginIngest(other, 'busy');
    try {
      expect((await runReconversions(phaseDeps())).claimed.size).toBe(0);
    } finally {
      endIngest(other);
    }
    beginDelete(other, 'busy');
    try {
      expect((await runReconversions(phaseDeps())).claimed.size).toBe(0);
    } finally {
      endDelete(other, 'busy');
    }
    db.getDatabase().prepare("INSERT INTO swap_journal (name, old_id, new_id, new_pdf_sha, phase, updated_at) VALUES ('busy', ?, ?, ?, 'building', ?)")
      .run(id, other, 'b'.repeat(64), new Date().toISOString());
    expect((await runReconversions(phaseDeps())).claimed.size).toBe(0);
    expect(converter.convert).toHaveBeenCalledTimes(0);
    expect(sidecarBytes('busy').equals(before)).toBe(true);
  });

  it('no kept PDF: 0 convert calls, sidecar byte-identical, row status and file_hash unchanged; a pdf_source_hash NULL row is never selected', async () => {
    const { id } = seedBook('nopdf', { sidecar: STALE, kept: false });
    const { id: nullId } = seedBook('nullsha', { sidecar: STALE });
    db.getDatabase().prepare('UPDATE documents SET pdf_source_hash = NULL WHERE id = ?').run(nullId);
    const before = sidecarBytes('nopdf');
    const beforeNull = sidecarBytes('nullsha');
    const rowBefore = row(id)!;
    const d = await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(0);
    expect(sidecarBytes('nopdf').equals(before)).toBe(true);
    expect(sidecarBytes('nullsha').equals(beforeNull)).toBe(true);
    expect(row(id)!.status).toBe(rowBefore.status);
    expect(row(id)!.file_hash).toBe(rowBefore.file_hash);
    expect(d.claimed.size).toBe(0);
  });

  it("converter throws on 3 runs: phase_d_attempts { signature: '1:1:v1.13.0:2:1', count: 3 } and phase_d_skipped_signature '1:1:v1.13.0:2:1'; a 4th run makes 0 calls", async () => {
    seedBook('thr', { sidecar: STALE });
    converter = mockConverter('docling-http', async () => { throw new Error('bad pdf'); });
    for (let i = 1; i <= 3; i++) {
      await runReconversions(phaseDeps());
      expect(sidecarOf('thr').phase_d_attempts).toEqual({ signature: '1:1:v1.13.0:2:1', count: i });
      expect(sidecarOf('thr').phase_d_skipped_signature).toBe(i === 3 ? '1:1:v1.13.0:2:1' : undefined);
      expect(tmpLeft('thr')).toEqual([]);
    }
    expect(converter.convert).toHaveBeenCalledTimes(3);
    await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(3);
  });

  it("crash after the 3rd attempt write (seed count 3, no skipped field) -> 0 convert calls, phase_d_skipped_signature written, id not in claimed", async () => {
    const { id } = seedBook('crash3', { sidecar: { ...STALE, phase_d_attempts: { signature: SIG, count: 3 } } });
    const d = await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(0);
    expect(sidecarOf('crash3').phase_d_skipped_signature).toBe('1:1:v1.13.0:2:1');
    expect(d.claimed.has(id)).toBe(false);
  });

  it("malformed counter { signature: '1:1:v1.13.0:2:1', count: {} } -> 0 convert calls, skipped field written", async () => {
    seedBook('malformed', { sidecar: { ...STALE, phase_d_attempts: { signature: SIG, count: {} } } });
    await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(0);
    expect(sidecarOf('malformed').phase_d_skipped_signature).toBe('1:1:v1.13.0:2:1');
  });

  it("convertAndCompose 'over_cap' on run 1 -> phase_d_skipped_signature written after 1 run; run 2 makes 0 calls", async () => {
    seedBook('overcap', { sidecar: STALE });
    converter = mockConverter('docling-http', async () => { throw new DoclingMdOverCapError(); });
    await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(sidecarOf('overcap').phase_d_skipped_signature).toBe('1:1:v1.13.0:2:1');
    expect(tmpLeft('overcap')).toEqual([]);
    await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(1);
  });

  it("convertAndCompose 'busy' restores phase_d_attempts to its seeded value (key absent when it was absent) and removes the tmp companions; convertAndCompose receives slotWaitMs 30000", async () => {
    const busyOnce = (name: string) => convSpy.convertAndCompose.mockImplementationOnce(async () => {
      fs.writeFileSync(swapPaths(DIRS, name).docling.tmp, 'partial');
      return { status: 'busy' };
    });
    seedBook('busya', { sidecar: STALE });
    busyOnce('busya');
    await runReconversions(phaseDeps());
    expect('phase_d_attempts' in sidecarOf('busya')).toBe(false);
    expect(tmpLeft('busya')).toEqual([]);
    expect(convSpy.convertAndCompose).toHaveBeenCalledTimes(1);
    expect(convSpy.convertAndCompose.mock.calls[0][1]).toMatchObject({ slotWaitMs: 30000 });

    fs.rmSync(swapPaths(DIRS, 'busya').sidecar.final);
    seedBook('busyb', { sidecar: { ...STALE, phase_d_attempts: { signature: SIG, count: 2 } } });
    busyOnce('busyb');
    await runReconversions(phaseDeps());
    expect(sidecarOf('busyb').phase_d_attempts).toEqual({ signature: '1:1:v1.13.0:2:1', count: 2 });
    expect(sidecarOf('busyb').phase_d_skipped_signature).toBeUndefined();
    expect(tmpLeft('busyb')).toEqual([]);
  });

  it("#430: rebuildDocument 'chroma_unavailable' with ChromaDB healthy at the re-probe is counted (rebuild failed); at the cap it writes phase_d_skipped_signature", async () => {
    const { id } = seedBook('chroma', { sidecar: { ...STALE, phase_d_attempts: { signature: SIG, count: 1 } } });
    vectorService.removeVectorsByDocumentId.mockRejectedValueOnce(new Error('chroma down'));
    const lines: string[] = [];
    await runReconversions(phaseDeps({}, lines));
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(sidecarOf('chroma').phase_d_attempts).toEqual({ signature: '1:1:v1.13.0:2:1', count: 2 });
    expect(sidecarOf('chroma').phase_d_skipped_signature).toBeUndefined();
    expect(sidecarOf('chroma').converter_version).toBe(0);
    expect(tmpLeft('chroma')).toEqual([]);
    expect(row(id)!.status).toBe('ready');
    expect(lines).toContain('[phase-d] rebuild failed');

    vectorService.removeVectorsByDocumentId.mockRejectedValueOnce(new Error('chroma down'));
    await runReconversions(phaseDeps({}, lines));
    expect(sidecarOf('chroma').phase_d_attempts).toEqual({ signature: '1:1:v1.13.0:2:1', count: 3 });
    expect(sidecarOf('chroma').phase_d_skipped_signature).toBe('1:1:v1.13.0:2:1');
  });

  it("#430: rebuildDocument 'chroma_unavailable' with ChromaDB down at the re-probe (two stale books) -> book 1 attempts restored, tmp gone, chroma unavailable, book 2 never converted", async () => {
    seedBook('cd1', { sidecar: { ...STALE, phase_d_attempts: { signature: SIG, count: 1 } } });
    seedBook('cd2', { sidecar: STALE });
    db.getDatabase().prepare("UPDATE documents SET uploaded_at = '2026-01-02T00:00:00.000Z' WHERE source_name = 'cd1'").run();
    db.getDatabase().prepare("UPDATE documents SET uploaded_at = '2026-01-01T00:00:00.000Z' WHERE source_name = 'cd2'").run();
    const before2 = sidecarBytes('cd2');
    vectorService.removeVectorsByDocumentId.mockRejectedValue(new Error('chroma down'));
    const waitForChromaDB = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(true).mockResolvedValue(false);
    const lines: string[] = [];
    await runReconversions(phaseDeps({ waitForChromaDB }, lines));
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(sidecarOf('cd1').phase_d_attempts).toEqual({ signature: '1:1:v1.13.0:2:1', count: 1 });
    expect(tmpLeft('cd1')).toEqual([]);
    expect(sidecarBytes('cd2').equals(before2)).toBe(true);
    expect(lines).toContain('[phase-d] chroma unavailable');
  });

  it("rebuildDocument 'error' before the renames (reindexFromMarkdown throws on the Phase D rebuild only) -> file-mode fallback (composeFromFiles 1 call, second rebuild ok): row ready, converter_version 0, phase_d_attempts { signature: '1:1:v1.13.0:2:1', count: 1 }; .docling.md and .textlayer.json.gz byte-identical to the seeded old files; id in claimed and selfTestedIds; runSelfTest 1 call; next run -> 1 convert call", async () => {
    const { id } = seedBook('fb', { sidecar: STALE });
    const p = swapPaths(DIRS, 'fb');
    const oldDocling = fs.readFileSync(p.docling.final);
    const oldGz = fs.readFileSync(p.textlayer.final);
    converter = mockConverter('docling-http', convertWith('\nnew docling line'));
    vi.spyOn(markdownExtractor, 'reindexFromMarkdown').mockRejectedValueOnce(new Error('index failed'));
    const d = await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(convSpy.composeFromFiles).toHaveBeenCalledTimes(1);
    expect(row(id)!.status).toBe('ready');
    const sc = sidecarOf('fb');
    expect(sc.converter_version).toBe(0);
    expect(sc.phase_d_attempts).toEqual({ signature: '1:1:v1.13.0:2:1', count: 1 });
    expect(fs.readFileSync(p.docling.final).equals(oldDocling)).toBe(true);
    expect(fs.readFileSync(p.textlayer.final).equals(oldGz)).toBe(true);
    expect(d.claimed.has(id)).toBe(true);
    expect(d.selfTestedIds.has(id)).toBe(true);
    expect(selfTestMock.runSelfTest).toHaveBeenCalledTimes(1);
    expect(tmpLeft('fb')).toEqual([]);
    await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(2);
  });

  it("commit retry keeps the first writeStaging: changed md on an enabled book, writeRegionRows throws once after the staging rename -> retry ok, game_data_status 'staged' before afterRebuild, extract 1 call, file_hash === markdownFileHash(staging)", async () => {
    const { id } = seedBook('retry', { sidecar: STALE });
    converter = mockConverter('docling-http', convertWith('\nchanged content'));
    regionRowsThrowOnce();
    let statusAtSelfTest: unknown;
    const d = await runReconversions(phaseDeps({
      runSelfTest: async (x) => { statusAtSelfTest = row(x)!.game_data_status; return selfTestMock.runSelfTest({}, x); },
    }));
    expect(convSpy.composeFromFiles).toHaveBeenCalledTimes(0);
    expect(statusAtSelfTest).toBe('staged');
    expect(extractCalls).toHaveLength(1);
    expect(extractCalls[0][0]).toBe(id);
    const staging = fs.readFileSync(swapPaths(DIRS, 'retry').staging.final, 'utf8');
    expect(staging).toContain('changed content');
    expect(row(id)!.file_hash).toBe(markdownFileHash(staging));
    expect(row(id)!.status).toBe('ready');
    expect(d.selfTestedIds.has(id)).toBe(true);
  });

  it("rebuildDocument 'error' after the renames (writeRegionRows throws once on the Phase D rebuild) -> 0 composeFromFiles calls, commit retry ok, row ready, converter_version 2, no phase_d_attempts key, region rows = the new conversion's ids, id in selfTestedIds", async () => {
    const { id, sha } = seedBook('renamed', { sidecar: STALE });
    regionRowsThrowOnce();
    const d = await runReconversions(phaseDeps());
    expect(convSpy.composeFromFiles).toHaveBeenCalledTimes(0);
    expect(row(id)!.status).toBe('ready');
    const sc = sidecarOf('renamed');
    expect(sc.converter_version).toBe(2);
    expect('phase_d_attempts' in sc).toBe(false);
    const ids = (db.getDatabase().prepare('SELECT id FROM document_picture_regions WHERE document_id = ? ORDER BY id').all(id) as Array<{ id: string }>).map((r) => r.id);
    expect(ids).toEqual([regionFor(sha).id]);
    expect(d.selfTestedIds.has(id)).toBe(true);
    expect(tmpLeft('renamed')).toEqual([]);
  });

  it("fallback rebuild returns 'chroma_unavailable' -> row status 'error' with error_message 'Re-index failed. See server logs for details.', tmp companions removed", async () => {
    const { id } = seedBook('fbchroma', { sidecar: STALE });
    converter = mockConverter('docling-http', convertWith('\nnew docling line'));
    vi.spyOn(markdownExtractor, 'reindexFromMarkdown').mockRejectedValueOnce(new Error('index failed'));
    vectorService.removeVectorsByDocumentId.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('chroma down'));
    const lines: string[] = [];
    const d = await runReconversions(phaseDeps({}, lines));
    expect(convSpy.composeFromFiles).toHaveBeenCalledTimes(1);
    expect(row(id)!.status).toBe('error');
    expect(row(id)!.error_message).toBe('Re-index failed. See server logs for details.');
    expect(tmpLeft('fbchroma')).toEqual([]);
    expect(lines).toContain('[phase-d] fallback failed');
    expect(d.selfTestedIds.has(id)).toBe(false);
  });

  it("composeFromFiles returns 'unreadable' in the fallback -> row status 'error', tmp companions removed, '[phase-d] fallback failed' logged", async () => {
    const { id } = seedBook('fbunr', { sidecar: STALE });
    vi.spyOn(markdownExtractor, 'reindexFromMarkdown').mockRejectedValueOnce(new Error('index failed'));
    convSpy.composeFromFiles.mockResolvedValueOnce({ status: 'unreadable' });
    const lines: string[] = [];
    await runReconversions(phaseDeps({}, lines));
    expect(convSpy.composeFromFiles).toHaveBeenCalledTimes(1);
    expect(row(id)!.status).toBe('error');
    expect(tmpLeft('fbunr')).toEqual([]);
    expect(lines).toContain('[phase-d] fallback failed');
  });

  it("rebuild 'error' on 3 consecutive runs -> phase_d_skipped_signature '1:1:v1.13.0:2:1' after run 3, row ready each time (fallback); run 4 -> 0 convert calls", async () => {
    const { id } = seedBook('err3', { sidecar: STALE });
    const reindex = vi.spyOn(markdownExtractor, 'reindexFromMarkdown');
    for (let i = 1; i <= 3; i++) {
      reindex.mockRejectedValueOnce(new Error('index failed'));
      await runReconversions(phaseDeps());
      expect(row(id)!.status).toBe('ready');
      expect(sidecarOf('err3').phase_d_attempts).toEqual({ signature: '1:1:v1.13.0:2:1', count: i });
      expect(sidecarOf('err3').phase_d_skipped_signature).toBe(i === 3 ? '1:1:v1.13.0:2:1' : undefined);
    }
    expect(converter.convert).toHaveBeenCalledTimes(3);
    await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(3);
  });

  it("rebuild 'error' and the fallback rebuild also fails -> row status 'error', '[phase-d] fallback failed' logged once; next run -> 0 convert calls", async () => {
    const { id } = seedBook('double', { sidecar: STALE });
    vi.spyOn(markdownExtractor, 'reindexFromMarkdown')
      .mockRejectedValueOnce(new Error('index failed'))
      .mockRejectedValueOnce(new Error('index failed again'));
    const lines: string[] = [];
    await runReconversions(phaseDeps({}, lines));
    expect(row(id)!.status).toBe('error');
    expect(lines.filter((l) => l === '[phase-d] fallback failed')).toHaveLength(1);
    expect(tmpLeft('double')).toEqual([]);
    await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(1);
  });

  it('an error row with a stale stamp and no Phase D attempt record (an R2/O10 failure) -> 0 convert calls, sidecar byte-identical', async () => {
    seedBook('errrow', { sidecar: STALE, status: 'error' });
    const before = sidecarBytes('errrow');
    await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(0);
    expect(sidecarBytes('errrow').equals(before)).toBe(true);
  });

  it("pdf_source_hash changed (or row deleted) while convert is pending -> rebuildDocument CAS 'busy', tmp companions removed, row untouched, phase_d_attempts restored to the seeded value (not written at all when the sidecar's pdf_sha256 no longer equals the sha)", async () => {
    const seeded = { signature: SIG, count: 1 };
    const base = convertWith();
    // (1) the row's pdf_source_hash changes during convert
    const { id } = seedBook('shachg', { sidecar: { ...STALE, phase_d_attempts: seeded } });
    const fileHash = row(id)!.file_hash;
    converter = mockConverter('docling-http', async (f, o) => {
      db.getDatabase().prepare('UPDATE documents SET pdf_source_hash = ? WHERE id = ?').run('b'.repeat(64), id);
      return base(f, o);
    });
    await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(row(id)!.status).toBe('ready');
    expect(row(id)!.pdf_source_hash).toBe('b'.repeat(64));
    expect(row(id)!.file_hash).toBe(fileHash);
    expect(sidecarOf('shachg').phase_d_attempts).toEqual({ signature: '1:1:v1.13.0:2:1', count: 1 });
    expect(sidecarOf('shachg').converter_version).toBe(0);
    expect(tmpLeft('shachg')).toEqual([]);

    // (2) the row is deleted during convert
    const { id: id2 } = seedBook('rowdel', { sidecar: { ...STALE, phase_d_attempts: seeded } });
    converter = mockConverter('docling-http', async (f, o) => {
      db.getDatabase().prepare('DELETE FROM documents WHERE id = ?').run(id2);
      return base(f, o);
    });
    await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(row(id2)).toBeUndefined();
    expect(sidecarOf('rowdel').phase_d_attempts).toEqual({ signature: '1:1:v1.13.0:2:1', count: 1 });
    expect(tmpLeft('rowdel')).toEqual([]);

    // (3) the sidecar is rebound to another sha during convert: no sidecar write at all
    const { id: id3 } = seedBook('scchg', { sidecar: { ...STALE, phase_d_attempts: seeded } });
    let midConvert: Buffer | null = null;
    converter = mockConverter('docling-http', async (f, o) => {
      const p = swapPaths(DIRS, 'scchg');
      const sc = JSON.parse(fs.readFileSync(p.sidecar.final, 'utf8')) as Record<string, unknown>;
      fs.writeFileSync(p.sidecar.final, JSON.stringify({ ...sc, pdf_sha256: 'c'.repeat(64) }));
      midConvert = fs.readFileSync(p.sidecar.final);
      db.getDatabase().prepare('UPDATE documents SET pdf_source_hash = ? WHERE id = ?').run('c'.repeat(64), id3);
      return base(f, o);
    });
    await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(sidecarBytes('scchg').equals(midConvert!)).toBe(true);
    expect(tmpLeft('scchg')).toEqual([]);
  });

  it('isIngesting(id) is true during converter.convert and false after runReconversions returns', async () => {
    const { id } = seedBook('ingest', { sidecar: STALE });
    let during: boolean | null = null;
    let attemptsAtConvert: unknown;
    const base = convertWith();
    converter = mockConverter('docling-http', async (f, o) => {
      during = isIngesting(id);
      attemptsAtConvert = sidecarOf('ingest').phase_d_attempts;
      return base(f, o);
    });
    await runReconversions(phaseDeps());
    expect(during).toBe(true);
    expect(isIngesting(id)).toBe(false);
    // The attempt is counted before Docling runs (a crash mid-convert still counts).
    expect(attemptsAtConvert).toEqual({ signature: '1:1:v1.13.0:2:1', count: 1 });
  });

  it('two concurrent runReconversions over one book claim it once: 1 convert call (the claim block is synchronous)', async () => {
    seedBook('race', { sidecar: STALE });
    const [a, b] = await Promise.all([runReconversions(phaseDeps()), runReconversions(phaseDeps())]);
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(a.claimed.size + b.claimed.size).toBe(1);
  });

  it("nonce reuse: seeded nonce 'a1b2c3d4e5f60718', one accepted #332 answer for an unchanged region, and unchanged converter output -> convertAndCompose receives that nonce, derived md byte-identical, extract 0 calls, documents.file_hash === markdownFileHash(staging/<name>.md)", async () => {
    // Seed by a real conversion with the mock converter and the fixed nonce, so region rows (content hashes) exist.
    const name = 'nonce';
    const bytes = pdfBytes(name);
    const sha = sha256(bytes);
    fs.writeFileSync(path.join(DIRS.pdfDir, `${sha}.pdf`), bytes);
    const id = crypto.randomUUID();
    db.getDatabase().prepare(
      `INSERT INTO documents (id, scope, source_name, filename, file_size_bytes, uploaded_at, status, game_data_status, enabled, pdf_source_hash)
       VALUES (?, 'global', ?, ?, 1, ?, 'ready', 'complete', 1, ?)`,
    ).run(id, name, `${name}.md`, new Date().toISOString(), sha);
    const store = pdfStoreFor(db);
    const conv = await real.convertAndCompose({ db, dirs: DIRS, pdfStore: store, converter, log: () => undefined }, {
      id, name, pdfPath: store.pdfPath(sha), pdfSha: sha, carry: null, nonce: NONCE,
    }) as { status: string; nonce: string; paths: { md: { tmp: string } }; writeRegionRows: (id: string) => void };
    store.release(sha);
    expect(conv.status).toBe('ok');
    expect(await rebuildDocument({ db, dirs: DIRS, markdownExtractor, vectorService: vectorService as never, pdfStore: store }, id, conv.paths.md.tmp, {
      writeStaging: true, nonce: conv.nonce, writeRegionRows: conv.writeRegionRows, pdfSha: sha,
    })).toBe('ok');
    db.getDatabase().prepare("UPDATE documents SET game_data_status = 'complete' WHERE id = ?").run(id);
    const p = swapPaths(DIRS, name);
    const sc = JSON.parse(fs.readFileSync(p.sidecar.final, 'utf8')) as Record<string, unknown>;
    expect(sc.nonce).toBe('a1b2c3d4e5f60718');
    fs.writeFileSync(p.sidecar.final, JSON.stringify({ ...sc, converter_version: 0 }));
    const hash = (db.getDatabase().prepare('SELECT content_hash FROM document_picture_regions WHERE document_id = ?').get(id) as { content_hash: string }).content_hash;
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    db.getDatabase().prepare(
      "INSERT INTO region_llm_answers (content_hash, prompt_version, model, status, markdown, reason, created_at) VALUES (?, 1, 'm', 'accepted', '| a |', NULL, ?)",
    ).run(hash, new Date().toISOString());
    const mdBefore = fs.readFileSync(p.md.final);
    convSpy.convertAndCompose.mockClear();
    converter.convert.mockClear();

    await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(convSpy.convertAndCompose.mock.calls[0][1]).toMatchObject({ nonce: 'a1b2c3d4e5f60718' });
    expect(fs.readFileSync(p.md.final).equals(mdBefore)).toBe(true);
    expect(extractCalls).toHaveLength(0);
    expect(row(id)!.file_hash).toBe(markdownFileHash(fs.readFileSync(p.staging.final, 'utf8')));
    expect((db.getDatabase().prepare('SELECT COUNT(*) AS n FROM region_llm_answers').get() as { n: number }).n).toBe(1);
    expect(sidecarOf(name).converter_version).toBe(2);
  });

  it('one content line changed -> extract 1 call, staging bytes equal the derived md, file_hash === markdownFileHash(staging); <name>.json.disabled -> extract 0 calls', async () => {
    const { id } = seedBook('changed', { sidecar: STALE });
    converter = mockConverter('docling-http', convertWith('\nzeta eta'));
    await runReconversions(phaseDeps());
    expect(extractCalls).toHaveLength(1);
    expect(extractCalls[0][0]).toBe(id);
    const p = swapPaths(DIRS, 'changed');
    const staging = fs.readFileSync(p.staging.final);
    expect(staging.equals(fs.readFileSync(p.md.final))).toBe(true);
    expect(row(id)!.file_hash).toBe(markdownFileHash(staging.toString('utf8')));

    extractCalls = [];
    seedBook('disabled', { sidecar: STALE });
    fs.writeFileSync(swapPaths(DIRS, 'disabled').disabled, '{}');
    await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(2);
    expect(extractCalls).toHaveLength(0);
  });

  it('a book both recovery-stale (recovery_version 0) and conversion-stale ends recovery-current (literal version) and converter_version 2; R2 with skipIds claimed then makes 0 compose and 0 convert calls', async () => {
    const { id } = seedBook('both', { sidecar: { ...STALE, recovery_version: 0 } });
    const d = await runReconversions(phaseDeps());
    expect(d.claimed.has(id)).toBe(true);
    const sc = sidecarOf('both');
    expect(sc.recovery_version).toBe(RECOVERY_VERSION);
    expect(sc.converter_version).toBe(2);
    convSpy.composeFromFiles.mockClear();
    await runVersionedRebuilds(phaseDeps(), { skipIds: d.claimed });
    expect(convSpy.composeFromFiles).toHaveBeenCalledTimes(0);
    expect(converter.convert).toHaveBeenCalledTimes(1);
  });

  it('a Phase D conversion ending transient-partial: runVersionedRebuilds({ skipIds: claimed }) makes 0 convert calls in the same boot and runSelfTestsOnly({ skipIds: selfTestedIds }) makes 0 runSelfTest calls for it', async () => {
    const { id } = seedBook('transient', { sidecar: STALE });
    textLayerMock.runTextLayer.mockImplementation(async (req: { pages: Array<{ regions: Array<{ id: string }> }> }) => ({
      status: 'partial', reasons: ['timeout'], pages: [], regions: req.pages.flatMap((pg) => pg.regions.map((r) => ({ id: r.id, lines: [], hidden_counts: {}, error: 'timeout', placement: 'page_end' }))),
    }));
    const d = await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(1);
    const sc = sidecarOf('transient');
    expect(sc.textlayer_status).toBe('partial');
    expect(sc.partial_reasons).toContain('timeout');
    expect(d.claimed.has(id)).toBe(true);
    expect(d.selfTestedIds.has(id)).toBe(true);
    selfTestMock.runSelfTest.mockClear();
    await runVersionedRebuilds(phaseDeps(), { skipIds: d.claimed });
    expect(converter.convert).toHaveBeenCalledTimes(1);
    await runSelfTestsOnly(phaseDeps(), { skipIds: d.selfTestedIds });
    expect(selfTestMock.runSelfTest).toHaveBeenCalledTimes(0);
  });

  it('a claimed-but-failed row that is recovery-current is not in selfTestedIds; runSelfTestsOnly({ skipIds: selfTestedIds }) self-tests it once', async () => {
    const { id } = seedBook('claimfail', { sidecar: STALE });
    converter = mockConverter('docling-http', async () => { throw new Error('bad pdf'); });
    const d = await runReconversions(phaseDeps());
    expect(d.claimed.has(id)).toBe(true);
    expect(d.selfTestedIds.has(id)).toBe(false);
    expect(selfTestMock.runSelfTest).toHaveBeenCalledTimes(0);
    await runSelfTestsOnly(phaseDeps(), { skipIds: d.selfTestedIds });
    expect(selfTestMock.runSelfTest).toHaveBeenCalledTimes(1);
    expect(selfTestMock.runSelfTest.mock.calls[0][1]).toBe(id);
  });

  it('the O10 transient path in runVersionedRebuilds passes nonce: sc.nonce to convertAndCompose', async () => {
    seedBook('o10', { sidecar: { textlayer_status: 'partial', partial_reasons: ['rss'] } });
    await runVersionedRebuilds(phaseDeps());
    expect(convSpy.convertAndCompose).toHaveBeenCalledTimes(1);
    expect(convSpy.convertAndCompose.mock.calls[0][1]).toMatchObject({ nonce: 'a1b2c3d4e5f60718', slotWaitMs: 30000 });
    expect(sidecarOf('o10').nonce).toBe('a1b2c3d4e5f60718');
  });

  it("an O10 conversion that returns 'busy' (Docling slot held by an import at boot) is not an attempt: phase_r_attempts unchanged, phase_r_partial_retry_version restored (absent when it was absent), no phase_r_skipped_version, tmp companions removed", async () => {
    const busyOnce = (name: string) => convSpy.convertAndCompose.mockImplementationOnce(async () => {
      fs.writeFileSync(swapPaths(DIRS, name).docling.tmp, 'partial');
      return { status: 'busy' };
    });
    seedBook('o10busy', { sidecar: { textlayer_status: 'partial', partial_reasons: ['rss'], phase_r_attempts: { version: RECOVERY_VERSION, count: 2 }, phase_r_partial_retry_version: RECOVERY_VERSION - 1 } });
    busyOnce('o10busy');
    await runVersionedRebuilds(phaseDeps());
    expect(convSpy.convertAndCompose).toHaveBeenCalledTimes(1);
    expect(sidecarOf('o10busy').phase_r_attempts).toEqual({ version: RECOVERY_VERSION, count: 2 });
    expect(sidecarOf('o10busy').phase_r_partial_retry_version).toBe(RECOVERY_VERSION - 1);
    expect(sidecarOf('o10busy').phase_r_skipped_version).toBeUndefined();
    expect(tmpLeft('o10busy')).toEqual([]);

    fs.rmSync(swapPaths(DIRS, 'o10busy').sidecar.final);
    seedBook('o10busy2', { sidecar: { textlayer_status: 'partial', partial_reasons: ['rss'] } });
    busyOnce('o10busy2');
    await runVersionedRebuilds(phaseDeps());
    expect(convSpy.convertAndCompose).toHaveBeenCalledTimes(2);
    expect('phase_r_attempts' in sidecarOf('o10busy2')).toBe(false);
    expect('phase_r_partial_retry_version' in sidecarOf('o10busy2')).toBe(false);
    expect(tmpLeft('o10busy2')).toEqual([]);
  });

  it('an id in skipIds (rebuilt ok by Phase R part 1 this boot) is not converted: 0 convert calls', async () => {
    const { id } = seedBook('skip', { sidecar: STALE });
    const r1Ids = await runForceRebuilds(phaseDeps(), [id], new Map());
    expect([...r1Ids]).toEqual([id]);
    expect(sidecarOf('skip').converter_version).toBe(0);
    const before = sidecarBytes('skip');
    const d = await runReconversions(phaseDeps(), { skipIds: r1Ids });
    expect(converter.convert).toHaveBeenCalledTimes(0);
    expect(d.claimed.size).toBe(0);
    expect(sidecarBytes('skip').equals(before)).toBe(true);
  });
});

describe('#333 P2 R2 ownership (no frozen books, no rebuild loop)', () => {
  it('no-PDF book with converter_version 0 and a stale recovery_version: R2 makes 1 compose (file mode) call, 0 convert calls, ends recovery-current with converter_version 0; a second R2 run makes 0 compose calls', async () => {
    seedBook('r2nopdf', { sidecar: { ...STALE, recovery_version: 0 }, kept: false });
    const d = await runReconversions(phaseDeps());
    expect(d.claimed.size).toBe(0);
    await runVersionedRebuilds(phaseDeps(), { skipIds: d.claimed });
    expect(convSpy.composeFromFiles).toHaveBeenCalledTimes(1);
    expect(converter.convert).toHaveBeenCalledTimes(0);
    const sc = sidecarOf('r2nopdf');
    expect(sc.recovery_version).toBe(RECOVERY_VERSION);
    expect(sc.converter_version).toBe(0);
    await runVersionedRebuilds(phaseDeps(), { skipIds: new Set() });
    expect(convSpy.composeFromFiles).toHaveBeenCalledTimes(1);
  });

  it("gave-up book (phase_d_skipped_signature '1:1:v1.13.0:2:1', kept PDF, recovery-stale): R2 makes 1 compose call, ends recovery-current, still converter_version 0", async () => {
    seedBook('r2gaveup', { sidecar: { ...STALE, recovery_version: 0, phase_d_skipped_signature: SIG } });
    const d = await runReconversions(phaseDeps());
    expect(d.claimed.size).toBe(0);
    await runVersionedRebuilds(phaseDeps(), { skipIds: d.claimed });
    expect(convSpy.composeFromFiles).toHaveBeenCalledTimes(1);
    expect(converter.convert).toHaveBeenCalledTimes(0);
    const sc = sidecarOf('r2gaveup');
    expect(sc.recovery_version).toBe(RECOVERY_VERSION);
    expect(sc.converter_version).toBe(0);
    expect(sc.phase_d_skipped_signature).toBe('1:1:v1.13.0:2:1');
  });

  it('a book Phase D owns but did not claim this boot (busy during D, released before R2), recovery-stale: R2 makes 1 compose call with stamps carried (converter_version 0); the next runReconversions converts it (1 convert call)', async () => {
    const { id } = seedBook('r2busy', { sidecar: { ...STALE, recovery_version: 0 } });
    const other = crypto.randomUUID();
    beginIngest(other, 'r2busy');
    let d;
    try {
      d = await runReconversions(phaseDeps());
    } finally {
      endIngest(other);
    }
    expect(d.claimed.has(id)).toBe(false);
    await runVersionedRebuilds(phaseDeps(), { skipIds: d.claimed });
    expect(convSpy.composeFromFiles).toHaveBeenCalledTimes(1);
    expect(converter.convert).toHaveBeenCalledTimes(0);
    expect(sidecarOf('r2busy').recovery_version).toBe(RECOVERY_VERSION);
    expect(sidecarOf('r2busy').converter_version).toBe(0);
    const d2 = await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(d2.claimed.has(id)).toBe(true);
    expect(sidecarOf('r2busy').converter_version).toBe(2);
  });
});

describe('#430 Phase 6: the Docling hang record in Phase D and R2', () => {
  const order = (newer: string, older: string): void => {
    db.getDatabase().prepare("UPDATE documents SET uploaded_at = '2026-01-02T00:00:00.000Z' WHERE source_name = ?").run(newer);
    db.getDatabase().prepare("UPDATE documents SET uploaded_at = '2026-01-01T00:00:00.000Z' WHERE source_name = ?").run(older);
  };
  const TRANSIENT = { textlayer_status: 'partial', partial_reasons: ['rss'] };

  it('(a) a Phase D convert throw -> runVersionedRebuilds({ doclingFailed }) makes 0 converts for a docling-http transient book; sidecar byte-identical', async () => {
    seedBook('pd', { sidecar: STALE });
    seedBook('tr', { sidecar: { ...TRANSIENT, ...CURRENT_STAMP } });
    const before = sidecarBytes('tr');
    converter = mockConverter('docling-http', async () => { throw new Error('bad pdf'); });
    const d = await runReconversions(phaseDeps());
    expect(d.doclingFailed).toBe(true);
    expect(converter.convert).toHaveBeenCalledTimes(1);
    await runVersionedRebuilds(phaseDeps(), { skipIds: d.claimed, doclingFailed: d.doclingFailed });
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(sidecarBytes('tr').equals(before)).toBe(true);
  });

  it('(b) a timeout recorded before Phase D (as an import would) -> 0 converts, attempts unchanged, sidecar byte-identical, docling hang seen', async () => {
    seedBook('hb', { sidecar: { ...STALE, phase_d_attempts: { signature: SIG, count: 1 } } });
    const before = sidecarBytes('hb');
    recordDoclingTimeout();
    const lines: string[] = [];
    const d = await runReconversions(phaseDeps({}, lines));
    expect(converter.convert).toHaveBeenCalledTimes(0);
    expect(d.claimed.size).toBe(0);
    expect(sidecarBytes('hb').equals(before)).toBe(true);
    expect(lines).toContain('[phase-d] docling hang seen');
  });

  it('(c) a record set during book 1 slot wait (stopOnDoclingHang) -> busy, attempts restored, book 2 0 converts', async () => {
    seedBook('c1', { sidecar: STALE });
    seedBook('c2', { sidecar: STALE });
    order('c1', 'c2');
    const before2 = sidecarBytes('c2');
    convSpy.convertAndCompose.mockImplementationOnce(async (...a: unknown[]) => {
      recordDoclingTimeout(); // an import timed out while book 1 waited on doclingSlot
      return real.convertAndCompose(...a);
    });
    const lines: string[] = [];
    await runReconversions(phaseDeps({}, lines));
    expect(convSpy.convertAndCompose).toHaveBeenCalledTimes(1);
    expect(convSpy.convertAndCompose.mock.calls[0][1]).toMatchObject({ stopOnDoclingHang: true });
    expect(converter.convert).toHaveBeenCalledTimes(0);
    expect('phase_d_attempts' in sidecarOf('c1')).toBe(false);
    expect(tmpLeft('c1')).toEqual([]);
    expect(sidecarBytes('c2').equals(before2)).toBe(true);
  });

  it('(d) a record carried from the previous boot -> an uncounted skip; after endCarriedHang the next boot converts', async () => {
    seedBook('hd', { sidecar: STALE });
    const before = sidecarBytes('hd');
    fs.writeFileSync(HANG_FILE, `{"v":1,"at":${Date.now() - 1000}}`);
    loadDoclingHang();
    expect(doclingHangSeen()).toBe(true);
    await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(0);
    expect(sidecarBytes('hd').equals(before)).toBe(true);
    endCarriedHang();
    expect(fs.existsSync(HANG_FILE)).toBe(false);
    resetDoclingHangForTest();
    loadDoclingHang();
    await runReconversions(phaseDeps());
    expect(converter.convert).toHaveBeenCalledTimes(1);
    expect(sidecarOf('hd').converter_version).toBe(2);
  });

  it('(e) boot loop: hostile H (times out) newer than innocent J (recovery-current, so only Phase D owns it): H converts at boots 1, 3, 5 only, skipped after boot 5; J attempts unchanged through boot 6 and J converted at boot 7', async () => {
    const h = seedBook('hostile', { sidecar: STALE });
    seedBook('innocent', { sidecar: STALE });
    order('hostile', 'innocent');
    const jBefore = sidecarBytes('innocent');
    const ok = convertWith();
    const hBoots: number[] = [];
    let boot = 0;
    converter = mockConverter('docling-http', async (f, o) => {
      if (o.pdfSha256 === h.sha) {
        hBoots.push(boot);
        recordDoclingTimeout(); // the converter records the timeout, then throws
        throw new Error('timed out');
      }
      return ok(f, o);
    });
    for (boot = 1; boot <= 7; boot++) {
      resetDoclingHangForTest();
      loadDoclingHang();
      const d = await runReconversions(phaseDeps());
      try {
        await runVersionedRebuilds(phaseDeps(), { skipIds: d.claimed, doclingFailed: d.doclingFailed });
      } finally {
        endCarriedHang();
      }
      if (boot === 5) expect(sidecarOf('hostile').phase_d_skipped_signature).toBe('1:1:v1.13.0:2:1');
      if (boot <= 6) expect(sidecarBytes('innocent').equals(jBefore)).toBe(true);
    }
    expect(hBoots).toEqual([1, 3, 5]);
    expect(sidecarOf('hostile').phase_d_attempts).toEqual({ signature: '1:1:v1.13.0:2:1', count: 3 });
    expect(sidecarOf('innocent').converter_version).toBe(2);
  });
});
