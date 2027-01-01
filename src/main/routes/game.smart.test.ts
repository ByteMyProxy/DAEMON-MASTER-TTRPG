// #599: rounds that change a hit, through the real app and SQLite (Core Rulebook PDF p.345-347): the second chance of a Smart round, the
// further injury of an Expansive one, and the standard round of grenades and rockets. Invented [EXAMPLE] data and numbers.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, combatService, db, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { atDv, SYNTHETIC_CORE, SYN_RANGE_DVS, SYN_RANGE_TABLE, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { currentLuck, LUCK_ERRORS } from '../../shared/rules/luck.js';
import { chanceAgainst } from '../../shared/dice/odds.js';
import { attackOdds } from '../../renderer/lib/attackOdds.js';
import { attackLogText } from '../../renderer/lib/attackText.js';
import { areaRollText } from '../../renderer/lib/fireModes.js';
import { ammoText, poolBreakdown } from '../../renderer/pages/combatHelpers.js';
import type { AreaAttackResult, CombatResult, CombatStatus, EncounterView } from '../../shared/types/combat.js';

const weapon = (name: string, more: object = {}) => ({
  name, type: 'ranged', skill: 'Handgun', damage: '3d6', rof: 2, magazine: 20, hands: 1, ammo_type: 'rifle', cost: 50, availability: 'costly', description: '[EXAMPLE] invented.', ...more,
});
const ammo = (name: string, effect: string, types = ['bullet', 'arrow', 'rocket', 'shell']) => ({ name: `${name} Ammunition`, cost: 20, availability: 'premium', compatible_ammo_types: types, cost_unit: 'per_10_units', effect });
const BY = 3, ADDS = 8;
const SPLINTER = 'Ripped Tendon'; // body roll 9
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [
      weapon('Wise Pistol', { alt_fire: { autofire: 3, suppressive_fire: true } }), weapon('Junk Pistol', { quality: 'poor' }), weapon('Tin Bow', { skill: 'Archery', ammo_type: 'arrow', magazine: undefined }),
      weapon('Rocket Launcher', { skill: 'Heavy Weapons', rof: 1, ammo_type: 'rocket', magazine: 2 }), weapon('Scatter Tube', { skill: 'Shoulder Arms', rof: 1, ammo_type: 'slug', alt_fire: { shotgun_shell: true } }),
      weapon('Grenade Launcher', { skill: 'Heavy Weapons', rof: 1, ammo_type: 'grenade', magazine: 2 }),
      { ...weapon('Mute Rocket Pipe', { skill: 'Heavy Weapons', rof: 1, ammo_type: 'rocket' }), type: 'exotic', counterpart: 'Rocket Launcher' },
    ],
    ammunition: [
      ...SYNTHETIC_CORE.ammunition, ammo('Basic', 'It has no special features.'),
      ammo('Wise', `With it, whenever you miss a shot by ${BY} or less in single shot mode, you get a second chance to hit. You add ${ADDS} to the d10 instead, with the only exception being LUCK.`),
      ammo('Splinter', `With it, whenever you cause the ${SPLINTER} Critical Injury, the victim rolls again until it is another. This second injury deals no Bonus Damage.`),
      ammo('Armor-Piercing', 'With it you ablate armor by 4 instead of 1.', ['bullet', 'rocket', 'grenade']),
      { ...ammo('Picky', 'It has no special features.'), requirements: 'Example Lens Cyberware' },
    ],
    'range-table': [...SYN_RANGE_TABLE, { name: '[EXAMPLE] launcher range', mode: 'single', weapon: 'Rocket Launcher', bands: [{ from: 0, to: 60, dv: 14 }] }, { name: '[EXAMPLE] lob range', mode: 'single', weapon: 'Grenade Launcher', bands: [{ from: 0, to: 60, dv: 10 }] }],
  } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
/** Exactly these dice, and every one of them. */
async function dice<T>(run: (rng: () => number) => Promise<T>, values: number[]): Promise<T> {
  const left = [...values];
  const r = await run(() => { const d = left.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; });
  expect(left).toEqual([]);
  return r;
}

/** V: REF 6 + Handgun 4 = 10, so a die of 3 against DV 13 misses by 0, 2 by 1. The NPC: DEX 5 + Evasion 3 = 8. */
async function scene({ hp = 80 } = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Rounds', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 6, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: ['Handgun', 'Archery', 'Heavy Weapons', 'Shoulder Arms', 'Autofire'].map((name) => ({ name, level: 4 })), death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 9000, 'test funds');
  const buy = (itemKey: string, more: object = {}) => inventoryService.checkout(c, [{ itemKey, quantity: 1, ...more }] as never, 'street').items[0].id;
  const lot = (name: string, ammoType: string) => buy(`ammunition:${name.toLowerCase()} ammunition`, { ammoType });
  const own = (name: string) => { const row = buy(`weapons:${name.toLowerCase()}`); inventoryService.setEquipped(c, row, true); return row; };
  const armed = (name = 'Wise Pistol', round = 'Wise', type = 'rifle') => { const row = own(name); inventoryService.reloadWeapon(c, row, lot(round, type)); return row; };
  ok(await post('/api/game/encounter', { campaign_id: id }), 201);
  const add = async (name: string, more: object = {}) => ok(await post(`/api/game/encounter/${id}/combatants`, {
    name: `[EXAMPLE] ${name}`, stats: { REF: 8, DEX: 5, BODY: 6 }, skills: { Evasion: 3, Handgun: 4, 'Heavy Weapons': 4 }, hp_max: 80, armor: { body: { current: 5, max: 5 } }, ...more,
  }), 201).body.combatant.id as string;
  const npc = await add('Ganger');
  if (hp < 80) ok(await request(app).patch(`/api/game/encounter/${id}/combatants/${npc}`).send({ hp_current: hp }));
  const view = async () => ok(await request(app).get(`/api/game/encounter/${id}`)).body.encounter as EncounterView;
  const e = await view();
  const player = e.combatants.find((x) => x.kind === 'player')!.id;
  const row = async (which: string) => (await view()).combatants.find((x) => x.id === which)!;
  const attack = (item: string | undefined, values: number[], more: object = {}): Promise<CombatResult> => dice((rng) => combatService.resolveAttack(id, {
    encounterId: e.id, attackerId: player, targetId: npc, attackKind: 'ranged', location: 'body', dodge: false, modifiers: [], distance: atDv(13), weaponType: 'Pistol', weaponInventoryId: item, ...more,
  } as never, rng), values);
  const area = (item: string | undefined, values: number[], more: object = {}) => dice((rng) => combatService.areaAttack(id, {
    encounterId: e.id, attackerId: player, mode: 'blast', attackKind: 'ranged', distance: 12, weaponType: 'Rocket Launcher', targets: [{ id: npc, dodge: false }], modifiers: [], weaponInventoryId: item, ...more,
  } as never, rng), values) as Promise<AreaAttackResult>;
  const luck = () => currentLuck(JSON.parse((db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(c) as { data: string }).data));
  const seen = async (which: string) => (ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus).weapons.find((w) => w.inventory_id === which)!;
  const http = (url: string, more: object) => post(url, { campaign_id: id, encounter_id: e.id, attacker_id: player, target_id: npc, attack_kind: 'ranged', weapon_skill: 'Handgun', distance: atDv(13), weapon_type: 'Pistol', ...more });
  return { id, c, own, lot, armed, add, npc, player, view, row, attack, area, luck, seen, http };
}

describe('a Smart round (Core PDF p.347)', () => {
  it('rolls a shot that barely misses again, with its own number in place of everything else', async () => {
    const s = await scene();
    const item = s.armed();
    const r = await s.attack(item, [2, 6, 4, 4, 5], { modifiers: [{ source: 'manual', label: '[EXAMPLE] Smoke', value: -1 }] }); // 11 against 13; then 8 + 6
    expect(r.attack).toMatchObject({ hit: true, rollResult: 14, dv: 13, d10Roll: 6, stat: ADDS, skill: 0, modifier: 0, applied_modifiers: [], second_chance: { first: 11, dv: 13 } });
    expect(r).toMatchObject({ hp_after: 72, ammo: { left: 9 } }); // one round
    expect(attackLogText(r, 'V', 'X', 'Gun', '')).toContain('missed with 11 vs 13, second chance: 1d10(6) + 8 = 14 vs 13');
    expect(ammoText(r)).toBe('Fired: Wise Ammunition (rifle); 9 left');
    const miss = await s.attack(item, [2, 5]);
    expect(miss).toMatchObject({ attack: { hit: false, rollResult: 13, second_chance: { first: 12 } }, ammo: { left: 8 } });
  });
  it('by its number, and no more', async () => {
    const s = await scene();
    const item = s.armed();
    const far = (value: number) => ({ modifiers: [{ source: 'manual', label: 'x', value }] });
    expect((await s.attack(item, [2, 2], far(-2))).attack).toMatchObject({ second_chance: { first: 10, dv: 13 } }); // by 3
    expect((await s.attack(item, [2], far(-3))).attack).not.toHaveProperty('second_chance'); // by 4
    expect((await s.attack(item, [3, 2])).attack).toMatchObject({ second_chance: { first: 13 } }); // a tie misses by 0
    expect((await s.attack(item, [4, 1, 1, 1])).attack).not.toHaveProperty('second_chance'); // it hit
  });
  it('is dodged with a new roll', async () => {
    const s = await scene();
    const r = await s.attack(s.armed(), [6, 3, 2, 4, 5, 5, 5], { dodge: true }); // 13 against 14; then 12 against 10
    expect(r).toMatchObject({ attack: { hit: true, rollResult: 12, dv: 10, second_chance: { first: 13, dv: 14 } }, defense: { mode: 'dodge', total: 10 } });
  });
  it('is criticals and all a check of its own', async () => {
    const s = await scene();
    expect((await s.attack(s.armed(), [2, 1, 6])).attack).toMatchObject({ hit: false, rollResult: 3, second_chance: { first: 12 } });
  });
  it('takes Luck of its own, only when it is rolled', async () => {
    const s = await scene();
    const item = s.armed();
    await s.attack(item, [9, 1, 1, 1], { secondLuck: 2 });
    expect(s.luck()).toBe(5);
    const r = await s.attack(item, [1, 1, 4, 4, 4, 4], { luck: 3, secondLuck: 2 }); // 10 + 1 - 1 + 3 = 13; then 8 + 2 + 4
    expect(r.attack).toMatchObject({ hit: true, rollResult: 14, applied_modifiers: [{ source: 'luck', value: 2 }], second_chance: { first: 13 } });
    expect(poolBreakdown(r.attack, r.attack.rollResult)).toBe('missed with 13 vs 13, second chance: 1d10(4) + 8 + LUCK(+2) = 14');
    expect(s.luck()).toBe(0);
  });
  it('and more than there is is refused before anything', async () => {
    const s = await scene();
    const item = s.armed();
    for (const more of [{ secondLuck: 6 }, { luck: 3, secondLuck: 3 }]) await expect(s.attack(item, [], more)).rejects.toThrow(LUCK_ERRORS.TOO_MUCH);
    expect([s.luck(), (await s.seen(item)).rounds!.count]).toEqual([5, 10]);
  });
  it('is for a single shot of the one who has it', async () => {
    const s = await scene();
    const item = s.armed();
    for (const more of [{ location: 'head' }, { fireMode: 'autofire', weaponType: 'Rifle', distance: 3 }]) await expect(s.attack(item, [], { ...more, secondLuck: 1 })).rejects.toThrow(LUCK_ERRORS.NO_SECOND);
    const aimed = await s.attack(item, [9], { location: 'head', distance: atDv(13), modifiers: [] }); // 10 + 9 - 8 = 11
    expect(aimed.attack).toMatchObject({ hit: false, rollResult: 11 });
    expect(aimed.attack).not.toHaveProperty('second_chance');
    inventoryService.reloadWeapon(s.c, item, s.lot('Wise', 'rifle'));
    const dv = SYN_RANGE_DVS[8];
    const burst = await s.attack(item, [5], { fireMode: 'autofire', weaponType: 'Rifle', distance: 3, modifiers: [{ source: 'manual', label: 'x', value: dv - 16 }] });
    expect(burst.attack).toMatchObject({ hit: false, rollResult: dv - 1, dv });
    expect(burst.attack).not.toHaveProperty('second_chance');
    inventoryService.reloadWeapon(s.c, item, s.lot('Wise', 'rifle'));
    await expect(s.area(item, [], { mode: 'suppressive', secondLuck: 1 })).rejects.toThrow(LUCK_ERRORS.NO_SECOND);
    await expect(s.attack(undefined, [], { attackerId: s.npc, targetId: s.player, weaponName: 'Wise Pistol', weaponType: undefined, secondLuck: 1 })).rejects.toThrow(LUCK_ERRORS.ROLL_TYPE);
    inventoryService.reloadWeapon(s.c, item, s.lot('Basic', 'rifle'));
    await expect(s.attack(item, [], { secondLuck: 1 })).rejects.toThrow(LUCK_ERRORS.NO_SECOND);
    expect((await s.attack(item, [2])).attack).not.toHaveProperty('second_chance');
    expect(s.luck()).toBe(5);
  });
  it('a natural 1 jams a Poor weapon on the first roll only', async () => {
    const s = await scene();
    const item = s.armed('Junk Pistol');
    expect((await s.attack(item, [2, 1, 1])).weapon_jammed).toBeUndefined();
    const r = await s.attack(item, [1, 1, 9, 3, 3, 3], { modifiers: [{ source: 'manual', label: 'x', value: 2 }] }); // 12
    expect(r).toMatchObject({ weapon_jammed: true, attack: { hit: true, second_chance: { first: 12 } } });
  });
  it('a loaded round that needs an implant is not fired without it', async () => {
    const s = await scene();
    const item = s.armed('Wise Pistol', 'Picky');
    await expect(s.attack(item, [])).rejects.toThrow(/cyberware/i);
    expect((await s.seen(item)).rounds!.count).toBe(10);
  });
  it('the window reads what is loaded, and what each arrow does', async () => {
    const s = await scene();
    const second = { by: BY, adds: ADDS };
    const item = s.armed();
    expect(await s.seen(item)).toMatchObject({ second });
    inventoryService.reloadWeapon(s.c, item, s.lot('Basic', 'rifle'));
    expect(await s.seen(item)).not.toHaveProperty('second');
    // rounds left in a weapon the catalog no longer gives a magazine: the server does not read them, so nothing is promised
    inventoryService.reloadWeapon(s.c, item, s.lot('Wise', 'rifle'));
    const { getItemByKey } = gameDataService;
    const spy = vi.spyOn(gameDataService, 'getItemByKey').mockImplementation((key) => {
      const hit = getItemByKey.call(gameDataService, key);
      return hit && key === 'weapons:wise pistol' ? { ...hit, item: { ...hit.item, magazine: undefined, ammo_type: undefined } } : hit;
    });
    const loose = await s.seen(item);
    spy.mockRestore();
    expect(loose).toMatchObject({ untracked: true, rounds: { count: 20 } });
    expect(loose).not.toHaveProperty('second');
    for (const name of ['Basic', 'Wise']) s.lot(name, 'arrow');
    const { arrows } = await s.seen(s.own('Tin Bow'));
    expect(arrows).toMatchObject([{ name: 'Basic Ammunition' }, { name: 'Wise Ammunition', second }]);
    expect(arrows![0]).not.toHaveProperty('second');
  });
  it('over HTTP: the pool on screen follows, and no other route takes the field', async () => {
    const s = await scene();
    const item = s.armed();
    const refused = async (res: PromiseLike<{ status: number; body: { error?: string } }>, text: string) => { const r = await res; expect([r.status, r.body.error]).toEqual([400, text]); };
    const shot = { weapon_inventory_id: item };
    const real = combatService.resolveAttack.bind(combatService);
    const rolled = [2, 9, 1, 1, 2];
    vi.spyOn(combatService, 'resolveAttack').mockImplementationOnce((id, req) => real(id, req, () => rolled.shift()!));
    ok(await s.http('/api/game/attack', { ...shot, second_luck_spent: 1 }));
    for (const bad of [-1, 21, 1.5, '1', null]) await refused(s.http('/api/game/attack', { ...shot, second_luck_spent: bad }), LUCK_ERRORS.INVALID);
    await refused(s.http('/api/game/attack', { ...shot, second_luck_spent: 9 }), LUCK_ERRORS.TOO_MUCH);
    for (const url of ['/api/game/grab', '/api/game/roll', '/api/game/defense-attack', '/api/game/death-save']) await refused(s.http(url, { second_luck_spent: 1 }), LUCK_ERRORS.NO_SECOND);
    const shown = (ok(await request(app).get(`/api/game/character/${s.id}`)).body as { character: { current_luck?: number } }).character.current_luck;
    expect([shown, s.luck()]).toEqual([4, 4]);
  });
});

describe('with the rest of the app', () => {
  it('an undone Turn gives the same dice and the Luck back', async () => {
    const s = await scene();
    const item = s.armed();
    const session = ok(await post('/api/sessions/start', { campaign_id: s.id }), 201).body.id as string;
    const url = `/api/game/encounter/${s.id}`;
    ok(await post(`${url}/initiative`));
    const next = async () => { const v = await s.view(); ok(await post(`${url}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })); };
    if ((await s.view()).active_combatant_id !== s.player) await next();
    const undo = async () => { const v = await s.view(); ok(await post(`${url}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version, session_id: session })); };
    // what the first die is decides how far the DV has to be for a near miss
    const shoot = async (value: number) => ok(await s.http('/api/game/attack', { weapon_inventory_id: item, second_luck_spent: 2, modifiers: [{ source: 'manual', label: 'x', value }] })).body as CombatResult;
    let seen = await shoot(-10);
    await undo();
    for (let round = 0; seen.attack.penaltyD10 !== undefined || (seen.attack.explodingD10 ?? 0) > 2; round++) { // a critical is not brought to a near miss with one modifier
      if (round > 60) throw new Error('no plain die');
      await next(); await next();
      seen = await shoot(-10);
      await undo();
    }
    const near = 13 - (seen.attack.second_chance?.first ?? seen.attack.rollResult) - 10; // the first roll shows the DV exactly
    const before = s.luck();
    const first = await shoot(near);
    expect(first.attack.second_chance).toEqual({ first: 13, dv: 13 });
    expect(s.luck()).toBe(before - 2);
    await undo();
    expect(s.luck()).toBe(before);
    expect((await shoot(near)).attack).toEqual(first.attack);
  });
  it('the window counts with the numbers the server rolls', async () => {
    const s = await scene();
    const item = s.armed();
    const { encounter, status } = { encounter: await s.view(), status: ok(await request(app).get(`/api/game/combat-status/${s.id}`)).body as CombatStatus };
    const { second } = status.weapons.find((w) => w.inventory_id === item)!;
    const [you, npc] = [s.player, s.npc].map((x) => encounter.combatants.find((c) => c.id === x)!);
    const shot = { mode: 'single' as const, attackKind: 'ranged' as const, location: 'body' as const, dodge: false, skill: 'Handgun', level: 4, distance: atDv(13), dv: 13, second: { by: second!.by, bonus: second!.adds + 2 } };
    const shown = attackOdds(you, npc, shot, encounter.combatants, [], { status, own: null });
    const { attack: { stat, skill, modifier } } = await s.attack(item, [2, 9, 1, 1, 1], { secondLuck: 2 });
    expect(shown).toMatchObject({ bonus: 10, second: true, chance: chanceAgainst(10, 13, { by: BY, bonus: stat! + skill! + modifier! }) });
  });
});

describe('a rocket (Core PDF p.346-347)', () => {
  it('has its second chance before it lands, once for everybody', async () => {
    const s = await scene();
    const other = await s.add('Bruiser');
    const item = s.armed('Rocket Launcher', 'Wise', 'rocket');
    const r = await s.area(item, [2, 7, 4, 4, 4], { targets: [{ id: s.npc, dodge: false }, { id: other, dodge: false }], secondLuck: 1 }); // 12 against 14; then 8 + 7 + 1
    expect(r).toMatchObject({ attack: { hit: true, rollResult: 16, second_chance: { first: 12, dv: 14 } }, targets: [{ hp_after: 73 }, { hp_after: 73 }], ammo: { left: 0 } });
    expect(areaRollText(r)).toContain('missed with 12 vs 14, second chance');
    expect(s.luck()).toBe(4);
  });
  it('goes off somewhere else when that misses too', async () => {
    const s = await scene();
    const r = await s.area(s.armed('Rocket Launcher', 'Wise', 'rocket'), [2, 4]);
    expect(r).toMatchObject({ attack: { hit: false, rollResult: 12, second_chance: { first: 12 } } });
    expect((await s.view()).blast).toMatchObject({ id: r.waiting!.id });
    const placed = await dice((rng) => combatService.placeBlast(s.id, r.waiting!.id, [{ id: s.npc, dodge: false }], rng), [4, 4, 4]);
    expect(placed.targets).toMatchObject([{ hp_after: 73 }]);
  });
  it('nobody has a row for is the standard one', async () => {
    const s = await scene();
    const by = { attackerId: s.npc, weaponName: 'Rocket Launcher', weaponType: undefined, targets: [] as object[] };
    const other = await s.add('Bruiser', { armor: { body: { current: 10, max: 10 } } });
    await s.area(undefined, [9, 4, 4, 4], { ...by, targets: [{ id: other, dodge: false }] }); // 8 + 4 + 9
    expect((await s.row(other)).armor.body.current).toBe(6);
    const lobbed = await s.add('Lobbed', { armor: { body: { current: 10, max: 10 } } });
    await s.area(undefined, [9, 4, 4, 4], { ...by, attackKind: 'thrown', weaponName: undefined, distance: 3, weaponType: undefined, targets: [{ id: lobbed, dodge: false }] });
    expect((await s.row(lobbed)).armor.body.current).toBe(6);
    // an exotic whose text nobody has read may say otherwise
    const mute = await s.add('Mute', { armor: { body: { current: 10, max: 10 } } });
    await s.area(undefined, [9, 4, 4, 4], { ...by, weaponName: 'Mute Rocket Pipe', targets: [{ id: mute, dodge: false }] });
    expect((await s.row(mute)).armor.body.current).toBe(9);
    // and a loaded one is what it is
    const third = await s.add('Third', { armor: { body: { current: 10, max: 10 } } });
    await s.area(s.armed('Rocket Launcher', 'Basic', 'rocket'), [9, 4, 4, 4], { targets: [{ id: third, dodge: false }] });
    expect((await s.row(third)).armor.body.current).toBe(9);
  });
});

describe('an Expansive round (Core PDF p.346)', () => {
  it('adds another injury to the one it names, without Bonus Damage', async () => {
    const s = await scene();
    const r = await s.attack(s.armed('Wise Pistol', 'Splinter'), [9, 6, 6, 1, 4, 5, 4, 5, 5, 5]); // injury 9; then 9 again is rolled over, 10
    expect(r.critical_injuries!.map((i) => i.name)).toEqual([SPLINTER, 'Spine Trauma']);
    expect(r).toMatchObject({ damage: { penetrating_damage: 8 }, hp_after: 80 - 8 - 5 });
  });
  it('another injury brings nothing more', async () => {
    const s = await scene();
    const r = await s.attack(s.armed('Wise Pistol', 'Splinter'), [9, 6, 6, 1, 2, 2]);
    expect(r).toMatchObject({ critical_injuries: [{ name: 'Punctured Lung' }], hp_after: 67 });
  });
  it('also the one somebody Mortally Wounded suffers', async () => {
    const s = await scene({ hp: 0 });
    const r = await s.attack(s.armed('Wise Pistol', 'Splinter'), [9, 4, 4, 4, 4, 5, 5, 5]);
    expect(r.critical_injuries!.map((i) => i.name)).toEqual([SPLINTER, 'Spine Trauma']);
    expect(r.damage).toMatchObject({ penetrating_damage: 7 });
  });
  it('and as a shell, for each of them', async () => {
    const s = await scene();
    const item = s.armed('Scatter Tube', 'Splinter', 'shell');
    const r = await s.area(item, [9, 6, 6, 1, 4, 5, 5, 5], { mode: 'shell', attackKind: undefined, distance: undefined, weaponType: undefined });
    expect(r.targets[0].critical_injuries!.map((i) => i.name)).toEqual([SPLINTER, 'Spine Trauma']);
  });
});
