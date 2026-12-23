// #563: Activate and Deactivate address one copy by id (UI) or name (GM fence); the free toggle is gone.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { app, netrunningService } from '../server.js';

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const RESULT = { program: { name: '[EXAMPLE] Wall' }, netrun: { active: true } } as never;
const post = (path: string, body: Record<string, unknown>) => request(app).post(`/api/netrunning/${path}/${CAMPAIGN}`).send(body);

beforeEach(() => {
  vi.spyOn(netrunningService, 'rezzProgram').mockResolvedValue(RESULT);
  vi.spyOn(netrunningService, 'deactivateProgram').mockResolvedValue(RESULT);
});
afterEach(() => { vi.restoreAllMocks(); });

describe.each([['rezz-program', 'rezzProgram'], ['deactivate-program', 'deactivateProgram']] as const)('POST /%s', (path, method) => {
  it('takes an id or a name and answers with the run', async () => {
    const res = await post(path, { programId: 'p2' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ program: { name: '[EXAMPLE] Wall' }, netrun_state: { active: true } });
    expect(netrunningService[method]).toHaveBeenLastCalledWith(CAMPAIGN, { id: 'p2' });
    await post(path, { programName: '[EXAMPLE] Wall' });
    expect(netrunningService[method]).toHaveBeenLastCalledWith(CAMPAIGN, { name: '[EXAMPLE] Wall' });
  });

  it('passes both on, so the service can refuse a mismatch', async () => {
    await post(path, { programId: 'p2', programName: '[EXAMPLE] Wall' });
    expect(netrunningService[method]).toHaveBeenLastCalledWith(CAMPAIGN, { id: 'p2', name: '[EXAMPLE] Wall' });
  });

  it.each([{ programId: 'p2', programName: 7 }, {}, { programId: 7 }, { programId: 'x'.repeat(21) }, { programId: null, programName: 'a' }, { programName: ['a'] }])('refuses %j', async (body) => {
    expect((await post(path, body)).status).toBe(400);
    expect(netrunningService[method]).not.toHaveBeenCalled();
  });
});

it('the free toggle route is gone', async () => {
  expect((await post('program', { programName: '[EXAMPLE] Wall' })).status).toBe(404);
});
