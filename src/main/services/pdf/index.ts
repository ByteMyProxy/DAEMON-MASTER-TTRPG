import { execFile } from 'child_process';
import { promisify } from 'util';
import type { PdfConverter } from './PdfConverter.js';

const execFileAsync = promisify(execFile);

async function isClaudeAvailable(): Promise<boolean> {
  try {
    await execFileAsync('claude', ['--version'], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

export async function createPdfConverter(): Promise<PdfConverter> {
  const envOverride = process.env.PDF_CONVERTER;
  const doclingUrl = process.env.DOCLING_URL;

  if (envOverride === 'pdf-parse') {
    const { PdfParseConverter } = await import('./PdfParseConverter.js');
    console.log('[PdfConverter] Using PdfParseConverter (env override)');
    return new PdfParseConverter();
  }

  // Auto-select sidecar when DOCLING_URL is set, unless explicitly overridden to claude-docling
  if (envOverride === 'docling-http' || (doclingUrl && envOverride !== 'claude-docling')) {
    const { DoclingHttpConverter } = await import('./DoclingHttpConverter.js');
    console.log(`[PdfConverter] Using DoclingHttpConverter (${doclingUrl || 'http://docling:5001'})`);
    return new DoclingHttpConverter();
  }

  if (envOverride === 'claude-docling' || await isClaudeAvailable()) {
    const { ClaudeDoclingConverter } = await import('./ClaudeDoclingConverter.js');
    console.log('[PdfConverter] Using ClaudeDoclingConverter');
    return new ClaudeDoclingConverter();
  }

  const { PdfParseConverter } = await import('./PdfParseConverter.js');
  console.log('[PdfConverter] No sidecar or claude available, falling back to PdfParseConverter');
  return new PdfParseConverter();
}

export type { PdfConverter } from './PdfConverter.js';
