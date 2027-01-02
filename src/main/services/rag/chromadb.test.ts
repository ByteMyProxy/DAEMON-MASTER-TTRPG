import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { ValidationError } from '../../../shared/errors.js';

// TEIEmbeddingFunction is a real class (not from chromadb package) — only ChromaClient needs mocking.
// Regular function required (not arrow) so it can be used as a constructor.
vi.mock('chromadb', () => ({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ChromaClient: vi.fn(function (this: any) {
    this.heartbeat = vi.fn().mockResolvedValue({});
    this.getOrCreateCollection = vi.fn().mockResolvedValue({});
    this.reset = vi.fn().mockResolvedValue({});
  }),
}));

// Import AFTER vi.mock so the hoisted mock is in place
import { ChromaClient } from 'chromadb';
import { ChromaDBService } from './chromadb.js';

const ChromaClientMock = ChromaClient as unknown as ReturnType<typeof vi.fn>;

// Helper: access private fields for inspection
type ServiceInternals = {
  embeddingTimeoutMs: number;
};

// Helper: create a mock ReadableStream body from a string (one chunk delivery)
function makeBody(str: string) {
  const data = new TextEncoder().encode(str);
  return {
    getReader() {
      let sent = false;
      return {
        read: () => sent
          ? Promise.resolve({ done: true as const, value: undefined })
          : (sent = true, Promise.resolve({ done: false as const, value: data })),
        cancel: () => Promise.resolve(),
      };
    },
  };
}

describe('ChromaDBService', () => {
  let originalEnv: NodeJS.ProcessEnv;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    originalEnv = { ...process.env };
    vi.clearAllMocks();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.unstubAllGlobals();
  });

  describe('constructor — TEI_EMBED_URL', () => {
    it('defaults to http://localhost:8080 when env var is unset', () => {
      delete process.env.TEI_EMBED_URL;
      expect(() => new ChromaDBService()).not.toThrow();
    });

    it('accepts a custom TEI_EMBED_URL', () => {
      process.env.TEI_EMBED_URL = 'http://tei-embed:80';
      expect(() => new ChromaDBService()).not.toThrow();
    });

    it('throws ValidationError for an invalid TEI_EMBED_URL', () => {
      process.env.TEI_EMBED_URL = 'not-a-url';
      expect(() => new ChromaDBService()).toThrow(ValidationError);
    });

    it('throws ValidationError for a non-HTTP(S) TEI_EMBED_URL (file:// protocol)', () => {
      process.env.TEI_EMBED_URL = 'file:///etc/passwd';
      expect(() => new ChromaDBService()).toThrow(ValidationError);
    });
  });

  // chromadb 3.x: `path` is deprecated in favour of host/port/ssl, and the deprecated
  // `auth` option only forwards X_CHROMA_TOKEN — an AUTHORIZATION token would be
  // silently dropped, so the bearer token must be sent via `headers`.
  describe('constructor — ChromaClient connection args', () => {
    it('passes host/port/ssl parsed from the server URL (no deprecated path)', () => {
      delete process.env.CHROMADB_TOKEN;
      new ChromaDBService('http://chromadb:8000');
      const args = ChromaClientMock.mock.calls[0][0];
      expect(args).toEqual({ host: 'chromadb', port: 8000, ssl: false });
    });

    it('uses ssl and the protocol default port when the URL has no explicit port', () => {
      delete process.env.CHROMADB_TOKEN;
      new ChromaDBService('https://chroma.example.com');
      expect(ChromaClientMock.mock.calls[0][0]).toEqual({ host: 'chroma.example.com', port: 443, ssl: true });
      new ChromaDBService('http://chromadb');
      expect(ChromaClientMock.mock.calls[1][0]).toMatchObject({ port: 80, ssl: false });
    });

    it('sends CHROMADB_TOKEN as an Authorization: Bearer header', () => {
      process.env.CHROMADB_TOKEN = 'test-token';
      new ChromaDBService('http://chromadb:8000');
      const args = ChromaClientMock.mock.calls[0][0];
      expect(args.headers).toEqual({ Authorization: 'Bearer test-token' });
      expect(args).not.toHaveProperty('auth');
      expect(args).not.toHaveProperty('path');
    });

    it('sends no auth header when CHROMADB_TOKEN is unset', () => {
      delete process.env.CHROMADB_TOKEN;
      new ChromaDBService('http://chromadb:8000');
      expect(ChromaClientMock.mock.calls[0][0]).not.toHaveProperty('headers');
    });
  });

  describe('getOrCreateCollection — embedding function', () => {
    it('passes a serializable TEI embedding function (name, getConfig, static buildFromConfig)', async () => {
      process.env.TEI_EMBED_URL = 'http://tei-embed:80';
      process.env.TEI_EMBED_TIMEOUT_MS = '60000';
      const svc = new ChromaDBService('http://chromadb:8000');
      await svc.getOrCreateCollection('test_chunks');
      const client = ChromaClientMock.mock.instances[0] as { getOrCreateCollection: ReturnType<typeof vi.fn> };
      const { embeddingFunction, metadata } = client.getOrCreateCollection.mock.calls[0][0];
      expect(metadata).toEqual({ 'hnsw:space': 'cosine' });
      expect(embeddingFunction.name).toBe('tei-embed');
      const config = embeddingFunction.getConfig();
      expect(config).toEqual({ url: 'http://tei-embed:80', timeoutMs: 60_000 });
      // chromadb 3.x only serializes the EF as type "known" (as 2.x did) when the class
      // exposes a static buildFromConfig; otherwise it downgrades to "legacy".
      const rebuilt = embeddingFunction.constructor.buildFromConfig(config);
      expect(rebuilt.name).toBe('tei-embed');
      expect(rebuilt.getConfig()).toEqual(config);
    });
  });

  describe('constructor — TEI_EMBED_TIMEOUT_MS', () => {
    it('uses 120000ms default when env var is unset', () => {
      delete process.env.TEI_EMBED_TIMEOUT_MS;
      const svc = new ChromaDBService() as unknown as ServiceInternals;
      expect(svc.embeddingTimeoutMs).toBe(120_000);
    });

    it('uses 120000ms default when env var is below the 1s minimum (1ms)', () => {
      process.env.TEI_EMBED_TIMEOUT_MS = '1';
      const svc = new ChromaDBService() as unknown as ServiceInternals;
      expect(svc.embeddingTimeoutMs).toBe(120_000);
    });

    it('uses 120000ms default when env var is zero (falsy integer)', () => {
      process.env.TEI_EMBED_TIMEOUT_MS = '0';
      const svc = new ChromaDBService() as unknown as ServiceInternals;
      expect(svc.embeddingTimeoutMs).toBe(120_000);
    });

    it('uses custom value when env var is >= 1000ms', () => {
      process.env.TEI_EMBED_TIMEOUT_MS = '60000';
      const svc = new ChromaDBService() as unknown as ServiceInternals;
      expect(svc.embeddingTimeoutMs).toBe(60_000);
    });
  });

  describe('generateEmbeddings', () => {
    it('calls POST /embed with inputs and truncate:true, returns array directly', async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        body: makeBody(JSON.stringify([[0.1, 0.2, 0.3]])),
      });
      const svc = new ChromaDBService();
      const result = await svc.generateEmbeddings(['hello']);
      expect(result).toEqual([[0.1, 0.2, 0.3]]);
      const [url, opts] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toContain('/embed');
      expect(JSON.parse(opts.body as string)).toMatchObject({ inputs: ['hello'], truncate: true });
    });

    it('throws on non-OK response', async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 503,
        text: vi.fn().mockResolvedValue('overloaded'),
      });
      const svc = new ChromaDBService();
      await expect(svc.generateEmbeddings(['x'])).rejects.toThrow('HTTP 503');
    });

    it('throws when response exceeds 1MB size guard', async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        body: makeBody('x'.repeat(1_048_577)),
      });
      const svc = new ChromaDBService();
      await expect(svc.generateEmbeddings(['x'])).rejects.toThrow('too large');
    });

    // Epic #361 audit follow-through (Fix F), as RerankService (#350): TEI response text never reaches an error or a log.
    it('non-OK response: the body is released unread and never reaches the error or a log', async () => {
      const text = vi.fn().mockResolvedValue('SECRET-BODY');
      const cancel = vi.fn().mockResolvedValue(undefined);
      fetchMock.mockResolvedValue({ ok: false, status: 500, text, body: { cancel } });
      const logs = [vi.spyOn(console, 'warn').mockImplementation(() => {}), vi.spyOn(console, 'error').mockImplementation(() => {}), vi.spyOn(console, 'log').mockImplementation(() => {})];
      const err = await new ChromaDBService().generateEmbeddings(['x']).catch((e: Error) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toBe('TEI /embed HTTP 500');
      expect(text).not.toHaveBeenCalled();
      expect(cancel).toHaveBeenCalled();
      for (const spy of logs) expect(JSON.stringify(spy.mock.calls)).not.toContain('SECRET-BODY');
    });

    it('invalid JSON: fixed text, the parser message (which quotes the body) is dropped', async () => {
      fetchMock.mockResolvedValue({ ok: true, body: makeBody('SECRET-BODY{') });
      const err = await new ChromaDBService().generateEmbeddings(['x']).catch((e: Error) => e);
      expect((err as Error).message).toBe('TEI /embed returned invalid JSON');
      expect(String((err as Error).stack)).not.toContain('SECRET-BODY');
    });

    it.each([
      ['a non-number element', '[[0.1, "x"]]', 1],
      ['a null element', '[[0.1, null]]', 1],
      ['a non-finite element', '[[1e999, 0.1]]', 1],
      ['a vector that is not an array', '[0.1]', 1],
      ['vectors of different lengths', '[[0.1], [0.1, 0.2]]', 2],
      ['an empty vector', '[[]]', 1],
    ])('throws fixed text for %s', async (_label, json, n) => {
      fetchMock.mockResolvedValue({ ok: true, body: makeBody(json) });
      await expect(new ChromaDBService().generateEmbeddings(Array.from({ length: n }, () => 'x')))
        .rejects.toThrow(/^TEI \/embed returned unexpected response shape$/);
    });

    it('throws when response shape is wrong (object instead of array)', async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        body: makeBody(JSON.stringify({ embeddings: [[0.1]] })),
      });
      const svc = new ChromaDBService();
      await expect(svc.generateEmbeddings(['x'])).rejects.toThrow('unexpected response shape');
    });
  });

  it('sends half a character to neither server, ids included (#460, #889)', async () => {
    const svc = new ChromaDBService();
    const client = ChromaClientMock.mock.instances.at(-1) as unknown as { getOrCreateCollection: ReturnType<typeof vi.fn> };
    const add = vi.fn(), upsert = vi.fn();
    client.getOrCreateCollection.mockResolvedValue({ add, upsert });
    const meta = { filename: 'f\ud83d', document_id: 'd' };
    const clean = { documents: ['a\uFFFD', '\u{1F600}'], metadatas: [{ filename: 'f\uFFFD', document_id: 'd' }, { filename: 'f\uFFFD', document_id: 'd' }] };
    for (const embeddings of [undefined, [[1], [2]]]) {
      await svc.addDocuments('c', ['a\ud83d', '\u{1F600}'], [meta, meta], ['1\ud83d', '2'], embeddings);
      await svc.upsertDocuments('c', ['a\ud83d', '\u{1F600}'], [meta, meta], ['1\ud83d', '2'], embeddings);
      for (const call of [add, upsert]) expect(call).toHaveBeenLastCalledWith({ ids: ['1\uFFFD', '2'], ...clean, ...(embeddings ? { embeddings } : {}) });
    }
    fetchMock.mockResolvedValue({ ok: true, body: makeBody('[[1],[2]]') });
    await svc.generateEmbeddings(['\ude00q', '\u{1F600}']);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).inputs).toEqual(['\uFFFDq', '\u{1F600}']);
  });
});
