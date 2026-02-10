import pdfParse from 'pdf-parse';
import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import path from 'path';
import fs from 'fs/promises';
import { DatabaseService } from '../database/sqlite.js';
import { validatePath } from '../../utils/json.js';
import {
  ValidationError,
  ConflictError,
  PayloadTooLargeError,
  NotFoundError
} from '../../../shared/errors.js';
import type { PDFDocument, TextChunk } from '../../../shared/types/rag.js';

export interface PDFExtractorConfig {
  pdfDir: string;
  maxFileSizeMB: number;
  maxPageCount: number;
  maxExtractedTextMB: number;
  chunkSize: number;       // chars (~512 tokens = ~2048 chars)
  chunkOverlap: number;    // chars (~64 tokens = ~256 chars)
}

const DEFAULT_CONFIG: PDFExtractorConfig = {
  pdfDir: './pdfs',
  maxFileSizeMB: 50,
  maxPageCount: 1000,
  maxExtractedTextMB: 10,
  chunkSize: 2048,
  chunkOverlap: 256,
};

export class PDFExtractor {
  private db: DatabaseService;
  private config: PDFExtractorConfig;

  constructor(db: DatabaseService, config?: Partial<PDFExtractorConfig>) {
    this.db = db;
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  // Validate uploaded file: check size, sanitize filename, verify PDF magic bytes from disk
  validateUpload(filePath: string, filename: string, fileSizeBytes: number): void {
    const maxBytes = this.config.maxFileSizeMB * 1024 * 1024;
    if (fileSizeBytes > maxBytes) {
      throw new PayloadTooLargeError(`File exceeds ${this.config.maxFileSizeMB}MB limit`);
    }

    // Sanitize filename
    if (!filename || filename.length > 255) {
      throw new ValidationError('Invalid filename');
    }
    if (filename.includes('/') || filename.includes('\\') || filename.includes('..') || filename.includes('\0')) {
      throw new ValidationError('Filename contains invalid characters');
    }
  }

  // Validate PDF magic bytes (must be called with file buffer, not whole file)
  validateMagicBytes(buffer: Buffer): void {
    const magic = buffer.subarray(0, 5).toString('ascii');
    if (magic !== '%PDF-') {
      throw new ValidationError('File is not a valid PDF');
    }
  }

  // Compute SHA-256 hash for dedup
  async computeHash(filePath: string): Promise<string> {
    const fileBuffer = await fs.readFile(filePath);
    return crypto.createHash('sha256').update(fileBuffer).digest('hex');
  }

  // Check if PDF already uploaded for this campaign
  async checkDuplicate(campaignId: string, hash: string): Promise<PDFDocument | null> {
    const stmt = this.db.getDatabase().prepare(
      'SELECT * FROM pdf_documents WHERE campaign_id = ? AND file_hash = ?'
    );
    return (stmt.get(campaignId, hash) as PDFDocument) || null;
  }

  // Extract text from PDF with page boundaries using pagerender callback
  async extractText(filePath: string): Promise<Array<{ page: number; text: string }>> {
    const fileBuffer = await fs.readFile(filePath);
    this.validateMagicBytes(fileBuffer);

    const pages: Array<{ page: number; text: string }> = [];
    let pageNum = 0;

    const maxPages = this.config.maxPageCount;
    await pdfParse(fileBuffer, {
      pagerender: async (pageData) => {
        pageNum++;
        if (pageNum > maxPages) {
          throw new PayloadTooLargeError(
            `PDF exceeds ${maxPages} page limit`
          );
        }
        const textContent = await pageData.getTextContent();
        const text = textContent.items.map((item: { str: string }) => item.str).join(' ');
        pages.push({ page: pageNum, text });
        return text;
      }
    });

    // Enforce text size limit
    const totalTextSize = pages.reduce((sum, p) => sum + p.text.length, 0);
    const maxTextBytes = this.config.maxExtractedTextMB * 1024 * 1024;
    if (totalTextSize > maxTextBytes) {
      throw new PayloadTooLargeError(
        `Extracted text exceeds ${this.config.maxExtractedTextMB}MB limit`
      );
    }

    return pages;
  }

  // Split extracted text into overlapping chunks
  chunkText(documentId: string, pages: Array<{ page: number; text: string }>): TextChunk[] {
    // Build full text with page boundary tracking
    const fullText = pages.map(p => p.text).join('\n');
    if (fullText.trim().length === 0) return [];

    // Build page offset map for tracking page numbers per character position
    const pageOffsets: Array<{ start: number; end: number; page: number }> = [];
    let offset = 0;
    for (const p of pages) {
      pageOffsets.push({ start: offset, end: offset + p.text.length, page: p.page });
      offset += p.text.length + 1; // +1 for newline
    }

    const chunks: TextChunk[] = [];
    let chunkStart = 0;
    let chunkIndex = 0;

    while (chunkStart < fullText.length) {
      const chunkEnd = Math.min(chunkStart + this.config.chunkSize, fullText.length);
      const content = fullText.slice(chunkStart, chunkEnd);

      // Find page_start and page_end for this chunk
      let pageStart = 1;
      let pageEnd = 1;
      for (const po of pageOffsets) {
        if (chunkStart >= po.start && chunkStart < po.end) pageStart = po.page;
        if (chunkEnd > po.start && chunkEnd <= po.end) pageEnd = po.page;
        if (chunkEnd > po.start) pageEnd = po.page;
      }

      chunks.push({
        id: uuidv4(),
        document_id: documentId,
        chunk_index: chunkIndex,
        content,
        page_start: pageStart,
        page_end: pageEnd,
        token_count: Math.ceil(content.length / 4), // rough estimate: 1 token ~ 4 chars
      });

      chunkIndex++;

      // Advance with overlap
      const advance = this.config.chunkSize - this.config.chunkOverlap;
      chunkStart += advance;

      // Avoid infinite loop on very small texts
      if (advance <= 0) break;
    }

    return chunks;
  }

  // Update document status in database
  private updateStatus(documentId: string, status: string, errorMessage?: string): void {
    const stmt = this.db.getDatabase().prepare(
      'UPDATE pdf_documents SET status = ?, error_message = ? WHERE id = ?'
    );
    stmt.run(status, errorMessage || null, documentId);
  }

  // Store PDF file (move from temp to permanent) and create database record
  async storePDF(
    campaignId: string,
    tempFilePath: string,
    originalFilename: string,
    fileSizeBytes: number
  ): Promise<PDFDocument> {
    this.validateUpload(tempFilePath, originalFilename, fileSizeBytes);

    const hash = await this.computeHash(tempFilePath);
    const existing = await this.checkDuplicate(campaignId, hash);
    if (existing) {
      // Clean up temp file
      await fs.unlink(tempFilePath).catch(() => {});
      throw new ConflictError('Duplicate PDF: this file has already been uploaded for this campaign');
    }

    const docId = uuidv4();
    const now = new Date().toISOString();

    // Move file to permanent storage with UUID filename (always .pdf)
    await fs.mkdir(this.config.pdfDir, { recursive: true });
    const permanentPath = path.join(this.config.pdfDir, `${docId}.pdf`);
    validatePath(permanentPath, this.config.pdfDir);
    await fs.copyFile(tempFilePath, permanentPath);
    await fs.unlink(tempFilePath).catch(() => {});

    const document: PDFDocument = {
      id: docId,
      campaign_id: campaignId,
      filename: originalFilename,
      file_hash: hash,
      page_count: 0,
      file_size_bytes: fileSizeBytes,
      uploaded_at: now,
      status: 'uploaded',
      error_message: null,
    };

    const stmt = this.db.getDatabase().prepare(`
      INSERT INTO pdf_documents (
        id, campaign_id, filename, file_hash, page_count, file_size_bytes,
        uploaded_at, status, error_message
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      document.id, document.campaign_id, document.filename, document.file_hash,
      document.page_count, document.file_size_bytes, document.uploaded_at,
      document.status, document.error_message
    );

    return document;
  }

  // Store chunks in database (batch insert)
  storeChunks(documentId: string, chunks: TextChunk[]): void {
    const stmt = this.db.getDatabase().prepare(`
      INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    const insertMany = this.db.getDatabase().transaction((chunkList: TextChunk[]) => {
      for (const chunk of chunkList) {
        stmt.run(
          chunk.id, chunk.document_id, chunk.chunk_index,
          chunk.content, chunk.page_start, chunk.page_end, chunk.token_count
        );
      }
    });

    insertMany(chunks);
  }

  // Full pipeline: store -> extract -> chunk -> store chunks
  async processUpload(
    campaignId: string,
    tempFilePath: string,
    originalFilename: string,
    fileSizeBytes: number
  ): Promise<{ document: PDFDocument; chunks: TextChunk[] }> {
    const document = await this.storePDF(campaignId, tempFilePath, originalFilename, fileSizeBytes);
    const permanentPath = path.join(this.config.pdfDir, `${document.id}.pdf`);

    try {
      // Extract text
      this.updateStatus(document.id, 'extracting');
      const pages = await this.extractText(permanentPath);

      // Update page count
      this.db.getDatabase().prepare(
        'UPDATE pdf_documents SET page_count = ? WHERE id = ?'
      ).run(pages.length, document.id);

      // Chunk text
      this.updateStatus(document.id, 'chunking');
      const chunks = this.chunkText(document.id, pages);

      // Store chunks
      this.storeChunks(document.id, chunks);
      this.updateStatus(document.id, 'ready');

      return { document: { ...document, page_count: pages.length, status: 'ready' }, chunks };
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : 'Unknown error';
      const sanitizedMessage = rawMessage.replace(/\/[^\s]+/g, '[path]').slice(0, 200);
      this.updateStatus(document.id, 'error', sanitizedMessage);
      throw error;
    }
  }

  // Get document by ID
  async getDocument(documentId: string): Promise<PDFDocument | null> {
    const stmt = this.db.getDatabase().prepare(
      'SELECT * FROM pdf_documents WHERE id = ?'
    );
    return (stmt.get(documentId) as PDFDocument) || null;
  }

  // List documents for a campaign
  async listDocuments(campaignId: string): Promise<PDFDocument[]> {
    const stmt = this.db.getDatabase().prepare(
      'SELECT * FROM pdf_documents WHERE campaign_id = ? ORDER BY uploaded_at DESC'
    );
    return stmt.all(campaignId) as PDFDocument[];
  }

  // Get chunks for a document
  async getChunks(documentId: string): Promise<TextChunk[]> {
    const stmt = this.db.getDatabase().prepare(
      'SELECT * FROM text_chunks WHERE document_id = ? ORDER BY chunk_index ASC'
    );
    return stmt.all(documentId) as TextChunk[];
  }

  // Delete document, associated chunks (via cascade), and disk file
  async deleteDocument(documentId: string): Promise<void> {
    const doc = await this.getDocument(documentId);
    if (!doc) {
      throw new NotFoundError('Document');
    }

    // Delete database record (cascades to text_chunks)
    this.db.getDatabase().prepare(
      'DELETE FROM pdf_documents WHERE id = ?'
    ).run(documentId);

    // Delete file from disk (always stored as .pdf)
    const filePath = path.join(this.config.pdfDir, `${documentId}.pdf`);
    await fs.unlink(filePath).catch(() => {});
  }
}
