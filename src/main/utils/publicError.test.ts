// Issue #265 (Commit B of #258's plan, Phase B3): publicErrorMessage and the three service sites that persist
// documents.error_message, which unauthenticated endpoints return. None of the imported services value-imports
// server.js, so they are imported directly.
//
// Paths in fixtures deliberately contain spaces: the old mask /\/[^\s]+/g stopped at the first space and leaked the
// rest. Service-site harness: a temp dir from fs.mkdtempSync(path.join(os.tmpdir(), 'dm 258 b ')), a
// DatabaseService on <tmp>/test.sqlite, and the failing step forced with vi.spyOn on a collaborator that runs inside
// the persisting try (never on updateStatus: the catch itself calls it to write error_message).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { publicErrorMessage } from './publicError.js';
import { ValidationError } from '../../shared/errors.js';
import { DatabaseService } from '../services/database/sqlite.js';
import { MarkdownExtractor } from '../services/markdown/MarkdownExtractor.js';
import { PDFExtractor } from '../services/pdf/PDFExtractor.js';
import { VectorizationService } from '../services/rag/VectorizationService.js';
import type { ChromaDBService } from '../services/rag/chromadb.js';

describe('publicErrorMessage (#265 Phase B3)', () => {
  it('returns the AppError message for an AppError subclass', () => {
    expect(publicErrorMessage(new ValidationError('Invalid sourcebook path'), 'Fallback.')).toBe('Invalid sourcebook path');
  });

  it('slices an AppError message to 200 characters', () => {
    expect(publicErrorMessage(new ValidationError('x'.repeat(250)), 'Fallback.')).toHaveLength(200);
  });

  it('returns the fallback for a plain Error carrying a path with spaces', () => {
    const err = new Error("ENOENT: no such file or directory, open '/home/u/My Vault/a b.md'");
    expect(publicErrorMessage(err, 'Fallback.')).toBe('Fallback.');
  });

  it('returns the fallback for non-Error values', () => {
    expect(publicErrorMessage('/etc/passwd', 'Fallback.')).toBe('Fallback.');
    expect(publicErrorMessage(undefined, 'Fallback.')).toBe('Fallback.');
  });
});

describe('error_message service sites (#265 Phase B3)', () => {
  let tmp: string;
  let db: DatabaseService;
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dm 258 b ')); // note the spaces
    db = new DatabaseService(path.join(tmp, 'test.sqlite'));
    cleanups.push(() => { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    while (cleanups.length) cleanups.pop()!();
  });

  const errorMessageOf = (sourceName: string): string | null =>
    (db.getDatabase().prepare('SELECT error_message FROM documents WHERE source_name = ?').get(sourceName) as { error_message: string | null }).error_message;

  const markdownExtractor = () => new MarkdownExtractor(db, { maxFileSizeMB: 1, maxExtractedTextMB: 1, chunkSize: 100, chunkOverlap: 20 });

  const writeMd = () => {
    const file = path.join(tmp, 'up.md');
    fs.writeFileSync(file, '# Title\n\nSome body text for the document.\n');
    return file;
  };

  it('VectorizationService.vectorizeDocument failure persists the fixed message', async () => {
    // a real document + chunks first, via a successful markdown upload
    const md = markdownExtractor();
    const file = writeMd();
    const { document, chunks } = await md.processUpload('global', null, 'my-book', file, 'x.md', fs.statSync(file).size);
    const chroma = {
      isHealthy: vi.fn().mockResolvedValue(true),
      generateEmbeddings: vi.fn().mockResolvedValue([[0.1, 0.2, 0.3]]),
      addDocuments: vi.fn().mockRejectedValue(new Error(`connect ECONNREFUSED ${tmp}/sock et`)),
      getOrCreateCollection: vi.fn().mockResolvedValue({}),
    } as unknown as ChromaDBService;
    const svc = new VectorizationService(chroma, db);
    await expect(svc.vectorizeDocument({ scope: 'global', sourceName: 'my-book' }, document.id, chunks, 'x.md')).rejects.toThrow();
    const msg = errorMessageOf('my-book');
    expect(msg).toBe('Vectorization failed. See server logs for details.');
    expect(msg).not.toContain('dm 258 b');
  });

  it('PDFExtractor.processUpload failure persists the fixed message', async () => {
    const pdfBytes = Buffer.from(
      '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n' +
      '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
      '3 0 obj<</Type/Page/MediaBox[0 0 612 792]/Parent 2 0 R>>endobj\n' +
      'xref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n' +
      'trailer<</Size 4/Root 1 0 R>>\nstartxref\n190\n%%EOF');
    const file = path.join(tmp, 'x y.pdf');
    fs.writeFileSync(file, pdfBytes);
    const extractor = new PDFExtractor(db, { pdfDir: path.join(tmp, 'pdfs'), maxFileSizeMB: 1, maxPageCount: 100, maxExtractedTextMB: 1, chunkSize: 100, chunkOverlap: 20 });
    vi.spyOn(extractor as any, 'extractText').mockRejectedValue(new Error(`ENOENT: no such file or directory, open '${tmp}/x y.pdf'`));
    await expect(extractor.processUpload('global', null, 'my-pdf', file, 'x.pdf', pdfBytes.length)).rejects.toThrow();
    const msg = errorMessageOf('my-pdf');
    expect(msg).toBe('PDF processing failed. See server logs for details.');
    expect(msg).not.toContain('dm 258 b');
  });

  it('MarkdownExtractor.processUpload failure persists the fixed message', async () => {
    const extractor = markdownExtractor();
    vi.spyOn(extractor as any, 'parseSections').mockImplementation(() => {
      throw new Error(`EACCES: permission denied, open '${tmp}/x y.md'`);
    });
    const file = writeMd();
    await expect(extractor.processUpload('global', null, 'my-md', file, 'x.md', fs.statSync(file).size)).rejects.toThrow();
    const msg = errorMessageOf('my-md');
    expect(msg).toBe('Document processing failed. See server logs for details.');
    expect(msg).not.toContain('dm 258 b');
  });

  it('an AppError at a service site keeps its message', async () => {
    // parseSections runs inside the persisting try, after the document row exists. The UTF-8 and size checks that run
    // before the try never write error_message.
    const extractor = markdownExtractor();
    vi.spyOn(extractor as any, 'parseSections').mockImplementation(() => { throw new ValidationError('Synthetic step failure'); });
    const file = writeMd();
    await expect(extractor.processUpload('global', null, 'my-md2', file, 'x.md', fs.statSync(file).size)).rejects.toThrow();
    expect(errorMessageOf('my-md2')).toBe('Synthetic step failure');
  });
});
