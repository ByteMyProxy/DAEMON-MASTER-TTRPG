// #423 Phase 1 (plan .omc/02_plans/resolved/issue-423.md): the page-text child. PDFs are generated with mupdf, with
// invented text.
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as mupdf from 'mupdf';
import {
  cleanPageText,
  collectPages,
  handlePageTextRequest,
  isValidPageTextReply,
  runPageTextChild,
  type PageTextRequest,
} from './pagetext.child.js';
import { CAP_VALUES, PAGETEXT_MAX_TEXT_BYTES, TEXTLAYER_RSS_CAP_BYTES, assertCapInvariants } from '../recovery/caps.js';

// ToUnicode CMap for font F2: code '|' (0x7C) -> U+2028 (the trick of textlayer/extract.test.ts).
const CMAP = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /DMTest def '
  + '1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <7C> <2028> endbfchar '
  + 'endcmap CMapName currentdict /CMap defineresource pop end end';

function makePdf(pages: string[], saveOptions = ''): Buffer {
  const doc = new mupdf.PDFDocument();
  const f1 = doc.addSimpleFont(new mupdf.Font('Helvetica'));
  const f2 = doc.addSimpleFont(new mupdf.Font('Helvetica'));
  f2.put('ToUnicode', doc.addStream(CMAP, {}));
  for (const content of pages) {
    const page = doc.addPage([0, 0, 612, 792], 0, { Font: { F1: f1, F2: f2 } }, content);
    doc.insertPage(-1, page);
  }
  return Buffer.from(doc.saveToBuffer(saveOptions).asUint8Array());
}

const text = (s: string, font = 'F1'): string => `BT /${font} 12 Tf 72 700 Td (${s}) Tj ET`;

let dir: string;
const file = (name: string, bytes: Buffer | string): string => {
  const p = path.join(dir, name); // nosemgrep: path-join-resolve-traversal -- test-local mkdtemp dir; names are literals in this file
  fs.writeFileSync(p, bytes);
  return p;
};
const req = (pdfPath: string, over: Partial<PageTextRequest> = {}): PageTextRequest => ({
  pdfPath, maxPages: 100, maxTextBytes: 1024 * 1024, ...over,
});

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pagetext-'));
});
afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('pagetext child (#423)', () => {
  it('2-page PDF ("Alpha page one" / "Bravo page two") -> ok, pages [1, 2], each text contains its phrase', async () => {
    const pdf = file('two.pdf', makePdf([text('Alpha page one'), text('Bravo page two')]));
    const r = await handlePageTextRequest(req(pdf));
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.pages.map((p) => p.page)).toEqual([1, 2]);
    expect(r.pages[0].text).toContain('Alpha page one');
    expect(r.pages[1].text).toContain('Bravo page two');
  });

  it("maxPages 1 -> { over_cap, pages }; maxTextBytes 5 -> { over_cap, text }; maxTextBytes over PAGETEXT_MAX_TEXT_BYTES -> rejected", async () => {
    const pdf = file('caps.pdf', makePdf([text('Alpha page one'), text('Bravo page two')]));
    expect(await handlePageTextRequest(req(pdf, { maxPages: 1 }))).toEqual({ status: 'over_cap', reason: 'pages' });
    expect(await handlePageTextRequest(req(pdf, { maxTextBytes: 5 }))).toEqual({ status: 'over_cap', reason: 'text' });
    expect(await handlePageTextRequest(req(pdf, { maxTextBytes: PAGETEXT_MAX_TEXT_BYTES + 1 }))).toEqual({ status: 'rejected' });
  });

  it('relative, .., non-.pdf, missing, directory named x.pdf and non-PDF-bytes paths -> rejected', async () => {
    const good = file('ok.pdf', makePdf([text('Alpha')]));
    const notPdf = file('notpdf.pdf', 'hello world, not a pdf');
    const garbage = file('garbage.pdf', '%PDF-1.7\n this is not a real pdf body');
    const txt = file('ok.txt', makePdf([text('Alpha')]));
    fs.mkdirSync(path.join(dir, 'x.pdf'));
    const cases = [
      'relative/ok.pdf',
      `${dir}/../${path.basename(dir)}/ok.pdf`,
      txt,
      path.join(dir, 'missing.pdf'),
      path.join(dir, 'x.pdf'),
      notPdf,
      garbage,
    ];
    for (const p of cases) expect(await handlePageTextRequest(req(p)), p).toEqual({ status: 'rejected' });
    expect(await handlePageTextRequest(null)).toEqual({ status: 'rejected' });
    expect(await handlePageTextRequest({ pdfPath: good, maxPages: 0, maxTextBytes: 10 })).toEqual({ status: 'rejected' });
  });

  it('a password-protected PDF -> rejected', async () => {
    const pdf = file('enc.pdf', makePdf([text('Secret')], 'encrypt=aes-256,user-password=u1,owner-password=o1'));
    expect(await handlePageTextRequest(req(pdf))).toEqual({ status: 'rejected' });
  });

  it('control chars: a page whose text holds U+2028 yields a newline there; cleanPageText normalises separators and controls', async () => {
    const pdf = file('sep.pdf', makePdf([text('ab|cd', 'F2')]));
    const r = await handlePageTextRequest(req(pdf));
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.pages[0].text).not.toMatch(/[\u2028\u2029]/);
    expect(r.pages[0].text).toContain('ab\ncd');
    expect(cleanPageText('a\u2028b\u0085c\vd\fe\rf\u0001g')).toBe('a\nb\nc\nd\ne\nf g');
    expect(cleanPageText('x\r\ny\u2029z\tw\u009f')).toBe('x\ny\nz\tw ');
  });

  it('collectPages: 1 of 2 pages throwing -> ok with that page empty; 3 of 10 throwing -> rejected', () => {
    const r = collectPages(2, (i) => { if (i === 1) throw new Error('bad page'); return 'one'; }, 1000);
    expect(r).toEqual({ status: 'ok', pages: [{ page: 1, text: 'one' }, { page: 2, text: '', failed: true }] });
    const bad = new Set([2, 5, 7]);
    expect(collectPages(10, (i) => { if (bad.has(i)) throw new Error('bad'); return 'p'; }, 1000)).toEqual({ status: 'rejected' });
  });

  it('runPageTextChild through a real child returns the same ok reply', async () => {
    const pdf = file('child.pdf', makePdf([text('Alpha page one'), text('Bravo page two')]));
    const inProc = await handlePageTextRequest(req(pdf));
    const viaChild = await runPageTextChild(req(pdf), { isolated: { log: () => {} } });
    expect(viaChild).toEqual(inProc);
  }, 60_000);

  it('reply check: out-of-order pages, too many pages, unknown over_cap reason, partial status, over-byte text -> invalid', () => {
    const r = req('/x/a.pdf', { maxPages: 2, maxTextBytes: 4 });
    expect(isValidPageTextReply({ status: 'ok', pages: [{ page: 1, text: 'a' }, { page: 2, text: 'b' }] }, r)).toBe(true);
    expect(isValidPageTextReply({ status: 'ok', pages: [{ page: 2, text: 'a' }, { page: 1, text: 'b' }] }, r)).toBe(false);
    expect(isValidPageTextReply({ status: 'ok', pages: [1, 2, 3].map((page) => ({ page, text: '' })) }, r)).toBe(false);
    expect(isValidPageTextReply({ status: 'over_cap', reason: 'x' }, r)).toBe(false);
    expect(isValidPageTextReply({ status: 'over_cap', reason: 'text' }, r)).toBe(true);
    expect(isValidPageTextReply({ status: 'partial', reason: 'crash' }, r)).toBe(false);
    expect(isValidPageTextReply({ status: 'ok', pages: [{ page: 1, text: 'abcde' }] }, r)).toBe(false);
  });

  it('source check: pagetext.child.ts has no top-level value import of mupdf', () => {
    const src = fs.readFileSync(new URL('./pagetext.child.ts', import.meta.url), 'utf8');
    const lines = src.split('\n').filter((l) => /^import\b/.test(l) && /['"]mupdf['"]/.test(l));
    expect(lines.every((l) => /^import type\b/.test(l))).toBe(true);
    expect(src).not.toMatch(/^import[^\n]*from 'mupdf'/m);
  });

  it('assertion 16: page-text RSS above the text-layer RSS throws', () => {
    expect(() => assertCapInvariants({ ...CAP_VALUES, PAGETEXT_RSS_CAP_BYTES: TEXTLAYER_RSS_CAP_BYTES + 1 })).toThrow(/assertion 16/);
    expect(() => assertCapInvariants(CAP_VALUES)).not.toThrow();
  });
});
