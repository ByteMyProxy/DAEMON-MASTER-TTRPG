// #369: POST /api/netrunning/pursuit/:campaignId accepts an optional ice_id that must be a valid ICE id.
// Expected values are hand-written from the milestone.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { NetrunState } from '../../shared/types/netrun.js';

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';

type AppModule = typeof import('../server.js');
let mod: AppModule;

beforeAll(async () => {
  mod = await import('../server.js');
});

afterAll(() => {
  vi.restoreAllMocks();
});

describe('pursuit route ice_id (#369)', () => {
  it('R1: a malformed ice_id answers 400 with fixed text and never reaches updatePursuit', async () => {
    const spy = vi.spyOn(mod.netrunningService, 'updatePursuit');
    for (const ice_id of ['Skunk', 'ice-0-0; x', 5]) {
      const res = await request(mod.app)
        .post(`/api/netrunning/pursuit/${CAMPAIGN}`)
        .send({ ice_name: 'Skunk', pursuing: true, ice_id });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'ice_id must be a valid ICE id' });
    }
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('R2: a valid ice_id answers 200 and is passed to updatePursuit', async () => {
    const spy = vi.spyOn(mod.netrunningService, 'updatePursuit')
      .mockResolvedValue({ active: true } as NetrunState);
    const res = await request(mod.app)
      .post(`/api/netrunning/pursuit/${CAMPAIGN}`)
      .send({ ice_name: 'Skunk', pursuing: false, ice_id: 'ice-0-1' });
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledWith(CAMPAIGN, 'Skunk', false, 'ice-0-1');
    spy.mockRestore();
  });

  it('#395: an ice_name over 100 code points answers 400 with fixed text and never reaches updatePursuit', async () => {
    const spy = vi.spyOn(mod.netrunningService, 'updatePursuit');
    const res = await request(mod.app)
      .post(`/api/netrunning/pursuit/${CAMPAIGN}`)
      .send({ ice_name: 'x'.repeat(101), pursuing: true });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'ice_name must be at most 100 characters' });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('#395 (guard): 100 ASCII characters and 100 astral code points (200 UTF-16 units) pass, trimmed once', async () => {
    const spy = vi.spyOn(mod.netrunningService, 'updatePursuit')
      .mockResolvedValue({ active: true } as NetrunState);
    for (const name of ['x'.repeat(100), '\u{1F600}'.repeat(100)]) {
      const res = await request(mod.app)
        .post(`/api/netrunning/pursuit/${CAMPAIGN}`)
        .send({ ice_name: `  ${name}  `, pursuing: true });
      expect(res.status).toBe(200);
      expect(spy).toHaveBeenLastCalledWith(CAMPAIGN, name, true, undefined);
    }
    spy.mockRestore();
  });
});
