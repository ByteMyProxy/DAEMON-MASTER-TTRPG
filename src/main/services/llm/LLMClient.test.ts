import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock child_process
vi.mock('child_process', () => ({
  spawn: vi.fn(),
  execSync: vi.fn(),
}));

import { spawn, execSync } from 'child_process';
import { CLI_ARG_MAX_BYTES, LLMClient, RATE_LIMIT_MAX_WAITERS, RATE_LIMIT_WAIT_MS, sanitizePrompt, systemPromptArgs, systemPromptForCliArg } from './LLMClient.js';

const RATE_LIMIT_WINDOW_MS = 60_000;

const mockSpawn = vi.mocked(spawn);
const mockExecSync = vi.mocked(execSync);

interface MockProcess {
  stdin: { write: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn>; on: ReturnType<typeof vi.fn> };
  stdout: EventEmitter;
  stderr: EventEmitter;
  on: ReturnType<typeof vi.fn>;
  kill: ReturnType<typeof vi.fn>;
}

function createMockProcess(): MockProcess {
  const proc: MockProcess = {
    stdin: { write: vi.fn(), end: vi.fn(), on: vi.fn() },
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    on: vi.fn(),
    kill: vi.fn(),
  };
  return proc;
}

function emitCLIStream(proc: MockProcess, text: string): void {
  const assistantEvent = JSON.stringify({
    type: 'assistant',
    message: {
      content: [{ type: 'text', text }],
      usage: { input_tokens: 100, output_tokens: 50 },
    },
    session_id: 'test-session',
  });

  const resultEvent = JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: text,
    session_id: 'test-session',
    total_cost_usd: 0.001,
    usage: { input_tokens: 100, output_tokens: 50 },
  });

  proc.stdout.emit('data', Buffer.from(assistantEvent + '\n' + resultEvent + '\n'));
  const closeHandler = proc.on.mock.calls.find((c) => c[0] === 'close');
  if (closeHandler) {
    closeHandler[1](0);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('LLMClient - CLI Provider', () => {
  beforeEach(() => {
    mockExecSync.mockReturnValue(Buffer.from('/usr/bin/claude'));
  });

  it('spawns with correct args and parses stream-json response', async () => {
    const proc = createMockProcess();
    mockSpawn.mockReturnValue(proc as never);

    const client = new LLMClient();
    const promise = client.complete('system prompt', 'user prompt');

    emitCLIStream(proc, 'Hello from CLI');

    const result = await promise;

    expect(mockSpawn).toHaveBeenCalledWith(
      'claude',
      expect.arrayContaining([
        '--output-format', 'stream-json',
        '--verbose',
        '--print',
        '--model', 'claude-sonnet-5-5',
        '--max-turns', '3',
        '--system-prompt', 'system prompt',
      ]),
      expect.objectContaining({
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    );

    // User prompt goes via stdin, not positional args
    expect(proc.stdin.write).toHaveBeenCalledWith('user prompt', 'utf8');
    expect(proc.stdin.end).toHaveBeenCalled();

    expect(result.text).toBe('Hello from CLI');
    expect(result.provider).toBe('cli');
    expect(result.usage).toEqual({ inputTokens: 100, outputTokens: 50 });
  });

  it('handles process exit with error', async () => {
    const proc = createMockProcess();
    mockSpawn.mockReturnValue(proc as never);

    const client = new LLMClient({ maxRetries: 0 });
    const promise = client.complete('system', 'user');

    proc.stderr.emit('data', Buffer.from('Something went wrong'));

    const closeHandler = proc.on.mock.calls.find((c) => c[0] === 'close');
    if (closeHandler) {
      closeHandler[1](1);
    }

    await expect(promise).rejects.toThrow('CLI process exited with code 1');
  });

  it('handles timeout by killing process', async () => {
    const proc = createMockProcess();
    mockSpawn.mockReturnValue(proc as never);

    const client = new LLMClient({ cliTimeout: 50, maxRetries: 0 });
    const promise = client.complete('system', 'user');

    const errorHandler = proc.on.mock.calls.find((c) => c[0] === 'error');
    if (errorHandler) {
      errorHandler[1](new Error('Process timed out'));
    }

    await expect(promise).rejects.toThrow('CLI process error');
  });

  it('rejects prompt over the default limit', async () => {
    const client = new LLMClient({ maxRetries: 0 });
    const largePrompt = 'x'.repeat(225 * 1024);

    await expect(client.complete('system', largePrompt)).rejects.toThrow(
      'Prompt exceeds maximum size'
    );
  });

  it('replaces newlines in system prompt with spaces before spawn', async () => {
    const proc = createMockProcess();
    mockSpawn.mockReturnValue(proc as never);

    const client = new LLMClient();
    const promise = client.complete('line1\nline2\nline3', 'user');

    emitCLIStream(proc, 'response');
    await promise;

    const spawnArgs = mockSpawn.mock.calls[0][1] as string[];
    const systemIdx = spawnArgs.indexOf('--system-prompt');
    expect(spawnArgs[systemIdx + 1]).toBe('line1 line2 line3');
  });

  it('strips null bytes from prompt content before spawn', async () => {
    const proc = createMockProcess();
    mockSpawn.mockReturnValue(proc as never);

    const client = new LLMClient();
    const promise = client.complete('sys\0tem', 'us\0er');

    emitCLIStream(proc, 'response');
    await promise;

    const spawnArgs = mockSpawn.mock.calls[0][1] as string[];
    const systemIdx = spawnArgs.indexOf('--system-prompt');
    expect(spawnArgs[systemIdx + 1]).toBe('system');
    // User prompt goes via stdin after null-byte stripping, not as a positional arg
    expect(proc.stdin.write).toHaveBeenCalledWith('user', 'utf8');
  });
});

describe('LLMClient - Auto-detection', () => {
  it('selects CLI when which succeeds', () => {
    mockExecSync.mockReturnValue(Buffer.from('/usr/bin/claude'));

    const client = new LLMClient();
    expect(client.getProvider()).toBe('cli');
  });

  it('throws when CLI not available', () => {
    mockExecSync.mockImplementation(() => {
      throw new Error('not found');
    });

    expect(() => new LLMClient()).toThrow('No LLM provider available');
  });
});

describe('LLMClient - Rate Limiting', () => {
  // The limiter waits for a slot instead of throwing (fixed in #273's live run): a burst over the per-minute limit
  // is queued FIFO and released as the oldest timestamps leave the 60 s window; the wait and the queue are bounded.
  beforeEach(() => {
    vi.useFakeTimers();
    mockExecSync.mockReturnValue(Buffer.from('/usr/bin/claude'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** `n` completed requests, timestamped `startAt`, `startAt + 10`, ... (fills the window). */
  async function fillWindow(client: LLMClient, n: number, startAt: number): Promise<void> {
    for (let i = 0; i < n; i++) {
      vi.setSystemTime(startAt + i * 10);
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc as never);
      const promise = client.complete('system', 'user');
      emitCLIStream(proc, `response ${i}`);
      await promise;
    }
  }

  it('the 61st request within a minute (limit 60) waits and completes once the oldest request leaves the window', async () => {
    const client = new LLMClient({ rateLimitMaxRequests: 60 });
    const t0 = Date.now();
    await fillWindow(client, 60, t0);
    mockSpawn.mockClear();
    const proc = createMockProcess();
    mockSpawn.mockReturnValue(proc as never);
    let settled = false;
    const waiting = client.complete('system', 'user').then((r) => { settled = true; return r; });
    await vi.advanceTimersByTimeAsync(10);
    expect(mockSpawn).not.toHaveBeenCalled(); // queued, not spawned, not thrown
    expect(client.rateLimitQueueLength).toBe(1);
    await vi.advanceTimersByTimeAsync(RATE_LIMIT_WINDOW_MS); // t0 leaves the window
    expect(mockSpawn).toHaveBeenCalledTimes(1);
    expect(client.rateLimitQueueLength).toBe(0);
    emitCLIStream(proc, 'late response');
    const result = await waiting;
    expect(settled).toBe(true);
    expect(result.text).toBe('late response');
  });

  it('serves waiting requests FIFO: two queued requests spawn in submission order as slots free', async () => {
    const client = new LLMClient({ rateLimitMaxRequests: 2 });
    const t0 = Date.now();
    await fillWindow(client, 2, t0);
    const procs: MockProcess[] = [];
    mockSpawn.mockImplementation(() => { const p = createMockProcess(); procs.push(p); return p as never; });
    const order: string[] = [];
    const first = client.complete('system', 'first').then((r) => { order.push(r.text); return r; });
    const second = client.complete('system', 'second').then((r) => { order.push(r.text); return r; });
    await vi.advanceTimersByTimeAsync(0);
    expect(client.rateLimitQueueLength).toBe(2);
    // the first fill request (t0) ages out at t0 + 60 s (now is t0 + 10): only the head waiter is served
    await vi.advanceTimersByTimeAsync(RATE_LIMIT_WINDOW_MS - 10);
    expect(procs).toHaveLength(1);
    expect(procs[0].stdin.write.mock.calls[0][0]).toBe('first');
    emitCLIStream(procs[0], 'A');
    await vi.advanceTimersByTimeAsync(30);
    expect(procs).toHaveLength(2);
    expect(procs[1].stdin.write.mock.calls[0][0]).toBe('second');
    emitCLIStream(procs[1], 'B');
    await Promise.all([first, second]);
    expect(order).toEqual(['A', 'B']);
  });

  it('a waiter still queued after RATE_LIMIT_WAIT_MS (5 min) gets the fixed rate-limit error', async () => {
    expect(RATE_LIMIT_WAIT_MS).toBe(300_000);
    // A client whose window never frees (limit 0) keeps every request queued, so the wait cap is the only exit.
    const client = new LLMClient({ rateLimitMaxRequests: 0 });
    mockSpawn.mockClear();
    const victim = client.complete('system', 'victim');
    const outcome = victim.catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(RATE_LIMIT_WAIT_MS - 1);
    expect(client.rateLimitQueueLength).toBe(1);
    await vi.advanceTimersByTimeAsync(2);
    const err = await outcome;
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('Rate limit exceeded: maximum 0 requests per minute');
    expect(client.rateLimitQueueLength).toBe(0);
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it('caps the queue at RATE_LIMIT_MAX_WAITERS (500): the next waiting request is rejected at once with the fixed error', async () => {
    expect(RATE_LIMIT_MAX_WAITERS).toBe(500);
    const client = new LLMClient({ rateLimitMaxRequests: 0 });
    const waiters: Promise<unknown>[] = [];
    for (let i = 0; i < RATE_LIMIT_MAX_WAITERS; i++) waiters.push(client.complete('system', `w${i}`).catch((e: Error) => e));
    expect(client.rateLimitQueueLength).toBe(RATE_LIMIT_MAX_WAITERS);
    await expect(client.complete('system', 'overflow')).rejects.toThrow('Rate limit exceeded: maximum 0 requests per minute');
    expect(client.rateLimitQueueLength).toBe(RATE_LIMIT_MAX_WAITERS);
    await vi.advanceTimersByTimeAsync(RATE_LIMIT_WAIT_MS + 1);
    const results = await Promise.all(waiters);
    expect(results.every((r) => r instanceof Error)).toBe(true);
    expect(client.rateLimitQueueLength).toBe(0);
  });

  it('completeStream() over the limit starts the CLI only when a slot frees; abort before the start cancels the wait', async () => {
    const client = new LLMClient({ rateLimitMaxRequests: 1 });
    await fillWindow(client, 1, Date.now());
    mockSpawn.mockClear();
    const proc = createMockProcess();
    mockSpawn.mockReturnValue(proc as never);
    const stream = client.completeStream('system', 'user', () => undefined);
    const outcome = stream.promise.catch((e: Error) => e);
    expect(mockSpawn).not.toHaveBeenCalled();
    stream.abort();
    await vi.advanceTimersByTimeAsync(RATE_LIMIT_WINDOW_MS + 1);
    expect(mockSpawn).not.toHaveBeenCalled();
    expect(((await outcome) as Error).message).toBe('Stream aborted before it started');
    // without an abort the stream starts after the window
    const proc2 = createMockProcess();
    mockSpawn.mockReturnValue(proc2 as never);
    const stream2 = client.completeStream('system', 'user', () => undefined);
    await vi.advanceTimersByTimeAsync(RATE_LIMIT_WINDOW_MS + 1);
    expect(mockSpawn).toHaveBeenCalledTimes(1);
    emitCLIStream(proc2, 'streamed');
    await expect(stream2.promise).resolves.toEqual({ inputTokens: 100, outputTokens: 50 });
  });
});

describe('LLMClient - Retry Logic', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockExecSync.mockReturnValue(Buffer.from('/usr/bin/claude'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries on transient error and succeeds', async () => {
    const procs: MockProcess[] = [];

    mockSpawn.mockImplementation(() => {
      const proc = createMockProcess();
      procs.push(proc);
      return proc as never;
    });

    const client = new LLMClient({ maxRetries: 1 });
    const promise = client.complete('system', 'user');

    // Trigger first proc failure (transient — 500 is not a permanent error)
    procs[0].stderr.emit('data', Buffer.from('500 Internal Server Error'));
    const ch0 = procs[0].on.mock.calls.find((c) => c[0] === 'close');
    if (ch0) ch0[1](1);

    // Advance past exponential backoff (2^0 * 1000ms = 1000ms)
    await vi.advanceTimersByTimeAsync(1500);

    // Second spawn should now exist — emit success
    expect(procs).toHaveLength(2);
    emitCLIStream(procs[1], 'Success after retry');

    const result = await promise;
    expect(result.text).toBe('Success after retry');
    expect(procs).toHaveLength(2);
  });

  it('does not retry permanent errors', async () => {
    const procs: MockProcess[] = [];

    mockSpawn.mockImplementation(() => {
      const proc = createMockProcess();
      procs.push(proc);
      return proc as never;
    });

    const client = new LLMClient({ maxRetries: 3 });
    const promise = client.complete('system', 'user');

    // Emit 401 — permanent error, should not retry
    procs[0].stderr.emit('data', Buffer.from('401 Unauthorized'));
    const ch0 = procs[0].on.mock.calls.find((c) => c[0] === 'close');
    if (ch0) ch0[1](1);

    await expect(promise).rejects.toThrow('401');
    expect(procs).toHaveLength(1); // no retry
  });
});

describe('LLMClient - JSON Parsing', () => {
  let client: LLMClient;

  beforeEach(() => {
    mockExecSync.mockReturnValue(Buffer.from('/usr/bin/claude'));
    client = new LLMClient();
  });

  it('strips markdown json fences', () => {
    const result = client.parseJSON('```json\n{"key": "value"}\n```');
    expect(result).toEqual({ key: 'value' });
  });

  it('strips bare markdown fences', () => {
    const result = client.parseJSON('```\n{"key": "value"}\n```');
    expect(result).toEqual({ key: 'value' });
  });

  it('handles bare JSON without fences', () => {
    const result = client.parseJSON('{"key": "value"}');
    expect(result).toEqual({ key: 'value' });
  });

  it('rejects non-JSON text', () => {
    expect(() => client.parseJSON('not json')).toThrow();
  });

  it('parses the first JSON value when text or a second value follows it (live run: classifyChunks batches)', () => {
    expect(client.parseJSON('{"results": [{"id": 0, "note": "a } in a string"}]}\nDone: 1 chunk classified.'))
      .toEqual({ results: [{ id: 0, note: 'a } in a string' }] });
    expect(client.parseJSON('{"a": 1}\n{"a": 2}')).toEqual({ a: 1 });
    expect(client.parseJSON('Here you go:\n[1, "x\\"]", 3] trailing')).toEqual([1, 'x"]', 3]);
  });

  it('still rejects text with no complete JSON value', () => {
    expect(() => client.parseJSON('{"results": [{"id": 0}')).toThrow();
    expect(() => client.parseJSON('no braces here')).toThrow();
  });

  it('reads a fence without backtracking: one that is never closed does not hold up the server (#24)', () => {
    const start = Date.now();
    expect(() => client.parseJSON('```' + ' '.repeat(50_000) + 'x')).toThrow();
    expect(client.parseJSON('```json' + ' '.repeat(50_000) + '{"a": 1}' + ' '.repeat(50_000) + '```')).toEqual({ a: 1 });
    expect(Date.now() - start).toBeLessThan(2000);
    // Not closed, but whole
    expect(client.parseJSON('```json\n{"a": 1}')).toEqual({ a: 1 });
    expect(client.parseJSON('Sure:\n```json\n{"a": 1}\n```\nEnjoy ```x```')).toEqual({ a: 1 });
  });
});

describe('sanitizePrompt', () => {
  it('strips null bytes', () => {
    expect(sanitizePrompt('hello\0world')).toBe('helloworld');
  });

  it('throws on oversized prompt', () => {
    const large = 'x'.repeat(225 * 1024);
    expect(() => sanitizePrompt(large)).toThrow('Prompt exceeds maximum size');
  });
});

// ── #265 (Commit B of #258's plan, Phase B4, decision 8 item 3): the CLI used for text generation runs with no tools,
//    no MCP, no slash commands, no session files, an allowlisted env, and never sees an ASCII '@' in the user prompt.
//    Disabling tools does NOT stop the CLI from reading files: '@<path>' mentions are expanded inside the CLI before the
//    model sees the prompt (verified on 2.1.311). Each stdin assertion below has a worked expected value from the plan.
//    AT is the fullwidth at-sign (U+FF20), written as an escape, never as a literal character.
const AT = '\uFF20';

async function runComplete(userPrompt: string, env?: Record<string, string>, system = 'system prompt') {
  void env;
  const proc = createMockProcess();
  mockSpawn.mockReturnValueOnce(proc as never);
  const promise = new LLMClient().complete(system, userPrompt);
  emitCLIStream(proc, 'ok');
  await promise;
  const call = mockSpawn.mock.calls[mockSpawn.mock.calls.length - 1];
  return { proc, args: call[1] as string[], opts: call[2] as { env?: NodeJS.ProcessEnv; cwd?: string } };
}

async function runStream(userPrompt: string, system = 'system prompt') {
  const proc = createMockProcess();
  mockSpawn.mockReturnValueOnce(proc as never);
  const { promise } = new LLMClient().completeStream(system, userPrompt, () => {});
  const closeHandler = proc.on.mock.calls.find((c) => c[0] === 'close');
  closeHandler![1](0);
  await promise;
  const call = mockSpawn.mock.calls[mockSpawn.mock.calls.length - 1];
  return { proc, args: call[1] as string[], opts: call[2] as { env?: NodeJS.ProcessEnv; cwd?: string } };
}

const stdinOf = (proc: MockProcess): string => proc.stdin.write.mock.calls[0][0] as string;

describe('LLMClient - CLI tool surface (#265 Phase B4)', () => {
  beforeEach(() => {
    mockExecSync.mockReturnValue(Buffer.from('/usr/bin/claude'));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const assertToolsOff = (args: string[]) => {
    const i = args.indexOf('--tools');
    expect(i).toBeGreaterThanOrEqual(0);
    expect(args[i + 1]).toBe('');
    expect(args[i + 2].startsWith('--')).toBe(true); // the empty variadic value is followed by a flag
    expect(args).toContain('--strict-mcp-config');
    expect(args).toContain('--dangerously-skip-permissions');
  };

  it('complete() spawns with --tools "" and --strict-mcp-config and keeps --dangerously-skip-permissions', async () => {
    const { args } = await runComplete('hello');
    assertToolsOff(args);
  });

  it('completeStream() spawns with --tools "" and --strict-mcp-config and keeps --dangerously-skip-permissions', async () => {
    const { args } = await runStream('hello');
    assertToolsOff(args);
    expect(args).toContain('--include-partial-messages');
  });

  it('never passes --allowedTools, --disallowedTools or --restricted', async () => {
    // --restricted refuses bypassPermissions (claude 2.1.311 --help), which would re-introduce the no-TTY hang
    const forbidden = ['--allowedTools', '--allowed-tools', '--disallowedTools', '--disallowed-tools', '--restricted'];
    for (const { args } of [await runComplete('hello'), await runStream('hello')]) {
      for (const flag of forbidden) expect(args).not.toContain(flag);
    }
  });

  it('complete() spawns with --disable-slash-commands and --no-session-persistence', async () => {
    const { args } = await runComplete('hello');
    expect(args).toContain('--disable-slash-commands');
    expect(args).toContain('--no-session-persistence');
  });

  it('completeStream() spawns with --disable-slash-commands and --no-session-persistence', async () => {
    const { args } = await runStream('hello');
    expect(args).toContain('--disable-slash-commands');
    expect(args).toContain('--no-session-persistence');
  });

  it('complete() neutralises a leading slash in the user prompt written to stdin', async () => {
    for (const [input, expected] of [['/usage', ' /usage'], ['  /config set x', ' /config set x'], ['look at /tmp', 'look at /tmp']]) {
      const { proc } = await runComplete(input);
      expect(proc.stdin.write).toHaveBeenCalledWith(expected, 'utf8');
    }
  });

  it('completeStream() neutralises a leading slash in the user prompt written to stdin', async () => {
    const { proc } = await runStream('/mcp');
    expect(proc.stdin.write).toHaveBeenCalledWith(' /mcp', 'utf8');
  });

  const stubSecretsAndBasics = () => {
    vi.stubEnv('ADMIN_TOKEN', crypto.randomUUID());
    vi.stubEnv('CHROMADB_TOKEN', crypto.randomUUID());
    vi.stubEnv('CLAUDE_API_KEY', crypto.randomUUID());
    vi.stubEnv('OPENROUTER_API_KEY', crypto.randomUUID());
    vi.stubEnv('PATH', '/usr/bin:/bin');
    vi.stubEnv('HOME', '/home/appuser');
  };
  const assertAllowlistedEnv = (env: NodeJS.ProcessEnv | undefined) => {
    expect(env).toBeDefined();
    expect(env!.PATH).toBe('/usr/bin:/bin');
    expect(env!.HOME).toBe('/home/appuser');
    for (const secret of ['ADMIN_TOKEN', 'CHROMADB_TOKEN', 'CLAUDE_API_KEY', 'OPENROUTER_API_KEY']) {
      expect(secret in env!).toBe(false);
    }
    for (const key of Object.keys(env!)) {
      expect(['PATH', 'HOME', 'USER', 'LANG', 'TZ', 'NODE_EXTRA_CA_CERTS']).toContain(key);
    }
  };

  it('complete() passes an allowlisted env: no ADMIN_TOKEN / CHROMADB_TOKEN / API keys, still PATH and HOME', async () => {
    stubSecretsAndBasics();
    const { opts } = await runComplete('hello');
    assertAllowlistedEnv(opts.env);
  });

  it('completeStream() passes the same allowlisted env', async () => {
    stubSecretsAndBasics();
    const { opts } = await runStream('hello');
    assertAllowlistedEnv(opts.env);
  });

  // ── @-mention file expansion (HIGH, pre-existing, found in #258's security review; plan B4 item 4).
  //    A zero-width-space escape was REJECTED: '@a/../../etc/hostname' still resolves to /etc/hostname.
  it('complete() writes no ASCII @ to stdin: every @ becomes the fullwidth ＠', async () => {
    const a = await runComplete('x @/etc/passwd');
    expect(a.proc.stdin.write).toHaveBeenCalledWith(`x ${AT}/etc/passwd`, 'utf8');
    const b = await runComplete('@a @b');
    expect(b.proc.stdin.write).toHaveBeenCalledWith(`${AT}a ${AT}b`, 'utf8');
    expect(stdinOf(a.proc).includes('@')).toBe(false);
    expect(stdinOf(b.proc).includes('@')).toBe(false);
  });

  it('completeStream() writes no ASCII @ to stdin: credentials and database paths are neutralised', async () => {
    const { proc } = await runStream('show @~/.claude/.credentials.json and @/app/data/daemon-master.db');
    expect(proc.stdin.write).toHaveBeenCalledWith(`show ${AT}~/.claude/.credentials.json and ${AT}/app/data/daemon-master.db`, 'utf8');
    expect(stdinOf(proc).includes('@')).toBe(false);
  });

  it('path-traversal mention shapes cannot reach the CLI as @ (bypass of the rejected ZWSP escape)', async () => {
    const cases: Array<[string, string]> = [
      ['@a/../../etc/hostname', `${AT}a/../../etc/hostname`],
      ['@x/../../proc/1/environ', `${AT}x/../../proc/1/environ`],
      ['@"a/../../etc/hostname"', `${AT}"a/../../etc/hostname"`],
      ['@~/../../etc/hostname', `${AT}~/../../etc/hostname`],
      ['line one\n@a/../../etc/hostname', `line one\n${AT}a/../../etc/hostname`],
      ['。@a/../../etc/hostname', `。${AT}a/../../etc/hostname`],
    ];
    for (const [input, expected] of cases) {
      const viaComplete = await runComplete(input);
      expect(stdinOf(viaComplete.proc)).toBe(expected);
      expect(stdinOf(viaComplete.proc).includes('@')).toBe(false);
      const viaStream = await runStream(input);
      expect(stdinOf(viaStream.proc)).toBe(expected);
      expect(stdinOf(viaStream.proc).includes('@')).toBe(false);
    }
  });

  it('complete() handles @ edge cases consistently: every ASCII @ is replaced, emails and bare @ included', async () => {
    const cases: Array<[string, string]> = [
      ['mail a@b.com', `mail a${AT}b.com`],
      ['trailing @', `trailing ${AT}`],
      ['at @ noon', `at ${AT} noon`],
      ['line@\nnext', `line${AT}\nnext`],
    ];
    for (const [input, expected] of cases) {
      expect(stdinOf((await runComplete(input)).proc)).toBe(expected);
    }
    // idempotent: a prompt that already contains only the fullwidth character is written unchanged
    const already = `a ${AT}b`;
    expect(stdinOf((await runComplete(already)).proc)).toBe(already);
  });

  it('complete() and completeStream() still neutralise a leading slash when the prompt also has an @-mention', async () => {
    const viaComplete = await runComplete('/usage @/etc/hostname');
    expect(viaComplete.proc.stdin.write).toHaveBeenCalledWith(` /usage ${AT}/etc/hostname`, 'utf8');
    const viaStream = await runStream('  /config @x');
    expect(viaStream.proc.stdin.write).toHaveBeenCalledWith(` /config ${AT}x`, 'utf8');
  });

  it('both spawns pass --settings with Read deny rules for the CLI config, the data dir and /proc', async () => {
    vi.stubEnv('DATA_DIR', '/app/data');
    for (const { args } of [await runComplete('hello'), await runStream('hello')]) {
      const i = args.indexOf('--settings');
      expect(i).toBeGreaterThanOrEqual(0);
      const parsed = JSON.parse(args[i + 1]) as { permissions: { deny: string[] } };
      expect(parsed.permissions.deny).toEqual([
        'Read(~/.claude/**)', 'Read(~/.claude.json)', 'Read(//app/data/**)', 'Read(//proc/**)',
        'Read(~/**)', 'Read(//app/**)', 'Read(//etc/**)', 'Read(//dev/**)',
      ]);
    }
  });

  // ── #265 review findings M1 / L2: system prompt mentions, settings sources, cwd
  it('both spawns write no ASCII @ into --system-prompt (untrusted history/RAG text), newlines become spaces', async () => {
    const system = 'history: @/etc/hostname and @a/../../etc/hostname\nnext line';
    for (const { args } of [await runComplete('hi', undefined, system), await runStream('hi', system)]) {
      const v = args[args.indexOf('--system-prompt') + 1];
      expect(v).toBe(`history: ${AT}/etc/hostname and ${AT}a/../../etc/hostname next line`);
      expect(v.includes('@')).toBe(false);
    }
    // #436 item 4 (S2): every ASCII and Unicode line/record separator is flattened, in both spawns.
    const separated = 'a\rb\u2028c\u2029d\ne\u0085f\vg\fh\x1ei\x1cj\x1dk@l';
    for (const { args } of [await runComplete('hi', undefined, separated), await runStream('hi', separated)]) {
      const v = args[args.indexOf('--system-prompt') + 1];
      expect(v).toBe(`a b c d e f g h i j k${AT}l`);
      expect(/[\n\v\f\r\x1c-\x1e\u0085\u2028\u2029@]/.test(v)).toBe(false);
    }
  });

  it('#436 S2: systemPromptForCliArg maps each line separator to one space and @ to U+FF20', () => {
    expect(systemPromptForCliArg('a\rb\u2028c\u2029d\ne\u0085f\vg\fh\x1ei\x1cj\x1dk@l')).toBe('a b c d e f g h i j k\uFF20l');
    // Tabs and ordinary text are kept.
    expect(systemPromptForCliArg('x\ty')).toBe('x\ty');
  });

  it('#624: a system prompt too long for one argument goes into two, whole and in order, in both spawns', async () => {
    const words = Array.from({ length: 16_000 }, (_, i) => `w${i}é`).join(' ');
    expect(Buffer.byteLength(words)).toBeGreaterThan(128 * 1024);
    for (const { args } of [await runComplete('hi', undefined, words), await runStream('hi', words)]) {
      const [first, rest] = ['--system-prompt', '--append-system-prompt'].map((o) => args[args.indexOf(o) + 1]);
      expect(first + rest).toBe(words);
      for (const part of [first, rest]) expect(Buffer.byteLength(part)).toBeLessThanOrEqual(CLI_ARG_MAX_BYTES);
    }
    expect(systemPromptArgs('short')).toEqual(['--system-prompt', 'short']);
  });

  it('#624: text of the prompt never stands where the CLI reads an option, and no character is cut in two', () => {
    const dashes = systemPromptArgs(`${'a'.repeat(CLI_ARG_MAX_BYTES)} --mcp-config x`);
    expect(dashes[3]).toBe(' --mcp-config x');
    const solid = systemPromptArgs('é'.repeat(70_000).replace('é', 'e'));
    expect(solid[3].startsWith(' é')).toBe(true);
    expect(solid[1] + solid[3].slice(1)).toBe('é'.repeat(70_000).replace('é', 'e'));
    expect(() => systemPromptArgs('a '.repeat(CLI_ARG_MAX_BYTES))).toThrow('Prompt exceeds maximum size'); // not tried again
  });

  it('both spawns load no setting sources and run in an empty private cwd, not the server cwd', async () => {
    for (const { args, opts } of [await runComplete('hello'), await runStream('hello')]) {
      const i = args.indexOf('--setting-sources');
      expect(i).toBeGreaterThanOrEqual(0);
      expect(args[i + 1]).toBe('');
      expect(opts.cwd).toBeDefined();
      expect(opts.cwd).not.toBe(process.cwd());
      expect(path.basename(opts.cwd!)).toMatch(/^daemon-master-cli-/);
      expect(fs.readdirSync(opts.cwd!)).toEqual([]);
    }
  });
});

describe('LLMClient - a CLI that exits before it has read the prompt (epic #675)', () => {
  const close = (proc: MockProcess, code: number) => proc.on.mock.calls.find((c) => c[0] === 'close')![1](code);
  const breakStdin = (proc: MockProcess) => {
    const listener = proc.stdin.on.mock.calls.find((c) => c[0] === 'error');
    expect(listener).toBeDefined(); // without a listener an EPIPE ends the backend process
    listener![1](Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
  };
  const calls = [
    ['complete', (client: LLMClient) => client.complete('system', 'user') as Promise<unknown>],
    ['completeStream', (client: LLMClient) => client.completeStream('system', 'user', () => undefined).promise as Promise<unknown>],
  ] as const;

  let proc: MockProcess;
  beforeEach(() => {
    mockExecSync.mockReturnValue(Buffer.from('/usr/bin/claude'));
    proc = createMockProcess();
    mockSpawn.mockReturnValue(proc as unknown as ReturnType<typeof spawn>);
  });

  it.each(calls)('%s: an exit 0 after a failed write is a rejection', async (_name, call) => {
    const pending = call(new LLMClient({ maxRetries: 0 }));
    pending.catch(() => undefined);
    await vi.waitFor(() => expect(mockSpawn).toHaveBeenCalled());
    breakStdin(proc);
    emitCLIStream(proc, 'half an answer');
    await expect(pending).rejects.toThrow('CLI did not read the whole prompt');
  });

  it.each(calls)('%s: a non-zero exit keeps its own error', async (_name, call) => {
    const pending = call(new LLMClient({ maxRetries: 0 }));
    pending.catch(() => undefined);
    await vi.waitFor(() => expect(mockSpawn).toHaveBeenCalled());
    breakStdin(proc);
    proc.stderr.emit('data', Buffer.from('stub failure'));
    close(proc, 1);
    await expect(pending).rejects.toThrow(/exited.*1: stub failure/);
  });
});
