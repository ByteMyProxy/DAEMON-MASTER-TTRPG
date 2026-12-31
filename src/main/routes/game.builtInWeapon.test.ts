// #553: built-in guns with one round, popup ranged weapons and popup shields through the real app and SQLite
// (Core PDF p.113, p.116, p.170, p.183, p.345-346, p.361-367). Invented [EXAMPLE] data.
import { loadGun } from '../services/inventory/__fixtures__/loadGun.js';
import { postInstall } from '../services/inventory/__fixtures__/installAverage.js';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, combatService, db, gameDataService, inventoryService, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { projectInventoryForGM } from '../services/chat/inventoryProjection.js';
import { installKit } from '../services/netrunning/__fixtures__/dive.js';
import { cachedCyberwareLookup } from '../../shared/data/cyberwareInstall.js';
import { CYBERWEAPON_ERRORS } from '../../shared/data/cyberweapon.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import { WEAPON_ERRORS } from '../../shared/combat/combatants.js';
import { atDv, SYNTHETIC_CORE, SYN_PROGRAM_CYBERDECK, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import type { CombatResult, CombatStatus, EncounterView } from '../../shared/types/combat.js';

const cw = (name: string, more: object = {}) => ({ name, type: 'fashionware', humanity_loss: '0', cost: 10, install: 'clinic', description: '[EXAMPLE] Invented.', ...more });
const arm = (name: string, description: string) => cw(name, { type: 'cyberlimbs', requires: 'Cyberarm', slot_cost: 1, description });
const gun = (name: string, more: object) => ({ name, type: 'ranged', damage: '2d6', rof: 1, magazine: 4, cost: 90, skill: 'Handgun', concealable: true, hands: 1, availability: 'premium', description: '[EXAMPLE]', ...more });
const ammo = (name: string, effect: string, more: object = {}) => ({ name, cost: 25, availability: 'premium', compatible_ammo_types: ['arrow', 'grenade'], cost_unit: 'per_10_units', effect, ...more });

beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    cyberware: [
      ...SYNTHETIC_CORE.cyberware.filter((c: { name: string }) => c.name !== 'Cyberarm'),
      cw('Cyberarm', { type: 'cyberlimbs', foundational: true, slots_provided: 9, limb_type: 'arm' }), arm('Quick Change Mount', '[EXAMPLE] Invented.'),
      cw('Winker', { description: 'An eye that shoots. Blinker Exotic Weapon, with only a single shot in the clip, hidden well.' }),
      arm('Thumper Arm', 'Cyberarm Option. A One-Handed Thumper with only a single grenade in its magazine is put in the arm.'),
      arm('Gun Sleeve', 'Cyberarm Option. A One-Handed Ranged Weapon (any at all) you bring is permanently installed into the arm.'),
      arm('Lid Arm', 'Cyberarm Option. A Tin Shield which is concealed while it is folded in the arm.'),
      cw('Aim Lens'), cw('Lamp', { type: 'cyberoptics', foundational: true, slots_provided: 3 }),
      cw('Lamp Gun', { type: 'cyberoptics', requires: 'Lamp', slot_cost: 3, description: 'Blinker Exotic Weapon, with only a single shot in the clip, hidden.' }), cw('Lamp Dot', { type: 'cyberoptics', requires: 'Lamp', slot_cost: 1 }),
    ],
    weapons: [
      ...SYNTHETIC_CORE.weapons, gun('Blinker', { type: 'exotic', damage: '3d6', ammo_type: 'rifle', description: 'A pistol that fires Non-Basic Arrows.' }),
      gun('Thumper', { damage: '4d6', skill: 'Heavy Weapons', ammo_type: 'grenade', hands: 2 }), gun('Pocket Gun', { ammo_type: 'heavy_pistol' }), gun('Long Gun', { hands: 2, ammo_type: 'rifle' }),
    ],
    armor: [...SYNTHETIC_CORE.armor, { name: 'Tin Shield', hp: 6, penalty: 0, covers: ['body'], cost: 80, availability: 'premium', description: '[EXAMPLE]' }],
    ammunition: [...SYNTHETIC_CORE.ammunition,
      ammo('Basic Ammunition', 'It has no special features.'), ammo('Biting Ammunition', 'With it you ablate armor by 3 instead of 1.'),
      ammo('Soft Ammunition', 'It cannot cause a Critical Injury, it cannot ablate armor, and a target is left at 1 HP.'),
      ammo('Itch Ammunition', 'Shots deal no damage; beat a DV12 Grit Check. Whoever fails is dealt 2d6 damage directly to their HP.'),
      ammo('Clever Ammunition', '[EXAMPLE] It turns around once.', { requirements: 'Aim Lens Cyberware is required for it.' }),
      ammo('Slug Ammunition', 'It has no special features.', { compatible_ammo_types: ['bullet'] }),
    ],
    skills: [
      ...SYNTHETIC_CORE.skills.filter((s: { name: string }) => !/^(Grit|Handgun|Heavy Weapons)$/.test(s.name)),
      ...[['Grit', 'WILL'], ['Handgun', 'REF'], ['Heavy Weapons', 'REF']].map(([name, stat]) => ({ name, stat, category: 'body', description: '[EXAMPLE]' })),
    ],
  } as never);
  gameDataService.reloadGameData();
});
afterEach(() => { (combatService as unknown as { beforeUnit?: unknown }).beforeUnit = undefined; });

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
/** Dice in order, each `[value, sides]`; one die more than listed fails the test. */
const dice = (...list: [number, number][]) => (_min: number, sides: number) => { const d = list.shift(); if (d?.[1] !== sides) throw new Error(`unexpected d${sides}`); return d[0]; };

async function scene() {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Guns', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4,
    stats: { INT: 5, REF: 6, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [{ name: 'Handgun', level: 4 }], death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const buy = (name: string, category = 'cyberware', quantity = 1, ammoType?: string) =>
    inventoryService.checkout(c, [{ itemKey: `${category}:${name.toLowerCase()}`, quantity, ...(ammoType ? { ammoType } : {}) }] as never, 'street').items[0].id;
  const lot = (name: string, ammoType = 'arrow', quantity = 1) => buy(`${name} Ammunition`, 'ammunition', quantity, ammoType);
  const of = (item: string, action: string, body: object = {}) => post(`/api/inventory/${c}/cyberware/${item}/${action}`, body);
  const load = (item: string, round: string) => of(item, 'hold', { item_id: round });
  const install = async (item: string, side?: string) => ok(await postInstall(app, `/api/inventory/${c}/cyberware/${item}/install`, side ? { side } : {}));
  const put = async (name: string, side?: string) => { const item = buy(name); await install(item, side); return item; };
  const rows = (category?: string) => inventoryService.getInventory(c).filter((r) => !category || r.item_category === category);
  const row = (item: string) => rows().find((r) => r.id === item);
  const data = (item: string) => JSON.parse(row(item)!.item_data) as Record<string, unknown>;
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const equip = (item: string, equipped = true) => request(app).patch(`/api/inventory/${c}/items/${item}`).send({ equipped });
  const sell = (item: string) => post(`/api/inventory/${c}/sell`, { route: 'discard', inventoryId: item });
  return { id, c, buy, lot, of, load, install, put, rows, row, data, status, equip, sell };
}
type Scene = Awaited<ReturnType<typeof scene>>;

async function fight(s: Scene, hp = 30) {
  ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
  ok(await post(`/api/game/encounter/${s.id}/combatants`, { name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 6, BODY: 6, WILL: 4 }, hp_max: hp, armor: { body: { current: 5, max: 5 } } }), 201);
  const view = async () => (await request(app).get(`/api/game/encounter/${s.id}`)).body.encounter as EncounterView;
  const e = await view();
  const [player, npc] = ['player', 'npc'].map((kind) => e.combatants.find((x) => x.kind === kind)!.id);
  const shot = { attackKind: 'ranged', location: 'body', distance: atDv(10), weaponType: 'Pistol' };
  const shoot = (item: string, rng?: (min: number, max: number) => number, more: object = {}): Promise<CombatResult> =>
    combatService.resolveAttack(s.id, { encounterId: e.id, attackerId: player, targetId: npc, weaponInventoryId: item, ...shot, ...more } as never, rng);
  const http = (item: string, more: object = {}) => post('/api/game/attack', { campaign_id: s.id, encounter_id: e.id, attacker_id: player, target_id: npc, weapon_inventory_id: item, attack_kind: 'ranged', location: 'body', distance: atDv(10), weapon_type: 'Pistol', ...more });
  const myTurn = async () => {
    let now = ok(await post(`/api/game/encounter/${s.id}/initiative`)).body.encounter as EncounterView;
    while (now.active_combatant_id !== player) {
      now = ok(await post(`/api/game/encounter/${s.id}/next-turn`, { expected_active_id: now.active_combatant_id, expected_version: now.turn_version })).body.encounter;
    }
  };
  const target = async () => (await view()).combatants.find((x) => x.id === npc)!;
  return { shoot, http, myTurn, target };
}

const HIT: [number, number] = [9, 10];
const MISS: [number, number] = [2, 10]; // REF 6 + 4 beats DV 10 with it: the misses below use a higher DV

describe('a built-in gun with one round', () => {
  it('is listed, fires once with the dice of its weapon, and is empty then', async () => {
    const s = await scene();
    const eye = await s.put('Winker');
    expect((await s.status()).weapons).toMatchObject([{ inventory_id: eye, name: 'Winker', damage: '3d6', kind: 'ranged', skill: 'Handgun', equipped: true, cyberweapon: true, empty: true }]);
    const f = await fight(s);
    await expect(f.shoot(eye, dice())).rejects.toThrow(WEAPON_ERRORS.EMPTY);
    // Something else linked to it (a changed catalog text) is no round and is never used up
    const odd = s.buy('Pocket Gun', 'weapons');
    db.getDatabase().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ?').run(JSON.stringify({ in_cyberware: eye }), odd);
    await expect(f.shoot(eye, dice())).rejects.toThrow(WEAPON_ERRORS.EMPTY);
    db.getDatabase().prepare('DELETE FROM character_inventory WHERE id = ?').run(odd);
    const round = s.lot('Biting');
    ok(await s.load(eye, round));
    expect((await s.status()).weapons).toMatchObject([{ loaded: 'Biting Ammunition' }]);
    const r = await f.shoot(eye, dice(HIT, [4, 6], [4, 6], [4, 6]));
    expect(r).toMatchObject({ ammo: { name: 'Biting Ammunition' }, damage: { raw_damage: 12 }, hp_after: 23 });
    expect(r.ammo).not.toHaveProperty('gm');
    expect(s.row(round)).toBeUndefined();
    expect((await f.target()).armor.body.current).toBe(2);
    await expect(f.shoot(eye, dice())).rejects.toThrow(WEAPON_ERRORS.EMPTY);
  });

  it('a miss uses the round up too, a refused attack does not', async () => {
    const s = await scene();
    const eye = await s.put('Winker');
    const round = s.lot('Biting');
    ok(await s.load(eye, round));
    const f = await fight(s);
    const luck = () => (JSON.parse((db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(s.c) as { data: string }).data) as { current_luck?: number }).current_luck;
    const before = luck();
    expect(await said(f.http(eye, { weapon_damage: '9d6', luck_spent: 1 }))).toEqual([400, WEAPON_ERRORS.MISMATCH]);
    expect([luck(), s.data(round).in_cyberware]).toEqual([before, eye]);
    const missed = await f.shoot(eye, dice(MISS), { distance: atDv(29) });
    expect(missed).toMatchObject({ attack: { hit: false }, ammo: { name: 'Biting Ammunition' }, hp_after: 30 });
    expect(s.row(round)).toBeUndefined();
  });

  it('takes one round of a lot; the rest keeps its rounds and the whole price', async () => {
    const s = await scene();
    const eye = await s.put('Winker');
    const round = s.lot('Biting', 'arrow', 2);
    const priced = () => s.rows('ammunition').map((r) => [JSON.parse(r.item_data).rounds_per_unit * r.quantity, r.purchase_price! * r.quantity]).sort((a, b) => a[0] - b[0]);
    expect(priced()).toEqual([[20, 50]]);
    ok(await s.load(eye, round));
    expect(priced()).toEqual([[1, 2], [9, 23], [10, 25]]);
    // Another round replaces it, in one go; what came out is a loose row of one
    const rest = s.rows('ammunition').find((r) => JSON.parse(r.item_data).rounds_per_unit === 9)!.id;
    ok(await s.load(eye, rest));
    expect(s.data(round)).not.toHaveProperty('in_cyberware');
    expect(s.data(rest)).toMatchObject({ in_cyberware: eye, rounds_per_unit: 1 });
    expect(priced().reduce(([n, eb], [x, y]) => [n + x, eb + y], [0, 0])).toEqual([20, 50]);
    ok(await s.of(eye, 'release', { item_id: rest }));
    expect((await s.status()).weapons).toMatchObject([{ empty: true }]);
    ok(await s.load(eye, rest)); // a row of one round has nothing left over
    expect(s.rows('ammunition')).toHaveLength(4);
    ok(await s.sell(round));
    expect(await said(s.sell(rest))).toEqual([400, CYBERWEAPON_ERRORS.HELD]);
    expect(await said(s.sell(eye))).toEqual([400, 'Uninstall cyberware before selling']);
  });

  it('a lot without a price stays without one, and a damaged count is refused', async () => {
    const s = await scene();
    const eye = await s.put('Winker');
    const round = s.lot('Biting');
    db.getDatabase().prepare('UPDATE character_inventory SET purchase_price = NULL WHERE id = ?').run(round);
    ok(await s.load(eye, round));
    expect(s.rows('ammunition').map((r) => r.purchase_price)).toEqual([null, null]);
    const broken = s.lot('Biting');
    db.getDatabase().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ?').run(JSON.stringify({ ...s.data(broken), rounds_per_unit: 5000 }), broken);
    expect(await said(s.load(eye, broken))).toEqual([400, CYBERWEAPON_ERRORS.WRONG_ITEM]);
    expect(s.data(round).in_cyberware).toBe(eye); // rolled back
  });

  it('takes only what its weapon fires', async () => {
    const s = await scene();
    const [eye] = [await s.put('Winker'), await s.put('Cyberarm', 'left')];
    const thumper = await s.put('Thumper Arm', 'left');
    for (const wrong of [s.lot('Basic'), s.lot('Biting', 'grenade'), s.lot('Slug', 'rifle'), s.buy('Pocket Gun', 'weapons')]) {
      expect(await said(s.load(eye, wrong))).toEqual([400, CYBERWEAPON_ERRORS.WRONG_ITEM]);
    }
    expect(await said(s.load(thumper, s.lot('Biting')))).toEqual([400, CYBERWEAPON_ERRORS.WRONG_ITEM]);
    const grenade = s.lot('Biting', 'grenade');
    expect((await s.status()).weapons?.some((w) => w.inventory_id === grenade)).toBe(true); // #497: a loose one can be thrown
    ok(await s.load(thumper, grenade));
    expect((await s.status()).weapons?.some((w) => w.inventory_id === grenade)).toBe(false);
    expect((await (await fight(s)).http(grenade, { attack_kind: 'thrown', weapon_type: undefined })).status).toBe(404);
    expect((await s.status()).weapons?.find((w) => w.inventory_id === thumper)).toMatchObject({ name: 'Thumper Arm (left)', damage: '4d6', skill: 'Heavy Weapons', loaded: 'Biting Ammunition' });
  });

  it('lists the loose rounds that fit an empty one, each ammunition once; an uninstalled one is no matter of a fight', async () => {
    const s = await scene();
    const eye = await s.put('Winker');
    const [first] = [s.lot('Biting'), s.lot('Biting'), s.lot('Basic'), s.lot('Itch', 'grenade')];
    expect((await s.status()).weapons).toMatchObject([{ empty: true, loads: [{ item_id: expect.any(String), name: 'Biting Ammunition' }] }, { name: 'Itch Ammunition (grenade)', kind: 'thrown' }]);
    ok(await s.load(eye, first));
    expect((await s.status()).weapons![0]).not.toHaveProperty('loads');
    ok(await s.of(eye, 'uninstall'));
    const f = await fight(s);
    await f.myTurn();
    expect(await said(s.of(eye, 'release', { item_id: first }))).toEqual([409, CYBERWEAPON_ERRORS.IN_COMBAT]);
  });

  it('takes the Option Slots its catalog row says', async () => {
    const s = await scene();
    await s.put('Lamp');
    await s.put('Lamp Gun');
    expect(await said(s.of(s.buy('Lamp Dot'), 'install'))).toEqual([400, 'No free option slots']);
  });

  it('is an Action: none left after a shot or another load, and none taken by a refusal', async () => {
    const s = await scene();
    const eye = await s.put('Winker');
    const [a, b, basic] = [s.lot('Biting'), s.lot('Itch'), s.lot('Basic')];
    const f = await fight(s);
    await f.myTurn();
    expect(await said(s.load(eye, basic))).toEqual([400, CYBERWEAPON_ERRORS.WRONG_ITEM]);
    ok(await s.load(eye, a));
    expect((await s.load(eye, b)).status).toBe(409);
    expect((await s.of(eye, 'release', { item_id: a })).status).toBe(409);
    expect(s.data(a).in_cyberware).toBe(eye);
    const t = await scene();
    const other = await t.put('Winker');
    const [first, second] = [t.lot('Biting'), t.lot('Biting')];
    ok(await t.load(other, first));
    const g = await fight(t);
    await g.myTurn();
    ok(await g.http(other));
    expect((await t.load(other, second)).status).toBe(409); // fired and loaded in one Turn
    expect(t.row(first)).toBeUndefined();
  });

  it('is the Meat Action of a jacked-in runner', async () => {
    const s = await scene();
    installKit(db, s.c);
    const eye = await s.put('Winker');
    const round = s.lot('Biting');
    s.buy(SYN_PROGRAM_CYBERDECK.name, 'programs');
    await netrunningService.saveArchitecture(s.id, 'net', [{ level: '0', floor_type: 'empty', ice: [] }]);
    ok(await post(`/api/netrunning/jack-in/${s.id}`, { architectureId: 'net' }));
    expect(await said(s.load(eye, round))).toEqual([409, NETRUN_ERRORS.NET_TAKEN]);
    ok(await post(`/api/netrunning/turn/end/${s.id}`));
    ok(await s.load(eye, round));
    await expect(netrunningService.useAbility(s.id, 'cloak')).rejects.toThrow(NETRUN_ERRORS.MEAT_TAKEN);
  });
});

describe('what the round does', () => {
  const loaded = async (name: string, hp?: number) => {
    const s = await scene();
    const eye = await s.put('Winker');
    ok(await s.load(eye, s.lot(name)));
    return { ...s, eye, f: await fight(s, hp) };
  };

  it('a check in place of the damage', async () => {
    const s = await loaded('Itch');
    const r = await s.f.shoot(s.eye, dice(HIT, [2, 10], [5, 6], [4, 6]));
    expect(r).toMatchObject({ resist: { dv: 12, skill: 'Grit', total: 6, passed: false, damage: 9 }, ammo: { name: 'Itch Ammunition' }, hp_after: 21 });
    expect(r).not.toHaveProperty('coated_with');
    expect((await s.f.target()).armor.body.current).toBe(5);
  });

  it('rubber: no Critical Injury, no ablation, and nobody drops from above 1 HP', async () => {
    const s = await loaded('Soft', 8);
    const r = await s.f.shoot(s.eye, dice(HIT, [6, 6], [6, 6], [6, 6]));
    expect(r).toMatchObject({ damage: { raw_damage: 18, ablated: [] }, hp_after: 1 });
    expect(r.critical_injuries).toBeUndefined();
    expect((await s.f.target()).armor.body.current).toBe(5);
  });

  it('what the text says beyond that is the GM\'s, and a required implant must work', async () => {
    const s = await loaded('Clever');
    await expect(s.f.shoot(s.eye, dice())).rejects.toThrow(WEAPON_ERRORS.AMMO_NEEDS);
    expect((await s.status()).weapons).toMatchObject([{ loaded: 'Clever Ammunition' }]);
    ok(await post(`/api/game/encounter/${s.id}/end`));
    await s.put('Aim Lens');
    const f = await fight(s);
    expect(await f.shoot(s.eye, dice(HIT, [4, 6], [4, 6], [4, 6]))).toMatchObject({ ammo: { name: 'Clever Ammunition', gm: true }, damage: { raw_damage: 12 } });
  });
});

describe('a ranged weapon in a popup option', () => {
  it('is built in while the option is, also in an arm that is off', async () => {
    const s = await scene();
    const limb = await s.put('Cyberarm', 'left');
    await s.put('Quick Change Mount', 'left');
    const sleeve = await s.put('Gun Sleeve', 'left');
    const item = s.buy('Pocket Gun', 'weapons');
    expect(await said(s.load(sleeve, s.buy('Long Gun', 'weapons')))).toEqual([400, CYBERWEAPON_ERRORS.WRONG_ITEM]);
    expect(await said(s.load(sleeve, s.buy('Practice Baton', 'weapons')))).toEqual([400, CYBERWEAPON_ERRORS.WRONG_ITEM]);
    ok(await s.load(sleeve, item));
    expect((await s.status()).weapons?.find((w) => w.inventory_id === item)).toMatchObject({ name: 'Pocket Gun (Gun Sleeve, left)', equipped: true, cyberweapon: true });
    const out = () => said(s.of(sleeve, 'release', { item_id: item }));
    expect(await out()).toEqual([409, CYBERWEAPON_ERRORS.FIXED]);
    ok(await s.of(limb, 'uninstall'));
    expect(await out()).toEqual([409, CYBERWEAPON_ERRORS.FIXED]);
    ok(await s.of(limb, 'install', { side: 'left' }));
    loadGun(inventoryService, s.c, item);
    const f = await fight(s);
    expect((await f.shoot(item, dice(HIT, [3, 6], [3, 6]))).damage).toMatchObject({ raw_damage: 6 });
    ok(await post(`/api/game/encounter/${s.id}/end`));
    ok(await s.of(sleeve, 'uninstall'));
    ok(await s.of(sleeve, 'release', { item_id: item }));
    ok(await s.equip(item));
  });
});

describe('a shield in a popup option', () => {
  const shielded = async () => {
    const s = await scene();
    const limb = await s.put('Cyberarm', 'left');
    const lid = await s.put('Lid Arm', 'left');
    const shield = s.rows('armor')[0].id;
    return { ...s, limb, lid, shield };
  };

  it('comes with the option once, folds out, takes a hit and is folded away when the option stops working', async () => {
    const s = await shielded();
    expect(s.rows('armor')).toMatchObject([{ item_name: 'Tin Shield', purchase_price: null, equipped: 0 }]);
    expect((await s.status()).shields).toEqual([{ inventory_id: s.shield, name: 'Tin Shield', current: 6, max: 6, equipped: false, held_in: 'Lid Arm', usable: true }]);
    ok(await s.equip(s.shield));
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 4, location: 'body', interpose_shield: true }));
    expect((await s.status()).shields).toMatchObject([{ current: 2, equipped: true }]);
    expect(inventoryService.isHeld(s.c, s.shield)).toBe(false); // part of the arm: never shot out of a hand (#521)
    ok(await s.of(s.limb, 'destroy'));
    expect((await s.status()).shields).toMatchObject([{ equipped: false, usable: false }]);
    expect(await said(s.equip(s.shield))).toEqual([409, CYBERWEAPON_ERRORS.NOT_WORKING]);
    expect(s.rows('armor')).toHaveLength(1);
  });

  it('stays in at 0 HP, and is swapped for another', async () => {
    const s = await shielded();
    ok(await s.equip(s.shield));
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 6, location: 'body', interpose_shield: true }));
    ok(await s.equip(s.shield, false));
    expect(await said(s.equip(s.shield))).toEqual([409, CYBERWEAPON_ERRORS.NO_SHIELD_HP]);
    const spare = s.buy('Tin Shield', 'armor');
    expect(await said(s.load(s.lid, spare))).toEqual([409, CYBERWEAPON_ERRORS.FULL]);
    ok(await s.of(s.lid, 'release', { item_id: s.shield }));
    expect(await said(s.load(s.lid, s.buy('Riot Board', 'armor')))).toEqual([400, CYBERWEAPON_ERRORS.WRONG_ITEM]);
    ok(await s.load(s.lid, spare));
    ok(await s.equip(spare));
    ok(await s.of(s.lid, 'release', { item_id: spare }));
    expect(s.row(spare)).toMatchObject({ equipped: 0 });
  });

  it('is never supplied twice, and buying and selling the option leaves no free shield', async () => {
    const s = await shielded();
    ok(await s.of(s.lid, 'uninstall'));
    expect(await said(s.equip(s.shield))).toEqual([409, CYBERWEAPON_ERRORS.NOT_WORKING]);
    await s.install(s.lid, 'left');
    expect(s.rows('armor')).toHaveLength(1);
    ok(await s.of(s.lid, 'uninstall'));
    ok(await s.of(s.lid, 'release', { item_id: s.shield }));
    expect(await said(s.sell(s.lid))).toEqual([400, CYBERWEAPON_ERRORS.SHIELD_GONE]);
    ok(await s.load(s.lid, s.shield));
    ok(await s.sell(s.lid));
    expect(s.rows('armor')).toHaveLength(0);
  });

  it('sells with the option its own shield before one the player paid for', async () => {
    const s = await shielded();
    const paid = s.buy('Tin Shield', 'armor');
    ok(await s.of(s.lid, 'release', { item_id: s.shield }));
    ok(await s.load(s.lid, paid));
    ok(await s.of(s.lid, 'uninstall'));
    ok(await s.sell(s.lid));
    expect(s.rows('armor').map((r) => r.id)).toEqual([paid]);
    expect(s.data(paid)).not.toHaveProperty('in_cyberware');
    ok(await s.sell(paid));
  });

  it('is repaired in the arm like any shield', async () => {
    const s = await shielded();
    ok(await s.equip(s.shield));
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 4, location: 'body', interpose_shield: true }));
    const res = ok(await post('/api/game/repair', { campaign_id: s.id, inventory_id: s.shield, modifiers: [{ source: 'manual', label: 'x', value: 10 }, { source: 'manual', label: 'y', value: 10 }] })).body as { job: { hours: number } };
    ok(await post('/api/game/pass-time', { campaign_id: s.id, hours: res.job.hours }));
    expect((await s.status()).shields).toMatchObject([{ current: 6, held_in: 'Lid Arm' }]);
    expect(s.data(s.shield)).toMatchObject({ in_cyberware: s.lid });
  });

  it('a shield the player put in first stays there; the supplied one is loose', async () => {
    const s = await scene();
    await s.put('Cyberarm', 'left');
    const [lid, own] = [s.buy('Lid Arm'), s.buy('Tin Shield', 'armor')];
    ok(await s.load(lid, own));
    await s.install(lid, 'left');
    expect(s.data(own).in_cyberware).toBe(lid);
    const loose = s.rows('armor').find((r) => r.id !== own)!;
    expect(s.data(loose.id)).not.toHaveProperty('in_cyberware');
  });

  it('options from before get theirs at the start and after a snapshot is restored', async () => {
    const s = await shielded();
    const strip = () => db.getDatabase().transaction(() => {
      db.getDatabase().prepare("DELETE FROM character_inventory WHERE character_id = ? AND item_category = 'armor'").run(s.c);
      db.getDatabase().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ?').run('{}', s.lid);
    })();
    strip();
    inventoryService.supplyAllShields();
    inventoryService.supplyAllShields();
    expect(s.rows('armor')).toHaveLength(1);
    strip();
    expect((await post('/api/sessions/snapshots', { campaign_id: s.id, name: 'old' })).status).toBeLessThan(300);
    const snap = db.getDatabase().prepare('SELECT id FROM snapshots WHERE campaign_id = ?').get(s.id) as { id: string };
    const restore = async () => ok(await post(`/api/sessions/snapshots/${s.id}/${snap.id}/restore`));
    await restore();
    await restore();
    expect(s.rows('armor')).toHaveLength(1);
    expect((await s.status()).shields).toMatchObject([{ held_in: 'Lid Arm', usable: true }]);
  });

  it('#764: a shield row too large to store is left out and blocks nothing; it comes once the row fits', async () => {
    const s = await scene();
    await s.put('Cyberarm', 'left');
    const other = await s.put('Aim Lens');
    const known = gameDataService.getItemByKey.bind(gameDataService);
    const tin = known('armor:tin shield')!;
    let shield: unknown = null; // the catalog does not list it yet
    const spy = vi.spyOn(gameDataService, 'getItemByKey').mockImplementation((key) => (key === 'armor:tin shield' ? shield : known(key)) as never);
    try {
      await s.put('Lid Arm', 'left');
      expect(s.rows('armor')).toHaveLength(0);
      expect((await post('/api/sessions/snapshots', { campaign_id: s.id, name: 'old' })).status).toBeLessThan(300);
      const snap = db.getDatabase().prepare('SELECT id FROM snapshots WHERE campaign_id = ?').get(s.id) as { id: string };
      shield = { ...tin, item: { ...tin.item, description: 'x'.repeat(2000), notes: 'y'.repeat(1000), flavorText: 'z'.repeat(2000) } };
      ok(await post('/api/game/pass-time', { campaign_id: s.id, hours: 1 }));
      ok(await s.of(other, 'uninstall'));
      ok(await post(`/api/sessions/snapshots/${s.id}/${snap.id}/restore`));
      expect(s.rows('armor')).toHaveLength(0);
      shield = tin;
      ok(await post('/api/game/pass-time', { campaign_id: s.id, hours: 1 }));
      expect(s.rows('armor').map((r) => r.item_name)).toEqual(['Tin Shield']);
    } finally { spy.mockRestore(); }
  });

  it('a copy keeps shield and mark; the GM reads where it is; a catalog row never has the mark', async () => {
    const [s, copy] = [await shielded(), await scene()];
    inventoryService.cloneInventory(s.c, copy.c);
    const lid = copy.rows('cyberware').find((r) => r.item_name === 'Lid Arm')!.id;
    expect([copy.data(lid).came_with, copy.data(copy.rows('armor')[0].id).in_cyberware]).toEqual([true, lid]);
    inventoryService.supplyShields(copy.c);
    expect(copy.rows('armor')).toHaveLength(1);
    const gm = projectInventoryForGM(s.rows(), cachedCyberwareLookup(gameDataService.getCyberware()));
    expect(gm.find((i) => i.item_name === 'Tin Shield')).toMatchObject({ held_in: 'Lid Arm', equipped: false });
    const { catalogItemJson } = await import('../../shared/data/catalogItemJson.js');
    expect(catalogItemJson({ name: 'x', came_with: true })).toBe('{"name":"x"}');
  });
});
