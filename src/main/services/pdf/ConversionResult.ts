/**
 * Metadata for a single image item detected on a PDF page.
 * Stored in document_image_pages for future map ingestion (#50).
 */
export interface ImagePageMetadata {
  pageNo: number;
  pictureAreaRatio: number;     // sum of picture areas / page area, clamped to [0, 1]
  isImageDominant: boolean;     // ratio > IMAGE_DOMINANT_THRESHOLD OR label === "map"
  classifierLabel?: string;     // e.g. "map", "chart", "picture" — absent if classification unsupported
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
}
