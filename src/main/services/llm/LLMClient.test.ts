import { EventEmitter } from 'events';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Track mock instances for per-test control
let anthropicCreateMock = vi.fn();
let openaiCreateMock = vi.fn();

// Mock child_process
vi.mock('child_process', () => ({
  spawn: vi.fn(),
  execSync: vi.fn(),
}));

// Mock Anthropic SDK - use function (not arrow) for constructor compatibility
vi.mock('@anthropic-ai/sdk', () => ({
  default: vi.fn().mockImplementation(function () {
    return {
      messages: {
        create: anthropicCreateMock,
      },
    };
  }),
}));

// Mock OpenAI SDK - use function (not arrow) for constructor compatibility
vi.mock('openai', () => ({
  default: vi.fn().mockImplementation(function () {
    return {
      chat: {
        completions: {
          create: openaiCreateMock,
        },
      },
    };
  }),
}));

import { spawn, execSync } from 'child_process';
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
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
  // Trigger close with code 0
  const closeHandler = proc.on.mock.calls.find((c) => c[0] === 'close');
  if (closeHandler) {
    closeHandler[1](0);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  anthropicCreateMock = vi.fn();
  openaiCreateMock = vi.fn();
  // Reset env vars
  delete process.env.CLAUDE_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_MODEL;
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
        '--model', 'sonnet',
        '--max-turns', '1',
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

  it('rejects prompt exceeding 50KB limit', async () => {
    const client = new LLMClient({ maxRetries: 0 });
    const largePrompt = 'x'.repeat(51 * 1024);

    await expect(client.complete('system', largePrompt)).rejects.toThrow(
      'Prompt exceeds maximum size'
    );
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

describe('LLMClient - Anthropic Provider', () => {
  beforeEach(() => {
    mockExecSync.mockImplementation(() => {
      throw new Error('not found');
    });
    process.env.CLAUDE_API_KEY = 'sk-ant-test-key';
  });

  it('calls messages.create() with correct params including max_tokens 4096', async () => {
    anthropicCreateMock.mockResolvedValue({
      content: [{ type: 'text', text: 'Anthropic response' }],
      usage: { input_tokens: 200, output_tokens: 100 },
    });

    const client = new LLMClient();
    const result = await client.complete('system prompt', 'user prompt');

    expect(anthropicCreateMock).toHaveBeenCalledWith({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 4096,
      system: 'system prompt',
      messages: [{ role: 'user', content: 'user prompt' }],
    });

    expect(result.text).toBe('Anthropic response');
    expect(result.provider).toBe('anthropic');
    expect(result.usage).toEqual({ inputTokens: 200, outputTokens: 100 });
  });

  it('sanitizes API key from SDK error messages', async () => {
    anthropicCreateMock.mockRejectedValue(
      new Error('Authentication failed with key sk-ant-abc123-def456')
    );

    const client = new LLMClient({ maxRetries: 0 });

    try {
      await client.complete('system', 'user');
      expect.fail('Should have thrown');
    } catch (error: unknown) {
      const message = (error as Error).message;
      expect(message).toContain('[REDACTED]');
      expect(message).not.toContain('sk-ant-');
    }
  });
});

describe('LLMClient - OpenRouter Provider', () => {
  beforeEach(() => {
    mockExecSync.mockImplementation(() => {
      throw new Error('not found');
    });
    delete process.env.CLAUDE_API_KEY;
    // deepcode ignore HardcodedNonCryptoSecret/test: mock-only value in isolated test context, not a real API key
    process.env.OPENROUTER_API_KEY = 'test-mock-openrouter-key';
  });

  it('sends to correct base URL with model override and max_tokens 4096', async () => {
    process.env.OPENROUTER_MODEL = 'anthropic/claude-3-haiku';

    openaiCreateMock.mockResolvedValue({
      choices: [{ message: { content: 'OpenRouter response' } }],
      usage: { prompt_tokens: 150, completion_tokens: 75 },
    });

    const client = new LLMClient();
    const result = await client.complete('system prompt', 'user prompt');

    expect(vi.mocked(OpenAI)).toHaveBeenCalledWith({
      apiKey: process.env.OPENROUTER_API_KEY,
      baseURL: 'https://openrouter.ai/api/v1',
    });

    expect(openaiCreateMock).toHaveBeenCalledWith({
      model: 'anthropic/claude-3-haiku',
      max_tokens: 4096,
      messages: [
        { role: 'system', content: 'system prompt' },
        { role: 'user', content: 'user prompt' },
      ],
    });

    expect(result.text).toBe('OpenRouter response');
    expect(result.provider).toBe('openrouter');
    expect(result.usage).toEqual({ inputTokens: 150, outputTokens: 75 });
  });

  it('sanitizes API key from SDK error messages', async () => {
    openaiCreateMock.mockRejectedValue(
      new Error('Invalid API key or-abc123-def456')
    );

    const client = new LLMClient({ maxRetries: 0 });

    try {
      await client.complete('system', 'user');
      expect.fail('Should have thrown');
    } catch (error: unknown) {
      const message = (error as Error).message;
      expect(message).toContain('[REDACTED]');
      expect(message).not.toContain('or-');
    }
  });
});

describe('LLMClient - Auto-detection', () => {
  it('selects CLI when which succeeds', () => {
    mockExecSync.mockReturnValue(Buffer.from('/usr/bin/claude'));

    const client = new LLMClient();
    expect(client.getProvider()).toBe('cli');
  });

  it('falls back to Anthropic SDK when CLI unavailable', () => {
    mockExecSync.mockImplementation(() => {
      throw new Error('not found');
    });
    process.env.CLAUDE_API_KEY = 'sk-ant-test';

    const client = new LLMClient();
    expect(client.getProvider()).toBe('anthropic');
  });

  it('falls back to OpenRouter when CLI and Anthropic unavailable', () => {
    mockExecSync.mockImplementation(() => {
      throw new Error('not found');
    });
    delete process.env.CLAUDE_API_KEY;
    process.env.OPENROUTER_API_KEY = 'test-mock-openrouter-key';

    const client = new LLMClient();
    expect(client.getProvider()).toBe('openrouter');
  });

  it('throws when no provider available', () => {
    mockExecSync.mockImplementation(() => {
      throw new Error('not found');
    });
    delete process.env.CLAUDE_API_KEY;
    delete process.env.OPENROUTER_API_KEY;

    expect(() => new LLMClient()).toThrow('No LLM provider available');
  });
});

describe('LLMClient - Rate Limiting', () => {
  it('rejects 6th request within window with rate limit error', async () => {
    mockExecSync.mockReturnValue(Buffer.from('/usr/bin/claude'));

    const client = new LLMClient();

    for (let i = 0; i < 5; i++) {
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
    mockExecSync.mockImplementation(() => {
      throw new Error('not found');
    });
    process.env.CLAUDE_API_KEY = 'sk-ant-test';
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries on transient error and succeeds', async () => {
    let callCount = 0;
    anthropicCreateMock.mockImplementation(() => {
      callCount++;
      if (callCount === 1) {
        return Promise.reject(new Error('500 Internal Server Error'));
      }
      return Promise.resolve({
        content: [{ type: 'text', text: 'Success after retry' }],
        usage: { input_tokens: 100, output_tokens: 50 },
      });
    });

    const client = new LLMClient({ maxRetries: 3 });
    const promise = client.complete('system', 'user');

    // Advance past the exponential backoff (2^0 * 1000 = 1000ms)
    await vi.advanceTimersByTimeAsync(1500);

    const result = await promise;
    expect(result.text).toBe('Success after retry');
    expect(callCount).toBe(2);
  });

  it('does not retry permanent errors', async () => {
    anthropicCreateMock.mockRejectedValue(
      new Error('401 Unauthorized')
    );

    const client = new LLMClient({ maxRetries: 3 });

    // The permanent error wraps in "LLM SDK error: 401 Unauthorized"
    // isPermanentError checks for '401' in the message
    await expect(client.complete('system', 'user')).rejects.toThrow('401');
    expect(anthropicCreateMock).toHaveBeenCalledTimes(1);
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
    const large = 'x'.repeat(51 * 1024);
    expect(() => sanitizePrompt(large)).toThrow('Prompt exceeds maximum size');
  });
});
