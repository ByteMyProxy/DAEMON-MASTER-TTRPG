import { spawn, execSync } from 'child_process';
import type {
  LLMProvider,
  LLMResponse,
  LLMClientConfig,
  ClaudeStreamEvent,
  ClaudeAssistantMessage,
  ClaudeResult,
} from '../../../shared/types/llm.js';

// Explicit model id for every CLI call. The `sonnet` alias resolves to whatever the installed CLI
// version considers current (the container pins the CLI), so it can silently run an older model.
const CLI_MODEL = 'claude-sonnet-5-5';
const DEFAULT_CLI_TIMEOUT = 180000; // 3 min — netrunning + combat + NPC context can be large
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_MAX_PROMPT_BYTES = 200 * 1024; // 200KB — system prompt can be large with history + RAG + netrun state
const RATE_LIMIT_WINDOW_MS = 60000;
const RATE_LIMIT_MAX_REQUESTS = 10;

/**
 * Sanitize prompt content: strip null bytes, enforce size limit.
 */
export function sanitizePrompt(content: string, maxBytes: number = DEFAULT_MAX_PROMPT_BYTES): string {
  const sanitized = content.replace(/\0/g, '');
  if (Buffer.byteLength(sanitized, 'utf8') > maxBytes) {
    throw new Error(`Prompt exceeds maximum size of ${maxBytes} bytes`);
  }
  return sanitized;
}

export class LLMClient {
  private provider: LLMProvider;
  private cliTimeout: number;
  private maxRetries: number;
  private maxPromptBytes: number;
  private rateLimitMaxRequests: number;
  private requestTimestamps: number[] = [];

  constructor(config?: LLMClientConfig) {
    this.cliTimeout = config?.cliTimeout ?? DEFAULT_CLI_TIMEOUT;
    this.maxRetries = config?.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.maxPromptBytes = config?.maxPromptBytes ?? DEFAULT_MAX_PROMPT_BYTES;
    this.rateLimitMaxRequests = config?.rateLimitMaxRequests ?? RATE_LIMIT_MAX_REQUESTS;

    if (config?.defaultProvider) {
      this.provider = config.defaultProvider;
    } else {
      this.provider = this.detectProvider();
    }
  }

  private detectProvider(): LLMProvider {
    try {
      execSync('which claude', { stdio: 'pipe' });
      return 'cli';
    } catch {
      throw new Error('No LLM provider available: Claude CLI not found');
    }
  }

  getProvider(): LLMProvider {
    return this.provider;
  }

  private checkRateLimit(): void {
    const now = Date.now();
    this.requestTimestamps = this.requestTimestamps.filter(
      (ts) => now - ts < RATE_LIMIT_WINDOW_MS
    );

    if (this.requestTimestamps.length >= this.rateLimitMaxRequests) {
      throw new Error(`Rate limit exceeded: maximum ${this.rateLimitMaxRequests} requests per minute`);
    }

    this.requestTimestamps.push(now);
  }

  async complete(systemPrompt: string, userPrompt: string): Promise<LLMResponse> {
    this.checkRateLimit();

    const sanitizedSystem = sanitizePrompt(systemPrompt, this.maxPromptBytes);
    const sanitizedUser = sanitizePrompt(userPrompt, this.maxPromptBytes);

    let lastError: Error | undefined;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        return await this.completeCLI(sanitizedSystem, sanitizedUser);
      } catch (error: unknown) {
        lastError = error instanceof Error ? error : new Error(String(error));

        if (this.isPermanentError(lastError)) {
          throw lastError;
        }

        if (attempt === this.maxRetries) {
          break;
        }

        const delay = Math.pow(2, attempt) * 1000;
        await this.sleep(delay);
      }
    }

    throw lastError ?? new Error('LLM request failed after retries');
  }

  private isPermanentError(error: Error): boolean {
    const message = error.message.toLowerCase();
    if (message.includes('400') || message.includes('401') ||
        message.includes('403') || message.includes('404') ||
        message.includes('422')) {
      return true;
    }
    if (message.includes('prompt exceeds maximum size')) {
      return true;
    }
    return false;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private completeCLI(systemPrompt: string, userPrompt: string): Promise<LLMResponse> {
    // SEC: Guard against empty systemPrompt — an empty string would cause '--system-prompt' to
    // consume the next argument ('--') as its value, shifting all remaining args and breaking
    // the '--' injection barrier. (A03 Injection)
    if (!systemPrompt.trim()) {
      return Promise.reject(new Error('System prompt must not be empty'));
    }

    return new Promise<LLMResponse>((resolve, reject) => {
      const args = [
        '--output-format', 'stream-json',
        '--verbose',
        '--print',
        '--model', CLI_MODEL,
        '--max-turns', '3',
        // SEC: Headless automation flag — bypasses the TTY-dependent permission UI.
        // Without this, the CLI hangs indefinitely when spawned without a TTY (Node.js
        // subprocess) because it cannot render the tool-permission prompt. Risk is
        // accepted: process runs as non-root appuser in an isolated container and is
        // used solely for text generation. (A05 — documented accepted risk)
        '--dangerously-skip-permissions',
        // SEC: Replace literal newlines in --system-prompt arg — certain CLI versions
        // treat embedded \n as multi-turn separators. Spaces preserve semantic meaning.
        '--system-prompt', systemPrompt.replace(/\n/g, ' '),
      ];

      const proc = spawn('claude', args, {
        shell: false,
        // SEC: stdin pipe so we can write the user prompt there — avoids E2BIG when
        // prompt content is large (e.g. 200KB sourcebook chunks exceed ARG_MAX).
        // Writing then ending stdin gives the CLI an immediate EOF, preventing hangs.
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: this.cliTimeout,
      });

      proc.stdin.write(userPrompt, 'utf8');
      proc.stdin.end();

      let stdout = '';
      let stderr = '';
      let resultText = '';
      let inputTokens = 0;
      let outputTokens = 0;

      proc.stdout.on('data', (data: Buffer) => {
        stdout += data.toString();

        const lines = stdout.split('\n');
        stdout = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;

          try {
            const event = JSON.parse(trimmed) as ClaudeStreamEvent;

            if (event.type === 'assistant') {
              const assistantMsg = event as ClaudeAssistantMessage;
              for (const block of assistantMsg.message.content) {
                if (block.type === 'text' && block.text) {
                  resultText += block.text;
                }
              }
              inputTokens += assistantMsg.message.usage.input_tokens;
              outputTokens += assistantMsg.message.usage.output_tokens;
            } else if (event.type === 'result') {
              const resultEvent = event as ClaudeResult;
              if (resultEvent.is_error) {
                reject(new Error(`CLI error: ${resultEvent.error ?? resultEvent.result}`));
                return;
              }
              if (resultEvent.result && !resultText) {
                resultText = resultEvent.result;
              }
              inputTokens = resultEvent.usage.input_tokens;
              outputTokens = resultEvent.usage.output_tokens;
            }
          } catch {
            // Skip unparseable lines
          }
        }
      });

      proc.stderr.on('data', (data: Buffer) => {
        stderr += data.toString();
      });

      proc.on('close', (code: number | null) => {
        if (code !== 0) {
          reject(new Error(`CLI process exited with code ${code}: ${stderr.slice(0, 200)}`));
          return;
        }

        resolve({
          text: resultText,
          provider: 'cli',
          usage: {
            inputTokens,
            outputTokens,
          },
        });
      });

      proc.on('error', (err: Error) => {
        reject(new Error(`CLI process error: ${err.message}`));
      });
    });
  }

  completeStream(
    systemPrompt: string,
    userPrompt: string,
    onChunk: (text: string) => void,
  ): { promise: Promise<{ inputTokens: number; outputTokens: number }>; abort: () => void } {
    this.checkRateLimit();
    const sanitizedSystem = sanitizePrompt(systemPrompt, this.maxPromptBytes);
    const sanitizedUser   = sanitizePrompt(userPrompt,   this.maxPromptBytes);

    if (!sanitizedSystem.trim()) {
      return {
        promise: Promise.reject(new Error('System prompt must not be empty')),
        abort: () => {},
      };
    }

    return this.completeStreamCLI(sanitizedSystem, sanitizedUser, onChunk);
  }

  private completeStreamCLI(
    systemPrompt: string,
    userPrompt: string,
    onChunk: (text: string) => void,
  ): { promise: Promise<{ inputTokens: number; outputTokens: number }>; abort: () => void } {
    let proc: ReturnType<typeof spawn>;

    const promise = new Promise<{ inputTokens: number; outputTokens: number }>((resolve, reject) => {
      const args = [
        '--output-format', 'stream-json', '--verbose', '--print',
        '--include-partial-messages',
        '--model', CLI_MODEL, '--max-turns', '3',
        // SEC: Headless automation flag — bypasses the TTY-dependent permission UI.
        // Without this, the CLI hangs indefinitely when spawned without a TTY (Node.js
        // subprocess) because it cannot render the tool-permission prompt. Risk is
        // accepted: process runs as non-root appuser in an isolated container and is
        // used solely for text generation. (A05 — documented accepted risk)
        '--dangerously-skip-permissions',
        '--system-prompt', systemPrompt.replace(/\n/g, ' '),
      ];
      proc = spawn('claude', args, { shell: false, stdio: ['pipe', 'pipe', 'pipe'], timeout: this.cliTimeout });
      proc.stdin!.write(userPrompt, 'utf8');
      proc.stdin!.end();

      let buf = ''; let inputTokens = 0; let outputTokens = 0; let hasText = false;
      proc.stdout!.on('data', (data: Buffer) => {
        buf += data.toString();
        const lines = buf.split('\n'); buf = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim(); if (!trimmed) continue;
          try {
            const event = JSON.parse(trimmed) as ClaudeStreamEvent;
            // True token streaming: --include-partial-messages emits stream_event
            // wrappers containing content_block_delta / text_delta per token.
            if (event.type === 'stream_event') {
              const inner = event.event;
              if (inner?.type === 'content_block_delta' && inner.delta?.type === 'text_delta' && inner.delta.text) {
                onChunk(inner.delta.text); hasText = true;
              }
            } else if (event.type === 'assistant') {
              // Fallback: complete assistant message (fires after all deltas)
              for (const block of (event as ClaudeAssistantMessage).message.content) {
                if (block.type === 'text' && block.text && !hasText) { onChunk(block.text); hasText = true; }
              }
            } else if (event.type === 'result') {
              const r = event as ClaudeResult;
              if (r.is_error) { reject(new Error(`CLI error: ${r.error ?? r.result}`)); return; }
              // Fallback: when Claude uses tools its assistant turn has tool_use blocks (no text).
              // The result event carries the final synthesised text in r.result.
              if (!hasText && r.result) { onChunk(r.result); hasText = true; }
              inputTokens = r.usage.input_tokens; outputTokens = r.usage.output_tokens;
            }
          } catch { /* skip malformed line */ }
        }
      });
      let stderr = '';
      proc.stderr!.on('data', (d: Buffer) => { stderr += d.toString(); });
      proc.on('close', (code) => {
        if (code !== 0) {
          reject(new Error(`CLI exited ${code}: ${stderr.slice(0, 200)}`));
          return;
        }
        resolve({ inputTokens, outputTokens });
      });
      proc.on('error', (err) => reject(new Error(`CLI error: ${err.message}`)));
    });

    return {
      promise,
      abort: () => { proc?.kill(); },
    };
  }

  parseJSON(text: string): unknown {
    // Strip markdown fences: ```json ... ``` or ``` ... ```
    // Anchors and strict newlines omitted so trailing text/newlines don't break the match.
    let cleaned = text.trim();
    const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
    if (fenceMatch) {
      cleaned = fenceMatch[1].trim();
    }
    return JSON.parse(cleaned);
  }
}
