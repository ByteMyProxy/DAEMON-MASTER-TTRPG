import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { ValidationError } from '../../../shared/errors.js';

// OllamaEmbeddingFunction and ChromaClient are classes — mocks must use regular functions
// so they can be used as constructors (arrow functions cannot be `new`-ed).
vi.mock('chromadb', () => ({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ChromaClient: vi.fn(function (this: any) {
    this.heartbeat = vi.fn().mockResolvedValue({});
    this.getOrCreateCollection = vi.fn();
    this.reset = vi.fn().mockResolvedValue({});
  }),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  OllamaEmbeddingFunction: vi.fn(function (this: any) {
    this.generate = vi.fn().mockResolvedValue([[0.1, 0.2, 0.3]]);
  }),
}));

// Import AFTER vi.mock so the hoisted mock is in place
import { ChromaDBService } from './chromadb.js';

// Helper: build a fetch response mock for /api/tags (uses text() not json())
function tagsResponse(models: unknown[]) {
  return {
    ok: true,
    status: 200,
    text: vi.fn().mockResolvedValue(JSON.stringify({ models })),
  };
}

// Helper: build a fetch response mock for /api/pull (only ok/status checked)
function pullResponse(ok: boolean, status: number) {
  return { ok, status, text: vi.fn().mockResolvedValue('') };
}

describe('ChromaDBService', () => {
  let originalEnv: NodeJS.ProcessEnv;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    originalEnv = { ...process.env };
    vi.clearAllMocks();

    // Default fetch: /api/tags returns model present, /api/pull succeeds
    fetchMock = vi.fn().mockResolvedValue(
      tagsResponse([{ name: 'mxbai-embed-large:latest' }])
    );
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.unstubAllGlobals();
  });

  // Helper: access private fields for inspection
  type ServiceInternals = {
    ollamaUrl: string;
    pullTimeoutMs: number;
    modelPullPromise: Promise<void> | null;
    ensureOllamaModel: () => Promise<void>;
    _pullIfNeeded: () => Promise<void>;
  };

  describe('constructor — OLLAMA_BASE_URL', () => {
    it('defaults to http://localhost:11434 when env var is unset', async () => {
      delete process.env.OLLAMA_BASE_URL;
      const { OllamaEmbeddingFunction } = await import('chromadb');
      new ChromaDBService();
      expect(OllamaEmbeddingFunction).toHaveBeenCalledWith(
        expect.objectContaining({ url: 'http://localhost:11434' })
      );
    });

    it('reads OLLAMA_BASE_URL and passes it to OllamaEmbeddingFunction', async () => {
      process.env.OLLAMA_BASE_URL = 'http://custom-host:11434';
      const { OllamaEmbeddingFunction } = await import('chromadb');
      new ChromaDBService();
      expect(OllamaEmbeddingFunction).toHaveBeenCalledWith(
        expect.objectContaining({ url: 'http://custom-host:11434' })
      );
    });

    it('passes model mxbai-embed-large to OllamaEmbeddingFunction', async () => {
      const { OllamaEmbeddingFunction } = await import('chromadb');
      new ChromaDBService();
      expect(OllamaEmbeddingFunction).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'mxbai-embed-large' })
      );
    });

    it('throws ValidationError for an invalid OLLAMA_BASE_URL', () => {
      process.env.OLLAMA_BASE_URL = 'not-a-url';
      expect(() => new ChromaDBService()).toThrow(ValidationError);
    });

    it('throws ValidationError for a non-HTTP(S) OLLAMA_BASE_URL (file:// protocol)', () => {
      process.env.OLLAMA_BASE_URL = 'file:///etc/passwd';
      expect(() => new ChromaDBService()).toThrow(ValidationError);
    });
  });

  describe('constructor — OLLAMA_PULL_TIMEOUT_MS', () => {
    it('uses 900000ms default when env var is unset', () => {
      delete process.env.OLLAMA_PULL_TIMEOUT_MS;
      const svc = new ChromaDBService() as unknown as ServiceInternals;
      expect(svc.pullTimeoutMs).toBe(900_000);
    });

    it('uses 900000ms default when env var is below the 30s minimum (1ms)', () => {
      process.env.OLLAMA_PULL_TIMEOUT_MS = '1';
      const svc = new ChromaDBService() as unknown as ServiceInternals;
      expect(svc.pullTimeoutMs).toBe(900_000);
    });

    it('uses 900000ms default when env var is zero (falsy integer)', () => {
      process.env.OLLAMA_PULL_TIMEOUT_MS = '0';
      const svc = new ChromaDBService() as unknown as ServiceInternals;
      expect(svc.pullTimeoutMs).toBe(900_000);
    });

    it('uses custom value when env var is >= 30000ms', () => {
      process.env.OLLAMA_PULL_TIMEOUT_MS = '60000';
      const svc = new ChromaDBService() as unknown as ServiceInternals;
      expect(svc.pullTimeoutMs).toBe(60_000);
    });
  });

  describe('ensureOllamaModel — concurrency dedup', () => {
    it('deduplicates concurrent calls: fetch is called only once for multiple concurrent calls', async () => {
      // Model not present — pull triggered. Use a slow resolution to let both calls start.
      let resolvePull!: () => void;
      const pullPromise = new Promise<void>(res => { resolvePull = res; });

      fetchMock
        .mockResolvedValueOnce(tagsResponse([]))  // no model → triggers pull
        .mockImplementationOnce(() => pullPromise.then(() => pullResponse(true, 200)));

      const svc = new ChromaDBService() as unknown as ServiceInternals;

      // Both calls start before pull resolves — dedup should use the same underlying promise
      const p1 = svc.ensureOllamaModel();
      const p2 = svc.ensureOllamaModel();

      // The stored modelPullPromise should be the same underlying promise for both calls
      expect(svc.modelPullPromise).not.toBeNull();

      resolvePull();
      await Promise.all([p1, p2]);

      // tags check + pull = 2 fetch calls total, not 4 (proving dedup)
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('resets modelPullPromise on failure to allow retry', async () => {
      // Use a pull failure (not a tags failure — tags errors are swallowed by design)
      fetchMock
        .mockResolvedValueOnce(tagsResponse([]))   // no model → triggers pull
        .mockResolvedValueOnce(pullResponse(false, 503));

      const svc = new ChromaDBService() as unknown as ServiceInternals;

      await expect(svc.ensureOllamaModel()).rejects.toThrow('HTTP 503');
      // After failure, promise reference is reset to allow retry
      expect(svc.modelPullPromise).toBeNull();
    });
  });

  describe('_pullIfNeeded — /api/tags failure handling', () => {
    it('proceeds to pull when /api/tags is unreachable (cold start)', async () => {
      // tags throws, pull succeeds
      fetchMock
        .mockRejectedValueOnce(new Error('ECONNREFUSED'))
        .mockResolvedValueOnce(pullResponse(true, 200));

      const svc = new ChromaDBService() as unknown as ServiceInternals;
      await expect(svc._pullIfNeeded()).resolves.toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('skips pull when model is already listed in /api/tags', async () => {
      // Default fetchMock already returns model present
      const svc = new ChromaDBService() as unknown as ServiceInternals;
      await svc._pullIfNeeded();

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const calls = fetchMock.mock.calls as [string, ...unknown[]][];
      expect(calls.every(([url]) => !url.includes('/api/pull'))).toBe(true);
    });

    it('throws when /api/pull returns a non-OK status', async () => {
      fetchMock
        .mockResolvedValueOnce(tagsResponse([]))           // no model → triggers pull
        .mockResolvedValueOnce(pullResponse(false, 500));

      const svc = new ChromaDBService() as unknown as ServiceInternals;
      await expect(svc._pullIfNeeded()).rejects.toThrow('HTTP 500');
    });

    it('handles malformed /api/tags response gracefully (models not an array)', async () => {
      fetchMock
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: vi.fn().mockResolvedValue('{"models":null}'),  // null models
        })
        .mockResolvedValueOnce(pullResponse(true, 200));

      const svc = new ChromaDBService() as unknown as ServiceInternals;
      // null models treated as empty list → proceeds to pull without throwing
      await expect(svc._pullIfNeeded()).resolves.toBeUndefined();
    });
  });
});
