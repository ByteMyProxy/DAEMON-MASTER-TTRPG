import type { ChunkResult } from '../../../shared/types/rag.js';

const DEFAULT_RERANK_MODEL = 'bge-reranker-v2-m3';

export class RerankService {
  private ollamaUrl: string;
  private model: string;
  private pullTimeoutMs: number;
  private rerankTimeoutMs: number;
  private modelPullPromise: Promise<void> | null = null;

  constructor() {
    this.ollamaUrl = process.env.OLLAMA_BASE_URL ?? 'http://localhost:11434';
    this.model = process.env.RERANKER_MODEL ?? DEFAULT_RERANK_MODEL;
    const rawPullTimeout = parseInt(process.env.OLLAMA_PULL_TIMEOUT_MS || '', 10);
    this.pullTimeoutMs = (rawPullTimeout && rawPullTimeout >= 30_000) ? rawPullTimeout : 900_000;
    const rawRerankTimeout = parseInt(process.env.RERANKER_TIMEOUT_MS || '', 10);
    this.rerankTimeoutMs = (rawRerankTimeout && rawRerankTimeout >= 1_000) ? rawRerankTimeout : 30_000;
  }

  /**
   * Fire model pull in background — does not block server startup.
   * Follows the same pattern as chromadb.ts:64-71.
   */
  initialize(): void {
    this.ensureModel().catch(err =>
      console.warn('[Reranker] Background Ollama model pull failed:',
        err instanceof Error ? err.message : String(err))
    );
  }

  /**
   * Returns false when RERANKER_ENABLED is set to 'false', '0', or 'no'.
   * Follows the same pattern as HyDEService HYDE_ENABLED check.
   */
  isEnabled(): boolean {
    const env = (process.env.RERANKER_ENABLED ?? '').toLowerCase();
    return !['false', '0', 'no'].includes(env);
  }

  /**
   * Re-scores chunks using the cross-encoder model via Ollama /api/rerank.
   * Replaces chunk.score with cross-encoder relevance_score, re-sorts, and
   * trims to topK. Returns input unchanged (sliced to topK) on any error.
   *
   * SEC: Validates Ollama response index bounds and score finiteness before
   * applying scores to prevent TypeError crash or score corruption.
   */
  async rerank(query: string, chunks: ChunkResult[], topK: number): Promise<ChunkResult[]> {
    if (!this.isEnabled() || chunks.length === 0) return chunks.slice(0, topK);

    try {
      await this.ensureModel();

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.rerankTimeoutMs);
      try {
        const res = await fetch(`${this.ollamaUrl}/api/rerank`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: this.model,
            query,
            documents: chunks.map(c => c.content),
          }),
          signal: controller.signal,
        });
        clearTimeout(timeout);

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          throw new Error(`Ollama /api/rerank HTTP ${res.status}: ${errText.slice(0, 200)}`);
        }

        // SEC: size guard before JSON.parse — matches chromadb.ts:162-163 pattern
        const text = await res.text();
        if (text.length > 1_048_576) {
          throw new Error('Ollama /api/rerank response too large');
        }
        const body = JSON.parse(text) as { results?: unknown[] };

        if (!Array.isArray(body.results)) {
          throw new Error('Ollama /api/rerank returned unexpected response shape');
        }

        // SEC: validate index bounds and score type before applying
        const scored = [...chunks];
        for (const result of body.results) {
          const r = result as { index?: unknown; relevance_score?: unknown };
          const idx = r.index;
          const score = r.relevance_score;
          if (
            typeof idx !== 'number' ||
            !Number.isInteger(idx) ||
            idx < 0 ||
            idx >= chunks.length ||
            typeof score !== 'number' ||
            !Number.isFinite(score)
          ) {
            continue;
          }
          scored[idx] = { ...scored[idx], score };
        }

        return scored.sort((a, b) => b.score - a.score).slice(0, topK);
      } catch (err) {
        clearTimeout(timeout);
        throw err;
      }
    } catch (err) {
      // Graceful degradation: reranker failure never breaks search
      console.warn('[Reranker] rerank failed, returning RRF order:',
        err instanceof Error ? err.message : String(err));
      return chunks.slice(0, topK);
    }
  }

  private async ensureModel(): Promise<void> {
    if (this.modelPullPromise) return this.modelPullPromise;
    this.modelPullPromise = this._pullIfNeeded().catch(err => {
      this.modelPullPromise = null; // allow retry on next call
      throw err;
    });
    return this.modelPullPromise;
  }

  private async _pullIfNeeded(): Promise<void> {
    let modelExists = false;
    try {
      const tagsRes = await fetch(`${this.ollamaUrl}/api/tags`);
      if (tagsRes.ok) {
        const text = await tagsRes.text();
        if (text.length > 1_048_576) throw new Error('Ollama /api/tags response too large');
        const body = JSON.parse(text) as { models?: unknown[] };
        const models = Array.isArray(body?.models) ? body.models : [];
        modelExists = (models as { name?: string }[]).some(
          m => typeof m.name === 'string' && m.name.split(':')[0] === this.model
        );
      }
    } catch {
      // Ollama may not be reachable yet (cold start) — proceed to pull attempt
    }

    if (modelExists) {
      console.log(`[Reranker] Ollama model ${this.model} already available`);
      return;
    }

    console.log(`[Reranker] Pulling Ollama model ${this.model}...`);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.pullTimeoutMs);
    try {
      const res = await fetch(`${this.ollamaUrl}/api/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: this.model, stream: false }),
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!res.ok) throw new Error(`Ollama pull failed with HTTP ${res.status}`);
      console.log(`[Reranker] Ollama model ${this.model} ready`);
    } catch (err) {
      clearTimeout(timeout);
      throw err;
    }
  }
}
