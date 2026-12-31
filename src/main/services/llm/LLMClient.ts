import type { Writable } from 'stream';
import { spawn, execSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type {
  LLMProvider,
  LLMResponse,
  LLMClientConfig,
  ClaudeStreamEvent,
  ClaudeAssistantMessage,
  ClaudeResult,
} from '../../../shared/types/llm.js';
import { getDataDir } from '../../utils/dataDir.js';

// Explicit model id for every CLI call. The `sonnet` alias resolves to whatever the installed CLI
// version considers current (the container pins the CLI), so it can silently run an older model.
export const CLI_MODEL = 'claude-sonnet-5-5';
const DEFAULT_CLI_TIMEOUT = 180000; // 3 min — netrunning + combat + NPC context can be large
const DEFAULT_MAX_RETRIES = 3;
// The system prompt can be large with history + RAG + netrun state. Below twice CLI_ARG_MAX_BYTES: it goes to the CLI in two arguments.
export const DEFAULT_MAX_PROMPT_BYTES = 224 * 1024;
const RATE_LIMIT_WINDOW_MS = 60000;
const RATE_LIMIT_MAX_REQUESTS = 10;
/** A request over the per-minute limit waits (FIFO) for a slot at most this long before the fixed error. */
export const RATE_LIMIT_WAIT_MS = 5 * 60_000;
/** Waiting requests beyond this cap get the fixed error at once (no unbounded queue). */
export const RATE_LIMIT_MAX_WAITERS = 500;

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

/**
 * User prompt as it is written to the CLI's stdin: sanitized, then made safe against two CLI features that run inside the
 * CLI BEFORE the model sees the prompt, even with '--tools ""':
 *  - slash commands: a prompt starting with '/' (after optional whitespace, e.g. player chat '/config') is prefixed with a
 *    space so it is never parsed as a command (defence in depth next to --disable-slash-commands).
 *  - '@<path>' mentions: the CLI inlines the named file's contents anywhere in the prompt (OAuth credentials, the SQLite
 *    databases, /proc/1/environ). Every ASCII '@' is replaced with the fullwidth '\uFF20' (U+FF20), so there is nothing
 *    for the mention parser to match; the model still reads the text. Verified on claude 2.1.311: '\uFF20/etc/hostname' and
 *    '\uFF20a/../../etc/hostname' are not attached. Do NOT replace this with a zero-width-space escape: '@a/../../etc/hostname'
 *    resolves around it. The replacement is idempotent. The size check runs on the raw text.
 * Only stdin is affected; the system prompt is an argv value and the CLI does not expand mentions in it (verified).
 */
function sanitizeUserPromptForCli(userPrompt: string, maxBytes: number): string {
  return sanitizePrompt(userPrompt, maxBytes).replace(/^\s*\//, ' /').replace(/@/g, '\uFF20');
}

// SEC (#265 M1): the system prompt carries untrusted text (chat history, RAG chunks, NPC notes). The CLI does not expand
// '@<path>' mentions in --system-prompt on 2.1.311 (verified), but that is CLI behaviour and the CLI pin moves, so the same
// '\uFF20' replacement is applied here. Line breaks become spaces (some CLI versions treat them as multi-turn separators).
// SEC (#436 S2): every ASCII and Unicode line/record separator a CLI parser may honour is flattened, not only '\n':
// '\n' '\v' '\f' '\r', the C0 record separators 0x1C-0x1E, NEL U+0085, LINE SEPARATOR U+2028, PARAGRAPH SEPARATOR
// U+2029. Written with escapes only (a literal U+2028 in a regex literal is a SyntaxError). stdin keeps its newlines.
export function systemPromptForCliArg(systemPrompt: string): string {
  return systemPrompt.replace(/[\n\v\f\r\x1c-\x1e\u0085\u2028\u2029]/g, ' ').replace(/@/g, '\uFF20');
}

// Linux refuses one process argument of 128 KiB or more (E2BIG), and the GM's system prompt can be longer: the rest goes into
// a second argument, which the CLI adds behind the first (verified on 2.1.311, also that it expands no '@<path>' there).
export const CLI_ARG_MAX_BYTES = 120 * 1024;
export function systemPromptArgs(systemPrompt: string): string[] {
  const text = Buffer.from(systemPromptForCliArg(systemPrompt), 'utf8');
  if (text.length <= CLI_ARG_MAX_BYTES) return ['--system-prompt', text.toString('utf8')];
  let cut = text.lastIndexOf(' ', CLI_ARG_MAX_BYTES); // between two words
  if (cut < CLI_ARG_MAX_BYTES / 2) for (cut = CLI_ARG_MAX_BYTES; (text[cut] & 0xc0) === 0x80;) cut--; // or two characters
  // SEC: a space in front, so that no text of the prompt can stand there as an option of the CLI
  const rest = Buffer.concat([Buffer.from(text[cut] === 0x20 ? '' : ' '), text.subarray(cut)]);
  if (rest.length > CLI_ARG_MAX_BYTES) throw new Error('Prompt exceeds maximum size for the CLI');
  return ['--system-prompt', text.toString('utf8', 0, cut), '--append-system-prompt', rest.toString('utf8')];
}

// SEC (#265 L2): the CLI runs in an empty private directory, not the server cwd (the repo in dev), so it finds no project
// CLAUDE.md, .mcp.json, .claude/settings or .env, and loads no settings sources (project/local/user CLAUDE.md, memory, hooks);
// OAuth is read from $HOME, not a settings source (verified on 2.1.311).
// mkdtemp: atomic, unpredictable name, created 0700 and owned by us (no pre-creation or symlink race on a shared /tmp).
let cachedCliCwd: string | undefined;
export function cliCwd(): string {
  if (cachedCliCwd && fs.existsSync(cachedCliCwd)) return cachedCliCwd;
  cachedCliCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-master-cli-'));
  return cachedCliCwd;
}

// SEC (#265 S-LOW-2): the CLI child must not inherit ADMIN_TOKEN, CHROMADB_TOKEN or provider API keys. It authenticates
// with OAuth files under $HOME (~/.claude/.credentials.json, ~/.claude.json on the claude-config volume); no ANTHROPIC_*
// variable is used by this project. Verified: `env -i PATH HOME claude ...` works. Built per spawn so tests can stub env.
const CLI_ENV_ALLOWLIST = ['PATH', 'HOME', 'USER', 'LANG', 'TZ', 'NODE_EXTRA_CA_CERTS'] as const;
export function cliEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of CLI_ENV_ALLOWLIST) if (process.env[key] !== undefined) env[key] = process.env[key];
  return env;
}

// SEC (#265): second layer behind the '@' replacement. Deny rules hold under --dangerously-skip-permissions and under '..'
// traversal (verified on claude 2.1.311: '@~/.claude/.last-cleanup', '@/app/data/active-campaign.txt' and
// '@/proc/sys/kernel/hostname' -> "NO FILE ATTACHED" with these rules, contents returned without them). '//' marks an
// absolute path in permission-rule syntax. Passed inline as one argv value: no settings file is written, and only the
// data-dir segment comes from DATA_DIR (operator-set), JSON-encoded.
export function cliSettings(): string {
  const dataDir = path.resolve(getDataDir()).replace(/^\/+/, '');
  return JSON.stringify({
    permissions: {
      deny: [
        'Read(~/.claude/**)', 'Read(~/.claude.json)', `Read(//${dataDir}/**)`, 'Read(//proc/**)',
        // #265 L1: nothing the CLI is asked to do needs a file; also cover $HOME (.ssh, .aws, a dev checkout's .env),
        // the app dir (uploads in flight, .mcp.json), /etc and /dev (/dev/fd, /dev/stdin alias /proc/self).
        'Read(~/**)', 'Read(//app/**)', 'Read(//etc/**)', 'Read(//dev/**)',
      ],
    },
  });
}

/**
 * #273 (O13, appendix §E.7): the kernel OOM killer picks a recovery child (1000) first, then a `claude` CLI (500),
 * then the backend. Raising a child's own value is unprivileged; every error is ignored.
 */
export function setChildOomScoreAdj(pid: number | undefined, value = 500): void {
  if (pid === undefined) return;
  try {
    fs.writeFileSync(`/proc/${pid}/oom_score_adj`, String(value));
  } catch {
    /* not Linux, no /proc, or the child already exited */
  }
}

/**
 * The first complete top-level JSON object or array in `text` (string-aware bracket matching), or null when there
 * is none. Leading text before it is skipped; whatever follows it is ignored. Linear in `text`.
 */
export function firstJsonValue(text: string): string | null {
  const start = text.search(/[{[]/);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * What stands in the first ```json ... ``` or ``` ... ``` fence, else the text itself. By position: a regex with spaces on
 * both sides of the content backtracks for minutes on a fence that is never closed (CWE-1333).
 */
export function withoutMarkdownFence(text: string): string {
  const FENCE = '```';
  const open = text.indexOf(FENCE);
  const end = open < 0 ? -1 : text.indexOf(FENCE, open + FENCE.length);
  if (end < 0) return text;
  const body = text.slice(open + FENCE.length, end);
  return (body.startsWith('json') ? body.slice('json'.length) : body).trim();
}

const PROMPT_NOT_READ_ERROR = 'CLI did not read the whole prompt';

/**
 * Writes the user prompt and ends stdin. A CLI that exits before it has read the prompt makes the pipe emit `error`
 * (EPIPE); without a listener that ends the backend process. The caller settles on `close`, where the exit code and
 * stderr say why; `failed` marks an exit 0 whose prompt was cut.
 */
function writePrompt(stdin: Writable, prompt: string): { failed: boolean } {
  const state = { failed: false };
  stdin.on('error', () => { state.failed = true; });
  stdin.write(prompt, 'utf8');
  stdin.end();
  return state;
}

export class LLMClient {
  private provider: LLMProvider;
  private cliTimeout: number;
  private maxRetries: number;
  private maxPromptBytes: number;
  private rateLimitMaxRequests: number;
  private requestTimestamps: number[] = [];
  private rateLimitWaiters: Array<{ resolve: () => void; reject: (err: Error) => void; timer: NodeJS.Timeout }> = [];
  private rateLimitDrainTimer: NodeJS.Timeout | null = null;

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

  private rateLimitError(): Error {
    return new Error(`Rate limit exceeded: maximum ${this.rateLimitMaxRequests} requests per minute`);
  }

  private pruneTimestamps(now: number): void {
    this.requestTimestamps = this.requestTimestamps.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
  }

  /**
   * Takes a slot synchronously when one is free and nobody is queued (so a request under the limit spawns in the
   * same tick, as before). Returns false when the caller must wait.
   */
  private tryTakeRateLimitSlot(): boolean {
    const now = Date.now();
    this.pruneTimestamps(now);
    if (this.rateLimitWaiters.length === 0 && this.requestTimestamps.length < this.rateLimitMaxRequests) {
      this.requestTimestamps.push(now);
      return true;
    }
    return false;
  }

  /**
   * Waits, FIFO, until the oldest timestamp leaves the 60 s window (the limiter no longer throws on a burst: the
   * container's CLI answers in about a second, so an extraction burst overran 60/min and every later chunk failed).
   * Bounded: `RATE_LIMIT_WAIT_MS` per request and `RATE_LIMIT_MAX_WAITERS` queued requests; both breaches throw the
   * fixed rate-limit error so callers keep their failure path.
   */
  private waitForRateLimitSlot(): Promise<void> {
    if (this.rateLimitWaiters.length >= RATE_LIMIT_MAX_WAITERS) return Promise.reject(this.rateLimitError());
    return new Promise<void>((resolve, reject) => {
      const waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const i = this.rateLimitWaiters.indexOf(waiter);
          if (i < 0) return; // already granted
          this.rateLimitWaiters.splice(i, 1);
          reject(this.rateLimitError());
        }, RATE_LIMIT_WAIT_MS),
      };
      waiter.timer.unref?.();
      this.rateLimitWaiters.push(waiter);
      this.scheduleRateLimitDrain();
    });
  }

  private scheduleRateLimitDrain(): void {
    if (this.rateLimitDrainTimer || this.rateLimitWaiters.length === 0) return;
    if (this.rateLimitMaxRequests <= 0) return; // a slot never frees: waiters time out
    const now = Date.now();
    this.pruneTimestamps(now);
    const oldest = this.requestTimestamps[0];
    const delay = this.requestTimestamps.length < this.rateLimitMaxRequests || oldest === undefined
      ? 0
      : Math.max(0, oldest + RATE_LIMIT_WINDOW_MS - now);
    this.rateLimitDrainTimer = setTimeout(() => {
      this.rateLimitDrainTimer = null;
      this.drainRateLimitWaiters();
    }, delay);
    this.rateLimitDrainTimer.unref?.();
  }

  private drainRateLimitWaiters(): void {
    const now = Date.now();
    this.pruneTimestamps(now);
    while (this.rateLimitWaiters.length > 0 && this.requestTimestamps.length < this.rateLimitMaxRequests) {
      const waiter = this.rateLimitWaiters.shift()!;
      clearTimeout(waiter.timer);
      this.requestTimestamps.push(now);
      waiter.resolve();
    }
    this.scheduleRateLimitDrain();
  }

  /** Tests only. */
  get rateLimitQueueLength(): number {
    return this.rateLimitWaiters.length;
  }

  async complete(systemPrompt: string, userPrompt: string): Promise<LLMResponse> {
    if (!this.tryTakeRateLimitSlot()) await this.waitForRateLimitSlot();

    const sanitizedSystem = sanitizePrompt(systemPrompt, this.maxPromptBytes);
    const sanitizedUser = sanitizeUserPromptForCli(userPrompt, this.maxPromptBytes);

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
        // SEC (#265): text generation only. Verified on claude 2.1.311 (init event: tools [], mcp_servers [],
        // slash_commands [], permissionMode bypassPermissions, no hang):
        //  '--tools ""'               no built-in tools ('--tools' is variadic: the empty value must be followed by a flag)
        //  '--strict-mcp-config'      no MCP servers (no --mcp-config given)
        //  '--disable-slash-commands' a stdin prompt starting with '/' (e.g. player chat '/config') is not run as a CLI
        //                             command; '--tools ""' alone does NOT prevent that
        //  '--no-session-persistence' no session .jsonl written under ~/.claude (claude-config volume)
        //  '--settings'               Read deny rules (CLI config, data dir, /proc): second layer behind the '@' replacement
        '--tools', '',
        '--strict-mcp-config',
        '--disable-slash-commands',
        '--no-session-persistence',
        '--settings', cliSettings(),
        '--setting-sources', '',
        // SEC: Headless automation flag — bypasses the TTY-dependent permission UI.
        // Without this, the CLI hangs indefinitely when spawned without a TTY (Node.js
        // subprocess) because it cannot render the tool-permission prompt. Risk is
        // accepted: process runs as non-root appuser in an isolated container and is
        // used solely for text generation with tools, MCP and slash commands disabled
        // above. It does not stop the CLI reading files (hence the '@' replacement and the
        // Read deny rules). (A05 — documented accepted risk)
        '--dangerously-skip-permissions',
        // SEC: Replace literal newlines in --system-prompt arg — certain CLI versions
        // treat embedded \n as multi-turn separators. Spaces preserve semantic meaning.
        ...systemPromptArgs(systemPrompt),
      ];

      const proc = spawn('claude', args, {
        shell: false,
        // SEC: stdin pipe so we can write the user prompt there — avoids E2BIG when
        // prompt content is large (e.g. 200KB sourcebook chunks exceed ARG_MAX).
        // Writing then ending stdin gives the CLI an immediate EOF, preventing hangs.
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: this.cliTimeout,
        // SEC (#265 S-LOW-2): allowlisted environment only (no ADMIN_TOKEN / CHROMADB_TOKEN / API keys).
        env: cliEnv(),
        cwd: cliCwd(),
      });
      setChildOomScoreAdj(proc.pid);

      const prompt = writePrompt(proc.stdin, userPrompt);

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
        if (prompt.failed) {
          reject(new Error(PROMPT_NOT_READ_ERROR));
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
    const sanitizedSystem = sanitizePrompt(systemPrompt, this.maxPromptBytes);
    const sanitizedUser   = sanitizeUserPromptForCli(userPrompt, this.maxPromptBytes);

    if (!sanitizedSystem.trim()) {
      return {
        promise: Promise.reject(new Error('System prompt must not be empty')),
        abort: () => {},
      };
    }
    if (this.tryTakeRateLimitSlot()) return this.completeStreamCLI(sanitizedSystem, sanitizedUser, onChunk);
    // Over the limit: the stream starts once a slot frees; an abort before that cancels the wait.
    let inner: { promise: Promise<{ inputTokens: number; outputTokens: number }>; abort: () => void } | null = null;
    let aborted = false;
    const promise = this.waitForRateLimitSlot().then(() => {
      if (aborted) throw new Error('Stream aborted before it started');
      inner = this.completeStreamCLI(sanitizedSystem, sanitizedUser, onChunk);
      return inner.promise;
    });
    return {
      promise,
      abort: () => { aborted = true; inner?.abort(); },
    };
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
        // SEC (#265): text generation only. Verified on claude 2.1.311 (init event: tools [], mcp_servers [],
        // slash_commands [], permissionMode bypassPermissions, no hang):
        //  '--tools ""'               no built-in tools ('--tools' is variadic: the empty value must be followed by a flag)
        //  '--strict-mcp-config'      no MCP servers (no --mcp-config given)
        //  '--disable-slash-commands' a stdin prompt starting with '/' (e.g. player chat '/config') is not run as a CLI
        //                             command; '--tools ""' alone does NOT prevent that
        //  '--no-session-persistence' no session .jsonl written under ~/.claude (claude-config volume)
        //  '--settings'               Read deny rules (CLI config, data dir, /proc): second layer behind the '@' replacement
        '--tools', '',
        '--strict-mcp-config',
        '--disable-slash-commands',
        '--no-session-persistence',
        '--settings', cliSettings(),
        '--setting-sources', '',
        // SEC: Headless automation flag — bypasses the TTY-dependent permission UI.
        // Without this, the CLI hangs indefinitely when spawned without a TTY (Node.js
        // subprocess) because it cannot render the tool-permission prompt. Risk is
        // accepted: process runs as non-root appuser in an isolated container and is
        // used solely for text generation with tools, MCP and slash commands disabled
        // above. It does not stop the CLI reading files (hence the '@' replacement and the
        // Read deny rules). (A05 — documented accepted risk)
        '--dangerously-skip-permissions',
        ...systemPromptArgs(systemPrompt),
      ];
      proc = spawn('claude', args, { shell: false, stdio: ['pipe', 'pipe', 'pipe'], timeout: this.cliTimeout, env: cliEnv(), cwd: cliCwd() });
      setChildOomScoreAdj(proc.pid);
      const prompt = writePrompt(proc.stdin!, userPrompt);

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
        if (prompt.failed) {
          reject(new Error(PROMPT_NOT_READ_ERROR));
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
    const cleaned = withoutMarkdownFence(text.trim());
    try {
      return JSON.parse(cleaned);
    } catch (err) {
      // A model sometimes writes text or a second value after the JSON: parse the first complete top-level
      // object/array instead. The original error is rethrown when there is none.
      const first = firstJsonValue(cleaned);
      if (first === null) throw err;
      return JSON.parse(first);
    }
  }
}
