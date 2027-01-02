import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RerankService } from './RerankService.js';
import { ValidationError } from '../../../shared/errors.js';
import type { ChunkResult } from '../../../shared/types/rag.js';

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

function makeChunk(id: string, score: number, content = 'test content'): ChunkResult {
  return {
    chunk_id: id,
    content,
    score,
    metadata: { document_id: 'doc-1', chunk_index: 0, page_start: 1, page_end: 2, filename: 'test.pdf' },
  };
}

const TEI_RERANK_URL = 'http://localhost:8081/rerank';

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
  delete process.env.RERANKER_ENABLED;
  delete process.env.TEI_RERANK_URL;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('RerankService', () => {
  describe('isEnabled()', () => {
    it('returns true by default', () => {
      const svc = new RerankService();
      expect(svc.isEnabled()).toBe(true);
    });

    it('returns false when RERANKER_ENABLED=false', () => {
      process.env.RERANKER_ENABLED = 'false';
      const svc = new RerankService();
      expect(svc.isEnabled()).toBe(false);
    });

    it('returns false when RERANKER_ENABLED=0', () => {
      process.env.RERANKER_ENABLED = '0';
      const svc = new RerankService();
      expect(svc.isEnabled()).toBe(false);
    });

    it('returns false when RERANKER_ENABLED=no', () => {
      process.env.RERANKER_ENABLED = 'no';
      const svc = new RerankService();
      expect(svc.isEnabled()).toBe(false);
    });
  });

  describe('rerank()', () => {
    it('returns input sliced to topK when disabled', async () => {
      process.env.RERANKER_ENABLED = 'false';
      const svc = new RerankService();
      const chunks = [makeChunk('a', 0.9), makeChunk('b', 0.8), makeChunk('c', 0.7)];
      const result = await svc.rerank('query', chunks, 2);
      expect(result).toHaveLength(2);
      expect(result[0].chunk_id).toBe('a');
      expect(result[1].chunk_id).toBe('b');
      expect(fetch).not.toHaveBeenCalled();
    });

    it('returns input sliced to topK when chunks is empty', async () => {
      const svc = new RerankService();
      const result = await svc.rerank('query', [], 5);
      expect(result).toHaveLength(0);
    });

    it('sends TEI-format request body with texts and truncate flag', async () => {
      (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
        ok: true,
        body: makeBody(JSON.stringify([
          { index: 0, score: 0.5 },
          { index: 1, score: 0.9 },
        ])),
      });

      const svc = new RerankService();
      const chunks = [makeChunk('a', 0.9, 'doc a'), makeChunk('b', 0.7, 'doc b')];
      await svc.rerank('test query', chunks, 2);

      const [url, init] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(url).toContain('/rerank');
      const body = JSON.parse(init.body as string);
      expect(body.query).toBe('test query');
      expect(body.texts).toEqual(['doc a', 'doc b']);
      expect(body.truncate).toBe(true);
      expect(body.model).toBeUndefined(); // model is NOT sent — TEI infers from container config
    });

    it('replaces scores and re-sorts by cross-encoder relevance', async () => {
      (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
        ok: true,
        body: makeBody(JSON.stringify([
          { index: 0, score: 0.3 },
          { index: 1, score: 0.95 },
          { index: 2, score: 0.6 },
        ])),
      });

      const svc = new RerankService();
      const chunks = [makeChunk('a', 0.9), makeChunk('b', 0.7), makeChunk('c', 0.8)];
      const result = await svc.rerank('test query', chunks, 3);

      expect(result[0].chunk_id).toBe('b');
      expect(result[0].score).toBeCloseTo(0.95);
      expect(result[1].chunk_id).toBe('c');
      expect(result[1].score).toBeCloseTo(0.6);
      expect(result[2].chunk_id).toBe('a');
      expect(result[2].score).toBeCloseTo(0.3);
    });

    it('trims result to topK after reranking', async () => {
      (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
        ok: true,
        body: makeBody(JSON.stringify([
          { index: 0, score: 0.5 },
          { index: 1, score: 0.9 },
          { index: 2, score: 0.7 },
        ])),
      });

      const svc = new RerankService();
      const chunks = [makeChunk('a', 0.9), makeChunk('b', 0.7), makeChunk('c', 0.8)];
      const result = await svc.rerank('query', chunks, 2);
      expect(result).toHaveLength(2);
      expect(result[0].chunk_id).toBe('b');
      expect(result[1].chunk_id).toBe('c');
    });

    it('returns input unchanged (graceful degradation) when fetch throws', async () => {
      (fetch as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('network error'));
      const svc = new RerankService();
      const chunks = [makeChunk('a', 0.9), makeChunk('b', 0.8)];
      const result = await svc.rerank('query', chunks, 2);
      expect(result).toHaveLength(2);
      expect(result[0].chunk_id).toBe('a');
      expect(result[1].chunk_id).toBe('b');
    });

    it('returns input unchanged when TEI returns non-ok status', async () => {
      (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
        ok: false,
        status: 503,
        text: async () => 'service unavailable',
      });

      const svc = new RerankService();
      const chunks = [makeChunk('a', 0.9), makeChunk('b', 0.8)];
      const result = await svc.rerank('query', chunks, 2);
      expect(result).toHaveLength(2);
      expect(result[0].chunk_id).toBe('a');
    });

    it('an out-of-bounds index falls back to RRF order (SEC: input validation)', async () => {
      (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
        ok: true,
        body: makeBody(JSON.stringify([
          { index: 99, score: 0.99 },  // out of bounds
          { index: 0, score: 0.5 },
        ])),
      });

      const svc = new RerankService();
      const chunks = [makeChunk('a', 0.9)];
      const result = await svc.rerank('query', chunks, 1);
      expect(result[0].chunk_id).toBe('a');
      // #350: 2 entries for 1 chunk -> incomplete response -> the RRF score stays
      expect(result[0].score).toBeCloseTo(0.9);
    });

    it('skips results with non-finite score (SEC: input validation)', async () => {
      (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
        ok: true,
        body: makeBody(JSON.stringify([
          { index: 0, score: NaN },
          { index: 1, score: Infinity },
        ])),
      });

      const svc = new RerankService();
      const chunks = [makeChunk('a', 0.9), makeChunk('b', 0.8)];
      // Scores unchanged — invalid entries skipped
      const result = await svc.rerank('query', chunks, 2);
      expect(result[0].score).toBeCloseTo(0.9);
      expect(result[1].score).toBeCloseTo(0.8);
    });

    it('logs only the TEI HTTP status on a non-ok response, never the body (#350 R4)', async () => {
      const text = vi.fn(async () => 'secret upstream body');
      (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: false, status: 503, text });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const svc = new RerankService();
      const { reranked } = await svc.rerankWithStatus('query', [makeChunk('a', 0.9)], 1);
      expect(reranked).toBe(false);
      expect(text).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith('[Reranker] rerank failed, returning RRF order:', 'TEI /rerank HTTP 503');
      expect(JSON.stringify(warn.mock.calls)).not.toContain('secret');
    });

    it('returns input unchanged when response body exceeds 1MB (SEC: size guard)', async () => {
      (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
        ok: true,
        body: makeBody('x'.repeat(1_048_577)),
      });

      const svc = new RerankService();
      const chunks = [makeChunk('a', 0.9)];
      const result = await svc.rerank('query', chunks, 1);
      expect(result[0].chunk_id).toBe('a');
      expect(result[0].score).toBeCloseTo(0.9);
    });

    it('returns input unchanged when response is not an array', async () => {
      (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
        ok: true,
        body: makeBody(JSON.stringify({ results: [{ index: 0, score: 0.9 }] })),
      });

      const svc = new RerankService();
      const chunks = [makeChunk('a', 0.9)];
      const result = await svc.rerank('query', chunks, 1);
      expect(result[0].chunk_id).toBe('a');
      expect(result[0].score).toBeCloseTo(0.9);
    });

    it('reads TEI_RERANK_URL from environment', async () => {
      process.env.TEI_RERANK_URL = 'http://custom-tei:9000';
      (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
        ok: true,
        body: makeBody(JSON.stringify([{ index: 0, score: 0.8 }])),
      });

      const svc = new RerankService();
      await svc.rerank('query', [makeChunk('a', 0.5)], 1);

      const [url] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(url).toBe('http://custom-tei:9000/rerank');
    });
  });

  // #350: a TEI response is used only if it scores every candidate exactly once; else RRF order for the whole pool.
  describe('rerankWithStatus() all-or-nothing (#350)', () => {
    const pool = (): ChunkResult[] => [makeChunk('a', 0.03), makeChunk('b', 0.02), makeChunk('c', 0.01)];
    const respond = (body: unknown): void => {
      (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, body: makeBody(JSON.stringify(body)) });
    };
    const rrfOrder = async (): Promise<void> => {
      const { chunks, reranked } = await new RerankService().rerankWithStatus('query', pool(), 3);
      expect(reranked).toBe(false);
      expect(chunks.map(c => c.chunk_id)).toEqual(['a', 'b', 'c']);
      expect(chunks.map(c => c.score)).toEqual([0.03, 0.02, 0.01]);
    };
    beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });

    it('a response missing an index falls back to RRF order', async () => {
      respond([{ index: 2, score: 0.9 }, { index: 0, score: 0.5 }]);
      await rrfOrder();
    });

    it('a duplicate index falls back to RRF order', async () => {
      respond([{ index: 0, score: 0.9 }, { index: 0, score: 0.8 }, { index: 1, score: 0.7 }]);
      await rrfOrder();
    });

    it('an out-of-range index in a full-length response falls back to RRF order', async () => {
      respond([{ index: 0, score: 0.9 }, { index: 1, score: 0.8 }, { index: 3, score: 0.7 }]);
      await rrfOrder();
    });

    it('a non-integer index in a full-length response falls back to RRF order', async () => {
      respond([{ index: 0, score: 0.9 }, { index: 1, score: 0.8 }, { index: 1.5, score: 0.7 }]);
      await rrfOrder();
    });

    it('a full valid response is applied', async () => {
      respond([{ index: 1, score: 0.9 }, { index: 0, score: 0.5 }, { index: 2, score: 0.1 }]);
      const { chunks, reranked } = await new RerankService().rerankWithStatus('query', pool(), 3);
      expect(reranked).toBe(true);
      expect(chunks.map(c => c.chunk_id)).toEqual(['b', 'a', 'c']);
      expect(chunks.map(c => c.score)).toEqual([0.9, 0.5, 0.1]);
    });

    it('disabled or empty input returns reranked: false without calling TEI', async () => {
      expect(await new RerankService().rerankWithStatus('query', [], 3)).toEqual({ chunks: [], reranked: false });
      process.env.RERANKER_ENABLED = 'false';
      const { chunks, reranked } = await new RerankService().rerankWithStatus('query', pool(), 2);
      expect(reranked).toBe(false);
      expect(chunks.map(c => c.chunk_id)).toEqual(['a', 'b']);
      expect(fetch).not.toHaveBeenCalled();
    });
  });

  describe('constructor — TEI_RERANK_URL validation', () => {
    it('defaults to http://localhost:8081 when env var is unset', () => {
      delete process.env.TEI_RERANK_URL;
      expect(() => new RerankService()).not.toThrow();
    });

    it('accepts a custom valid TEI_RERANK_URL', () => {
      process.env.TEI_RERANK_URL = 'http://tei-rerank:80';
      expect(() => new RerankService()).not.toThrow();
    });

    it('throws ValidationError for an invalid TEI_RERANK_URL', () => {
      process.env.TEI_RERANK_URL = 'not-a-url';
      expect(() => new RerankService()).toThrow(ValidationError);
    });

    it('throws ValidationError for a non-HTTP(S) TEI_RERANK_URL (file:// protocol)', () => {
      process.env.TEI_RERANK_URL = 'file:///etc/passwd';
      expect(() => new RerankService()).toThrow(ValidationError);
    });
  });

  it('sends no half character (#460)', async () => {
    vi.mocked(fetch).mockResolvedValue({ ok: true, body: makeBody('[{"index":0,"score":0.5}]') } as never);
    const { reranked } = await new RerankService().rerankWithStatus('q\ud83d', [makeChunk('1', 1, '\ude00 \u{1F600}')], 1);
    expect(reranked).toBe(true);
    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)).toMatchObject({ query: 'q\uFFFD', texts: ['\uFFFD \u{1F600}'] });
  });
});
