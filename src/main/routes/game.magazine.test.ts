// #522: magazines, the Reload Action and arrows through the real app and SQLite (Core Rulebook PDF p.170-171, p.175).
// Invented [EXAMPLE] data; 'Basic' ammunition is named as the rule names it.
import { beforeAll, describe, expect, it } from 'vitest';
import { makeOlder } from '../services/campaign/__fixtures__/olderSnapshot.js';
import request from 'supertest';
import path from 'path';
import { AMMO_ERRORS } from '../../shared/data/ammoUnit.js';
import { app, campaignManager, combatService, db, gameDataService, inventoryService, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { installKit } from '../services/netrunning/__fixtures__/dive.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import { projectInventoryForGM } from '../services/chat/inventoryProjection.js';
import { cachedCyberwareLookup } from '../../shared/data/cyberwareInstall.js';
import { MAGAZINE_ERRORS } from '../../shared/data/magazine.js';
import { atDv, SYNTHETIC_CORE, SYN_PROGRAM_CYBERDECK, SYN_WEAPON_EXOTIC, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import type { CombatResult, CombatStatus, EncounterView } from '../../shared/types/combat.js';

const gun = (name: string, more: object) => ({ name, type: 'ranged', damage: '2d6', rof: 2, magazine: 12, cost: 90, skill: 'Handgun', concealable: true, hands: 1, availability: 'premium', ammo_type: 'rifle', description: '[EXAMPLE]', ...more });
const ammo = (name: string, effect: string, more: object = {}) => ({ name: `${name} Ammunition`, cost: 25, availability: 'premium', compatible_ammo_types: ['bullet', 'arrow', 'grenade'], cost_unit: 'per_10_units', effect, ...more });
const seed = (weapons: object[] = [gun('Pocket Gun', { magazine: 4 }), gun('Long Gun', { magazine: 30, hands: 2 }), gun('Reed Bow', { magazine: undefined, ammo_type: 'arrow', rof: 1 }), SYN_WEAPON_EXOTIC]) => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [...SYNTHETIC_CORE.weapons, ...weapons],
    ammunition: [...SYNTHETIC_CORE.ammunition, ammo('Basic', 'It has no special features.'), ammo('Biting', 'With it you ablate armor by 3 instead of 1.')],
  } as never);
  gameDataService.reloadGameData();
};
beforeAll(() => { seed(); });

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
const seq = (...dice: number[]) => () => { const d = dice.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; };
const [HIT, MISS] = [[9, 3, 4], [2]];

async function scene(bought?: { weapons: object[]; gear: object[] }, role = 'Solo') {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Rounds', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role, role_ability_rank: 4,
    stats: { INT: 5, REF: 6, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [{ name: 'Handgun', level: 4 }], death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  if (bought) inventoryService.seedFromCreation(c, bought as never);
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const checkout = (itemKey: string, quantity: number, more: object = {}) => inventoryService.checkout(c, [{ itemKey, quantity, ...more }] as never, 'street').items[0].id;
  const own = (name: string, quantity = 1) => { const item = checkout(`weapons:${name.toLowerCase()}`, quantity); inventoryService.setEquipped(c, item, true); return item; };
  const lot = (name: string, quantity = 1, ammoType = 'rifle') => checkout(`ammunition:${name.toLowerCase()} ammunition`, quantity, { ammoType });
  const reload = (item: string, round: string | null) => post(`/api/inventory/${c}/weapons/${item}/reload`, { item_id: round });
  const rows = () => inventoryService.getInventory(c);
  const data = (r: { item_data: string }) => JSON.parse(r.item_data) as Record<string, unknown>;
  /** Every ammunition row as `name units x rounds @price [in|fired]`, sorted. */
  const stock = () => rows().filter((r) => r.item_category === 'ammunition').map((r) => {
    const d = data(r);
    return `${r.item_name.split(' ')[0]} ${r.quantity}x${d.rounds_per_unit} @${r.purchase_price}${d.in_weapon ? ' in' : ''}${d.fired ? ' fired' : ''}`;
  }).sort();
  const worth = () => rows().filter((r) => r.item_category === 'ammunition').reduce((sum, r) => sum + r.quantity * (r.purchase_price ?? 0), 0);
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const seen = async (item: string) => (await status()).weapons.find((w) => w.inventory_id === item);
  const sell = (item: string) => post(`/api/inventory/${c}/sell`, { route: 'discard', inventoryId: item });
  return { id, c, own, lot, reload, rows, data, stock, worth, status, seen, sell };
}
type Scene = Awaited<ReturnType<typeof scene>>;

async function fight(s: Scene) {
  ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
  ok(await post(`/api/game/encounter/${s.id}/combatants`, { name: '[EXAMPLE] Ganger', stats: { REF: 5, DEX: 6, BODY: 6 }, hp_max: 60, armor: { body: { current: 5, max: 5 } } }), 201);
  const view = async () => (await request(app).get(`/api/game/encounter/${s.id}`)).body.encounter as EncounterView;
  const e = await view();
  const [player, npc] = ['player', 'npc'].map((kind) => e.combatants.find((x) => x.kind === kind)!.id);
  const shoot = (item: string, dice: number[], more: object = {}): Promise<CombatResult> => combatService.resolveAttack(s.id, {
    encounterId: e.id, attackerId: player, targetId: npc, weaponInventoryId: item, attackKind: 'ranged', location: 'body', distance: atDv(13), weaponType: 'Pistol', ...more,
  } as never, seq(...dice));
  const http = (more: object) => post('/api/game/attack', { campaign_id: s.id, encounter_id: e.id, attacker_id: player, target_id: npc, attack_kind: 'ranged', distance: atDv(13), weapon_type: 'Pistol', ...more });
  const next = async () => { const now = await view(); ok(await post(`/api/game/encounter/${s.id}/next-turn`, { expected_active_id: now.active_combatant_id, expected_version: now.turn_version })); };
  const myTurn = async () => {
    if ((await view()).round === null) ok(await post(`/api/game/encounter/${s.id}/initiative`)); else await next();
    while ((await view()).active_combatant_id !== player) await next();
  };
  const end = async () => ok(await post(`/api/game/encounter/${s.id}/end`));
  const sp = async () => (await view()).combatants.find((x) => x.id === npc)!.armor!.body.current;
  return { player, npc, shoot, http, myTurn, end, sp };
}

describe('a magazine', () => {
  it('is empty when bought, filled by a Reload and loses a round per shot, hit or miss', async () => {
    const s = await scene();
    const item = s.own('Pocket Gun');
    expect(await s.seen(item)).toMatchObject({ rounds: { count: 0, size: 4 }, empty: true, loads: [] });
    const f = await fight(s);
    await expect(f.shoot(item, [])).rejects.toThrow(MAGAZINE_ERRORS.EMPTY); // before any die
    const lot = s.lot('Biting');
    ok(await s.reload(item, lot));
    expect(s.stock()).toEqual(['Biting 1x6 @17', 'Biting 4x1 @2 in']);
    expect(await s.seen(item)).toMatchObject({ rounds: { count: 4, size: 4 }, loaded: 'Biting Ammunition (rifle)', loads: [{ name: 'Biting Ammunition (rifle)', rounds: 6 }] });
    const hit = await f.shoot(item, HIT);
    expect(hit).toMatchObject({ ammo: { name: 'Biting Ammunition (rifle)', left: 3 }, attack: { hit: true } });
    expect(await f.sp()).toBe(2); // 5 - 3: the round does what it says
    expect(await f.shoot(item, MISS)).toMatchObject({ ammo: { left: 2 }, attack: { hit: false } });
    for (const left of [1, 0]) expect((await f.shoot(item, MISS)).ammo?.left).toBe(left);
    await expect(f.shoot(item, [])).rejects.toThrow(MAGAZINE_ERRORS.EMPTY);
    expect(s.stock()).toEqual(['Biting 1x6 @17']);
  });

  it('a refused shot keeps its round', async () => {
    const s = await scene();
    const item = s.own('Pocket Gun');
    ok(await s.reload(item, s.lot('Basic')));
    const f = await fight(s);
    await expect(f.shoot(item, [], { distance: 9999 })).rejects.toThrow();
    expect(await said(f.http({ weapon_inventory_id: item, ammo_inventory_id: item }))).toEqual([400, MAGAZINE_ERRORS.NO_CHOICE]);
    expect((await s.seen(item))?.rounds?.count).toBe(4);
  });

  it('is filled from several lots, opened ones too, with as many as there are', async () => {
    const s = await scene();
    const item = s.own('Long Gun');
    const lot = s.lot('Basic', 2);
    ok(await s.reload(item, lot));
    expect((await s.seen(item))?.rounds).toEqual({ count: 20, size: 30 });
    ok(await s.reload(item, s.lot('Basic', 2)));
    expect(s.stock()).toEqual(['Basic 1x10 @25', 'Basic 30x1 @2 in']);
    expect(await said(s.reload(item, s.rows().find((r) => r.quantity === 1 && r.item_category === 'ammunition')!.id))).toEqual([409, MAGAZINE_ERRORS.FULL]);
    ok(await s.reload(item, null));
    ok(await s.reload(item, s.lot('Biting')));
    expect((await s.seen(item))).toMatchObject({ rounds: { count: 10, size: 30 }, loaded: 'Biting Ammunition (rifle)' });
  });

  it('never holds two kinds: the others go back to the inventory', async () => {
    const s = await scene();
    const item = s.own('Pocket Gun');
    const [basic, biting] = [s.lot('Basic'), s.lot('Biting')];
    ok(await s.reload(item, basic));
    ok(await s.reload(item, biting));
    expect(s.stock()).toEqual(['Basic 1x6 @17', 'Basic 4x1 @2', 'Biting 1x6 @17', 'Biting 4x1 @2 in']);
    expect((await s.seen(item))?.loads).toEqual([{ item_id: expect.any(String), name: 'Basic Ammunition (rifle)', rounds: 10 }, { item_id: expect.any(String), name: 'Biting Ammunition (rifle)', rounds: 6 }]);
  });

  it('refuses what does not fit, what is in another weapon and what is not a weapon', async () => {
    const s = await scene();
    const [item, other] = [s.own('Pocket Gun'), s.own('Long Gun')];
    expect(await said(s.reload(item, s.lot('Basic', 1, 'arrow')))).toEqual([400, MAGAZINE_ERRORS.WRONG_ITEM]);
    expect(await said(s.reload(item, other))).toEqual([400, MAGAZINE_ERRORS.WRONG_ITEM]);
    for (const calibre of ['medium_pistol', 'heavy_pistol', 'very_heavy_pistol']) { // #597: the gun fires rifle rounds
      expect(await said(s.reload(item, s.lot('Basic', 1, calibre)))).toEqual([400, MAGAZINE_ERRORS.WRONG_ITEM]);
    }
    expect(await said(s.reload(item, null))).toEqual([409, MAGAZINE_ERRORS.NOTHING_IN]);
    const grenade = s.lot('Basic', 1, 'grenade');
    expect(() => inventoryService.attackWeapon(s.c, grenade, { states: [], injuries: [], body: 6 } as never, grenade)).toThrow(MAGAZINE_ERRORS.NO_CHOICE);
    const lot = s.lot('Basic');
    ok(await s.reload(other, lot));
    expect(await said(s.reload(item, s.rows().find((r) => s.data(r).in_weapon)!.id))).toEqual([409, MAGAZINE_ERRORS.LOADED]);
    expect((await s.reload(lot, lot)).status).toBe(404);
    const stranger = await scene();
    expect((await s.reload(item, stranger.lot('Basic'))).status).toBe(404);
    expect((await stranger.reload(item, null)).status).toBe(404);
  });

  it('a lot from before calibres still fits, keeps its price and is no longer sold (#597)', async () => {
    const s = await scene();
    const item = s.own('Pocket Gun');
    const old = s.lot('Basic');
    db.getDatabase().prepare("UPDATE character_inventory SET item_data = json_set(item_data, '$.ammo_type', 'bullet') WHERE id = ?").run(old);
    ok(await s.reload(item, old));
    expect(await s.seen(item)).toMatchObject({ rounds: { count: 4, size: 4 }, loaded: 'Basic Ammunition' });
    expect(s.stock()).toEqual(['Basic 1x6 @17', 'Basic 4x1 @2 in']);
    expect(() => s.lot('Basic', 1, 'bullet')).toThrow(AMMO_ERRORS.TYPE);
  });

  it('refuses a request that is not exactly an ammunition or null', async () => {
    const s = await scene();
    const url = `/api/inventory/${s.c}/weapons/${s.own('Pocket Gun')}/reload`;
    for (const body of [{}, { item_id: 'x' }, { item_id: 3 }, { item_id: undefined }, { item_id: null, rounds: 30 }, []]) {
      expect(await said(post(url, body)), JSON.stringify(body)).toEqual([400, MAGAZINE_ERRORS.INVALID]);
    }
    expect((await post(`/api/inventory/${s.c}/weapons/nope/reload`, { item_id: null })).status).toBe(400);
  });

  it('one weapon of a stack gets its own magazine', async () => {
    const s = await scene();
    const item = s.own('Pocket Gun', 2);
    ok(await s.reload(item, s.lot('Basic')));
    const guns = s.rows().filter((r) => r.item_name === 'Pocket Gun');
    expect(guns.map((r) => r.quantity)).toEqual([1, 1]);
    expect((await s.status()).weapons.filter((w) => w.name === 'Pocket Gun').map((w) => w.rounds?.count).sort()).toEqual([0, 4]);
  });

  it('gives its rounds back when the weapon is sold or no longer in the catalog, and never makes money', async () => {
    const s = await scene();
    const item = s.own('Pocket Gun');
    const lot = s.lot('Basic', 2);
    const paid = s.worth();
    ok(await s.reload(item, lot));
    expect(s.worth()).toBeLessThanOrEqual(paid);
    const loaded = s.rows().find((r) => s.data(r).in_weapon)!;
    expect(await said(s.sell(loaded.id))).toEqual([400, MAGAZINE_ERRORS.LOADED]);
    seed([]);
    try {
      expect(await s.seen(item)).toMatchObject({ untracked: true, rounds: { count: 4, size: null }, loaded: 'Basic Ammunition (rifle)' });
      ok(await s.reload(item, null)); // what is in it is never trapped
      expect(s.stock()).toEqual(['Basic 1x10 @25', 'Basic 1x6 @17', 'Basic 4x1 @2']);
      expect(await s.seen(item)).not.toHaveProperty('rounds');
    } finally { seed(); }
    ok(await s.reload(item, s.rows().find((r) => r.item_category === 'ammunition')!.id));
    ok(await s.sell(item));
    expect(s.stock().filter((r) => r.endsWith('in'))).toEqual([]);
    for (const row of s.rows().filter((r) => r.item_category === 'ammunition')) ok(await s.sell(row.id));
    expect(s.worth()).toBe(0);
  });

  it('a client cannot say what is loaded, and a copy keeps it in its own weapon', async () => {
    const s = await scene();
    const item = s.own('Pocket Gun');
    ok(await s.reload(item, s.lot('Basic')));
    const copy = (await scene()).c;
    inventoryService.cloneInventory(s.c, copy);
    const theirs = inventoryService.getInventory(copy);
    const [weapon, round] = [theirs.find((r) => r.item_name === 'Pocket Gun')!, theirs.find((r) => s.data(r).in_weapon)!];
    expect(weapon.id).not.toBe(item);
    expect(s.data(round).in_weapon).toBe(weapon.id);
  });

  it('an exotic weapon and one the catalog does not know are not tracked', async () => {
    const s = await scene();
    const item = s.own(SYN_WEAPON_EXOTIC.name);
    expect(await s.seen(item)).toMatchObject({ untracked: true });
    expect(await said(s.reload(item, s.lot('Basic')))).toEqual([409, MAGAZINE_ERRORS.UNTRACKED]);
    const f = await fight(s);
    expect((await f.shoot(item, MISS, { weaponType: undefined })).ammo).toBeUndefined();
  });
});

it('what was bought at creation is the same ammunition as from the Market, and its gun the same to the GM', async () => {
  const start = (ammo_type: string) => ({ name: 'Basic Ammunition', cost: 25, category: 'Ammunition', ammo_type, quantity: 1 });
  const s = await scene({
    weapons: [{ name: 'Long Gun', damage: '2d6', rof: 2, type: 'ranged', equipped: true }, { name: 'Reed Bow', damage: '2d6', rof: 1, type: 'ranged', equipped: true }],
    gear: [start('rifle'), start('arrow')],
  });
  const of = (name: string) => s.rows().find((r) => r.item_name === name)!.id;
  const [item, bow] = [of('Long Gun'), of('Reed Bow')];
  expect(s.rows().find((r) => r.id === item)!.item_category).toBe('weapon');
  const own = s.rows().find((r) => r.item_category === 'ammunition' && s.data(r).ammo_type === 'rifle')!;
  ok(await s.reload(item, own.id));
  ok(await s.reload(item, s.lot('Basic', 1))); // tops up, throws nothing out
  expect(await s.seen(item)).toMatchObject({ rounds: { count: 20, size: 30 }, loads: [] });
  s.lot('Basic', 1, 'arrow');
  expect((await s.seen(bow))?.arrows).toEqual([{ item_id: expect.any(String), name: 'Basic Ammunition', rounds: 20 }]);
  const f = await fight(s);
  expect((await f.shoot(bow, MISS)).ammo).toEqual({ name: 'Basic Ammunition' }); // one kind: no choice to make
  const seen = projectInventoryForGM(s.rows(), cachedCyberwareLookup(gameDataService.getCyberware()), (row) => inventoryService.magazineSizes(s.rows())(row));
  expect(seen.find((i) => i.item_name === 'Long Gun')?.magazine).toBe('20 of 30, Basic Ammunition (rifle)');
});

describe('the Reload Action', () => {
  it('is the Meat Action of a jacked-in runner', async () => {
    const s = await scene(undefined, 'Netrunner');
    installKit(db, s.c);
    const item = s.own('Pocket Gun');
    const lot = s.lot('Basic');
    inventoryService.checkout(s.c, [{ itemKey: `programs:${SYN_PROGRAM_CYBERDECK.name.toLowerCase()}`, quantity: 1 }], 'street');
    await netrunningService.saveArchitecture(s.id, 'net', [{ level: '0', floor_type: 'empty', ice: [] }]);
    ok(await post(`/api/netrunning/jack-in/${s.id}`, { architectureId: 'net' }));
    expect(await said(s.reload(item, lot))).toEqual([409, NETRUN_ERRORS.NET_TAKEN]);
    ok(await post(`/api/netrunning/turn/end/${s.id}`));
    ok(await s.reload(item, lot));
    await expect(netrunningService.useAbility(s.id, 'cloak')).rejects.toThrow(NETRUN_ERRORS.MEAT_TAKEN);
  });


  it('takes the Action of the Turn, and none when it is refused', async () => {
    const s = await scene();
    const item = s.own('Pocket Gun');
    const lot = s.lot('Basic');
    const f = await fight(s);
    await f.myTurn();
    expect((await s.reload(item, s.lot('Basic', 1, 'arrow'))).status).toBe(400);
    ok(await s.reload(item, lot));
    expect((await f.http({ weapon_inventory_id: item })).status).toBe(409); // the Action is used
    await f.myTurn();
    ok(await f.http({ weapon_inventory_id: item }));
    expect((await s.reload(item, null)).status).toBe(409);
    expect((await s.seen(item))?.rounds?.count).toBe(3);
  });

  it('needs the weapon in reach', async () => {
    const s = await scene();
    const item = s.own('Pocket Gun');
    const lot = s.lot('Basic');
    db.getDatabase().prepare("UPDATE character_inventory SET equipped = 0, item_data = json_set(item_data, '$.dropped', json('true')) WHERE id = ?").run(item);
    expect(await said(s.reload(item, lot))).toEqual([409, MAGAZINE_ERRORS.ON_THE_GROUND]);
  });
});

describe('a bow', () => {
  it('draws an arrow per shot, never reloads and asks which when there are several', async () => {
    const s = await scene();
    const bow = s.own('Reed Bow');
    expect(await s.seen(bow)).toMatchObject({ arrows: [] });
    const f = await fight(s);
    await expect(f.shoot(bow, [])).rejects.toThrow(MAGAZINE_ERRORS.NO_ARROW);
    const basic = s.lot('Basic', 1, 'arrow');
    expect(await said(s.reload(bow, basic))).toEqual([400, MAGAZINE_ERRORS.NO_MAGAZINE]);
    expect((await f.shoot(bow, MISS)).ammo).toEqual({ name: 'Basic Ammunition' });
    expect(s.stock()).toEqual(['Basic 1x1 @2 fired', 'Basic 1x9 @23']);
    const biting = s.lot('Biting', 1, 'arrow');
    await expect(f.shoot(bow, [])).rejects.toThrow(MAGAZINE_ERRORS.CHOOSE_ARROW);
    expect(await said(f.http({ weapon_inventory_id: bow, ammo_inventory_id: s.lot('Basic') }))).toEqual([409, MAGAZINE_ERRORS.NO_ARROW]);
    expect(await f.shoot(bow, HIT, { arrowId: biting })).toMatchObject({ ammo: { name: 'Biting Ammunition' } });
    expect(await f.sp()).toBe(2);
    ok(await f.http({ weapon_inventory_id: bow, ammo_inventory_id: basic }));
  });

  it('finds its Basic Arrows again when the fight is over, others never', async () => {
    const s = await scene();
    const bow = s.own('Reed Bow');
    const f = await fight(s);
    const [basic, biting] = [s.lot('Basic', 1, 'arrow'), s.lot('Biting', 1, 'arrow')];
    for (const arrowId of [basic, basic, biting]) await f.shoot(bow, MISS, { arrowId });
    expect(s.stock()).toEqual(['Basic 1x8 @21', 'Basic 2x1 @2 fired', 'Biting 1x9 @23']);
    const fired = s.rows().find((r) => s.data(r).fired)!;
    expect(await said(s.sell(fired.id))).toEqual([400, MAGAZINE_ERRORS.FIRED]);
    await expect(f.shoot(bow, [], { arrowId: fired.id })).rejects.toThrow(MAGAZINE_ERRORS.NO_ARROW);
    const copy = (await scene()).c;
    inventoryService.cloneInventory(s.c, copy);
    expect(inventoryService.getInventory(copy).some((r) => s.data(r).fired)).toBe(false);
    ok(await post('/api/sessions/snapshots', { campaign_id: s.id, name: 'mid' }), 201);
    await f.end();
    const after = ['Basic 1x8 @21', 'Basic 2x1 @2', 'Biting 1x9 @23'];
    expect(s.stock()).toEqual(after);
    const snap = db.getDatabase().prepare('SELECT id, data_path FROM snapshots WHERE campaign_id = ?').get(s.id) as { id: string; data_path: string };
    const restore = async () => ok(await post(`/api/sessions/snapshots/${s.id}/${snap.id}/restore`));
    await restore();
    expect(s.stock()).toEqual(['Basic 1x8 @21', 'Basic 2x1 @2 fired', 'Biting 1x9 @23']); // the fight is on again
    await f.end();
    expect(s.stock()).toEqual(after);
    makeOlder(getDataDir(), snap.data_path);
    await restore();
    expect(s.stock()).toEqual(after); // the fight is not on, so nothing stays in the field
  });
});

it('the GM reads what is loaded, never the count from character creation', async () => {
  const s = await scene();
  const [item, bow] = [s.own('Pocket Gun'), s.own('Reed Bow')];
  s.own('Long Gun');
  ok(await s.reload(item, s.lot('Biting')));
  const f = await fight(s);
  s.lot('Basic', 1, 'arrow');
  await f.shoot(bow, MISS);
  const seen = projectInventoryForGM(s.rows(), cachedCyberwareLookup(gameDataService.getCyberware()), (row) => inventoryService.magazineSizes(s.rows())(row));
  const of = (name: string) => seen.filter((i) => i.item_name.startsWith(name));
  expect(of('Pocket Gun')[0].magazine).toBe('4 of 4, Biting Ammunition (rifle)');
  expect(of('Long Gun')[0].magazine).toBe('empty, holds 30');
  expect(of('Reed Bow')[0]).not.toHaveProperty('magazine');
  expect(of('Biting').map((i) => i.held_in).sort()).toEqual(['Pocket Gun', undefined]);
  expect(of('Basic').map((i) => i.fired).sort()).toEqual([true, undefined]);
});

it('every changing inventory route is on a limiter of its own in server.ts, the reload too', async () => {
  type Layer = { route?: { path: string; methods: Record<string, boolean> } };
  const limited = (app as unknown as { _router: { stack: Layer[] } })._router.stack.flatMap((l) => (l.route ? [`${Object.keys(l.route.methods)[0]} ${l.route.path}`] : []));
  const { default: inventory } = await import('./inventory.js');
  const own = (inventory as unknown as { stack: Layer[] }).stack.flatMap((l) => (l.route && !l.route.methods.get ? [`${Object.keys(l.route.methods)[0]} /api/inventory${l.route.path}`] : []));
  expect(own).toContain('post /api/inventory/:characterId/weapons/:inventoryId/reload');
  expect(own.filter((r) => !limited.includes(r))).toEqual([]);
});
