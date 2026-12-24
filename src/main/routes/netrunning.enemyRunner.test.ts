// #579: the GM puts an enemy Netrunner into the run and takes them out again. Invented [EXAMPLE] data.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { app, netrunningService } from '../server.js';

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const ROW = '22222222-2222-4222-8222-222222222222';
const enter = (body: object, campaign = CAMPAIGN) => request(app).post(`/api/netrunning/netrunner/${campaign}`).send(body);

beforeEach(() => {
  vi.spyOn(netrunningService, 'placeRunner').mockResolvedValue({ active: true } as never);
  vi.spyOn(netrunningService, 'removeRunner').mockResolvedValue({ active: true } as never);
});
afterEach(() => { vi.restoreAllMocks(); });

describe('POST /netrunner', () => {
  it('passes the known fields on and answers with the run', async () => {
    const body = { name: '[EXAMPLE] Vex', interface: 4, hp: 30, programs: ['[EXAMPLE] Bite'], hardware: ['[EXAMPLE] Attic'], combatantId: ROW };
    const res = await enter({ ...body, status: 'out' });
    expect([res.status, res.body]).toEqual([201, { netrun_state: { active: true } }]);
    expect(netrunningService.placeRunner).toHaveBeenCalledWith(CAMPAIGN, body);
    expect((await enter({ name: '[EXAMPLE] Vex' })).status).toBe(201);
  });

  it.each([
    {}, { name: 7 }, { name: 'x'.repeat(101) },
    ...[0, 11, 2.5, '4', null].map((v) => ({ name: 'V', interface: v })), ...[0, 201, '30', null].map((hp) => ({ name: 'V', hp })),
    ...['Bite', [7], ['x'.repeat(101)], Array(21).fill('a'), null].map((programs) => ({ name: 'V', programs })),
    ...['Attic', [7], Array(11).fill('a'), null].map((hardware) => ({ name: 'V', hardware })),
    { name: 'V', combatantId: 'runner-1' }, { name: 'V', combatantId: [ROW] }, { name: 'V', combatantId: null },
  ])('refuses %j', async (body) => {
    expect((await enter(body)).status).toBe(400);
    expect(netrunningService.placeRunner).not.toHaveBeenCalled();
  });

  it('refuses a campaign id that is none', async () => {
    expect((await enter({ name: 'V' }, 'x')).status).toBe(400);
  });
});

it('DELETE /netrunner takes the id of a Netrunner only', async () => {
  const res = await request(app).delete(`/api/netrunning/netrunner/${CAMPAIGN}/runner-2`);
  expect([res.status, res.body]).toEqual([200, { netrun_state: { active: true } }]);
  expect(netrunningService.removeRunner).toHaveBeenCalledWith(CAMPAIGN, 'runner-2', { safe: true });
  await request(app).delete(`/api/netrunning/netrunner/${CAMPAIGN}/runner-2?safe=false`);
  expect(netrunningService.removeRunner).toHaveBeenLastCalledWith(CAMPAIGN, 'runner-2', { safe: false });
  for (const id of ['ice-0-1', 'runner-x', 'runner-1%0A']) expect((await request(app).delete(`/api/netrunning/netrunner/${CAMPAIGN}/${id}`)).status).toBe(400);
  expect(netrunningService.removeRunner).toHaveBeenCalledTimes(2);
});
