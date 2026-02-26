import path from 'path';
import fs from 'fs/promises';
import { Agent } from 'undici';
import type { PdfConverter } from './PdfConverter.js';
import type { ConversionResult, ImagePageMetadata } from './ConversionResult.js';

const ALLOWED_BASE_DIR = path.resolve(process.env.UPLOAD_TEMP_DIR || './temp-uploads');
const TIMEOUT_MS = 1_800_000;  // 30 min — match DOCLING_SERVE_MAX_SYNC_WAIT=1800; large PDFs (179MB+) need >10 min
// Align undici's independent headersTimeout/bodyTimeout with AbortController budget.
// Node's built-in fetch uses undici internally; default headersTimeout is 300s.
// connections: 2 — 1 active + 1 queued; matches DOCLING_SERVE_ENG_LOC_NUM_WORKERS=1
// to prevent connection pool amplification past the sidecar's actual concurrency. (A05)
const httpAgent = new Agent({ headersTimeout: TIMEOUT_MS, bodyTimeout: TIMEOUT_MS, connections: 2 });

const IMAGE_DOMINANT_THRESHOLD = 0.5;
// NOTE (Verification Point #4 — RESOLVED): Live sidecar testing confirms Docling does NOT produce
// `## Page N` markers in its markdown output. filterImageDominantPages() is a no-op in production.
// Future: investigate md_page_break_placeholder API param to inject page markers.
const PAGE_MARKER_REGEX = /^## Page (\d+)/m;

// SEC: Uses negated character class [^)] instead of .* to prevent ReDoS (A08)
const BASE64_IMAGE_REGEX = /!\[[^\]]*\]\(data:[^)]+\)/g;

// ---- Inline Docling JSON shape interfaces (not exported — internal to this module) ----
interface BboxShape { l: number; t: number; r: number; b: number; }
interface ProvShape { page_no: number; bbox: BboxShape; charspan: [number, number]; }
interface PictureItemShape {
  label?: string;
  meta?: { classification?: { predictions?: Array<{ class_name: string; confidence: number }> } };
  prov: ProvShape[];
}
// Docling pages field is an object keyed by page number string, not an array.
// E.g. { "1": { size: { width: 612, height: 792 } }, "2": { ... } }
interface DoclingDocumentShape {
  pictures?: PictureItemShape[];
  pages?: Record<string, { size: { width: number; height: number } }>;
}

/**
 * Validate that filePath resolves to within the expected temp upload directory.
 * Prevents path traversal and injection of unexpected paths.
 * (SEC: A03 — mirrors ClaudeDoclingConverter.validateFilePath at line 27)
 */
function validateFilePath(filePath: string): void {
  // nosemgrep: path-join-resolve-traversal -- this IS the traversal validator; resolve() is intentional
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(ALLOWED_BASE_DIR + path.sep) && resolved !== ALLOWED_BASE_DIR) {
    throw new Error(`DoclingHttpConverter: file path outside allowed directory: ${resolved}`);
  }
  if (/[\x00-\x1f]/.test(filePath)) {
    throw new Error('DoclingHttpConverter: file path contains control characters');
  }
}

/**
 * Compute per-page image metadata from a Docling JSON document.
 * Returns metadata for ALL pages that contain pictures (not just dominant ones).
 * isImageDominant=true when area ratio > threshold OR classifierLabel === "map".
 *
 * A4: Runtime type guards applied throughout.
 * A5: classifierLabel sanitized (truncated to 100 chars, control chars stripped).
 */
export function computeImageDominantPages(doc: unknown): ImagePageMetadata[] {
  // A4: top-level type guards
  if (typeof doc !== 'object' || doc === null) return [];
  const d = doc as DoclingDocumentShape;
  // pages is a Record keyed by page number string — reject if not a plain object
  if (!Array.isArray(d.pictures) || typeof d.pages !== 'object' || d.pages === null || Array.isArray(d.pages)) return [];
  if (!d.pictures.length || !Object.keys(d.pages).length) return [];

  // Build page dimension map: page_no → { width, height }
  const pageDims = new Map<number, { width: number; height: number }>();
  for (const [pageNoStr, page] of Object.entries(d.pages)) {
    const pageNo = parseInt(pageNoStr, 10);
    if (Number.isFinite(pageNo) && page?.size) {
      pageDims.set(pageNo, page.size);
    }
  }

  // Aggregate picture area per page
  // classificationLabels: from meta.predicted_classes only (requires do_picture_classification=true).
  // These are separated from structural labels (pic.label = 'picture') which are always present.
  const pageData = new Map<number, {
    totalPictureArea: number;
    classificationLabels: string[];
    largestBbox: BboxShape | null;
    largestArea: number;
  }>();

  for (const pic of d.pictures) {
    // ADV1: Pictures with empty prov[] are silently skipped — no page location available
    for (const prov of pic.prov) {
      const { page_no, bbox } = prov;

      // A4: Guard bbox arithmetic — skip picture if any bbox value is non-finite
      if (!Number.isFinite(bbox.l) || !Number.isFinite(bbox.t) ||
          !Number.isFinite(bbox.r) || !Number.isFinite(bbox.b)) {
        continue; // skip picture with invalid bbox
      }

      const pictureArea = Math.abs((bbox.r - bbox.l) * (bbox.t - bbox.b));
      const entry = pageData.get(page_no) ?? {
        totalPictureArea: 0, classificationLabels: [], largestBbox: null, largestArea: 0
      };
      entry.totalPictureArea += pictureArea;
      // Only collect classification labels from classification.predictions (not structural pic.label).
      // pic.label is always 'picture' for PictureItems — it's a Docling structural label,
      // not a classifier output. classificationAbsent tracks whether the classifier ran.
      if (pic.meta?.classification?.predictions?.[0]?.class_name) {
        entry.classificationLabels.push(pic.meta.classification.predictions[0].class_name);
      }
      if (pictureArea > entry.largestArea) {
        entry.largestArea = pictureArea;
        entry.largestBbox = bbox;
      }
      pageData.set(page_no, entry);
    }
  }

  const results: ImagePageMetadata[] = [];
  let classificationAbsent = true;

  for (const [page_no, data] of pageData) {
    const dims = pageDims.get(page_no);

    let ratio = 0;
    // A4: Guard page size — skip ratio computation if dims are missing or non-positive
    if (dims &&
        Number.isFinite(dims.width) && Number.isFinite(dims.height) &&
        dims.width > 0 && dims.height > 0) {
      const pageArea = dims.width * dims.height;
      ratio = Math.min(data.totalPictureArea / pageArea, 1);
    }
    // ADV2: Missing page dimensions → ratio defaults to 0 (page not flagged as dominant)

    // classifierLabel: most specific classification label from predicted_classes.
    // undefined when do_picture_classification was not active or no labels were returned.
    const uniqueClassLabels = [...new Set(data.classificationLabels)];
    const rawLabel = uniqueClassLabels.find(l => l !== 'picture' && l !== 'chart')
      ?? (uniqueClassLabels.length > 0 ? uniqueClassLabels[0] : undefined);
    if (rawLabel) classificationAbsent = false;

    // A5: Sanitize classifierLabel before storage
    const classifierLabel = rawLabel
      ? rawLabel.slice(0, 100).replace(/[\x00-\x1f\x7f]/g, '')
      : undefined;

    const isImageDominant =
      ratio > IMAGE_DOMINANT_THRESHOLD ||
      classifierLabel === 'map';

    results.push({
      pageNo: page_no,
      pictureAreaRatio: ratio,
      isImageDominant,
      ...(classifierLabel !== undefined ? { classifierLabel } : {}),
      ...(data.largestBbox !== null ? { bbox: data.largestBbox } : {}),
    });
  }

  // Risk #3: warn if classification appears to be unavailable
  if (d.pictures.length > 0 && classificationAbsent) {
    console.warn('[DoclingHttpConverter] do_picture_classification appears unsupported — filtering by area ratio only');
  }

  return results;
}

/**
 * Filter out image-dominant page sections from markdown.
 * Splits on "## Page N" markers (lookahead preserves the marker in each section).
 * Non-dominant pages and pre-page preamble are retained.
 *
 * NOTE (Verification Point #4): PAGE_MARKER_REGEX format `## Page N` inferred from
 * GameDataExtractor usage. Needs live sidecar verification before merge.
 */
export function filterImageDominantPages(
  markdown: string,
  dominantPageNos: Set<number>
): string {
  if (dominantPageNos.size === 0) return markdown;

  // Split on page markers, keeping the marker in each section via lookahead
  const sections = markdown.split(/(?=^## Page \d+)/m);
  const kept: string[] = [];

  for (const section of sections) {
    const match = section.match(PAGE_MARKER_REGEX);
    if (!match) {
      // Pre-page preamble (title, metadata before first ## Page marker) — always keep
      kept.push(section);
      continue;
    }
    const pageNo = parseInt(match[1], 10);
    if (!dominantPageNos.has(pageNo)) {
      kept.push(section);
    }
  }

  return kept.join('');
}

/**
 * Strip inline base64 image literals from markdown.
 * Applied after page-section filtering to remove residual embedded images.
 */
export function stripBase64Images(markdown: string): string {
  return markdown.replace(BASE64_IMAGE_REGEX, '');
}

export class DoclingHttpConverter implements PdfConverter {
  private readonly baseUrl: string;

  constructor() {
    this.baseUrl = (process.env.DOCLING_URL || 'http://docling:5001').replace(/\/$/, '');
  }

  async convert(filePath: string): Promise<ConversionResult> {
    // SEC: Validate path is within expected temp directory before sending to sidecar
    validateFilePath(filePath);

    const filename = path.basename(filePath);

    const MAX_ATTEMPTS = 2;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

      let response: Response;
      try {
        const pdfBuffer = await fs.readFile(filePath);
        const formData = new FormData();
        formData.append('files', new Blob([pdfBuffer], { type: 'application/pdf' }), filename);
        formData.append('to_formats', 'md');
        // JSON format omitted intentionally: the full Docling JSON response for illustrated
        // sourcebooks (460 pages) exceeds V8's hard string limit (~512MB) and is not usable.
        // imagePageAnalysis returns [] when json_content is absent — acceptable because
        // filterImageDominantPages() is a no-op in production (Docling does not emit
        // '## Page N' markers; see NOTE at PAGE_MARKER_REGEX declaration).
        // TODO: Re-enable per-chunk when PDF chunking is implemented (each chunk's JSON
        // response will be proportionally smaller and within V8 limits).
        formData.append('from_formats', 'pdf');
        // Publisher PDFs are digital-native — OCR is unnecessary and triggers a confirmed
        // EasyOCR upstream memory leak (github.com/docling-project/docling/issues/1343).
        // Disabling OCR is the single largest memory reduction for illustrated sourcebooks.
        formData.append('do_ocr', 'false');
        // Explicit off: do_picture_description causes confirmed indefinite hangs on
        // image-heavy pages (github.com/docling-project/docling/issues/1797).
        // Default is false; set explicitly for clarity and forward-compat.
        formData.append('do_picture_description', 'false');
        // do_picture_classification omitted when JSON format not requested — classification
        // data is embedded in json_content only, unused without that format.
        response = await fetch(`${this.baseUrl}/v1/convert/file`, {
          method: 'POST',
          body: formData,
          signal: controller.signal,
          dispatcher: httpAgent,
        } as RequestInit);
      } finally {
        clearTimeout(timer);
      }

      if (!response.ok) {
        const isTransient = response.status === 502 || response.status === 503;
        if (isTransient && attempt < MAX_ATTEMPTS) {
          console.warn(`[DoclingHttpConverter] HTTP ${response.status} on attempt ${attempt}/${MAX_ATTEMPTS}, retrying in 5s`);
          await new Promise(r => setTimeout(r, 5_000));
          continue;
        }
        const body = await response.text().catch(() => '(unreadable)');
        console.error(`[DoclingHttpConverter] sidecar HTTP ${response.status}: ${body.slice(0, 500)}`); // nosemgrep: console-log-express, unsafe-formatstring
        throw new Error(`DoclingHttpConverter: sidecar returned HTTP ${response.status}`);
      }

      // SEC: Guard against oversized sidecar responses before parsing (A05 — defence-in-depth)
      // Use arrayBuffer() to read the actual bytes — content-length header is optional and unreliable
      // (absent → parseInt returns 0 → header check always passes → unbounded response.json() call).
      // Markdown-only responses (JSON format removed): 460-page illustrated sourcebook
      // produces ~30-50MB markdown. 200MB ceiling gives 4× headroom vs. observed peak
      // and stays safely within the 4G daemon-master container limit (no heap multiplier
      // from decode+parse on a string this size). If JSON format is re-enabled per-chunk
      // (#102), raise this proportionally to the chunk page count. (A05 — defence-in-depth)
      const MAX_RESPONSE_BYTES = 200 * 1024 * 1024; // 200MB — markdown-only ceiling
      const rawBuffer = await response.arrayBuffer();
      if (rawBuffer.byteLength > MAX_RESPONSE_BYTES) {
        throw new Error(
          `DoclingHttpConverter: sidecar response too large (${rawBuffer.byteLength} bytes)`
        );
      }

      const json = JSON.parse(new TextDecoder().decode(rawBuffer)) as {
        document?: {
          md_content?: string | null;
          json_content?: DoclingDocumentShape | null;
        };
        status?: string;
        errors?: unknown[];
      };

      const md = json?.document?.md_content;
      if (!md || typeof md !== 'string' || !md.trim()) {
        throw new Error('DoclingHttpConverter: empty md_content in sidecar response');
      }
      // SEC: Sanity ceiling on markdown length — defence-in-depth against rogue/malfunctioning sidecar (A08)
      // Aligned with MAX_EXTRACTED_TEXT_MB (500MB default) — large sourcebooks can produce substantial markdown
      const MAX_MARKDOWN_BYTES = 500 * 1024 * 1024; // 500MB — matches MAX_EXTRACTED_TEXT_MB server config
      if (md.length > MAX_MARKDOWN_BYTES) {
        throw new Error(
          `DoclingHttpConverter: md_content exceeds maximum expected length (${md.length} bytes)`
        );
      }

      // Compute image-dominant pages from JSON (if available)
      const imagePageAnalysis: ImagePageMetadata[] = [];
      const jsonContent = json?.document?.json_content;
      if (jsonContent && typeof jsonContent === 'object') {
        // A1: Structural guard — avoid re-serializing to check size (memory efficiency)
        const pics = (jsonContent as DoclingDocumentShape).pictures;
        const pages = (jsonContent as DoclingDocumentShape).pages;
        const hasSaneStructure =
          (!pics || pics.length <= 10_000) &&
          (!pages || Object.keys(pages).length <= 10_000);
        if (hasSaneStructure) {
          const computed = computeImageDominantPages(jsonContent);
          imagePageAnalysis.push(...computed);
        }
      }

      // Build set of dominant page numbers for fast lookup
      const dominantPageNos = new Set(
        imagePageAnalysis
          .filter(p => p.isImageDominant)
          .map(p => p.pageNo)
      );

      // Filter → base64 strip → return
      const filtered = filterImageDominantPages(md.trim(), dominantPageNos);
      const cleaned = stripBase64Images(filtered);

      if (!cleaned.trim()) {
        throw new Error('DoclingHttpConverter: markdown is empty after filtering');
      }

      return { markdown: cleaned, imagePageAnalysis };
    }

    // Unreachable — loop always returns or throws — required for TypeScript exhaustiveness
    throw new Error('DoclingHttpConverter: conversion failed after all attempts');
  }
}
