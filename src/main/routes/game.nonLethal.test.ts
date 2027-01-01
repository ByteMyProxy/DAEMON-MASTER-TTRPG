// #603: non-lethal and utility exotics through the real app and SQLite: stun weapons, a flamethrower, acid paintballs, a dart gun and
// battery packs (Core Rulebook PDF p.348-350). Invented [EXAMPLE] data; ammunition is named as the rules name it.
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, combatService, db, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYN_HEAD_ARMOR, SYN_RANGE_TABLE, atDv, synKey, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { EXOTIC_ERRORS } from '../../shared/combat/exoticRules.js';
import { BATTERY_ERRORS, BATTERY_KEY } from '../../shared/data/battery.js';
import { MAGAZINE_ERRORS } from '../../shared/data/magazine.js';
import { projectInventoryForGM } from '../services/chat/inventoryProjection.js';
import type { AreaAttackResult, CombatResult, CombatStatus, EncounterView } from '../../shared/types/combat.js';

const exotic = (name: string, exotic_rules: object, more: object = {}) => ({
  name, type: 'exotic', damage: '3d6', rof: 1, magazine: 6, cost: 90, skill: 'Handgun', hands: 1, ammo_type: 'medium_pistol', counterpart: 'Pistol', availability: 'premium', description: '[EXAMPLE]', exotic_rules, ...more,
});
const STUN = { leaves_at_one: true, no_ablation: true };
const POWER = { magazine: undefined, ammo_type: undefined, no_critical_injury: true };
const WEAPONS = [
  exotic('Zap Stick', STUN, { ...POWER, skill: 'Melee Weapon', melee_class: 'medium', counterpart: undefined, no_critical_injury: true }),
  exotic('Zap Gun', { ...STUN, battery: { shots: 3, hours: 1, cost: 70 } }, { ...POWER, rof: 2 }),
  exotic('Slow Gun', { battery: { shots: 4, hours: 3, cost: 60 } }, POWER),
  exotic('Shaky Gun', { battery: { shots: 3 } }, { ...POWER, quality: 'poor' }),
  exotic('Paint Gun', { no_damage: true, lowers_sp: { by: 2, with: 'acid' } }, { no_critical_injury: true }),
  exotic('Torch', { no_aimed: true, loads: { type: 'shell', only: 'named', named: 'incendiary' } }, { skill: 'Heavy Weapons', ammo_type: 'slug', counterpart: 'Shotgun', magazine: 4, burns: 5, no_critical_injury: true }),
  exotic('Needler', { magazine: 5, loads: { type: 'arrow', only: 'non_basic' } }, { ammo_type: 'arrow', magazine: 5 }),
];
const ammo = (name: string, effect: string, more: object = {}) => ({ name: `${name} Ammunition`, cost: 20, availability: 'premium', compatible_ammo_types: ['bullet', 'arrow', 'slug', 'shell'], cost_unit: 'per_10_units', effect, ...more });
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: WEAPONS,
    ammunition: [ammo('Basic', 'It has no special features.'), ammo('Glowing', 'It has no special features.'), ammo('Incendiary', 'If the damage gets through armor you ignite the target, and they take 2 damage directly to their HP whenever they end their Turn.')],
    'range-table': SYN_RANGE_TABLE,
  } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };

async function scene({ hp = 200 } = {}) {
  const body = 6;
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Stun', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 8, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: body, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: ['Handgun', 'Heavy Weapons', 'Melee Weapon', 'Athletics', 'Autofire'].map((name) => ({ name, level: 4 })), death_save: body, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const buy = (itemKey: string, quantity = 1, more: object = {}) => inventoryService.checkout(c, [{ itemKey, quantity, ...more }] as never, 'street').items[0].id;
  const own = (name: string, quantity = 1) => { const row = buy(`weapons:${name.toLowerCase()}`, quantity); inventoryService.setEquipped(c, row, true); return row; };
  const lot = (name = 'Basic', lots = 1, ammoType = 'rifle') => buy(`ammunition:${name.toLowerCase()} ammunition`, lots, { ammoType });
  const armed = (name: string, type: string) => { const row = own(name); inventoryService.reloadWeapon(c, row, lot('Basic', 1, type)); return row; };
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const seen = async (row: string) => (await status()).weapons.find((w) => w.inventory_id === row)!;
  const data = (row: string) => JSON.parse(inventoryService.getInventory(c).find((r) => r.id === row)?.item_data ?? '{}') as Record<string, unknown>;
  ok(await post('/api/game/encounter', { campaign_id: id }), 201);
  const view = async () => ok(await request(app).get(`/api/game/encounter/${id}`)).body.encounter as EncounterView;
  const add = async (name: string, more: object = {}) => {
    ok(await post(`/api/game/encounter/${id}/combatants`, { name: `[EXAMPLE] ${name}`, stats: { REF: 8, DEX: 3, BODY: 6 }, skills: { Handgun: 4, 'Melee Weapon': 4 }, hp_max: hp, armor: { head: { current: 9, max: 9 }, body: { current: 10, max: 10 } }, ...more }), 201);
    return (await view()).combatants.find((x) => x.name === `[EXAMPLE] ${name}`)!.id;
  };
  const npc = await add('Ganger');
  const e = await view();
  const player = e.combatants.find((x) => x.kind === 'player')!.id;
  const row = async (which: string) => (await view()).combatants.find((x) => x.id === which)!;
  const dice = async <T>(run: (rng: () => number) => Promise<T>, values: number[]): Promise<T> => {
    const left = [...values];
    const r = await run(() => { const d = left.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; });
    expect(left).toEqual([]);
    return r;
  };
  const attack = (more: object, ...values: number[]): Promise<CombatResult> => dice((rng) => combatService.resolveAttack(id, {
    encounterId: e.id, attackerId: player, targetId: npc, attackKind: 'ranged', location: 'body', distance: atDv(13), dodge: false, modifiers: [], ...more,
  } as never, rng), values);
  const melee = (more: object, ...values: number[]) => attack({ attackKind: 'melee', distance: undefined, inReach: true, ...more }, ...values);
  const shield = async () => { // somebody else, held in front of the ganger
    const held = await add('Held');
    ok(await post(`/api/game/encounter/${id}/combatants/${held}/condition`, { unconscious: true }));
    ok(await post('/api/game/grab', { campaign_id: id, attacker_id: npc, target_id: held, in_reach: true, goal: 'hold' }));
    ok(await post('/api/game/grapple', { campaign_id: id, combatant_id: npc, act: 'human_shield' }));
    return held;
  };
  const area = (more: object, ...values: number[]): Promise<AreaAttackResult> => dice((rng) => combatService.areaAttack(id, {
    encounterId: e.id, attackerId: player, mode: 'blast', attackKind: 'ranged', distance: 5, targets: [{ id: npc, dodge: false }], modifiers: [], ...more,
  } as never, rng) as Promise<AreaAttackResult>, values);
  const http = (item: string, more: object = {}) => post('/api/game/attack', { campaign_id: id, encounter_id: e.id, attacker_id: player, target_id: npc, attack_kind: 'ranged', weapon_inventory_id: item, distance: atDv(13), ...more });
  const reload = (item: string, item_id: string | null) => post(`/api/inventory/${c}/weapons/${item}/reload`, { item_id });
  const next = async () => { const v = await view(); ok(await post(`/api/game/encounter/${id}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })); };
  const count = async () => { ok(await post(`/api/game/encounter/${id}/initiative`)); await myTurn(); };
  const myTurn = async () => { do await next(); while ((await view()).active_combatant_id !== player); };
  return { shield, id, c, e, npc, player, buy, own, lot, armed, status, seen, data, add, view, row, attack, melee, area, http, reload, next, count, myTurn };
}


const HIT = 9; // the player's die against DV 13: REF 8 + level 4

describe('stun weapons (Core PDF p.350)', () => {
  it('leave whoever would drop below 1 HP Unconscious at 1 HP: no ablation, no Critical Injury', async () => {
    const s = await scene({ hp: 5 });
    const stick = s.own('Zap Stick');
    const r = await s.melee({ weaponInventoryId: stick }, 2, HIT, 6, 6, 5); // 17 against SP 10 halved
    expect(r).toMatchObject({ attack: { hit: true }, hp_before: 5, hp_after: 1, unconscious: true, death_save_required: false });
    expect(r).not.toHaveProperty('critical_injuries');
    const row = await s.row(s.npc);
    expect(row).toMatchObject({ unconscious: true, defeated: false, critical_injuries: [], hp: { current: 1 }, armor: { body: { current: 10 } } });
  });

  it('hurt like any weapon above that, and stop at 1 HP for somebody who has exactly 1', async () => {
    const s = await scene();
    const stick = s.own('Zap Stick');
    const r = await s.melee({ weaponInventoryId: stick }, 2, HIT, 6, 6, 5);
    expect(r).toMatchObject({ hp_after: 188 });
    expect(r).not.toHaveProperty('unconscious');
    const weak = await s.add('Weak', { hp_max: 1 });
    expect(await s.melee({ weaponInventoryId: stick, targetId: weak }, 2, HIT, 1, 1, 1)).not.toHaveProperty('unconscious'); // armor stops it
    expect(await s.melee({ weaponInventoryId: stick, targetId: weak }, 2, HIT, 6, 6, 5)).toMatchObject({ hp_before: 1, hp_after: 1, unconscious: true });
  });

  it('do not heal somebody at 0 HP', async () => {
    const s = await scene({ hp: 5 });
    ok(await post(`/api/game/encounter/${s.id}/combatants/${s.npc}/damage`, { amount: 5 }));
    const r = await s.melee({ weaponInventoryId: s.own('Zap Stick') }, 2, HIT, 6, 6, 5);
    expect(r).toMatchObject({ hp_before: 0, hp_after: 0, death_save_required: true });
    expect(r).not.toHaveProperty('unconscious');
    expect(r).not.toHaveProperty('critical_injuries');
  });

  it('put the character out as well, and somebody held in the way', async () => {
    const s = await scene();
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 38 }));
    const r = await s.melee({ attackerId: s.npc, targetId: s.player, weaponName: 'Zap Stick' }, 1, 10, 2, 5, 4, 4);
    expect(r).toMatchObject({ hp_before: 2, hp_after: 1, unconscious: true, death_save_required: false });
    expect((await s.row(s.player)).unconscious).toBe(true);
    const t = await scene({ hp: 4 });
    const held = await t.shield();
    const shot = await t.attack({ weaponInventoryId: t.own('Zap Gun'), interpose: true }, HIT, 6, 6, 5);
    expect(shot.human_shield).toMatchObject({ id: held, hp_after: 1, unconscious: true });
    expect((await t.row(t.npc)).hp?.current).toBe(4);
  });

  it('leave a Defense at 1 HP, where nobody can go out', async () => {
    const s = await scene({ hp: 5 });
    db.getDatabase().prepare("UPDATE encounter_combatants SET defense_spot = '' WHERE id = ?").run(s.npc);
    const r = await s.melee({ weaponInventoryId: s.own('Zap Stick') }, 2, HIT, 6, 6, 5);
    expect(r).toMatchObject({ hp_after: 1 });
    expect(r).not.toHaveProperty('unconscious');
  });
});

describe('a flamethrower (Core PDF p.349)', () => {
  it('fires with Heavy Weapons, takes incendiary shells only and makes no Aimed Shot', async () => {
    const s = await scene();
    const torch = s.own('Torch');
    expect(await s.seen(torch)).toMatchObject({ skill: 'Heavy Weapons', shell_only: true, limits: { no_aimed: true } });
    expect(await said(s.reload(torch, s.lot('Glowing', 1, 'shell')))).toEqual([400, MAGAZINE_ERRORS.WRONG_ITEM]);
    expect(await said(s.reload(torch, s.lot('Incendiary', 1, 'slug')))).toEqual([400, MAGAZINE_ERRORS.WRONG_ITEM]);
    ok(await s.reload(torch, s.lot('Incendiary', 1, 'shell')));
    const r = await s.area({ mode: 'shell', distance: undefined, weaponInventoryId: torch }, 9, 6, 6, 5);
    expect(r.targets[0]).toMatchObject({ ignited: 5 });
    expect(r.targets[0]).not.toHaveProperty('critical_injuries');
  });

  it('its fire takes the place of a lesser one, never the other way round', async () => {
    const s = await scene();
    const torch = s.own('Torch');
    ok(await s.reload(torch, s.lot('Incendiary', 1, 'shell')));
    const burning = async () => (await s.row(s.npc)).burning;
    const lesser = s.own('Needler');
    ok(await s.reload(lesser, s.lot('Incendiary', 1, 'arrow')));
    expect(await s.attack({ weaponInventoryId: lesser }, HIT, 6, 5, 5)).toMatchObject({ ignited: 2 });
    expect(await burning()).toBe(2);
    await s.area({ mode: 'shell', distance: undefined, weaponInventoryId: torch }, 9, 6, 6, 5);
    expect(await burning()).toBe(5);
    await s.attack({ weaponInventoryId: lesser }, HIT, 6, 5, 5);
    expect(await burning()).toBe(5);
  });
});

describe('acid paintballs (Core PDF p.348)', () => {
  it('take SP off the armor at the place they hit, and hurt nobody', async () => {
    const s = await scene();
    const gun = s.armed('Paint Gun', 'medium_pistol');
    expect(await s.seen(gun)).toMatchObject({ no_damage: true, filling: 'acid', loaded: 'Basic Ammunition (medium pistol)' });
    const plain = await s.attack({ weaponInventoryId: gun }, HIT);
    expect(plain).toMatchObject({ gm_effect: true, hp_after: 200 });
    const body = await s.attack({ weaponInventoryId: gun, filled: true }, HIT);
    expect(body).toMatchObject({ hp_after: 200, damage: { armor_lowered: true, penetrating_damage: 0, bonus_damage: 0, ablated: [{ sp_before: 10, sp_after: 8 }] }, ammo: { left: 4 } });
    expect(body).not.toHaveProperty('gm_effect');
    expect(body).not.toHaveProperty('critical_injuries');
    await s.attack({ weaponInventoryId: gun, filled: true, location: 'head', modifiers: [{ source: 'manual', label: 'x', value: 8 }] }, HIT);
    expect((await s.row(s.npc)).armor).toMatchObject({ head: { current: 7 }, body: { current: 8 } });
    const miss = await s.attack({ weaponInventoryId: gun, filled: true, modifiers: [{ source: 'manual', label: 'x', value: -9 }] }, 2);
    expect(miss).not.toHaveProperty('damage');
  });

  it('eat the armor of the character at that place, and of somebody held in the way', async () => {
    const s = await scene();
    const vest = s.buy(synKey('armor', SYN_HEAD_ARMOR));
    inventoryService.setEquipped(s.c, vest, true, 'head');
    const before = inventoryService.getArmorSources(s.c).find((a) => a.current > 0)!.current;
    const r = await s.attack({ attackerId: s.npc, targetId: s.player, weaponName: 'Paint Gun', filled: true, location: 'head', modifiers: [{ source: 'manual', label: 'x', value: 8 }] }, 9);
    expect(r).toMatchObject({ hp_after: 40, damage: { armor_lowered: true } });
    expect(inventoryService.getArmorSources(s.c).find((a) => a.max > 0)!.current).toBe(before - 2);
    const t = await scene();
    const held = await t.shield();
    const shot = await t.attack({ weaponInventoryId: t.armed('Paint Gun', 'medium_pistol'), filled: true, interpose: true }, HIT);
    expect(shot.human_shield).toMatchObject({ id: held, hp_after: 200, damage: { armor_lowered: true } });
    expect((await t.row(held)).armor.body.current).toBe(8);
  });

  it('are refused for any other weapon before a die, and cost what its own ammunition costs', async () => {
    const s = await scene();
    const gun = s.own('Zap Gun');
    expect(await said(s.http(gun, { filled: true }))).toEqual([400, EXOTIC_ERRORS.NOT_FILLED]);
    expect((await s.http(gun, { filled: 'yes' })).status).toBe(400);
    expect((await s.seen(gun)).rounds?.count).toBe(3);
    const before = inventoryService.getBalance(s.c);
    s.lot('Basic', 1, 'medium_pistol');
    expect(before - inventoryService.getBalance(s.c)).toBe(20);
  });
});

it('a dart gun takes special arrows only and is reloaded with one Action (Core PDF p.348)', async () => {
  const s = await scene();
  const needler = s.own('Needler');
  await s.count();
  expect(await said(s.reload(needler, s.lot('Basic', 1, 'arrow')))).toEqual([400, MAGAZINE_ERRORS.WRONG_ITEM]);
  ok(await s.reload(needler, s.lot('Glowing', 1, 'arrow')));
  expect(await s.seen(needler)).toMatchObject({ rounds: { count: 5, size: 5 } });
  expect((await s.http(needler)).status).toBe(409); // the Turn's Action is used
});

describe('battery packs (Core PDF p.349-350)', () => {
  it('run down with every shot, hit or miss, then refuse before Action and dice', async () => {
    const s = await scene();
    const gun = s.own('Zap Gun');
    expect(await s.seen(gun)).toMatchObject({ battery: true, rounds: { count: 3, size: 3 }, loads: [] });
    expect(await s.seen(gun)).not.toHaveProperty('untracked');
    expect(await s.attack({ weaponInventoryId: gun }, HIT, 1, 1, 1)).toMatchObject({ ammo: { left: 2 } });
    expect(await s.attack({ weaponInventoryId: gun, modifiers: [{ source: 'manual', label: 'x', value: -9 }] }, 2)).toMatchObject({ attack: { hit: false }, ammo: { left: 1 } });
    await s.attack({ weaponInventoryId: gun }, HIT, 1, 1, 1);
    expect(await s.seen(gun)).toMatchObject({ empty: true, rounds: { count: 0 } });
    await s.count();
    expect(await said(s.http(gun))).toEqual([409, BATTERY_ERRORS.EMPTY]);
    expect((await s.row(s.player)).turn_action).toBeNull();
    expect(await said(s.reload(gun, null))).toEqual([409, BATTERY_ERRORS.STAYS]);
  });

  it('are bought as gear at the price of the text and changed with an Action', async () => {
    const s = await scene();
    const gun = s.own('Zap Gun');
    const before = inventoryService.getBalance(s.c);
    s.buy('gear:battery pack (zap gun)', 2);
    expect(before - inventoryService.getBalance(s.c)).toBe(140);
    const packs = () => inventoryService.getInventory(s.c).filter((r) => r.item_key === 'gear:battery pack (zap gun)');
    const [pack] = packs();
    await s.attack({ weaponInventoryId: gun }, HIT, 1, 1, 1);
    await s.attack({ weaponInventoryId: gun }, HIT, 1, 1, 1);
    expect((await s.seen(gun)).loads).toEqual([{ item_id: pack.id, name: 'Battery Pack (Zap Gun)', rounds: 3 }]);
    await s.count();
    ok(await s.reload(gun, pack.id));
    expect((await s.row(s.player)).turn_action).not.toBeNull();
    expect((await s.seen(gun)).rounds?.count).toBe(3);
    expect(packs().map((p) => [p.quantity, s.data(p.id)[BATTERY_KEY] ?? 0]).sort()).toEqual([[1, 0], [1, 2]]);
    await s.myTurn();
    expect(await said(s.reload(gun, pack.id))).toEqual([409, BATTERY_ERRORS.NO_BETTER]);
    expect((await s.row(s.player)).turn_action).toBeNull();
  });

  it('take no pack of another weapon, of nobody else and nothing else', async () => {
    const [s, other] = [await scene(), await scene()];
    const gun = s.own('Zap Gun');
    await s.attack({ weaponInventoryId: gun }, HIT, 1, 1, 1);
    for (const id of [s.buy('gear:battery pack (slow gun)'), s.lot('Basic', 1, 'medium_pistol'), other.buy('gear:battery pack (zap gun)')]) {
      expect(await said(s.reload(gun, id))).toEqual([400, BATTERY_ERRORS.NOT_A_PACK]);
    }
    expect(inventoryService.getInventory(s.c).some((r) => r.item_key.includes('shaky'))).toBe(false);
    expect(gameDataService.getItemByKey('gear:battery pack (shaky gun)')).toBeUndefined(); // the text prints no price
  });

  it('run down in one weapon of a stack', async () => {
    const s = await scene();
    const gun = s.own('Zap Gun', 2);
    await s.attack({ weaponInventoryId: gun }, HIT, 1, 1, 1);
    const guns = inventoryService.getInventory(s.c).filter((r) => r.item_key === 'weapons:zap gun');
    expect(guns.map((g) => [g.quantity, g.equipped, s.data(g.id)[BATTERY_KEY] ?? 0]).sort()).toEqual([[1, 1, 0], [1, 1, 1]]);
  });

  it('keep the shot and the jam of a Poor weapon on the same one', async () => {
    const s = await scene();
    const gun = s.own('Shaky Gun', 2);
    const r = await s.attack({ weaponInventoryId: gun }, 1, 5);
    expect(r).toMatchObject({ weapon_jammed: true, jammed_inventory_id: gun });
    expect(s.data(gun)).toMatchObject({ jammed: true, [BATTERY_KEY]: 1 });
  });

  it('recharge with the hours, also one at a time, and never without a printed time', async () => {
    const s = await scene();
    const [zap, slow, shaky] = [s.own('Zap Gun'), s.own('Slow Gun'), s.own('Shaky Gun')];
    for (const item of [zap, slow, slow, slow, slow, shaky]) await s.attack({ weaponInventoryId: item }, HIT, 1, 1, 1);
    ok(await post(`/api/game/encounter/${s.id}/end`));
    const left = async () => { const st = await s.status(); return [zap, slow, shaky].map((x) => st.weapons.find((w) => w.inventory_id === x)!.rounds?.count); };
    const hour = async () => ok(await post('/api/game/pass-time', { campaign_id: s.id, hours: 1 }));
    expect(await left()).toEqual([2, 0, 2]);
    await hour();
    expect(await left()).toEqual([3, 1, 2]);
    await hour();
    await hour();
    expect(await left()).toEqual([3, 4, 2]);
    expect(s.data(slow)).not.toHaveProperty(BATTERY_KEY);
  });

  it('stay as they are in a copy of the inventory, and are told to the GM', async () => {
    const s = await scene();
    const gun = s.own('Zap Gun');
    await s.attack({ weaponInventoryId: gun }, HIT, 1, 1, 1);
    const row = inventoryService.getInventory(s.c).find((r) => r.id === gun)!;
    expect(inventoryService.batteryLeft(row)).toEqual({ left: 2, shots: 3 });
    expect(projectInventoryForGM([row], () => undefined as never, undefined, undefined, (r) => inventoryService.batteryLeft(r))[0].magazine).toBe('2 of 3 shots left in its battery pack');
    const to = (await scene()).c;
    inventoryService.cloneInventory(s.c, to);
    expect(inventoryService.batteryLeft(inventoryService.getInventory(to).find((r) => r.item_key === 'weapons:zap gun')!)?.left).toBe(2);
  });
});
