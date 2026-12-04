import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs/promises';
import { DatabaseService } from '../database/sqlite.js';
import { DocumentChunker, normalizeNonceSection, type Section } from '../../utils/chunking.js';
import { PAGE_MARKER_RE } from '../recovery/types.js';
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

/** #273 (frozen signature, plan P0 A9): options of `processUpload`. */
export interface ProcessUploadOptions {
  /** The conversion nonce from the sidecar; `null` for a `.md` upload or a legacy book (no blocks, no `pdf_page_*`). */
  blockNonce: string | null;
  /**
   * The markdown, already read by the caller (swap step 3 reads `<name>.md.tmp` after the slot acquire). When set,
   * `filePath` is neither read nor unlinked: it stays the caller's file.
   */
  markdownText?: string;
  /** B-1: the final UPDATE writes `page_count` only and the row stays `chunking`; the caller sets `ready`. */
  leaveStatus?: boolean;
}

/** A parsed section plus its absolute PDF pages (only when the document has a block nonce, N15). */
type PagedSection = Section & { pdfPageStart?: number; pdfPageEnd?: number };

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
   *
   * #334: `normalize` (nonce books, not coupled to `trackPages`) gives every section text as
   * `normalizeNonceSection(raw section text)`. It is applied per line before the join (none of its patterns crosses a
   * `\n`, so the result is identical) and copies only the lines it changes, so no whole-section intermediate copy is
   * made. Headers and page markers are still detected on the raw lines, so the sections match the unflagged path, and
   * `chunkSections`' own (guarded, idempotent) normalisation copies nothing.
   */
  private parseSections(markdownText: string, trackPages = false, normalize = false): PagedSection[] {
    const sectionText = (text: string): string => (normalize ? normalizeNonceSection(text) : text);
    const keep = (line: string): string => (normalize ? normalizeNonceSection(line) : line);
    const lines = markdownText.split('\n');
    const sections: PagedSection[] = [];
    let currentLines: string[] = [];
    // #273: page in effect (last `## Page N` marker) at the current section's first line and at the latest line.
    let page: number | undefined;
    let sectionFirstPage: number | undefined;
    const pages = (): { pdfPageStart?: number; pdfPageEnd?: number } => {
      if (!trackPages) return {};
      const start = sectionFirstPage ?? page;
      return start === undefined || page === undefined ? {} : { pdfPageStart: start, pdfPageEnd: Math.max(start, page) };
    };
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
          ...pages(),
        });
        currentLines = [keep(line)];
        sectionFirstPage = undefined;
      } else {
        currentLines.push(keep(line));
      }
      if (trackPages) {
        const pm = PAGE_MARKER_RE.exec(line);
        if (pm && Number(pm[1]) >= 1) page = Number(pm[1]);
        if (currentLines.length === 1) sectionFirstPage = page;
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
        ...pages(),
      });
    }

    return sections.length > 0 ? sections : [{ index: 1, text: sectionText(markdownText) }];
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
   * @param opts - #273: `blockNonce`, `markdownText` (caller-read text; `filePath` untouched), `leaveStatus` (B-1)
   * @returns { document, chunks } matching PDFExtractor.processUpload() return type
   */
  async processUpload(
    scope: DocumentScope,
    campaignId: string | null,
    sourceName: string | null,
    filePath: string,
    originalFilename: string,
    fileSizeBytes: number,
    preassignedDocumentId?: string,
    opts?: ProcessUploadOptions
  ): Promise<{ document: RAGDocument; chunks: TextChunk[] }> {
    const blockNonce = opts?.blockNonce ?? null;
    // #273: a caller-supplied text means `filePath` belongs to the caller (swap `<name>.md.tmp`): never unlink it.
    const callerText = opts?.markdownText;
    const cleanup = async (): Promise<void> => {
      if (callerText === undefined) await fs.unlink(filePath).catch(() => {});
    };

    // 1. Validate filename (clean up temp file if validation fails)
    try {
      this.validateFilename(originalFilename);
    } catch (err) {
      await cleanup();
      throw err;
    }

    // 2. Validate file size
    const maxBytes = this.config.maxFileSizeMB * 1024 * 1024;
    if (fileSizeBytes > maxBytes) {
      await cleanup();
      throw new PayloadTooLargeError(
        `File exceeds ${this.config.maxFileSizeMB}MB limit`
      );
    }

    let markdownText: string;
    if (callerText !== undefined) {
      markdownText = callerText;
    } else {
      // 3. Read file as buffer first to validate UTF-8
      let fileBuffer: Buffer;
      try {
        fileBuffer = await fs.readFile(filePath);
      } catch {
        await cleanup();
        throw new ValidationError('Unable to read file');
      }

      // 4. Validate UTF-8 encoding using TextDecoder with fatal mode
      // This throws if any byte sequence is invalid UTF-8 (no replacement characters)
      try {
        const decoder = new TextDecoder('utf-8', { fatal: true });
        markdownText = decoder.decode(fileBuffer);
      } catch {
        await cleanup();
        throw new ValidationError('File must be valid UTF-8 encoded text');
      }
    }

    // 5. Normalize line endings (LF only) for consistent hashing
    markdownText = markdownText.replace(/\r\n/g, '\n');

    // 6. Validate extracted text size
    const textSizeBytes = Buffer.byteLength(markdownText, 'utf-8');
    const maxTextBytes = this.config.maxExtractedTextMB * 1024 * 1024;
    if (textSizeBytes > maxTextBytes) {
      await cleanup();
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
        await cleanup();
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
      await cleanup();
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
      // SEC (#289 L-1, #273 B-2): the placeholder adopt is the same write as the INSERT below; a DELETE that claimed the
      // name meanwhile wins here too (the route drops the never-adopted placeholder).
      if (scope === 'global' && isDeletingName(sourceName!)) {
        await cleanup();
        throw new ConflictError(SOURCEBOOK_DELETING_ERROR);
      }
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
        await cleanup();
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

      // 11-13. Parse sections from markdown headers, chunk, map to TextChunk with UUIDs
      const { sections, chunks } = this.buildChunks(documentId, markdownText, blockNonce);

      // 14. Store parent sections, then link child chunks to them (and their chunk_regions rows)
      const parentIdMap = this.storeParentSections(documentId, sections);
      this.storeChunks(chunks, parentIdMap);

      // 15. Set section count as page_count; status ready unless the caller sets it in its own transaction (B-1)
      if (opts?.leaveStatus) {
        this.db.getDatabase().prepare('UPDATE documents SET page_count = ? WHERE id = ?').run(sections.length, documentId);
      } else {
        this.db.getDatabase().prepare(
          'UPDATE documents SET status = ?, page_count = ? WHERE id = ?'
        ).run('ready', sections.length, documentId);
      }

      // 16. Cleanup temp file
      await cleanup();

      return {
        document: { ...document, page_count: sections.length, status: opts?.leaveStatus ? 'chunking' : 'ready' },
        chunks
      };
    } catch (error) {
      // SEC: error_message is returned by unauthenticated endpoints; persist only our own AppError text. The error is
      // rethrown and logged by the caller.
      const sanitizedMessage = publicErrorMessage(error, 'Document processing failed. See server logs for details.');
      this.updateStatus(documentId, 'error', sanitizedMessage);
      await cleanup();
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
  async reindexFromMarkdown(
    documentId: string,
    markdownText: string,
    opts?: { blockNonce: string | null }
  ): Promise<TextChunk[]> {
    this.updateStatus(documentId, 'chunking');
    // Replace existing chunks and parent sections — new UUIDs ensure no stale vectors survive.
    // Delete text_chunks first (removes FK references and cascades chunk_regions), then parent_sections.
    // (caller must remove the document's vectors before vectorizeDocument())
    this.db.getDatabase().prepare('DELETE FROM text_chunks WHERE document_id = ?').run(documentId);
    this.db.getDatabase().prepare('DELETE FROM parent_sections WHERE document_id = ?').run(documentId);
    const { sections, chunks } = this.buildChunks(documentId, markdownText, opts?.blockNonce ?? null);
    const parentIdMap = this.storeParentSections(documentId, sections);
    this.storeChunks(chunks, parentIdMap);
    this.db.getDatabase().prepare('UPDATE documents SET page_count = ? WHERE id = ?').run(sections.length, documentId);
    return chunks;
  }

  /**
   * #332 (plan Phase 3 step 3): the chunks of one recovered block (`blockText` = open sentinel, inner lines, close
   * sentinel), chunked exactly as a full reindex chunks that block. Only content, token count and `region_ids` are
   * meaningful: the caller copies page, section and parent metadata from the block's first old chunk and assigns the
   * final `chunk_index`. Writes nothing.
   */
  chunkRecoveredBlock(documentId: string, blockText: string, nonce: string): TextChunk[] {
    return this.chunker.chunkSections([{ index: 1, text: blockText }], { blockNonce: nonce }).map((chunk, index) => ({
      id: uuidv4(),
      document_id: documentId,
      chunk_index: index,
      content: chunk.content,
      page_start: chunk.section_start,
      page_end: chunk.section_end,
      token_count: chunk.token_count,
      ...(chunk.region_ids ? { region_ids: chunk.region_ids } : {}),
    }));
  }

  /** Parse, chunk and map to `TextChunk`s with UUIDs (shared by `processUpload` and `reindexFromMarkdown`). */
  private buildChunks(
    documentId: string,
    markdownText: string,
    blockNonce: string | null
  ): { sections: PagedSection[]; chunks: TextChunk[] } {
    const sections = this.parseSections(markdownText, blockNonce !== null, blockNonce !== null);
    const rawChunks = this.chunker.chunkSections(sections, { blockNonce });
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
      ...(chunk.pdf_page_start !== undefined ? { pdf_page_start: chunk.pdf_page_start } : {}),
      ...(chunk.pdf_page_end !== undefined ? { pdf_page_end: chunk.pdf_page_end } : {}),
      ...(chunk.region_ids ? { region_ids: chunk.region_ids } : {}),
    }));
    return { sections, chunks };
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
  private storeParentSections(documentId: string, sections: PagedSection[]): Map<number, string> {
    const MAX_PARENT_CONTENT = 65_536; // 64KB cap
    const stmt = this.db.getDatabase().prepare(`
      INSERT INTO parent_sections (id, document_id, content, section_header, section_path, page_start, page_end,
        pdf_page_start, pdf_page_end)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const idMap = new Map<number, string>(); // section.index → parent_section UUID
    const insertMany = this.db.getDatabase().transaction((sectionList: PagedSection[]) => {
      for (const s of sectionList) {
        const id = uuidv4();
        const truncated = s.text.length > MAX_PARENT_CONTENT;
        if (truncated) {
          console.warn(`[storeParentSections] Section ${s.index} of document ${documentId} truncated from ${s.text.length} to ${MAX_PARENT_CONTENT} bytes`);
        }
        const content = truncated ? s.text.slice(0, MAX_PARENT_CONTENT) : s.text;
        stmt.run(id, documentId, content, s.title ?? null, s.path ?? null, s.index, s.index,
          s.pdfPageStart ?? null, s.pdfPageEnd ?? null);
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
      INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count, section_title, section_path, parent_chunk_id, pdf_page_start, pdf_page_end)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const regionStmt = this.db.getDatabase().prepare(
      'INSERT OR IGNORE INTO chunk_regions (chunk_id, document_id, region_id) VALUES (?, ?, ?)'
    );

    const insertMany = this.db.getDatabase().transaction((chunkList: TextChunk[]) => {
      for (const chunk of chunkList) {
        const parentId = parentIdMap.get(chunk.page_start) ?? null;
        stmt.run(
          chunk.id, chunk.document_id, chunk.chunk_index,
          chunk.content, chunk.page_start, chunk.page_end, chunk.token_count,
          chunk.section_title ?? null, chunk.section_path ?? null, parentId,
          chunk.pdf_page_start ?? null, chunk.pdf_page_end ?? null
        );
        for (const regionId of chunk.region_ids ?? []) regionStmt.run(chunk.id, chunk.document_id, regionId);
      }
    });

    insertMany(chunks);
  }
}
