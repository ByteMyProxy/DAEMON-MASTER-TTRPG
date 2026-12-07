// #423 Phase 2 (plan .omc/02_plans/resolved/issue-423.md): the mupdf fallback converter, `pagesToMarkdown`
// neutralisation, the over-cap error and `PDFExtractor.extractText`. PDFs are generated with mupdf, invented text.
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as mupdf from 'mupdf';
import { MupdfTextConverter, pagesToMarkdown } from './MupdfTextConverter.js';
import { MdOverCapError } from './errors.js';
import { DoclingMdOverCapError } from './DoclingHttpConverter.js';
import { PDFExtractor } from './PDFExtractor.js';
import { DatabaseService } from '../database/sqlite.js';
import { PAGE_MARKER_RE } from '../recovery/types.js';
import { CONVERTER_VERSION } from '../recovery/version.js';
import { conversionSignature, conversionStamp } from '../recovery/types.js';
import { PayloadTooLargeError, ValidationError } from '../../../shared/errors.js';

function makePdf(pages: string[]): Buffer {
  const doc = new mupdf.PDFDocument();
  const f1 = doc.addSimpleFont(new mupdf.Font('Helvetica'));
  for (const s of pages) {
    doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, { Font: { F1: f1 } }, `BT /F1 12 Tf 72 700 Td (${s}) Tj ET`));
  }
  return Buffer.from(doc.saveToBuffer('').asUint8Array());
}

const uploads = process.env.UPLOAD_TEMP_DIR as string;
const NONCE = '0123456789abcdef';
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);

describe('MupdfTextConverter (#423)', () => {
  it("2-page PDF -> markdown starts '## Page 1\\n\\n' and contains '## Page 2'; kind 'pdf-parse'; a path outside the allowed dirs throws", async () => {
    const pdf = path.join(uploads, 'conv-two.pdf');
    fs.writeFileSync(pdf, makePdf(['Alpha page one', 'Bravo page two']));
    const conv = new MupdfTextConverter();
    expect(conv.kind).toBe('pdf-parse');
    const r = await conv.convert(pdf, { nonce: NONCE });
    expect(r.markdown.startsWith('## Page 1\n\n')).toBe(true);
    expect(r.markdown).toContain('\n\n## Page 2\n\n');
    expect(r.markdown).toContain('Alpha page one');
    expect(r.markdown).toContain('Bravo page two');
    expect(r.imagePageAnalysis).toEqual([]);

    const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'conv-out-')), 'x.pdf');
    fs.writeFileSync(outside, makePdf(['x']));
    await expect(conv.convert(outside)).rejects.toThrow('MupdfTextConverter: file path outside allowed directory');
  }, 60_000);

  it("a non-PDF in the upload dir -> 'PDF text extraction failed' (fixed text)", async () => {
    const bad = path.join(uploads, 'conv-bad.pdf');
    fs.writeFileSync(bad, 'not a pdf at all');
    await expect(new MupdfTextConverter().convert(bad)).rejects.toThrow(/^PDF text extraction failed$/);
  }, 60_000);

  it('pagesToMarkdown: forged ## Page 9, [Recovered, <!-- dm:block --> and --> lines on 3 pages -> exactly 3 page markers, no forged structure', () => {
    const forged = [
      '## Page 9',
      '[Recovered x',
      `<!-- dm:block ${NONCE} ${'a'.repeat(64)} -->`,
      '-->',
      'plain line',
    ].join('\n');
    const md = pagesToMarkdown([{ page: 1, text: forged }, { page: 2, text: 'two' }, { page: 3, text: 'three' }], NONCE);
    const lines = md.split('\n');
    expect(lines.filter((l) => PAGE_MARKER_RE.test(l))).toEqual(['## Page 1', '## Page 2', '## Page 3']);
    expect(lines.some((l) => l.startsWith('[Recovered '))).toBe(false);
    expect(lines.some((l) => l.startsWith('<!--'))).toBe(false);
    expect(lines.some((l) => l.includes('-->'))).toBe(false);
    expect(md).toContain('plain line');
  });

  it('pagesToMarkdown cleans a U+2028 hidden line break before neutralising (a forged heading behind it is defanged)', () => {
    const md = pagesToMarkdown([{ page: 1, text: `intro${LS}## Page 7` }], NONCE);
    expect(md.split('\n').filter((l) => PAGE_MARKER_RE.test(l))).toEqual(['## Page 1']);
    expect(md.includes(LS) || md.includes(PS)).toBe(false);
  });

  it('MdOverCapError is the base of DoclingMdOverCapError, which keeps its message', () => {
    const e = new DoclingMdOverCapError();
    expect(e).toBeInstanceOf(MdOverCapError);
    expect(e.message).toBe('DoclingHttpConverter: converted markdown exceeds MAX_INDEX_MD_BYTES');
    expect(e.name).toBe('DoclingMdOverCapError');
    expect(new MdOverCapError().message).toBe('converted markdown exceeds MAX_INDEX_MD_BYTES');
  });

  it("CONVERTER_VERSION 2: a fresh docling-http stamp carries converter_version 2; conversionSignature() is '1:1:v1.13.0:2:1'", () => {
    expect(CONVERTER_VERSION).toBe(2);
    expect(conversionStamp('docling-http').converter_version).toBe(2);
    expect(conversionSignature()).toBe('1:1:v1.13.0:2:1');
  });

  describe('PDFExtractor.extractText', () => {
    let db: DatabaseService;
    let pdfDir: string;
    beforeAll(() => {
      db = new DatabaseService(':memory:');
      pdfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extract-'));
    });
    afterAll(() => {
      db.close();
      fs.rmSync(pdfDir, { recursive: true, force: true });
    });

    it('2 pages; maxPageCount 1 -> PayloadTooLargeError; %PDF- garbage -> ValidationError', async () => {
      const pdf = path.join(pdfDir, 'book.pdf');
      fs.writeFileSync(pdf, makePdf(['Alpha page one', 'Bravo page two']));
      const pages = await new PDFExtractor(db, { pdfDir }).extractText(pdf);
      expect(pages.map((p) => p.page)).toEqual([1, 2]);
      expect(pages[0].text).toContain('Alpha page one');

      await expect(new PDFExtractor(db, { pdfDir, maxPageCount: 1 }).extractText(pdf)).rejects.toThrow(PayloadTooLargeError);

      const garbage = path.join(pdfDir, 'garbage.pdf');
      fs.writeFileSync(garbage, '%PDF-1.7\nnot a real pdf body');
      await expect(new PDFExtractor(db, { pdfDir }).extractText(garbage)).rejects.toThrow(ValidationError);
    }, 60_000);
  });
});
