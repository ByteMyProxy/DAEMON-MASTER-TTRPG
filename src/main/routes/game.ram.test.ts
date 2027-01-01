// #591: ramming, and a vehicle out of control, through the real app and SQLite (Core Rulebook PDF p.193, FAQ p.5). Invented [EXAMPLE] data.
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import path from 'path';
import { randomUUID } from 'crypto';
import { app, campaignManager, combatService, db, encounterService, gameDataService, inventoryService, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { readJson } from '../utils/json.js';
import { SYNTHETIC_CORE, SYN_HAZARDS, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { AMBUSH_ERRORS } from '../../shared/combat/ambush.js';
import { RAM_ERRORS as R, ramText, readRamRequest } from '../../shared/combat/ramming.js';
import { VEHICLE_TARGET_ERRORS as V, readVehicleMark } from '../../shared/combat/vehicleTarget.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';
import { DYING_ERRORS } from '../../shared/combat/dying.js';
import { readConditions } from '../../shared/combat/grapple.js';
import type { CombatantView, EncounterView, RamResult } from '../../shared/types/combat.js';
import type { WorldState } from '../../shared/types/session.js';

const row = (name: string, more: object) => ({ name, cost: 90, availability: 'everyday', description: '[EXAMPLE]', ...more });
const catalog = (more: object = {}) => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), { vehicles: [row('Scrap Bike', { category: 'Motorcycle', sdp: 40, combat_move: 33 })], ...more } as never);
  gameDataService.reloadGameData();
};
beforeAll(() => catalog());

const post = (url: string, body: unknown = {}) => request(app).post(url).send(body as object);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
const seq = (...dice: number[]) => () => { const d = dice.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; };
/** What the crash of these tests does: 5d4, here 13. */
const DICE = [4, 4, 2, 2, 1];
const INJURY = 'Neck Strain';

async function scene(round: number | null = null) {
  const lib = ok(await post('/api/characters', { data: { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild({ LUCK: 6 }), cyberware: [], gear: [], weapons: [] } }), 201).body;
  const id = (await campaignManager.create({ name: '[EXAMPLE] Garage', tone: 'gritty' })).id;
  await campaignManager.assignCharacter(id, lib.data, lib.id);
  const me = campaignManager.getCampaignCharacterId(id)!;
  const own = (name = 'Scrap Bike', data: object = {}) => {
    const item = randomUUID();
    db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, ?, ?, 'vehicles', ?, 1, 90, 'now', 0, NULL)`).run(item, me, `vehicles:${name.toLowerCase()}`, name, JSON.stringify(data));
    return item;
  };
  const e = ok(await post('/api/game/encounter', { campaign_id: id }), 201).body.encounter as EncounterView;
  const url = `/api/game/encounter/${id}`;
  const npc = async (name: string) => ok(await post(`${url}/combatants`, { name: `[EXAMPLE] ${name}`, hp_max: 60, stats: { REF: 8, DEX: 8, BODY: 6, MOVE: 5, COOL: 5 }, skills: { 'Melee Weapon': 10, Handgun: 10, 'Heavy Weapons': 10, 'Martial Arts (Karate)': 6 } }), 201).body.combatant.id as string;
  const you = e.combatants.find((c) => c.kind === 'player')!.id;
  const [ann, bo] = [await npc('Ann'), await npc('Bo')];
  const sql = db.getDatabase();
  if (round !== null) {
    for (const [who, n] of [[ann, 80], [bo, 70], [you, -50]] as const) sql.prepare('UPDATE encounter_combatants SET initiative = ? WHERE id = ?').run(n, who);
    sql.prepare('UPDATE encounters SET round = ?, active_combatant_id = ? WHERE id = ?').run(round, ann, e.id);
  }
  const view = async () => ok(await request(app).get(url)).body.encounter as EncounterView;
  const at = (who: string, act: string, body: unknown = {}) => post(`${url}/combatants/${who}/${act}`, body);
  const add = async (body: unknown) => ok(await post(`${url}/vehicles`, body), 201).body.combatant as CombatantView;
  return {
    id, me, e, you, ann, bo, own, url, view, at, add, npc,
    of: async (who: string) => (await view()).combatants.find((c) => c.id === who)!,
    van: (more: object = {}) => add({ name: '[EXAMPLE] Van', sdp: 50, sp: 4, move: 20, ...more }),
    sdp: (item: string) => inventoryService.getVehicles(me).find((v) => v.inventory_id === item)!.sdp.current,
    /** Ann drives a van with 50 SDP, SP 4, and it is her Turn when there are Turns. */
    driven: async (more: object = {}) => {
      const van = await add({ name: '[EXAMPLE] Van', sdp: 50, sp: 4, move: 20, ...more });
      if (round !== null) ok(await at(ann, 'condition', { aboard: van.id }));
      ok(await at(ann, 'start-vehicle', { vehicle_id: van.id }));
      return van.id;
    },
    ram: (vehicle: string, target: string | number, more: { dodge?: boolean; lost?: boolean } = {}, dice: number[] = DICE): Promise<RamResult> =>
      netrunningService.ram(id, { vehicle, at: typeof target === 'number' ? { cover: target } : { id: target }, dodge: false, lost: false, ...more }, seq(...dice)),
    http: (body: object) => post('/api/game/ram', { campaign_id: id, ...body }),
    world: () => readJson<WorldState>(path.join(getDataDir(), 'campaigns', id, 'world-state.json'), {} as WorldState),
    turn: (r: number, who: string) => sql.prepare('UPDATE encounters SET round = ?, active_combatant_id = ? WHERE id = ?').run(r, who, e.id),
  };
}
const injuries = (c: CombatantView) => c.critical_injuries.map((i) => i.name);

describe('a ram', () => {
  it('one roll for the vehicle and a pedestrian; driver, passenger and pedestrian suffer the injury with its Bonus Damage; it goes on', async () => {
    const s = await scene(2);
    const van = await s.driven();
    const cy = await s.npc('Cy');
    ok(await s.at(cy, 'condition', { aboard: van }));
    const r = await s.ram(van, s.bo);
    expect(r).toMatchObject({ rolled: 13, driver: '[EXAMPLE] Ann', target: { id: s.bo, kind: 'person' }, goes_on: true, may_be_on_top: true });
    expect(r.hits.map((h) => [h.id, h.damage?.raw_damage, h.left, h.injury?.name])).toEqual([[van, 13, 41, undefined], [s.bo, 13, 42, INJURY], [s.ann, undefined, 55, INJURY], [cy, undefined, 55, INJURY]]);
    for (const who of [s.bo, s.ann, cy]) expect(injuries(await s.of(who))).toEqual([INJURY]);
    expect(await s.of(van)).toMatchObject({ hp: { current: 41 }, armor: { body: { current: 3 } }, critical_injuries: [], vehicle: { moving: true } });
    expect((await s.of(s.ann)).turn_action).toMatchObject({ round: 2, attacks: 0 }); // starting it, nothing more
    expect((await combatService.treatmentsForGM(s.id, undefined)).crashes).toEqual([expect.stringMatching(/Ann drives .*Van into .*Bo\. 13 damage to both\. The vehicle goes on\. .*HP 55\.$/)]);
  });

  it('another vehicle: both lose SDP, everybody in both suffers; it stops while something is left of the other', async () => {
    const s = await scene(2);
    const [van, car] = [await s.driven(), (await s.add({ name: '[EXAMPLE] Car', sdp: 20, move: 9 })).id];
    ok(await s.at(s.bo, 'condition', { aboard: car }));
    const r = await s.ram(van, car);
    expect(r.hits.map((h) => [h.id, h.left])).toEqual([[van, 41], [car, 7], [s.ann, 55], [s.bo, 55]]);
    expect([r.goes_on, r.may_be_on_top, (await s.of(van)).vehicle!.moving]).toEqual([false, undefined, undefined]);
    // its movement is over for this Round, and nothing starts it again but the table's word
    await expect(s.ram(van, 30)).rejects.toThrow(R.STANDS);
    await expect(s.ram(van, 30, { lost: true })).rejects.toThrow(R.STANDS);
    s.turn(3, s.ann);
    expect((await s.of(van)).vehicle!.moving).toBe(true);
    const again = await s.ram(van, car);
    expect([again.hits[1], again.goes_on]).toEqual([expect.objectContaining({ id: car, left: 0 }), true]);
    expect(again.hits.slice(2).map((h) => [h.left, h.spared])).toEqual([[55, 'has_it'], [55, 'has_it']]); // no second one, no Bonus Damage
    await expect(s.ram(van, car)).rejects.toThrow(R.NOTHING_LEFT);
    ok(await s.at(van, 'condition', { moving: false }));
    await expect(s.ram(van, 30)).rejects.toThrow(R.STANDS);
  });

  it('cover: it goes on only through what is destroyed', async () => {
    const s = await scene(2);
    const van = await s.driven();
    expect(await s.ram(van, 13)).toMatchObject({ target: { id: null, kind: 'cover' }, cover: { hp: 13, left: 0 }, goes_on: true });
    expect(await s.ram(van, 14)).toMatchObject({ cover: { hp: 14, left: 1 }, goes_on: false });
  });

  it('a vehicle that is Destroyed by it goes nowhere, and nobody is on top of it; its driver suffers all the same', async () => {
    const s = await scene(2);
    const van = await s.driven({ sdp: 9, sp: 0 });
    const r = await s.ram(van, s.bo);
    expect([r.goes_on, r.may_be_on_top, r.hits[0].left, r.hits[2]]).toEqual([false, undefined, 0, expect.objectContaining({ id: s.ann, left: 55 })]);
    expect((await s.of(s.ann)).driving).toBeUndefined();
    await expect(s.ram(van, s.you, { lost: true })).rejects.toThrow(V.DESTROYED);
  });

  it('the character: an owned vehicle keeps its SDP on its row, body armor counts, and HP and injury are on the sheet', async () => {
    const s = await scene(2);
    const item = s.own();
    s.turn(2, s.you);
    ok(await s.at(s.you, 'start-vehicle', { inventory_id: item }));
    const bike = (await s.view()).combatants.find((c) => c.vehicle)!.id;
    const before = (await s.world()).character!.hp!.current;
    await s.ram(bike, s.bo);
    expect(s.sdp(item)).toBe(27);
    const me = (await s.world()).character!;
    expect([me.hp!.current, me.critical_injuries!.map((i) => i.name)]).toEqual([before - 5, [INJURY]]);
    // and as the one who is hit
    const van = (await s.add({ name: '[EXAMPLE] Van', sdp: 50, move: 20 })).id;
    await expect(s.ram(van, s.you, { lost: true })).rejects.toThrow(R.STANDS);
    ok(await s.at(van, 'condition', { moving: true }));
    await expect(s.ram(van, s.you, { lost: true })).rejects.toThrow(R.IN_VEHICLE);
    const r = await s.ram(van, bike, { lost: true });
    expect(r).toMatchObject({ lost_control: true, goes_on: false });
    expect(r.driver).toBeUndefined();
    expect([s.sdp(item), (await s.of(van)).vehicle!.moving]).toEqual([14, undefined]);
    s.turn(3, s.ann);
    expect((await s.of(van)).vehicle!.moving).toBeUndefined(); // nobody drives it on
  });
});

describe('dodging it on foot', () => {
  it('DEX + Evasion has to beat the DV; then nobody takes anything, and they may be on top of it', async () => {
    const s = await scene(2);
    const van = await s.driven();
    const r = await s.ram(van, s.bo, { dodge: true }, [4]); // DEX 8, no Evasion, DV 11
    expect(r).toMatchObject({ dodge: { total: 12, dv: 11, passed: true }, hits: [], goes_on: true, may_be_on_top: true });
    expect([(await s.of(van)).hp!.current, (await s.of(s.bo)).hp!.current, injuries(await s.of(s.ann))]).toEqual([50, 60, []]);
    await expect(s.ram(van, s.bo)).rejects.toThrow(R.AGAIN); // a request that is sent twice
    s.turn(3, s.ann);
    expect(await s.ram(van, s.bo, { dodge: true }, [3, ...DICE])).toMatchObject({ dodge: { total: 11, passed: false }, rolled: 13 });
  });

  it('only who can: awake, on foot, with a DEX that is known, and aware of it', async () => {
    const s = await scene(2);
    const van = await s.driven();
    await expect(s.ram(van, 20, { dodge: true }, [])).rejects.toThrow(R.ONLY_ON_FOOT);
    ok(await s.at(s.bo, 'condition', { unconscious: true }));
    await expect(s.ram(van, s.bo, { dodge: true }, [])).rejects.toThrow(R.NO_DODGE);
    const dee = ok(await post(`${s.url}/combatants`, { name: '[EXAMPLE] Dee', hp_max: 30, stats: { REF: 5 } }), 201).body.combatant.id as string;
    await expect(s.ram(van, dee, { dodge: true }, [])).rejects.toThrow(R.STAT);
  });
});

describe('what refuses it, before any die', () => {
  it('no driver, not their Turn, itself, its own people, somebody in another vehicle, unknown HP, a foreign id', async () => {
    const s = await scene(2);
    const other = await scene(2);
    const van = (await s.add({ name: '[EXAMPLE] Van', sdp: 50, move: 20 })).id;
    await expect(s.ram(van, s.bo)).rejects.toThrow(R.NO_DRIVER);
    await expect(s.ram(s.bo, s.ann)).rejects.toThrow(V.NOT_A_VEHICLE);
    ok(await s.at(s.ann, 'condition', { aboard: van }));
    ok(await s.at(s.ann, 'start-vehicle', { vehicle_id: van }));
    await expect(s.ram(van, van)).rejects.toThrow(R.ITSELF);
    await expect(s.ram(van, s.ann)).rejects.toThrow(R.INSIDE);
    await expect(s.ram(van, other.bo)).rejects.toThrow('Combatant');
    expect((await other.http({ vehicle_id: van, cover_hp: 5 })).status).toBe(404);
    const blank = ok(await post(`${s.url}/combatants`, { name: '[EXAMPLE] Blank' }), 201).body.combatant as CombatantView;
    if (blank.hp === null) {
      ok(await s.at(blank.id, 'condition', { aboard: van }));
      await expect(s.ram(van, 20, {}, [])).rejects.toThrow(R.HP);
      ok(await s.at(blank.id, 'condition', { aboard: null }));
    }
    s.turn(2, s.bo);
    await expect(s.ram(van, s.bo)).rejects.toThrow(R.NOT_THEIR_TURN);
    expect((await s.ram(van, s.bo, { lost: true })).lost_control).toBe(true); // the GM says where it goes
  });

  it('a Death Save that is due comes first', async () => {
    const s = await scene(2);
    const van = await s.driven();
    db.getDatabase().prepare("UPDATE encounter_combatants SET hp_current = 0, conditions = json_set(conditions, '$.save_due', 2) WHERE id = ?").run(s.ann);
    await expect(s.ram(van, s.bo)).rejects.toThrow(DYING_ERRORS.DUE);
  });

  it('a book without the rule, or without the injury it names: never an invented one (#252)', async () => {
    const s = await scene(2);
    const van = await s.driven();
    try {
      catalog({ hazards: SYN_HAZARDS.filter((r) => r.kind !== 'ram') });
      expect(await said(s.http({ vehicle_id: van, target_id: s.bo }))).toEqual([409, R.NO_DATA]);
      catalog({ 'critical-injuries': SYNTHETIC_CORE['critical-injuries'].filter((i) => (i as { name: string }).name !== INJURY) });
      expect(await said(s.http({ vehicle_id: van, target_id: s.bo }))).toEqual([409, R.NO_INJURY]);
      expect((await s.of(s.bo)).hp!.current).toBe(60);
    } finally { catalog(); }
  });

  it('the body is strict', async () => {
    const [v, t] = [randomUUID(), randomUUID()];
    expect(readRamRequest({ campaign_id: 'x', vehicle_id: v, target_id: t, dodge: true, lost_control: true })).toEqual({ vehicle: v, at: { id: t }, dodge: true, lost: true });
    for (const bad of [null, {}, { vehicle_id: v }, { vehicle_id: 'v', target_id: t }, { vehicle_id: v, target_id: t, cover_hp: 5 }, { vehicle_id: v, cover_hp: 0 }, { vehicle_id: v, cover_hp: 1001 }, { vehicle_id: v, cover_hp: 2.5 }, { vehicle_id: v, cover_hp: '5' }, { vehicle_id: v, target_id: t, dodge: 1 }, { vehicle_id: v, target_id: t, damage: 9 }]) expect(readRamRequest(bad), JSON.stringify(bad)).toBeNull();
    const s = await scene();
    expect(await said(s.http({ vehicle_id: v }))).toEqual([400, R.INVALID]);
  });
});

describe('before Initiative', () => {
  it('a stop holds until the first Round or the table says otherwise', async () => {
    const s = await scene();
    const van = await s.driven();
    expect((await s.ram(van, 30)).goes_on).toBe(false);
    await expect(s.ram(van, 30)).rejects.toThrow(R.STANDS);
    ok(await s.at(van, 'condition', { moving: true }));
    expect((await s.ram(van, s.bo)).goes_on).toBe(true);
    await expect(s.ram(van, s.bo)).rejects.toThrow(R.AGAIN);
  });

  it('in an ambush it is the attack the driver holds, at a victim who cannot dodge what they do not sense; cover is nobody in particular', async () => {
    const s = await scene();
    const van = await s.driven();
    const hold = () => encounterService.setAmbush(s.id, { ambushers: [s.ann], victims: [s.bo], alarm: false, held: [s.ann], killed: [] } as never);
    hold();
    await expect(s.ram(van, s.you, {}, [])).rejects.toThrow(AMBUSH_ERRORS.NOT_A_VICTIM);
    await expect(s.ram(van, s.bo, { dodge: true }, [])).rejects.toThrow(R.NO_DODGE);
    await s.ram(van, s.bo);
    await expect(s.ram(van, 5, { lost: true }, [])).rejects.toThrow(AMBUSH_ERRORS.ROLL_INITIATIVE);
    hold();
    expect((await s.ram(van, 5)).goes_on).toBe(true);
  });
});

describe('on top of a vehicle', () => {
  it('is not in it: getting in is an Action, and only then it is started; it ends with the next vehicle', async () => {
    const s = await scene(2);
    const [van, car] = [(await s.add({ name: '[EXAMPLE] Van', sdp: 50, move: 20 })).id, (await s.add({ name: '[EXAMPLE] Car', sdp: 20, move: 9 })).id];
    expect(ok(await s.at(s.bo, 'condition', { aboard: van, outside: true })).body).toMatchObject({ aboard: van, outside: true });
    expect(await said(s.at(s.bo, 'start-vehicle', { vehicle_id: van }))).toEqual([409, V.GET_IN]);
    ok(await s.at(s.bo, 'board', { vehicle_id: car }));
    expect(await s.of(s.bo)).toMatchObject({ aboard: car });
    expect((await s.of(s.bo)).outside).toBeUndefined();
    ok(await s.at(s.ann, 'condition', { aboard: van, outside: true }));
    ok(await s.at(s.ann, 'board', { vehicle_id: van }));
    expect((await s.of(s.ann)).outside).toBeUndefined();
    for (const bad of [{ outside: true }, { aboard: null, outside: true }, { aboard: van, outside: 1 }]) expect(await said(s.at(s.bo, 'condition', bad))).toEqual([400, V.CONDITION]);
  });

  it('counts when that vehicle crashes', async () => {
    const s = await scene(2);
    const van = await s.driven();
    ok(await s.at(s.bo, 'condition', { aboard: van, outside: true }));
    expect((await s.ram(van, 5)).hits.map((h) => h.id)).toEqual([van, s.ann, s.bo]);
  });

  it('what is stored is read back whole or not at all', () => {
    const id = randomUUID();
    expect(readConditions(JSON.stringify({ outside: true })).outside).toBeUndefined();
    expect(readConditions(JSON.stringify({ aboard: id, outside: 1 })).outside).toBeUndefined();
    expect(readVehicleMark({ crash: { round: 2, ids: [id, 7, 'x'], stopped: true } })).toEqual({ crash: { round: 2, ids: [id], stopped: true } });
    for (const crash of [5, {}, { round: -1, ids: [] }, { round: 1.5, ids: [] }]) expect(readVehicleMark({ crash })).toEqual({});
  });
});

it('a character the GM plays: no ram of theirs, but what is out of control hits all the same', async () => {
  const s = await scene(2);
  s.turn(2, s.you);
  const item = s.own();
  ok(await s.at(s.you, 'start-vehicle', { inventory_id: item }));
  const bike = (await s.view()).combatants.find((c) => c.vehicle)!.id;
  db.getDatabase().prepare("UPDATE characters SET data = json_set(data, '$.humanity', -1) WHERE id = ?").run(s.me);
  await expect(s.ram(bike, s.bo, {}, [])).rejects.toThrow(CONTROL_ERRORS.GM);
  expect((await s.ram(bike, s.bo, { lost: true })).hits.map((h) => h.id)).toEqual([bike, s.bo, s.you]);
});

it('a driver whose vehicle had no place on the board is in it once it has', async () => {
  const s = await scene(2);
  const item = s.own();
  db.getDatabase().prepare("UPDATE encounter_combatants SET conditions = ? WHERE id = ?").run(JSON.stringify({ driving: { item, name: 'Scrap Bike', move: 33 } }), s.ann);
  const bike = await s.add({ inventory_id: item });
  expect(await s.of(s.ann)).toMatchObject({ aboard: bike.id });
  expect((await s.of(bike.id)).vehicle).toMatchObject({ item, moving: true });
});

it('somebody in a Cryotank: the tank takes the crash, and no injury reaches them', async () => {
  const s = await scene(2);
  const van = await s.driven();
  db.getDatabase().prepare("UPDATE encounter_combatants SET conditions = json_set(COALESCE(conditions, '{}'), '$.stasis', json(?)) WHERE id = ?").run(JSON.stringify({ kind: 'tank', name: '[EXAMPLE] Tank', hp: 30, max: 30 }), s.bo);
  expect((await s.of(s.bo)).stasis).not.toBeNull();
  const r = await s.ram(van, s.bo);
  expect(r.hits[1]).toMatchObject({ id: s.bo, left: 60, device: { hp_after: 17 } });
  expect([r.may_be_on_top, injuries(await s.of(s.bo))]).toEqual([undefined, []]);
  expect(ramText(r)).not.toContain('..');
});

it('after an undo the dice of the crash come again', async () => {
  const s = await scene();
  const van = await s.driven();
  ok(await post(`${s.url}/initiative`));
  // the Turn of Ann, who drives
  for (let i = 0; i < 6; i++) {
    const v = await s.view();
    if (v.active_combatant_id === s.ann) break;
    ok(await post(`${s.url}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
  }
  const first = ok(await s.http({ vehicle_id: van, target_id: s.bo })).body as RamResult;
  const v = await s.view();
  ok(await post(`${s.url}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
  expect([(await s.of(s.bo)).hp!.current, (await s.of(van)).hp!.current]).toEqual([60, 50]);
  expect((ok(await s.http({ vehicle_id: van, target_id: s.bo })).body as RamResult).rolled).toBe(first.rolled);
});
