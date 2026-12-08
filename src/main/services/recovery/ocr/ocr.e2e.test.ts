// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 6): end to end on a synthetic [EXAMPLE] PDF whose pictures
// have no text layer. Real children (text layer, compose, OCR with mupdf + tesseract.js), a Docling stand-in that
// reports one picture region per image, the real store and MarkdownExtractor. Invariants only (A11): never an exact
// OCR string. No RTG text, no book pixels.
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { BroadcastChannel } from 'worker_threads';
import { DatabaseService } from '../../database/sqlite.js';
import { MarkdownExtractor } from '../../markdown/MarkdownExtractor.js';
import { DIRS, pdfStoreFor } from '../../sourcebooks/importPipeline.js';
import { convertAndCompose, unlinkTmpCompanions } from '../../sourcebooks/conversion.js';
import type { PdfConverter } from '../../pdf/PdfConverter.js';
import { regionId } from '../codec.js';
import { picToken, type PictureRegion } from '../types.js';
import { artPixmap, buildRasterPdf, scatteredPixmap, tablePixmap } from './__fixtures__/rasterPdf.js';
import { OCR_OFFLINE_CHANNEL } from './config.js';
import { ocrMappings } from './ocrStore.js';
import { OCR_ENGINE_KEY } from './version.js';

const DATA_DIR = process.env.DATA_DIR!;
let db: DatabaseService;
let stubCalls = 0;
let channel: BroadcastChannel;

beforeAll(() => {
  db = new DatabaseService(path.join(DATA_DIR, 'ocr-e2e.sqlite'));
  channel = new BroadcastChannel(OCR_OFFLINE_CHANNEL);
  channel.onmessage = () => {
    stubCalls++;
  };
});
afterAll(() => {
  channel.close();
  db.close();
});

describe('OCR end to end (Phase 6)', () => {
  it('a rasterised [EXAMPLE] table is recovered as an OCR block; synthetic art and a scattered-label map-like image are skipped without an engine run; the fetch stub is never called', async () => {
    const { pdf, regions } = buildRasterPdf([
      { images: [{ pix: tablePixmap(), x: 40, y: 40 }] },
      { images: [{ pix: artPixmap(), x: 40, y: 40 }, { pix: scatteredPixmap(), x: 300, y: 300 }] },
    ]);
    const sha = createHash('sha256').update(pdf).digest('hex');
    const pics: PictureRegion[] = regions.flat().map((r, i) => ({
      id: regionId(sha, r.page, r.bbox, i), page: r.page, ordinal: i, bbox: r.bbox, pageSize: [6120, 7920], placement: 'token', error: null,
    }));
    const [table, art, map] = pics;
    const pageSizes = [{ page: 1, width: 6120, height: 7920 }, { page: 2, width: 6120, height: 7920 }];
    const markdown = ['# [EXAMPLE] Raster Book', '', '## Page 1', '', 'intro words', '', picToken(table.id), '', '## Page 2', '', picToken(art.id), '',
      picToken(map.id), ''].join('\n');
    const converter = {
      kind: 'docling-http',
      convert: async (_f: string, o: { onChunk?: Function }) => {
        if (o.onChunk) await o.onChunk(pdf, 0, pics, pageSizes);
        return { markdown, imagePageAnalysis: [], regions: pics, pageSizes, chunkMeta: [] };
      },
    } as unknown as PdfConverter;
    fs.mkdirSync(process.env.UPLOAD_TEMP_DIR!, { recursive: true });
    const pdfPath = path.join(process.env.UPLOAD_TEMP_DIR!, 'raster-example.pdf');
    fs.writeFileSync(pdfPath, pdf);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const before = stubCalls;
    const name = 'raster-example';
    // #437: the import's placeholder row (as `freshImportPlaceholder`): the OCR pass's live() requires it
    const id = crypto.randomUUID();
    db.getDatabase().prepare(
      `INSERT INTO documents (id, scope, source_name, filename, file_size_bytes, uploaded_at, status)
       VALUES (?, 'global', ?, 'raster-example.pdf', 1, '2026-12-08T00:00:00.000Z', 'uploaded')`,
    ).run(id, name);
    try {
      const out = await convertAndCompose({ db, dirs: DIRS, pdfStore: pdfStoreFor(db), converter, log: () => undefined }, {
        id, name, pdfPath, pdfSha: sha, carry: null,
      });
      if (out.status !== 'ok') throw new Error(`conversion ${out.status}`);
      const md = fs.readFileSync(out.paths.md.tmp, 'utf8');
      expect(md).toContain('[Recovered text (OCR), PDF p.1, low confidence]');
      expect(md).toMatch(/alpha/i);
      expect(md).toMatch(/beta/i);
      expect(md.split('\n').some((l) => /^\|( *:?-{3,}:? *\|)+$/.test(l))).toBe(false);
      expect(fs.readFileSync(out.paths.staging.tmp, 'utf8')).toBe(md);
      expect(out.sidecar.counts).toMatchObject({ text_ocr: 1 });

      const m = ocrMappings(db.getDatabase(), sha, OCR_ENGINE_KEY);
      expect(m.get(table.id)).toMatchObject({ verdict: 'candidate', hasResult: true });
      expect(m.get(art.id)?.verdict).toBe('art');
      expect(m.get(map.id)?.verdict).toBe('map_like');
      const status = db.getDatabase().prepare('SELECT status FROM region_ocr_results r JOIN region_ocr_regions m ON m.crop_hash = r.crop_hash WHERE m.region_id = ?').get(table.id);
      expect(status).toEqual({ status: 'accepted' });

      const extractor = new MarkdownExtractor(db);
      const { chunks } = await extractor.processUpload('global', null, name, out.paths.md.tmp, `${name}.md`, Buffer.byteLength(md), undefined, {
        blockNonce: out.nonce, markdownText: md,
      });
      expect(chunks.some((c) => /alpha/i.test(c.content))).toBe(true);

      await new Promise((r) => setTimeout(r, 100));
      expect(stubCalls).toBe(before);
      expect(fetchSpy).not.toHaveBeenCalled();
      unlinkTmpCompanions(DIRS, name);
    } finally {
      fetchSpy.mockRestore();
      pdfStoreFor(db).release(sha);
    }
  }, 60_000);
});
