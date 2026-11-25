import type { PageSize, PartialReason, PictureRegion } from '../recovery/types.js';

/**
 * Metadata for a single image item detected on a PDF page.
 * Stored in document_image_pages for future map ingestion (#50).
 */
export interface ImagePageMetadata {
  pageNo: number;
  pictureAreaRatio: number;     // sum of picture areas / page area, clamped to [0, 1]
  isImageDominant: boolean;     // ratio > IMAGE_DOMINANT_THRESHOLD
  bbox?: {                      // bounding box of largest picture on the page, in page coordinates
    l: number;
    t: number;
    r: number;
    b: number;
  };
}

/**
 * Result of a PDF-to-markdown conversion.
 * Replaces the bare string return type of PdfConverter.convert().
 *
 * imagePageAnalysis: Metadata for ALL pages that contain pictures, not just image-dominant ones.
 * Pages with isImageDominant=false are included for downstream consumers
 * (e.g., issue #50 map ingestion) that need picture metadata regardless of
 * dominance classification.
 */
export interface ConversionResult {
  markdown: string;
  imagePageAnalysis: ImagePageMetadata[];
  /** #273: every picture region of the book (top-left frame, ids assigned), in Docling body order. */
  regions?: PictureRegion[];
  /** #273: Docling's page sizes (points) for P2's page-box check (appendix §B.2). */
  pageSizes?: PageSize[];
  /** #273: per Docling chunk, the absolute page range and how its `## Page N` markers were derived. */
  chunkMeta?: ConversionChunkMeta[];
  /** #273: set by the P5 import wrapper from its text-layer accumulator (appendix §E.5). */
  recovery?: ConversionRecovery;
}

export interface ConversionChunkMeta {
  /** Absolute page before the chunk's first page (`i * CHUNK_SIZE_PAGES`). */
  pageOffset: number;
  pageCount: number;
  /** `'body'`: from `json_content.body` reading order; `'formula'`: the `pageOffset + k + 1` fallback. */
  markers: 'body' | 'formula';
  /** Picture-token count mismatch: every region of the chunk was placed `page_end`. */
  tokenMismatch: boolean;
}

export interface ConversionRecovery {
  status: 'ok' | 'partial';
  reasons: PartialReason[];
  /** Regions whose text-layer lines were read, keyed by region id. */
  regionsRead: number;
  hidden_counts: Record<string, number>;
  page_box_mismatch_pages: number;
}
