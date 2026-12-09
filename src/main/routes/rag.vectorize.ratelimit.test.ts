// Epic #435 final review (round 1, item 6): POST /api/rag/documents/:id/vectorize runs the same whole-document LLM
// classification as re-index, so it sits on the LLM rate-limit tier too. Same pattern as sourcebooks.reindex.ratelimit.test.ts:
// a fresh module graph with a low RATE_LIMIT_LLM_MAX (read at module load; the test config sets 10000) and no import token.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

const UNKNOWN_ID = '0a1b2c3d-4e5f-4a6b-8c7d-0123456789ab';
const previousMax = process.env.RATE_LIMIT_LLM_MAX;
const previousToken = process.env.ADMIN_TOKEN;

type AppModule = typeof import('../server.js');
let mod: AppModule;

beforeAll(async () => {
  process.env.ADMIN_TOKEN = '';
  process.env.RATE_LIMIT_LLM_MAX = '2';
  vi.resetModules();
  mod = await import('../server.js');
});

afterAll(() => {
  if (previousMax === undefined) delete process.env.RATE_LIMIT_LLM_MAX;
  else process.env.RATE_LIMIT_LLM_MAX = previousMax;
  if (previousToken === undefined) delete process.env.ADMIN_TOKEN;
  else process.env.ADMIN_TOKEN = previousToken;
});

describe('document vectorize route LLM tier (epic #435 final review)', () => {
  it('the third vectorize POST within the window answers 429', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      statuses.push((await request(mod.app).post(`/api/rag/documents/${UNKNOWN_ID}/vectorize`)).status);
    }
    expect(statuses[2]).toBe(429);
    expect(statuses.slice(0, 2)).not.toContain(429);
  });
});
