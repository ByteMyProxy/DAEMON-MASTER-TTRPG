import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RerankService } from './RerankService.js';
import type { ChunkResult } from '../../../shared/types/rag.js';

function makeChunk(id: string, score: number, content = 'test content'): ChunkResult {
  return {
    chunk_id: id,
    content,
    score,
    metadata: { document_id: 'doc-1', chunk_index: 0, page_start: 1, page_end: 2, filename: 'test.pdf' },
  };
}

const OLLAMA_RERANK_URL = 'http://localhost:11434/api/rerank';
const OLLAMA_TAGS_URL = 'http://localhost:11434/api/tags';
const OLLAMA_PULL_URL = 'http://localhost:11434/api/pull';

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
  delete process.env.RERANKER_ENABLED;
  delete process.env.RERANKER_MODEL;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mockOllamaModel(modelName = 'bge-reranker-v2-m3') {
  (fetch as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => {
    if (url === OLLAMA_TAGS_URL) {
      return { ok: true, text: async () => JSON.stringify({ models: [{ name: modelName }] }) };
    }
    return { ok: false, text: async () => 'unexpected' };
  });
}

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

    it('replaces scores and re-sorts by cross-encoder relevance', async () => {
      mockOllamaModel();
      (fetch as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => {
        if (url === OLLAMA_TAGS_URL) {
          return { ok: true, text: async () => JSON.stringify({ models: [{ name: 'bge-reranker-v2-m3' }] }) };
        }
        if (url === OLLAMA_RERANK_URL) {
          return {
            ok: true,
            text: async () => JSON.stringify({
              results: [
                { index: 0, relevance_score: 0.3 },
                { index: 1, relevance_score: 0.95 },
                { index: 2, relevance_score: 0.6 },
              ],
            }),
          };
        }
        return { ok: false, text: async () => '' };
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
      (fetch as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => {
        if (url === OLLAMA_TAGS_URL) {
          return { ok: true, text: async () => JSON.stringify({ models: [{ name: 'bge-reranker-v2-m3' }] }) };
        }
        if (url === OLLAMA_RERANK_URL) {
          return {
            ok: true,
            text: async () => JSON.stringify({
              results: [
                { index: 0, relevance_score: 0.5 },
                { index: 1, relevance_score: 0.9 },
                { index: 2, relevance_score: 0.7 },
              ],
            }),
          };
        }
        return { ok: false, text: async () => '' };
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

    it('returns input unchanged when Ollama returns non-ok status', async () => {
      (fetch as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => {
        if (url === OLLAMA_TAGS_URL) {
          return { ok: true, text: async () => JSON.stringify({ models: [{ name: 'bge-reranker-v2-m3' }] }) };
        }
        return { ok: false, text: async () => 'service unavailable', status: 503 };
      });

      const svc = new RerankService();
      const chunks = [makeChunk('a', 0.9), makeChunk('b', 0.8)];
      const result = await svc.rerank('query', chunks, 2);
      expect(result).toHaveLength(2);
      expect(result[0].chunk_id).toBe('a');
    });

    it('skips results with out-of-bounds index (SEC: input validation)', async () => {
      (fetch as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => {
        if (url === OLLAMA_TAGS_URL) {
          return { ok: true, text: async () => JSON.stringify({ models: [{ name: 'bge-reranker-v2-m3' }] }) };
        }
        if (url === OLLAMA_RERANK_URL) {
          return {
            ok: true,
            text: async () => JSON.stringify({
              results: [
                { index: 99, relevance_score: 0.99 },  // out of bounds
                { index: 0, relevance_score: 0.5 },
              ],
            }),
          };
        }
        return { ok: false, text: async () => '' };
      });

      const svc = new RerankService();
      const chunks = [makeChunk('a', 0.9)];
      const result = await svc.rerank('query', chunks, 1);
      expect(result[0].chunk_id).toBe('a');
      expect(result[0].score).toBeCloseTo(0.5);
    });

    it('skips results with non-finite relevance_score (SEC: input validation)', async () => {
      (fetch as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => {
        if (url === OLLAMA_TAGS_URL) {
          return { ok: true, text: async () => JSON.stringify({ models: [{ name: 'bge-reranker-v2-m3' }] }) };
        }
        if (url === OLLAMA_RERANK_URL) {
          return {
            ok: true,
            text: async () => JSON.stringify({
              results: [
                { index: 0, relevance_score: NaN },
                { index: 1, relevance_score: Infinity },
              ],
            }),
          };
        }
        return { ok: false, text: async () => '' };
      });

      const svc = new RerankService();
      const chunks = [makeChunk('a', 0.9), makeChunk('b', 0.8)];
      // Scores unchanged — invalid entries skipped
      const result = await svc.rerank('query', chunks, 2);
      expect(result[0].score).toBeCloseTo(0.9);
      expect(result[1].score).toBeCloseTo(0.8);
    });

    it('returns input unchanged when response body exceeds 1MB (SEC: size guard)', async () => {
      (fetch as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => {
        if (url === OLLAMA_TAGS_URL) {
          return { ok: true, text: async () => JSON.stringify({ models: [{ name: 'bge-reranker-v2-m3' }] }) };
        }
        if (url === OLLAMA_RERANK_URL) {
          return { ok: true, text: async () => 'x'.repeat(1_048_577) };
        }
        return { ok: false, text: async () => '' };
      });

      const svc = new RerankService();
      const chunks = [makeChunk('a', 0.9)];
      const result = await svc.rerank('query', chunks, 1);
      expect(result[0].chunk_id).toBe('a');
      expect(result[0].score).toBeCloseTo(0.9);
    });

    it('triggers model pull when model is not available', async () => {
      let pullCalled = false;
      (fetch as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => {
        if (url === OLLAMA_TAGS_URL) {
          return { ok: true, text: async () => JSON.stringify({ models: [] }) };
        }
        if (url === OLLAMA_PULL_URL) {
          pullCalled = true;
          return { ok: true, text: async () => '{}' };
        }
        if (url === OLLAMA_RERANK_URL) {
          return {
            ok: true,
            text: async () => JSON.stringify({ results: [{ index: 0, relevance_score: 0.8 }] }),
          };
        }
        return { ok: false, text: async () => '' };
      });

      const svc = new RerankService();
      await svc.rerank('query', [makeChunk('a', 0.5)], 1);
      expect(pullCalled).toBe(true);
    });
  });
});
