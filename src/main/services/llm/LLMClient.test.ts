import { EventEmitter } from 'events';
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
