// #604: weapon attachments through the real app and SQLite (Core Rulebook PDF p.343-345). Invented [EXAMPLE] weapons and numbers.
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, combatService, db, gameDataService, inventoryService } from '../server.js';
import { updateJson } from '../utils/json.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYN_RANGE_TABLE, atDv, synKey, SYN_CYBER_SINGLE, SYN_GEAR, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { FIT_ERRORS } from '../../shared/data/attachments.js';
import { MAGAZINE_ERRORS, loadedRows, roundsOf } from '../../shared/data/magazine.js';
import { WEAPON_ERRORS } from '../../shared/combat/combatants.js';
import { AIM_ERRORS } from '../../shared/combat/aimedShot.js';
import { COAT_ERRORS } from '../../shared/data/cyberweapon.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';
import { cachedCyberwareLookup } from '../../shared/data/cyberwareInstall.js';
import { projectInventoryForGM } from '../services/chat/inventoryProjection.js';
import type { CombatResult, CombatStatus, EncounterView } from '../../shared/types/combat.js';

const gun = (name: string, more: object = {}) => ({ name, type: 'ranged', damage: '3d6', rof: 1, magazine: 5, cost: 90, skill: 'Shoulder Arms', hands: 2, ammo_type: 'rifle', concealable: true, availability: 'premium', description: '[EXAMPLE]', ...more });
const ALL = 'All Non-Exotic Ranged Weapons';
const hides = 'While this is attached to a weapon, it cannot be concealed under clothing.';
const fit = (name: string, effect: string, more: object = {}) => ({ name, cost: 50, availability: 'premium', slot_cost: 1, eligible_weapons: [ALL], prevents_concealment: effect.includes(hides), effect, ...more });
const clip = (name: string, column: string, size: number) => fit(name, `It holds shots equal to its ${column} entry on the Clip Chart. ${hides}`, { eligible_weapons: [`${ALL} except Bows/Crossbows`], clip_sizes: [{ weapon: 'Rifle', size }, { weapon: 'Pistol', size: size + 1 }] });
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [
      gun('Rifle'), gun('Pistol', { skill: 'Handgun', hands: 1, ammo_type: 'heavy_pistol', magazine: 3 }), gun('Poor Rifle', { quality: 'poor' }),
      gun('Odd Gun', { type: 'exotic', counterpart: 'Rifle' }),
      { name: 'Shiv', type: 'melee', melee_class: 'light', damage: '1d4', rof: 2, cost: 10, skill: 'Melee Weapon', hands: 1, concealable: true, availability: 'cheap', description: '[EXAMPLE]' },
    ],
    ammunition: [{ name: 'Basic Ammunition', cost: 10, availability: 'premium', compatible_ammo_types: ['bullet'], cost_unit: 'per_10_units', effect: 'It has no special features.' },
      { name: 'Poison Ammunition', cost: 10, availability: 'premium', compatible_ammo_types: ['arrow'], cost_unit: 'per_unit', effect: '[EXAMPLE] Shots deal no damage; beat a DV12 Grit Check. Whoever fails is dealt 2d6 damage directly to their HP.' }],
    gear: [...[SYN_GEAR].flat(), { name: 'Vial of Poison', category: 'Gear', cost: 20, availability: 'premium', description: '[EXAMPLE]' }],
    'weapon-attachments': [
      fit('Blade', `When wielded, this weapon can also be used as a Light Melee Weapon. ${hides}`, { eligible_weapons: [`${ALL} fired with the Shoulder Arms Skill`] }),
      clip('Big Clip', 'Extended', 7), clip('Round Clip', 'Drum', 9), fit('Glass', '[EXAMPLE] It shows things.', { attached_to: 'forged' }), fit('Wide Glass', '[EXAMPLE] It shows more.', { slot_cost: 2 }),
    ],
    'range-table': SYN_RANGE_TABLE,
  } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };

async function scene({ body = 6 } = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Fit', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 8, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: body, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: ['Handgun', 'Shoulder Arms', 'Melee Weapon', 'Athletics'].map((name) => ({ name, level: 4 })), death_save: body, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const buy = (itemKey: string, quantity = 1, more: object = {}) => inventoryService.checkout(c, [{ itemKey, quantity, ...more }] as never, 'street').items[0].id;
  const own = (name: string, quantity = 1) => buy(`weapons:${name.toLowerCase()}`, quantity);
  const held = (name: string) => { const row = own(name); inventoryService.setEquipped(c, row, true); return row; };
  const part = (name: string, quantity = 1) => buy(`weapon-attachments:${name.toLowerCase()}`, quantity);
  const lot = (ammoType = 'rifle') => buy('ammunition:basic ammunition', 1, { ammoType });
  const rows = () => inventoryService.getInventory(c);
  const row = (which: string) => rows().find((r) => r.id === which)!;
  const data = (which: string) => JSON.parse(row(which).item_data) as Record<string, unknown>;
  const inside = (weapon: string) => loadedRows(rows(), weapon).reduce((sum, r) => sum + roundsOf(r), 0);
  const act = (what: string, weapon: string, item_id: unknown) => post(`/api/inventory/${c}/weapons/${weapon}/${what}`, { item_id });
  const attach = async (weapon: string, name: string) => { const p = part(name); ok(await act('attach', weapon, p)); return p; };
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const seen = async (which: string) => (await status()).weapons.find((w) => w.inventory_id === which);
  const gm = (name: string) => projectInventoryForGM(rows(), cachedCyberwareLookup(gameDataService.getCyberware()), inventoryService.magazineSizes(rows()), undefined, undefined, inventoryService.attachmentItem).find((i) => i.item_name === name);
  return { id, c, buy, own, held, part, lot, rows, row, data, inside, act, attach, status, seen, gm };
}
type Scene = Awaited<ReturnType<typeof scene>>;

async function fight(s: Scene) {
  ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
  ok(await post(`/api/game/encounter/${s.id}/combatants`, { name: '[EXAMPLE] Ganger', stats: { REF: 8, DEX: 3, BODY: 6 }, skills: {}, hp_max: 100, armor: { head: { current: 0, max: 0 }, body: { current: 4, max: 4 } } }), 201);
  const view = async () => ok(await request(app).get(`/api/game/encounter/${s.id}`)).body.encounter as EncounterView;
  const e = await view();
  const [player, npc] = (['player', 'npc'] as const).map((k) => e.combatants.find((x) => x.kind === k)!.id);
  const hit = async (weapon: string, more: object, ...values: number[]): Promise<CombatResult> => {
    const left = [...values];
    const r = await combatService.resolveAttack(s.id, { encounterId: e.id, attackerId: player, targetId: npc, attackKind: 'melee', location: 'body', inReach: true, dodge: false, modifiers: [], weaponInventoryId: weapon, ...more } as never,
      () => { const d = left.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; });
    expect(left).toEqual([]);
    return r;
  };
  const shot = (weapon: string, ...values: number[]) => hit(weapon, { attackKind: 'ranged', inReach: undefined, distance: atDv(13) }, ...values);
  return { view, hit, shot, player, npc, e };
}

describe('fitting', () => {
  it('links the attachment to the weapon; three slots, each thing once', async () => {
    const s = await scene();
    const rifle = s.own('Rifle');
    const glass = await s.attach(rifle, 'Glass');
    expect(s.data(glass).attached_to).toBe(rifle);
    expect(await said(s.act('attach', rifle, s.part('Glass')))).toEqual([409, FIT_ERRORS.TWICE]);
    await s.attach(rifle, 'Blade');
    const wide = s.part('Wide Glass');
    expect(await said(s.act('attach', rifle, wide))).toEqual([409, FIT_ERRORS.NO_ROOM]);
    expect(await said(s.act('attach', s.own('Pistol'), glass))).toEqual([409, FIT_ERRORS.FITTED]);
    ok(await s.act('detach', rifle, glass));
    expect(s.data(glass)).not.toHaveProperty('attached_to');
    ok(await s.act('attach', rifle, wide));
  });

  it('only what is made for the weapon, and nothing on an exotic that does not say so', async () => {
    const s = await scene();
    const blade = s.part('Blade');
    expect(await said(s.act('attach', s.own('Pistol'), blade))).toEqual([409, FIT_ERRORS.NOT_MADE_FOR]);
    expect(await said(s.act('attach', s.own('Shiv'), blade))).toEqual([409, FIT_ERRORS.NO_SLOTS]);
    expect((await s.act('attach', s.own('Odd Gun'), blade)).status).toBe(409);
    expect(await said(s.act('attach', s.own('Rifle'), s.own('Shiv')))).toEqual([400, FIT_ERRORS.NO_ATTACHMENT]);
    expect((await s.act('attach', blade, blade)).status).toBe(404);
    expect(s.data(blade)).not.toHaveProperty('attached_to');
  });

  it('takes one of a stack of each', async () => {
    const s = await scene();
    const rifles = s.own('Rifle', 3);
    const glasses = s.part('Glass', 1);
    db.getDatabase().prepare('UPDATE character_inventory SET quantity = 2 WHERE id IN (?, ?)').run(rifles, glasses);
    const before = s.rows().length;
    ok(await s.act('attach', rifles, glasses));
    expect([s.row(rifles).quantity, s.row(glasses).quantity, s.rows().length]).toEqual([1, 1, before + 2]);
    expect(s.rows().filter((r) => r.item_data.includes('attached_to'))).toHaveLength(1);
  });

  it('refuses a request that is no request, a stranger\'s things and an attachment that is elsewhere', async () => {
    const [s, t] = [await scene(), await scene()];
    const rifle = s.own('Rifle');
    const glass = s.part('Glass');
    for (const body of [null, 'x', 7]) expect(await said(s.act('attach', rifle, body))).toEqual([400, FIT_ERRORS.INVALID]);
    expect((await post(`/api/inventory/${s.c}/weapons/${rifle}/attach`, { item_id: glass, attached_to: 'x' })).status).toBe(400);
    expect((await s.act('attach', rifle, t.part('Glass'))).status).toBe(404);
    expect((await s.act('attach', t.own('Rifle'), glass)).status).toBe(404);
    expect(await said(s.act('detach', rifle, glass))).toEqual([409, FIT_ERRORS.NOT_ON_IT]);
  });

  it('not in a fight, nor while the GM plays the character, nor on a weapon on the ground', async () => {
    const s = await scene();
    const rifle = s.own('Rifle');
    const on = await s.attach(rifle, 'Glass');
    const off = s.part('Blade');
    db.getDatabase().prepare("UPDATE character_inventory SET item_data = json_set(item_data, '$.dropped', json('true')) WHERE id = ?").run(rifle);
    for (const [what, item] of [['attach', off], ['detach', on]]) expect(await said(s.act(what, rifle, item))).toEqual([409, MAGAZINE_ERRORS.ON_THE_GROUND]);
    db.getDatabase().prepare("UPDATE character_inventory SET item_data = json_remove(item_data, '$.dropped') WHERE id = ?").run(rifle);
    await fight(s);
    for (const [what, item] of [['attach', off], ['detach', on]]) expect((await s.act(what, rifle, item)).status).toBe(409);
    ok(await post(`/api/game/encounter/${s.id}/end`));
    db.getDatabase().prepare("UPDATE characters SET data = json_set(data, '$.humanity', -1, '$.gm_controlled', json('true')) WHERE id = ?").run(s.c);
    expect(await said(s.act('detach', rifle, on))).toEqual([409, CONTROL_ERRORS.GM]);
    expect(s.data(on).attached_to).toBe(rifle);
  });

  it('nothing is changed on a weapon that is in an implant', async () => {
    const s = await scene();
    const rifle = s.own('Rifle');
    const glass = await s.attach(rifle, 'Glass');
    const arm = s.buy(synKey('cyberware', SYN_CYBER_SINGLE));
    db.getDatabase().prepare("UPDATE character_inventory SET item_data = json_set(item_data, '$.in_cyberware', ?) WHERE id = ?").run(arm, rifle);
    expect(await said(s.act('detach', rifle, glass))).toEqual([409, FIT_ERRORS.BUILT_IN]);
    expect(await said(s.act('attach', rifle, s.part('Wide Glass')))).toEqual([409, FIT_ERRORS.BUILT_IN]);
    expect(s.data(glass).attached_to).toBe(rifle);
  });

  it('a link in what the client or a catalog row sends is never stored', async () => {
    const s = await scene();
    const rifle = s.own('Rifle');
    const glass = inventoryService.checkout(s.c, [{ itemKey: 'weapon-attachments:glass', quantity: 1, attached_to: rifle }] as never, 'street').items[0].id;
    expect(s.data(glass)).not.toHaveProperty('attached_to');
    expect(s.data(await s.attach(rifle, 'Big Clip'))).not.toHaveProperty('clip_sizes');
  });

  it('not during a run; a character from the library can do it at any time', async () => {
    const s = await scene();
    const rifle = s.own('Rifle');
    const glass = s.part('Glass');
    await updateJson(path.join(getDataDir(), 'campaigns', s.id, 'world-state.json'), (w: object) => ({ ...w, netrun_state: { active: true, runner_id: s.c, programs: [] } }), {}, getDataDir());
    expect((await s.act('attach', rifle, glass)).status).toBe(409);
    db.getDatabase().prepare('UPDATE characters SET campaign_id = NULL WHERE id = ?').run(s.c);
    ok(await s.act('attach', rifle, glass));
  });

  it('half of a stack is traded, the fitted one stays', async () => {
    const s = await scene();
    const rifles = s.own('Rifle', 1);
    const glass = await s.attach(rifles, 'Glass');
    const more = s.own('Rifle');
    db.getDatabase().prepare('UPDATE character_inventory SET quantity = 2 WHERE id = ?').run(more);
    inventoryService.barter(s.c, [{ inventoryId: more, quantity: 1 }], [{ key: 'weapons:shiv', name: 'Shiv' }] as never);
    expect([s.row(more).quantity, s.data(glass).attached_to]).toEqual([1, rifles]);
  });

  it('comes off also when the catalog knows it no longer', async () => {
    const s = await scene();
    const rifle = s.own('Rifle');
    const glass = await s.attach(rifle, 'Glass');
    db.getDatabase().prepare("UPDATE character_inventory SET item_key = 'weapon-attachments:gone' WHERE id = ?").run(glass);
    ok(await s.act('detach', rifle, glass));
    expect(s.data(glass)).not.toHaveProperty('attached_to');
  });
});

describe('a larger magazine (Core PDF p.344-345)', () => {
  it('holds what the chart says; changing it brings the rounds back', async () => {
    const s = await scene();
    const rifle = s.held('Rifle');
    const rounds = s.lot();
    ok(await s.act('reload', rifle, rounds));
    expect(s.inside(rifle)).toBe(5);
    const big = await s.attach(rifle, 'Big Clip');
    expect(s.inside(rifle)).toBe(0);
    expect((await s.seen(rifle))!.rounds).toEqual({ count: 0, size: 7 });
    ok(await s.act('reload', rifle, s.rows().find((r) => r.item_category === 'ammunition')!.id));
    expect((await s.seen(rifle))!.rounds).toEqual({ count: 7, size: 7 });
    expect(s.gm('Rifle')).toMatchObject({ magazine: '7 of 7, Basic Ammunition (rifle)', attachments: ['Big Clip'], concealable: false });
    expect(s.gm('Big Clip')).toMatchObject({ held_in: 'Rifle' });
    expect(await said(s.act('attach', rifle, s.part('Round Clip')))).toEqual([409, FIT_ERRORS.ONE_CLIP]);
    ok(await s.act('detach', rifle, big));
    expect(s.inside(rifle)).toBe(0);
    expect(s.rows().filter((r) => r.item_category === 'ammunition').reduce((sum, r) => sum + roundsOf(r), 0)).toBe(10);
    expect((await s.seen(rifle))!.rounds!.size).toBe(5);
  });

  it('goes by the type of the weapon, and other attachments leave the rounds alone', async () => {
    const s = await scene();
    const pistol = s.held('Pistol');
    ok(await s.act('reload', pistol, s.lot('heavy_pistol')));
    await s.attach(pistol, 'Glass');
    expect(s.inside(pistol)).toBe(3);
    expect(s.gm('Pistol')).not.toHaveProperty('concealable');
    await s.attach(pistol, 'Big Clip');
    expect((await s.seen(pistol))!.rounds).toEqual({ count: 0, size: 8 });
  });
});

describe('a bayonet (Core PDF p.344)', () => {
  it('is a Light Melee Weapon while the gun is in hand, whatever is the matter with the gun', async () => {
    const s = await scene();
    const rifle = s.held('Poor Rifle');
    const blade = await s.attach(rifle, 'Blade');
    db.getDatabase().prepare("UPDATE character_inventory SET item_data = json_set(item_data, '$.jammed', json('true'), '$.shorted', json('{}')) WHERE id = ?").run(rifle);
    expect(await s.seen(blade)).toMatchObject({ name: 'Blade (Poor Rifle)', damage: '1d4', kind: 'melee', skill: 'Melee Weapon', rof: 2, quality: 'standard', jammed: false, equipped: true, attached: true, coatable: true });
    const f = await fight(s);
    const r = await f.hit(blade, {}, 2, 9, 3);
    expect(r).toMatchObject({ attack: { hit: true }, hp_before: 100, hp_after: 99 }); // 3 against SP 4 halved
    expect((await f.hit(blade, {}, 2, 1, 5, 4))).not.toHaveProperty('weapon_jammed');
  });

  it('is never thrown, and nobody grabs or shoots it out of the hand by itself', async () => {
    const s = await scene();
    const blade = await s.attach(s.held('Rifle'), 'Blade');
    const f = await fight(s);
    await expect(f.hit(blade, { attackKind: 'thrown', inReach: undefined, distance: 5 })).rejects.toThrow(WEAPON_ERRORS.NOT_THROWN);
    await expect(f.hit(s.held('Rifle'), { attackerId: f.npc, targetId: f.player, weaponInventoryId: undefined, attackKind: 'ranged', inReach: undefined, weaponName: 'Rifle', distance: atDv(13), location: 'held_item', heldItem: blade })).rejects.toThrow(AIM_ERRORS.NOT_HELD);
    expect(s.data(blade)).not.toHaveProperty('dropped');
  });

  it('comes after its gun in the list, also when it was bought first', async () => {
    const s = await scene();
    const blade = s.part('Blade');
    const rifle = s.held('Rifle');
    ok(await s.act('attach', rifle, blade));
    db.getDatabase().prepare("UPDATE character_inventory SET acquired_at = '2001-01-01T00:00:00Z' WHERE id = ?").run(blade);
    expect((await s.status()).weapons.map((w) => w.inventory_id)).toEqual([rifle, blade]);
  });

  it('not without the gun in hand, nor loose', async () => {
    const s = await scene();
    const rifle = s.own('Rifle');
    const loose = s.part('Blade');
    expect(await s.seen(loose)).toBeUndefined();
    const f = await fight(s);
    await expect(f.hit(loose, {})).rejects.toThrow('Inventory item');
    ok(await post(`/api/game/encounter/${s.id}/end`));
    ok(await s.act('attach', rifle, loose));
    const seen = (await s.seen(loose))!;
    expect(seen).toMatchObject({ equipped: false, attached: true });
    expect(seen).not.toHaveProperty('coatable');
    const g = await fight(s);
    await expect(g.hit(loose, {})).rejects.toThrow(WEAPON_ERRORS.NOT_EQUIPPED);
  });

  it('takes the hands of the gun: with one arm broken, not even somebody strong', async () => {
    const s = await scene({ body: 8 });
    const rifle = s.held('Rifle');
    const blade = await s.attach(rifle, 'Blade');
    await updateJson<{ character?: object }>(path.join(getDataDir(), 'campaigns', s.id, 'world-state.json'), (w) => ({ ...w, character: { ...w.character, critical_injuries: [{ name: 'Broken Arm', body_part: 'Arm', side: 'left', treated: false }] } }), {}, getDataDir());
    const status = await s.status();
    expect(status.weapons.find((w) => w.inventory_id === blade)!.hands_problem).toBeDefined();
    const f = await fight(s);
    await expect(f.hit(blade, {})).rejects.toThrow(status.weapons.find((w) => w.inventory_id === blade)!.hands_problem);
  });

  it('can be coated where the gun is: not on the ground, not loose', async () => {
    const s = await scene();
    const rifle = s.held('Rifle');
    const blade = s.part('Blade');
    const vial = s.buy('gear:vial of poison');
    expect(await said(s.act('coat', blade, vial))).toEqual([400, COAT_ERRORS.NOT_LIGHT]);
    ok(await s.act('attach', rifle, blade));
    db.getDatabase().prepare("UPDATE character_inventory SET item_data = json_set(item_data, '$.dropped', json('true')) WHERE id = ?").run(rifle);
    expect(await said(s.act('coat', blade, vial))).toEqual([409, MAGAZINE_ERRORS.ON_THE_GROUND]);
    db.getDatabase().prepare("UPDATE character_inventory SET item_data = json_remove(item_data, '$.dropped') WHERE id = ?").run(rifle);
    db.getDatabase().prepare("UPDATE character_inventory SET item_data = json_set(item_data, '$.dropped', json('true'), '$.taken_by', 'somebody') WHERE id = ?").run(rifle);
    expect((await s.act('coat', blade, vial)).status).toBe(409);
    db.getDatabase().prepare("UPDATE character_inventory SET item_data = json_remove(item_data, '$.dropped', '$.taken_by') WHERE id = ?").run(rifle);
    ok(await s.act('coat', blade, vial));
    expect(await s.seen(blade)).toMatchObject({ coated_with: 'Vial of Poison' });
  });
});

describe('leaving the inventory', () => {
  const sell = (s: Scene, inventoryId: string) => post(`/api/inventory/${s.c}/sell`, { inventoryId, route: 'discard' });
  it('not while it is on a weapon; a weapon leaves its attachments behind', async () => {
    const s = await scene();
    const rifle = s.own('Rifle');
    const blade = await s.attach(rifle, 'Blade');
    expect(await said(sell(s, blade))).toEqual([400, FIT_ERRORS.FITTED]);
    ok(await sell(s, rifle));
    expect(s.data(blade)).not.toHaveProperty('attached_to');
    ok(await sell(s, blade));
  });

  it.each([[0, 1], [1, 0]])('both can be traded in one go, in either order (%i, %i)', async (...order) => {
    const s = await scene();
    const rifle = s.own('Rifle');
    const both = [rifle, await s.attach(rifle, 'Blade')];
    const r = inventoryService.barter(s.c, order.map((i) => ({ inventoryId: both[i], quantity: 1 })), [{ key: 'weapons:shiv', name: 'Shiv' }] as never);
    expect(r.gave).toHaveLength(2);
  });

  it('a copy of the inventory keeps them together', async () => {
    const [s, t] = [await scene(), await scene()];
    const rifle = s.own('Rifle');
    await s.attach(rifle, 'Glass');
    const stray = s.part('Blade');
    db.getDatabase().prepare("UPDATE character_inventory SET item_data = json_set(item_data, '$.attached_to', 'nobody') WHERE id = ?").run(stray);
    inventoryService.cloneInventory(s.c, t.c);
    const copy = (name: string) => t.rows().find((r) => r.item_name === name)!;
    expect(JSON.parse(copy('Glass').item_data).attached_to).toBe(copy('Rifle').id);
    expect(copy('Rifle').id).not.toBe(rifle);
    expect(JSON.parse(copy('Blade').item_data)).not.toHaveProperty('attached_to');
  });

  it('a snapshot brings back what was on the weapon', async () => {
    const s = await scene();
    const rifle = s.own('Rifle');
    const glass = await s.attach(rifle, 'Glass');
    const session = ok(await post('/api/sessions/start', { campaign_id: s.id }), 201).body.id as string;
    const snap = ok(await post('/api/sessions/snapshots', { campaign_id: s.id, session_id: session, name: 'fitted' }), 201).body.id as string;
    ok(await s.act('detach', rifle, glass));
    expect(s.data(glass)).not.toHaveProperty('attached_to');
    ok(await post(`/api/sessions/snapshots/${s.id}/${snap}/restore`));
    expect(s.data(glass).attached_to).toBe(rifle);
  });
});
