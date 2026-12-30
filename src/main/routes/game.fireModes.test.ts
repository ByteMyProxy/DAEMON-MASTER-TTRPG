// #271: Autofire on POST /api/game/attack and shotgun shells on POST /api/game/area-attack, through the real app and SQLite
// (Core Rulebook PDF p.174-175). Invented [EXAMPLE] data; 'Basic' ammunition is named as the rule names it.
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, combatService, db, gameDataService, inventoryService, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { installKit } from '../services/netrunning/__fixtures__/dive.js';
import { SYNTHETIC_CORE, SYN_BODY_ARMOR, atDv, SYN_PROGRAM_CYBERDECK, SYN_RANGE_TABLE, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { FIRE_ERRORS } from '../../shared/combat/fireModes.js';
import { ATTACK_ERRORS } from '../../shared/combat/attackAction.js';
import { ENCOUNTER_ERRORS, WEAPON_ERRORS } from '../../shared/combat/combatants.js';
import { RANGE_ERRORS } from '../../shared/combat/rangeTable.js';
import { MAGAZINE_ERRORS } from '../../shared/data/magazine.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import { LUCK_ERRORS } from '../../shared/rules/luck.js';
import type { AreaAttackRequest, AttackRequest } from '../services/combat/CombatService.js';
import type { AreaAttackResult, CombatResult, CombatStatus, EncounterView } from '../../shared/types/combat.js';

const gun = (name: string, more: object = {}) => ({
  name, type: 'ranged', damage: '5d6', rof: 1, magazine: 25, cost: 50, skill: 'Shoulder Arms', hands: 2, ammo_type: 'bullet', availability: 'costly', description: '[EXAMPLE] invented.', ...more,
});
const slug = (more: object = {}) => ({ damage: '4d6', magazine: 4, ammo_type: 'slug', alt_fire: { shotgun_shell: true }, ...more });
const WEAPONS = [
  gun('Burst Rifle', { alt_fire: { autofire: 4 } }), gun('Quick Rifle', { rof: 2 }), gun('Loose Rifle', { alt_fire: { autofire: 3 }, magazine: undefined }),
  gun('Boomstick', slug()), gun('Junk Boomstick', slug({ quality: 'poor' })), gun('Loose Boomstick', slug({ magazine: undefined })), gun('Slug Pistol', { magazine: 2, ammo_type: 'slug' }),
];
const ammo = (name: string, effect: string, more: object = {}) => ({ name: `${name} Ammunition`, cost: 20, availability: 'premium', compatible_ammo_types: ['bullet', 'slug', 'shell'], cost_unit: 'per_10_units', effect, ...more });
const seed = (over: object = {}) => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: WEAPONS, ammunition: [...SYNTHETIC_CORE.ammunition, ammo('Basic', 'It has no special features.'), ammo('Biting', 'With it you ablate armor by 3 instead of 1.')], ...over,
  } as never);
  gameDataService.reloadGameData();
};
beforeAll(() => { seed(); });

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
/** Exactly these dice, and every one of them. */
const seq = (...dice: number[]) => ({ next: () => { const d = dice.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; }, left: dice });

/** Distances of the invented Autofire entries for a Rifle. */
const [DV13, DV16] = [5, 35];

async function scene({ skills = [] as object[], role = 'Solo', stats = {} } = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Bursts', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role, role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5, ...stats },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [{ name: 'Autofire', level: 5 }, { name: 'Shoulder Arms', level: 2 }, ...skills], death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const checkout = (itemKey: string, quantity: number, more: object = {}) => inventoryService.checkout(c, [{ itemKey, quantity, ...more }] as never, 'street').items[0].id;
  const lot = (name: string, ammoType: string, quantity = 1) => checkout(`ammunition:${name.toLowerCase()} ammunition`, quantity, { ammoType });
  const own = (name: string) => {
    for (const w of inventoryService.getInventory(c)) if (w.item_category === 'weapons' && w.equipped === 1) inventoryService.setEquipped(c, w.id, false);
    const row = checkout(`weapons:${name.toLowerCase()}`, 1);
    inventoryService.setEquipped(c, row, true);
    return row;
  };
  const armed = (name: string, ammoType: string, lots = 1, kind = 'Basic') => { const row = own(name); inventoryService.reloadWeapon(c, row, lot(kind, ammoType, lots)); return row; };
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const seen = async (row: string) => (await status()).weapons.find((w) => w.inventory_id === row)!;
  ok(await post('/api/game/encounter', { campaign_id: id }), 201);
  const add = async (name: string, more: object = {}) => {
    ok(await post(`/api/game/encounter/${id}/combatants`, { name: `[EXAMPLE] ${name}`, stats: { REF: 8, DEX: 6 }, hp_max: 200, armor: { head: { current: 9, max: 9 }, body: { current: 5, max: 5 } }, ...more }), 201);
    return (await view()).combatants.find((x) => x.name === `[EXAMPLE] ${name}`)!.id;
  };
  const view = async () => ok(await request(app).get(`/api/game/encounter/${id}`)).body.encounter as EncounterView;
  const npc = await add('Ganger');
  const e = await view();
  const player = e.combatants.find((x) => x.kind === 'player')!.id;
  const row = async (which: string) => (await view()).combatants.find((x) => x.id === which)!;
  const base = { campaign_id: id, encounter_id: e.id, attacker_id: player };
  const dice = async <T>(run: (rng: () => number) => Promise<T>, ...values: number[]): Promise<T> => {
    const rng = seq(...values);
    const r = await run(rng.next);
    expect(rng.left).toEqual([]);
    return r;
  };
  const burst = (weapon: string | undefined, values: number[], more: Partial<AttackRequest> = {}): Promise<CombatResult> => dice((rng) => combatService.resolveAttack(id, {
    encounterId: e.id, attackerId: player, targetId: npc, weaponInventoryId: weapon, attackKind: 'ranged', fireMode: 'autofire', location: 'body', distance: DV16, dodge: false, modifiers: [], ...more,
  } as AttackRequest, rng), ...values);
  const shell = (weapon: string | undefined, targets: AreaAttackRequest['targets'], values: number[], more: Partial<AreaAttackRequest> = {}): Promise<AreaAttackResult> => dice((rng) => combatService.areaAttack(id, {
    encounterId: e.id, attackerId: player, weaponInventoryId: weapon, mode: 'shell', targets, modifiers: [], ...more,
  } as AreaAttackRequest, rng), ...values);
  const http = (weapon: string | undefined, more: object = {}) => post('/api/game/attack', { ...base, target_id: npc, attack_kind: 'ranged', weapon_inventory_id: weapon, fire_mode: 'autofire', distance: DV13, ...more });
  const area = (weapon: string | undefined, more: object = {}) => post('/api/game/area-attack', { ...base, mode: 'shell', weapon_inventory_id: weapon, targets: [{ id: npc }], ...more });
  const count = async () => { ok(await post(`/api/game/encounter/${id}/initiative`)); };
  return { id, c, e, npc, player, own, armed, lot, seen, status, add, view, row, burst, shell, http, area, count };
}
const at = (...ids: string[]) => ids.map((id) => ({ id, dodge: false }));

describe('Autofire', () => {
  it('rolls the Autofire skill against the Autofire DV; 2d6 times the margin, then armor', async () => {
    const s = await scene();
    const item = s.armed('Burst Rifle', 'bullet', 3);
    expect(await s.seen(item)).toMatchObject({ autofire: 4, rounds: { count: 25, size: 25 } });
    // 8 + 5 + 7 = 20 against DV 16: four over, 4 + 6 = 10, times 4
    const r = await s.burst(item, [7, 4, 6]);
    expect(r).toMatchObject({
      attack: { stat: 8, skill: 5, rollResult: 20, dv: 16, hit: true }, range: { weapon: 'Rifle', dv: 16 },
      autofire: { rounds: 10, max: 4, times: 4 }, damage: { raw_damage: 40, penetrating_damage: 35, sp_after_ablation: 4 },
      ammo: { name: 'Basic Ammunition', left: 15 }, hp_before: 200, hp_after: 165,
    });
  });

  it('never multiplies by more than the weapon says, and by one at least', async () => {
    const s = await scene();
    const item = s.armed('Burst Rifle', 'bullet', 3);
    expect(await s.burst(item, [9, 1, 2], { distance: DV13 })).toMatchObject({ attack: { rollResult: 22 }, autofire: { times: 4 }, damage: { raw_damage: 12 } });
    expect(await s.burst(item, [4, 1, 2])).toMatchObject({ attack: { rollResult: 17 }, autofire: { times: 1 }, damage: { raw_damage: 3 } });
  });

  it('a dodge is what it has to beat', async () => {
    const s = await scene();
    // dodge 6 + 0 + 9 = 15; burst 8 + 5 + 4 = 17
    expect(await s.burst(s.armed('Burst Rifle', 'bullet'), [9, 4, 3, 3], { dodge: true })).toMatchObject({ defense: { mode: 'dodge', total: 15 }, autofire: { times: 2 }, damage: { raw_damage: 12 } });
  });

  it('a miss spends the ten rounds too, out of every opened lot; fewer are refused with nothing spent', async () => {
    const s = await scene();
    const item = s.armed('Burst Rifle', 'bullet');
    inventoryService.useRound(s.c, inventoryService.getInventory(s.c).find((r) => JSON.parse(r.item_data).in_weapon === item)!);
    inventoryService.reloadWeapon(s.c, item, s.lot('Basic', 'bullet'));
    expect((await s.seen(item)).rounds?.count).toBe(19);
    const missed = await s.burst(item, [2]);
    expect(missed).toMatchObject({ attack: { hit: false }, autofire: { rounds: 10, max: 4 }, ammo: { left: 9 }, hp_after: 200 });
    expect(missed.autofire).not.toHaveProperty('times');
    expect(await said(s.http(item, { luck_spent: 2 }))).toEqual([409, FIRE_ERRORS.TOO_FEW]);
    expect((await s.seen(item)).rounds?.count).toBe(9);
  });

  it('two 6s are a Critical Injury as ever; the ammunition does what it says', async () => {
    const s = await scene();
    const r = await s.burst(s.armed('Burst Rifle', 'bullet', 1, 'Biting'), [4, 6, 6, 4, 4]);
    expect(r).toMatchObject({ damage: { raw_damage: 12, sp_after_ablation: 2, bonus_damage: 5 }, critical_injuries: [{ name: expect.any(String) }] });
  });

  it('is the whole Attack Action: never after a first shot, and nothing of it is spent then', async () => {
    const s = await scene();
    const quick = s.armed('Quick Rifle', 'bullet');
    const item = s.armed('Burst Rifle', 'bullet');
    await s.count();
    inventoryService.setEquipped(s.c, quick, true);
    await s.burst(quick, [2], { fireMode: undefined, distance: atDv(13) });
    expect(await said(s.http(item, { luck_spent: 1 }))).toEqual([409, ATTACK_ERRORS.ROF_ONE]);
    expect((await s.seen(item)).rounds?.count).toBe(10);
    const again = await scene();
    const other = again.armed('Burst Rifle', 'bullet', 3);
    await again.count();
    ok(await again.http(other));
    expect(await said(again.http(other))).toEqual([409, NETRUN_ERRORS.MEAT_USED]);
    await expect(again.burst(other, [])).rejects.toThrow(ATTACK_ERRORS.USED);
  });

  it('is refused for an aimed or a close attack, a weapon without it, an unknown mode and a missing table', async () => {
    const s = await scene();
    const item = s.armed('Burst Rifle', 'bullet');
    expect(await said(s.http(item, { location: 'head' }))).toEqual([400, FIRE_ERRORS.AIMED]);
    expect(await said(s.http(undefined, { attack_kind: 'brawling', distance: undefined, in_reach: true }))).toEqual([400, FIRE_ERRORS.RANGED]);
    for (const fire_mode of ['shell', 'burst', '', 3, null]) expect(await said(s.http(item, { fire_mode }))).toEqual([400, FIRE_ERRORS.MODE]);
    seed({ 'range-table': SYN_RANGE_TABLE.filter((r) => r.mode === 'single') });
    try { expect(await said(s.http(item))).toEqual([409, RANGE_ERRORS.NO_TABLE]); } finally { seed(); }
    expect(await said(s.http(s.armed('Quick Rifle', 'bullet')))).toEqual([409, FIRE_ERRORS.NO_AUTOFIRE]);
  });

  it('a weapon whose magazine the catalog does not say fires uncounted', async () => {
    const s = await scene();
    const r = await s.burst(s.own('Loose Rifle'), [5, 1, 1]);
    expect(r.autofire).toMatchObject({ rounds: 10, max: 3 });
    expect(r.ammo).toBeUndefined();
  });

  it('an NPC fires a catalog weapon by its name with its own Autofire skill, at the player too', async () => {
    const s = await scene();
    const thug = await s.add('Thug', { stats: { REF: 6, DEX: 6 }, skills: { Autofire: 6, 'Shoulder Arms': 1 } });
    const r = await s.burst(undefined, [5, 2, 3], { attackerId: thug, targetId: s.player, weaponName: 'Burst Rifle', weaponSkill: undefined, distance: DV13 });
    expect(r).toMatchObject({ attack: { stat: 6, skill: 6 }, autofire: { times: 4 }, damage: { raw_damage: 20 }, hp_before: 40, hp_after: 20 });
    expect((await s.status()).hp.current).toBe(20);
    expect(await said(s.http(undefined, { attacker_id: thug, target_id: s.player, weapon_damage: '3d6', weapon_skill: 'Shoulder Arms', weapon_type: 'Rifle' }))).toEqual([409, FIRE_ERRORS.NO_AUTOFIRE]);
  });
});

describe('a shotgun', () => {
  it('takes slugs or shells, one kind at a time, and says which', async () => {
    const s = await scene();
    const item = s.armed('Boomstick', 'slug');
    const shells = s.lot('Basic', 'shell');
    expect(await s.seen(item)).toMatchObject({ loaded: 'Basic Ammunition (slug)', rounds: { count: 4, size: 4 }, loads: [{ name: 'Basic Ammunition (shell)', rounds: 10 }, { name: 'Basic Ammunition (slug)', rounds: 6 }] });
    expect(await s.seen(item)).not.toHaveProperty('shell');
    inventoryService.reloadWeapon(s.c, item, shells); // a full magazine of the other kind
    expect(await s.seen(item)).toMatchObject({ loaded: 'Basic Ammunition (shell)', shell: true, rounds: { count: 4 } });
    const small = s.own('Slug Pistol'); // slugs only, next to a gun that takes both
    expect((await s.seen(small)).loads?.map((l) => l.name)).toEqual(['Basic Ammunition (slug)']);
    expect(() => inventoryService.reloadWeapon(s.c, small, s.lot('Basic', 'shell'))).toThrow(MAGAZINE_ERRORS.WRONG_ITEM);
  });

  it('what is loaded decides which attack it makes', async () => {
    const s = await scene();
    const item = s.armed('Boomstick', 'slug');
    expect(await said(s.area(item))).toEqual([409, FIRE_ERRORS.SLUG_LOADED]);
    expect((await s.burst(item, [2], { fireMode: undefined, distance: atDv(13), weaponType: 'Rifle' })).ammo).toEqual({ name: 'Basic Ammunition (slug)', left: 3 });
    inventoryService.reloadWeapon(s.c, item, s.lot('Basic', 'shell'));
    expect(await said(s.http(item, { fire_mode: undefined, weapon_type: 'Rifle' }))).toEqual([409, FIRE_ERRORS.SHELL_LOADED]);
    expect(await said(s.area(s.armed('Quick Rifle', 'bullet')))).toEqual([409, FIRE_ERRORS.NO_SHELLS]);
    expect(await said(s.area(s.own('Boomstick')))).toEqual([409, MAGAZINE_ERRORS.EMPTY]);
  });
});

describe('a shotgun shell', () => {
  it('is one roll against DV 13 and one roll of the damage, on the body of everybody in front', async () => {
    const s = await scene();
    const other = await s.add('Bruiser', { armor: { head: { current: 0, max: 0 }, body: { current: 12, max: 12 } } });
    const item = s.armed('Boomstick', 'shell');
    const r = await s.shell(item, at(s.npc, other), [5, 3, 4, 5]); // 8 + 2 + 5 = 15
    expect(r).toMatchObject({ area: 'shell', attack: { rollResult: 15, dv: 13, hit: true }, damage_rolls: [3, 4, 5], ammo: { name: 'Basic Ammunition (shell)', left: 3 } });
    expect(r.targets).toMatchObject([
      { target_id: s.npc, name: '[EXAMPLE] Ganger', hp_after: 193, damage: { raw_damage: 12, armor_sp: 5, sp_after_ablation: 4 } },
      { target_id: other, hp_after: 200, damage: { raw_damage: 12, armor_sp: 12, penetrating_damage: 0, sp_after_ablation: 12 } },
    ]);
    expect((await s.row(s.npc))).toMatchObject({ hp: { current: 193 }, armor: { head: { current: 9 }, body: { current: 4 } } });
  });

  it('a tie with the DV and a miss touch nobody, but spend the shell and can jam a Poor gun', async () => {
    const s = await scene();
    const item = s.armed('Junk Boomstick', 'shell');
    const tie = await s.shell(item, at(s.npc), [3]);
    expect(tie).toMatchObject({ attack: { rollResult: 13, hit: false }, targets: [], ammo: { left: 3 } });
    expect(tie).not.toHaveProperty('damage_rolls');
    const jam = await s.shell(item, at(s.npc), [1, 4]);
    expect(jam).toMatchObject({ weapon_jammed: true, jammed_inventory_id: item, ammo: { left: 2 } });
    expect(await said(s.area(item))).toEqual([409, WEAPON_ERRORS.JAMMED]);
  });

  it('each one who dodges rolls against the same attack; a tie is dodged', async () => {
    const s = await scene();
    const other = await s.add('Dancer');
    const slow = await s.add('Slowpoke', { stats: { REF: 7, DEX: 6 } });
    const item = s.armed('Boomstick', 'shell');
    const targets = [{ id: s.npc, dodge: true }, { id: other, dodge: true }, { id: slow, dodge: false }];
    const r = await s.shell(item, targets, [5, 9, 8, 1, 2, 3]); // attack 15; dodges 15 and 14
    expect(r.targets).toMatchObject([
      { dodged: true, defense: { mode: 'dodge', total: 15 }, hp_after: 200 }, { defense: { total: 14 }, hp_after: 199 }, { hp_after: 199 },
    ]);
    expect(r.targets[0]).not.toHaveProperty('damage');
    expect(r.targets[1]).not.toHaveProperty('dodged');
    await expect(s.shell(item, [{ id: slow, dodge: true }], [])).rejects.toThrow(ENCOUNTER_ERRORS.DEFENDER_CANNOT_DODGE);
    const blob = await s.add('Blob', { stats: { REF: 9 } });
    await expect(s.shell(item, [{ id: blob, dodge: true }], [])).rejects.toThrow(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING);
    expect((await s.seen(item)).rounds?.count).toBe(3);
  });

  it('two 6s give each of them an injury of their own; the shell does what its ammunition says', async () => {
    const s = await scene();
    const other = await s.add('Bruiser');
    const r = await s.shell(s.armed('Boomstick', 'shell', 1, 'Biting'), at(s.npc, other), [6, 6, 6, 1, 1, 1, 4, 4]);
    expect(r.targets.map((t) => t.damage?.sp_after_ablation)).toEqual([2, 2]);
    const names = r.targets.map((t) => t.critical_injuries?.[0].name);
    expect(names.every(Boolean)).toBe(true);
    expect(names[0]).not.toBe(names[1]);
  });

  it('an NPC fires one by the name of the weapon, at the player and at others in one go', async () => {
    const s = await scene();
    const thug = await s.add('Thug', { stats: { REF: 7, DEX: 6 }, skills: { 'Shoulder Arms': 4 } });
    const r = await s.shell(undefined, at(s.player, s.npc), [4, 5, 5, 4], { attackerId: thug, weaponName: 'Boomstick' });
    expect(r.targets).toMatchObject([{ target_kind: 'player', hp_before: 40, hp_after: 26 }, { hp_after: 191 }]);
    expect(r).not.toHaveProperty('ammo');
    expect((await s.status()).hp.current).toBe(26);
    expect(await said(s.area(undefined, { attacker_id: thug, weapon_name: 'Boomstick', luck_spent: 1 }))).toEqual([400, LUCK_ERRORS.ROLL_TYPE]);
    expect(await said(s.area(s.own('Boomstick'), { attacker_id: thug }))).toEqual([400, WEAPON_ERRORS.NPC_ATTACKER]);
    expect(await said(s.area(undefined, { attacker_id: thug, weapon_name: 'Quick Rifle' }))).toEqual([409, FIRE_ERRORS.NO_SHELLS]);
    expect(await said(s.area(undefined, { attacker_id: thug }))).toEqual([400, FIRE_ERRORS.WEAPON]);
  });

  it('the player fires what they own, with Luck, as their one Attack Action', async () => {
    const s = await scene();
    const item = s.armed('Boomstick', 'shell');
    expect(await said(s.area(undefined, { weapon_name: 'Boomstick' }))).toEqual([400, WEAPON_ERRORS.REQUIRED]);
    expect(await said(s.area(item, { weapon_name: 'Boomstick' }))).toEqual([400, WEAPON_ERRORS.NAME_AND_ROW]);
    await s.count();
    const r = ok(await s.area(item, { luck_spent: 3, modifiers: [{ source: 'manual', label: 'Dark', value: -1 }] })).body as AreaAttackResult;
    expect(r.attack.applied_modifiers).toMatchObject([{ value: -1 }, { source: 'luck', value: 3 }]);
    const luck = async () => ok(await request(app).get(`/api/game/character/${s.id}`)).body.character.current_luck;
    expect(await luck()).toBe(2);
    expect(await said(s.area(item, { luck_spent: 1 }))).toEqual([409, NETRUN_ERRORS.MEAT_USED]);
    expect([await luck(), (await s.seen(item)).rounds?.count]).toEqual([2, 3]);
  });

  it('refuses bad targets with nothing rolled, spent or hurt', async () => {
    const s = await scene();
    const item = s.armed('Boomstick', 'shell');
    const good = { id: s.npc };
    const uuid = '11111111-1111-4111-8111-111111111111';
    for (const targets of [undefined, [], 'x', {}, [null], ['x'], [JSON.stringify(good)], [{ id: 'x' }], [good, good], [{ ...good, dodge: 'yes' }], [Object.create(good)], Array.from({ length: 31 }, () => good)]) {
      expect(await said(s.area(item, { targets })), JSON.stringify(targets)).toEqual([400, FIRE_ERRORS.TARGETS]);
    }
    expect(await said(s.area(item, { targets: [good, { id: s.player }] }))).toEqual([400, ENCOUNTER_ERRORS.SAME_COMBATANT]);
    for (const mode of [undefined, 'autofire', 3]) expect(await said(s.area(item, { mode }))).toEqual([400, FIRE_ERRORS.AREA_MODE]);
    expect((await s.area(item, { targets: [good, { id: uuid }] })).status).toBe(404);
    const down = await s.add('Down');
    ok(await request(app).patch(`/api/game/encounter/${s.id}/combatants/${down}`).send({ defeated: true }));
    expect(await said(s.area(item, { targets: [good, { id: down }] }))).toEqual([409, ENCOUNTER_ERRORS.COMBATANT_DEFEATED]);
    expect(await s.row(s.npc)).toMatchObject({ hp: { current: 200 }, armor: { body: { current: 5 } } });
    expect((await s.seen(item)).rounds?.count).toBe(4);
  });

  it('a shotgun whose magazine the catalog does not say fires either, uncounted', async () => {
    const s = await scene();
    const item = s.own('Loose Boomstick');
    expect(await s.seen(item)).toMatchObject({ untracked: true, shells: true });
    expect(await s.seen(s.armed('Boomstick', 'slug'))).not.toHaveProperty('shells');
    inventoryService.setEquipped(s.c, item, true);
    expect(await s.shell(item, at(s.npc), [3])).not.toHaveProperty('ammo');
  });

  it('wears down the armor the player has on', async () => {
    const s = await scene();
    const thug = await s.add('Thug', { stats: { REF: 7, DEX: 6 }, skills: { 'Shoulder Arms': 4 } });
    const vest = inventoryService.checkout(s.c, [{ itemKey: `armor:${SYN_BODY_ARMOR.name.toLowerCase()}`, quantity: 1 }] as never, 'street').items[0].id;
    inventoryService.setEquipped(s.c, vest, true);
    const before = (await s.status()).armor.body_sp.current;
    expect(before).toBeGreaterThan(0);
    const r = await s.shell(undefined, at(s.player, s.npc), [4, 6, 6, 5, 1, 1, 1, 1], { attackerId: thug, weaponName: 'Boomstick' });
    expect(r.targets[0].damage).toMatchObject({ armor_sp: before, sp_after_ablation: before - 1 });
    expect((await s.status()).armor.body_sp.current).toBe(before - 1);
  });

  it('what fails while it lands takes everything back', async () => {
    const s = await scene();
    const other = await s.add('Bruiser');
    const item = s.armed('Boomstick', 'shell');
    await expect(s.shell(item, at(s.npc, other), [5, 6, 6, 6, 1, 1, 1])).rejects.toThrow('rng exhausted'); // in the injury of the second one
    expect(await s.row(s.npc)).toMatchObject({ hp: { current: 200 }, critical_injuries: [] });
    expect((await s.seen(item)).rounds?.count).toBe(4);
  });

  it('in a run it is the Meat Action of the Turn, once', async () => {
    seed({ programs: [...SYNTHETIC_CORE.programs, SYN_PROGRAM_CYBERDECK] });
    const s = await scene({ role: 'Netrunner' });
    installKit(db, s.c);
    inventoryService.checkout(s.c, [{ itemKey: `programs:${SYN_PROGRAM_CYBERDECK.name.toLowerCase()}`, quantity: 1 }], 'street');
    const item = s.armed('Boomstick', 'shell');
    await netrunningService.saveArchitecture(s.id, 'net', [{ level: '0', floor_type: 'empty', ice: [] }]);
    ok(await post(`/api/netrunning/jack-in/${s.id}`, { architectureId: 'net' }));
    expect(await said(s.area(item))).toEqual([409, NETRUN_ERRORS.NET_TAKEN]);
    ok(await post(`/api/netrunning/turn/end/${s.id}`));
    ok(await s.area(item));
    await expect(netrunningService.useAbility(s.id, 'cloak')).rejects.toThrow(NETRUN_ERRORS.MEAT_TAKEN);
    seed();
  });
});
