// #595: NOS, the Combat Plow, a bike that dodges by Interface Plugs, and the spike strip, through the real app and SQLite (Core Rulebook PDF
// p.165-166). Invented [EXAMPLE] data: a plow that gains 2d4 from NOS (the ram is 5d4), a strip with DV15 Cart Steering and 2d6.
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import path from 'path';
import { randomUUID } from 'crypto';
import { app, campaignManager, combatService, db, gameDataService, inventoryService, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { readJson } from '../utils/json.js';
import { SYNTHETIC_CORE, SYN_RANGE_TABLE, atDv, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { DEFENCE_ROWS } from '../../shared/data/__fixtures__/vehicleDefences.js';
import { DRIVING_ROWS } from '../../shared/data/__fixtures__/drivingUpgrades.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { attackOdds } from '../../renderer/lib/attackOdds.js';
import { KIT_ERRORS as K } from '../../shared/data/vehicleKit.js';
import { GUNNER_ERRORS, workProblem } from '../../shared/combat/vehicleGunner.js';
import { ATTACK_ERRORS } from '../../shared/combat/attackAction.js';
import { projectInventoryForGM } from '../services/chat/inventoryProjection.js';
import { cannotDodge } from '../../shared/combat/injuryEffects.js';
import { STRIP_ERRORS as S } from '../../shared/combat/spikeStrip.js';
import { AMBUSH_ERRORS } from '../../shared/combat/ambush.js';
import { DRIVING_ERRORS } from '../../shared/combat/driving.js';
import { VEHICLE_TARGET_ERRORS as V } from '../../shared/combat/vehicleTarget.js';
import { ENCOUNTER_ERRORS } from '../../shared/combat/combatants.js';
import { RAM_ERRORS, ramText } from '../../shared/combat/ramming.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';
import type { AreaAttackResult, CombatResult, CombatantView, EncounterView, RamResult, SpikeResult } from '../../shared/types/combat.js';
import type { WorldState } from '../../shared/types/session.js';

const row = (name: string, more: object) => ({ name, cost: 90, availability: 'everyday', description: '[EXAMPLE]', ...more });
const cw = (name: string, more: object = {}) => ({ name, type: 'neuralware', humanity_loss: '0', cost: 10, install: 'clinic', description: '[EXAMPLE] Invented.', ...more });
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    vehicles: [row('Tin Car', { category: 'Ground Vehicle', sdp: 40, seats: 4, combat_move: 30 }), row('Scrap Bike', { category: 'Motorcycle', sdp: 20, seats: 2, combat_move: 33 })],
    weapons: [...SYNTHETIC_CORE.weapons, { name: 'Big Tube', type: 'ranged', damage: '4d6', rof: 1, cost: 20, skill: 'Heavy Weapons', magazine: 1, concealable: false, availability: 'cheap', description: '[EXAMPLE]' }],
    cyberware: [...SYNTHETIC_CORE.cyberware.filter((c: { name: string }) => !/^(Neural Link|Interface Plugs)$/.test(c.name)), cw('Neural Link', { foundational: true, slots_provided: 5 }), cw('Interface Plugs', { requires: 'Neural Link' })],
    skills: [...SYNTHETIC_CORE.skills, { name: 'Cart Steering', stat: 'REF', category: SYNTHETIC_CORE.skills[0].category, description: '[EXAMPLE]' }],
    'range-table': [...SYN_RANGE_TABLE, { name: '[EXAMPLE] rocket range', mode: 'single', weapon: 'Rocket Launcher', bands: [{ from: 0, to: 99, dv: 10 }] }],
    economy: [...SYNTHETIC_CORE.economy, ...DRIVING_ROWS, ...DEFENCE_ROWS.filter((r) => r.name === 'Hard Glass')],
  } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: unknown = {}) => request(app).post(url).send(body as object);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
const seq = (...dice: number[]) => () => { const d = dice.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; };
const RAM = [4, 4, 2, 2, 1]; // 13
const INJURY = 'Neck Strain';

/** Ann attacks, Bo and Cy are around; `you` is the character. NPCs: REF 8, DEX 8, Evasion 6, Cart Steering 4. */
async function scene(round: number | null = null) {
  const lib = ok(await post('/api/characters', { data: { name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild({ LUCK: 6, REF: 8 }), cyberware: [], gear: [], weapons: [] } }), 201).body;
  const id = (await campaignManager.create({ name: '[EXAMPLE] Garage', tone: 'gritty' })).id;
  await campaignManager.assignCharacter(id, lib.data, lib.id);
  const me = campaignManager.getCampaignCharacterId(id)!;
  const sql = db.getDatabase();
  const own = (name: string, category = 'vehicles', quantity = 1, data: object = {}) => {
    const item = randomUUID();
    sql.prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, ?, ?, ?, ?, ?, 90, 'now', 0, NULL)`).run(item, me, `${category}:${name.toLowerCase()}`, name, category, JSON.stringify(data), quantity);
    return item;
  };
  const built = async (name: string, ...parts: string[]) => {
    const ride = own(name);
    for (const p of parts) ok(await post(`/api/inventory/${me}/vehicles/${ride}/upgrade`, { item_id: own(p, 'gear') }));
    return ride;
  };
  const url = `/api/game/encounter/${id}`;
  let e!: EncounterView; let you = ''; let ann = ''; let bo = ''; let cy = '';
  const npc = async (name: string, more: object = {}) => ok(await post(`${url}/combatants`, { name: `[EXAMPLE] ${name}`, hp_max: 60, stats: { REF: 8, DEX: 8, BODY: 6, MOVE: 5 }, skills: { 'Melee Weapon': 10, Handgun: 10, 'Heavy Weapons': 10, Evasion: 6, 'Cart Steering': 4 }, ...more }), 201).body.combatant.id as string;
  const view = async () => ok(await request(app).get(url)).body.encounter as EncounterView;
  const at = (who: string, act: string, body: unknown = {}) => post(`${url}/combatants/${who}/${act}`, body);
  const turn = (r: number, who: string) => sql.prepare('UPDATE encounters SET round = ?, active_combatant_id = ? WHERE id = ?').run(r, who, e.id);
  const begin = async () => {
    e = ok(await post('/api/game/encounter', { campaign_id: id }), 201).body.encounter;
    you = e.combatants.find((c) => c.kind === 'player')!.id;
    [ann, bo, cy] = [await npc('Ann'), await npc('Bo'), await npc('Cy')];
    if (round !== null) {
      for (const [who, n] of [[ann, 80], [bo, 70], [cy, 60], [you, -50]] as const) sql.prepare('UPDATE encounter_combatants SET initiative = ? WHERE id = ?').run(n, who);
      turn(round, ann);
    }
  };
  const base = () => ({ encounterId: e.id, attackerId: ann, location: 'body' as const, dodge: false, modifiers: [], weaponDamage: '3d6' });
  const of = async (who: string) => (await view()).combatants.find((c) => c.id === who)!;
  return {
    id, me, own, built, begin, npc, view, at, turn, of, url,
    get you() { return you; }, get ann() { return ann; }, get bo() { return bo; }, get cy() { return cy; },
    kit: (item: string) => inventoryService.vehicleOf(me, item)!.kit,
    sdp: (item: string) => inventoryService.vehicleOf(me, item)!.sdp.current,
    data: (item: string) => JSON.parse(inventoryService.getInventory(me).find((r) => r.id === item)!.item_data) as Record<string, unknown>,
    count: (name: string) => inventoryService.getInventory(me).filter((r) => r.item_name === name).reduce((n, r) => n + r.quantity, 0),
    /** The row of an owned vehicle that `who` drives. */
    drive: async (who: string, item: string, more: object = {}) => {
      const v = ok(await post(`${url}/vehicles`, { inventory_id: item }), 201).body.combatant as CombatantView;
      ok(await at(who, 'condition', { aboard: v.id }));
      ok(await at(who, 'start-vehicle', { inventory_id: item, ...more }));
      return v.id;
    },
    /** Somebody else's van, which moves with its driver. */
    van: async (name: string, who: string | null, more: object = {}) => {
      const v = ok(await post(`${url}/vehicles`, { name: `[EXAMPLE] ${name}`, sdp: 50, sp: 4, move: 20, ...more }), 201).body.combatant.id as string;
      if (who) { ok(await at(who, 'condition', { aboard: v })); ok(await at(who, 'start-vehicle', { vehicle_id: v })); }
      return v;
    },
    plugs: async () => { for (const n of ['Neural Link', 'Interface Plugs']) ok(await post(`/api/inventory/${me}/cyberware/${own(n, 'cyberware')}/install`)); },
    ram: (vehicle: string, target: string | number, more: object, dice: number[]): Promise<RamResult> =>
      netrunningService.ram(id, { vehicle, at: typeof target === 'number' ? { cover: target } : { id: target }, dodge: false, lost: false, ...more }, seq(...dice)),
    shot: (targetId: string, dice: number[], more: object = {}): Promise<CombatResult> =>
      combatService.resolveAttack(id, { ...base(), targetId, attackKind: 'ranged', weaponSkill: 'Handgun', weaponType: 'Pistol', distance: atDv(13), ...more } as never, seq(...dice)),
    blow: (targetId: string, dice: number[], more: object = {}): Promise<CombatResult> => combatService.resolveAttack(id, { ...base(), targetId, attackKind: 'melee', ...more } as never, seq(...dice)),
    blast: (targets: object[], dice: number[]): Promise<AreaAttackResult> =>
      combatService.areaAttack(id, { mode: 'blast', attackerId: ann, targets, weaponName: 'Big Tube', weaponType: 'Rocket Launcher', distance: 5, modifiers: [], encounterId: e.id } as never, seq(...dice)) as Promise<AreaAttackResult>,
    lay: (driver: string, targets: string[], dice: number[]): Promise<SpikeResult> => combatService.laySpikes(id, { driver, targets }, seq(...dice)),
    http: (driver: unknown, targets: unknown, more: object = {}) => post('/api/game/spike-strip', { campaign_id: id, combatant_id: driver, targets, ...more }),
    reload: (item: string, body: object = {}) => post(`/api/inventory/${me}/vehicles/${item}/strips`, body),
    world: () => readJson<WorldState>(path.join(getDataDir(), 'campaigns', id, 'world-state.json'), {} as WorldState),
    control: () => sql.prepare("UPDATE characters SET data = json_set(data, '$.humanity', -3, '$.gm_controlled', json('true')) WHERE id = ?").run(me),
    undo: async () => { const v = await view(); return post(`${url}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }); },
    next: async () => { const v = await view(); ok(await post(`${url}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })); },
  };
}
const injuries = (c: CombatantView) => c.critical_injuries.map((i) => i.name);

describe('NOS', () => {
  it('takes the Action and one tank, which is full again after 24 hours; the board and the GM know', async () => {
    const s = await scene(2);
    const car = await s.built('Tin Car', 'Whoosh Tank', 'Whoosh Tank');
    expect(s.kit(car)).toEqual({ nos: { left: 2, total: 2 } });
    await s.begin();
    const v = await s.drive(s.ann, car);
    s.turn(3, s.ann);
    ok(await s.at(s.ann, 'nos'));
    expect(s.kit(car)!.nos).toEqual({ left: 1, total: 2 });
    expect((await s.of(v)).vehicle).toMatchObject({ kit: { nos: { left: 1, total: 2 } }, boosted: { round: 3, by: s.ann } });
    expect((await s.of(s.ann)).turn_action).not.toBeNull();
    expect(((await s.world()).vehicles_done as { text: string }[]).at(-1)!.text).toContain('Ann uses NOS in Tin Car');
    expect(await said(s.at(s.ann, 'nos'))).toEqual([409, K.BOOSTED]);
    s.turn(4, s.ann);
    ok(await s.at(s.ann, 'nos'));
    s.turn(5, s.ann);
    expect(await said(s.at(s.ann, 'nos'))).toEqual([409, K.NOS_EMPTY]);
    ok(await post(`${s.url}/end`));
    ok(await post('/api/game/pass-time', { campaign_id: s.id, hours: 23 }));
    expect(s.kit(car)!.nos!.left).toBe(0);
    ok(await post('/api/game/pass-time', { campaign_id: s.id, hours: 1 }));
    expect(s.kit(car)!.nos!.left).toBe(2);
  });
  it('a refusal costs neither tank nor Action', async () => {
    const s = await scene(2);
    const [car, plain] = [await s.built('Tin Car', 'Whoosh Tank'), s.own('Tin Car')];
    await s.begin();
    expect(await said(s.at(s.ann, 'nos'))).toEqual([409, DRIVING_ERRORS.NOT_DRIVING]);
    const v = await s.drive(s.ann, car);
    s.turn(3, s.bo);
    expect(await said(s.at(s.ann, 'nos'))).toEqual([409, K.NOT_THEIR_TURN]);
    s.turn(3, s.ann);
    expect(await said(s.at(s.ann, 'nos', { more: 1 }))).toEqual([400, K.INVALID]);
    ok(await s.at(v, 'condition', { moving: false }));
    expect(await said(s.at(s.ann, 'nos'))).toEqual([409, K.STANDS]);
    expect((await s.of(s.ann)).turn_action?.round).not.toBe(3);
    ok(await s.at(v, 'condition', { moving: true }));
    await s.drive(s.bo, plain);
    s.turn(4, s.bo);
    expect(await said(s.at(s.bo, 'nos'))).toEqual([409, K.NO_NOS]);
    await s.van('Van', s.cy);
    s.turn(4, s.cy);
    expect(await said(s.at(s.cy, 'nos'))).toEqual([409, K.NO_NOS]);
    expect(s.kit(car)!.nos!.left).toBe(1);
  });
  it('two at once use one tank, also before Initiative; not while the GM plays the character', async () => {
    const s = await scene();
    const car = await s.built('Tin Car', 'Whoosh Tank', 'Whoosh Tank');
    await s.begin();
    await s.drive(s.you, car);
    expect((await Promise.all([s.at(s.you, 'nos'), s.at(s.you, 'nos')])).map((r) => r.status).sort()).toEqual([200, 409]);
    expect(s.kit(car)!.nos!.left).toBe(1);
    s.control();
    expect(await said(s.at(s.you, 'nos'))).toEqual([409, CONTROL_ERRORS.GM]);
  });
  it('the GM reads what is ready, never what is not fitted', async () => {
    const s = await scene();
    const [car, plain] = [await s.built('Tin Car', 'Whoosh Tank', 'Tack Rope', 'Tack Rope'), s.own('Tin Car')];
    const told = projectInventoryForGM(inventoryService.getInventory(s.me).filter((r) => r.id === car || r.id === plain), {} as never, undefined, undefined, undefined, undefined, undefined, ({ id }) => inventoryService.vehicleOf(s.me, id));
    expect(told.map((t) => [t.nos_tanks_ready, t.spike_strips_ready]).sort()).toEqual([[undefined, undefined], [1, 2]]);
  });
  it('the undo of the Turn fills the tank again', async () => {
    const s = await scene(2);
    const car = await s.built('Tin Car', 'Whoosh Tank');
    await s.begin();
    const v = await s.drive(s.bo, car);
    do await s.next(); while ((await s.view()).round !== 3 || (await s.view()).active_combatant_id !== s.bo);
    ok(await s.at(s.bo, 'nos'));
    expect(s.kit(car)!.nos!.left).toBe(0);
    ok(await s.undo());
    expect(s.kit(car)!.nos!.left).toBe(1);
    expect((await s.of(v)).vehicle!.boosted).toBeUndefined();
  });
});

describe('a plow in front', () => {
  it('the vehicle and who is in it are untouched, who is on top is not, and who was hit takes it all', async () => {
    const s = await scene(2);
    const car = await s.built('Tin Car', 'Big Shovel');
    await s.begin();
    const v = await s.drive(s.ann, car);
    const top = await s.npc('Dee');
    ok(await s.at(s.cy, 'condition', { aboard: v }));
    ok(await s.at(top, 'condition', { aboard: v, outside: true }));
    const r = await s.ram(v, s.bo, { front: true }, RAM);
    expect(r).toMatchObject({ plow: true, rolled: 13, goes_on: true });
    expect(r).not.toHaveProperty('boost');
    expect(r.hits.map((h) => [h.id, h.left, h.spared, h.injury?.name])).toEqual([[v, 40, undefined, undefined], [s.bo, 42, undefined, INJURY], [s.ann, 60, 'plow', undefined], [s.cy, 60, 'plow', undefined], [top, 55, undefined, INJURY]]);
    expect([s.sdp(car), injuries(await s.of(s.ann)), injuries(await s.of(s.cy)), injuries(await s.of(top)), injuries(await s.of(s.bo))]).toEqual([40, [], [], [INJURY], [INJURY]]);
    expect(ramText(r)).toContain('13 damage to [EXAMPLE] Bo, none to Tin Car: its plow hits first');
    expect(ramText(r)).toContain('behind the plow');
  });
  it('not with another side, and not without a plow', async () => {
    const s = await scene(2);
    const [car, plain] = [await s.built('Tin Car', 'Big Shovel'), s.own('Tin Car')];
    await s.begin();
    const v = await s.drive(s.ann, car);
    expect(await s.ram(v, 5, {}, RAM)).not.toHaveProperty('plow');
    expect([s.sdp(car), injuries(await s.of(s.ann))]).toEqual([27, [INJURY]]);
    const w = await s.drive(s.bo, plain);
    s.turn(2, s.bo);
    expect(await s.ram(w, 5, { front: true }, RAM)).not.toHaveProperty('plow');
    expect(s.sdp(plain)).toBe(27);
    expect((await post('/api/game/ram', { campaign_id: s.id, vehicle_id: v, cover_hp: 5, front: 'yes' })).body.error).toBe(RAM_ERRORS.INVALID);
  });
  it('NOS adds its dice in the Turn it was used in only; out of control too', async () => {
    const s = await scene(2);
    const car = await s.built('Tin Car', 'Big Shovel', 'Whoosh Tank');
    await s.begin();
    const v = await s.drive(s.ann, car);
    s.turn(3, s.ann);
    ok(await s.at(s.ann, 'nos'));
    const r = await s.ram(v, 100, { front: true }, [...RAM, 3, 4]);
    expect(r).toMatchObject({ rolled: 20, boost: 7, plow: true, cover: { left: 80 }, goes_on: false });
    expect(ramText(r)).toContain('20 damage (7 of it from NOS)');
    s.turn(3, s.bo); // the same Round, somebody else's Turn
    ok(await s.at(v, 'condition', { moving: true }));
    expect(await s.ram(v, s.bo, { front: true, lost: true }, RAM)).not.toHaveProperty('boost');
    s.turn(4, s.ann);
    expect(await s.ram(v, 100, { front: true }, RAM)).not.toHaveProperty('boost');
  });
  it('boosted, but not with the front: no dice of the plow', async () => {
    const s = await scene(2);
    const car = await s.built('Tin Car', 'Big Shovel', 'Whoosh Tank');
    await s.begin();
    const v = await s.drive(s.ann, car);
    s.turn(3, s.ann);
    ok(await s.at(s.ann, 'nos'));
    expect(await s.ram(v, 5, {}, RAM)).toMatchObject({ rolled: 13 });
  });
});

describe('a bike driven by Interface Plugs dodges for everybody on it', () => {
  /** Bo drives by plugs, Cy is the passenger with poor REF and no Evasion. */
  const bike = async (more: { plugs?: boolean; ref?: number; upgrade?: boolean } = {}) => {
    const s = await scene(2);
    const item = more.upgrade === false ? s.own('Scrap Bike') : await s.built('Scrap Bike', 'Brain Cable');
    await s.begin();
    const rider = more.ref === undefined ? s.bo : await s.npc('Slow', { stats: { REF: more.ref, DEX: 8, BODY: 6 } });
    const v = await s.drive(rider, item, { plugs: more.plugs ?? true });
    const pal = await s.npc('Pal', { stats: { REF: 4, DEX: 4, BODY: 6 }, skills: {} });
    ok(await s.at(pal, 'condition', { aboard: v }));
    return { s, item, v, pal, rider };
  };
  it('a shot at the passenger, the bike or the driver meets the Evasion of the driver', async () => {
    const { s, v, pal, rider } = await bike();
    for (const [target, steered] of [[pal, '[EXAMPLE] Bo'], [v, '[EXAMPLE] Bo'], [rider, undefined]] as const) {
      s.turn(target === pal ? 3 : target === v ? 4 : 5, s.ann);
      const r = await s.shot(target, [9, 4], { dodge: true }); // 8 + 6 + 9 = 23 against 18 + 4
      expect(r).toMatchObject({ target_id: target, attack: { hit: false, dv: 23 }, defense: { mode: 'dodge', stat: 8, skill: 6, total: 23 } });
      expect(r.defense.steered_by).toBe(steered);
    }
    const view = await s.view();
    const seen = (who: string) => view.combatants.find((c) => c.id === who)!.steered_by;
    expect([seen(pal)?.id, seen(v)?.id, seen(rider)]).toEqual([rider, rider, undefined]);
  });
  it('without plugs, without REF 8 or without the upgrade nobody steers out of it', async () => {
    for (const more of [{ plugs: false }, { ref: 7 }, { upgrade: false }]) {
      const { s, v, pal } = await bike(more);
      for (const target of [pal, v]) await expect(s.shot(target, [9, 4], { dodge: true })).rejects.toThrow(ENCOUNTER_ERRORS.DEFENDER_CANNOT_DODGE);
      expect((await s.view()).combatants.some((c) => c.steered_by)).toBe(false);
      expect((await s.blow(v, [4, 1, 1, 1])).defense).toMatchObject({ mode: 'none' });
    }
  });
  it('a Melee Attack is opposed, and at the weak point of a moving bike it has to beat DV13 too', async () => {
    const { s, v, pal } = await bike();
    expect(await s.blow(pal, [9, 4])).toMatchObject({ attack: { hit: false }, defense: { mode: 'opposed', total: 23, steered_by: '[EXAMPLE] Bo' } });
    s.turn(3, s.ann);
    // the driver rolls 1, then 10 off: 8 + 6 + 1 - 10 = 5; the attack 18 - 8 + 2 = 12 beats that, but not DV13
    expect(await s.blow(v, [1, 10, 2], { location: 'weak_point' })).toMatchObject({ attack: { hit: false, rollResult: 12, dv: 13 }, defense: { total: 5 } });
  });
  it('the chance in the window is that of the server', async () => {
    const { s, v, pal } = await bike();
    const view = await s.view();
    const who = (id: string) => view.combatants.find((c) => c.id === id)!;
    const odds = (target: string, more: object) => attackOdds(who(s.ann), who(target), { attackKind: 'melee', location: 'body', dodge: false, skill: 'Melee Weapon', level: 10, mode: 'single', ...more }, view.combatants, [], { status: null, own: null });
    expect(odds(pal, {})).toMatchObject({ bonus: 18, against: { bonus: 14 } });
    expect(odds(v, { location: 'weak_point' })).toMatchObject({ bonus: 10, against: { bonus: 14, floor: 13 } });
    expect(odds(v, { attackKind: 'ranged', dodge: true, dv: 13 })).toMatchObject({ against: { bonus: 14 } });
    expect(odds(v, { attackKind: 'ranged', dv: 13 })).toMatchObject({ against: { dv: 13 } });
  });
  it('with nothing said the shot only has its DV, and a hit on the passenger is theirs', async () => {
    const { s, pal, rider } = await bike();
    expect(await s.shot(pal, [4, 5, 4, 3])).toMatchObject({ attack: { hit: true }, defense: { mode: 'dv' }, hp_after: 48 });
    expect((await s.of(rider)).hp!.current).toBe(60);
  });
  it('a blast: one dodge for the bike and everybody on it, whoever said it and whatever else was said', async () => {
    const { s, v, pal, rider } = await bike();
    const all = [{ id: pal, dodge: true }, { id: rider, dodge: false, cover_hp: 1 }, { id: v, dodge: false }, { id: s.cy, dodge: false }];
    const r = await s.blast(all, [4, 9, 3, 3, 3, 4]); // the attack 22, the one dodge 23
    expect(r.targets.map((t) => [t.target_id, t.dodged ?? false, t.hp_after])).toEqual([[pal, true, 60], [rider, true, 60], [v, true, 20], [s.cy, false, 47]]);
    s.turn(3, s.ann);
    const caught = await s.blast(all.slice(0, 3), [4, 2, 3, 3, 3, 4]); // 16
    expect(caught.targets.map((t) => [t.hp_after, t.defense?.total])).toEqual([[47, 16], [47, 16], [7, 16]]);
  });
  it('a window the table says is open stays open when the bike swerves (#593)', async () => {
    const s = await scene(2);
    const item = await s.built('Scrap Bike', 'Brain Cable', 'Hard Glass');
    await s.begin();
    const v = await s.drive(s.bo, item, { plugs: true });
    ok(await s.at(s.cy, 'condition', { aboard: v }));
    const dice = [4, 2, 3, 3, 3, 4]; // the attack 22, the dodge 16
    const open = await s.blast([{ id: s.cy, dodge: true, no_glass: true }], [...dice]);
    expect(open.targets[0]).toMatchObject({ hp_after: 47, defense: { total: 16 } });
    expect(open.targets[0]).not.toHaveProperty('window');
    s.turn(3, s.ann);
    expect((await s.blast([{ id: s.cy, dodge: false, no_glass: true }, { id: v, dodge: true }], [...dice])).targets[0]).toMatchObject({ hp_after: 34 });
    s.turn(4, s.ann);
    expect((await s.blast([{ id: s.cy, dodge: true }], [...dice])).targets[0]).toHaveProperty('window');
  });
  it('nobody swerves out of what comes from the same bike', async () => {
    const { s, v, pal } = await bike();
    ok(await s.at(s.ann, 'condition', { aboard: v }));
    await expect(s.shot(pal, [9, 4], { dodge: true })).rejects.toThrow(ENCOUNTER_ERRORS.DEFENDER_CANNOT_DODGE);
  });
  it('the character steers for an NPC an NPC shoots at, as long as the plugs work', async () => {
    const s = await scene(2);
    await s.plugs();
    const item = await s.built('Scrap Bike', 'Brain Cable');
    await s.begin();
    const v = await s.drive(s.you, item, { plugs: true });
    ok(await s.at(s.cy, 'condition', { aboard: v }));
    const r = await s.shot(s.cy, [9, 1, 10], { dodge: true });
    expect(r).toMatchObject({ attack: { hit: false }, defense: { mode: 'dodge', stat: expect.any(Number), steered_by: '[EXAMPLE] Vex' } });
    const row = inventoryService.getInventory(s.me).find((i) => i.item_name === 'Interface Plugs')!;
    ok(await post(`/api/inventory/${s.me}/cyberware/${row.id}/shorted`, { on: true }));
    expect((await s.of(v)).steered_by).toBeUndefined();
    s.turn(3, s.ann);
    await expect(s.shot(v, [9, 4], { dodge: true })).rejects.toThrow(ENCOUNTER_ERRORS.DEFENDER_CANNOT_DODGE);
  });
  it('an injury of the passenger that takes their own dodge does not stop the driver, also when the GM plays the attacker', async () => {
    const { s, v, pal } = await bike();
    const leg = { name: '[EXAMPLE] Stuck', effect: 'You cannot dodge attacks.', description: '', severity: 'critical', healed: false };
    expect(cannotDodge([leg as never])).toBe(true);
    db.getDatabase().prepare('UPDATE encounter_combatants SET critical_injuries = ? WHERE id = ?').run(JSON.stringify([leg]), pal);
    const ask = (target: string) => db.getDatabase().prepare('UPDATE encounters SET enemy_turn = ? WHERE campaign_id = ?')
      .run(JSON.stringify({ id: randomUUID(), by: s.ann, round: 2, line: 'x', step: 'reaction', shot: 1, shots: [], intent: { act: 'attack', target, kind: 'ranged', weapon: 'x', distance: 5, area: 'body' } }), s.id);
    for (const target of [pal, v]) {
      ask(target);
      expect((await s.view()).enemy_turn?.reactions?.dodge, target === v ? 'bike' : 'passenger').toBe(true);
    }
  });
  it('a driver who sees it coming dodges for a passenger who does not; one who does not see it dodges for nobody', async () => {
    const s = await scene();
    const item = await s.built('Scrap Bike', 'Brain Cable');
    await s.begin();
    const v = await s.drive(s.bo, item, { plugs: true });
    ok(await s.at(s.cy, 'condition', { aboard: v }));
    const ambush = (victims: string[]) => db.getDatabase().prepare('UPDATE encounters SET ambush = ? WHERE campaign_id = ?').run(JSON.stringify({ ambushers: [s.ann], victims, alarm: false, held: [s.ann], killed: [] }), s.id);
    ambush([s.cy, s.bo]);
    await expect(s.shot(s.cy, [9, 4], { dodge: true })).rejects.toThrow(AMBUSH_ERRORS.UNSEEN);
    ambush([s.cy]);
    expect(await s.shot(s.cy, [9, 4], { dodge: true })).toMatchObject({ attack: { hit: false }, defense: { mode: 'dodge', steered_by: '[EXAMPLE] Bo' } });
  });
});

it('a full board: the vehicle started there has no row, and its driver is in no other one', async () => {
  const s = await scene();
  const car = await s.built('Tin Car', 'Tack Rope');
  await s.begin();
  const van = await s.van('Van', null);
  ok(await s.at(s.ann, 'condition', { aboard: van }));
  for (let n = (await s.view()).combatants.length; n < 30; n++) await s.npc(`Extra ${n}`);
  ok(await s.at(s.ann, 'start-vehicle', { inventory_id: car }));
  const ann = await s.of(s.ann);
  expect([ann.driving?.item, ann.aboard]).toEqual([car, undefined]);
  expect(workProblem({ item: car, seat: 'driver' }, ann, (await s.view()).combatants)).toBe(GUNNER_ERRORS.MOVING);
  expect(workProblem({ item: car, seat: 'passenger' }, ann, (await s.view()).combatants)).toBe(GUNNER_ERRORS.DRIVES);
});

describe('a spike strip', () => {
  /** Ann drives the character's car with strips, Bo and Cy follow in vans. */
  const chase = async (strips = 1) => {
    const s = await scene(2);
    const car = await s.built('Tin Car', ...Array<string>(strips).fill('Tack Rope'));
    await s.begin();
    const v = await s.drive(s.ann, car);
    const [b, c] = [await s.van('Van B', s.bo), await s.van('Van C', s.cy)];
    s.turn(3, s.ann);
    return { s, car, v, b, c };
  };
  it('each driver makes the check; who fails takes the dice to the weak point, twice what passes the SP', async () => {
    const { s, car, v, b, c } = await chase(2);
    const r = await s.lay(s.ann, [b, c], [3, 5, 4, 4]); // 8 + 4 + 3 = 15 is no more than DV15: 9 - 4 = 5, twice; then 16
    expect(r).toMatchObject({ dv: 15, skill: 'Cart Steering', left: 1, targets: [{ id: b, driver: '[EXAMPLE] Bo', check: { total: 15, passed: false }, rolled: 9, left: 40 }, { id: c, check: { total: 16, passed: true }, left: 50 }] });
    expect([(await s.of(b)).hp!.current, (await s.of(c)).hp!.current, (await s.of(s.bo)).hp!.current]).toEqual([40, 50, 60]);
    expect((await s.of(v)).vehicle!.kit!.strips).toEqual({ left: 1, total: 2, dv: 15 });
    expect(s.kit(car)!.strips!.left).toBe(1);
    expect((await s.of(s.ann)).turn_action).not.toBeNull();
    expect(((await s.world()).vehicles_done as { text: string }[]).at(-1)!.text).toContain('1 of 2 vehicles drive over it');
    await expect(s.lay(s.ann, [b], [])).rejects.toThrow(ATTACK_ERRORS.USED);
    expect(s.kit(car)!.strips!.left).toBe(1); // refused: the strip is still there
  });
  it('who it cannot be laid for, each without cost', async () => {
    const { s, car, v, b, c } = await chase();
    const still = await s.van('Parked', null);
    const dim = await s.npc('Dim', { stats: { DEX: 5 } });
    const odd = await s.van('Odd', null);
    ok(await s.at(dim, 'condition', { aboard: odd }));
    s.turn(3, dim);
    ok(await s.at(dim, 'start-vehicle', { vehicle_id: odd }));
    s.turn(3, s.ann);
    for (const [target, why] of [[v, S.ITSELF], [s.bo, V.NOT_A_VEHICLE], [still, S.STANDS], [odd, S.STAT]] as const) expect(await said(s.http(s.ann, [b, target])), why).toEqual([409, why]);
    ok(await s.at(still, 'condition', { moving: true }));
    expect(await said(s.http(s.ann, [still]))).toEqual([409, S.NO_DRIVER]);
    expect((await s.http(s.ann, [randomUUID()])).status).toBe(404);
    expect(await said(s.http(s.cy, [b]))).toEqual([409, K.NO_STRIPS]);
    expect(await said(s.http(dim, [b]))).toEqual([409, K.NO_STRIPS]);
    for (const [who, targets, more] of [[s.ann, []], [s.ann, [b, b.toUpperCase()]], [s.ann, b], ['x', [b]], [s.ann, ['x']], [s.ann, [b], { dv: 1 }], [s.ann, Array.from({ length: 31 }, () => randomUUID())]] as [unknown, unknown, object?][]) expect(await said(s.http(who, targets, more))).toEqual([400, S.INVALID]);
    expect([s.kit(car)!.strips!.left, (await s.of(s.ann)).turn_action?.round === 3, (await s.of(c)).hp!.current]).toEqual([1, false, 50]);
    ok(await s.http(s.ann, [b]));
    s.turn(4, s.ann);
    expect(await said(s.http(s.ann, [b]))).toEqual([409, K.STRIPS_EMPTY]);
  });
  it('a spare goes in while it stands still, with the character\'s Action in a fight; two at once use one', async () => {
    const { s, car, v, b } = await chase(2);
    const spare = 'Spare Spike Strip (Tack Rope)';
    ok(await s.http(s.ann, [b]));
    s.turn(4, s.you);
    expect(await said(s.reload(car))).toEqual([409, K.MOVING]);
    ok(await s.at(v, 'condition', { moving: false }));
    expect(await said(s.reload(car))).toEqual([409, K.NO_SPARE]);
    s.own(spare, 'gear', 1, { dropped: true });
    expect(await said(s.reload(car))).toEqual([409, K.NO_SPARE]);
    s.own(spare, 'gear', 2);
    expect(await said(s.reload(car, { more: 1 }))).toEqual([400, K.INVALID]);
    expect((await Promise.all([s.reload(car), s.reload(car)])).map((r) => r.status).sort()).toEqual([200, 409]);
    expect([s.kit(car)!.strips!.left, s.count(spare), (await s.of(v)).vehicle!.kit!.strips!.left]).toEqual([2, 2, 2]);
    expect((await s.of(s.you)).turn_action).not.toBeNull();
    s.turn(5, s.you);
    expect(await said(s.reload(car))).toEqual([409, K.LOADED]);
    s.control();
    expect((await s.reload(car)).status).toBe(409);
  });
  it('the spare is in the Market for the price of the text, and only the catalog knows it', async () => {
    const s = await scene();
    const key = 'gear:spare spike strip (tack rope)';
    expect(gameDataService.getItemByKey(key)!.item).toMatchObject({ cost: 7, availability: 'cheap', category: 'Vehicle Supplies' });
    ok(await post(`/api/inventory/${s.me}/checkout`, { source: 'street', items: [{ itemKey: key, quantity: 2 }] }), 201);
    expect(s.count('Spare Spike Strip (Tack Rope)')).toBe(2);
    expect((await s.reload(s.own('Tin Car'))).body.error).toBe(K.NO_STRIPS);
  });
  it('the same dice come again after an undo, and the strip and the SDP are back', async () => {
    const s = await scene(2);
    const car = await s.built('Tin Car', 'Tack Rope');
    await s.begin();
    await s.drive(s.ann, car);
    const [b, c] = [await s.van('Van B', s.bo), await s.van('Van C', s.cy)];
    db.getDatabase().prepare("UPDATE encounter_combatants SET stats = '{\"REF\":1}', skills = '{}' WHERE id IN (?, ?)").run(s.bo, s.cy); // so that both nearly always fail
    do await s.next(); while ((await s.view()).round !== 3 || (await s.view()).active_combatant_id !== s.ann);
    const once = ok(await s.http(s.ann, [b, c])).body as SpikeResult;
    ok(await s.undo());
    expect([s.kit(car)!.strips!.left, (await s.of(b)).hp!.current]).toEqual([1, 50]);
    expect((ok(await s.http(s.ann, [c])).body as SpikeResult).targets).toEqual(once.targets.slice(1)); // whoever else was behind
  });
});
