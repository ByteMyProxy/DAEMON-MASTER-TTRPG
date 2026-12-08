import { execFile } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import { cliEnv, cliSettings, cliCwd } from '../llm/LLMClient.js';
import type { ConvertOptions, PdfConverter } from './PdfConverter.js';
import type { ConversionResult } from './ConversionResult.js';

const execFileAsync = promisify(execFile);

const TIMEOUT_MS = 600_000;  // 10 min — Docling model load + PDF inference can take ~5 min on first run
const MAX_OUTPUT_BYTES = 512 * 1024 * 1024;  // 512MB — large sourcebooks (Chrome+) can produce >10MB markdown
// Absolute: the child runs in an empty private cwd (#265), so nothing may depend on a relative path.
const MCP_CONFIG = path.resolve(process.env.MCP_CONFIG_PATH || '/app/.mcp.json');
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
  readonly kind = 'claude-docling' as const;
  // #273: recovery options are ignored (no picture regions from this converter).
  async convert(filePath: string, _opts?: ConvertOptions): Promise<ConversionResult> {
    // SEC: Validate path is within expected temp directory before embedding in prompt
    validateFilePath(filePath);

    // The upload path is relative by default (./temp-uploads); the child's cwd is not the server's, so pass it absolute.
    const prompt = CLAUDE_PROMPT.replace('{FILE_PATH}', path.resolve(filePath));

    const { stdout, stderr } = await execFileAsync(
      'claude',
      [
        '--print',
        // SEC (#265 L3): same child hardening as LLMClient (no inherited secrets, no other MCP servers, no slash
        // commands, no session files, Read deny rules, empty cwd). Only the two docling tools below are allowed.
        '--strict-mcp-config',
        '--disable-slash-commands',
        '--no-session-persistence',
        '--settings', cliSettings(),
        '--setting-sources', '',
        '--mcp-config', MCP_CONFIG,
        '--allowedTools', 'mcp__docling__convert_document_into_docling_document,mcp__docling__export_docling_document_to_markdown',
        '--max-turns', '3',
        '--',  // SEC: Prevents prompt from being parsed as flags
        prompt
      ],
      {
        timeout: TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES,
        // UV_CACHE_DIR: compose points the uvx docling MCP server at a pre-populated cache; without it every cold start
        // re-downloads docling/torch and can exceed TIMEOUT_MS. UV_NO_CONFIG: never read uv.toml/pyproject.toml from the
        // cwd or its parents.
        env: {
          ...cliEnv(),
          ...(process.env.UV_CACHE_DIR ? { UV_CACHE_DIR: process.env.UV_CACHE_DIR } : {}),
          UV_NO_CONFIG: '1',
        },
        cwd: cliCwd(),
      }
    );

    if (stderr) {
      // SEC (#436): fixed text and a byte count only; stderr can carry model or book-steered text (log forging).
      console.warn('[ClaudeDoclingConverter] CLI wrote to stderr, bytes:', Buffer.byteLength(stderr, 'utf8'));
    }

    const result = stdout.trim();
    if (!result) {
      throw new Error('ClaudeDoclingConverter: empty output from claude CLI');
    }

    return { markdown: result, imagePageAnalysis: [] };
  }
}
