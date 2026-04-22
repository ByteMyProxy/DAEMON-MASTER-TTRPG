import path from 'path';
import fs from 'fs/promises';
import { Agent } from 'undici';
import { execFile } from 'child_process';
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
// Sentinel emitted by Docling at each page break (md_page_break_placeholder).
// Docling does NOT expand {page_no} — use a static token, then replace with ## Page N in convertChunk().
const PAGE_BREAK_SENTINEL = '__DM_PAGE_BREAK__';
const PAGE_MARKER_REGEX = /^## Page (\d+)/m;

// SEC: Uses negated character class [^)] instead of .* to prevent ReDoS (A08)
const BASE64_IMAGE_REGEX = /!\[[^\]]*\]\(data:[^)]+\)/g;

// Number of PDF pages per Docling conversion request.
// 50 pages: upper bound of community-recommended 20-50 range.
// Each chunk's JSON response is ~75MB (vs 698MB for 460 pages) — well within V8's ~512MB limit.
const CHUNK_SIZE_PAGES = 50;
// SEC: S1 — guard against adversarial PDFs claiming enormous page counts (A05:2021)
const MAX_PDF_PAGES = 10_000;

function runQpdf(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('qpdf', args, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
}

// ---- Inline Docling JSON shape interfaces (not exported — internal to this module) ----
interface BboxShape { l: number; t: number; r: number; b: number; }
interface ProvShape { page_no: number; bbox: BboxShape; charspan: [number, number]; }
interface PictureItemShape {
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
 * isImageDominant=true when area ratio > IMAGE_DOMINANT_THRESHOLD.
 *
 * A4: Runtime type guards applied throughout.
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
  const pageData = new Map<number, {
    totalPictureArea: number;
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
        totalPictureArea: 0, largestBbox: null, largestArea: 0
      };
      entry.totalPictureArea += pictureArea;
      if (pictureArea > entry.largestArea) {
        entry.largestArea = pictureArea;
        entry.largestBbox = bbox;
      }
      pageData.set(page_no, entry);
    }
  }

  const results: ImagePageMetadata[] = [];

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

    const isImageDominant = ratio > IMAGE_DOMINANT_THRESHOLD;

    results.push({
      pageNo: page_no,
      pictureAreaRatio: ratio,
      isImageDominant,
      ...(data.largestBbox !== null ? { bbox: data.largestBbox } : {}),
    });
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

/**
 * Split a PDF file into chunks of at most chunkSizePages pages each using qpdf.
 * Operates at the filesystem level — avoids loading the full document into any
 * in-process heap (WASM or V8), making it safe for large PDFs.
 *
 * SEC: S1 — MAX_PDF_PAGES guard prevents resource exhaustion on adversarial inputs (A05:2021).
 * Exported for unit testing (consistent with computeImageDominantPages export pattern).
 */
export async function splitPdf(filePath: string, chunkSizePages: number): Promise<Buffer[]> {
  const stdout = await runQpdf(['--show-npages', filePath]);
  const totalPages = parseInt(stdout.trim(), 10);
  if (isNaN(totalPages) || totalPages <= 0) {
    throw new Error(`splitPdf: could not determine page count from qpdf: ${stdout.trim()}`);
  }

  if (totalPages > MAX_PDF_PAGES) {
    throw new Error(`splitPdf: PDF has ${totalPages} pages (max ${MAX_PDF_PAGES})`);
  }

  if (totalPages <= chunkSizePages) {
    return [await fs.readFile(filePath)];
  }

  const dir = path.dirname(filePath);
  const stem = path.basename(filePath, '.pdf');
  const chunks: Buffer[] = [];

  for (let start = 0; start < totalPages; start += chunkSizePages) {
    const end = Math.min(start + chunkSizePages, totalPages);
    const chunkPath = path.join(dir, `${stem}-chunk-${start}.pdf`); // nosemgrep: path-join-resolve-traversal -- dir/stem derived from filePath, validated by validateFilePath() in convert() before splitPdf() is called (A01)
    try {
      // qpdf page ranges are 1-based inclusive
      await runQpdf([filePath, '--pages', '.', `${start + 1}-${end}`, '--', chunkPath]);
      chunks.push(await fs.readFile(chunkPath));
    } finally {
      await fs.unlink(chunkPath).catch(() => {});
    }
  }

  return chunks;
}

/**
 * Normalize mixed-case artifacts in markdown headings produced by Docling's interpretation
 * of decorative/stylized PDF fonts. Applies per-word detection: a word with ≥ 3 adjacent
 * letter case-change points is treated as an artifact and normalized to Titlecase.
 * Words with no lowercase letters (all-caps acronyms: NPC, ICE, AI…) are skipped.
 * Single-character tokens are skipped — drop-cap fragments handled downstream by
 * GameDataExtractor.normalizeDoclingMarkdown().
 * Applied to H1/H2/H3 lines only; body text is untouched.
 * SEC: Input is bounded by upstream MAX_MARKDOWN_BYTES (500MB) ceiling in
 * convertChunk(). Do not call on untrusted input without first validating size. (A05)
 */
export function normalizeDoclingHeadings(markdown: string): string {
  return markdown
    .split('\n')
    .map(line => {
      const m = line.match(/^(#{1,3}) (.+)$/);
      if (!m) return line;
      const [, hashes, text] = m;
      const words = text.split(' ').map(word => {
        if (word.length <= 1) return word;                 // single-char token → skip
        if (!/[a-z]/.test(word)) return word;              // all-caps (acronym) → skip
        let changes = 0;
        for (let i = 0; i < word.length - 1; i++) {
          const a = word[i], b = word[i + 1];
          if (/[a-zA-Z]/.test(a) && /[a-zA-Z]/.test(b)) {
            // ASCII ordering: uppercase A-Z (65–90) all sort before lowercase a (97).
            // So (ch >= 'a') is TRUE iff ch is lowercase, FALSE iff uppercase.
            // Different case on both sides → count as one intra-word case-change point.
            if ((a >= 'a') !== (b >= 'a')) changes++;
          }
        }
        return changes >= 3
          ? word[0].toUpperCase() + word.slice(1).toLowerCase()
          : word;
      });
      return `${hashes} ${words.join(' ')}`;
    })
    .join('\n');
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
    const chunks = await splitPdf(filePath, CHUNK_SIZE_PAGES);

    if (chunks.length === 1) {
      // Small PDF (≤ CHUNK_SIZE_PAGES pages) — single request, no join overhead
      const result = await this.convertChunk(chunks[0], filename, 0);
      if (!result.markdown.trim()) {
        throw new Error('DoclingHttpConverter: markdown is empty after filtering');
      }
      return { ...result, markdown: normalizeDoclingHeadings(result.markdown) };
    }

    // Large PDF — process chunks sequentially, then merge results.
    // Sequential matches DOCLING_SERVE_ENG_LOC_NUM_WORKERS=1; parallel requests would queue anyway.
    const markdowns: string[] = [];
    const allImageAnalysis: ImagePageMetadata[] = [];

    for (let i = 0; i < chunks.length; i++) {
      const pageOffset = i * CHUNK_SIZE_PAGES;
      const result = await this.convertChunk(chunks[i], `${filename}-chunk-${i + 1}`, pageOffset);
      markdowns.push(result.markdown);
      allImageAnalysis.push(...result.imagePageAnalysis);
    }

    const combined = markdowns.join('\n\n');
    if (!combined.trim()) {
      throw new Error('DoclingHttpConverter: markdown is empty after chunked conversion');
    }

    return { markdown: normalizeDoclingHeadings(combined), imagePageAnalysis: allImageAnalysis };
  }

  /**
   * Convert a single PDF buffer (one chunk) via the Docling sidecar.
   *
   * Re-enables JSON format and md_page_break_placeholder now that per-chunk responses
   * are ~75MB — well within V8's ~512MB string limit.
   * do_picture_classification is kept false: confirmed to cause md_content=NULL for
   * certain PDFs with the installed Docling version (2026-03-09 regression).
   *
   * B1 ordering (mandatory): filter using chunk-relative page numbers FIRST,
   * then apply pageOffset to imagePageAnalysis for full-document page numbering.
   *
   * @param chunkBuffer  PDF bytes for this chunk
   * @param filename     Name sent to Docling (used in logs; chunk N uses `original-chunk-N`)
   * @param pageOffset   i * CHUNK_SIZE_PAGES — added to each imagePageAnalysis.pageNo
   */
  private async convertChunk(
    chunkBuffer: Buffer,
    filename: string,
    pageOffset: number,
  ): Promise<ConversionResult> {
    const MAX_ATTEMPTS = 2;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

      let response: Response;
      try {
        const formData = new FormData();
        // Wrap in Uint8Array: Node.js Buffer's .buffer is typed as ArrayBufferLike (includes
        // SharedArrayBuffer), but Blob only accepts ArrayBuffer. new Uint8Array() gives TypeScript
        // the narrower ArrayBuffer-backed type it requires.
        formData.append('files', new Blob([new Uint8Array(chunkBuffer)], { type: 'application/pdf' }), filename);
        formData.append('to_formats', 'md');
        // JSON format re-enabled: per-chunk responses are ~75MB (vs 698MB full-doc),
        // well within V8's ~512MB string limit. Enables computeImageDominantPages() and
        // do_picture_classification per chunk.
        formData.append('to_formats', 'json');
        formData.append('from_formats', 'pdf');
        // Publisher PDFs are digital-native — OCR is unnecessary and triggers a confirmed
        // EasyOCR upstream memory leak (github.com/docling-project/docling/issues/1343).
        formData.append('do_ocr', 'false');
        // Explicit off: do_picture_description causes confirmed indefinite hangs on
        // image-heavy pages (github.com/docling-project/docling/issues/1797).
        formData.append('do_picture_description', 'false');
        // Disabled: do_picture_classification=true causes Docling to return md_content=NULL
        // for certain PDFs (confirmed via progressive field isolation testing, 2026-03-09).
        // Root cause: the installed Docling version does not reliably support this flag.
        // isImageDominant falls back to area-ratio comparison; classifierLabel will be undefined.
        formData.append('do_picture_classification', 'false');
        // Docling inserts this string verbatim at each page break — {page_no} is NOT expanded.
        // We use a static sentinel here, then replace each occurrence with ## Page N in the
        // post-processing step below, using an incrementing counter offset by pageOffset.
        formData.append('md_page_break_placeholder', `\n${PAGE_BREAK_SENTINEL}\n`);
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

      // Per-chunk JSON responses: ~75MB for 50-page illustrated chunk. 200MB ceiling
      // gives >2× headroom. Raise proportionally only if CHUNK_SIZE_PAGES increases. (A05)
      const MAX_RESPONSE_BYTES = 200 * 1024 * 1024;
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
      const MAX_MARKDOWN_BYTES = 500 * 1024 * 1024;
      if (md.length > MAX_MARKDOWN_BYTES) {
        throw new Error(
          `DoclingHttpConverter: md_content exceeds maximum expected length (${md.length} bytes)`
        );
      }

      // Compute image-dominant pages from JSON (chunk-relative page numbers, e.g. 1..50)
      const chunkImageAnalysis: ImagePageMetadata[] = [];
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
          chunkImageAnalysis.push(...computed);
        }
      }

      // B1: Correct ordering — filter with chunk-relative page numbers FIRST,
      // then apply pageOffset to imagePageAnalysis for full-document page numbering.
      //
      // Step 1: build dominantPageNos from chunk-relative numbers (match ## Page 1..50 markers)
      const dominantPageNos = new Set(
        chunkImageAnalysis
          .filter(p => p.isImageDominant)
          .map(p => p.pageNo)
      );
      // Step 2a: replace sentinels with accurate ## Page N markers (chunk-relative, 1-indexed).
      // pageOffset is applied in Step 4; here we use 1..N so filterImageDominantPages() can match
      // chunk-relative page numbers from computeImageDominantPages().
      let markerCount = 0;
      const withMarkers = md.trim().replace(
        new RegExp(PAGE_BREAK_SENTINEL, 'g'),
        () => `\n## Page ${++markerCount}\n`,
      );
      // Step 2b: filter markdown (chunk-relative ## Page N matches chunk-relative dominantPageNos)
      const filtered = filterImageDominantPages(withMarkers, dominantPageNos);
      // Step 3: strip residual base64 images
      const cleaned = stripBase64Images(filtered);
      // Step 4: apply pageOffset — converts chunk-relative page numbers to full-document numbers
      // A1: allow empty per-chunk markdown (all-image chunk); empty check is on the merged result
      const imagePageAnalysis = chunkImageAnalysis.map(p => ({
        ...p,
        pageNo: p.pageNo + pageOffset,
      }));

      return { markdown: cleaned, imagePageAnalysis };
    }

    // Unreachable — loop always returns or throws — required for TypeScript exhaustiveness
    throw new Error('DoclingHttpConverter: chunk conversion failed after all attempts');
  }
}
