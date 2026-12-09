import type { PdfConverter } from './PdfConverter.js';

/**
 * #333: the converter kind `createPdfConverter()` selects, from env only (no spawn, no log, no await): the single home
 * of the env precedence rule. `PDF_CONVERTER=pdf-parse` wins over `DOCLING_URL`; `PDF_CONVERTER=docling-http`, or
 * `DOCLING_URL` set and `PDF_CONVERTER` not `claude-docling` (an unrecognised value included), is docling-http.
 * #458: `claude-docling` is opt-in only (`PDF_CONVERTER=claude-docling`); a `claude` on PATH never selects it.
 */
export function activeConverterKind(): 'docling-http' | 'other' {
  const envOverride = process.env.PDF_CONVERTER;
  if (envOverride === 'pdf-parse') return 'other';
  if (envOverride === 'docling-http' || (process.env.DOCLING_URL && envOverride !== 'claude-docling')) return 'docling-http';
  return 'other';
}

export async function createPdfConverter(): Promise<PdfConverter> {
  const envOverride = process.env.PDF_CONVERTER;
  const doclingUrl = process.env.DOCLING_URL;

  if (envOverride === 'pdf-parse') {
    const { MupdfTextConverter } = await import('./MupdfTextConverter.js');
    console.log('[PdfConverter] Using MupdfTextConverter (env override)');
    return new MupdfTextConverter();
  }

  // Auto-select sidecar when DOCLING_URL is set, unless explicitly overridden to claude-docling
  if (activeConverterKind() === 'docling-http') {
    const { DoclingHttpConverter } = await import('./DoclingHttpConverter.js');
    console.log(`[PdfConverter] Using DoclingHttpConverter (${doclingOrigin(doclingUrl || 'http://docling:5001')})`);
    return new DoclingHttpConverter();
  }

  if (envOverride === 'claude-docling') {
    const { ClaudeDoclingConverter } = await import('./ClaudeDoclingConverter.js');
    console.log('[PdfConverter] Using ClaudeDoclingConverter');
    return new ClaudeDoclingConverter();
  }

  const { MupdfTextConverter } = await import('./MupdfTextConverter.js');
  console.log('[PdfConverter] No Docling sidecar configured, using MupdfTextConverter');
  return new MupdfTextConverter();
}

export type { PdfConverter } from './PdfConverter.js';

/** Scheme, host and port only: `DOCLING_URL` may carry credentials or a path, which never reach the log. */
export function doclingOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return 'invalid DOCLING_URL';
  }
}
