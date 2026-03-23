import type { ChunkResult } from '../../../shared/types/rag.js';
import { ValidationError } from '../../../shared/errors.js';

export class RerankService {
  private teiUrl: string;
  private rerankTimeoutMs: number;

  constructor() {
    const teiRerankUrl = process.env.TEI_RERANK_URL ?? 'http://localhost:8081';
    try {
      const parsed = new URL(teiRerankUrl);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('unsupported protocol');
    } catch {
      throw new ValidationError('TEI_RERANK_URL must be a valid HTTP(S) URL');
    }
    this.teiUrl = teiRerankUrl;
    const rawRerankTimeout = parseInt(process.env.RERANKER_TIMEOUT_MS || '', 10);
    this.rerankTimeoutMs = (rawRerankTimeout && rawRerankTimeout >= 1_000) ? rawRerankTimeout : 30_000;
  }

  /**
   * No-op: TEI loads the reranker model at container startup.
   * Kept for interface consistency — called from server.ts alongside other service initializers.
   */
  initialize(): void {
    console.log('[Reranker] TEI reranker service ready');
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
   * Re-scores chunks using the cross-encoder model via TEI /rerank.
   * Replaces chunk.score with cross-encoder relevance score, re-sorts, and
   * trims to topK. Returns input unchanged (sliced to topK) on any error.
   *
   * SEC: Validates TEI response index bounds and score finiteness before
   * applying scores to prevent TypeError crash or score corruption.
   */
  async rerank(query: string, chunks: ChunkResult[], topK: number): Promise<ChunkResult[]> {
    if (!this.isEnabled() || chunks.length === 0) return chunks.slice(0, topK);

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.rerankTimeoutMs);
      try {
        const res = await fetch(`${this.teiUrl}/rerank`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query,
            texts: chunks.map(c => c.content),
            truncate: true,
          }),
          signal: controller.signal,
        });
        clearTimeout(timeout);

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          throw new Error(`TEI /rerank HTTP ${res.status}: ${errText.slice(0, 200)}`);
        }

        // SEC: streaming size guard before JSON.parse — rejects oversized responses
        // without buffering the full body into memory first (defense-in-depth against
        // a malicious/misbehaving TEI sidecar on the internal network).
        const reader = res.body!.getReader();
        const decoder = new TextDecoder();
        let text = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          text += decoder.decode(value, { stream: true });
          if (text.length > 1_048_576) {
            reader.cancel().catch(() => {});
            throw new Error('TEI /rerank response too large');
          }
        }
        text += decoder.decode(); // flush remaining bytes
        const body = JSON.parse(text) as unknown[];

        if (!Array.isArray(body)) {
          throw new Error('TEI /rerank returned unexpected response shape');
        }

        // SEC: validate index bounds and score type before applying
        const scored = [...chunks];
        for (const result of body) {
          const r = result as { index?: unknown; score?: unknown };
          const idx = r.index;
          const score = r.score;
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
}
