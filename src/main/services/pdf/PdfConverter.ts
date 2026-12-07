import type { ConversionResult } from './ConversionResult.js';
import type { PageSize, PictureRegion } from '../recovery/types.js';

/**
 * #273 (appendix §E.5): per-chunk hook the converter awaits after each Docling response and before the next
 * request. `chunkBuffer` is the chunk's PDF bytes, `pageOffset` the absolute page before its first page, `regions`
 * the chunk's picture regions (top-left frame, ids assigned) and `pageSizes` Docling's page sizes for P2's box
 * check. It never throws; it records `partial` in the caller's accumulator.
 */
export type ConvertChunkHook = (
  chunkBuffer: Buffer,
  pageOffset: number,
  regions: PictureRegion[],
  pageSizes: PageSize[],
) => Promise<void>;

export interface ConvertOptions {
  /** SHA-256 hex of the PDF; the `regionId` frame key. */
  pdfSha256?: string;
  /** The conversion nonce (16 hex): page-break sentinel and block markers. */
  nonce?: string;
  onChunk?: ConvertChunkHook;
}

/**
 * Pluggable PDF-to-markdown converter interface.
 * Implementations: DoclingHttpConverter (production), ClaudeDoclingConverter, MupdfTextConverter (fallback, kind 'pdf-parse': the isolated mupdf page-text child, #423).
 */
export interface PdfConverter {
  /** #333: the converter identity stamped on the sidecar (`converter_kind`); required, never defaulted. */
  readonly kind: 'docling-http' | 'claude-docling' | 'pdf-parse';
  /**
   * Convert a PDF or Markdown file to markdown text.
   * @param filePath Absolute path to the source file
   * @param opts #273 recovery options; converters that do not recover regions ignore them
   * @returns ConversionResult containing filtered markdown and image page metadata
   * @throws Error on conversion failure (caller decides fallback strategy)
   */
  convert(filePath: string, opts?: ConvertOptions): Promise<ConversionResult>;
}
