import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs/promises';
import { DatabaseService } from '../database/sqlite.js';
import {
  DocumentChunker, lineNeedsChange, normalizeNonceLine, normalizeNonceSection, textWriter, type Section, type TextWriter,
} from '../../utils/chunking.js';
import { cutText } from '../../../shared/utils/wellFormed.js';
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
  // #426: same digest as `update(markdownText.replace(/\r\n/g, '\n'))`, without building the replaced copy (a
  // many-match global replace result is a ~16 B/char rope): the segments between "\r\n" pairs are hashed in order
  // with one "\n" per pair. A split never falls inside a surrogate pair ("\r" and "\n" are not surrogates).
  const hash = crypto.createHash('sha256');
  let from = 0;
  for (let at = markdownText.indexOf('\r\n'); at !== -1; at = markdownText.indexOf('\r\n', from)) {
    if (at > from) hash.update(markdownText.slice(from, at));
    hash.update('\n');
    from = at + 2;
  }
  hash.update(from === 0 ? markdownText : markdownText.slice(from));
  return hash.digest('hex');
}

/**
 * #426: drops each 0x0D byte that sits right before a 0x0A (CRLF -> LF) in place and returns the compacted view, or
 * `buf` itself when it holds no CRLF. Applied only to the private read Buffer, before the fatal decode, so no second
 * whole-md string (a many-match global replace result is a rope of ~16 B/char) is made. Exact: UTF-8 multi-byte
 * sequences use bytes >= 0x80 only, so `0D 0A` maps 1:1 to the decoded "\r\n"; pairs cannot overlap ("\r\r\n" ->
 * "\r\n", as the one-pass regex); a 0x0D that breaks a sequence is replaced by the 0x0A, still not a continuation
 * byte, so the decode still throws; the write offset never passes the read offset; a BOM is untouched. Linear.
 */
export function stripCrBeforeLf(buf: Buffer): Buffer {
  let next = buf.indexOf('\r\n');
  if (next === -1) return buf;
  let w = next;
  let from = next + 1; // the 0x0A of the pair; the 0x0D is dropped
  for (;;) {
    next = buf.indexOf('\r\n', from);
    const end = next === -1 ? buf.length : next;
    buf.copyWithin(w, from, end);
    w += end - from;
    if (next === -1) break;
    from = next + 1;
  }
  return buf.subarray(0, w);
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

/**
 * A parsed section plus its absolute PDF pages (only when the document has a block nonce, N15).
 * #426: no path string per section: `pathH1`/`pathH2` are refs to the heading strings in effect and `sectionPath(s)`
 * builds the path only at bind time (a per-section path is a ConsString that the DB bind flattens and keeps).
 */
export type PagedSection = Omit<Section, 'path'> & { pathH1?: string; pathH2?: string; pdfPageStart?: number; pdfPageEnd?: number };

/**
 * #426: the section path, exactly the pre-#426 `currentPath || undefined`: an H1 sets the path to the H1 (<= 500,
 * unsliced); an H2 joins with `' > '` only after a non-empty H1, then `cutText(…, 1000)`; `''` -> `undefined`.
 */
export function sectionPath(s: { pathH1?: string; pathH2?: string }): string | undefined {
  return s.pathH2 === undefined
    ? ((s.pathH1 ?? '') || undefined)
    : (cutText(s.pathH1 ? `${s.pathH1} > ${s.pathH2}` : s.pathH2, 1000) || undefined);
}

/** #426: fixed text (no counts), also in the server SAFE_MESSAGES list. */
export const HEADING_CAP_ERROR = 'Markdown has too many headings to index';

/**
 * #426: md with more H1/H2 lines than this is refused before any section is built (one section object per heading
 * line; a heading-dense 32 MiB md was a fatal OOM). The divisor is 256 (4,096 per MiB), not the planned 128: the plan's
 * first stop rule fired (fixture k-longpath, two-byte 500-char H1 at the `/128` cap, peaked at 8.04-8.08 B/md byte).
 * Real books sit well below it (Core ~1,206 per MiB, ~3.4x headroom; FAQ ~1,357). `/512` is forbidden (Core within 2x).
 */
export function headingCap(len: number): number {
  return Math.max(4096, Math.floor(len / 256));
}

// The pre-#426 heading patterns (same source), hoisted. They run only on a line starting with '#' that holds no
// '\r', U+2028 or U+2029, where they are linear; other '#' lines use `headingCapture` (CWE-1333).
const H1_RE = /^#\s+(.+)$/;
const H2_RE = /^##\s+(.+)$/;

/** #426: `/\s/` as a code-unit test (checked against the regex over all 65 536 code units). */
export function isHeadingWs(c: number): boolean {
  return (c >= 0x09 && c <= 0x0d) || c === 0x20 || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a)
    || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff;
}

/** #426: the code units `.` does not match (no `s` flag): `\n`, `\r`, U+2028, U+2029. */
export function isDotTerminator(c: number): boolean {
  return c === 0x0a || c === 0x0d || c === 0x2028 || c === 0x2029;
}

/**
 * #426 (CWE-1333): the exact linear form of `/^#\s+(.+)$/` (k = 1) and `/^##\s+(.+)$/` (k = 2) on one line (no
 * `\n`): `j` = first index >= k that is not `\s`; `lastTerm` = last `\r`/U+2028/U+2029; `s = min(j, len - 1)`; a
 * match iff `s >= k + 1` and `s > lastTerm`, capture `line.slice(s)`. Without `m`/`s` flags `^` is index 0 and `$` the
 * end; the engine tries the split `s` from `j` downward, so the first success is the largest feasible `s`.
 */
export function headingCapture(line: string, k: 1 | 2): string | null {
  const len = line.length;
  if (line.charCodeAt(0) !== 0x23 || (k === 2 && line.charCodeAt(1) !== 0x23)) return null;
  let j = k;
  while (j < len && isHeadingWs(line.charCodeAt(j))) j++;
  let lastTerm = -1;
  for (let i = len - 1; i >= 0; i--) {
    if (isDotTerminator(line.charCodeAt(i))) {
      lastTerm = i;
      break;
    }
  }
  const s = Math.min(j, len - 1);
  return s >= k + 1 && s > lastTerm ? line.slice(s) : null;
}

/** The heading level (1, 2 or 0) and capture of the line `md[start, end)`; only a line starting with '#' is sliced. */
function headingAt(md: string, start: number, end: number): { level: 0 | 1 | 2; capture: string } {
  if (end <= start || md.charCodeAt(start) !== 0x23) return NO_HEADING;
  let terminator = false;
  for (let i = start; i < end; i++) {
    const c = md.charCodeAt(i);
    if (c === 0x0d || c === 0x2028 || c === 0x2029) {
      terminator = true;
      break;
    }
  }
  const line = md.slice(start, end);
  if (!terminator) {
    const h1 = H1_RE.exec(line);
    if (h1) return { level: 1, capture: h1[1] };
    const h2 = H2_RE.exec(line);
    return h2 ? { level: 2, capture: h2[1] } : NO_HEADING;
  }
  const c1 = headingCapture(line, 1);
  if (c1 !== null) return { level: 1, capture: c1 };
  const c2 = headingCapture(line, 2);
  return c2 !== null ? { level: 2, capture: c2 } : NO_HEADING;
}
const NO_HEADING = { level: 0, capture: '' } as const;

/** #426: the number of H1/H2 lines of `md` (an `indexOf('\n')` walk; the heading test of `parseSections`). */
export function countSectionHeadings(md: string): number {
  let n = 0;
  for (let pos = 0; ;) {
    const nl = md.indexOf('\n', pos);
    const end = nl === -1 ? md.length : nl;
    if (md.charCodeAt(pos) === 0x23 && headingAt(md, pos, end).level !== 0) n++;
    if (nl === -1) return n;
    pos = nl + 1;
  }
}

function assertHeadingCap(md: string): void {
  if (countSectionHeadings(md) > headingCap(md.length)) throw new ValidationError(HEADING_CAP_ERROR);
}

/** A section under construction: offsets into the source text (md, or the normalised copy). */
interface SectionSpan { start: number; end: number; title: string | undefined; pathH1: string; pathH2: string | undefined;
  pdfPageStart?: number; pdfPageEnd?: number }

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
   * `normalizeNonceSection(raw section text)`, applied per line (none of its patterns crosses a `\n`). Headers and page
   * markers are detected on the raw lines, so the sections match the unflagged path.
   * #426: an `indexOf('\n')` walk with no line array; sections are zero-copy slices of one source string: `md`, or
   * (normalise mode, when some line changes) one normalised copy built by the batched writer from maximal unchanged
   * runs of `md` and `normalizeNonceLine` per changed line. `out.source` receives that string, which equals the
   * section texts joined with `\n` (`chunkSections` reuses it after verifying). Paths are refs (`sectionPath`).
   */
  private parseSections(markdownText: string, trackPages = false, normalize = false, out?: { source?: string }): PagedSection[] {
    const md = markdownText;
    let changes = false;
    if (normalize) {
      for (let pos = 0; ;) {
        const nl = md.indexOf('\n', pos);
        const end = nl === -1 ? md.length : nl;
        if (lineNeedsChange(md, pos, end)) {
          changes = true;
          break;
        }
        if (nl === -1) break;
        pos = nl + 1;
      }
    }
    const w: TextWriter | null = changes ? textWriter() : null;
    let runStart = 0;
    const spans: SectionSpan[] = [];
    // #273: page in effect (last `## Page N` marker) at the current section's first line and at the latest line.
    let page: number | undefined;
    let sectionFirstPage: number | undefined;
    const withPages = (span: SectionSpan): SectionSpan => {
      if (!trackPages) return span;
      const start = sectionFirstPage ?? page;
      if (start !== undefined && page !== undefined) {
        span.pdfPageStart = start;
        span.pdfPageEnd = Math.max(start, page);
      }
      return span;
    };
    let curH1 = '';
    let curH2: string | undefined;
    let curTitle = '';
    let secStart = 0; // offset of the current section in the source text
    let secLines = 0;
    let outPos = 0; // offset of the current line in the source text

    for (let pos = 0; ;) {
      const nl = md.indexOf('\n', pos);
      const end = nl === -1 ? md.length : nl;
      const h = headingAt(md, pos, end);
      if (h.level !== 0 && secLines > 0) {
        // Save previous section with its title/path
        spans.push(withPages({ start: secStart, end: outPos - 1, title: curTitle || undefined, pathH1: curH1, pathH2: curH2 }));
        secStart = outPos;
        secLines = 0;
        sectionFirstPage = undefined;
      }
      secLines++;
      let lineLen = end - pos;
      if (w !== null && lineNeedsChange(md, pos, end)) {
        if (pos > runStart) w.push(md.slice(runStart, pos));
        lineLen = normalizeNonceLine(w, md, pos, end);
        runStart = end;
      }
      if (trackPages) {
        const pm = md.charCodeAt(pos) === 0x23 ? PAGE_MARKER_RE.exec(md.slice(pos, end)) : null;
        if (pm && Number(pm[1]) >= 1) page = Number(pm[1]);
        if (secLines === 1) sectionFirstPage = page;
      }
      // Update tracking state AFTER saving previous section
      // Caps: section_title <= 500 chars, section_path <= 1000 chars (bound user-controlled input)
      if (h.level === 1) {
        curH1 = cutText(h.capture.trim(), 500);
        curH2 = undefined;
        curTitle = curH1;
      } else if (h.level === 2) {
        curH2 = cutText(h.capture.trim(), 500);
        curTitle = curH2;
      }
      outPos += lineLen;
      if (nl === -1) break;
      outPos += 1;
      pos = nl + 1;
    }
    // Save final section
    spans.push(withPages({ start: secStart, end: outPos, title: curTitle || undefined, pathH1: curH1, pathH2: curH2 }));

    let source = md;
    if (w !== null) {
      if (md.length > runStart) w.push(md.slice(runStart));
      source = w.finish();
    }
    if (out) out.source = source;
    const sections: PagedSection[] = spans.map((sp, i) => {
      const section: PagedSection = { index: i + 1, text: source.slice(sp.start, sp.end), title: sp.title, pathH1: sp.pathH1, pathH2: sp.pathH2 };
      if (sp.pdfPageStart !== undefined) {
        section.pdfPageStart = sp.pdfPageStart;
        section.pdfPageEnd = sp.pdfPageEnd;
      }
      return section;
    });
    return sections.length > 0 ? sections : [{ index: 1, text: normalize ? normalizeNonceSection(md) : md }];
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
        // #426: CRLF -> LF on the Buffer (step 5 for read files), so the decoded text is the only whole-md string.
        markdownText = decoder.decode(stripCrBeforeLf(fileBuffer));
      } catch {
        await cleanup();
        throw new ValidationError('File must be valid UTF-8 encoded text');
      }
    }

    // 5. Normalize line endings (LF only) for consistent hashing. A read file was normalised on its Buffer (one pass,
    // as this replace: a "\r\r\n" keeps one "\r\n"), so only caller text is replaced here.
    if (callerText !== undefined && markdownText.includes('\r\n')) markdownText = markdownText.replace(/\r\n/g, '\n');

    // 6. Validate extracted text size
    const textSizeBytes = Buffer.byteLength(markdownText, 'utf-8');
    const maxTextBytes = this.config.maxExtractedTextMB * 1024 * 1024;
    if (textSizeBytes > maxTextBytes) {
      await cleanup();
      throw new PayloadTooLargeError(
        `Extracted text exceeds ${this.config.maxExtractedTextMB}MB limit`
      );
    }

    // 6b. #426: refuse heading-dense md before any section is built (after the size cap, so an over-size file is 413)
    if (countSectionHeadings(markdownText) > headingCap(markdownText.length)) {
      await cleanup();
      throw new ValidationError(HEADING_CAP_ERROR);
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
    // #426: refused before any write (rows untouched); a rebuild then fails closed with the fixed text.
    assertHeadingCap(markdownText);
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
    const parsed: { source?: string } = {};
    const sections = this.parseSections(markdownText, blockNonce !== null, blockNonce !== null, parsed);
    const rawChunks = this.chunker.chunkSections(sections, { blockNonce, sourceText: parsed.source });
    // #426: the path is built at bind time, once per run of chunks with the same starting section.
    let pathFor = -1;
    let path: string | undefined;
    const chunkPath = (sectionStart: number): string | undefined => {
      if (sectionStart !== pathFor) {
        pathFor = sectionStart;
        const s = sections[sectionStart - 1];
        path = s && sectionPath(s);
      }
      return path;
    };
    const chunks: TextChunk[] = rawChunks.map((chunk, index) => ({
      id: uuidv4(),
      document_id: documentId,
      chunk_index: index,
      content: chunk.content,
      page_start: chunk.section_start,
      page_end: chunk.section_end,
      token_count: chunk.token_count,
      section_title: sections[chunk.section_start - 1]?.title,
      section_path: chunkPath(chunk.section_start),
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
        const content = truncated ? cutText(s.text, MAX_PARENT_CONTENT) : s.text;
        stmt.run(id, documentId, content, s.title ?? null, sectionPath(s) ?? null, s.index, s.index,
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
