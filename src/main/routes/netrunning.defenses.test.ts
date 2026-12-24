// #581: the routes of the Defenses an Architecture runs. Invented [EXAMPLE] data.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { app, netrunningService } from '../server.js';
import { DEFENSE_ORDER_ERROR } from '../services/netrunning/NetrunningService.js';
import { ConflictError } from '../../shared/errors.js';
import { DEFENSE_ERRORS } from '../../shared/netrunning/defenses.js';

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const post = (path: string, body: object) => request(app).post(`/api/netrunning/${path}/${CAMPAIGN}`).send(body);

beforeEach(() => {
  vi.spyOn(netrunningService, 'setDefense').mockResolvedValue({ architecture: 'lab', defenses: [] });
  vi.spyOn(netrunningService, 'defenseAction').mockResolvedValue({ state: null, defenses: [] });
  vi.spyOn(netrunningService, 'getDefenses').mockResolvedValue([]);
  vi.spyOn(netrunningService, 'operateNode').mockResolvedValue({ active: true } as never);
});
afterEach(() => { vi.restoreAllMocks(); });

it('GET /defenses is the view of the player', async () => {
  const res = await request(app).get(`/api/netrunning/defenses/${CAMPAIGN}`);
  expect([res.status, res.body]).toEqual([200, { defenses: [] }]);
  expect(netrunningService.getDefenses).toHaveBeenCalledWith(CAMPAIGN); // not the GM's
  expect((await request(app).get('/api/netrunning/defenses/x')).status).toBe(400);
});

describe('POST /defense', () => {
  it('passes the known fields on', async () => {
    const body = { architecture: 'lab', defense: 'def-1-0', triggered: true, off: false, combatant: '[EXAMPLE] Turret' };
    const res = await post('defense', { ...body, destroyed: true, countered: true });
    expect([res.status, res.body]).toEqual([200, { architecture: 'lab', defenses: [] }]);
    expect(netrunningService.setDefense).toHaveBeenCalledWith(CAMPAIGN, body);
  });
  it.each([
    {}, { defense: 7 }, { defense: 'x'.repeat(101) }, { defense: 'a', architecture: 7 }, { defense: 'a', combatant: ['x'] },
    { defense: 'a', triggered: 'true' }, { defense: 'a', triggered: null }, { defense: 'a', off: 1 },
  ])('refuses %j', async (body) => {
    expect((await post('defense', body)).status).toBe(400);
    expect(netrunningService.setDefense).not.toHaveBeenCalled();
  });
});

describe('POST /defense-action', () => {
  it.each(['counter', 'on', 'off', 'use'])('takes %s', async (action) => {
    expect((await post('defense-action', { architecture: 'lab', defense: 'def-1-0', action, roll: 30 })).status).toBe(200);
    expect(netrunningService.defenseAction).toHaveBeenCalledWith(CAMPAIGN, 'lab', 'def-1-0', action);
  });
  it.each([
    {}, { defense: 'def-1-0', action: 'use' }, { architecture: 'lab', defense: '[EXAMPLE] Turret', action: 'use' },
    { architecture: 'lab', defense: 'def-1-0\n', action: 'use' }, { architecture: 'lab', defense: 'def-1-0', action: 'attack' }, { architecture: 'lab', defense: 'def-1-0' },
  ])('refuses %j', async (body) => {
    expect((await post('defense-action', body)).status).toBe(400);
    expect(netrunningService.defenseAction).not.toHaveBeenCalled();
  });
  it('says why it is refused', async () => {
    vi.mocked(netrunningService.defenseAction).mockRejectedValue(new ConflictError(DEFENSE_ERRORS.HELD));
    const res = await post('defense-action', { architecture: 'lab', defense: 'def-1-0', action: 'counter' });
    expect([res.status, JSON.stringify(res.body)]).toEqual([409, expect.stringContaining(DEFENSE_ERRORS.HELD)]);
  });
});

it('POST /operate-node takes an order for a Defense', async () => {
  expect((await post('operate-node', { level: '2', device: 'def-1-0', order: 'off' })).status).toBe(200);
  expect(netrunningService.operateNode).toHaveBeenCalledWith(CAMPAIGN, '2', 'def-1-0', 'off');
  for (const order of ['shoot', null, 1]) {
    const res = await post('operate-node', { level: '2', device: 'def-1-0', order });
    expect([res.status, JSON.stringify(res.body)]).toEqual([400, expect.stringContaining(DEFENSE_ORDER_ERROR)]);
  }
  expect(netrunningService.operateNode).toHaveBeenCalledTimes(1);
});
