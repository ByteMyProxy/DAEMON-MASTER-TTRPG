import path from 'path';
import fs from 'fs/promises';
import type { PdfConverter } from './PdfConverter.js';

const ALLOWED_BASE_DIR = path.resolve(process.env.UPLOAD_TEMP_DIR || './temp-uploads');
const TIMEOUT_MS = 600_000;  // 10 min — match ClaudeDoclingConverter budget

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

export class DoclingHttpConverter implements PdfConverter {
  private readonly baseUrl: string;

  constructor() {
    this.baseUrl = (process.env.DOCLING_URL || 'http://docling:5001').replace(/\/$/, '');
  }

  async convert(filePath: string): Promise<string> {
    // SEC: Validate path is within expected temp directory before sending to sidecar
    validateFilePath(filePath);

    const fileBuffer = await fs.readFile(filePath);
    const filename = path.basename(filePath);

    // KNOWN LIMITATION: entire PDF is buffered in memory before upload (peak ~2-3x file size
    // during FormData construction). Acceptable for single-player use (rate-limited to 5/min,
    // one concurrent conversion). Streaming via form-data npm package is a future improvement
    // if larger files or concurrent imports become a requirement.
    const makeForm = () => {
      const form = new FormData();
      form.append('files', new Blob([fileBuffer], { type: 'application/pdf' }), filename);
      form.append('to_formats', 'md');
      form.append('from_formats', 'pdf');
      return form;
    };

    const MAX_ATTEMPTS = 2;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

      let response: Response;
      try {
        response = await fetch(`${this.baseUrl}/v1/convert/file`, {
          method: 'POST',
          body: makeForm(),
          signal: controller.signal,
        });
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
        throw new Error(`DoclingHttpConverter: sidecar returned HTTP ${response.status}: ${body.slice(0, 200)}`);
      }

      // SEC: Guard against oversized sidecar responses before parsing (A05 — defence-in-depth)
      const contentLength = parseInt(response.headers.get('content-length') || '0', 10);
      const MAX_RESPONSE_BYTES = 100 * 1024 * 1024; // 100MB — sanity ceiling; sidecar is internal
      if (contentLength > MAX_RESPONSE_BYTES) {
        throw new Error(
          `DoclingHttpConverter: sidecar response too large (${contentLength} bytes)`
        );
      }

      const json = await response.json() as {
        document?: { md_content?: string | null };
        status?: string;
        errors?: unknown[];
      };

      const md = json?.document?.md_content;
      if (!md || typeof md !== 'string' || !md.trim()) {
        throw new Error('DoclingHttpConverter: empty md_content in sidecar response');
      }
      // SEC: Sanity ceiling on markdown length — defence-in-depth against rogue/malfunctioning sidecar (A08)
      const MAX_MARKDOWN_BYTES = 50 * 1024 * 1024; // 50MB — well above any expected sourcebook output
      if (md.length > MAX_MARKDOWN_BYTES) {
        throw new Error(
          `DoclingHttpConverter: md_content exceeds maximum expected length (${md.length} bytes)`
        );
      }

      return md.trim();
    }

    // Unreachable — loop always returns or throws — required for TypeScript exhaustiveness
    throw new Error('DoclingHttpConverter: conversion failed after all attempts');
  }
}
