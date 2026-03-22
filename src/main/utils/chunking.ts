/**
 * Shared text chunking utility for document processing.
 *
 * Used by both PDFExtractor and MarkdownExtractor to split text into
 * overlapping chunks suitable for vector embedding.
 */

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
   * @param sections - Array of sections (e.g., PDF pages or markdown H1/H2 blocks)
   * @returns Array of raw chunks with section tracking (no IDs — caller assigns)
   */
  public chunkSections(sections: Section[]): RawChunk[] {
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

    const chunks: RawChunk[] = [];
    let chunkStart = 0;

    while (chunkStart < fullText.length) {
      const chunkEnd = Math.min(chunkStart + this.config.chunkSize, fullText.length);
      const content = fullText.slice(chunkStart, chunkEnd);

      // Find section_start and section_end for this chunk
      let sectionStart = sections[0]?.index ?? 1;
      let sectionEnd = sections[0]?.index ?? 1;
      for (const so of sectionOffsets) {
        if (chunkStart >= so.start && chunkStart < so.end) sectionStart = so.section;
        if (chunkEnd > so.start && chunkEnd <= so.end) sectionEnd = so.section;
        if (chunkEnd > so.start) sectionEnd = so.section;
      }

      chunks.push({
        content,
        section_start: sectionStart,
        section_end: sectionEnd,
        token_count: Math.ceil(content.length / 4),
      });

      // Advance with overlap
      const advance = this.config.chunkSize - this.config.chunkOverlap;
      chunkStart += advance;

      // Avoid infinite loop on very small texts
      if (advance <= 0) break;
    }

    return chunks;
  }
}
