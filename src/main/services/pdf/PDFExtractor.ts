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
import type { RAGDocument, TextChunk, DocumentScope } from '../../../shared/types/rag.js';
import { DocumentChunker, type Section } from '../../utils/chunking.js';
import { cutText } from '../../../shared/utils/wellFormed.js';
import { publicErrorMessage } from '../../utils/publicError.js';
import { runPageTextChild } from './pagetext.child.js';
import { PAGETEXT_MAX_TEXT_BYTES } from '../recovery/caps.js';

export interface PDFExtractorConfig {
  pdfDir: string;
  maxFileSizeMB: number;
  maxPageCount: number;
  maxExtractedTextMB: number;
  chunkSize: number;       // chars (~256 tokens = ~1024 chars)
  chunkOverlap: number;    // chars (~38 tokens = ~150 chars)
}

const DEFAULT_CONFIG: PDFExtractorConfig = {
  pdfDir: './pdfs',
  maxFileSizeMB: 500,
  maxPageCount: 1000,
  maxExtractedTextMB: 500,
  chunkSize: 1024,
  chunkOverlap: 150,
};

export class PDFExtractor {
  private db: DatabaseService;
  private config: PDFExtractorConfig;
  private chunker: DocumentChunker;

  constructor(db: DatabaseService, config?: Partial<PDFExtractorConfig>) {
    this.db = db;
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.chunker = new DocumentChunker({
      chunkSize: this.config.chunkSize,
      chunkOverlap: this.config.chunkOverlap
    });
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

  // Check if document already uploaded (campaign or global scope)
  async checkDuplicate(scope: DocumentScope, campaignId: string | null, sourceName: string | null, hash: string): Promise<RAGDocument | null> {
    if (scope === 'global') {
      if (!sourceName) {
        throw new ValidationError('source_name required for global documents');
      }
      const stmt = this.db.getDatabase().prepare(
        "SELECT id, scope, campaign_id, source_name, filename, file_hash, page_count, file_size_bytes, uploaded_at, status, game_data_status, error_message, enabled, source_type, processing_started_at, stage_timings_json, extraction_categories_done, extraction_categories_total FROM documents WHERE scope = 'global' AND source_name = ? AND file_hash = ?"
      );
      return (stmt.get(sourceName, hash) as RAGDocument) || null;
    }
    const stmt = this.db.getDatabase().prepare(
      'SELECT id, scope, campaign_id, source_name, filename, file_hash, page_count, file_size_bytes, uploaded_at, status, game_data_status, error_message, enabled, source_type, processing_started_at, stage_timings_json, extraction_categories_done, extraction_categories_total FROM documents WHERE campaign_id = ? AND file_hash = ?'
    );
    return (stmt.get(campaignId, hash) as RAGDocument) || null;
  }

  // Extract text from PDF with page boundaries. #423: through the isolated mupdf page-text child (no pdf-parse); the
  // byte cap is the smaller of `maxExtractedTextMB` and `PAGETEXT_MAX_TEXT_BYTES` (UTF-8 bytes of cleaned text).
  async extractText(filePath: string): Promise<Array<{ page: number; text: string }>> {
    const head = Buffer.alloc(5);
    const fh = await fs.open(filePath, 'r');
    try {
      await fh.read(head, 0, 5, 0);
    } finally {
      await fh.close();
    }
    this.validateMagicBytes(head);

    const reply = await runPageTextChild({
      // nosemgrep: path-join-resolve-traversal -- callers pass the server-built `<pdfDir>/<uuid>.pdf`; the child re-validates
      pdfPath: path.resolve(filePath),
      maxPages: this.config.maxPageCount,
      maxTextBytes: Math.min(this.config.maxExtractedTextMB * 1024 * 1024, PAGETEXT_MAX_TEXT_BYTES),
    });
    if (reply.status === 'over_cap') {
      throw new PayloadTooLargeError(reply.reason === 'pages'
        ? `PDF exceeds ${this.config.maxPageCount} page limit`
        : `Extracted text exceeds ${this.config.maxExtractedTextMB}MB limit`);
    }
    if (reply.status === 'rejected') throw new ValidationError('File is not a valid PDF');
    if (reply.status !== 'ok') throw new Error('PDF text extraction failed');
    return reply.pages.map((p) => ({ page: p.page, text: p.text }));
  }

  // Split extracted text into overlapping chunks
  chunkText(documentId: string, pages: Array<{ page: number; text: string }>): TextChunk[] {
    // Convert pages to sections format
    const sections = pages.map(p => ({
      index: p.page,
      text: p.text
    }));

    // Use shared chunker
    const rawChunks = this.chunker.chunkSections(sections);

    // Map to TextChunk format with UUIDs and document_id
    return rawChunks.map((chunk, index) => ({
      id: uuidv4(),
      document_id: documentId,
      chunk_index: index,
      content: chunk.content,
      page_start: chunk.section_start,
      page_end: chunk.section_end,
      token_count: chunk.token_count,
      section_title: `Page ${chunk.section_start}`,
      section_path: undefined,
    }));
  }

  // Update document status in database
  private updateStatus(documentId: string, status: string, errorMessage?: string): void {
    const stmt = this.db.getDatabase().prepare(
      'UPDATE documents SET status = ?, error_message = ? WHERE id = ?'
    );
    stmt.run(status, errorMessage || null, documentId);
  }

  // Store PDF file (move from temp to permanent) and create database record
  async storePDF(
    scope: DocumentScope,
    campaignId: string | null,
    sourceName: string | null,
    tempFilePath: string,
    originalFilename: string,
    fileSizeBytes: number
  ): Promise<RAGDocument> {
    this.validateUpload(tempFilePath, originalFilename, fileSizeBytes);

    const hash = await this.computeHash(tempFilePath);
    const existing = await this.checkDuplicate(scope, campaignId, sourceName, hash);
    if (existing) {
      // Clean up temp file
      await fs.unlink(tempFilePath).catch(() => {});
      const ctx = scope === 'global' ? 'this global source' : 'this campaign';
      throw new ConflictError(`Duplicate PDF: this file has already been uploaded for ${ctx}`);
    }

    const docId = uuidv4();
    const now = new Date().toISOString();

    // Move file to permanent storage with UUID filename (always .pdf)
    await fs.mkdir(this.config.pdfDir, { recursive: true });
    const permanentPath = path.join(this.config.pdfDir, `${docId}.pdf`);
    validatePath(permanentPath, this.config.pdfDir);
    await fs.copyFile(tempFilePath, permanentPath);
    await fs.unlink(tempFilePath).catch(() => {});

    const document: RAGDocument = {
      id: docId,
      scope,
      campaign_id: campaignId,
      source_name: sourceName,
      filename: originalFilename,
      file_hash: hash,
      page_count: 0,
      file_size_bytes: fileSizeBytes,
      uploaded_at: now,
      status: 'uploaded',
      game_data_status: 'pending',
      error_message: null,
      source_type: 'pdf',
    };

    const stmt = this.db.getDatabase().prepare(`
      INSERT INTO documents (
        id, scope, campaign_id, source_name, filename, file_hash, page_count, file_size_bytes,
        uploaded_at, status, error_message, source_type
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      document.id, document.scope, document.campaign_id, document.source_name,
      document.filename, document.file_hash,
      document.page_count, document.file_size_bytes, document.uploaded_at,
      document.status, document.error_message, document.source_type
    );

    return document;
  }

  // Store one parent_sections row per page. Returns a map of page number → parent UUID.
  // Content is capped at 64KB to prevent oversized API responses.
  // PDF sections have no title/path (page-level containers); both store as NULL.
  private storeParentSections(documentId: string, sections: Section[]): Map<number, string> {
    const MAX_PARENT_CONTENT = 65_536; // 64KB cap
    const stmt = this.db.getDatabase().prepare(`
      INSERT INTO parent_sections (id, document_id, content, section_header, section_path, page_start, page_end)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const idMap = new Map<number, string>(); // section.index → parent_section UUID
    const insertMany = this.db.getDatabase().transaction((sectionList: Section[]) => {
      for (const s of sectionList) {
        const id = uuidv4();
        const truncated = s.text.length > MAX_PARENT_CONTENT;
        if (truncated) {
          console.warn(`[storeParentSections] Section ${s.index} of document ${documentId} truncated from ${s.text.length} to ${MAX_PARENT_CONTENT} bytes`);
        }
        const content = truncated ? cutText(s.text, MAX_PARENT_CONTENT) : s.text;
        stmt.run(id, documentId, content, s.title ?? null, s.path ?? null, s.index, s.index);
        idMap.set(s.index, id);
      }
    });
    insertMany(sections);
    return idMap;
  }

  // Store chunks in database (batch insert).
  // parentIdMap maps page number → parent_sections.id; cross-page chunks are assigned
  // to their starting page's parent (chunk.page_start === RawChunk.section_start).
  // Default empty map preserves backward compatibility for any external callers.
  storeChunks(documentId: string, chunks: TextChunk[], parentIdMap: Map<number, string> = new Map()): void {
    const stmt = this.db.getDatabase().prepare(`
      INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count, section_title, section_path, parent_chunk_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertMany = this.db.getDatabase().transaction((chunkList: TextChunk[]) => {
      for (const chunk of chunkList) {
        const parentId = parentIdMap.get(chunk.page_start) ?? null;
        stmt.run(
          chunk.id, chunk.document_id, chunk.chunk_index,
          chunk.content, chunk.page_start, chunk.page_end, chunk.token_count,
          chunk.section_title ?? null, chunk.section_path ?? null, parentId
        );
      }
    });

    insertMany(chunks);
  }

  // Full pipeline: store -> extract -> chunk -> store parent sections + chunks
  async processUpload(
    scope: DocumentScope,
    campaignId: string | null,
    sourceName: string | null,
    tempFilePath: string,
    originalFilename: string,
    fileSizeBytes: number
  ): Promise<{ document: RAGDocument; chunks: TextChunk[] }> {
    const document = await this.storePDF(scope, campaignId, sourceName, tempFilePath, originalFilename, fileSizeBytes);
    const permanentPath = path.join(this.config.pdfDir, `${document.id}.pdf`);  // nosemgrep: path-join-resolve-traversal -- document.id is a server-generated UUID, not user-controlled

    try {
      // Extract text
      this.updateStatus(document.id, 'extracting');
      const pages = await this.extractText(permanentPath);

      // Update page count
      this.db.getDatabase().prepare(
        'UPDATE documents SET page_count = ? WHERE id = ?'
      ).run(pages.length, document.id);

      // Chunk text
      this.updateStatus(document.id, 'chunking');
      const chunks = this.chunkText(document.id, pages);

      // Store parent sections (one per page), then link child chunks to them.
      // Rebuild sections array from pages (same shape used inside chunkText).
      const sections: Section[] = pages.map(p => ({ index: p.page, text: p.text }));
      const parentIdMap = this.storeParentSections(document.id, sections);
      this.storeChunks(document.id, chunks, parentIdMap);
      this.updateStatus(document.id, 'ready');

      return { document: { ...document, page_count: pages.length, status: 'ready' }, chunks };
    } catch (error) {
      // SEC: error_message is returned by unauthenticated endpoints; persist only our own AppError text. The error is
      // rethrown and logged by the caller.
      const sanitizedMessage = publicErrorMessage(error, 'PDF processing failed. See server logs for details.');
      this.updateStatus(document.id, 'error', sanitizedMessage);
      throw error;
    }
  }

  // Get document by ID
  async getDocument(documentId: string): Promise<RAGDocument | null> {
    const stmt = this.db.getDatabase().prepare(
      'SELECT id, scope, campaign_id, source_name, filename, file_hash, page_count, file_size_bytes, uploaded_at, status, game_data_status, error_message, enabled, source_type, processing_started_at, stage_timings_json, extraction_categories_done, extraction_categories_total FROM documents WHERE id = ?'
    );
    return (stmt.get(documentId) as RAGDocument) || null;
  }

  // List documents for a campaign
  async listDocuments(campaignId: string): Promise<RAGDocument[]> {
    const stmt = this.db.getDatabase().prepare(
      'SELECT id, scope, campaign_id, source_name, filename, file_hash, page_count, file_size_bytes, uploaded_at, status, game_data_status, error_message, enabled, source_type, processing_started_at, stage_timings_json, extraction_categories_done, extraction_categories_total FROM documents WHERE campaign_id = ? ORDER BY uploaded_at DESC'
    );
    return stmt.all(campaignId) as RAGDocument[];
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
      'DELETE FROM documents WHERE id = ?'
    ).run(documentId);

    // Delete file from disk (always stored as .pdf)
    const filePath = path.join(this.config.pdfDir, `${documentId}.pdf`);  // nosemgrep: path-join-resolve-traversal -- documentId validated as UUID by uuidValidationMiddleware before reaching this point
    await fs.unlink(filePath).catch(() => {});
  }
}
