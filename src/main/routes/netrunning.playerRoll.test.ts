// #652: player-reported totals on the netrunning routes. A wounded check can total 0 or less and must reach the
// service as rolled; an invalid value is refused (fixed text), never silently re-rolled or read as 1 damage.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { app, netrunningService } from '../server.js';

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const CHECK = 'playerRoll must be a whole number between -40 and 60';
const DAMAGE = 'playerRoll must be a whole number between 1 and 100';
const RESULT = { success: true, log: '', iceRoll: 0, playerTotal: 0 };

let ice: ReturnType<typeof vi.spyOn>;
let ability: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  ice = vi.spyOn(netrunningService, 'resolveICEEncounter').mockResolvedValue(RESULT);
  ability = vi.spyOn(netrunningService, 'resolveInterfaceAbility').mockResolvedValue({} as never);
});
afterEach(() => { vi.restoreAllMocks(); });

const post = (path: string, body: Record<string, unknown>) => request(app).post(`/api/netrunning/${path}/${CAMPAIGN}`).send(body);

describe('netrunning playerRoll bounds (#652)', () => {
  it.each(['attack', 'defend', 'slide'])('%s: totals from -40 to 60 reach the service unchanged', async (action) => {
    for (const playerRoll of [-40, -3, 0, 60]) {
      expect((await post('ice-action', { action, playerRoll })).status).toBe(200);
      expect(ice).toHaveBeenLastCalledWith(CAMPAIGN, action, undefined, playerRoll);
    }
  });

  it('a missing key still lets the server roll', async () => {
    expect((await post('ice-action', { action: 'attack' })).status).toBe(200);
    expect(ice).toHaveBeenLastCalledWith(CAMPAIGN, 'attack', undefined, undefined);
  });

  it.each([-41, 61, 2.5, null, '7'])('a check total of %j is refused', async (playerRoll) => {
    for (const [path, extra] of [['ice-action', { action: 'slide' }], ['abilities/zap', { targetRoll: 5 }]] as const) {
      const res = await post(path, { ...extra, playerRoll });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: CHECK });
    }
    expect(ice).not.toHaveBeenCalled();
    expect(ability).not.toHaveBeenCalled();
  });

  it('damage: 45 is 45; 0, 101, 2.5 and null are refused', async () => {
    expect((await post('ice-action', { action: 'damage', playerRoll: 45 })).status).toBe(200);
    expect(ice).toHaveBeenLastCalledWith(CAMPAIGN, 'damage', undefined, 45);
    ice.mockClear();
    for (const playerRoll of [0, 101, 2.5, null]) {
      const res = await post('ice-action', { action: 'damage', playerRoll });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: DAMAGE });
    }
    expect(ice).not.toHaveBeenCalled();
  });

  it('abilities take a negative total; a bad targetRoll is refused', async () => {
    expect((await post('abilities/zap', { playerRoll: -3, targetRoll: 12 })).status).toBe(200);
    expect(ability).toHaveBeenLastCalledWith(CAMPAIGN, 'zap', -3, 12);
    const bad = await post('abilities/zap', { playerRoll: 5, targetRoll: 61 });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: 'targetRoll must be a whole number between -40 and 60' });
  });
});

describe('one Turn, one kind of Action (#562)', () => {
  it('the meat-action route answers the run', async () => {
    const meat = vi.spyOn(netrunningService, 'takeMeatAction').mockResolvedValue({ turn_action: 'meat' } as never);
    const res = await post('meat-action', {});
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ state: { turn_action: 'meat' } });
    expect(meat.mock.calls).toEqual([[CAMPAIGN]]);
    expect((await request(app).post('/api/netrunning/meat-action/nope').send({})).status).toBe(400);
  });

  it('the client-rolled initiative route is gone', async () => {
    expect((await post('initiative', { playerRoll: 5 })).status).toBe(404);
  });
});

describe('POST /jack-in (#561)', () => {
  it('a client Interface rank never reaches the service', async () => {
    const jackIn = vi.spyOn(netrunningService, 'jackIn').mockResolvedValue({} as never);
    expect((await post('jack-in', { architectureId: 'net', interfaceRank: 10 })).status).toBe(200);
    expect(jackIn.mock.calls).toEqual([[CAMPAIGN, 'net', undefined]]);
  });

  it('the old dive start route is gone', async () => {
    expect((await post('dive', { interfaceRank: 10 })).status).toBe(404);
  });
});
