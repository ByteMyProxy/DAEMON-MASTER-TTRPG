/**
 * Shared text chunking utility for document processing.
 *
 * Used by both PDFExtractor and MarkdownExtractor to split text into
 * overlapping chunks suitable for vector embedding.
 */

import { BLOCK_CLOSE_RE, BLOCK_OPEN_RE, PAGE_MARKER_RE } from '../services/recovery/types.js';

export interface ChunkingConfig {
  chunkSize: number;      // Target characters per chunk (default: 1024)
  chunkOverlap: number;   // Overlap between chunks (default: 150)
}

export interface Section {
  index: number;   // Section number (1-based for pages, section headers)
  text: string;    // Section text content
  title?: string;  // H1/H2 header text; undefined for PDF pages
  path?: string;   // Full breadcrumb ("H1 > H2"); undefined for PDFs
}

export interface RawChunk {
  content: string;
  section_start: number;  // First section this chunk touches
  section_end: number;    // Last section this chunk touches
  token_count: number;    // Estimated tokens (length / 4)
  /** #273 contract (Phase 0): ids of the recovered `dm:block`s the chunk contains; filled by the P4 chunker. */
  region_ids?: string[];
  /** #273 (N15): absolute PDF pages from the `## Page N` markers; set only when `blockNonce !== null`. */
  pdf_page_start?: number;
  pdf_page_end?: number;
}

export interface ChunkOptions {
  /**
   * #273: the conversion nonce from the sidecar (appendix C.2). `null` (a `.md` upload, a legacy book, a campaign PDF)
   * recognises no recovered block and emits no `pdf_page_*`, so the chunks equal the pre-#273 window byte for byte.
   */
  blockNonce: string | null;
}

/** #273 (D7): a recovered block of at most this many characters is one chunk; a larger one is split on rows. */
export const RECOVERED_BLOCK_MAX_CHARS = 1200;

/** A table separator row (`|---|:--:|`). Compaction applies only inside recovered blocks (N14). */
const SEPARATOR_ROW_RE = /^\|(?:[ \t]*:?-+:?[ \t]*\|)+[ \t]*$/;

function compactSeparatorRow(line: string): string {
  return SEPARATOR_ROW_RE.test(line) ? line.replace(/-{3,}/g, '---') : line;
}

export interface BlockSpan {
  /** Offset of the open sentinel line in the full text. */
  start: number;
  /** Offset just past the close sentinel line (before its newline). */
  end: number;
  regionId: string;
  /** Lines between the sentinels. */
  inner: string[];
}

/**
 * Find the recovered blocks whose sentinels carry `nonce` (appendix C.1). Detection is by sentinel only: a visible
 * `[Recovered ...]` label without sentinels, or sentinels with another nonce, is plain text. An open sentinel with no
 * matching close (or followed by another open first) is plain text too.
 */
export function findBlocks(fullText: string, nonce: string): BlockSpan[] {
  const blocks: BlockSpan[] = [];
  let open: { start: number; regionId: string; innerFrom: number } | null = null;
  let pos = 0;
  while (pos <= fullText.length) {
    const nl = fullText.indexOf('\n', pos);
    const lineEnd = nl === -1 ? fullText.length : nl;
    const line = fullText.slice(pos, lineEnd);
    const openMatch = BLOCK_OPEN_RE.exec(line);
    if (openMatch && openMatch[1] === nonce) {
      open = { start: pos, regionId: openMatch[2], innerFrom: lineEnd + 1 };
    } else if (open) {
      const closeMatch = BLOCK_CLOSE_RE.exec(line);
      if (closeMatch && closeMatch[1] === nonce) {
        const innerText = open.innerFrom <= pos - 1 ? fullText.slice(open.innerFrom, pos - 1) : '';
        blocks.push({ start: open.start, end: lineEnd, regionId: open.regionId, inner: innerText === '' ? [] : innerText.split('\n') });
        open = null;
      }
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  return blocks;
}

/** Offsets and values of the `## Page N` marker lines (N >= 1) in the full text, in order. */
function findPageMarkers(fullText: string): Array<{ pos: number; page: number }> {
  const markers: Array<{ pos: number; page: number }> = [];
  let pos = 0;
  while (pos < fullText.length) {
    const nl = fullText.indexOf('\n', pos);
    const lineEnd = nl === -1 ? fullText.length : nl;
    const m = PAGE_MARKER_RE.exec(fullText.slice(pos, lineEnd));
    if (m) {
      const page = Number(m[1]);
      if (Number.isInteger(page) && page >= 1) markers.push({ pos, page });
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  return markers;
}

/**
 * Split a recovered block's inner lines into chunks of at most `RECOVERED_BLOCK_MAX_CHARS` where possible. The first
 * line is the label; when lines 2-3 are a table header and separator row they are the header. Every part repeats the
 * label and the header; a single row longer than the remaining room is cut by characters.
 */
function splitBlock(inner: string[]): string[] {
  const lines = inner.map(compactSeparatorRow);
  const whole = lines.join('\n');
  if (whole.length <= RECOVERED_BLOCK_MAX_CHARS) return whole.trim().length === 0 ? [] : [whole];

  const hasHeader = lines.length >= 3 && lines[1].startsWith('|') && SEPARATOR_ROW_RE.test(lines[2]);
  const prefixLines = hasHeader ? lines.slice(0, 3) : lines.slice(0, 1);
  const rows = lines.slice(prefixLines.length);
  const prefix = prefixLines.join('\n');
  const room = Math.max(1, RECOVERED_BLOCK_MAX_CHARS - prefix.length - 1);

  const parts: string[] = [];
  let current: string[] = [];
  let currentLen = 0;
  const flush = (): void => {
    if (current.length > 0) parts.push(`${prefix}\n${current.join('\n')}`);
    current = [];
    currentLen = 0;
  };
  for (const row of rows) {
    const pieces: string[] = [];
    for (let i = 0; i < row.length; i += room) pieces.push(row.slice(i, i + room));
    if (pieces.length === 0) pieces.push('');
    for (const piece of pieces) {
      const added = (current.length > 0 ? 1 : 0) + piece.length;
      if (current.length > 0 && currentLen + added > room) flush();
      currentLen += (current.length > 0 ? 1 : 0) + piece.length;
      current.push(piece);
    }
  }
  flush();
  return parts.length > 0 ? parts : [prefix];
}


/** Collapse runs of spaces/tabs produced by Docling wide-column table formatting.
 *  Whitespace padding dilutes vector embeddings — a chunk that is 90% spaces
 *  produces an embedding dominated by whitespace rather than semantic content.
 *  Applied only to content destined for ChromaDB; LLM extraction uses its own
 *  normalizeDoclingMarkdown() pipeline and is unaffected by this change.
 */
function normalizeTableWhitespace(text: string): string {
  return text.replace(/[ \t]{2,}/g, ' ');
}

export class DocumentChunker {
  private config: ChunkingConfig;

  constructor(config: Partial<ChunkingConfig> = {}) {
    this.config = {
      chunkSize: config.chunkSize ?? 1024,
      chunkOverlap: config.chunkOverlap ?? 150
    };
  }

  /**
   * Chunk sectioned text into overlapping chunks.
   *
   * Algorithm matches PDFExtractor.chunkText() (lines 114-165):
   * 1. Concatenate all section texts with newlines
   * 2. Build section offset map (character position -> section number)
   * 3. Sliding window: extract chunkSize chars, advance by (chunkSize - chunkOverlap)
   * 4. Track section boundaries for each chunk using offset map
   * 5. Estimate tokens as content.length / 4
   *
   * #273 (segment-based): with `opts.blockNonce` set, the text is split into plain segments and recovered blocks
   * (sentinels with that nonce). Plain segments go through the unchanged window; each block becomes one chunk, or
   * several split on rows, with the sentinels stripped, separator rows compacted and `region_ids = [regionId]`.
   * `pdf_page_start/end` come from the `## Page N` markers, only when `blockNonce !== null` (N15). With no
   * `opts` or `blockNonce: null` the output equals the pre-#273 window byte for byte.
   *
   * @param sections - Array of sections (e.g., PDF pages or markdown H1/H2 blocks)
   * @returns Array of raw chunks with section tracking (no IDs — caller assigns)
   */
  public chunkSections(sections: Section[], opts?: ChunkOptions): RawChunk[] {
    // Build full text with section boundary tracking
    const normalizedTexts = sections.map(s => normalizeTableWhitespace(s.text));
    const fullText = normalizedTexts.join('\n');
    if (fullText.trim().length === 0) return [];

    // Build section offset map for tracking section numbers per character position.
    // Use normalizedTexts[i].length (not s.text.length) so offsets stay in sync with
    // fullText, which is built from normalized text. Mismatching lengths cause chunks
    // from table-heavy sections to be assigned wrong section_start values (issue #213).
    const sectionOffsets: Array<{ start: number; end: number; section: number }> = [];
    let offset = 0;
    for (let i = 0; i < sections.length; i++) {
      const len = normalizedTexts[i].length;
      sectionOffsets.push({ start: offset, end: offset + len, section: sections[i].index });
      offset += len + 1; // +1 for newline
    }

    const sectionRange = (chunkStart: number, chunkEnd: number): { sectionStart: number; sectionEnd: number } => {
      let sectionStart = sections[0]?.index ?? 1;
      let sectionEnd = sections[0]?.index ?? 1;
      for (const so of sectionOffsets) {
        if (chunkStart >= so.start && chunkStart < so.end) sectionStart = so.section;
        if (chunkEnd > so.start && chunkEnd <= so.end) sectionEnd = so.section;
        if (chunkEnd > so.start) sectionEnd = so.section;
      }
      return { sectionStart, sectionEnd };
    };

    const nonce = opts?.blockNonce ?? null;
    const markers = nonce !== null ? findPageMarkers(fullText) : [];
    // Page of the last `## Page N` marker at or before `pos`; undefined before the first marker.
    const pageAt = (pos: number): number | undefined => {
      let page: number | undefined;
      for (const m of markers) {
        if (m.pos > pos) break;
        page = m.page;
      }
      return page;
    };
    const withPages = (chunk: RawChunk, start: number, end: number): RawChunk => {
      if (nonce === null) return chunk;
      const last = Math.max(start, end - 1);
      let first = pageAt(start);
      if (first === undefined) first = markers.find((m) => m.pos >= start && m.pos <= last)?.page;
      const lastPage = pageAt(last);
      if (first === undefined || lastPage === undefined) return chunk;
      chunk.pdf_page_start = first;
      chunk.pdf_page_end = Math.max(first, lastPage);
      return chunk;
    };

    const chunks: RawChunk[] = [];

    // The unchanged pre-#273 window, run over [segStart, segEnd) of the full text.
    const windowChunks = (segStart: number, segEnd: number): void => {
      let chunkStart = segStart;
      while (chunkStart < segEnd) {
        const chunkEnd = Math.min(chunkStart + this.config.chunkSize, segEnd);
        const content = fullText.slice(chunkStart, chunkEnd);
        const { sectionStart, sectionEnd } = sectionRange(chunkStart, chunkEnd);

        chunks.push(withPages({
          content,
          section_start: sectionStart,
          section_end: sectionEnd,
          token_count: Math.ceil(content.length / 4),
        }, chunkStart, chunkEnd));

        // Advance with overlap
        const advance = this.config.chunkSize - this.config.chunkOverlap;
        chunkStart += advance;

        // Avoid infinite loop on very small texts
        if (advance <= 0) break;
      }
    };

    const blocks = nonce !== null ? findBlocks(fullText, nonce) : [];
    if (blocks.length === 0) {
      windowChunks(0, fullText.length);
      return chunks;
    }

    let cursor = 0;
    for (const block of blocks) {
      if (fullText.slice(cursor, block.start).trim().length > 0) windowChunks(cursor, block.start);
      const { sectionStart, sectionEnd } = sectionRange(block.start, block.end);
      for (const content of splitBlock(block.inner)) {
        chunks.push(withPages({
          content,
          section_start: sectionStart,
          section_end: sectionEnd,
          token_count: Math.ceil(content.length / 4),
          region_ids: [block.regionId],
        }, block.start, block.end));
      }
      cursor = block.end + 1;
    }
    if (cursor < fullText.length && fullText.slice(cursor).trim().length > 0) windowChunks(cursor, fullText.length);

    return chunks;
  }
}
