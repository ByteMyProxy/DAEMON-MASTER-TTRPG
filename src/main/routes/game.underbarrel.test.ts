// #606: a launcher or shotgun under the barrel, through the real app and SQLite (Core Rulebook PDF p.344). Invented [EXAMPLE] weapons and
// numbers; the wording is the one the app reads.
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, combatService, db, gameDataService, inventoryService } from '../server.js';
import { updateJson } from '../utils/json.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYN_RANGE_TABLE, SYNTHETIC_CORE, atDv, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { FIT_ERRORS } from '../../shared/data/attachments.js';
import { MAGAZINE_ERRORS, loadedRows, roundsOf } from '../../shared/data/magazine.js';
import { WEAPON_ERRORS } from '../../shared/combat/combatants.js';
import { GRAPPLE_ERRORS } from '../../shared/combat/grapple.js';
import { attackOdds } from '../../renderer/lib/attackOdds.js';
import { weaponCards } from '../../renderer/lib/actionCards.js';
import { fireModes } from '../../renderer/lib/fireModes.js';
import { weaponWays } from '../../renderer/pages/combatHelpers.js';
import { CLOSE_ERRORS } from '../../shared/combat/closeCombat.js';
import { FIRE_ERRORS } from '../../shared/combat/fireModes.js';
import { COAT_ERRORS } from '../../shared/data/cyberweapon.js';
import { cachedCyberwareLookup } from '../../shared/data/cyberwareInstall.js';
import { projectInventoryForGM } from '../services/chat/inventoryProjection.js';
import type { AreaAttackResult, CombatResult, CombatStatus, EncounterView } from '../../shared/types/combat.js';
import type { WorldState } from '../../shared/types/world.js';

const gun = (name: string, more: object = {}) => ({ name, type: 'ranged', damage: '3d6', rof: 1, magazine: 5, cost: 90, skill: 'Shoulder Arms', hands: 2, ammo_type: 'rifle', concealable: true, availability: 'premium', description: '[EXAMPLE]', ...more });
const ammo = (name: string, types: string[], more: object = {}) => ({ name: `${name} Ammunition`, cost: 10, availability: 'premium', compatible_ammo_types: types, cost_unit: 'per_10_units', effect: 'It has no special features.', ...more });
const SHOULDER = ['All Non-Exotic Ranged Weapons fired with the Shoulder Arms Skill'];
const fit = (name: string, effect: string, more: object = {}) => ({ name, cost: 50, availability: 'premium', slot_cost: 1, eligible_weapons: SHOULDER, prevents_concealment: false, effect, ...more });
const under = (weapon: string, size: number, unit = 'shots') => `When wielded in two hands, the weapon can also be used as a ${weapon}, with only ${size} ${unit} in its magazine.`;
const cyber = (name: string, more: object = {}) => ({ name, type: 'cyberlimbs', humanity_loss: '0', cost: 10, install: 'clinic', description: '[EXAMPLE] Invented.', ...more });

beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [
      gun('Rifle'), gun('Short Rifle', { hands: 1 }), gun('Poor Rifle', { quality: 'poor' }), gun('Pistol', { skill: 'Handgun', hands: 1, ammo_type: 'heavy_pistol' }),
      gun('Grenade Launcher', { skill: 'Heavy Weapons', damage: '4d6', ammo_type: 'grenade', magazine: 2, quality: 'poor' }),
      gun('Shotgun', { damage: '5d6', ammo_type: 'slug', magazine: 4, alt_fire: { shotgun_shell: true } }),
      gun('No Clip', { ammo_type: 'slug', magazine: undefined }), gun('Untold', { ammo_type: undefined }), gun('Mislabelled', { ammo_type: 'slug', skill: 'Melee Weapon' }), gun('Odd Tube', { type: 'exotic', ammo_type: 'slug' }),
      { name: 'Shiv', type: 'melee', melee_class: 'light', damage: '2d6', rof: 2, cost: 10, skill: 'Melee Weapon', hands: 1, concealable: true, availability: 'cheap', description: '[EXAMPLE]' },
    ],
    ammunition: [ammo('Basic', ['bullet', 'slug', 'shell']), ammo('Plain', ['grenade'], { cost_unit: 'per_unit' })],
    armor: [...SYNTHETIC_CORE.armor, { name: 'Tin Shield', hp: 6, penalty: 0, covers: ['body'], cost: 80, availability: 'premium', description: '[EXAMPLE]' }],
    gear: [...SYNTHETIC_CORE.gear, { name: 'Vial of Poison', category: 'Gear', cost: 20, availability: 'premium', description: '[EXAMPLE]' }],
    cyberware: [
      cyber('Cyberarm', { foundational: true, slots_provided: 9, limb_type: 'arm' }),
      cyber('Gun Sleeve', { requires: 'Cyberarm', slot_cost: 1, description: 'Cyberarm Option. A One-Handed Ranged Weapon (any at all) you bring is permanently installed into the arm.' }),
    ],
    'weapon-attachments': [
      fit('Under Tube', under('Grenade Launcher', 3, 'grenades'), { slot_cost: 2 }), fit('Under Shot', under('Shotgun', 4), { slot_cost: 2 }),
      fit('Under Clipless', under('No Clip', 3)), fit('Under Untold', under('Untold', 3)), fit('Under Odd', under('Odd Tube', 3)), fit('Under Mislabelled', under('Mislabelled', 3)), fit('Under Nothing', under('Dream Gun', 3)),
      fit('Big Clip', '[EXAMPLE] equal to its Extended entry on the Clip Chart', { clip_sizes: [{ weapon: 'Rifle', size: 8 }, { weapon: 'Grenade Launcher', size: 9 }, { weapon: 'Shotgun', size: 9 }] }),
      fit('Blade', 'When wielded, this weapon can also be used as a Light Melee Weapon.'),
      fit('Glass', "[EXAMPLE] Glass. When attacking a target 23m/yards or further away with either a weapon's single shot firing mode or an Aimed Shot, you can add a +3 to your Check."),
    ],
    'range-table': [...SYN_RANGE_TABLE,
      { name: '[EXAMPLE] launcher range', mode: 'single', weapon: 'Grenade Launcher', bands: [{ from: 0, to: 9, dv: 8 }, { from: 10, to: 40, dv: 14 }] },
      { name: '[EXAMPLE] shotgun range', mode: 'single', weapon: 'Shotgun', bands: [{ from: 0, to: 9, dv: 9 }, { from: 10, to: 40, dv: 15 }] }],
  } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
async function dice<T>(run: (rng: () => number) => Promise<T>, ...values: number[]): Promise<T> {
  const r = await run(() => { const d = values.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; });
  expect(values).toEqual([]);
  return r;
}

async function scene() {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Under', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 8, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 9, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [{ name: 'Shoulder Arms', level: 4 }, { name: 'Heavy Weapons', level: 2 }], death_save: 9, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const buy = (itemKey: string, quantity = 1, more: object = {}) => inventoryService.checkout(c, [{ itemKey, quantity, ...more }] as never, 'street').items[0].id;
  const held = (name: string) => { const r = buy(`weapons:${name.toLowerCase()}`); inventoryService.setEquipped(c, r, true); return r; };
  const part = (name: string) => buy(`weapon-attachments:${name.toLowerCase()}`);
  const lot = (ammoType: string) => buy(`ammunition:${ammoType === 'grenade' ? 'plain' : 'basic'} ammunition`, ammoType === 'grenade' ? 3 : 1, { ammoType });
  const rows = () => inventoryService.getInventory(c);
  const row = (which: string) => rows().find((r) => r.id === which)!;
  const inside = (holder: string) => loadedRows(rows(), holder).reduce((n, r) => n + roundsOf(r), 0);
  const act = (what: string, weapon: string, item_id: unknown) => post(`/api/inventory/${c}/weapons/${weapon}/${what}`, { item_id });
  const attach = async (weapon: string, name: string) => { const p = part(name); ok(await act('attach', weapon, p)); return p; };
  /** A rifle in hand with this under it, loaded. */
  const armed = async (name: string, ammoType: string | null, rifle = held('Rifle')) => { const u = await attach(rifle, name); if (ammoType) ok(await act('reload', u, lot(ammoType))); return { rifle, u }; };
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const seen = async (which: string) => (await status()).weapons.find((w) => w.inventory_id === which);
  const gm = (name: string) => projectInventoryForGM(rows(), cachedCyberwareLookup(gameDataService.getCyberware()), inventoryService.magazineSizes(rows()), undefined, undefined, inventoryService.attachmentItem).find((i) => i.item_name === name);
  const world = (change: (s: WorldState) => void) => updateJson<WorldState>(path.join(getDataDir(), 'campaigns', id, 'world-state.json'), (s) => { change(s); return s; }, {} as WorldState);
  const mark = (which: string, more: object, equipped = 1) => db.getDatabase().prepare('UPDATE character_inventory SET item_data = ?, equipped = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(row(which).item_data), ...more }), equipped, which);
  return { id, c, buy, held, part, lot, rows, row, inside, act, attach, armed, status, seen, gm, world, mark };
}
type Scene = Awaited<ReturnType<typeof scene>>;

async function fight(s: Scene) {
  ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
  ok(await post(`/api/game/encounter/${s.id}/combatants`, { name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 3, BODY: 6 }, hp_max: 200, armor: { head: { current: 0, max: 0 }, body: { current: 4, max: 4 } } }), 201);
  const view = async () => ok(await request(app).get(`/api/game/encounter/${s.id}`)).body.encounter as EncounterView;
  const e = await view();
  const [player, npc] = (['player', 'npc'] as const).map((k) => e.combatants.find((x) => x.kind === k)!.id);
  const base = { encounterId: e.id, attackerId: player, modifiers: [], attackKind: 'ranged' };
  const shot = (weapon: string, more: object, ...values: number[]): Promise<CombatResult> => dice((rng) => combatService.resolveAttack(s.id, { ...base, targetId: npc, location: 'body', dodge: false, weaponInventoryId: weapon, distance: 5, ...more } as never, rng), ...values);
  const area = (weapon: string, mode: string, more: object, ...values: number[]): Promise<AreaAttackResult> => dice((rng) => combatService.areaAttack(s.id, { ...base, mode, weaponInventoryId: weapon, targets: [{ id: npc, dodge: false }], ...(mode === 'blast' ? { distance: 5 } : {}), ...more } as never, rng) as Promise<AreaAttackResult>, ...values);
  const http = (url: string, weapon: string, more: object = {}) => post(`/api/game/${url}`, { campaign_id: s.id, encounter_id: e.id, attacker_id: player, weapon_inventory_id: weapon, ...(url === 'attack' ? { target_id: npc, attack_kind: 'ranged', distance: 5 } : { targets: [{ id: npc }] }), ...more });
  const blast = (weapon: string) => http('area-attack', weapon, { mode: 'blast', distance: 5 });
  const roll = () => post(`/api/game/encounter/${s.id}/initiative`);
  const toPlayer = async () => { for (let i = 0; i < 3; i++) { const v = await view(); if (v.active_combatant_id === player) return; ok(await post(`/api/game/encounter/${s.id}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })); } throw new Error('not their Turn'); };
  return { view, shot, area, http, blast, roll, toPlayer, player, npc };
}
const BROKEN = { name: 'Broken Arm', side: 'left', body_part: 'body', effect: '[EXAMPLE]', quick_fix: 'N/A', treatment: 'N/A', death_save_penalty: 0, treated: false };
const HURT_HAND = { ...BROKEN, name: 'Fingers', effect: '-4 to all Actions involving that hand.' };

describe('fitting and loading', () => {
  it('takes two slots, on a Shoulder Arms weapon only', async () => {
    const s = await scene();
    const { rifle } = await s.armed('Under Tube', null);
    expect(await said(s.act('attach', rifle, s.part('Under Shot')))).toEqual([409, FIT_ERRORS.NO_ROOM]);
    expect(await said(s.act('attach', s.held('Pistol'), s.part('Under Tube')))).toEqual([409, FIT_ERRORS.NOT_MADE_FOR]);
  });

  it('has a magazine of its own, of the size its text prints, for the ammunition of the weapon it works as', async () => {
    const s = await scene();
    const { rifle, u } = await s.armed('Under Tube', null);
    const [grenades, bullets, slugs] = [s.lot('grenade'), s.lot('rifle'), s.lot('slug')];
    expect(await s.seen(u)).toMatchObject({ name: 'Under Tube (Rifle)', attached: true, equipped: true, kind: 'ranged', skill: 'Heavy Weapons', damage: '4d6', quality: 'standard', jammed: false, empty: true, rounds: { count: 0, size: 3 }, range_names: ['Grenade Launcher'], loads: [{ item_id: grenades }] });
    for (const wrong of [bullets, slugs]) expect(await said(s.act('reload', u, wrong))).toEqual([400, MAGAZINE_ERRORS.WRONG_ITEM]);
    expect(await said(s.act('reload', rifle, grenades))).toEqual([400, MAGAZINE_ERRORS.WRONG_ITEM]);
    ok(await s.act('reload', rifle, bullets));
    ok(await s.act('reload', u, grenades));
    expect([s.inside(rifle), s.inside(u)]).toEqual([5, 3]);
    expect(await said(s.act('reload', u, s.lot('grenade')))).toEqual([409, MAGAZINE_ERRORS.FULL]);
    expect(s.gm('Under Tube')).toMatchObject({ held_in: 'Rifle', magazine: '3 of 3, Plain Ammunition' });
    ok(await s.act('reload', u, null));
    expect([s.inside(rifle), s.inside(u)]).toEqual([5, 0]);
    expect(await said(s.act('reload', u, null))).toEqual([409, MAGAZINE_ERRORS.NOTHING_IN]);
  });

  it('the shotgun takes slugs and shells, and no other rounds; a larger magazine on the gun changes nothing for it', async () => {
    const s = await scene();
    const { rifle, u } = await s.armed('Under Shot', 'slug');
    expect([s.inside(u), (await s.seen(u))!.shell]).toEqual([4, undefined]);
    for (const wrong of ['rifle', 'grenade']) expect(await said(s.act('reload', u, s.lot(wrong)))).toEqual([400, MAGAZINE_ERRORS.WRONG_ITEM]);
    await s.attach(rifle, 'Big Clip');
    expect([(await s.seen(rifle))!.rounds!.size, (await s.seen(u))!.rounds]).toEqual([8, { count: 4, size: 4 }]);
    ok(await s.act('reload', u, s.lot('shell')));
    expect([s.inside(u), (await s.seen(u))!.shell]).toEqual([4, true]);
  });

  it('is neither loaded nor fired off the weapon, and a stranger has nothing of it', async () => {
    const [s, t] = [await scene(), await scene()];
    const loose = s.part('Under Tube');
    expect((await s.act('reload', loose, s.lot('grenade'))).status).toBe(404);
    expect(await s.seen(loose)).toBeUndefined();
    expect(s.gm('Under Tube')).not.toHaveProperty('magazine');
    const { u } = await s.armed('Under Shot', null);
    expect((await t.act('reload', u, t.lot('slug'))).status).toBe(404);
    expect((await s.act('reload', u, t.lot('slug'))).status).toBe(404);
    expect((await (await fight(s)).blast(loose)).status).toBe(404);
  });

  it('a bayonet is never loaded, and no poison goes on a launcher', async () => {
    const s = await scene();
    const { rifle, u } = await s.armed('Under Tube', null);
    expect((await s.act('reload', await s.attach(rifle, 'Blade'), s.lot('grenade'))).status).toBe(404);
    expect(await said(s.act('coat', u, s.buy('gear:vial of poison')))).toEqual([400, COAT_ERRORS.NOT_LIGHT]);
  });

  it('the rounds come back when it is taken off or the gun is sold; a loaded one is not sold; a copy keeps them in it', async () => {
    const s = await scene();
    const { rifle, u } = await s.armed('Under Shot', 'slug');
    const [round] = loadedRows(s.rows(), u);
    expect((await post(`/api/inventory/${s.c}/sell`, { inventoryId: round.id, route: 'discard' })).body.error).toBe(MAGAZINE_ERRORS.LOADED);
    const copy = (await scene()).c;
    inventoryService.cloneInventory(s.c, copy);
    const theirs = inventoryService.getInventory(copy);
    expect(loadedRows(theirs, theirs.find((r) => r.item_name === 'Under Shot')!.id).reduce((n, r) => n + roundsOf(r), 0)).toBe(4);
    ok(await s.act('detach', rifle, u));
    expect(loadedRows(s.rows(), u)).toEqual([]);
    const slugs = () => s.rows().filter((r) => r.item_category === 'ammunition').reduce((n, r) => n + roundsOf(r), 0);
    expect(slugs()).toBe(10);
    ok(await s.act('attach', rifle, u));
    ok(await s.act('reload', u, s.rows().find((r) => r.item_category === 'ammunition')!.id));
    ok(await post(`/api/inventory/${s.c}/sell`, { inventoryId: rifle, route: 'discard' }));
    expect([s.inside(u), slugs(), s.row(u).item_data.includes('attached_to')]).toEqual([0, 10, false]);
  });
});

describe('firing', () => {
  it('a grenade is a blast with the launcher\'s own skill, dice and DV, out of its own magazine', async () => {
    const s = await scene();
    const { rifle, u } = await s.armed('Under Tube', 'grenade');
    ok(await s.act('reload', rifle, s.lot('rifle')));
    const f = await fight(s);
    expect(await said(f.http('attack', u))).toEqual([400, FIRE_ERRORS.BLAST_ONLY]);
    expect([s.inside(rifle), s.inside(u)]).toEqual([5, 3]);
    const r = await f.area(u, 'blast', {}, 5, 3, 3, 3, 3); // REF 8 + Heavy Weapons 2 + 5 = 15 against 8
    expect(r).toMatchObject({ area: 'blast', attack: { hit: true, rollResult: 15, dv: 8 }, range: { weapon: 'Grenade Launcher' }, damage_rolls: [3, 3, 3, 3], ammo: { name: 'Plain Ammunition', left: 2 } });
    expect([s.inside(rifle), s.inside(u)]).toEqual([5, 2]);
    // A miss goes off all the same, where the GM says
    expect(await f.area(u, 'blast', { distance: 30 }, 2)).toMatchObject({ attack: { hit: false, dv: 14 }, waiting: {}, ammo: { left: 1 } });
    expect((await f.view()).blast).toBeTruthy();
    ok(await s.act('reload', u, null));
    expect(await said(f.blast(u))).toEqual([409, MAGAZINE_ERRORS.EMPTY]);
    const bullet = await f.shot(rifle, { distance: atDv(13) }, 5, 1, 2, 3);
    expect(bullet.ammo).toMatchObject({ left: 4 });
  });

  it('a slug is a shot at one target, a shell hits everybody in front', async () => {
    const s = await scene();
    const { u } = await s.armed('Under Shot', 'slug');
    const f = await fight(s);
    expect(await f.shot(u, {}, 5, 1, 2, 3, 4, 5)).toMatchObject({ attack: { rollResult: 17, dv: 9 }, range: { weapon: 'Shotgun' }, ammo: { left: 3 } });
    expect(await said(f.http('area-attack', u, { mode: 'shell' }))).toEqual([409, FIRE_ERRORS.SLUG_LOADED]);
    ok(await s.act('reload', u, s.lot('shell')));
    expect(await said(f.http('attack', u))).toEqual([409, FIRE_ERRORS.SHELL_LOADED]);
    expect(await f.area(u, 'shell', {}, 5, 1, 2, 3)).toMatchObject({ area: 'shell', attack: { hit: true }, ammo: { left: 3 } });
  });

  it('a natural 1 jams neither the gun nor what is under it: it is of standard quality', async () => {
    const s = await scene();
    const { rifle, u } = await s.armed('Under Shot', 'slug', s.held('Poor Rifle'));
    const f = await fight(s);
    const r = await f.shot(u, {}, 1, 9);
    expect(r).not.toHaveProperty('weapon_jammed');
    s.mark(rifle, { jammed: true });
    expect(await f.shot(u, {}, 5, 1, 2, 3, 4, 5)).toMatchObject({ attack: { hit: true } });
  });

  it('takes two hands, whatever the gun takes', async () => {
    const s = await scene();
    const { rifle, u } = await s.armed('Under Tube', 'grenade', s.held('Short Rifle'));
    ok(await s.act('reload', rifle, s.lot('rifle')));
    const shield = s.buy('armor:tin shield');
    inventoryService.setEquipped(s.c, shield, true);
    expect([(await s.seen(rifle))!.hands_problem, (await s.seen(u))!.hands_problem]).toEqual([undefined, CLOSE_ERRORS.HANDS]);
    const f = await fight(s);
    expect(await said(f.blast(u))).toEqual([409, CLOSE_ERRORS.HANDS]);
    expect(s.inside(u)).toBe(3);
    await f.shot(rifle, { distance: atDv(13) }, 5, 1, 2, 3);
    inventoryService.setEquipped(s.c, shield, false);
    await s.world((w) => { w.character!.critical_injuries = [BROKEN] as never; });
    expect(await said(f.blast(u))).toEqual([409, CLOSE_ERRORS.HANDS]);
    await s.world((w) => { w.character!.critical_injuries = [] as never; });
    db.getDatabase().prepare('UPDATE encounters SET grapples = ? WHERE campaign_id = ?').run(JSON.stringify([{ attacker: f.player, defender: f.npc }]), s.id);
    expect((await f.view()).combatants.find((x) => x.id === f.player)!.grapple).toBeTruthy();
    expect(await said(f.blast(u))).toEqual([409, GRAPPLE_ERRORS.TWO_HANDED]);
    db.getDatabase().prepare('UPDATE encounters SET grapples = NULL WHERE campaign_id = ?').run(s.id);
    ok(await f.blast(u));
  });

  it('a hurt hand counts when both are needed', async () => {
    const s = await scene();
    const { rifle, u } = await s.armed('Under Tube', 'grenade', s.held('Short Rifle'));
    await s.world((w) => { w.character!.critical_injuries = [HURT_HAND] as never; });
    expect([(await s.seen(rifle))!.hurt_hand, (await s.seen(u))!.hurt_hand]).toEqual([undefined, true]);
  });

  it('only while the gun is in hand, and not in an implant, where no two hands hold it', async () => {
    const s = await scene();
    const { rifle, u } = await s.armed('Under Tube', 'grenade', s.held('Short Rifle'));
    ok(await s.act('reload', rifle, s.lot('rifle')));
    const arm = s.buy('cyberware:cyberarm');
    ok(await post(`/api/inventory/${s.c}/cyberware/${arm}/install`, { side: 'right' }));
    const sleeve = s.buy('cyberware:gun sleeve');
    ok(await post(`/api/inventory/${s.c}/cyberware/${sleeve}/install`, { side: 'right' }));
    inventoryService.setEquipped(s.c, rifle, false);
    expect((await s.seen(u))!.equipped).toBe(false);
    ok(await post(`/api/inventory/${s.c}/cyberware/${sleeve}/hold`, { item_id: rifle }));
    expect([(await s.seen(rifle))!.equipped, (await s.seen(u))!.equipped]).toEqual([true, false]);
    expect(await said((await fight(s)).blast(u))).toEqual([409, WEAPON_ERRORS.NOT_EQUIPPED]);
  });

  it('a gun that is shorted out fires nothing; its bayonet still cuts', async () => {
    const s = await scene();
    const { rifle, u } = await s.armed('Under Tube', 'grenade');
    const blade = await s.attach(rifle, 'Blade');
    s.mark(rifle, { shorted: {} });
    expect([(await s.seen(u))!.shorted, (await s.seen(blade))!.shorted]).toEqual([true, undefined]);
    const f = await fight(s);
    expect(await said(f.blast(u))).toEqual([409, WEAPON_ERRORS.SHORTED]);
    await f.shot(blade, { attackKind: 'melee', distance: undefined, inReach: true }, 2, 9, 2, 3);
  });

  it('a scope on the gun helps its shots too', async () => {
    const s = await scene();
    const { rifle, u } = await s.armed('Under Shot', 'slug');
    await s.attach(rifle, 'Glass');
    expect((await s.seen(u))!.attack_bonuses).toEqual((await s.seen(rifle))!.attack_bonuses);
    const f = await fight(s);
    const terms = async (distance: number) => (ok(await f.http('attack', u, { distance })).body as CombatResult).attack.applied_modifiers;
    expect(await terms(30)).toEqual([{ source: 'cyberware', label: 'Glass', value: 3 }]);
    expect(await terms(5)).toEqual([]);
    // The window goes by the same numbers
    const [weapon, e] = [(await s.seen(u))!, await f.view()];
    const own = ok(await request(app).get(`/api/game/character/${s.id}`)).body;
    const [you, npc] = [f.player, f.npc].map((id) => e.combatants.find((x) => x.id === id)!);
    const { attack } = ok(await f.http('attack', u, { distance: 30 })).body as CombatResult;
    expect(attackOdds(you, npc, { attackKind: 'ranged', location: 'body', dodge: false, skill: weapon.skill!, level: 4, distance: 30, dv: attack.dv, mode: 'single', weaponBonuses: weapon.attack_bonuses }, e.combatants, [],
      { status: await s.status(), own: { skillChips: own.skill_chips, skillBonuses: own.skill_bonuses, attackBonuses: own.attack_bonuses } })).toMatchObject({ bonus: 8 + 4 + 3 });
    expect([weaponWays(weapon.skill, weapon.kind, weapon.attached), fireModes(weapon), weaponCards([weapon], you, null)[0].problem]).toEqual([['ranged'], ['single'], undefined]);
  });

  it('reloading is an Action of its own, and none with the gun on the ground', async () => {
    const s = await scene();
    const { rifle, u } = await s.armed('Under Tube', null);
    const [grenades, bullets] = [s.lot('grenade'), s.lot('rifle')];
    const f = await fight(s);
    ok(await f.roll());
    await f.toPlayer();
    s.mark(rifle, { dropped: true }, 0);
    expect(await s.seen(u)).toBeUndefined();
    expect(await said(s.act('reload', u, grenades))).toEqual([409, MAGAZINE_ERRORS.ON_THE_GROUND]);
    s.mark(rifle, { dropped: undefined });
    ok(await s.act('reload', u, grenades));
    expect((await s.act('reload', rifle, bullets)).status).toBe(409);
    expect([s.inside(rifle), s.inside(u)]).toEqual([0, 3]);
  });
});

describe('what the catalog does not say (#252)', () => {
  it('prints its own size, so the weapon it works as needs none', async () => {
    const s = await scene();
    const { u } = await s.armed('Under Clipless', 'slug');
    expect((await s.seen(u))!.rounds).toEqual({ count: 3, size: 3 });
  });

  it.each(['Under Untold', 'Under Odd', 'Under Nothing'])('%s fires nothing, and never for free', async (name) => {
    const s = await scene();
    const { u } = await s.armed(name, null);
    expect(await s.seen(u)).toMatchObject({ damage_missing: true });
    const f = await fight(s);
    for (const res of [await f.http('attack', u), await f.blast(u)]) expect([res.status, res.body.error]).toEqual([409, WEAPON_ERRORS.NO_DAMAGE]);
    expect((await f.view()).combatants.find((c) => c.id === f.player)!.turn_action ?? null).toBeNull();
    expect(await said(s.act('reload', u, s.lot('slug')))).toEqual([409, MAGAZINE_ERRORS.UNTRACKED]);
  });

  it('nor does one whose weapon has a melee skill by mistake', async () => {
    const s = await scene();
    const { u } = await s.armed('Under Mislabelled', null);
    const f = await fight(s);
    expect(await said(f.http('attack', u, { attack_kind: 'melee', distance: undefined, in_reach: true }))).toEqual([409, WEAPON_ERRORS.NO_DAMAGE]);
  });

  it('rounds can be taken out of one the catalog no longer knows', async () => {
    const s = await scene();
    const { u } = await s.armed('Under Shot', 'slug');
    db.getDatabase().prepare("UPDATE character_inventory SET item_key = 'weapon-attachments:gone' WHERE id = ?").run(u);
    expect(await s.seen(u)).toBeUndefined();
    expect((await s.act('reload', u, s.lot('slug'))).status).toBe(404);
    ok(await s.act('reload', u, null));
    expect(s.inside(u)).toBe(0);
  });

  it('nor do rounds get stuck in a loose one (older data)', async () => {
    const s = await scene();
    const { u } = await s.armed('Under Shot', 'slug');
    s.mark(u, { attached_to: undefined }, 0);
    expect((await s.act('reload', u, s.lot('slug'))).status).toBe(404);
    ok(await s.act('reload', u, null));
    expect(s.inside(u)).toBe(0);
  });
});
