// #586: a rolled Architecture keeps its place and owner, checked like those of an imported one. Invented [EXAMPLE] data.
import { describe, it, expect, vi, afterEach } from 'vitest';
import request from 'supertest';
import { app, netrunningService } from '../server.js';

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const post = (body: object) => request(app).post(`/api/netrunning/generate/${CAMPAIGN}`).send({ difficulty: 'basic', name: 'n', ...body });
afterEach(() => { vi.restoreAllMocks(); });

describe('POST /api/netrunning/generate/:campaignId', () => {
  it('passes arch_meta on, known fields only', async () => {
    const generate = vi.spyOn(netrunningService, 'generateArchitecture').mockResolvedValue([]);
    expect((await post({ arch_meta: { location: '[EXAMPLE] Bar', associated_npc: '[EXAMPLE] Vex', owned: true } })).status).toBe(200);
    expect(generate.mock.calls[0]).toEqual([CAMPAIGN, 'basic', 'n', undefined, undefined, undefined, { location: '[EXAMPLE] Bar', associated_npc: '[EXAMPLE] Vex' }]);
  });

  it.each([[5], [[]], [null], [{ location: 'x'.repeat(201) }], [{ node_name: 7 }]])('refuses %j', async (arch_meta) => {
    const generate = vi.spyOn(netrunningService, 'generateArchitecture').mockResolvedValue([]);
    expect((await post({ arch_meta })).status).toBe(400);
    expect(generate).not.toHaveBeenCalled();
  });
});
