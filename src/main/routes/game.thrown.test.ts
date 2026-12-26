// #497: thrown weapons and grenades through the real app and SQLite (Core Rulebook PDF p.132, p.177). Invented [EXAMPLE] data.
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, combatService, db, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYNTHETIC_CORE, SYN_RANGE_TABLE, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import { AIM_ERRORS } from '../../shared/combat/aimedShot.js';
import { ENCOUNTER_ERRORS, WEAPON_ERRORS } from '../../shared/combat/combatants.js';
import { RANGE_ERRORS } from '../../shared/combat/rangeTable.js';
import type { CombatResult, CombatStatus, EncounterView } from '../../shared/types/combat.js';

const weapon = (name: string, more: object) => ({ name, damage: '2d6', rof: 2, cost: 50, availability: 'costly', description: '[EXAMPLE] invented.', ...more });
const blade = (name: string, more: object = {}) => weapon(name, { type: 'melee', skill: 'Melee Weapon', melee_class: 'light', ...more });
const ammo = (name: string, effect: string) => ({ name, cost: 25, availability: 'premium', compatible_ammo_types: ['grenade'], cost_unit: 'per_unit', effect });
const LAUNCHER = weapon('Grenade Launcher', { type: 'ranged', skill: 'Heavy Weapons', damage: '3d6', rof: 1, magazine: 2, hands: 2, ammo_type: 'grenade' });
const TABLE = [...SYN_RANGE_TABLE, {
  name: '[EXAMPLE] launcher range', mode: 'single', weapon: 'Grenade Launcher', bands: [{ from: 0, to: 9, dv: 8 }, { from: 10, to: 19, dv: 11 }, { from: 20, to: 60, dv: 14 }],
}];
const seed = (over: object = {}) => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [blade('Tin Knife'), blade('Junk Knife', { quality: 'poor' }), weapon('Curved Stick', { type: 'exotic', skill: 'Athletics', damage: '1d6' }),
      weapon('Quick Pistol', { type: 'ranged', skill: 'Handgun', magazine: 8 }), LAUNCHER],
    ammunition: [...SYNTHETIC_CORE.ammunition, ammo('Plain Ammunition', 'It has no special features.'), ammo('Odd Ammunition', '[EXAMPLE] It hums.')],
    'range-table': TABLE, ...over,
  } as never);
  gameDataService.reloadGameData();
};
beforeAll(() => { seed(); });

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
const seq = (...dice: number[]) => () => { const d = dice.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; };

async function scene(npcStats: object = { REF: 8, DEX: 6 }) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Throws', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 3, DEX: 7, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [{ name: 'Athletics', level: 4 }, { name: 'Handgun', level: 1 }], death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const buy = (itemKey: string, quantity = 1, more: object = {}) => inventoryService.checkout(c, [{ itemKey, quantity, ...more }] as never, 'street').items[0].id;
  const own = (name: string, quantity = 1) => { const row = buy(`weapons:${name.toLowerCase()}`, quantity); inventoryService.setEquipped(c, row, true); return row; };
  const grenade = (name = 'Plain', quantity = 1) => buy(`ammunition:${name.toLowerCase()} ammunition`, quantity, { ammoType: 'grenade' });
  ok(await post('/api/game/encounter', { campaign_id: id }), 201);
  ok(await post(`/api/game/encounter/${id}/combatants`, { name: '[EXAMPLE] Ganger', stats: npcStats, hp_max: 60, armor: { body: { current: 7, max: 7 } }, skills: { Athletics: 2 } }), 201);
  const e = ok(await request(app).get(`/api/game/encounter/${id}`)).body.encounter as EncounterView;
  const [player, npc] = ['player', 'npc'].map((k) => e.combatants.find((x) => x.kind === k)!.id);
  const base = { campaign_id: id, encounter_id: e.id, attacker_id: player, target_id: npc, attack_kind: 'thrown', distance: 12 };
  const http = (row: string | undefined, more: object = {}) => post('/api/game/attack', { ...base, ...(row ? { weapon_inventory_id: row } : {}), ...more });
  const theirs = (more: object = {}) => post('/api/game/attack', { ...base, attacker_id: npc, target_id: player, ...more });
  const toss = (row: string, dice: number[], more: object = {}): Promise<CombatResult> => combatService.resolveAttack(id, {
    encounterId: e.id, attackerId: player, targetId: npc, attackKind: 'thrown', weaponInventoryId: row, distance: 12, location: 'body', dodge: false, modifiers: [], ...more,
  }, seq(...dice));
  const rows = () => inventoryService.getInventory(c).filter((r) => r.item_category !== 'cyberware');
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  return { id, c, own, grenade, player, npc, http, theirs, toss, rows, status };
}

describe('a thrown weapon', () => {
  it('rolls DEX + Athletics against its own entry of the range table, and armor counts whole', async () => {
    const s = await scene();
    // 7 + 4 + 5 = 16 against DV 11; 5 + 4 = 9 through SP 7 (a blow would halve it)
    const r = await s.toss(s.own('Tin Knife'), [5, 5, 4]);
    expect(r).toMatchObject({ attack: { stat: 7, skill: 4, rollResult: 16, dv: 11, hit: true }, range: { weapon: 'Grenade Launcher', dv: 11 }, thrown: true, damage: { raw_damage: 9 }, hp_after: 58 });
    expect(await s.toss(s.own('Curved Stick'), [2, 1])).toMatchObject({ attack: { stat: 7, skill: 4, rollResult: 13, hit: true } }); // a weapon made for it
  });

  it('can be dodged like a bullet, and by nobody else', async () => {
    const s = await scene();
    expect(await s.toss(s.own('Tin Knife'), [9, 4], { dodge: true })).toMatchObject({ defense: { mode: 'dodge', total: 15 }, attack: { rollResult: 15, hit: false } });
    const slow = await scene({ REF: 7, DEX: 6 });
    await expect(slow.toss(slow.own('Tin Knife'), [], { dodge: true })).rejects.toThrow(ENCOUNTER_ERRORS.DEFENDER_CANNOT_DODGE);
  });

  it('leaves the hand, hit or miss, and is thrown again only after it is equipped again; the rest of a stack stays in hand', async () => {
    const s = await scene();
    const knife = s.own('Tin Knife', 3);
    expect(await s.toss(knife, [2], { distance: 25 })).toMatchObject({ attack: { rollResult: 13, dv: 14, hit: false }, thrown: true });
    expect(s.rows().map((r) => [r.quantity, r.equipped, r.id === knife]).sort()).toEqual([[1, 0, true], [2, 1, false]]);
    await expect(s.toss(knife, [])).rejects.toThrow(WEAPON_ERRORS.NOT_EQUIPPED);
    inventoryService.setEquipped(s.c, knife, true);
    await s.toss(knife, [9, 1, 1]);
    expect(s.rows().find((r) => r.id === knife)).toMatchObject({ equipped: 0, quantity: 1 });
  });

  it('of Poor quality jams on a natural 1, on the thrown one of a stack', async () => {
    const s = await scene();
    const knife = s.own('Junk Knife', 2);
    expect(await s.toss(knife, [1, 5])).toMatchObject({ weapon_jammed: true, jammed_inventory_id: knife, thrown: true });
    expect(s.rows().map((r) => [r.id === knife, r.quantity, r.equipped, JSON.parse(r.item_data).jammed === true]).sort()).toEqual([[false, 1, 1, false], [true, 1, 0, true]]);
  });

  it('is refused beyond 25 m, without the entry of the table, for a gun, without a weapon, and with typed numbers', async () => {
    const s = await scene();
    const knife = s.own('Tin Knife');
    expect(await said(s.http(knife, { distance: 26 }))).toEqual([409, RANGE_ERRORS.OUT_OF_RANGE]);
    expect(await said(s.http(knife, { distance: undefined }))).toEqual([400, RANGE_ERRORS.DISTANCE_REQUIRED]);
    expect(await said(s.http(knife, { dv: 1 }))).toEqual([400, RANGE_ERRORS.DV_FROM_TABLE]);
    expect(await said(s.http(undefined, { weapon_damage: '20d12' }))).toEqual([400, WEAPON_ERRORS.REQUIRED]);
    for (const [row, more] of [[s.own('Quick Pistol'), {}], [knife, { weapon_damage: '9d6' }]] as const) expect(await said(s.http(row, more))).toEqual([400, WEAPON_ERRORS.MISMATCH]);
    seed({ 'range-table': SYN_RANGE_TABLE });
    try { expect(await said(s.http(knife))).toEqual([409, RANGE_ERRORS.NO_TABLE]); } finally { seed(); }
    expect(s.rows().find((r) => r.id === knife)).toMatchObject({ equipped: 1 }); // a refusal throws nothing
    ok(await s.http(knife, { distance: 25 }));
  });

  it('is the whole Action, also with a weapon that could strike twice', async () => {
    const s = await scene();
    ok(await post(`/api/game/encounter/${s.id}/initiative`));
    const [a, b] = [s.own('Tin Knife'), s.own('Curved Stick')];
    ok(await s.http(a));
    expect(await said(s.http(b))).toEqual([409, NETRUN_ERRORS.MEAT_USED]);
    expect(s.rows().find((r) => r.id === b)).toMatchObject({ equipped: 1 });
  });

  it('of an NPC: a catalog melee weapon by name or typed dice, with the quality of its melee weapon', async () => {
    const s = await scene();
    ok(await request(app).patch(`/api/game/encounter/${s.id}/combatants/${s.npc}`).send({ weapon_quality: { melee: 'excellent', ranged: 'poor' } }));
    const r = ok(await s.theirs({ weapon_name: 'Tin Knife' })).body as CombatResult;
    expect(r).toMatchObject({ attack: { stat: 6, skill: 2, modifier: 1 }, range: { dv: 11 }, thrown: true });
    ok(await s.theirs({ weapon_damage: '1d6' }));
    expect(await said(s.theirs({ weapon_name: 'Quick Pistol' }))).toEqual([400, WEAPON_ERRORS.MISMATCH]);
  });
});

describe('a thrown grenade', () => {
  it('has the dice of the launcher, is used up one at a time, and is never aimed', async () => {
    const s = await scene();
    const g = s.grenade('Plain', 2);
    expect((await s.status()).weapons).toMatchObject([{ inventory_id: g, name: 'Plain Ammunition (grenade)', kind: 'thrown', damage: '3d6', grenade: true, equipped: true, quantity: 2 }]);
    await expect(s.toss(g, [], { location: 'head' })).rejects.toThrow(AIM_ERRORS.AREA_ATTACK);
    expect(await s.toss(g, [5, 4, 4, 4])).toMatchObject({ attack: { stat: 7, skill: 4 }, ammo: { name: 'Plain Ammunition' }, thrown: true, damage: { raw_damage: 12 } });
    expect(s.rows()).toMatchObject([{ id: g, quantity: 1 }]);
    expect(await s.toss(g, [2], { distance: 25 })).toMatchObject({ attack: { hit: false }, ammo: { name: 'Plain Ammunition' } });
    expect(s.rows()).toEqual([]);
  });

  it('that does more is said to be the GM\'s; one loaded into an implant, or no grenade, cannot be thrown', async () => {
    const s = await scene();
    expect(await s.toss(s.grenade('Odd'), [5, 1, 1, 1])).toMatchObject({ ammo: { gm: true } });
    const g = s.grenade();
    const setData = (more: object) => db.getDatabase().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ?')
      .run(JSON.stringify({ ...JSON.parse(s.rows().find((r) => r.id === g)!.item_data), ...more }), g);
    setData({ ammo_type: 'rocket' });
    expect((await s.http(g)).status).toBe(404);
    setData({ ammo_type: 'grenade' });
    expect((await s.http(g, { attack_kind: 'ranged', weapon_type: 'Pistol' })).status).toBe(400); // it is thrown, not shot
    seed({ weapons: [blade('Tin Knife')] });
    try { expect(await said(s.http(g))).toEqual([409, WEAPON_ERRORS.NO_DAMAGE]); } finally { seed(); }
    expect(s.rows()).toMatchObject([{ id: g, quantity: 1 }]);
  });
});
