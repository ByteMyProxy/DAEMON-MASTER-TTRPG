// #542: a call for Trauma Team through the real app and SQLite (Core Rulebook PDF p.224-226). Invented [EXAMPLE] data.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { randomUUID } from 'crypto';
import { app, campaignManager, db, encounterService, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { readJson, updateJson } from '../utils/json.js';
import { SYN_ECONOMY, SYN_GEAR, SYN_MEDICAL, SYN_PUMP, SYN_TANK, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { ENEMY_TURN_ERRORS } from '../../shared/combat/enemyTurn.js';
import { GRAPPLE_ERRORS } from '../../shared/combat/grapple.js';
import { STASIS_ERRORS } from '../../shared/combat/stasis.js';
import { CALL_ERRORS } from '../../shared/combat/traumaCall.js';
import { DYING_ERRORS } from '../../shared/combat/dying.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import { TOP_SPOT } from '../../shared/netrunning/defenses.js';
import type { EncounterView } from '../../shared/types/combat.js';
import type { WorldState } from '../../shared/types/session.js';

const load = (medical: readonly object[] = SYN_MEDICAL) => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), { gear: [SYN_GEAR, SYN_PUMP, SYN_TANK], 'medical-services': medical, economy: SYN_ECONOMY } as never);
  gameDataService.reloadGameData();
};
beforeAll(() => { load(); });
/** What every die shows. */
let face = 2;
beforeEach(() => { face = 2; vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(((a: Uint32Array) => a.fill(face - 1)) as never); });
afterEach(() => { vi.restoreAllMocks(); });

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const no = async (res: PromiseLike<{ status: number; body: { error?: string } }>, text: string, status = 409) => { const r = await res; expect([r.status, r.body.error]).toEqual([status, text]); };
const file = (id: string) => path.join(getDataDir(), 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
const world = (id: string) => readJson<WorldState>(file(id), {} as WorldState, getDataDir());
const CUT = { name: '[EXAMPLE] Cut', body_part: 'body', effect: '[EXAMPLE]', quick_fix: 'N/A', treatment: 'Paramedic DV16 or Surgery DV13' };
const GASH = { name: '[EXAMPLE] Gash', body_part: 'head', effect: '[EXAMPLE]', quick_fix: 'N/A', treatment: 'Surgery DV12' };

/** V acts first (REF 8), then the Friend (REF 6), then the Thug (REF 4). V is at 10 of 40 HP. */
async function scene({ tier = 'silver', rolled = true, over = {} }: { tier?: 'silver' | 'executive' | null; rolled?: boolean; over?: object } = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Help', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 }, money: 1000,
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, skills: [], death_save: 6, critical_injuries: [],
    ...(tier ? { living: { trauma_team: { tier, since: '2045-01-01', paid_through: '2045-01' } } } : {}),
  } as never);
  const character = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(character, 1000, 'test funds');
  const change = (more: object, rest: object = {}) => updateJson<WorldState>(file(id), (s) => ({ ...s, ...rest, character: { ...s.character!, ...more } as never }), {} as WorldState, getDataDir());
  await change({ hp: { current: 10, max: 40 }, ...over });
  const at = `/api/game/encounter/${id}`;
  const e = ok(await post('/api/game/encounter', { campaign_id: id }), 201).body.encounter as EncounterView;
  const add = async (name: string, more: object) => ok(await post(`${at}/combatants`, { name, skills: {}, hp_max: 20, armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } }, ...more }), 201).body.combatant.id as string;
  const ids = {
    you: e.combatants.find((c) => c.kind === 'player')!.id,
    friend: await add('[EXAMPLE] Friend', { stats: { REF: 6, DEX: 6, BODY: 5 } }),
    thug: await add('[EXAMPLE] Thug', { stats: { REF: 4, DEX: 8, BODY: 5 }, skills: { Brawling: 10 } }),
  };
  if (rolled) ok(await post(`${at}/initiative`));
  const view = async () => ok(await request(app).get(at)).body.encounter as EncounterView;
  const named = async (name: string) => (await view()).combatants.find((c) => c.name.startsWith(`[EXAMPLE] ${name}`))!;
  const next = async () => { const v = await view(); return ok(await post(`${at}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })); };
  const call = (more: object = {}) => post('/api/game/trauma-team', { campaign_id: id, ...more });
  const leave = () => post('/api/game/trauma-team/leave', { campaign_id: id });
  const money = () => inventoryService.getBalance(character);
  const active = async () => { const v = await view(); return v.combatants.find((c) => c.id === v.active_combatant_id)?.name; };
  /** Called in Round 1 with a 1: everybody has their Turn, and they are here. */
  const arrive = async () => { face = 1; ok(await call()); face = 2; while ((await view()).round === 1) await next(); };
  const hospital = (care: object) => post('/api/game/hospital', { campaign_id: id, ...care });
  const checkout = () => post('/api/game/hospital/checkout', { campaign_id: id });
  return { id, character, ids, at, view, named, next, call, leave, change, money, active, arrive, hospital, checkout, add };
}
const treat = (i: { name: string; body_part: string }) => ({ care: 'treat', injury_name: i.name, body_part: i.body_part });

describe('the call', () => {
  it('is the Action of whoever makes it; the die says how many Rounds later they come, on top of the queue', async () => {
    const s = await scene();
    face = 2;
    const { body } = ok(await s.call());
    expect(body).toMatchObject({ tier: 'silver', roll: 2, sides: 6, by: '[EXAMPLE] V', encounter: { trauma_team: { tier: 'silver', rounds_left: 2, medic: false } } });
    expect(JSON.stringify(body)).not.toContain('Team Doctor'); // who comes is seen when they are there
    await no(s.call({ combatant_id: s.ids.friend }), CALL_ERRORS.CALLED);
    await no(post('/api/game/attack', { campaign_id: s.id, encounter_id: (await s.view()).id, attacker_id: s.ids.you, target_id: s.ids.thug, attack_kind: 'brawling', in_reach: true }), NETRUN_ERRORS.MEAT_USED);
    for (let i = 0; i < 3; i++) await s.next();
    expect((await s.view())).toMatchObject({ round: 2, trauma_team: { rounds_left: 1 } });
    expect((await s.view()).combatants).toHaveLength(3);
    for (let i = 0; i < 3; i++) await s.next();
    const v = await s.view();
    expect([v.round, v.combatants.length, v.trauma_team]).toEqual([3, 6, { tier: 'silver', rounds_left: null, medic: true }]);
    expect(v.order.map((id) => v.combatants.find((c) => c.id === id)!.name)).toEqual(['[EXAMPLE] Team Doctor', '[EXAMPLE] Team Guard 1', '[EXAMPLE] Team Guard 2', '[EXAMPLE] V', '[EXAMPLE] Friend', '[EXAMPLE] Thug']);
    expect(await s.active()).toBe('[EXAMPLE] Team Doctor');
    expect(await s.named('Team Doctor')).toMatchObject({ trauma_team: 'medic', hp: { current: 17, max: 17 }, armor: { body: { current: 6, max: 6 } }, stats: { REF: 4, BODY: 3, MOVE: 3 }, skills: { Paramedic: 5, Handgun: 5 }, shield: { current: 10, max: 10 }, can_dodge: false });
    expect(await s.named('Team Guard 2')).toMatchObject({ trauma_team: 'crew', stats: { REF: 6 }, skills: { Evasion: 6 }, weapons: { ranged: { name: 'Training Sidearm' } } });
    expect((await s.named('V')).trauma_team).toBeUndefined();
  });

  it('comes in above somebody who was placed on top before, in the same Round too (#589)', async () => {
    const s = await scene();
    encounterService.startVehicle(s.id, s.ids.thug, { item: 'i', name: 'Cart', move: 9 });
    await s.arrive();
    const v = await s.view();
    expect(v.order.map((id) => v.combatants.find((c) => c.id === id)!.name)).toEqual(['[EXAMPLE] Team Doctor', '[EXAMPLE] Team Guard 1', '[EXAMPLE] Team Guard 2', '[EXAMPLE] Thug', '[EXAMPLE] V', '[EXAMPLE] Friend']);
    expect(await s.active()).toBe('[EXAMPLE] Team Doctor');
  });

  it('a stored member that cannot be used stays away, and the queue goes on', async () => {
    const s = await scene();
    const row = { name: '[EXAMPLE] Medic', stats: { REF: 5 }, skills: {}, hp_max: 9, armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } } };
    encounterService.setTraumaCall(s.id, { tier: 'silver', round: 2, team: [{ medic: true, row: { ...row, name: '\u200b' } }, { medic: true, row }, { medic: false, row: { ...row, hp_max: -1 } }] });
    for (let i = 0; i < 3; i++) await s.next();
    const v = await s.view();
    expect([v.round, v.combatants.length, await s.active(), v.trauma_team]).toEqual([2, 4, '[EXAMPLE] Medic', { tier: 'silver', rounds_left: null, medic: true }]);
  });

  it('waits for a Round with room when the tracker is full', async () => {
    const s = await scene();
    const extra: string[] = [];
    for (let i = 0; i < 27; i++) extra.push(await s.add(`[EXAMPLE] Crowd ${i}`, { stats: {} }));
    face = 1;
    ok(await s.call());
    face = 2;
    const wrap = async () => { const { round } = await s.view(); while ((await s.view()).round === round) await s.next(); };
    await wrap();
    expect(await s.view()).toMatchObject({ round: 2, trauma_team: { rounds_left: 1, medic: false } });
    await no(s.leave(), CALL_ERRORS.NOT_HERE);
    ok(await request(app).delete(`${s.at}/combatants/${extra[0]}`), 204);
    await wrap();
    expect([(await s.view()).trauma_team, await s.active()]).toEqual([{ tier: 'silver', rounds_left: null, medic: true }, '[EXAMPLE] Team Doctor']);
  });

  it('refuses before the Action and the die', async () => {
    const s = await scene({ rolled: false });
    await no(s.call(), CALL_ERRORS.NO_ROUNDS);
    ok(await post(`${s.at}/initiative`));
    await s.change({ hp: { current: 40, max: 40 } });
    await no(s.call(), CALL_ERRORS.NOT_HURT);
    await s.change({ hp: { current: 0, max: 40 } });
    await no(s.call({ x: 1 }), CALL_ERRORS.INVALID, 400);
    await s.change({ hp: { current: 10, max: 40 } });
    load(SYN_MEDICAL.filter((r) => r.kind !== 'team-call'));
    await no(s.call(), CALL_ERRORS.NO_DATA);
    load();
    await s.change({ dead: { at: new Date().toISOString(), cause: 'death_save' } });
    expect((await s.call({ combatant_id: s.ids.friend })).status).toBe(409);
    await s.change({ dead: undefined });
    encounterService.setUnconscious(s.id, s.ids.you, true);
    await no(s.call(), GRAPPLE_ERRORS.UNCONSCIOUS);
    expect((await s.named('V')).turn_action).toBeNull();
    // Somebody else in the fight can do it for them, with their own Action; a treated injury is none
    expect(ok(await s.call({ combatant_id: s.ids.friend })).body.by).toBe('[EXAMPLE] Friend');
    expect((await s.named('Friend')).turn_action).not.toBeNull();

    const none = await scene({ tier: null });
    await no(none.call(), CALL_ERRORS.NOT_COVERED);
    const hurt = await scene({ over: { hp: { current: 40, max: 40 }, critical_injuries: [{ ...CUT, treated: true }] } });
    await no(hurt.call(), CALL_ERRORS.NOT_HURT);
    await hurt.change({ critical_injuries: [CUT] });
    ok(await hurt.call());
  });

  it('waits while an attack waits for a reaction, and so does the way out', async () => {
    const s = await scene();
    encounterService.setEnemyTurn(s.id, { id: 'turn', by: s.ids.thug, round: 1, step: 'reaction', intent: { act: 'attack', kind: 'brawling', target: s.ids.you, line: 'x' }, shot: 1, shots: [] } as never);
    db.getDatabase().prepare('UPDATE encounters SET active_combatant_id = ? WHERE campaign_id = ?').run(s.ids.thug, s.id);
    await no(s.call({ combatant_id: s.ids.friend }), ENEMY_TURN_ERRORS.OPEN);
    await no(s.leave(), ENEMY_TURN_ERRORS.OPEN);
  });

  it('they come although the Turn moved on because somebody went down, and a Defense on top keeps its Turn', async () => {
    const s = await scene();
    face = 1;
    ok(await s.call());
    const turret = await s.add('[EXAMPLE] Turret', { stats: {} });
    while ((await s.active()) !== '[EXAMPLE] Thug') await s.next();
    encounterService.setDefenseSpot(s.id, turret, TOP_SPOT); // no Defense of an Architecture: each write of the app takes the spot away
    encounterService.patch(s.id, s.ids.thug, { defeated: true });
    const v = await s.view();
    expect([v.round, await s.active(), v.combatants.filter((c) => c.trauma_team).length]).toEqual([2, '[EXAMPLE] Turret', 3]);
    encounterService.nextTurn(s.id, { activeId: v.active_combatant_id, version: v.turn_version });
    expect(await s.active()).toBe('[EXAMPLE] Team Doctor');
  });

  it('as many as the tracker has room for, medics first', async () => {
    const s = await scene();
    for (let i = 0; i < 26; i++) await s.add(`[EXAMPLE] Extra ${i}`, {});
    await s.arrive();
    expect((await s.view()).combatants.filter((c) => c.trauma_team).map((c) => c.name)).toEqual(['[EXAMPLE] Team Doctor']);
    expect((await s.view()).combatants).toHaveLength(30);
  });

  it('the last Turn can be taken back across the call, and the same die comes again', async () => {
    const s = await scene();
    face = 3;
    ok(await s.call());
    let v = await s.view();
    ok(await post(`${s.at}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
    v = await s.view();
    expect(v.trauma_team).toBeNull();
    face = 6;
    expect(ok(await s.call()).body.roll).toBe(3);
  });

  it('another character is not who they came for', async () => {
    const s = await scene();
    ok(await s.call());
    await campaignManager.unassignCharacter(s.id);
    expect(encounterService.getActive(s.id)?.trauma_team).toBeNull();
  });
});

describe('with them', () => {
  it('an encounter with a bounty is not left behind: it can still be paid (#639)', async () => {
    const s = await scene();
    await s.arrive();
    const doctor = await s.named('Team Doctor');
    face = 9;
    ok(await post('/api/game/stabilize', { campaign_id: s.id, combatant_id: doctor.id, skill: 'Paramedic' }));
    await s.change({}, { street_encounter: { id: '0a1b2c3d', at: 'now', table: 'evening', rolls: [{ tens: 0, ones: 7, total: 7 }], from: 1, to: 9, title: '[EXAMPLE] Pier', text: '[EXAMPLE] There is a bounty.', row_key: '00000000', on_board: true } });
    ok(await s.leave());
    expect((await world(s.id)).street_encounter).toMatchObject({ id: '0a1b2c3d', fight_over: true });
  });
  it('a medic gives first aid with their Combat Number, and the team leaves with a stabilized client: the fight is over, the hospital covered', async () => {
    const s = await scene();
    await no(s.leave(), CALL_ERRORS.NOT_HERE);
    await s.arrive();
    await no(s.leave(), CALL_ERRORS.NOT_READY);
    const doctor = await s.named('Team Doctor');
    face = 9;
    expect(ok(await post('/api/game/stabilize', { campaign_id: s.id, combatant_id: doctor.id, skill: 'Paramedic' })).body).toMatchObject({ success: true, roll: 18 }); // 9 + 9
    await s.change({}, { street_encounter: { id: '0a1b2c3d', at: 'now', table: 'evening', rolls: [{ tens: 0, ones: 7, total: 7 }], from: 1, to: 9, title: '[EXAMPLE] Pier', text: '[EXAMPLE] A pier.', row_key: '00000000', on_board: true } }); // #638: the people of an encounter are left behind too
    const { event } = ok(await s.leave()).body;
    expect(await world(s.id)).not.toHaveProperty('street_encounter');
    expect(event).toMatchObject({ kind: 'rescued', name: 'Silver' });
    const w = await world(s.id);
    expect([w.hospital, w.character!.stabilized, (w.character as { living: { events: object[] } }).living.events]).toEqual([
      { dv: 0, treated: ['Trauma Team (Silver)'], nights: 0, covered: 'silver' }, true, [event],
    ]);
    expect(await s.view()).toBeNull();
    await no(s.leave(), CALL_ERRORS.NOT_HERE);
  });

  it('their Cryopump takes the client in without a roll; the hospital wakes them up', async () => {
    const s = await scene({ tier: 'executive' });
    await s.arrive();
    await s.change({ hp: { current: 0, max: 40 } });
    const doctor = await s.named('Team Doctor');
    await no(post('/api/game/stasis', { campaign_id: s.id, combatant_id: doctor.id, patient_id: s.ids.you, gear: 'tank' }), STASIS_ERRORS.TEAM);
    const own = randomUUID();
    db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped)
      VALUES (?, ?, ?, ?, 'gear', ?, 1, 0, 'now', 0)`).run(own, s.character, `gear:${SYN_PUMP.name.toLowerCase()}`, SYN_PUMP.name, JSON.stringify(SYN_PUMP));
    await no(post('/api/game/stasis', { campaign_id: s.id, combatant_id: doctor.id, patient_id: s.ids.you, item_id: own }), STASIS_ERRORS.TEAM); // nor what belongs to the client
    await no(post('/api/game/stasis', { campaign_id: s.id, combatant_id: (await s.named('Team Guard 1')).id, patient_id: s.ids.you, gear: 'pump' }), STASIS_ERRORS.MEDTECH);
    ok(await post('/api/game/stasis', { campaign_id: s.id, combatant_id: doctor.id, patient_id: s.ids.you, gear: 'pump' }));
    ok(await s.leave());
    const c = (await world(s.id)).character!;
    expect([c.stasis, c.stabilized, c.hp!.current, c.unconscious]).toEqual([undefined, true, 1, undefined]);
  });

  it('nobody is out in the weather any more: the hours after it hurt nobody and keep the coverage (#538)', async () => {
    const s = await scene({ over: { stabilized: true, exposed: { count: 1, sides: 6, hours: 16 } } });
    await s.arrive();
    ok(await s.leave());
    const { hp } = (await world(s.id)).character!;
    ok(await post('/api/game/pass-time', { campaign_id: s.id, hours: 8 }));
    const w = await world(s.id);
    expect([w.character!.exposed, w.character!.hp, w.character!.stabilized, w.hospital!.covered]).toEqual([undefined, hp, true, 'silver']);
  });

  it('needs a medic on their feet, and a client nobody holds, who is not dead', async () => {
    const s = await scene({ over: { stabilized: true } });
    await s.arrive();
    const doctor = await s.named('Team Doctor');
    ok(await request(app).patch(`${s.at}/combatants/${doctor.id}`).send({ hp_current: 0 }));
    await no(s.leave(), CALL_ERRORS.NO_MEDIC);
    ok(await request(app).patch(`${s.at}/combatants/${doctor.id}`).send({ hp_current: 5 }));
    encounterService.startGrapple(s.id, s.ids.thug, s.ids.you);
    await no(s.leave(), CALL_ERRORS.HELD);
    encounterService.endGrapple(s.id, s.ids.thug);
    await s.change({}, { netrun_state: undefined });
    await s.change({ dead: { at: new Date().toISOString(), cause: 'death_save' } });
    await no(s.leave(), DYING_ERRORS.DEAD);
    await s.change({ dead: undefined });
    ok(await s.leave());
  });
});

describe('the bill', () => {
  const rescued = async (tier: 'silver' | 'executive', rest: object = {}) => {
    const s = await scene({ tier, over: { stabilized: true, critical_injuries: [CUT, GASH] } });
    if (Object.keys(rest).length > 0) await s.change({}, rest);
    await s.arrive();
    ok(await s.leave());
    return s;
  };

  it('Silver: another way than Surgery costs nothing, Surgery what the hospital takes for its DV, and the nights', async () => {
    const s = await rescued('silver');
    expect(ok(await s.hospital(treat(CUT))).body.dv).toBe(16); // Paramedic, although Surgery would be easier
    expect((await world(s.id)).hospital).toMatchObject({ dv: 0, covered: 'silver' });
    expect(ok(await s.hospital(treat(GASH))).body.dv).toBe(12);
    ok(await post('/api/game/rest', { campaign_id: s.id, in_hospital: true }));
    const before = s.money();
    const { body } = ok(await s.checkout());
    expect([body.bill, before - s.money()]).toEqual([{ eb: 150, treatment: 60, bed: 90 }, 150]);
    expect(body.event.name).toBe('DV12 treatment, 1 night in bed');
    expect((await world(s.id)).hospital).toBeUndefined();
  });

  it('Executive: every treatment is paid', async () => {
    const s = await rescued('executive');
    for (const i of [CUT, GASH]) ok(await s.hospital(treat(i)));
    const before = s.money();
    const { body } = ok(await s.checkout());
    expect([body.bill, before - s.money(), body.event.name]).toEqual([{ eb: 0, treatment: 0, bed: 0 }, 0, 'treatment by Trauma Team']);
  });

  it('an older visit stays to be paid, and a new fight ends the coverage of this one', async () => {
    const s = await rescued('executive', { hospital: { dv: 16, treated: ['[EXAMPLE] Older'], nights: 2 } });
    expect((await world(s.id)).hospital).toEqual({ dv: 16, treated: ['[EXAMPLE] Older', 'Trauma Team (Executive)'], nights: 2, covered: 'executive' });
    ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
    expect((await world(s.id)).hospital).toEqual({ dv: 16, treated: ['[EXAMPLE] Older', 'Trauma Team (Executive)'], nights: 2 });
  });

  it('what hurts them afterwards, outside a fight too, is no part of the rescue', async () => {
    const s = await rescued('executive');
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 0 }));
    expect((await world(s.id)).hospital).toHaveProperty('covered');
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 3 }));
    expect((await world(s.id)).hospital).not.toHaveProperty('covered');
  });
});
