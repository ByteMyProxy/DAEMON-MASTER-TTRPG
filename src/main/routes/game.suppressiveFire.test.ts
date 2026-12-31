// #523: Suppressive Fire on POST /api/game/area-attack and who has to get to cover, through the real app and SQLite
// (Core Rulebook PDF p.175). Invented [EXAMPLE] data; 'Basic' ammunition is named as the rule names it.
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, combatService, db, encounterService, gameDataService, inventoryService, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { installKit } from '../services/netrunning/__fixtures__/dive.js';
import { SYNTHETIC_CORE, SYN_PROGRAM_CYBERDECK, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { FIRE_ERRORS, tooFewText } from '../../shared/combat/fireModes.js';
import { ENCOUNTER_ERRORS, WEAPON_ERRORS } from '../../shared/combat/combatants.js';
import { AIM_ERRORS } from '../../shared/combat/aimedShot.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';
import { LUCK_ERRORS } from '../../shared/rules/luck.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import type { AreaAttackRequest } from '../services/combat/CombatService.js';
import type { CombatStatus, EncounterView, SuppressionResult } from '../../shared/types/combat.js';

const gun = (name: string, more: object = {}) => ({
  name, type: 'ranged', damage: '5d6', rof: 1, magazine: 25, cost: 50, skill: 'Shoulder Arms', hands: 2, ammo_type: 'rifle', availability: 'costly',
  description: '[EXAMPLE] invented.', alt_fire: { autofire: 4, suppressive_fire: true }, ...more,
});
const cw = (name: string, more: object = {}) => ({ name, type: 'neuralware', humanity_loss: '0', cost: 10, install: 'clinic', description: '[EXAMPLE] Invented.', ...more });
const skill = (name: string, stat: string) => ({ name, stat, category: 'awareness', description: 'A synthetic skill.' });
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [
      gun('Cover Rifle'), gun('Twin Rifle', { rof: 2 }), gun('Junk Rifle', { quality: 'poor' }), gun('Fine Rifle', { quality: 'excellent' }),
      gun('Loose Rifle', { magazine: undefined }), gun('Burst Rifle', { alt_fire: { autofire: 4 } }),
    ],
    ammunition: [...SYNTHETIC_CORE.ammunition, { name: 'Basic Ammunition', cost: 20, availability: 'premium', compatible_ammo_types: ['bullet'], cost_unit: 'per_10_units', effect: 'It has no special features.' }],
    programs: [...SYNTHETIC_CORE.programs, SYN_PROGRAM_CYBERDECK],
    skills: [...SYNTHETIC_CORE.skills.filter((s: { name: string }) => !/^(Concentration|Autofire)$/.test(s.name)), skill('Concentration', 'WILL'), skill('Autofire', 'REF')],
    cyberware: [
      ...SYNTHETIC_CORE.cyberware, cw('Neural Link', { foundational: true, slots_provided: 5 }), cw('Chipware Socket', { requires: 'Neural Link', slot_cost: 1, chipware_socket: true }),
      cw('Skill Chip', { requires: 'Chipware Socket', chipware: true, description: 'Chipware. User has one Skill at Level 4.' }),
    ],
  } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };

async function scene({ role = 'Solo', stats = {}, skills = [{ name: 'Concentration', level: 1 }] as object[], hp = 40, chip = false } = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Suppression', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role, role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5, ...stats },
    hp: { current: hp, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [{ name: 'Autofire', level: 5 }, { name: 'Shoulder Arms', level: 2 }, ...skills], death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const checkout = (itemKey: string, more: object = {}) => inventoryService.checkout(c, [{ itemKey, quantity: 1, ...more }] as never, 'street').items[0].id;
  const own = (name: string) => { const row = checkout(`weapons:${name.toLowerCase()}`); inventoryService.setEquipped(c, row, true); return row; };
  /** One lot of ten rounds in the magazine. */
  const load = (row: string) => { inventoryService.reloadWeapon(c, row, checkout('ammunition:basic ammunition', { ammoType: 'rifle' })); return row; };
  const install = async (name: string, chipSkill?: string) => {
    const item = checkout(`cyberware:${name}`);
    if (chipSkill) ok(await post(`/api/inventory/${c}/cyberware/${item}/chip-skill`, { skill: chipSkill }));
    ok(await post(`/api/inventory/${c}/cyberware/${item}/install`, {}));
  };
  if (chip) { await install('neural link'); await install('chipware socket'); await install('skill chip', 'Concentration'); }
  ok(await post('/api/game/encounter', { campaign_id: id }), 201);
  const view = async () => ok(await request(app).get(`/api/game/encounter/${id}`)).body.encounter as EncounterView;
  const add = async (name: string, more: object = {}) => {
    ok(await post(`/api/game/encounter/${id}/combatants`, { name: `[EXAMPLE] ${name}`, stats: { REF: 8, DEX: 6, WILL: 4 }, skills: { Concentration: 2 }, hp_max: 200, ...more }), 201);
    return (await view()).combatants.find((x) => x.name === `[EXAMPLE] ${name}`)!.id;
  };
  const npc = await add('Ganger');
  const e = await view();
  const player = e.combatants.find((x) => x.kind === 'player')!.id;
  const fire = async (weapon: string | undefined, targets: string[], dice: number[], more: Partial<AreaAttackRequest> = {}) => {
    const left = [...dice];
    const r = await combatService.areaAttack(id, {
      encounterId: e.id, attackerId: player, weaponInventoryId: weapon, mode: 'suppressive', targets: targets.map((t) => ({ id: t, dodge: false })), modifiers: [], ...more,
    } as AreaAttackRequest, () => { const d = left.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; }) as SuppressionResult;
    expect(left).toEqual([]);
    return r;
  };
  const http = (weapon: string | undefined, more: object = {}) => post('/api/game/area-attack', {
    campaign_id: id, encounter_id: e.id, attacker_id: player, mode: 'suppressive', weapon_inventory_id: weapon, targets: [{ id: npc }], ...more,
  });
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const rounds = async (row: string) => (await status()).weapons.find((w) => w.inventory_id === row)!.rounds?.count;
  const luck = async () => ok(await request(app).get(`/api/game/character/${id}`)).body.character.current_luck;
  const kept = async () => (await view()).combatants.filter((x) => x.must_take_cover).map((x) => x.id);
  const cover = (which: string, must: unknown, campaign = id) => post(`/api/game/encounter/${campaign}/combatants/${which}/cover`, { must });
  const count = async () => { ok(await post(`/api/game/encounter/${id}/initiative`)); };
  return { id, c, e, npc, player, own, load, add, view, fire, http, status, rounds, luck, kept, cover, count };
}

describe('Suppressive Fire', () => {
  it('is one roll of REF + Autofire against everybody\'s own WILL + Concentration; losers have to get to cover, a tie holds out', async () => {
    const s = await scene();
    const [tie, brave] = [await s.add('Tie'), await s.add('Brave', { skills: { Concentration: 9 } })];
    const rifle = s.load(s.own('Cover Rifle'));
    expect((await s.status()).weapons.find((w) => w.inventory_id === rifle)).toMatchObject({ suppressive: true });
    // 8 + 5 + 2 = 15 against 4 + 2 + 8 = 14, 4 + 2 + 9 = 15 and 4 + 9 + 5 = 18
    const r = await s.fire(rifle, [s.npc, tie, brave], [2, 8, 9, 5]);
    expect(r).toMatchObject({
      attacker_id: s.player, suppression: { stat: 8, skill: 5, d10Roll: 2, total: 15 }, ammo: { name: 'Basic Ammunition (rifle)', left: 0 },
      targets: [
        { target_id: s.npc, name: '[EXAMPLE] Ganger', must_take_cover: true, roll: { stat: 4, skill: 2, total: 14 } },
        { target_id: tie, must_take_cover: false, roll: { total: 15 } }, { target_id: brave, must_take_cover: false, roll: { total: 18 } },
      ],
    });
    expect(await s.kept()).toEqual([s.npc]);
    expect((await s.view()).combatants.filter((x) => x.kind === 'npc').map((x) => x.hp.current)).toEqual([200, 200, 200]);
  });

  it('who holds out this time is still under the fire before', async () => {
    const s = await scene();
    ok(await s.cover(s.npc, true));
    await s.fire(s.own('Loose Rifle'), [s.npc], [2, 9]);
    expect(await s.kept()).toEqual([s.npc]);
  });

  it('nobody\'s WILL is made up: the GM settles it, by hand', async () => {
    const s = await scene();
    const blank = await s.add('Blank', { stats: { REF: 8 } });
    const r = await s.fire(s.own('Loose Rifle'), [blank, s.npc], [2, 2]);
    expect(r.targets).toEqual([{ target_id: blank, name: '[EXAMPLE] Blank', open: true, must_take_cover: false }, expect.objectContaining({ must_take_cover: true })]);
    expect(r).not.toHaveProperty('ammo'); // nobody counts this magazine
    expect(ok(await s.cover(blank, true)).body).toEqual({ must_take_cover: true });
    expect((await s.kept()).sort()).toEqual([blank, s.npc].sort());
  });

  it('an NPC fires at the player, who rolls with their wounds and their Skill Chip', async () => {
    const s = await scene({ hp: 10, chip: true });
    const thug = await s.add('Thug', { stats: { REF: 6, WILL: 4 }, skills: { Autofire: 3, 'Shoulder Arms': 9 } });
    // 6 + 3 + 5 = 14; 5 + 1 + 3 (chip) - 2 (wounds) + 6 = 13
    const r = await s.fire(undefined, [s.player], [5, 6], { attackerId: thug, weaponName: 'Cover Rifle' });
    expect(r.suppression).toMatchObject({ stat: 6, skill: 3, total: 14 });
    expect(r.targets).toMatchObject([{ target_id: s.player, must_take_cover: true, roll: { stat: 5, skill: 1, total: 13 } }]);
    expect(r.targets[0].roll!.applied_modifiers!.map((m) => [m.source, m.value]).sort()).toEqual([['cyberware', 3], ['wound', -2]]);
    expect(await s.kept()).toEqual([s.player]);
    expect((await s.status()).hp.current).toBe(10);
  });

  it('is no attack: an Excellent weapon adds nothing, and a Poor one does not jam on a 1', async () => {
    const s = await scene();
    const fine = await s.fire(s.load(s.own('Fine Rifle')), [s.npc], [5, 5]);
    expect(fine.suppression).toMatchObject({ total: 18, applied_modifiers: [] });
    const junk = await scene();
    const row = junk.load(junk.own('Junk Rifle'));
    expect((await junk.fire(row, [junk.npc], [1, 4, 5])).suppression).toMatchObject({ d10Roll: 1, total: 10 });
    expect((await junk.status()).weapons.find((w) => w.inventory_id === row)!.jammed).toBe(false);
  });

  it('takes Luck and named terms, and the whole Action, also of a fast weapon', async () => {
    const s = await scene();
    const rifle = s.own('Twin Rifle');
    s.load(rifle); s.load(rifle);
    await s.count();
    const r = ok(await s.http(rifle, { luck_spent: 2, modifiers: [{ source: 'manual', label: 'Smoke', value: -1 }] })).body as SuppressionResult;
    expect(r.suppression.applied_modifiers).toMatchObject([{ value: -1 }, { source: 'luck', value: 2 }]);
    const flags = await s.kept();
    expect(await said(s.http(rifle, { luck_spent: 1 }))).toEqual([409, NETRUN_ERRORS.MEAT_USED]);
    expect([await s.luck(), await s.rounds(rifle), await s.kept()]).toEqual([3, 10, flags]);
  });

  it('every refusal comes first: no round, Luck, Action or flag goes', async () => {
    const s = await scene();
    const rifle = s.load(s.own('Cover Rifle'));
    const [down, turret] = [await s.add('Down'), await s.add('Turret')];
    ok(await request(app).patch(`/api/game/encounter/${s.id}/combatants/${down}`).send({ defeated: true }));
    await s.count();
    encounterService.setDefenseSpot(s.id, turret, '');
    const good = { id: s.npc };
    const full = await s.luck();
    const luck = { luck_spent: 1 };
    expect(await said(s.http(rifle, { ...luck, targets: [good, { id: turret }] }))).toEqual([409, FIRE_ERRORS.NOT_ON_FOOT]);
    expect(await said(s.http(rifle, { ...luck, targets: [good, { id: down }] }))).toEqual([409, ENCOUNTER_ERRORS.COMBATANT_DEFEATED]);
    expect(await said(s.http(rifle, { ...luck, targets: [good, { id: s.player }] }))).toEqual([400, ENCOUNTER_ERRORS.SAME_COMBATANT]);
    expect(await said(s.http(rifle, { ...luck, targets: [{ ...good, dodge: true }] }))).toEqual([400, FIRE_ERRORS.NO_DODGE]);
    expect((await s.http(rifle, { ...luck, targets: [good, { id: '11111111-1111-4111-8111-111111111111' }] })).status).toBe(404);
    const plain = s.load(s.own('Burst Rifle'));
    expect(await said(s.http(plain, luck))).toEqual([409, FIRE_ERRORS.NO_SUPPRESSIVE]);
    expect([await s.luck(), await s.rounds(plain), await s.kept(), (await s.view()).combatants.find((x) => x.id === s.player)!.turn_action]).toEqual([full, 10, [], null]);
  });

  it('nine rounds are too few; one that is jammed, put away or on the ground does not fire', async () => {
    const s = await scene();
    const rifle = s.load(s.own('Cover Rifle'));
    inventoryService.useRound(s.c, inventoryService.getInventory(s.c).find((r) => JSON.parse(r.item_data).in_weapon === rifle)!);
    expect(await said(s.http(rifle))).toEqual([409, tooFewText()]);
    expect(await s.rounds(rifle)).toBe(9);
    const mark = (key: string) => db.getDatabase().prepare(`UPDATE character_inventory SET item_data = json_set(item_data, '$.${key}', json('true')) WHERE id = ?`).run(rifle);
    mark('jammed');
    expect(await said(s.http(rifle))).toEqual([409, WEAPON_ERRORS.JAMMED]);
    db.getDatabase().prepare("UPDATE character_inventory SET item_data = json_remove(item_data, '$.jammed') WHERE id = ?").run(rifle);
    ok(await s.http(s.load(rifle)));
    inventoryService.setEquipped(s.c, rifle, false);
    expect(await said(s.http(s.load(rifle)))).toEqual([409, WEAPON_ERRORS.NOT_EQUIPPED]);
    const thug = await s.add('Thug');
    const theirs = () => s.http(undefined, { attacker_id: thug, weapon_name: 'Cover Rifle' });
    encounterService.markNpcDropped(s.id, s.e.id, thug, 'ranged');
    expect(await said(theirs())).toEqual([409, AIM_ERRORS.DROPPED]);
  });

  it('an NPC without REF or without the weapon does not fire, and spends no Luck of the player', async () => {
    const s = await scene();
    const blank = await s.add('Blank', { stats: { WILL: 4 } });
    expect(await said(s.http(undefined, { attacker_id: blank, weapon_name: 'Cover Rifle' }))).toEqual([409, ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING]);
    expect(await said(s.http(undefined, { attacker_id: blank, weapon_name: 'Burst Rifle' }))).toEqual([409, FIRE_ERRORS.NO_SUPPRESSIVE]);
    expect(await said(s.http(undefined, { attacker_id: blank, weapon_name: 'Cover Rifle', luck_spent: 1 }))).toEqual([400, LUCK_ERRORS.ROLL_TYPE]);
    expect(await s.kept()).toEqual([]);
  });

  it('in a run it is the Meat Action, given back when refused', async () => {
    const s = await scene({ role: 'Netrunner' });
    installKit(db, s.c);
    inventoryService.checkout(s.c, [{ itemKey: `programs:${SYN_PROGRAM_CYBERDECK.name.toLowerCase()}`, quantity: 1 }], 'street');
    const [plain, rifle] = [s.own('Burst Rifle'), s.own('Loose Rifle')];
    inventoryService.setEquipped(s.c, plain, true);
    await netrunningService.saveArchitecture(s.id, 'net', [{ level: '0', floor_type: 'empty', ice: [] }]);
    ok(await post(`/api/netrunning/jack-in/${s.id}`, { architectureId: 'net' }));
    expect(await said(s.http(rifle))).toEqual([409, NETRUN_ERRORS.NET_TAKEN]);
    ok(await post(`/api/netrunning/turn/end/${s.id}`));
    expect((await s.http(rifle, { targets: [{ id: s.npc, dodge: true }] })).status).toBe(400);
    ok(await s.http(rifle));
    await expect(netrunningService.useAbility(s.id, 'cloak')).rejects.toThrow(NETRUN_ERRORS.MEAT_TAKEN);
  });
});

describe('POST /encounter/:campaignId/combatants/:combatantId/cover', () => {
  it('says it for the player\'s row too, again and again, also while the GM plays the character', async () => {
    const s = await scene();
    db.getDatabase().prepare("UPDATE characters SET data = json_set(data, '$.humanity', -1, '$.gm_controlled', json('true')) WHERE id = ?").run(s.c);
    expect(await said(s.http(s.own('Loose Rifle')))).toEqual([409, CONTROL_ERRORS.GM]);
    for (const must of [true, true]) ok(await s.cover(s.player, must));
    expect(await s.kept()).toEqual([s.player]);
    for (const must of [false, false]) expect(ok(await s.cover(s.player, must)).body).toEqual({ must_take_cover: false });
    expect(await s.kept()).toEqual([]);
  });

  it('refuses anything but yes or no, another campaign\'s row and an ended fight', async () => {
    const s = await scene();
    for (const must of [undefined, null, 1, 'true']) expect(await said(s.cover(s.npc, must))).toEqual([400, 'must must be true or false']);
    const other = await scene();
    expect((await s.cover(s.npc, true, other.id)).status).toBe(404);
    expect((await s.cover('x', true)).status).toBe(400);
    for (const field of ['must_take_cover', 'take_cover']) {
      expect((await request(app).patch(`/api/game/encounter/${s.id}/combatants/${s.npc}`).send({ [field]: true })).status).toBe(400);
      expect((await post(`/api/game/encounter/${s.id}/combatants`, { name: 'x', hp_max: 5, [field]: true })).status).toBe(400);
    }
    ok(await post(`/api/game/encounter/${s.id}/end`));
    expect((await s.cover(s.npc, true)).status).toBe(404);
  });

  it('another character does not take over what the last one had to do', async () => {
    const s = await scene();
    ok(await s.cover(s.player, true));
    ok(await s.cover(s.npc, true));
    const { character } = ok(await request(app).get(`/api/game/character/${s.id}`)).body;
    await campaignManager.assignCharacter(s.id, { ...character, name: '[EXAMPLE] W' });
    expect(await s.kept()).toEqual([s.npc]);
  });
});

it('is not fired at somebody Unconscious, and costs nothing then', async () => {
  const s = await scene();
  const weapon = s.own('Loose Rifle');
  encounterService.setUnconscious(s.id, s.npc, true);
  await expect(s.fire(weapon, [s.npc], [])).rejects.toThrow(FIRE_ERRORS.UNCONSCIOUS);
});

it('who lost a Facedown takes -2 when that opponent is among the targets (#626)', async () => {
  const s = await scene();
  const other = await s.add('Other');
  encounterService.facedowns.write(s.id, { fears: [{ id: 'f', by: 'player', name: '[EXAMPLE] Ganger', row: s.npc, at: '2026-01-01' }] });
  const held = async (targets: string[]) => {
    const { suppression } = await s.fire(s.load(s.own('Cover Rifle')), targets, targets.concat('x').map(() => 5));
    return suppression.applied_modifiers!.filter((t) => t.source === 'fear').length;
  };
  expect([await held([other, s.npc]), await held([other])]).toEqual([1, 0]);
});
