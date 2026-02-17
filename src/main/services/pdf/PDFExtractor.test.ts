import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PDFExtractor } from './PDFExtractor.js';
import { DatabaseService } from '../database/sqlite.js';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';

const TEST_DB_DIR = './test-data-pdf';
const TEST_DB = path.join(TEST_DB_DIR, 'test.sqlite');
const TEST_PDF_DIR = path.join(TEST_DB_DIR, 'pdfs');
const TEST_TEMP_DIR = path.join(TEST_DB_DIR, 'temp');

// Minimal valid PDF buffer
const MINIMAL_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n' +
  '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
  '3 0 obj<</Type/Page/MediaBox[0 0 612 792]/Parent 2 0 R>>endobj\n' +
  'xref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n' +
  '0000000058 00000 n \n0000000115 00000 n \n' +
  'trailer<</Size 4/Root 1 0 R>>\nstartxref\n190\n%%EOF'
);

let db: DatabaseService;
let extractor: PDFExtractor;

beforeEach(async () => {
  if (fs.existsSync(TEST_DB_DIR)) {
    fs.rmSync(TEST_DB_DIR, { recursive: true });
  }
  fs.mkdirSync(TEST_TEMP_DIR, { recursive: true });

  db = new DatabaseService(TEST_DB);

  // Create a campaign for FK reference
  db.getDatabase().prepare(
    'INSERT INTO campaigns (id, name, created_at, tone, corpo_heat_decay, reputation_base) VALUES (?, ?, ?, ?, ?, ?)'
  ).run('camp-1', 'Test Campaign', new Date().toISOString(), 'gritty', 0.1, 0);

  extractor = new PDFExtractor(db, {
    pdfDir: TEST_PDF_DIR,
    maxFileSizeMB: 1,
    maxPageCount: 100,
    maxExtractedTextMB: 1,
    chunkSize: 100,
    chunkOverlap: 20,
  });
});

afterEach(() => {
  db.close();
  if (fs.existsSync(TEST_DB_DIR)) {
    fs.rmSync(TEST_DB_DIR, { recursive: true });
  }
});

describe('PDFExtractor - validation', () => {
  it('rejects files exceeding size limit', () => {
    expect(() => {
      extractor.validateUpload('/tmp/test.pdf', 'test.pdf', 2 * 1024 * 1024);
    }).toThrow('exceeds');
  });

  it('accepts files within size limit', () => {
    expect(() => {
      extractor.validateUpload('/tmp/test.pdf', 'test.pdf', 500 * 1024);
    }).not.toThrow();
  });

  it('rejects filenames with path separators', () => {
    expect(() => {
      extractor.validateUpload('/tmp/test.pdf', '../etc/passwd', 1024);
    }).toThrow('invalid characters');
  });

  it('rejects filenames with null bytes', () => {
    expect(() => {
      extractor.validateUpload('/tmp/test.pdf', 'test\0.pdf', 1024);
    }).toThrow('invalid characters');
  });

  it('rejects filenames with backslash', () => {
    expect(() => {
      extractor.validateUpload('/tmp/test.pdf', 'test\\.pdf', 1024);
    }).toThrow('invalid characters');
  });

  it('rejects filenames exceeding 255 characters', () => {
    const longName = 'a'.repeat(256) + '.pdf';
    expect(() => {
      extractor.validateUpload('/tmp/test.pdf', longName, 1024);
    }).toThrow('Invalid filename');
  });

  it('rejects non-PDF magic bytes', () => {
    const notPdf = Buffer.from('NOT A PDF FILE');
    expect(() => {
      extractor.validateMagicBytes(notPdf);
    }).toThrow('not a valid PDF');
  });

  it('accepts valid PDF magic bytes', () => {
    expect(() => {
      extractor.validateMagicBytes(MINIMAL_PDF);
    }).not.toThrow();
  });
});

describe('PDFExtractor - hash and dedup', () => {
  it('computes consistent SHA-256 hash', async () => {
    const tempPath = path.join(TEST_TEMP_DIR, 'test.pdf');
    await fsp.writeFile(tempPath, MINIMAL_PDF);

    const hash1 = await extractor.computeHash(tempPath);
    const hash2 = await extractor.computeHash(tempPath);

    expect(hash1).toBe(hash2);
    expect(hash1).toHaveLength(64); // SHA-256 hex
  });

  it('detects duplicate PDF upload for same campaign', async () => {
    const tempPath1 = path.join(TEST_TEMP_DIR, 'test1.pdf');
    const tempPath2 = path.join(TEST_TEMP_DIR, 'test2.pdf');
    await fsp.writeFile(tempPath1, MINIMAL_PDF);
    await fsp.writeFile(tempPath2, MINIMAL_PDF);

    await extractor.storePDF('campaign', 'camp-1', null, tempPath1, 'test.pdf', MINIMAL_PDF.length);

    await expect(
      extractor.storePDF('campaign', 'camp-1', null, tempPath2, 'test.pdf', MINIMAL_PDF.length)
    ).rejects.toThrow('Duplicate PDF');
  });
});

describe('PDFExtractor - chunking', () => {
  it('chunks text into overlapping segments', () => {
    const pages = [
      { page: 1, text: 'A'.repeat(150) },
      { page: 2, text: 'B'.repeat(150) },
    ];

    const chunks = extractor.chunkText('doc-1', pages);

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0].chunk_index).toBe(0);
    expect(chunks[0].page_start).toBe(1);
    expect(chunks[0].document_id).toBe('doc-1');

    // Each chunk should have content
    for (const chunk of chunks) {
      expect(chunk.content.length).toBeGreaterThan(0);
      expect(chunk.id).toBeTruthy();
      expect(chunk.token_count).toBeGreaterThan(0);
    }
  });

  it('returns empty array for empty text', () => {
    const pages = [{ page: 1, text: '' }];
    const chunks = extractor.chunkText('doc-1', pages);
    expect(chunks).toHaveLength(0);
  });

  it('handles single-page text shorter than chunk size', () => {
    const pages = [{ page: 1, text: 'Short text' }];
    const chunks = extractor.chunkText('doc-1', pages);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].page_start).toBe(1);
    expect(chunks[0].page_end).toBe(1);
  });
});

describe('PDFExtractor - database CRUD', () => {
  it('stores and retrieves PDF document record', async () => {
    const tempPath = path.join(TEST_TEMP_DIR, 'test.pdf');
    await fsp.writeFile(tempPath, MINIMAL_PDF);

    const doc = await extractor.storePDF('campaign', 'camp-1', null, tempPath, 'test.pdf', MINIMAL_PDF.length);

    expect(doc.id).toBeTruthy();
    expect(doc.campaign_id).toBe('camp-1');
    expect(doc.filename).toBe('test.pdf');
    expect(doc.status).toBe('uploaded');

    const retrieved = await extractor.getDocument(doc.id);
    expect(retrieved).not.toBeNull();
    expect(retrieved!.filename).toBe('test.pdf');
  });

  it('lists documents for a campaign', async () => {
    const tempPath = path.join(TEST_TEMP_DIR, 'test.pdf');
    await fsp.writeFile(tempPath, MINIMAL_PDF);

    await extractor.storePDF('campaign', 'camp-1', null, tempPath, 'test.pdf', MINIMAL_PDF.length);

    const docs = await extractor.listDocuments('camp-1');
    expect(docs.length).toBe(1);
    expect(docs[0].campaign_id).toBe('camp-1');
  });

  it('stores file with UUID name on disk', async () => {
    const tempPath = path.join(TEST_TEMP_DIR, 'test.pdf');
    await fsp.writeFile(tempPath, MINIMAL_PDF);

    const doc = await extractor.storePDF('campaign', 'camp-1', null, tempPath, 'test.pdf', MINIMAL_PDF.length);

    const permanentPath = path.join(TEST_PDF_DIR, `${doc.id}.pdf`);
    const exists = fs.existsSync(permanentPath);
    expect(exists).toBe(true);
  });

  it('deletes document, chunks, and disk file', async () => {
    const tempPath = path.join(TEST_TEMP_DIR, 'test.pdf');
    await fsp.writeFile(tempPath, MINIMAL_PDF);

    const doc = await extractor.storePDF('campaign', 'camp-1', null, tempPath, 'test.pdf', MINIMAL_PDF.length);

    // Manually insert a chunk
    db.getDatabase().prepare(
      'INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('chunk-1', doc.id, 0, 'test content', 1, 1, 3);

    await extractor.deleteDocument(doc.id);

    const retrieved = await extractor.getDocument(doc.id);
    expect(retrieved).toBeNull();

    const chunks = await extractor.getChunks(doc.id);
    expect(chunks).toHaveLength(0);

    const permanentPath = path.join(TEST_PDF_DIR, `${doc.id}.pdf`);
    expect(fs.existsSync(permanentPath)).toBe(false);
  });

  it('throws NotFoundError when deleting nonexistent document', async () => {
    await expect(
      extractor.deleteDocument('nonexistent-id')
    ).rejects.toThrow('not found');
  });
});
