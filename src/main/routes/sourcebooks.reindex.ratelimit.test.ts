// #438 item 7 (plan .omc/02_plans/resolved/issue-438.md Phase 4): POST /api/sourcebooks/:id/re-index sits on the LLM
// rate-limit tier, as re-extract. The real app is imported through a fresh module graph with a low RATE_LIMIT_LLM_MAX
// (the limiter reads it at module load; the test config sets 10000) and no import token (pattern netrunning.dive.test.ts).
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

describe('re-index route LLM tier (#438 item 7)', () => {
  it('three re-index POSTs for an unknown id answer 404, 404, 429', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      statuses.push((await request(mod.app).post(`/api/sourcebooks/${UNKNOWN_ID}/re-index`)).status);
    }
    expect(statuses).toEqual([404, 404, 429]);
  });
});
