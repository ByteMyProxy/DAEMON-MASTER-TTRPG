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
import { LLMClient, sanitizePrompt } from './LLMClient.js';

const mockSpawn = vi.mocked(spawn);
const mockExecSync = vi.mocked(execSync);

interface MockProcess {
  stdin: { write: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> };
  stdout: EventEmitter;
  stderr: EventEmitter;
  on: ReturnType<typeof vi.fn>;
  kill: ReturnType<typeof vi.fn>;
}

function createMockProcess(): MockProcess {
  const proc: MockProcess = {
    stdin: { write: vi.fn(), end: vi.fn() },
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

  it('rejects prompt exceeding 200KB limit', async () => {
    const client = new LLMClient({ maxRetries: 0 });
    const largePrompt = 'x'.repeat(201 * 1024);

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
  it('rejects 11th request within window with rate limit error', async () => {
    mockExecSync.mockReturnValue(Buffer.from('/usr/bin/claude'));

    const client = new LLMClient();

    for (let i = 0; i < 10; i++) {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc as never);

      const promise = client.complete('system', 'user');
      emitCLIStream(proc, `response ${i}`);
      await promise;
    }

    await expect(client.complete('system', 'user')).rejects.toThrow(
      'Rate limit exceeded'
    );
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
});

describe('sanitizePrompt', () => {
  it('strips null bytes', () => {
    expect(sanitizePrompt('hello\0world')).toBe('helloworld');
  });

  it('throws on oversized prompt', () => {
    const large = 'x'.repeat(201 * 1024);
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
