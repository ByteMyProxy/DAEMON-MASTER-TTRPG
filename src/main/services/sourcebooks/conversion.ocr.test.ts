// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 4, D5, E3, E4, A08; milestone TIER 1 items 3-4): the OCR stage
// of `composeStage`. Harness as conversionVersion.test.ts: real SQLite (per-file DATA_DIR) and pdfStore, a mock
// converter, and vi.mock of the child runners (`runTextLayer`, `runComposeChild`, `runOcrChild`). Synthetic
// [EXAMPLE] md only; expected values from the plan.
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';

const textLayerMock = vi.hoisted(() => ({ runTextLayer: vi.fn() }));
const composeMock = vi.hoisted(() => ({ runComposeChild: vi.fn() }));
const ocrMock = vi.hoisted(() => ({ runOcrChild: vi.fn() }));

vi.mock('../pdf/textlayer/runTextLayer.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../pdf/textlayer/runTextLayer.js')>();
  return { ...actual, runTextLayer: textLayerMock.runTextLayer };
});
vi.mock('../recovery/compose.child.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../recovery/compose.child.js')>();
  return { ...actual, runComposeChild: composeMock.runComposeChild };
});
vi.mock('../recovery/ocr/ocr.child.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../recovery/ocr/ocr.child.js')>();
  return { ...actual, runOcrChild: ocrMock.runOcrChild };
});

import { DatabaseService } from '../database/sqlite.js';
import { DIRS, pdfStoreFor } from './importPipeline.js';
import { swapPaths } from './editionSwap.js';
import { beginDelete, endDelete } from '../../utils/extractionGuard.js';
import { convertAndCompose, OCR_RENAME_ERROR, unlinkTmpCompanions, type ConversionDeps } from './conversion.js';
import { regionId } from '../recovery/codec.js';
import { MAX_INDEX_MD_BYTES } from '../recovery/caps.js';
import type { PdfConverter } from '../pdf/PdfConverter.js';
import type { PictureRegion } from '../recovery/types.js';

const DATA_DIR = process.env.DATA_DIR!;
let db: DatabaseService;

const M1 = (nonce: string) => `# [EXAMPLE] Book\n\n## Page 1\n\nalpha beta gamma\n\n## Page 2\n\ndelta ${nonce}\n`;
const M2 = (nonce: string) => `${M1(nonce)}\n[Recovered text (OCR), PDF p.1, low confidence]\nAlpha 10 2\n`;

function regionFor(sha: string): PictureRegion {
  return { id: regionId(sha, 1, [10, 10, 300, 400], 0), page: 1, ordinal: 0, bbox: [100, 100, 3000, 4000], pageSize: [6120, 7920], placement: 'token', error: null };
}

const converter = {
  kind: 'docling-http',
  convert: vi.fn(async (_f: string, o: { pdfSha256?: string; onChunk?: Function }) => {
    const region = regionFor(o.pdfSha256!);
    const pageSizes = [{ page: 1, width: 6120, height: 7920 }, { page: 2, width: 6120, height: 7920 }];
    if (o.onChunk) await o.onChunk(Buffer.from('%PDF-1.4 chunk'), 0, [region], pageSizes);
    return { markdown: `# [EXAMPLE] Book\n\n## Page 1\n\n<!-- dm:pic ${region.id} -->\n`, imagePageAnalysis: [], regions: [region], pageSizes, chunkMeta: [] };
  }),
};

function report(id: string, outcome: string) {
  return { id, page: 1, ordinal: 0, cls: 'unknown', confidence: 'low', outcome, placement: outcome === 'text_ocr' ? 'token' : 'none', hidden_count: 0, features: null, kept_hash: null };
}

type Second = 'ok' | 'over_cap_status' | 'over_cap_bytes' | 'crash';
let second: Second = 'ok';
let ocrAccepts = true;

beforeAll(() => {
  db = new DatabaseService(path.join(DATA_DIR, 'conv-ocr.sqlite'));
});
afterAll(() => db.close());

beforeEach(() => {
  second = 'ok';
  ocrAccepts = true;
  textLayerMock.runTextLayer.mockReset().mockImplementation(async (req: { pages: Array<{ page: number; regions: Array<{ id: string }> }> }) => ({
    status: 'ok', reasons: [], pages: req.pages.map((p) => [p.page, 6120, 7920]),
    regions: req.pages.flatMap((p) => p.regions.map((r) => ({ id: r.id, hidden_counts: {}, lines: [] }))),
  }));
  composeMock.runComposeChild.mockReset().mockImplementation(async (req: Record<string, unknown>) => {
    const nonce = req.nonce as string;
    if (req.mode === 'import') {
      const regions = req.regions as Array<{ id: string }>;
      fs.writeFileSync(req.gzTmpPath as string, 'gz');
      return {
        status: 'ok', md: M1(nonce), gzBytes: 2, suppressedContentWords: 0,
        sidecarCounts: { counts: { no_text: 1 }, hidden_counts: {}, page_box_mismatch_pages: 0 },
        regions: regions.map((r) => report(r.id, 'no_text')),
      };
    }
    const ids = (req.ocrOverlay as Array<{ regionId: string }>).map((e) => e.regionId);
    if (second === 'crash') return { status: 'partial', reason: 'crash' };
    if (second === 'over_cap_status') return { status: 'over_cap' };
    const md = second === 'over_cap_bytes' ? 'x'.repeat(MAX_INDEX_MD_BYTES + 1) : M2(nonce);
    return {
      status: 'ok', md, gzBytes: 2, suppressedContentWords: 0,
      sidecarCounts: { counts: { text_ocr: 1 }, hidden_counts: {}, page_box_mismatch_pages: 0 },
      regions: ids.map((id) => report(id, 'text_ocr')),
    };
  });
  ocrMock.runOcrChild.mockReset().mockImplementation(async (req: { regions: Array<{ id: string }>; maxEngineRuns: number }) => ({
    status: 'ok', engineRuns: 1, unprocessed: [],
    results: req.regions.map((r) => ({
      id: r.id, verdict: 'candidate', rule: 'ruled', cropHash: createHash('sha256').update(r.id).digest('hex'),
      confidence: ocrAccepts ? 90 : 20, text: 'Item Cost Mass\nAlpha 10 2',
    })),
  }));
});

afterEach(() => vi.restoreAllMocks());

function deps(): ConversionDeps {
  return { db, dirs: DIRS, pdfStore: pdfStoreFor(db), converter: converter as unknown as PdfConverter, log: () => undefined };
}

async function convert(name: string, id: string = crypto.randomUUID()) {
  const bytes = Buffer.from(`%PDF-1.4 [EXAMPLE] ${name} ${Math.random()}\n%%EOF`);
  const sha = createHash('sha256').update(bytes).digest('hex');
  fs.mkdirSync(process.env.UPLOAD_TEMP_DIR!, { recursive: true });
  const pdfPath = path.join(process.env.UPLOAD_TEMP_DIR!, `${name}.pdf`); // nosemgrep: path-join-resolve-traversal -- test-only; synthetic name under the test's own upload dir
  fs.writeFileSync(pdfPath, bytes);
  // #437: the import's placeholder row (as `freshImportPlaceholder`): the OCR pass's live() requires it
  db.getDatabase().prepare(
    `INSERT INTO documents (id, scope, source_name, filename, file_size_bytes, uploaded_at, status)
     VALUES (?, 'global', ?, ?, 1, '2026-12-08T00:00:00.000Z', 'uploaded')`,
  ).run(id, name, `${name}.pdf`);
  try {
    return { out: await convertAndCompose(deps(), { id, name, pdfPath, pdfSha: sha, carry: null }), sha };
  } finally {
    pdfStoreFor(db).release(sha);
    db.getDatabase().prepare('DELETE FROM documents WHERE id = ?').run(id);
  }
}

const read = (f: string): string => fs.readFileSync(f, 'utf8');
const ocrFiles = (name: string): string[] => {
  const p = swapPaths(DIRS, name);
  return [`${p.md.tmp}.ocr`, `${p.staging.tmp}.ocr`];
};

describe('composeStage OCR stage', () => {
  const ocrRows = (sha: string): number[] => [
    (db.getDatabase().prepare('SELECT COUNT(*) AS n FROM region_ocr_regions WHERE pdf_sha = ?').get(sha) as { n: number }).n,
    (db.getDatabase().prepare(
      'SELECT COUNT(*) AS n FROM region_ocr_results WHERE crop_hash IN (SELECT crop_hash FROM region_ocr_regions WHERE pdf_sha = ?)',
    ).get(sha) as { n: number }).n,
  ];
  /** First OCR child call runs `hook` (the import's row deleted, or its name being deleted), then answers as usual. */
  const hookFirstOcr = (hook: () => void): void => {
    const impl = ocrMock.runOcrChild.getMockImplementation()!;
    ocrMock.runOcrChild.mockImplementationOnce(async (req: never) => {
      hook();
      return impl(req);
    });
  };

  it('#437: the document row deleted during the first OCR batch -> no OCR rows for the sha and no second compose', async () => {
    const id = crypto.randomUUID();
    hookFirstOcr(() => db.getDatabase().prepare('DELETE FROM documents WHERE id = ?').run(id));
    const { out, sha } = await convert('ocr-gone', id);
    if (out.status !== 'ok') throw new Error(out.status);
    expect(ocrMock.runOcrChild).toHaveBeenCalledTimes(1);
    expect(composeMock.runComposeChild).toHaveBeenCalledTimes(1);
    expect(ocrRows(sha)).toEqual([0, 0]);
    expect((db.getDatabase().prepare('SELECT COUNT(*) AS n FROM region_ocr_results WHERE crop_hash = ?')
      .get(createHash('sha256').update(regionFor(sha).id).digest('hex')) as { n: number }).n).toBe(0);
    unlinkTmpCompanions(DIRS, 'ocr-gone');
  });

  it('#437: the name marked deleting during the first OCR batch -> no OCR rows for the sha and no second compose', async () => {
    const id = crypto.randomUUID();
    hookFirstOcr(() => beginDelete(id, 'ocr-deleting'));
    try {
      const { out, sha } = await convert('ocr-deleting', id);
      if (out.status !== 'ok') throw new Error(out.status);
      expect(ocrMock.runOcrChild).toHaveBeenCalledTimes(1);
      expect(composeMock.runComposeChild).toHaveBeenCalledTimes(1);
      expect(ocrRows(sha)).toEqual([0, 0]);
    } finally {
      endDelete(id, 'ocr-deleting');
      unlinkTmpCompanions(DIRS, 'ocr-deleting');
    }
  });

  it('an accepted OCR text triggers one second compose whose md, counts and region reports replace the first; both .ocr temp files are gone', async () => {
    const { out } = await convert('ocr-ok');
    if (out.status !== 'ok') throw new Error(out.status);
    expect(ocrMock.runOcrChild).toHaveBeenCalledTimes(1);
    expect(composeMock.runComposeChild).toHaveBeenCalledTimes(2);
    expect(composeMock.runComposeChild.mock.calls[1][0]).toMatchObject({ mode: 'file', nonce: out.nonce });
    expect(read(out.paths.md.tmp)).toBe(M2(out.nonce));
    expect(read(out.paths.staging.tmp)).toBe(M2(out.nonce));
    expect(out.derivedMdBytes).toBe(Buffer.byteLength(M2(out.nonce)));
    expect(out.sidecar.counts).toEqual({ text_ocr: 1 });
    expect(out.partialReasons).toEqual([]);
    for (const f of ocrFiles('ocr-ok')) expect(fs.existsSync(f)).toBe(false);
    unlinkTmpCompanions(DIRS, 'ocr-ok');
  });

  it('no accepted text (rejected by the parent self-check): no second compose, first md kept', async () => {
    ocrAccepts = false;
    const { out } = await convert('ocr-none');
    if (out.status !== 'ok') throw new Error(out.status);
    expect(composeMock.runComposeChild).toHaveBeenCalledTimes(1);
    expect(read(out.paths.md.tmp)).toBe(M1(out.nonce));
    unlinkTmpCompanions(DIRS, 'ocr-none');
  });

  it("D5 composeStage (Phase 4, conversion.test.ts): a second compose over MAX_INDEX_MD_BYTES -> status 'ok' (never 'over_cap') with the first compose's md and region reports; acc.reasons and the import scheduler's reasons unchanged", async () => {
    for (const mode of ['over_cap_status', 'over_cap_bytes'] as const) {
      second = mode;
      const name = `ocr-${mode.replace(/_/g, '-')}`;
      const { out } = await convert(name);
      expect(out.status).toBe('ok');
      if (out.status !== 'ok') return;
      expect(read(out.paths.md.tmp)).toBe(M1(out.nonce));
      expect(out.sidecar.counts).toEqual({ no_text: 1 });
      expect(out.partialReasons).toEqual([]);
      expect(out.sidecar.partial_reasons).toEqual([]);
      expect(out.derivedMdBytes).toBe(Buffer.byteLength(M1(out.nonce)));
      unlinkTmpCompanions(DIRS, name);
    }
  });

  it("a failing second compose (crash) keeps the first md, region reports and acc.reasons", async () => {
    second = 'crash';
    const { out } = await convert('ocr-crash');
    if (out.status !== 'ok') throw new Error(out.status);
    expect(read(out.paths.md.tmp)).toBe(M1(out.nonce));
    expect(out.sidecar.counts).toEqual({ no_text: 1 });
    expect(out.partialReasons).toEqual([]);
    unlinkTmpCompanions(DIRS, 'ocr-crash');
  });

  it("E3 composeStage temp file (Phase 4, conversion.test.ts): the first compose writes [EXAMPLE] md M1 to p.md.tmp; a second compose over MAX_INDEX_MD_BYTES writes only to p.md.tmp + '.ocr' -> p.md.tmp bytes equal M1 and p.md.tmp.ocr does not exist afterwards", async () => {
    second = 'over_cap_bytes';
    const writes: string[] = [];
    const real = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementation(((f: fs.PathOrFileDescriptor, d: string | NodeJS.ArrayBufferView, o?: fs.WriteFileOptions) => {
      writes.push(String(f));
      return real(f, d, o);
    }) as typeof fs.writeFileSync);
    const { out } = await convert('ocr-e3');
    if (out.status !== 'ok') throw new Error(out.status);
    // the md tmp is written once (first compose); nothing else writes p.md.tmp
    expect(writes.filter((f) => f === out.paths.md.tmp)).toHaveLength(1);
    expect(read(out.paths.md.tmp)).toBe(M1(out.nonce));
    expect(fs.existsSync(`${out.paths.md.tmp}.ocr`)).toBe(false);
    unlinkTmpCompanions(DIRS, 'ocr-e3');
  });

  it("A08 composeStage temp files (Phase 4, conversion.test.ts): after an ok and after a failed second compose, p.md.tmp and p.staging.tmp are byte-equal and neither p.md.tmp + '.ocr' nor p.staging.tmp + '.ocr' exists; unlinkTmpCompanions removes a planted p.md.tmp + '.ocr' and p.staging.tmp + '.ocr'", async () => {
    for (const mode of ['ok', 'crash'] as const) {
      second = mode;
      const name = `ocr-a08-${mode}`;
      const { out } = await convert(name);
      if (out.status !== 'ok') throw new Error(out.status);
      expect(fs.readFileSync(out.paths.md.tmp).equals(fs.readFileSync(out.paths.staging.tmp))).toBe(true);
      for (const f of ocrFiles(name)) expect(fs.existsSync(f)).toBe(false);
      unlinkTmpCompanions(DIRS, name);
    }
    const planted = ocrFiles('ocr-planted');
    fs.mkdirSync(DIRS.cacheDir, { recursive: true });
    fs.mkdirSync(DIRS.stagingDir, { recursive: true });
    for (const f of planted) fs.writeFileSync(f, '[EXAMPLE]');
    unlinkTmpCompanions(DIRS, 'ocr-planted');
    for (const f of planted) expect(fs.existsSync(f)).toBe(false);
  });

  it('TIER 1 item 4: a throw on the second rename ends composeStage with an error: nothing committed, no half-updated pair, neither .ocr file remains', async () => {
    const real = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
      if (String(from).endsWith(`${path.sep}staging${path.sep}ocr-rename.md.tmp.ocr`)) throw new Error('EIO');
      return real(from, to);
    }) as typeof fs.renameSync);
    await expect(convert('ocr-rename')).rejects.toThrow(OCR_RENAME_ERROR);
    const p = swapPaths(DIRS, 'ocr-rename');
    for (const f of [p.md.tmp, p.staging.tmp, p.sidecar.tmp, p.md.final, p.staging.final, ...ocrFiles('ocr-rename')]) {
      expect(fs.existsSync(f), f).toBe(false);
    }
  });
});
