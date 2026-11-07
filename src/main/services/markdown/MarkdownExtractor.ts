import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs/promises';
import { DatabaseService } from '../database/sqlite.js';
import { DocumentChunker, type Section } from '../../utils/chunking.js';
import { ValidationError, PayloadTooLargeError, ConflictError } from '../../../shared/errors.js';
import type { RAGDocument, TextChunk, DocumentScope } from '../../../shared/types/rag.js';
import { publicErrorMessage } from '../../utils/publicError.js';
import { isDeletingName, SOURCEBOOK_DELETING_ERROR } from '../../utils/extractionGuard.js';

export interface MarkdownExtractorConfig {
  maxFileSizeMB: number;
  maxExtractedTextMB: number;
  chunkSize: number;
  chunkOverlap: number;
}

/** The stored documents.file_hash: sha256 hex of the LF-normalized markdown (#289 DELETE compares staging to it). */
export function markdownFileHash(markdownText: string): string {
  return crypto.createHash('sha256').update(markdownText.replace(/\r\n/g, '\n')).digest('hex');
}

const DEFAULT_CONFIG: MarkdownExtractorConfig = {
  maxFileSizeMB: 200,
  maxExtractedTextMB: 500,
  chunkSize: 1024,
  chunkOverlap: 150
};

export class MarkdownExtractor {
  private db: DatabaseService;
  private config: MarkdownExtractorConfig;
  private chunker: DocumentChunker;

  constructor(db: DatabaseService, config: Partial<MarkdownExtractorConfig> = {}) {
    this.db = db;
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.chunker = new DocumentChunker({
      chunkSize: this.config.chunkSize,
      chunkOverlap: this.config.chunkOverlap
    });
  }

  /** The import's extracted-text cap in bytes (#289: DELETE refuses to read a larger staging file). */
  get maxExtractedTextBytes(): number {
    return this.config.maxExtractedTextMB * 1024 * 1024;
  }

  /**
   * Parse markdown into sections based on H1/H2 headers.
   *
   * Example:
   *   # Ranged Weapons          -> Section 1
   *   Content here...
   *   ## Heavy Pistols          -> Section 2
   *   More content...
   *
   * Markdown without headers is treated as a single section (index 1).
   * H3+ headers are not section boundaries (treated as content within parent section).
   */
  private parseSections(markdownText: string): Section[] {
    const lines = markdownText.split('\n');
    const sections: Section[] = [];
    let currentLines: string[] = [];
    let currentH1 = '';
    let currentH2 = '';
    let currentTitle = '';
    let currentPath = '';

    for (const line of lines) {
      const h1Match = line.match(/^#\s+(.+)$/);
      const h2Match = line.match(/^##\s+(.+)$/);
      const isHeader = h1Match || h2Match;

      if (isHeader && currentLines.length > 0) {
        // Save previous section with its title/path
        sections.push({
          index: sections.length + 1,
          text: currentLines.join('\n'),
          title: currentTitle || undefined,
          path: currentPath || undefined,
        });
        currentLines = [line];
      } else {
        currentLines.push(line);
      }

      // Update tracking state AFTER saving previous section
      // Caps: section_title <= 500 chars, section_path <= 1000 chars (bound user-controlled input)
      if (h1Match) {
        currentH1 = h1Match[1].trim().slice(0, 500);
        currentH2 = '';
        currentTitle = currentH1;
        currentPath = currentH1;
      } else if (h2Match) {
        currentH2 = h2Match[1].trim().slice(0, 500);
        currentTitle = currentH2;
        currentPath = (currentH1 ? `${currentH1} > ${currentH2}` : currentH2).slice(0, 1000);
      }
    }

    // Save final section
    if (currentLines.length > 0) {
      sections.push({
        index: sections.length + 1,
        text: currentLines.join('\n'),
        title: currentTitle || undefined,
        path: currentPath || undefined,
      });
    }

    return sections.length > 0 ? sections : [{ index: 1, text: markdownText }];
  }

  /**
   * Validate filename for path traversal and length.
   * Mirrors PDFExtractor.validateUpload() filename checks.
   */
  private validateFilename(filename: string): void {
    if (!filename || filename.length > 255) {
      throw new ValidationError('Invalid filename');
    }
    if (filename.includes('/') || filename.includes('\\') || filename.includes('..') || filename.includes('\0')) {
      throw new ValidationError('Filename contains invalid characters');
    }
  }

  /**
   * Process uploaded markdown file: validate -> read -> parse -> chunk -> store.
   *
   * Follows same pattern as PDFExtractor.processUpload():
   * - Returns { document, chunks } for consistency with PDF pipeline
   * - Updates document status through lifecycle: uploaded -> chunking -> ready/error
   * - Uses batch transaction for chunk storage
   *
   * @param campaignId - Campaign UUID
   * @param filePath - Path to uploaded .md temp file
   * @param originalFilename - Original filename from upload
   * @param fileSizeBytes - File size from multer
   * @returns { document, chunks } matching PDFExtractor.processUpload() return type
   */
  async processUpload(
    scope: DocumentScope,
    campaignId: string | null,
    sourceName: string | null,
    filePath: string,
    originalFilename: string,
    fileSizeBytes: number,
    preassignedDocumentId?: string
  ): Promise<{ document: RAGDocument; chunks: TextChunk[] }> {
    // 1. Validate filename (clean up temp file if validation fails)
    try {
      this.validateFilename(originalFilename);
    } catch (err) {
      await fs.unlink(filePath).catch(() => {});
      throw err;
    }

    // 2. Validate file size
    const maxBytes = this.config.maxFileSizeMB * 1024 * 1024;
    if (fileSizeBytes > maxBytes) {
      await fs.unlink(filePath).catch(() => {});
      throw new PayloadTooLargeError(
        `File exceeds ${this.config.maxFileSizeMB}MB limit`
      );
    }

    // 3. Read file as buffer first to validate UTF-8
    let fileBuffer: Buffer;
    try {
      fileBuffer = await fs.readFile(filePath);
    } catch {
      await fs.unlink(filePath).catch(() => {});
      throw new ValidationError('Unable to read file');
    }

    // 4. Validate UTF-8 encoding using TextDecoder with fatal mode
    // This throws if any byte sequence is invalid UTF-8 (no replacement characters)
    let markdownText: string;
    try {
      const decoder = new TextDecoder('utf-8', { fatal: true });
      markdownText = decoder.decode(fileBuffer);
    } catch {
      await fs.unlink(filePath).catch(() => {});
      throw new ValidationError('File must be valid UTF-8 encoded text');
    }

    // 5. Normalize line endings (LF only) for consistent hashing
    markdownText = markdownText.replace(/\r\n/g, '\n');

    // 6. Validate extracted text size
    const textSizeBytes = Buffer.byteLength(markdownText, 'utf-8');
    const maxTextBytes = this.config.maxExtractedTextMB * 1024 * 1024;
    if (textSizeBytes > maxTextBytes) {
      await fs.unlink(filePath).catch(() => {});
      throw new PayloadTooLargeError(
        `Extracted text exceeds ${this.config.maxExtractedTextMB}MB limit`
      );
    }

    // 7. Calculate file hash for deduplication
    const fileHash = markdownFileHash(markdownText);

    // 8. Check for duplicate
    let existing: { id: string } | undefined;
    if (scope === 'global') {
      if (!sourceName) {
        await fs.unlink(filePath).catch(() => {});
        throw new ValidationError('source_name required for global documents');
      }
      existing = this.db.getDatabase().prepare(
        "SELECT id FROM documents WHERE scope = 'global' AND source_name = ? AND file_hash = ?"
      ).get(sourceName, fileHash) as { id: string } | undefined;
    } else {
      existing = this.db.getDatabase().prepare(
        'SELECT id FROM documents WHERE campaign_id = ? AND file_hash = ?'
      ).get(campaignId, fileHash) as { id: string } | undefined;
    }

    if (existing) {
      await fs.unlink(filePath).catch(() => {});
      const ctx = scope === 'global' ? 'this global source' : 'this campaign';
      throw new ConflictError(`Duplicate document: this file has already been uploaded for ${ctx}`);
    }

    // 9. Create document record
    const documentId = preassignedDocumentId ?? uuidv4();
    const now = new Date().toISOString();

    const document: RAGDocument = {
      id: documentId,
      scope,
      campaign_id: campaignId,
      source_name: sourceName,
      filename: originalFilename,
      file_hash: fileHash,
      page_count: 0,
      file_size_bytes: fileSizeBytes,
      uploaded_at: now,
      status: 'uploaded',
      game_data_status: 'pending',
      error_message: null,
      source_type: 'markdown',
    };

    // Detect pre-existing placeholder (inserted by sourcebooks route before Docling call).
    // A placeholder has file_hash IS NULL; updating it avoids PK conflict and preserves
    // the id already returned to the client in the 202 response.
    const hasPlaceholder = preassignedDocumentId
      ? (this.db.getDatabase().prepare(
          'SELECT id FROM documents WHERE id = ? AND file_hash IS NULL'
        ).get(preassignedDocumentId) as { id: string } | undefined)
      : undefined;

    if (hasPlaceholder) {
      this.db.getDatabase().prepare(`
        UPDATE documents
        SET filename = ?, file_hash = ?, file_size_bytes = ?,
            uploaded_at = ?, status = 'uploaded', source_type = ?
        WHERE id = ?
      `).run(document.filename, document.file_hash, document.file_size_bytes,
             document.uploaded_at, document.source_type, document.id);
    } else {
      // SEC (#289 L-1): synchronous name re-check with no await before the INSERT, so a DELETE that claimed the name
      // while this upload was being read or hashed either wins here (no row) or sees the new row as an import (409).
      if (scope === 'global' && isDeletingName(sourceName!)) {
        await fs.unlink(filePath).catch(() => {});
        throw new ConflictError(SOURCEBOOK_DELETING_ERROR);
      }
      this.db.getDatabase().prepare(`
        INSERT INTO documents (
          id, scope, campaign_id, source_name, filename, file_hash, page_count, file_size_bytes,
          uploaded_at, status, error_message, source_type
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        document.id, document.scope, document.campaign_id, document.source_name,
        document.filename, document.file_hash, document.page_count, document.file_size_bytes,
        document.uploaded_at, document.status, document.error_message, document.source_type
      );
    }

    try {
      // 10. Update status to chunking
      this.updateStatus(documentId, 'chunking');

      // 11. Parse sections from markdown headers
      const sections = this.parseSections(markdownText);

      // 12. Chunk text using shared utility
      const rawChunks = this.chunker.chunkSections(sections);

      // 13. Map to TextChunk format with UUIDs
      const chunks: TextChunk[] = rawChunks.map((chunk, index) => ({
        id: uuidv4(),
        document_id: documentId,
        chunk_index: index,
        content: chunk.content,
        page_start: chunk.section_start,
        page_end: chunk.section_end,
        token_count: chunk.token_count,
        section_title: sections[chunk.section_start - 1]?.title,
        section_path: sections[chunk.section_start - 1]?.path,
      }));

      // 14. Store parent sections, then link child chunks to them
      const parentIdMap = this.storeParentSections(documentId, sections);
      this.storeChunks(chunks, parentIdMap);

      // 15. Update document status to ready, set section count as page_count
      this.db.getDatabase().prepare(
        'UPDATE documents SET status = ?, page_count = ? WHERE id = ?'
      ).run('ready', sections.length, documentId);

      // 16. Cleanup temp file
      await fs.unlink(filePath).catch(() => {});

      return {
        document: { ...document, page_count: sections.length, status: 'ready' },
        chunks
      };
    } catch (error) {
      // SEC: error_message is returned by unauthenticated endpoints; persist only our own AppError text. The error is
      // rethrown and logged by the caller.
      const sanitizedMessage = publicErrorMessage(error, 'Document processing failed. See server logs for details.');
      this.updateStatus(documentId, 'error', sanitizedMessage);
      await fs.unlink(filePath).catch(() => {});
      throw error;
    }
  }

  /**
   * Rechunk an existing document from markdown text without touching the document record.
   * Replaces existing text_chunks with freshly-chunked content (new UUIDs).
   * Does NOT update the document status — caller is responsible for status lifecycle.
   * Used by POST /:id/re-index to rebuild ChromaDB vectors from cached markdown.
   *
   * @returns Array of TextChunk objects ready for VectorizationService.vectorizeDocument()
   */
  async reindexFromMarkdown(documentId: string, markdownText: string): Promise<TextChunk[]> {
    this.updateStatus(documentId, 'chunking');
    // Replace existing chunks and parent sections — new UUIDs ensure no stale vectors survive.
    // Delete text_chunks first (removes FK references), then parent_sections.
    // (caller must call VectorizationService.removeDocument() before vectorizeDocument())
    this.db.getDatabase().prepare('DELETE FROM text_chunks WHERE document_id = ?').run(documentId);
    this.db.getDatabase().prepare('DELETE FROM parent_sections WHERE document_id = ?').run(documentId);
    const sections = this.parseSections(markdownText);
    const rawChunks = this.chunker.chunkSections(sections);
    const chunks: TextChunk[] = rawChunks.map((chunk, index) => ({
      id: uuidv4(),
      document_id: documentId,
      chunk_index: index,
      content: chunk.content,
      page_start: chunk.section_start,
      page_end: chunk.section_end,
      token_count: chunk.token_count,
      section_title: sections[chunk.section_start - 1]?.title,
      section_path: sections[chunk.section_start - 1]?.path,
    }));
    const parentIdMap = this.storeParentSections(documentId, sections);
    this.storeChunks(chunks, parentIdMap);
    this.db.getDatabase().prepare('UPDATE documents SET page_count = ? WHERE id = ?').run(sections.length, documentId);
    return chunks;
  }

  /**
   * Update document status in database.
   */
  private updateStatus(documentId: string, status: string, errorMessage?: string): void {
    this.db.getDatabase().prepare(
      'UPDATE documents SET status = ?, error_message = ? WHERE id = ?'
    ).run(status, errorMessage || null, documentId);
  }

  /**
   * Store one parent_sections row per Section. Returns a map of section.index → parent UUID
   * used by storeChunks() to link child chunks to their parent.
   *
   * Content is capped at 64KB to prevent oversized API responses from headerless documents
   * that produce a single large section covering the entire file.
   */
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
        const content = truncated ? s.text.slice(0, MAX_PARENT_CONTENT) : s.text;
        stmt.run(id, documentId, content, s.title ?? null, s.path ?? null, s.index, s.index);
        idMap.set(s.index, id);
      }
    });
    insertMany(sections);
    return idMap;
  }

  /**
   * Store chunks in database (batch transaction for performance).
   * parentIdMap maps section.index → parent_sections.id; cross-section chunks are assigned
   * to their starting section's parent (chunk.page_start === RawChunk.section_start).
   */
  private storeChunks(chunks: TextChunk[], parentIdMap: Map<number, string>): void {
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
}
