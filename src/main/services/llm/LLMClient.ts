import { spawn, execSync } from 'child_process';
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import type {
  LLMProvider,
  LLMResponse,
  LLMClientConfig,
  ClaudeStreamEvent,
  ClaudeAssistantMessage,
  ClaudeResult,
} from '../../../shared/types/llm.js';

const DEFAULT_CLI_TIMEOUT = 60000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_MAX_PROMPT_BYTES = 50 * 1024; // 50KB
const MAX_TOKENS = 4096;
const RATE_LIMIT_WINDOW_MS = 60000;
const RATE_LIMIT_MAX_REQUESTS = 5;

const API_KEY_PATTERN = /\b(sk-ant-[a-zA-Z0-9_-]+|sk-[a-zA-Z0-9_-]+|or-[a-zA-Z0-9_-]+)\b/g;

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
    // 1. Try CLI
    try {
      execSync('which claude', { stdio: 'pipe' });
      return 'cli';
    } catch {
      // CLI not available
    }

    // 2. Try Anthropic SDK
    if (process.env.CLAUDE_API_KEY) {
      return 'anthropic';
    }

    // 3. Try OpenRouter
    if (process.env.OPENROUTER_API_KEY) {
      return 'openrouter';
    }

    throw new Error('No LLM provider available');
  }

  getProvider(): LLMProvider {
    return this.provider;
  }

  private checkRateLimit(): void {
    const now = Date.now();
    // Remove timestamps outside the window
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

    // Sanitize prompts for ALL providers (null byte stripping + size cap)
    const sanitizedSystem = sanitizePrompt(systemPrompt, this.maxPromptBytes);
    const sanitizedUser = sanitizePrompt(userPrompt, this.maxPromptBytes);

    let lastError: Error | undefined;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        switch (this.provider) {
          case 'cli':
            return await this.completeCLI(sanitizedSystem, sanitizedUser);
          case 'anthropic':
            return await this.completeAnthropic(sanitizedSystem, sanitizedUser);
          case 'openrouter':
            return await this.completeOpenRouter(sanitizedSystem, sanitizedUser);
        }
      } catch (error: unknown) {
        lastError = error instanceof Error ? error : new Error(String(error));

        // Do not retry permanent errors (4xx except 429)
        if (this.isPermanentError(lastError)) {
          throw lastError;
        }

        // Do not retry on last attempt
        if (attempt === this.maxRetries) {
          break;
        }

        // Exponential backoff
        const delay = Math.pow(2, attempt) * 1000;
        await this.sleep(delay);
      }
    }

    throw lastError ?? new Error('LLM request failed after retries');
  }

  private isPermanentError(error: Error): boolean {
    const message = error.message.toLowerCase();
    // 4xx errors except 429 (rate limit) are permanent
    if (message.includes('400') || message.includes('401') ||
        message.includes('403') || message.includes('404') ||
        message.includes('422')) {
      return true;
    }
    // Prompt size exceeded is permanent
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
        '--model', 'sonnet',
        '--max-turns', '1',
        '--system-prompt', systemPrompt,
      ];

      const proc = spawn('claude', args, {
        shell: false,
        // SEC: stdin pipe so we can write the user prompt there — avoids E2BIG when
        // prompt content is large (e.g. 200KB sourcebook chunks exceed ARG_MAX).
        // Writing then ending stdin gives the CLI an immediate EOF, preventing hangs.
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: this.cliTimeout,
      });

      // Write the user prompt via stdin and close to signal EOF.
      proc.stdin.write(userPrompt, 'utf8');
      proc.stdin.end();

      let stdout = '';
      let stderr = '';
      let resultText = '';
      let inputTokens = 0;
      let outputTokens = 0;

      proc.stdout.on('data', (data: Buffer) => {
        stdout += data.toString();

        // Parse newline-delimited JSON events
        const lines = stdout.split('\n');
        // Keep the last (possibly incomplete) line in the buffer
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
              // Use result text if we got it, otherwise use accumulated text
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

  private async completeAnthropic(systemPrompt: string, userPrompt: string): Promise<LLMResponse> {
    try {
      const client = new Anthropic({ apiKey: process.env.CLAUDE_API_KEY });
      const response = await client.messages.create({
        model: 'claude-sonnet-4-20250514',
        max_tokens: MAX_TOKENS,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }],
      });

      const text = response.content
        .filter((block): block is Anthropic.TextBlock => block.type === 'text')
        .map((block) => block.text)
        .join('');

      return {
        text,
        provider: 'anthropic',
        usage: {
          inputTokens: response.usage.input_tokens,
          outputTokens: response.usage.output_tokens,
        },
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      const sanitized = message.replace(API_KEY_PATTERN, '[REDACTED]');
      throw new Error(`LLM SDK error: ${sanitized}`);
    }
  }

  private async completeOpenRouter(systemPrompt: string, userPrompt: string): Promise<LLMResponse> {
    try {
      const client = new OpenAI({
        apiKey: process.env.OPENROUTER_API_KEY,
        baseURL: 'https://openrouter.ai/api/v1',
      });

      const response = await client.chat.completions.create({
        model: process.env.OPENROUTER_MODEL || 'anthropic/claude-sonnet-4-20250514',
        max_tokens: MAX_TOKENS,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      });

      const text = response.choices[0]?.message?.content ?? '';

      return {
        text,
        provider: 'openrouter',
        usage: response.usage
          ? {
              inputTokens: response.usage.prompt_tokens,
              outputTokens: response.usage.completion_tokens ?? 0,
            }
          : undefined,
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      const sanitized = message.replace(API_KEY_PATTERN, '[REDACTED]');
      throw new Error(`LLM SDK error: ${sanitized}`);
    }
  }

  parseJSON(text: string): unknown {
    // Strip markdown fences: ```json ... ``` or ``` ... ```
    let cleaned = text.trim();
    const fenceMatch = cleaned.match(/^```(?:json)?\s*\n([\s\S]*?)\n```$/);
    if (fenceMatch) {
      cleaned = fenceMatch[1].trim();
    }
    return JSON.parse(cleaned);
  }
}
