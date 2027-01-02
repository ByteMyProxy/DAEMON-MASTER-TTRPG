import type { ChunkResult } from '../../../shared/types/rag.js';
import { ValidationError } from '../../../shared/errors.js';
import { wellFormed } from '../../../shared/utils/wellFormed.js';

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
   * SEC: Validates the TEI response (#350: every candidate scored exactly once, index in bounds, finite score)
   * before applying scores; an incomplete response leaves the whole pool in RRF order.
   */
  async rerank(query: string, chunks: ChunkResult[], topK: number): Promise<ChunkResult[]> {
    return (await this.rerankWithStatus(query, chunks, topK)).chunks;
  }

  /**
   * #350: `rerank()` plus whether the cross-encoder scores were applied (`reranked: true` only on success; disabled,
   * empty input and every failure return the input order with `reranked: false`), so MMR knows the score scale.
   */
  async rerankWithStatus(
    query: string, chunks: ChunkResult[], topK: number,
  ): Promise<{ chunks: ChunkResult[]; reranked: boolean }> {
    if (!this.isEnabled() || chunks.length === 0) return { chunks: chunks.slice(0, topK), reranked: false };

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.rerankTimeoutMs);
      try {
        const res = await fetch(`${this.teiUrl}/rerank`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query: wellFormed(query), // #460
            texts: chunks.map(c => wellFormed(c.content)),
            truncate: true,
          }),
          signal: controller.signal,
        });
        clearTimeout(timeout);

        if (!res.ok) {
          // #350 (A09): fixed text plus the status only; the body is never read (released unread).
          res.body?.cancel().catch(() => {});
          throw new Error(`TEI /rerank HTTP ${res.status}`);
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
        let body: unknown[];
        try {
          body = JSON.parse(text) as unknown[];
        } catch {
          // #350 (A09): Node's SyntaxError message quotes the body; log fixed text only
          throw new Error('TEI /rerank returned invalid JSON');
        }

        if (!Array.isArray(body)) {
          throw new Error('TEI /rerank returned unexpected response shape');
        }

        // SEC, #350: all-or-nothing. The response must score every candidate exactly once (integer index in range, no
        // duplicate, finite score); any defect throws into the catch below, so the whole pool keeps its RRF order
        // instead of mixing cross-encoder scores with leftover RRF scores.
        if (body.length !== chunks.length) throw new Error('TEI /rerank response incomplete');
        const scores = new Array<number | undefined>(chunks.length);
        for (const result of body) {
          const { index: idx, score } = (result ?? {}) as { index?: unknown; score?: unknown };
          if (
            typeof idx !== 'number' ||
            !Number.isInteger(idx) ||
            idx < 0 ||
            idx >= chunks.length ||
            scores[idx] !== undefined ||
            typeof score !== 'number' ||
            !Number.isFinite(score)
          ) {
            throw new Error('TEI /rerank response incomplete');
          }
          scores[idx] = score;
        }
        const scored = chunks.map((c, i) => ({ ...c, score: scores[i] as number }));
        return { chunks: scored.sort((a, b) => b.score - a.score).slice(0, topK), reranked: true };
      } catch (err) {
        clearTimeout(timeout);
        throw err;
      }
    } catch (err) {
      // Graceful degradation: reranker failure never breaks search
      console.warn('[Reranker] rerank failed, returning RRF order:',
        err instanceof Error ? err.message : String(err));
      return { chunks: chunks.slice(0, topK), reranked: false };
    }
  }
}
