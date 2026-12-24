// #652: player-reported totals on the netrunning routes. A wounded check can total 0 or less and must reach the
// service as rolled; an invalid value is refused (fixed text), never silently re-rolled or read as 1 damage.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { app, netrunningService } from '../server.js';

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const CHECK = 'playerRoll must be a whole number between -40 and 60';
const RESULT = { success: true, log: '', iceRoll: 0, playerTotal: 0 };
const RUN = { active: true } as never;

let slide: ReturnType<typeof vi.spyOn>;
let attack: ReturnType<typeof vi.spyOn>;
let ability: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  slide = vi.spyOn(netrunningService, 'slidePastICE').mockResolvedValue({ ...RESULT, netrun: RUN });
  attack = vi.spyOn(netrunningService, 'attackICE').mockResolvedValue({ ...RESULT, roll: {} as never, netrun: RUN });
  ability = vi.spyOn(netrunningService, 'resolveInterfaceAbility').mockResolvedValue({} as never);
});
afterEach(() => { vi.restoreAllMocks(); });

const post = (path: string, body: Record<string, unknown>) => request(app).post(`/api/netrunning/${path}/${CAMPAIGN}`).send(body);

describe('netrunning playerRoll bounds (#652)', () => {
  it('#572: a Slide names its target and its floor; a client total or a bad floor is refused', async () => {
    const res = await post('ice-action', { action: 'slide', iceId: 'ice-0-1', floor: 2 });
    expect(res.body).toEqual({ result: RESULT, netrun_state: RUN });
    expect(slide).toHaveBeenLastCalledWith(CAMPAIGN, { iceId: 'ice-0-1', floor: 2 });
    expect((await post('ice-action', { action: 'slide' })).status).toBe(200);
    expect(slide).toHaveBeenLastCalledWith(CAMPAIGN, { iceId: undefined, floor: undefined });
    slide.mockClear();
    for (const extra of [{ playerRoll: 9 }, { playerRoll: null }, { floor: -1 }, { floor: 1.5 }, { floor: '1' }, { floor: null }, { iceId: 'x' }]) {
      expect((await post('ice-action', { action: 'slide', ...extra })).status).toBe(400);
    }
    expect(slide).not.toHaveBeenCalled();
  });

  it('#572: a Scanner check is rolled here: a total or a DV in the body is refused', async () => {
    const answer = { roll: { total: 9 }, rank: 4, architectures: [{ name: 'net' }] };
    const scan = vi.spyOn(netrunningService, 'scan').mockResolvedValue(answer as never);
    expect((await post('abilities/scanner', {})).body).toEqual(answer);
    for (const body of [{ playerRoll: 60 }, { targetRoll: 1 }]) expect((await post('abilities/scanner', body)).status).toBe(400);
    expect(scan.mock.calls).toEqual([[CAMPAIGN]]);
    expect((await request(app).post('/api/netrunning/abilities/scanner/nope').send({})).status).toBe(400);
    expect(ability).not.toHaveBeenCalled();
  });

  it('#573: Backdoor is rolled here: a total or a DV in the body is refused', async () => {
    const backdoor = vi.spyOn(netrunningService, 'backdoor').mockResolvedValue({ success: true, log: 'x', roll: { total: 9 }, netrun: RUN } as never);
    expect((await post('abilities/backdoor', {})).body).toEqual({ result: { success: true, log: 'x', roll: { total: 9 } }, netrun_state: RUN });
    for (const body of [{ playerRoll: 60 }, { targetRoll: 1 }, { playerRoll: null }]) expect((await post('abilities/backdoor', body)).status).toBe(400);
    expect(backdoor.mock.calls).toEqual([[CAMPAIGN]]);
    expect((await request(app).post('/api/netrunning/abilities/backdoor/nope').send({})).status).toBe(400);
    expect(ability).not.toHaveBeenCalled();
  });

  it('#573: a known Password names its floor and, outside a run, its Architecture', async () => {
    const known = vi.spyOn(netrunningService, 'passwordKnown').mockResolvedValue({ architecture: 'net', state: null });
    expect((await post('password-known', { level: '2', architecture: 'net' })).body).toEqual({ architecture: 'net', netrun_state: null });
    expect((await post('password-known', { level: '2' })).status).toBe(200);
    expect(known.mock.calls).toEqual([[CAMPAIGN, '2', 'net'], [CAMPAIGN, '2', undefined]]);
    known.mockClear();
    for (const body of [{}, { level: 2 }, { level: 'x'.repeat(11) }, { level: '2', architecture: 7 }, { level: '2', architecture: 'x'.repeat(101) }]) {
      expect((await post('password-known', body)).status).toBe(400);
    }
    expect(known).not.toHaveBeenCalled();
  });

  it('#573: generating and importing take a rating word, nothing else', async () => {
    const generate = vi.spyOn(netrunningService, 'generateArchitecture').mockResolvedValue([]);
    const importing = vi.spyOn(netrunningService, 'importArchitecture').mockResolvedValue();
    const floors = [{ type: 'file' }];
    expect((await post('generate', { difficulty: 'uncommon' })).status).toBe(200);
    expect((await post('import', { name: 'net', floors, difficulty: 'basic' })).status).toBeLessThan(300);
    expect([generate.mock.calls[0][1], importing.mock.calls[0][4]]).toEqual(['uncommon', 'basic']);
    generate.mockClear();
    importing.mockClear();
    for (const difficulty of [5, 'hard', '__proto__', null]) {
      expect((await post('generate', { difficulty })).status).toBe(400);
      expect((await post('import', { name: 'net', floors, difficulty })).status).toBe(400);
    }
    expect((await post('generate', {})).status).toBe(400);
    expect(generate).not.toHaveBeenCalled();
    expect(importing).not.toHaveBeenCalled();
  });

  it.each([-41, 61, 2.5, null, '7'])('a check total of %j is refused', async (playerRoll) => {
    for (const [path, extra] of [['abilities/cloak', { targetRoll: 5 }]] as const) {
      const res = await post(path, { ...extra, playerRoll });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: CHECK });
    }
    expect(slide).not.toHaveBeenCalled();
    expect(ability).not.toHaveBeenCalled();
  });

  it('#565: an attack or Zap names its program and target; a client total, Defend and damage are refused', async () => {
    expect((await post('ice-action', { action: 'attack', programId: 'p2', iceId: 'ice-0-1' })).status).toBe(200);
    expect(attack).toHaveBeenLastCalledWith(CAMPAIGN, { id: 'p2', name: undefined }, 'ice-0-1');
    expect((await post('ice-action', { action: 'attack', programName: '[EXAMPLE] Sword' })).status).toBe(200);
    expect(attack).toHaveBeenLastCalledWith(CAMPAIGN, { id: undefined, name: '[EXAMPLE] Sword' }, undefined);
    expect((await post('ice-action', { action: 'zap' })).body).toEqual({ result: { ...RESULT, roll: {} }, netrun_state: RUN });
    expect(attack).toHaveBeenLastCalledWith(CAMPAIGN, 'zap', undefined);
    attack.mockClear();
    for (const body of [
      { action: 'attack' }, { action: 'attack', programId: 7 }, { action: 'zap', playerRoll: 60 }, { action: 'zap', iceId: 'x' },
      { action: 'attack', programId: 'p1', playerRoll: 60 }, { action: 'defend', playerRoll: 60 }, { action: 'damage', playerRoll: 45 }, {},
    ]) expect((await post('ice-action', body)).status).toBe(400);
    expect((await post('abilities/zap', { playerRoll: 60, targetRoll: 1 })).status).toBe(400);
    expect(attack).not.toHaveBeenCalled();
    expect(slide).not.toHaveBeenCalled();
    expect(ability).not.toHaveBeenCalled();
  });

  it('abilities take a negative total; a bad targetRoll is refused', async () => {
    expect((await post('abilities/cloak', { playerRoll: -3, targetRoll: 12 })).status).toBe(200);
    expect(ability).toHaveBeenLastCalledWith(CAMPAIGN, 'cloak', -3, 12);
    const bad = await post('abilities/cloak', { playerRoll: 5, targetRoll: 61 });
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
