// #594: weapons on a vehicle, through the real app and SQLite (Core Rulebook PDF p.164-165). Invented [EXAMPLE] data (`GUN_ROWS`): a Hood
// Burster (24 rounds, Autofire only), a Hood Tube (two rockets), a Hood Torch, a Hood Blade and a Roof Ring, which is a mount.
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import path from 'path';
import { randomUUID } from 'crypto';
import { app, campaignManager, combatService, db, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { updateJson } from '../utils/json.js';
import type { WorldState } from '../../shared/types/world.js';
import { SYNTHETIC_CORE, SYN_RANGE_TABLE, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { GUN_AMMO, GUN_ROWS, GUN_WEAPONS } from '../../shared/data/__fixtures__/vehicleWeapons.js';
import { DEFENCE_ROWS } from '../../shared/data/__fixtures__/vehicleDefences.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { WEAPON_ERRORS } from '../../shared/combat/combatants.js';
import { ATTACK_ERRORS } from '../../shared/combat/attackAction.js';
import { CLOSE_ERRORS } from '../../shared/combat/closeCombat.js';
import { EXOTIC_ERRORS } from '../../shared/combat/exoticRules.js';
import { FIRE_ERRORS } from '../../shared/combat/fireModes.js';
import { GUNNER_ERRORS as P } from '../../shared/combat/vehicleGunner.js';
import { MAGAZINE_ERRORS } from '../../shared/data/magazine.js';
import { VEHICLE_WEAPON_ERRORS as W } from '../../shared/data/vehicleWeapons.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';
import { attackOdds, type OddsAttack, type OwnFacts } from '../../renderer/lib/attackOdds.js';
import { reloadProblem, rideWeapons } from '../../renderer/lib/rideWeapons.js';
import { attackSkillLevel, skillLookupFromMap } from '../../shared/combat/combatants.js';
import { sumModifiers } from '../../shared/dice/modifiers.js';
import type { AreaAttackResult, CombatResult, CombatStatus, CombatantView, EncounterView, InventoryWeaponStatus } from '../../shared/types/combat.js';

beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    vehicles: [{ name: 'Tin Car', category: 'Ground Vehicle', cost: 90, availability: 'everyday', description: '[EXAMPLE]', sdp: 40, seats: 4, combat_move: 30 }],
    weapons: [...SYNTHETIC_CORE.weapons, ...GUN_WEAPONS],
    ammunition: [...SYNTHETIC_CORE.ammunition, ...GUN_AMMO],
    'range-table': [
      ...SYN_RANGE_TABLE, { name: '[EXAMPLE] rocket range', mode: 'single', weapon: 'Rocket Launcher', bands: [{ from: 0, to: 99, dv: 10 }] },
      { name: '[EXAMPLE] coil range', mode: 'single', weapon: 'Coil', bands: [{ from: 0, to: 99, dv: 10 }] },
    ],
    economy: [...SYNTHETIC_CORE.economy, ...GUN_ROWS, ...DEFENCE_ROWS.filter((r) => r.name === 'Hard Glass')],
  } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: unknown = {}) => request(app).post(url).send(body as object);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
const seq = (...dice: number[]) => () => { const d = dice.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; };

async function garage(role = 'Solo', more: object = {}) {
  const lib = ok(await post('/api/characters', { data: { name: '[EXAMPLE] Vex', role, ...legalBuild({ LUCK: 6 }), cyberware: [], gear: [], weapons: [], ...more } }), 201).body;
  const id = (await campaignManager.create({ name: '[EXAMPLE] Garage', tone: 'gritty' })).id;
  await campaignManager.assignCharacter(id, lib.data, lib.id);
  const me = campaignManager.getCampaignCharacterId(id)!;
  const sql = db.getDatabase();
  const own = (name: string, category: string, { data = {}, equipped = 0, quantity = 1 }: { data?: object; equipped?: number; quantity?: number } = {}) => {
    const item = randomUUID();
    sql.prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, ?, ?, ?, ?, ?, 90, 'now', ?, NULL)`).run(item, me, `${category}:${name.toLowerCase()}`, name, category, JSON.stringify(data), quantity, equipped);
    return item;
  };
  const rounds = (name: string, ammo_type: string, quantity = 4, per = 10) => own(name, 'ammunition', { data: { ammo_type, rounds_per_unit: per }, quantity });
  const fit = async (car: string, part: string, body: object = {}) => {
    const item = own(part, 'gear');
    ok(await post(`/api/inventory/${me}/vehicles/${car}/upgrade`, { item_id: item, ...body }));
    return item;
  };
  const car = own('Tin Car', 'vehicles');
  const rows = () => inventoryService.getInventory(me);
  const file = path.join(getDataDir(), 'campaigns', id, 'world-state.json');
  return {
    id, me, car, own, rounds, fit, rows,
    row: (item: string) => rows().find((r) => r.id === item)!,
    data: (item: string) => JSON.parse(rows().find((r) => r.id === item)!.item_data),
    mark: (item: string, data: object) => sql.prepare('UPDATE character_inventory SET item_data = json_patch(item_data, ?) WHERE id = ?').run(JSON.stringify(data), item),
    inside: (gun: string) => rows().filter((r) => r.item_category === 'ammunition' && JSON.parse(r.item_data).in_weapon === gun).reduce((n, r) => n + r.quantity * JSON.parse(r.item_data).rounds_per_unit, 0),
    reload: (gun: string, item_id: string | null, body: object = {}) => post(`/api/inventory/${me}/weapons/${gun}/reload`, { item_id, ...body }),
    mount: (mount_id: string, weapon_id: string | null, body: object = {}) => post(`/api/inventory/${me}/vehicles/${car}/mount`, { mount_id, weapon_id, ...body }),
    gift: (weapon: unknown) => post(`/api/inventory/${me}/vehicles/${car}/gift`, { weapon }),
    gun: async (item: string) => (ok(await request(app).get(`/api/game/combat-status/${id}`)).body.weapons as InventoryWeaponStatus[]).find((w) => w.inventory_id === item),
    edit: (f: (w: WorldState) => WorldState) => updateJson<WorldState>(file, f, {} as WorldState, getDataDir()),
  };
}
type Garage = Awaited<ReturnType<typeof garage>>;

/** Ann, Bo and the character in a fight with the car on the board. `turn`: whose Turn it is in Round 1. */
async function fight(g: Garage, turn?: 'you' | 'ann') {
  const e = ok(await post('/api/game/encounter', { campaign_id: g.id }), 201).body.encounter as EncounterView;
  const url = `/api/game/encounter/${g.id}`;
  const npc = async (name: string, more: object = {}) => ok(await post(`${url}/combatants`, { name: `[EXAMPLE] ${name}`, hp_max: 60, stats: { INT: 5, REF: 8, DEX: 8, TECH: 5, BODY: 6, MOVE: 5, WILL: 5 }, skills: { 'Shoulder Arms': 9, 'Heavy Weapons': 9, Autofire: 9, 'Melee Weapon': 9 }, ...more }), 201).body.combatant.id as string;
  const you = e.combatants.find((c) => c.kind === 'player')!.id;
  const [ann, bo] = [await npc('Ann'), await npc('Bo')];
  const car = (ok(await post(`${url}/vehicles`, { inventory_id: g.car }), 201).body.combatant as CombatantView).id;
  const sql = db.getDatabase();
  if (turn) {
    for (const [who, n] of [[you, 80], [ann, 70], [bo, -50]] as const) sql.prepare('UPDATE encounter_combatants SET initiative = ? WHERE id = ?').run(n, who);
    sql.prepare('UPDATE encounters SET round = 1, active_combatant_id = ? WHERE id = ?').run(turn === 'you' ? you : ann, e.id);
  }
  const view = async () => ok(await request(app).get(url)).body.encounter as EncounterView;
  const at = (who: string, act: string, body: unknown = {}) => post(`${url}/combatants/${who}/${act}`, body);
  const base = { encounterId: e.id, location: 'body' as const, dodge: false, modifiers: [] };
  return {
    e, url, you, ann, bo, car, npc, view, at,
    of: async (who: string) => (await view()).combatants.find((c) => c.id === who)!,
    sit: async (who: string) => { ok(await at(who, 'condition', { aboard: car })); },
    drive: async (who: string, moving = true) => { ok(await at(who, 'start-vehicle', { inventory_id: g.car })); if (!moving) ok(await at(car, 'condition', { moving: false })); },
    shoot: (attackerId: string, weaponInventoryId: string, dice: number[], more: object = {}): Promise<CombatResult> =>
      combatService.resolveAttack(g.id, { ...base, attackerId, targetId: bo, attackKind: 'ranged', distance: 0, weaponInventoryId, ...more } as never, seq(...dice)),
    burst: (attackerId: string, weaponInventoryId: string, dice: number[], more: object = {}): Promise<CombatResult> =>
      combatService.resolveAttack(g.id, { ...base, attackerId, targetId: bo, attackKind: 'ranged', distance: 0, fireMode: 'autofire', weaponInventoryId, ...more } as never, seq(...dice)),
    area: (attackerId: string, weaponInventoryId: string, mode: string, targets: object[], dice: number[]): Promise<AreaAttackResult> =>
      combatService.areaAttack(g.id, { mode, attackerId, targets, weaponInventoryId, distance: 5, modifiers: [], encounterId: e.id } as never, seq(...dice)) as Promise<AreaAttackResult>,
    attack: (attacker_id: string, more: object) => post('/api/game/attack', { campaign_id: g.id, encounter_id: e.id, attacker_id, target_id: bo, attack_kind: 'ranged', distance: 0, ...more }),
  };
}
const refused = async (run: Promise<unknown>) => run.then(() => 'nothing', (err: Error) => err.message);

const equip = (g: Garage, item: string) => request(app).patch(`/api/inventory/${g.me}/items/${item}`).send({ equipped: true });

describe('fitting', () => {
  it('points where the player says, first way by itself, and only where its text allows', async () => {
    const g = await garage();
    const [torch, tube] = [await g.fit(g.car, 'Hood Torch', { facing: 'side' }), await g.fit(g.car, 'Hood Tube')];
    expect([g.data(torch).facing, g.data(tube).facing]).toEqual(['side', 'front']);
    const url = `/api/inventory/${g.me}/vehicles/${g.car}/upgrade`;
    expect(await said(post(url, { item_id: g.own('Hood Burster', 'gear'), facing: 'back' }))).toEqual([400, W.FACING]);
    expect(await said(post(url, { item_id: g.own('Tin Horn', 'gear'), facing: 'front' }))).toEqual([400, W.FACING]);
    for (const body of [{ item_id: torch, family: 'Hood Torch' }, { item_id: torch, facing: 'up' }, { facing: 'front' }]) ok(await post(url, body), 400);
  });
  it('is listed with what it is, empty, in no hand', async () => {
    const g = await garage();
    const burster = await g.fit(g.car, 'Hood Burster');
    g.rounds('Basic Ammunition', 'rifle');
    expect(await g.gun(burster)).toMatchObject({
      name: 'Hood Burster', vehicle: { item: g.car, name: 'Tin Car', seat: 'driver', facing: 'front' }, equipped: false, kind: 'ranged', skill: 'Shoulder Arms', damage: '3d6', quality: 'standard',
      autofire: 3, limits: { autofire_only: true }, rounds: { count: 0, size: 24 }, empty: true, loads: [{ rounds: 40 }],
    });
    expect((await g.gun(burster))!.suppressive).toBeUndefined();
    expect(await g.gun(await g.fit(g.car, 'Tin Horn'))).toBeUndefined();
  });
  it('takes no attachments and is never worn', async () => {
    const g = await garage();
    const burster = await g.fit(g.car, 'Hood Burster');
    expect((await post(`/api/inventory/${g.me}/weapons/${burster}/attach`, { item_id: g.own('Rail Clip', 'weapon-attachments') })).status).toBe(404);
    expect((await equip(g, burster)).status).toBe(400);
    expect(g.row(burster).equipped).toBe(0);
  });
});

describe('the driver', () => {
  it('fires an onboard weapon with their Action and its rounds; only Autofire for the burster', async () => {
    const g = await garage();
    const burster = await g.fit(g.car, 'Hood Burster');
    ok(await g.reload(burster, g.rounds('Basic Ammunition', 'rifle')));
    expect(g.inside(burster)).toBe(24);
    const f = await fight(g);
    expect(await refused(f.burst(f.you, burster, []))).toBe(P.DRIVER);
    await f.sit(f.you);
    expect(await refused(f.burst(f.you, burster, []))).toBe(P.DRIVER);
    await f.drive(f.you);
    expect(await refused(f.shoot(f.you, burster, []))).toBe(EXOTIC_ERRORS.AUTOFIRE_ONLY);
    expect(await refused(f.area(f.you, burster, 'suppressive', [{ id: f.bo, dodge: false }], []))).toBe(FIRE_ERRORS.NO_SUPPRESSIVE);
    const r = await f.burst(f.you, burster, [1, 9, 2, 3, 3, 2, 3]);
    expect(r).toMatchObject({ attack: { hit: false }, autofire: { rounds: 10, max: 3 }, ammo: { left: 14 } });
    expect(g.inside(burster)).toBe(14);
  });
  it('counts as the whole Attack Action, and a wreck fires nothing', async () => {
    const g = await garage();
    const burster = await g.fit(g.car, 'Hood Burster');
    ok(await g.reload(burster, g.rounds('Basic Ammunition', 'rifle')));
    const f = await fight(g);
    await f.sit(f.you);
    await f.drive(f.you);
    db.getDatabase().prepare('UPDATE encounters SET round = 1, active_combatant_id = ? WHERE id = ?').run(f.you, f.e.id);
    await f.burst(f.you, burster, [1, 9, 2, 3, 3, 2, 3]);
    expect(await refused(f.burst(f.you, burster, []))).toBe(ATTACK_ERRORS.USED);
    expect(g.inside(burster)).toBe(14);
    ok(await post('/api/game/vehicle-damage', { campaign_id: g.id, inventory_id: g.car, amount: 40 }));
    expect(await refused(f.burst(f.you, burster, []))).toBe(P.WRECK);
  });
  it('is not reloaded while the vehicle moves, and is when it stands', async () => {
    const g = await garage();
    const [burster, lots] = [await g.fit(g.car, 'Hood Burster'), g.rounds('Basic Ammunition', 'rifle')];
    const f = await fight(g);
    await f.sit(f.you);
    await f.drive(f.you);
    expect(await said(g.reload(burster, lots))).toEqual([409, P.MOVING]);
    expect((await f.of(f.you)).no_action).toBeFalsy();
    ok(await f.at(f.car, 'condition', { moving: false }));
    ok(await g.reload(burster, lots));
    ok(await f.at(f.car, 'condition', { moving: true }));
    expect(await said(g.reload(burster, null))).toEqual([409, P.MOVING]);
  });
  it('a rocket pod is a blast out of its own drum; a torch fires shells; a blade is a Melee Attack', async () => {
    const g = await garage();
    const [tube, torch, blade] = [await g.fit(g.car, 'Hood Tube'), await g.fit(g.car, 'Hood Torch'), await g.fit(g.car, 'Hood Blade')];
    ok(await g.reload(tube, g.rounds('Tin Rockets', 'rocket', 5, 1)));
    ok(await g.reload(torch, g.rounds('Tin Shells', 'shell')));
    expect([g.inside(tube), g.inside(torch)]).toEqual([2, 3]);
    const f = await fight(g);
    await f.sit(f.you);
    await f.drive(f.you);
    expect(await refused(f.shoot(f.you, tube, []))).toBe(FIRE_ERRORS.BLAST_ONLY);
    const r = await f.area(f.you, tube, 'blast', [{ id: f.bo, dodge: false }], [9, 1, 2, 3, 4, 5, 5]);
    expect(r).toMatchObject({ area: 'blast', attack: { hit: true }, damage_rolls: [1, 2, 3, 4, 5, 5], ammo: { left: 1 } });
    expect((await f.area(f.you, torch, 'shell', [{ id: f.bo, dodge: false }], [1, 9, 2, 3, 3, 2, 3])).ammo).toMatchObject({ left: 2 });
    const hit = await f.shoot(f.you, blade, [2, 9, 2, 3, 3, 2], { attackKind: 'melee', distance: undefined });
    expect(hit).toMatchObject({ attack: { hit: true }, damage: { raw_damage: 10 } });
    expect(await refused(f.shoot(f.you, blade, [], { attackKind: 'thrown' }))).toBe(WEAPON_ERRORS.NOT_THROWN);
  });
  it('a shorted weapon fires nothing', async () => {
    const g = await garage();
    const blade = await g.fit(g.car, 'Hood Blade');
    const f = await fight(g);
    await f.sit(f.you);
    await f.drive(f.you);
    g.mark(blade, { shorted: {} });
    expect(await refused(f.shoot(f.you, blade, [], { attackKind: 'melee', distance: undefined }))).toBe(WEAPON_ERRORS.SHORTED);
  });
});

describe('the mount', () => {
  const ready = async (weapon = 'Tin Rifle', data: object = {}) => {
    const g = await garage();
    const [ring, gun] = [await g.fit(g.car, 'Roof Ring'), g.own(weapon, 'weapons', { data, equipped: 1 })];
    return { g, ring, gun };
  };
  it('takes one two-handed ranged weapon out of the hand, and gives it back into the inventory', async () => {
    const { g, ring, gun } = await ready();
    ok(await g.mount(ring, gun));
    expect([g.row(gun).equipped, g.data(gun).on_mount]).toEqual([0, ring]);
    expect(await g.gun(gun)).toMatchObject({ vehicle: { item: g.car, seat: 'passenger' }, equipped: false });
    expect(await said(g.mount(ring, g.own('Tin Rifle', 'weapons')))).toEqual([409, W.MOUNT_TAKEN]);
    expect(await said(equip(g, gun))).toEqual([409, W.ON_MOUNT]);
    expect((await post(`/api/inventory/${g.me}/sell`, { inventoryId: gun, route: 'discard' })).body.error).toBe(W.ON_MOUNT);
    ok(await g.mount(ring, null));
    expect(g.data(gun)).not.toHaveProperty('on_mount');
    expect(await said(g.mount(ring, null))).toEqual([409, W.MOUNT_EMPTY]);
  });
  it('refuses what does not go there', async () => {
    const { g, ring, gun } = await ready();
    const torch = await g.fit(g.car, 'Hood Torch');
    expect(await said(g.mount(torch, gun))).toEqual([409, W.NO_MOUNT]);
    for (const [name, category] of [['Tin Pistol', 'weapons'], ['Great Fan', 'weapons'], ['Tin Horn', 'gear']]) expect(await said(g.mount(ring, g.own(name, category)))).toEqual([400, W.TWO_HANDED]);
    expect(await said(g.mount(ring, g.own('Tin Rifle', 'weapons', { data: { dropped: true } })))).toEqual([409, MAGAZINE_ERRORS.ON_THE_GROUND]);
    expect((await g.mount(ring, randomUUID())).status).toBe(404);
    expect((await post(`/api/inventory/${g.me}/vehicles/${gun}/mount`, { mount_id: ring, weapon_id: gun })).status).toBe(404);
    for (const body of [{}, { mount_id: ring }, { mount_id: 'x', weapon_id: null }, { mount_id: ring, weapon_id: gun, more: 1 }]) expect(await said(post(`/api/inventory/${g.me}/vehicles/${g.car}/mount`, body))).toEqual([400, W.INVALID]);
    expect(await said(g.mount(ring, gun, { combatant_id: randomUUID() }))).toEqual([400, W.NO_FIGHT]);
  });
  it('splits one off a stack', async () => {
    const g = await garage();
    const [ring, guns] = [await g.fit(g.car, 'Roof Ring'), g.own('Tin Rifle', 'weapons', { quantity: 3 })];
    ok(await g.mount(ring, guns));
    expect(g.rows().filter((r) => r.item_name === 'Tin Rifle').map((r) => [r.quantity, JSON.parse(r.item_data).on_mount ?? null]).sort()).toEqual([[1, ring], [2, null]]);
  });
  it('a passenger fires and reloads it on the move; the driver and whoever is outside do not', async () => {
    const { g, ring, gun } = await ready();
    const lots = g.rounds('Basic Ammunition', 'rifle');
    ok(await g.reload(gun, lots));
    ok(await g.mount(ring, gun));
    const f = await fight(g);
    expect(await refused(f.shoot(f.you, gun, []))).toBe(P.PASSENGER);
    await f.sit(f.ann);
    await f.drive(f.ann);
    expect(await said(g.reload(gun, null))).toEqual([409, P.INSIDE]);
    await f.sit(f.you);
    const r = await f.shoot(f.you, gun, [1, 9, 2, 3, 3, 2, 3], { distance: 0 });
    expect(r.ammo).toMatchObject({ left: 19 });
    ok(await g.reload(gun, lots));
    expect(g.inside(gun)).toBe(20);
    ok(await f.at(f.you, 'condition', { aboard: f.car, outside: true }));
    expect(await refused(f.shoot(f.you, gun, []))).toBe(P.PASSENGER);
    expect(await refused(f.burst(f.ann, gun, []))).toBe(P.PASSENGER); // the driver
  });
  it('carries a heavy weapon for somebody too weak, whose reload takes its two Actions', async () => {
    const { g, ring, gun } = await ready('Tin Coil');
    const lots = g.rounds('Basic Ammunition', 'rifle');
    ok(await g.mount(ring, gun));
    const f = await fight(g, 'you');
    await f.sit(f.you);
    expect(ok(await g.reload(gun, lots)).body.reload).toEqual({ done: 1, of: 2 });
    await g.edit(({ meat_turn_key: _taken, ...w }) => w as WorldState); // as if the next Round had come
    db.getDatabase().prepare('UPDATE encounter_combatants SET turn_action = NULL WHERE id = ?').run(f.you);
    ok(await g.reload(gun, lots));
    db.getDatabase().prepare('UPDATE encounter_combatants SET turn_action = NULL WHERE id = ?').run(f.you);
    expect(g.inside(gun)).toBe(4);
    expect((await f.shoot(f.you, gun, [1, 9, 2, 3, 3, 2, 3])).ammo).toMatchObject({ left: 3 });
  });
  it('mounting is an Action in a fight, and a refused one costs none', async () => {
    const { g, ring, gun } = await ready();
    const f = await fight(g, 'you');
    expect(await said(g.mount(ring, g.own('Tin Pistol', 'weapons')))).toEqual([400, W.TWO_HANDED]);
    ok(await g.mount(ring, gun));
    expect((await f.of(f.you)).turn_action).not.toBeNull();
    expect(await said(g.mount(ring, null))).toEqual([409, 'You already took your Meat Action this Turn.']);
    expect(g.data(gun).on_mount).toBe(ring);
  });
  it('a Poor one jams there and is cleared there', async () => {
    const { g, ring, gun } = await ready('Tin Rifle', { quality: 'poor' });
    ok(await g.reload(gun, g.rounds('Basic Ammunition', 'rifle')));
    ok(await g.mount(ring, gun));
    const f = await fight(g);
    await f.sit(f.you);
    expect(await f.shoot(f.you, gun, [1, 9, 2, 3, 3, 2, 3])).toMatchObject({ weapon_jammed: true, jammed_inventory_id: gun });
    expect(await refused(f.shoot(f.you, gun, []))).toBe(WEAPON_ERRORS.JAMMED);
    expect(ok(await post('/api/game/clear-jam', { campaign_id: g.id, inventory_id: gun })).body.was_jammed).toBe(true);
    expect(g.data(gun).on_mount).toBe(ring);
  });
});

describe('somebody else in the vehicle', () => {
  const armed = async (turn?: 'you' | 'ann') => {
    const g = await garage();
    const [burster, tube, ring] = [await g.fit(g.car, 'Hood Burster'), await g.fit(g.car, 'Hood Tube'), await g.fit(g.car, 'Roof Ring')];
    const gun = g.own('Tin Rifle', 'weapons', { data: { quality: 'poor' } });
    const lots = g.rounds('Basic Ammunition', 'rifle', 9);
    for (const w of [burster, gun]) ok(await g.reload(w, lots));
    ok(await g.reload(tube, g.rounds('Tin Rockets', 'rocket', 5, 1)));
    ok(await g.mount(ring, gun));
    return { g, burster, tube, ring, gun, lots, f: await fight(g, turn) };
  };
  it('fires with their own STAT and Skill and the rounds of the vehicle', async () => {
    const { g, burster, tube, gun, f } = await armed();
    await f.sit(f.ann);
    await f.drive(f.ann);
    const r = await f.burst(f.ann, burster, [1, 9, 2, 3, 3, 2, 3]);
    expect(r).toMatchObject({ attacker_id: f.ann, attack: { stat: 8, skill: 9 }, ammo: { left: 14 } });
    expect(await refused(f.burst(f.ann, gun, []))).toBe(P.PASSENGER);
    expect((await f.area(f.ann, tube, 'blast', [{ id: f.you, dodge: false }], [9, 1, 2, 3, 4, 5, 5])).targets[0]).toMatchObject({ target_kind: 'player' });
    expect(g.inside(tube)).toBe(1);
  });
  it('jams the vehicle’s weapon, not their own, which does not matter here; clearing it is their Action', async () => {
    const { g, gun, f } = await armed('ann');
    await f.sit(f.ann);
    ok(await request(app).patch(`${f.url}/combatants/${f.ann}`).send({ weapon_quality: { ranged: 'poor' } }));
    db.getDatabase().prepare(`UPDATE encounter_combatants SET weapons = json_patch(weapons, '{"ranged":{"jammed":true}}') WHERE id = ?`).run(f.ann);
    expect(await f.shoot(f.ann, gun, [1, 9, 2, 3, 3, 2, 3])).toMatchObject({ weapon_jammed: true, jammed_inventory_id: gun });
    expect(await said(post('/api/game/clear-jam', { campaign_id: g.id, inventory_id: gun, combatant_id: f.ann }))).toEqual([409, ATTACK_ERRORS.USED]);
    db.getDatabase().prepare('UPDATE encounter_combatants SET turn_action = NULL WHERE id = ?').run(f.ann);
    expect(ok(await post('/api/game/clear-jam', { campaign_id: g.id, inventory_id: gun, combatant_id: f.ann })).body.was_jammed).toBe(true);
    expect((await f.of(f.ann)).weapons!.ranged.jammed).toBe(true);
    expect(await refused(f.shoot(f.ann, gun, []))).toBe(ATTACK_ERRORS.USED);
  });
  it('reloads and mounts only inside, with their own Action; the character keeps theirs', async () => {
    const { g, ring, gun, lots, f } = await armed('ann');
    expect(await said(g.reload(gun, null, { combatant_id: f.ann }))).toEqual([409, P.INSIDE]);
    await f.sit(f.ann);
    ok(await g.reload(gun, null, { combatant_id: f.ann }));
    expect(await said(g.reload(gun, lots, { combatant_id: f.ann }))).toEqual([409, ATTACK_ERRORS.USED]);
    expect(await refused(f.shoot(f.ann, gun, []))).toBe(MAGAZINE_ERRORS.EMPTY);
    expect(g.inside(gun)).toBe(0);
    db.getDatabase().prepare('UPDATE encounter_combatants SET turn_action = NULL WHERE id = ?').run(f.ann);
    ok(await g.mount(ring, null, { combatant_id: f.ann }));
    db.getDatabase().prepare('UPDATE character_inventory SET equipped = 1 WHERE id = ?').run(gun);
    db.getDatabase().prepare('UPDATE encounter_combatants SET turn_action = NULL WHERE id = ?').run(f.ann);
    expect(await said(g.mount(ring, gun, { combatant_id: f.ann }))).toEqual([409, W.IN_HAND]); // out of the character's hand
    db.getDatabase().prepare('UPDATE character_inventory SET equipped = 0 WHERE id = ?').run(gun);
    ok(await g.mount(ring, gun, { combatant_id: f.ann }));
    expect(db.getDatabase().prepare('SELECT turn_action FROM encounter_combatants WHERE id = ?').get(f.you)).toEqual({ turn_action: null });
  });
  it('a gun that comes off its mount while the reload waits is no longer theirs to reload', async () => {
    const { g, ring, gun, lots, f } = await armed('ann');
    await f.sit(f.ann);
    const late = refused(combatService.workAs(g.id, f.ann, () => inventoryService.vehicleWeaponOf(g.me, gun), () => inventoryService.reloadWeapon(g.me, gun, lots)));
    inventoryService.mountWeapon(g.me, g.car, ring, null); // before the queue of the world state gets to it
    expect(await late).toBe(W.NPC_WORK);
    expect(db.getDatabase().prepare('SELECT turn_action FROM encounter_combatants WHERE id = ?').get(f.ann)).toEqual({ turn_action: null });
  });
  it('touches nothing else of the character', async () => {
    const { g, burster, gun, f } = await armed();
    const pistol = g.own('Tin Pistol', 'weapons', { equipped: 1 });
    await f.sit(f.ann);
    await f.drive(f.ann);
    for (const id of [pistol, randomUUID(), g.car]) expect(await said(f.attack(f.ann, { weapon_inventory_id: id }))).toEqual([400, WEAPON_ERRORS.NPC_ATTACKER]);
    expect(await said(f.attack(f.ann, { weapon_inventory_id: burster, drug_inventory_id: randomUUID(), fire_mode: 'autofire' }))).toEqual([400, WEAPON_ERRORS.NPC_ATTACKER]);
    expect(await said(f.attack(f.ann, { weapon_inventory_id: burster, fire_mode: 'autofire', target_id: f.you }))).toEqual([400, W.AT_CHARACTER]);
    expect(await said(g.reload(pistol, null, { combatant_id: f.ann }))).toEqual([400, W.NPC_WORK]);
    expect(await said(post('/api/game/clear-jam', { campaign_id: g.id, inventory_id: pistol, combatant_id: f.ann }))).toEqual([400, W.NPC_WORK]);
    expect((await g.reload(gun, null, { combatant_id: randomUUID() })).status).toBe(404);
    expect(g.row(pistol).equipped).toBe(1);
  });
  it('goes on while the character is out or the GM plays them', async () => {
    const { g, burster, lots, f } = await armed();
    await f.sit(f.ann);
    await f.drive(f.ann, false);
    ok(await f.at(f.you, 'condition', { unconscious: true }));
    await g.edit((w) => ({ ...w, character: { ...w.character!, humanity: -5, gm_controlled: true } }));
    db.getDatabase().prepare(`UPDATE characters SET data = json_patch(data, '{"humanity":-5,"gm_controlled":true}') WHERE id = ?`).run(g.me);
    expect((await f.burst(f.ann, burster, [1, 9, 2, 3, 3, 2, 3])).ammo).toMatchObject({ left: 14 });
    ok(await g.reload(burster, lots, { combatant_id: f.ann }));
    expect(g.inside(burster)).toBe(24);
    expect(await said(g.reload(burster, null, { combatant_id: f.you }))).toEqual([409, CONTROL_ERRORS.GM]);
  });
  it('Armor-Piercing rounds do what they do for anybody', async () => {
    const { g, burster, f } = await armed();
    ok(await f.at(f.car, 'condition', { moving: false }));
    ok(await g.reload(burster, null));
    ok(await g.reload(burster, g.rounds('Armor-Piercing Tin', 'rifle')));
    ok(await request(app).patch(`${f.url}/combatants/${f.bo}`).send({ armor: { body: { current: 4, max: 4 } } }));
    await f.sit(f.ann);
    await f.drive(f.ann);
    const r = await f.burst(f.ann, burster, [9, 4, 5]);
    expect(r).toMatchObject({ attack: { hit: true } });
    expect((await f.of(f.bo)).armor.body).toMatchObject({ current: 2 });
  });
  it('fires shells and lays down Suppressive Fire out of what is loaded', async () => {
    const g = await garage();
    const [torch, ring] = [await g.fit(g.car, 'Hood Torch'), await g.fit(g.car, 'Roof Ring')];
    const rifle = g.own('Tin Rifle', 'weapons');
    ok(await g.reload(torch, g.rounds('Tin Shells', 'shell')));
    ok(await g.reload(rifle, g.rounds('Basic Ammunition', 'rifle')));
    ok(await g.mount(ring, rifle));
    const f = await fight(g);
    for (const who of [f.ann, f.bo]) await f.sit(who);
    await f.drive(f.ann);
    expect((await f.area(f.ann, torch, 'shell', [{ id: f.you, dodge: false }], [1, 9, 2, 3, 3, 2, 3])).ammo).toMatchObject({ left: 2 });
    expect(await f.area(f.bo, rifle, 'suppressive', [{ id: f.you }], [9, 2])).toMatchObject({ suppression: expect.anything() });
    expect([g.inside(torch), g.inside(rifle)]).toEqual([2, 10]);
  });
  it('a gunner behind glass fires out of it, and the glass takes what comes back', async () => {
    const g = await garage();
    const [ring, gun] = [await g.fit(g.car, 'Roof Ring'), g.own('Tin Rifle', 'weapons')];
    await g.fit(g.car, 'Hard Glass');
    ok(await g.reload(gun, g.rounds('Basic Ammunition', 'rifle')));
    ok(await g.mount(ring, gun));
    const f = await fight(g);
    await f.sit(f.ann);
    expect((await f.of(f.ann)).glass).toBeTruthy();
    const out = await f.shoot(f.ann, gun, [5, 4, 4, 3]);
    expect([out.attack.hit, out.window, (await f.of(f.bo)).hp!.current]).toEqual([true, undefined, 49]);
    const back = await combatService.resolveAttack(g.id, { encounterId: f.e.id, attackerId: f.bo, targetId: f.ann, attackKind: 'ranged', location: 'body', dodge: false, modifiers: [], distance: 0, weaponName: 'Tin Rifle' } as never, seq(5, 1, 1, 2));
    expect([back.window, (await f.of(f.ann)).hp!.current]).toEqual([expect.objectContaining({ window: 1 }), 60]);
  });
  it('an undone Turn and a restored snapshot put the weapon back on its mount', async () => {
    const { g, ring, gun, f } = await armed('you');
    await f.sit(f.ann);
    const turn = async () => { const e = await f.view(); return { expected_active_id: e.active_combatant_id, expected_version: e.turn_version }; };
    ok(await post(`${f.url}/next-turn`, await turn()));
    expect((await f.view()).active_combatant_id).toBe(f.ann);
    ok(await g.mount(ring, null, { combatant_id: f.ann }));
    expect(g.data(gun).on_mount).toBeUndefined();
    ok(await post(`${f.url}/undo`, await turn()));
    expect(g.data(gun).on_mount).toBe(ring);
    const snap = ok(await post('/api/sessions/snapshots', { campaign_id: g.id, name: '[EXAMPLE] x' }), 201).body.id as string;
    ok(await g.mount(ring, null, { combatant_id: f.ann }));
    ok(await post(`/api/sessions/snapshots/${g.id}/${snap}/restore`));
    expect([g.data(gun).on_mount, g.inside(gun)]).toEqual([ring, 20]);
  });
  it('the window offers it to whoever sits right, with the numbers the server rolls', async () => {
    const { g, burster, tube, gun, f } = await armed();
    const now = async () => {
      const [{ encounter }, status] = (await Promise.all([f.url, `/api/game/combat-status/${g.id}`].map(async (u) => ok(await request(app).get(u)).body))) as [{ encounter: EncounterView }, CombatStatus];
      const own = ok(await request(app).get(`/api/game/character/${g.id}`)).body;
      const facts: OwnFacts = { status, own: { skillChips: own.skill_chips, skillBonuses: own.skill_bonuses, attackBonuses: own.attack_bonuses } };
      return { facts, all: encounter.combatants, of: (who: string) => encounter.combatants.find((c) => c.id === who)!, rides: (who: string) => rideWeapons(status, encounter.combatants.find((c) => c.id === who), encounter.combatants) };
    };
    const names = async () => { const n = await now(); return [f.you, f.ann].map((who) => n.rides(who).map((w) => w.inventory_id)); };
    expect(await names()).toEqual([[], []]);
    for (const who of [f.you, f.ann]) await f.sit(who);
    await f.drive(f.you);
    expect((await names()).map((l) => l.sort())).toEqual([[burster, tube].sort(), [gun]]);
    const n = await now();
    expect([reloadProblem(n.rides(f.you)[0], n.of(f.you), n.all), reloadProblem(n.rides(f.ann)[0], n.of(f.ann), n.all)]).toEqual([`${P.MOVING}.`, '']);
    const compare = async (who: string, weapon: string, more: Partial<OddsAttack>, run: () => Promise<CombatResult>) => {
      const s = await now();
      const w = s.rides(who).find((r) => r.inventory_id === weapon)!;
      const skill = more.mode === 'autofire' ? 'Autofire' : w.skill;
      const attack = { attackKind: 'ranged' as const, location: 'body' as const, dodge: false, modifiers: [], mode: 'single' as const, skill, quality: w.quality, weaponBonuses: w.attack_bonuses, distance: 0, ...more };
      const shown = attackOdds(s.of(who), s.of(f.bo), { ...attack, level: attackSkillLevel('ranged', skill, skillLookupFromMap(s.of(who).skills)), dv: 0 } as OddsAttack, s.all, [], s.facts);
      const { attack: a } = await run();
      expect(shown).toMatchObject({ bonus: a!.stat + a!.skill + sumModifiers(a!.applied_modifiers ?? []) });
    };
    await compare(f.you, burster, { mode: 'autofire' }, () => f.burst(f.you, burster, [1, 9, 2, 3, 3, 2, 3]));
    await compare(f.ann, gun, {}, () => f.shoot(f.ann, gun, [2, 2, 3, 3]));
    await compare(f.ann, gun, { location: 'head' }, () => f.shoot(f.ann, gun, [2, 2, 3, 3], { location: 'head' }));
  });
  it('without an arm nobody fires the mounted one', async () => {
    const { g, gun, f } = await armed();
    await f.sit(f.ann);
    db.getDatabase().prepare('UPDATE encounter_combatants SET critical_injuries = ? WHERE id = ?').run(JSON.stringify(['left', 'right'].map((side) => ({ name: 'Dismembered Arm', body_part: 'body', effect: '[EXAMPLE]', quick_fix: '', treatment: '', side }))), f.ann);
    expect(await refused(f.shoot(f.ann, gun, []))).toBe(CLOSE_ERRORS.HANDS);
    expect(g.inside(gun)).toBe(20);
  });
});

describe('the gift of the Family', () => {
  const nomad = () => garage('Nomad', { role_ability_rank: 4 });
  it('comes once, for a Nomad with a mount, free and their own', async () => {
    const g = await nomad();
    expect(await said(g.gift('Tin Coil'))).toEqual([409, W.NO_MOUNT]);
    const ring = await g.fit(g.car, 'Roof Ring');
    expect(await said(g.gift('Tin Pistol'))).toEqual([409, W.GIFT_NONE]);
    expect(await said(g.gift('Lost Gun'))).toEqual([409, W.GIFT_NONE]); // not in the catalog: a miss costs nothing
    for (const bad of [undefined, '', 5]) expect(await said(g.gift(bad))).toEqual([400, W.INVALID]);
    ok(await g.gift('Tin "Mule" Pipe'));
    const pipe = g.rows().find((r) => r.item_name === 'Tin "Mule" Pipe')!;
    expect([pipe.purchase_price, JSON.parse(pipe.item_data).family]).toEqual([null, undefined]);
    ok(await g.mount(ring, pipe.id));
    await g.fit(g.car, 'Roof Ring');
    expect(await said(g.gift('Tin Coil'))).toEqual([409, W.GIFT_HAD]);
    expect(ok(await request(app).get(`/api/game/character/${g.id}`)).body.character.family_gift).toBe(true); // so the sheet does not offer it again
  });
  it('is not for others', async () => {
    const g = await garage();
    await g.fit(g.car, 'Roof Ring');
    expect(await said(g.gift('Tin Coil'))).toEqual([409, W.GIFT_NOMAD]);
  });
  it('a sheet save, a new character and a copy do not bring it back', async () => {
    const g = await nomad();
    await g.fit(g.car, 'Roof Ring');
    ok(await g.gift('Tin Coil'));
    const stored = () => JSON.parse((db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(g.me) as { data: string }).data);
    expect(stored().family_gift).toBe(true);
    const copy = (await post(`/api/campaigns/${g.id}/export-character`)).body.id as string;
    const library = async () => ok(await request(app).get(`/api/characters/${copy}`)).body.data;
    expect((await library()).family_gift).toBe(true);
    ok(await request(app).put(`/api/characters/${copy}`).send({ data: { ...(await library()), family_gift: false } }));
    expect((await library()).family_gift).toBe(true);
    const fresh = ok(await post('/api/characters', { data: { name: '[EXAMPLE] New', role: 'Nomad', ...legalBuild(), cyberware: [], gear: [], weapons: [], family_gift: true } }), 201).body;
    expect(fresh.data.family_gift).toBeUndefined();
  });
});

describe('kept together', () => {
  it('a sold vehicle leaves its rounds and what was on the mount', async () => {
    const g = await garage();
    const [burster, ring, gun] = [await g.fit(g.car, 'Hood Burster'), await g.fit(g.car, 'Roof Ring'), g.own('Tin Rifle', 'weapons')];
    ok(await g.reload(burster, g.rounds('Basic Ammunition', 'rifle', 3)));
    ok(await g.mount(ring, gun));
    expect(() => inventoryService.barter(g.me, [{ inventoryId: gun, quantity: 1 }, { inventoryId: g.car, quantity: 1 }] as never, [])).toThrow(W.ON_MOUNT);
    expect(() => inventoryService.barter(g.me, [{ inventoryId: g.car, quantity: 1 }, { inventoryId: gun, quantity: 1 }] as never, [])).toThrow(W.ON_MOUNT);
    ok(await post(`/api/inventory/${g.me}/sell`, { inventoryId: g.car, route: 'discard' }));
    expect(g.rows().some((r) => [burster, ring, g.car].includes(r.id))).toBe(false);
    expect(g.data(gun)).not.toHaveProperty('on_mount');
    expect(g.rows().filter((r) => r.item_category === 'ammunition').reduce((n, r) => n + r.quantity * JSON.parse(r.item_data).rounds_per_unit, 0)).toBe(30);
    expect(g.rows().every((r) => JSON.parse(r.item_data).in_weapon === undefined)).toBe(true);
  });
  it('a copy of the inventory keeps what is where', async () => {
    const g = await garage();
    const [burster, ring, gun] = [await g.fit(g.car, 'Hood Burster'), await g.fit(g.car, 'Roof Ring'), g.own('Tin Rifle', 'weapons')];
    ok(await g.reload(burster, g.rounds('Basic Ammunition', 'rifle')));
    ok(await g.mount(ring, gun));
    const to = ok(await post('/api/characters', { data: { name: '[EXAMPLE] Copy', role: 'Solo', ...legalBuild(), cyberware: [], gear: [], weapons: [] } }), 201).body.id;
    inventoryService.cloneInventory(g.me, to);
    const rows = inventoryService.getInventory(to);
    const id = (name: string) => rows.find((r) => r.item_name === name)!.id;
    expect(JSON.parse(rows.find((r) => r.item_name === 'Tin Rifle')!.item_data).on_mount).toBe(id('Roof Ring'));
    expect(rows.some((r) => JSON.parse(r.item_data).in_weapon === id('Hood Burster'))).toBe(true);
    expect(inventoryService.vehicleWeaponOf(to, gun)).toBeNull(); // somebody else's row
  });
  it('what the catalog no longer knows can still be emptied and taken off', async () => {
    const g = await garage();
    const [burster, ring, gun] = [await g.fit(g.car, 'Hood Burster'), await g.fit(g.car, 'Roof Ring'), g.own('Tin Rifle', 'weapons')];
    ok(await g.reload(burster, g.rounds('Basic Ammunition', 'rifle')));
    ok(await g.mount(ring, gun));
    db.getDatabase().prepare(`UPDATE character_inventory SET item_key = item_key || ' gone' WHERE character_id = ? AND item_category IN ('gear', 'weapons')`).run(g.me);
    ok(await g.reload(burster, null));
    ok(await g.mount(ring, null));
  });
});
