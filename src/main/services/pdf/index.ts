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

  if (envOverride === 'pdf-parse') {
    const { PdfParseConverter } = await import('./PdfParseConverter.js');
    console.log('[PdfConverter] Using PdfParseConverter (env override)');
    return new PdfParseConverter();
  }

  if (envOverride === 'claude-docling' || await isClaudeAvailable()) {
    const { ClaudeDoclingConverter } = await import('./ClaudeDoclingConverter.js');
    console.log('[PdfConverter] Using ClaudeDoclingConverter');
    return new ClaudeDoclingConverter();
  }

  const { PdfParseConverter } = await import('./PdfParseConverter.js');
  console.log('[PdfConverter] claude not found in PATH, falling back to PdfParseConverter');
  return new PdfParseConverter();
}

export type { PdfConverter } from './PdfConverter.js';
