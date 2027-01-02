// #652: player-reported totals on the netrunning routes. A wounded check can total 0 or less and must reach the
// service as rolled; an invalid value is refused (fixed text), never silently re-rolled or read as 1 damage.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { app, netrunningService } from '../server.js';
import { FLOOR_ABILITIES } from '../../shared/netrunning/abilities.js';

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const CHECK = 'playerRoll must be a whole number between -134 and 171';
const RESULT = { success: true, log: '', iceRoll: 0, playerTotal: 0 };
const RUN = { active: true } as never;

let slide: ReturnType<typeof vi.spyOn>;
let attack: ReturnType<typeof vi.spyOn>;
let ability: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  slide = vi.spyOn(netrunningService, 'slidePastICE').mockResolvedValue({ ...RESULT, netrun: RUN });
  attack = vi.spyOn(netrunningService, 'attackICE').mockResolvedValue({ ...RESULT, roll: {} as never, netrun: RUN });
  ability = vi.spyOn(netrunningService, 'resolveInterfaceCheck').mockResolvedValue({} as never);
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

  it('#573, #574: the Interface Abilities are rolled here: a total or a DV in the body is refused', async () => {
    const use = vi.spyOn(netrunningService, 'useAbility').mockResolvedValue({ success: true, log: 'x', roll: { total: 9 }, netrun: RUN } as never);
    for (const name of FLOOR_ABILITIES) {
      expect((await post(`abilities/${name}`, {})).body).toEqual({ result: { success: true, log: 'x', roll: { total: 9 } }, netrun_state: RUN });
      expect(use).toHaveBeenLastCalledWith(CAMPAIGN, name);
      for (const body of [{ playerRoll: 60 }, { targetRoll: 1 }, { playerRoll: null }]) {
        const res = await post(`abilities/${name}`, body);
        expect([res.status, res.body]).toEqual([400, { error: 'The server rolls this check' }]);
      }
    }
    expect(use).toHaveBeenCalledTimes(FLOOR_ABILITIES.length);
    expect((await request(app).post('/api/netrunning/abilities/backdoor/nope').send({})).status).toBe(400);
    for (const name of ['zap', 'virus', 'constructor']) expect((await post(`abilities/${name}`, {})).status).toBe(400);
    expect(ability).not.toHaveBeenCalled();
  });

  it('#574: a Virus: a malformed price, amount or id is refused before the service', async () => {
    const offerVirus = vi.spyOn(netrunningService, 'offerVirus').mockResolvedValue(RUN);
    const workOnVirus = vi.spyOn(netrunningService, 'workOnVirus').mockResolvedValue({ log: 'x', netrun: RUN });
    const removeVirus = vi.spyOn(netrunningService, 'removeVirus').mockResolvedValue({ architecture: 'net', state: null });
    const good = { changes: [{ text: '[EXAMPLE] cameras loop', off: ['2'] }], dv: 9, net_actions: 4 };
    expect((await post('virus/offer', { ...good, extra: 1 })).body).toEqual({ netrun_state: RUN });
    expect(offerVirus.mock.calls).toEqual([[CAMPAIGN, { changes: good.changes, dv: 9, cost: 4 }]]);
    for (const bad of [{ dv: 0 }, { dv: 31 }, { net_actions: 21 }, { net_actions: 1.5 }, { changes: [] }, { changes: 'x' }, { changes: Array(3).fill(good.changes[0]) }]) {
      expect((await post('virus/offer', { ...good, ...bad })).body).toEqual({ error: 'Invalid Virus' });
    }
    expect((await post('virus/work', {})).body).toEqual({ result: { log: 'x' }, netrun_state: RUN });
    await post('virus/work', { net_actions: 2 });
    for (const bad of [{ net_actions: 0 }, { net_actions: '2' }, { net_actions: null }, { playerRoll: 9 }]) expect((await post('virus/work', bad)).status).toBe(400);
    expect(workOnVirus.mock.calls).toEqual([[CAMPAIGN, undefined], [CAMPAIGN, 2]]);
    expect((await post('virus/remove', { id: 'v1', architecture: 'net' })).body).toEqual({ architecture: 'net', netrun_state: null });
    for (const bad of [{}, { id: 5 }, { id: 'x'.repeat(61) }, { id: 'v1', architecture: 5 }]) expect((await post('virus/remove', bad)).status).toBe(400);
    expect(removeVirus).toHaveBeenCalledTimes(1);
  });

  it('#574: a Control Node is operated by its floor, with or without a named device', async () => {
    const operate = vi.spyOn(netrunningService, 'operateNode').mockResolvedValue(RUN);
    expect((await post('operate-node', { level: '3', device: '[EXAMPLE] Turret' })).body).toEqual({ netrun_state: RUN });
    await post('operate-node', { level: '3' });
    for (const bad of [{}, { level: 3 }, { level: '3', device: 4 }]) expect((await post('operate-node', bad)).status).toBe(400);
    expect(operate.mock.calls).toEqual([[CAMPAIGN, '3', '[EXAMPLE] Turret', undefined], [CAMPAIGN, '3', undefined, undefined]]);
  });

  it('#574: the GM cannot write what the server logs itself', async () => {
    const add = vi.spyOn(netrunningService, 'addDiveLogEntry').mockResolvedValue({ current_dive_log: [] } as never);
    const log = (type: string) => request(app).post(`/api/netrunning/${CAMPAIGN}/dive-log`).send({ type, floor: '1', turn: 1, detail: 'x', success: true, dv: 30 });
    for (const type of ['cloak_roll', 'virus_planted', 'eye_dee_used', 'pathfinder_used', 'control_triggered', 'backdoor_created']) expect((await log(type)).status).toBe(400);
    expect((await log('file_copy')).status).toBe(200);
    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0][1]).not.toHaveProperty('dv');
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

  it.each([-135, 172, 2.5, null, '7'])('a check total of %j is refused', async (playerRoll) => {
    for (const [path, extra] of [['abilities/interface_check', { targetRoll: 5 }]] as const) {
      const res = await post(path, { ...extra, playerRoll });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: CHECK });
    }
    expect(slide).not.toHaveBeenCalled();
    expect(ability).not.toHaveBeenCalled();
  });

  it('#565: an attack or Zap names its program and target; a client total, Defend and damage are refused', async () => {
    expect((await post('ice-action', { action: 'attack', programId: 'p2', iceId: 'demon-3' })).status).toBe(200); // a Demon (#576)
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

  it('an Interface Check of the GM takes a negative total; a bad targetRoll is refused', async () => {
    expect((await post('abilities/interface_check', { playerRoll: -3, targetRoll: 12 })).status).toBe(200);
    expect(ability).toHaveBeenLastCalledWith(CAMPAIGN, -3, 12);
    expect((await post('abilities/interface_check', { playerRoll: -45, targetRoll: 12 })).status).toBe(200); // wounds and injuries of a Netrunner
    const bad = await post('abilities/interface_check', { playerRoll: 5, targetRoll: 172 });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: 'targetRoll must be a whole number between -134 and 171' });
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
