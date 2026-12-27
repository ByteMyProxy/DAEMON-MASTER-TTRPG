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
    const body = { architecture: 'lab', defense: 'def-1-0', triggered: true, off: false, combatant: '[EXAMPLE] Turret', target: 'V', dv: 13, weapon: '[EXAMPLE] Gun', dodge: false, targets: ['V', 'Guard'], perceived: true, spikes: false, off_it: ['Guard'] };
    const res = await post('defense', { ...body, destroyed: true, countered: true });
    expect([res.status, res.body]).toEqual([200, { architecture: 'lab', defenses: [] }]);
    expect(netrunningService.setDefense).toHaveBeenCalledWith(CAMPAIGN, body);
  });
  it('#773: an entry of targets can say what somebody does about it, and nothing else', async () => {
    const targets = ['V', { name: 'Guard', dodge: true }, { name: 'Cop', cover_hp: 30 }, { name: 'Medic', interpose: true, dodge: false }];
    expect((await post('defense', { defense: 'a', targets: [...targets.slice(0, 3), { ...(targets[3] as object), damage: 9, cover_hp: null }] })).status).toBe(200);
    expect(netrunningService.setDefense).toHaveBeenCalledWith(CAMPAIGN, expect.objectContaining({ targets }));
  });
  it.each([
    {}, { defense: 7 }, { defense: 'x'.repeat(101) }, { defense: 'a', architecture: 7 }, { defense: 'a', combatant: ['x'] },
    { defense: 'a', triggered: 'true' }, { defense: 'a', triggered: null }, { defense: 'a', off: 1 }, { defense: 'a', dodge: 1 },
    { defense: 'a', dv: 0 }, { defense: 'a', dv: 31 }, { defense: 'a', dv: '13' }, { defense: 'a', target: 7 }, { defense: 'a', weapon: 'x'.repeat(101) },
    { defense: 'a', targets: [] }, { defense: 'a', targets: 'V' }, { defense: 'a', targets: [7] }, { defense: 'a', targets: ['x'.repeat(101)] }, { defense: 'a', targets: Array(31).fill('V') },
    ...[{}, { name: 7 }, { name: '' }, null, { name: 'V', dodge: 1 }, { name: 'V', interpose: 'yes' }, { name: 'V', cover_hp: 0 }, { name: 'V', cover_hp: 1001 }, { name: 'V', cover_hp: 1.5 }].map((t) => ({ defense: 'a', targets: ['V', t] })),
    { defense: 'a', perceived: 1 }, { defense: 'a', spikes: 'yes' }, { defense: 'a', off_it: [] }, { defense: 'a', off_it: 'V' }, { defense: 'a', off_it: Array(31).fill('V') },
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

describe('POST /api/game/defense-attack', () => {
  const ROW = '22222222-2222-4222-8222-222222222222';
  const TARGET = '33333333-3333-4333-8333-333333333333';
  const attack = { campaign_id: CAMPAIGN, combatant_id: ROW, target_id: TARGET, weapon: '[EXAMPLE] Gun', dv: 13 };
  const send = (body: object) => request(app).post('/api/game/defense-attack').send(body);
  beforeEach(() => { vi.spyOn(netrunningService, 'defenseAttack').mockResolvedValue({ result: {} as never, state: null, defenses: [] }); });

  it('passes the checked fields on, never a roll or a number of the drone', async () => {
    const res = await send({ ...attack, modifiers: [{ source: 'manual', label: 'Smoke', value: -4 }], stat: 30, roll: 10 });
    expect(res.status).toBe(200);
    expect(netrunningService.defenseAttack).toHaveBeenCalledWith(CAMPAIGN, {
      combatantId: ROW, targetId: TARGET, weapon: '[EXAMPLE] Gun', dv: 13, dodge: false, location: 'body', modifiers: [{ source: 'manual', label: 'Smoke', value: -4 }],
    });
  });
  it.each([
    { campaign_id: 'x' }, { combatant_id: 'x' }, { target_id: undefined }, { weapon: '' }, { weapon: 7 }, { dv: 31 }, { dv: 1.5 }, { dodge: 'yes' }, { location: 'leg' }, { targets: [] },
    { modifiers: [{ source: 'gm', label: 'x', value: 1 }] }, { modifiers: [{ source: 'manual', label: 'x', value: 11 }] },
  ])('refuses %j', async (over) => {
    expect((await send({ ...attack, ...over })).status).toBe(400);
    expect(netrunningService.defenseAttack).not.toHaveBeenCalled();
  });
});
