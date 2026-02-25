import { execFile } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import type { PdfConverter } from './PdfConverter.js';
import type { ConversionResult } from './ConversionResult.js';

const execFileAsync = promisify(execFile);

const TIMEOUT_MS = 600_000;  // 10 min — Docling model load + PDF inference can take ~5 min on first run
const MAX_OUTPUT_BYTES = 512 * 1024 * 1024;  // 512MB — large sourcebooks (Chrome+) can produce >10MB markdown
const MCP_CONFIG = process.env.MCP_CONFIG_PATH || '/app/.mcp.json';
const ALLOWED_BASE_DIR = path.resolve(process.env.UPLOAD_TEMP_DIR || './temp-uploads');

const CLAUDE_PROMPT = `Use the Docling MCP tool to convert the PDF at the path I provide, then export it to markdown. Return ONLY the markdown content with no additional commentary, preamble, or explanation.

File path: {FILE_PATH}

Steps:
1. Call convert_document_into_docling_document with the file path
2. Call export_docling_document_to_markdown with the result
3. Output ONLY the markdown text`;

/**
 * Validate that filePath resolves to within the expected temp upload directory.
 * Prevents path traversal and injection of unexpected paths.
 * (SEC: A03 - Injection mitigation)
 */
function validateFilePath(filePath: string): void {
  // nosemgrep: path-join-resolve-traversal -- this function IS the traversal validator; resolve() is intentional
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(ALLOWED_BASE_DIR + path.sep) && resolved !== ALLOWED_BASE_DIR) {
    throw new Error(`ClaudeDoclingConverter: file path outside allowed directory: ${resolved}`);
  }
  // Reject null bytes and control characters
  if (/[\x00-\x1f]/.test(filePath)) {
    throw new Error('ClaudeDoclingConverter: file path contains control characters');
  }
}

export class ClaudeDoclingConverter implements PdfConverter {
  async convert(filePath: string): Promise<ConversionResult> {
    // SEC: Validate path is within expected temp directory before embedding in prompt
    validateFilePath(filePath);

    const prompt = CLAUDE_PROMPT.replace('{FILE_PATH}', filePath);

    const { stdout, stderr } = await execFileAsync(
      'claude',
      [
        '--print',
        '--mcp-config', MCP_CONFIG,
        '--allowedTools', 'mcp__docling__convert_document_into_docling_document,mcp__docling__export_docling_document_to_markdown',
        '--max-turns', '3',
        '--',  // SEC: Prevents prompt from being parsed as flags
        prompt
      ],
      {
        timeout: TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES
      }
    );

    if (stderr) {
      console.warn('[ClaudeDoclingConverter] stderr:', stderr.slice(0, 500));
    }

    const result = stdout.trim();
    if (!result) {
      throw new Error('ClaudeDoclingConverter: empty output from claude CLI');
    }

    return { markdown: result, imagePageAnalysis: [] };
  }
}
