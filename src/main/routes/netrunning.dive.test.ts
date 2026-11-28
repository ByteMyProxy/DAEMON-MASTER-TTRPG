// #347: POST /api/netrunning/dive/:campaignId sits on the LLM rate-limit tier and rejects empty names.
// Expected values are hand-written from the plan. The real app is imported through a fresh module graph with a low
// RATE_LIMIT_LLM_MAX (the limiter reads it at module load); the test config sets it to 10000.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const LLM_MAX = 2;
const previousMax = process.env.RATE_LIMIT_LLM_MAX;

type AppModule = typeof import('../server.js');
let mod: AppModule;

beforeAll(async () => {
  process.env.RATE_LIMIT_LLM_MAX = String(LLM_MAX);
  vi.resetModules();
  mod = await import('../server.js');
});

afterAll(() => {
  if (previousMax === undefined) delete process.env.RATE_LIMIT_LLM_MAX;
  else process.env.RATE_LIMIT_LLM_MAX = previousMax;
  vi.restoreAllMocks();
});

describe('dive route LLM tier (#347)', () => {
  it('empty and whitespace-only architectureName answer 400 from the route and never reach initiateDive', async () => {
    const spy = vi.spyOn(mod.netrunningService, 'initiateDive');
    for (const architectureName of ['', '   ']) {
      const res = await request(mod.app).post(`/api/netrunning/dive/${CAMPAIGN}`).send({ architectureName });
      expect(res.status).toBe(400);
    }
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('dives with and without architectureName count toward the LLM tier: call LLM_MAX+1 answers 429', async () => {
    // Fresh module graph so earlier requests (test above, which answers 400 after the limiter) do not count.
    vi.resetModules();
    const fresh = await import('../server.js');
    const statuses: number[] = [];
    statuses.push((await request(fresh.app).post(`/api/netrunning/dive/${CAMPAIGN}`).send({})).status);
    statuses.push((await request(fresh.app).post(`/api/netrunning/dive/${CAMPAIGN}`).send({ architectureName: 'Named' })).status);
    statuses.push((await request(fresh.app).post(`/api/netrunning/dive/${CAMPAIGN}`).send({})).status);
    expect(statuses.slice(0, LLM_MAX).every((s) => s !== 429)).toBe(true);
    expect(statuses[LLM_MAX]).toBe(429);
  });
});
