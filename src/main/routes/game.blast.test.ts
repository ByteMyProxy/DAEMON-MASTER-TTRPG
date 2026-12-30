// #524: grenades and rockets on POST /api/game/area-attack, and where a miss goes off, through the real app and SQLite
// (Core Rulebook PDF p.175, FAQ p.2, p.5). Invented [EXAMPLE] data.
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, combatService, db, encounterService, gameDataService, inventoryService, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { isValidUUID } from '../../shared/utils/uuid.js';
import { writeJsonAtomic } from '../utils/json.js';
import { installKit } from '../services/netrunning/__fixtures__/dive.js';
import { postInstall } from '../services/inventory/__fixtures__/installAverage.js';
import { SYNTHETIC_CORE, SYN_PROGRAM_CYBERDECK, SYN_RANGE_TABLE, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { GRAPPLE_ERRORS } from '../../shared/combat/grapple.js';
import { FIRE_ERRORS } from '../../shared/combat/fireModes.js';
import { ATTACK_ERRORS } from '../../shared/combat/attackAction.js';
import { ENCOUNTER_ERRORS, WEAPON_ERRORS } from '../../shared/combat/combatants.js';
import { RANGE_ERRORS } from '../../shared/combat/rangeTable.js';
import { MAGAZINE_ERRORS } from '../../shared/data/magazine.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';
import type { AreaAttackRequest, AreaTarget } from '../services/combat/CombatService.js';
import type { AreaAttackResult, CombatStatus, EncounterView } from '../../shared/types/combat.js';

const weapon = (name: string, more: object = {}) => ({
  name, type: 'ranged', skill: 'Heavy Weapons', damage: '3d6', rof: 1, magazine: 2, hands: 2, ammo_type: 'grenade', cost: 50, availability: 'costly', description: '[EXAMPLE] invented.', ...more,
});
const ammo = (name: string, effect: string) => ({ name: `${name} Ammunition`, cost: 25, availability: 'premium', compatible_ammo_types: ['grenade'], cost_unit: 'per_unit', effect });
const cyber = (name: string, more: object) => ({ name, type: 'cyberlimbs', humanity_loss: '0', cost: 10, install: 'clinic', description: '[EXAMPLE] Invented.', ...more });
const SENSES: Record<number, string> = { 2: 'Blurred Sight', 3: 'Sore Eye', 4: 'Sore Ear' };
const seed = (over: object = {}) => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [weapon('Grenade Launcher'), weapon('Junk Launcher', { quality: 'poor' }), weapon('Thumper', { damage: '4d6', magazine: 1 }), weapon('Quick Pistol', { skill: 'Handgun', ammo_type: 'bullet' }),
      weapon('Tin Knife', { type: 'melee', skill: 'Melee Weapon', melee_class: 'light', ammo_type: undefined, magazine: undefined, damage: '1d6' })],
    ammunition: [...SYNTHETIC_CORE.ammunition, ammo('Plain', 'It has no special features.'), ammo('Biting', 'With it you ablate armor by 3 instead of 1.'),
      ammo('Fog', 'Shots deal no damage. [EXAMPLE] It is hard to see.'), ammo('Odd', '[EXAMPLE] It turns around once.'),
      ammo('Hot', '[EXAMPLE] Damage through armor will ignite the target: they take 3 damage directly to their HP whenever they end their Turn.'),
      ammo('Onion', '[EXAMPLE] These deal no damage. Anyone with meat eyes must beat a DV13 Grit Check. Anyone who fails suffers the Blurred Sight Critical Injury for the next minute.'),
      ammo('Test Flashbang', '[EXAMPLE] These deal no damage. Everybody must beat a DV13 Grit Check. Anyone who fails suffers the Sore Eye and Sore Ear Critical Injuries for the next minute.')],
    programs: [...SYNTHETIC_CORE.programs, SYN_PROGRAM_CYBERDECK],
    cyberware: [...SYNTHETIC_CORE.cyberware.filter((c) => (c as { name: string }).name !== 'Cyberarm'), cyber('Cyberarm', { foundational: true, slots_provided: 9, limb_type: 'arm' }),
      cyber('Cybereye', { type: 'cyberoptics', foundational: true, slots_provided: 3, limb_type: undefined }),
      cyber('Shade', { description: '[EXAMPLE] User is immune to blindness or other effects caused by dangerous flashes of light.' }),
      cyber('Plug', { description: '[EXAMPLE] User immune to effects caused by loud noises.' }),
      cyber('Thumper Arm', { requires: 'Cyberarm', slot_cost: 1, description: 'Cyberarm Option. A One-Handed Thumper with only a single grenade in its magazine is put in the arm.' })],
    skills: [...SYNTHETIC_CORE.skills, { ...SYNTHETIC_CORE.skills[0] as object, name: 'Grit', stat: 'WILL' }],
    'critical-injuries': SYNTHETIC_CORE['critical-injuries'].map((r) => ((r as { location: string; roll: number }).location === 'head' && (r as { roll: number }).roll in SENSES ? { ...r as object, name: SENSES[(r as { roll: number }).roll] } : r)),
    'range-table': [...SYN_RANGE_TABLE, {
      name: '[EXAMPLE] launcher range', mode: 'single', weapon: 'Grenade Launcher', bands: [{ from: 0, to: 9, dv: 8 }, { from: 10, to: 19, dv: 11 }, { from: 20, to: 60, dv: 14 }],
    }], ...over,
  } as never);
  gameDataService.reloadGameData();
};
beforeAll(() => { seed(); });

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
/** Exactly these dice, and every one of them. */
async function dice<T>(run: (rng: () => number) => Promise<T>, ...values: number[]): Promise<T> {
  const r = await run(() => { const d = values.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; });
  expect(values).toEqual([]);
  return r;
}
const at = (...ids: string[]): AreaTarget[] => ids.map((id) => ({ id, dodge: false }));
const V = {
  name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4,
  stats: { INT: 5, REF: 6, DEX: 7, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
  hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
  skills: [{ name: 'Athletics', level: 4 }, { name: 'Heavy Weapons', level: 4 }], death_save: 6, critical_injuries: [],
};

async function scene({ legacy = false, implants = [] as [string, object][] } = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Blasts', tone: 'gritty' }), 201).body.id as string;
  if (!isValidUUID(id)) throw new Error('campaign id must be a UUID');
  if (legacy) {
    await writeJsonAtomic(path.join(getDataDir(), 'campaigns', id, 'world-state.json'), { // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- id checked by isValidUUID above
      character: V, npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} }, corpo_heat: { level: 0, decay: 0.1, sources: [] },
    });
  } else await campaignManager.assignCharacter(id, V as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  if (!legacy) inventoryService.adjustBalance(c, 5000, 'test funds');
  const buy = (itemKey: string, quantity = 1, more: object = {}) => inventoryService.checkout(c, [{ itemKey, quantity, ...more }] as never, 'street').items[0].id;
  const grenade = (name = 'Plain', quantity = 1) => buy(`ammunition:${name.toLowerCase()} ammunition`, quantity, { ammoType: 'grenade' });
  const own = (name: string) => { const row = buy(`weapons:${name.toLowerCase()}`); inventoryService.setEquipped(c, row, true); return row; };
  const armed = (name = 'Grenade Launcher', kind = 'Plain') => { const row = own(name); inventoryService.reloadWeapon(c, row, grenade(kind, 2)); return row; };
  for (const [name, body] of implants) ok(await postInstall(app, `/api/inventory/${c}/cyberware/${buy(`cyberware:${name}`)}/install`, body)); // before the fight
  const view = async () => ok(await request(app).get(`/api/game/encounter/${id}`)).body.encounter as EncounterView;
  ok(await post('/api/game/encounter', { campaign_id: id }), 201);
  const add = async (name: string, more: object = {}) => {
    ok(await post(`/api/game/encounter/${id}/combatants`, { name: `[EXAMPLE] ${name}`, stats: { REF: 8, DEX: 6 }, hp_max: 200, armor: { head: { current: 9, max: 9 }, body: { current: 5, max: 5 } }, ...more }), 201);
    return (await view()).combatants.find((x) => x.name === `[EXAMPLE] ${name}`)!.id;
  };
  const npc = await add('Ganger');
  const e = await view();
  const player = e.combatants.find((x) => x.kind === 'player')!.id;
  const row = async (which: string) => (await view()).combatants.find((x) => x.id === which)!;
  const blast = (item: string | undefined, targets: AreaTarget[], values: number[], more: Partial<AreaAttackRequest> = {}): Promise<AreaAttackResult> => dice((rng) => combatService.areaAttack(id, {
    encounterId: e.id, attackerId: player, weaponInventoryId: item, mode: 'blast', attackKind: 'ranged', distance: 12, targets, modifiers: [], ...more,
  } as AreaAttackRequest, rng) as Promise<AreaAttackResult>, ...values);
  const place = (blastId: string, targets: AreaTarget[], values: number[] = []) => dice((rng) => combatService.placeBlast(id, blastId, targets, rng), ...values);
  const http = (item: string | undefined, more: object = {}) => post('/api/game/area-attack', {
    campaign_id: id, encounter_id: e.id, attacker_id: player, mode: 'blast', distance: 12, targets: [{ id: npc }], ...(item ? { weapon_inventory_id: item } : {}), ...more,
  });
  const land = (blast_id: unknown, targets: unknown = []) => post(`/api/game/encounter/${id}/blast`, { blast_id, targets });
  const patch = (which: string, body: object) => request(app).patch(`/api/game/encounter/${id}/combatants/${which}`).send(body);
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const rounds = async (item: string) => (await status()).weapons.find((w) => w.inventory_id === item)?.rounds?.count;
  const rows = () => inventoryService.getInventory(c);
  /** A blast that missed: 6 + 4 + 2 = 12 against DV 14. */
  const missed = async (item = armed()) => { const r = await blast(item, [], [2], { distance: 25 }); return r.waiting!.id; };
  return { id, c, e, npc, player, buy, grenade, own, armed, add, view, row, blast, place, http, land, patch, status, rounds, rows, missed };
}

describe('a blast that hits', () => {
  it('is one roll against the DV of the range table and one roll of the damage, on the body of everybody in it', async () => {
    const s = await scene();
    const other = await s.add('Bruiser', { armor: { head: { current: 0, max: 0 }, body: { current: 12, max: 12 } } });
    const item = s.armed();
    const r = await s.blast(item, at(s.npc, other), [5, 3, 4, 5]); // 6 + 4 + 5 = 15
    expect(r).toMatchObject({ area: 'blast', range: { weapon: 'Grenade Launcher', dv: 11 }, attack: { stat: 6, skill: 4, rollResult: 15, dv: 11, hit: true }, damage_rolls: [3, 4, 5], ammo: { name: 'Plain Ammunition', left: 1 } });
    for (const key of ['waiting', 'placed', 'thrown']) expect(r).not.toHaveProperty(key);
    expect(r.targets).toMatchObject([{ hp_after: 193, damage: { raw_damage: 12, armor_sp: 5 } }, { hp_after: 200, damage: { armor_sp: 12, penetrating_damage: 0 } }]);
    expect(await s.row(s.npc)).toMatchObject({ hp: { current: 193 }, armor: { head: { current: 9 }, body: { current: 4 } } });
    expect((await s.view()).blast).toBeNull();
  });

  it('is dodged only by a higher roll than the attack: a tie is caught', async () => {
    const s = await scene();
    const [even, quick] = [await s.add('Even'), await s.add('Quick')];
    const r = await s.blast(s.armed(), [{ id: s.npc, dodge: true }, { id: even, dodge: true }, { id: quick, dodge: true }], [2, 1, 1, 6, 7, 1, 1, 4], { distance: 5 }); // attack 12; dodges 6 (a fumble), 12 and 13
    expect(r.targets.map((t) => [t.defense?.total, t.dodged ?? false, t.hp_after])).toEqual([[6, false, 199], [12, false, 199], [13, true, 200]]);
    await s.patch(quick, { stats: { REF: 7, DEX: 6 } });
    await expect(s.blast(s.armed(), [{ id: quick, dodge: true }], [])).rejects.toThrow(ENCOUNTER_ERRORS.DEFENDER_CANNOT_DODGE);
  });

  it('is not dodged by somebody an injury keeps from dodging (#533)', async () => {
    const s = await scene();
    db.getDatabase().prepare('UPDATE encounter_combatants SET critical_injuries = ? WHERE id = ?').run(JSON.stringify([{ name: 'Lame', effect: 'You cannot dodge attacks.', treated: false, body_part: 'body' }]), s.npc);
    const item = s.armed();
    await expect(s.blast(item, [{ id: s.npc, dodge: true }], [])).rejects.toThrow(ENCOUNTER_ERRORS.DEFENDER_CANNOT_DODGE);
    expect(await s.rounds(item)).toBe(2);
  });

  it('is stopped by cover it does not destroy, and goes through the rest', async () => {
    const s = await scene();
    const [behind, thin] = [await s.add('Behind'), await s.add('Thin')];
    const r = await s.blast(s.armed(), [...at(s.npc), { id: behind, dodge: false, cover_hp: 13 }, { id: thin, dodge: false, cover_hp: 12 }], [5, 4, 4, 4]);
    expect(r.targets).toMatchObject([{ hp_after: 193 }, { hp_after: 200, cover: { hp: 13, left: 1 } }, { hp_after: 193, cover: { hp: 12, left: 0 } }]);
    expect(r.targets[1]).not.toHaveProperty('damage');
    expect((await s.row(behind)).armor.body.current).toBe(5);
  });

  it('meets the device of somebody in stasis first, as cover (#540)', async () => {
    const s = await scene();
    const other = await s.add('Thawed');
    const stay = { kind: 'pump' as const, name: 'Chill Case', max: 13, hours: 24 };
    encounterService.setStasis(s.id, s.npc, { ...stay, hp: 13 });
    encounterService.setStasis(s.id, other, { ...stay, hp: 12 });
    const r = await s.blast(s.armed(), at(s.npc, other), [5, 4, 4, 4]);
    expect(r.targets).toMatchObject([{ hp_after: 200, shield: { hp_after: 1, destroyed: false } }, { hp_after: 193 }]);
    expect([(await s.row(s.npc)).stasis?.hp, (await s.row(other)).stasis]).toEqual([1, null]);
  });

  it('gives each of them an injury of their own on two 6s, and does what the ammunition says', async () => {
    const s = await scene();
    const other = await s.add('Bruiser');
    const r = await s.blast(s.armed('Grenade Launcher', 'Biting'), at(s.npc, other), [5, 6, 6, 1, 1, 1, 4, 4]);
    const names = r.targets.map((t) => t.critical_injuries?.[0].name);
    expect([names.every(Boolean), names[0] !== names[1], r.targets.map((t) => t.damage?.sp_after_ablation)]).toEqual([true, true, [2, 2]]);
  });

  it('catches whoever stands in it, its shooter too, and may catch nobody', async () => {
    const s = await scene();
    const item = s.armed();
    expect(await s.blast(item, at(s.player), [5, 4, 4, 4])).toMatchObject({ targets: [{ target_kind: 'player', hp_before: 40, hp_after: 28 }] });
    expect((await s.status()).hp.current).toBe(28);
    const empty = await s.blast(item, [], [5]);
    expect(empty).toMatchObject({ attack: { hit: true }, targets: [], ammo: { left: 0 } });
    expect(empty).not.toHaveProperty('damage_rolls');
  });

  it('of ammunition without damage rolls none; whether it reaches somebody in cover is the GM\'s', async () => {
    const s = await scene();
    const other = await s.add('Behind');
    const r = await s.blast(s.armed('Grenade Launcher', 'Fog'), [...at(s.npc), { id: other, dodge: false, cover_hp: 5 }], [5]);
    expect(r).toMatchObject({ ammo: { name: 'Fog Ammunition', gm: true }, targets: [{ hp_after: 200 }, { hp_after: 200, open: true }] });
    expect(r).not.toHaveProperty('damage_rolls');
  });
});

describe('a blast that misses', () => {
  it('hurts nobody yet, spends its round, and goes off where the GM says, once', async () => {
    const s = await scene();
    const other = await s.add('Bystander');
    const item = s.armed();
    const r = await s.blast(item, at(s.npc), [2], { distance: 25 }); // 12 against 14
    expect(r).toMatchObject({ attack: { rollResult: 12, dv: 14, hit: false }, targets: [], ammo: { left: 1 }, waiting: { attacker_id: s.player, attacker: '[EXAMPLE] V', weapon: 'Grenade Launcher', total: 12 } });
    expect(r).not.toHaveProperty('damage_rolls');
    expect((await s.view()).blast).toEqual(r.waiting);
    const id = r.waiting!.id;
    // the dodge is against the roll of the attack: 6 + 6 = 12 is caught, 6 + 7 gets away
    const placed = await s.place(id, [{ id: s.npc, dodge: true }, { id: other, dodge: true }], [6, 7, 4, 4, 4]);
    expect(placed).toMatchObject({ area: 'blast', placed: true, attack: { hit: false, rollResult: 12, dv: 14 }, damage_rolls: [4, 4, 4], targets: [{ hp_after: 193 }, { dodged: true, hp_after: 200 }] });
    expect((await s.view()).blast).toBeNull();
    expect(await said(s.land(id, [{ id: other }]))).toEqual([409, FIRE_ERRORS.BLAST_GONE]);
    expect((await s.row(other)).hp?.current).toBe(200);
  });

  it('can go off where nobody stands, through the route as well', async () => {
    const s = await scene();
    expect(ok(await s.land(await s.missed())).body).toMatchObject({ placed: true, targets: [] });
  });

  it('has to go off before the next one, and stays while the GM\'s answer is refused', async () => {
    const s = await scene();
    const item = s.armed();
    const id = await s.missed(item);
    expect(await said(s.http(item, { luck_spent: 2 }))).toEqual([409, FIRE_ERRORS.BLAST_WAITS]);
    expect(await s.rounds(item)).toBe(1);
    const down = await s.add('Down');
    ok(await s.patch(down, { defeated: true }));
    expect(await said(s.land(id, [{ id: s.npc }, { id: down }]))).toEqual([409, ENCOUNTER_ERRORS.COMBATANT_DEFEATED]);
    expect((await s.land(id, [{ id: '11111111-1111-4111-8111-111111111111' }])).status).toBe(404);
    expect(await said(s.land('11111111-1111-4111-8111-111111111111', [{ id: s.npc }]))).toEqual([409, FIRE_ERRORS.BLAST_GONE]);
    expect((await s.view()).blast?.id).toBe(id);
    expect((await s.row(s.npc)).hp?.current).toBe(200);
    ok(await s.land(id, [{ id: s.npc }]));
  });

  it('goes off also when whoever fired it is down or gone', async () => {
    const s = await scene();
    for (const leave of ['defeat', 'remove']) {
      const thug = await s.add(`Thug ${leave}`, { skills: { 'Heavy Weapons': 4 }, stats: { REF: 6, DEX: 6 } });
      const r = await s.blast(undefined, [], [2], { attackerId: thug, weaponName: 'Grenade Launcher', distance: 25 });
      ok(await (leave === 'defeat' ? s.patch(thug, { defeated: true }) : request(app).delete(`/api/game/encounter/${s.id}/combatants/${thug}`)), leave === 'defeat' ? 200 : 204);
      expect((await s.place(r.waiting!.id, at(s.npc), [1, 1, 2])).attacker_id).toBe(thug);
    }
  });

  it('is gone with the fight', async () => {
    const s = await scene();
    const id = await s.missed();
    ok(await post(`/api/game/encounter/${s.id}/end`));
    expect(await said(s.land(id))).toEqual([409, FIRE_ERRORS.BLAST_GONE]);
    ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
    expect((await s.view()).blast).toBeNull();
    expect(await said(s.land(id))).toEqual([409, FIRE_ERRORS.BLAST_GONE]);
  });

  it('a stored one that cannot be read is none', async () => {
    const s = await scene();
    const id = await s.missed();
    db.getDatabase().prepare("UPDATE encounters SET blast = json_set(blast, '$.dice.count', 999) WHERE id = ?").run(s.e.id);
    expect((await s.view()).blast).toBeNull();
    expect(await said(s.land(id))).toEqual([409, FIRE_ERRORS.BLAST_GONE]);
  });

  it('of ammunition with a rule nobody rolls names it; the ablation of the rest is kept', async () => {
    const s = await scene();
    const odd = await s.blast(s.armed('Grenade Launcher', 'Odd'), [], [2], { distance: 25 });
    expect(odd.waiting).toMatchObject({ gm_rule: 'Odd Ammunition' });
    ok(await s.land(odd.waiting!.id));
    const biting = await s.blast(s.armed('Grenade Launcher', 'Biting'), [], [2], { distance: 25 });
    expect(biting.waiting).not.toHaveProperty('gm_rule');
    expect((await s.place(biting.waiting!.id, at(s.npc), [4, 4, 4])).targets[0].damage?.sp_after_ablation).toBe(2);
  });

  it('can be a Poor launcher\'s jam as well', async () => {
    const s = await scene();
    const item = s.armed('Junk Launcher');
    const r = await s.blast(item, at(s.npc), [1, 4], { weaponType: 'Grenade Launcher' });
    expect(r).toMatchObject({ weapon_jammed: true, jammed_inventory_id: item, ammo: { left: 1 }, waiting: { total: 7 } });
    ok(await s.land(r.waiting!.id));
    expect(await said(s.http(item, { weapon_type: 'Grenade Launcher' }))).toEqual([409, WEAPON_ERRORS.JAMMED]);
  });
});

describe('a thrown grenade', () => {
  it('rolls DEX + Athletics with the dice of the launcher and is used up, hit or miss, never further than somebody can throw', async () => {
    const s = await scene();
    const g = s.grenade('Plain', 2);
    const thrown = { attackKind: 'thrown' as const };
    const r = await s.blast(g, at(s.npc), [5, 4, 4, 4], thrown);
    expect(r).toMatchObject({ thrown: true, attack: { stat: 7, skill: 4, dv: 11 }, ammo: { name: 'Plain Ammunition' }, targets: [{ hp_after: 193 }] });
    expect(s.rows().find((x) => x.id === g)).toMatchObject({ quantity: 1 });
    expect(await said(s.http(g, { attack_kind: 'thrown', distance: 26 }))).toEqual([409, RANGE_ERRORS.OUT_OF_RANGE]);
    const miss = await s.blast(g, [], [2], { ...thrown, distance: 25 });
    expect(miss.waiting).toMatchObject({ weapon: 'Plain Ammunition', total: 13 });
    expect(s.rows().some((x) => x.id === g)).toBe(false);
  });

  it('by an NPC needs no weapon of theirs in working order, only the launcher in the catalog', async () => {
    const s = await scene();
    const thug = await s.add('Thug', { stats: { REF: 3, DEX: 6 }, skills: { Athletics: 3 } });
    db.getDatabase().prepare('UPDATE encounter_combatants SET weapons = ? WHERE id = ?')
      .run(JSON.stringify({ ranged: { quality: 'poor', jammed: true }, melee: { quality: 'poor', jammed: true, dropped: true } }), thug);
    const thrown = { attackerId: thug, attackKind: 'thrown' as const };
    expect(await s.blast(undefined, at(s.player), [4, 2, 2, 2], thrown)).toMatchObject({ attack: { stat: 6, skill: 3, rollResult: 13 }, targets: [{ hp_after: 34 }] });
    expect((await s.blast(undefined, [], [1, 1], thrown))).toMatchObject({ waiting: { weapon: 'Grenade' } });
    ok(await s.land((await s.view()).blast!.id));
    expect(await said(s.http(undefined, { attacker_id: thug, attack_kind: 'thrown', weapon_name: 'Tin Knife' }))).toEqual([400, FIRE_ERRORS.NO_BLAST]);
    seed({ weapons: [weapon('Thumper')] });
    try { expect(await said(s.http(undefined, { attacker_id: thug, attack_kind: 'thrown' }))).toEqual([409, WEAPON_ERRORS.NO_DAMAGE]); } finally { seed(); }
  });
});

describe('who else can make one', () => {
  it('a campaign without a character row, with typed numbers', async () => {
    const s = await scene({ legacy: true });
    const typed = { weaponDamage: '6d6', weaponSkill: 'Heavy Weapons', weaponType: 'Grenade Launcher' };
    const r = await s.blast(undefined, [], [2], { ...typed, distance: 25 });
    expect(r.waiting).toMatchObject({ weapon: 'Grenade Launcher' });
    expect((await s.place(r.waiting!.id, at(s.npc), [2, 2, 2, 2, 2, 2])).targets).toMatchObject([{ hp_after: 193 }]);
    expect(await s.blast(undefined, at(s.npc), [5, 1, 1, 1], { attackKind: 'thrown' })).toMatchObject({ attack: { stat: 7, skill: 4 }, damage_rolls: [1, 1, 1] });
    expect(await said(s.http(undefined, { weapon_damage: '6d6', weapon_skill: 'Heavy Weapons', weapon_type: 'Pistol' }))).toEqual([400, FIRE_ERRORS.NO_BLAST]);
    expect((await s.http(undefined, { weapon_skill: 'Heavy Weapons', weapon_type: 'Grenade Launcher' })).status).toBe(400);
  });

  it('an NPC, by the name of the weapon', async () => {
    const s = await scene();
    const thug = await s.add('Thug', { stats: { REF: 6, DEX: 6 }, skills: { 'Heavy Weapons': 2 } });
    expect(await s.blast(undefined, at(s.player, s.npc), [5, 2, 2, 3], { attackerId: thug, weaponName: 'Grenade Launcher' }))
      .toMatchObject({ attack: { stat: 6, skill: 2 }, targets: [{ hp_after: 33 }, { hp_after: 198 }] });
    expect(await said(s.http(undefined, { attacker_id: thug, weapon_name: 'Quick Pistol', weapon_type: 'Pistol' }))).toEqual([400, FIRE_ERRORS.NO_BLAST]);
  });

  it('a launcher built into an arm, with its one round', async () => {
    const s = await scene({ implants: [['cyberarm', { side: 'left' }], ['thumper arm', { side: 'left' }]] });
    const arm = s.rows().find((x) => x.item_name.toLowerCase() === 'thumper arm')!.id;
    ok(await post(`/api/inventory/${s.c}/cyberware/${arm}/hold`, { item_id: s.grenade() }));
    expect(await said(post('/api/game/attack', { campaign_id: s.id, encounter_id: s.e.id, attacker_id: s.player, target_id: s.npc, attack_kind: 'ranged', weapon_inventory_id: arm, distance: 12, weapon_type: 'Grenade Launcher' }))).toEqual([400, FIRE_ERRORS.BLAST_ONLY]);
    const named = { weaponType: 'Grenade Launcher' };
    expect(await s.blast(arm, at(s.npc), [5, 3, 3, 3, 3], named)).toMatchObject({ targets: [{ hp_after: 193 }], ammo: { name: 'Plain Ammunition' } });
    await expect(s.blast(arm, at(s.npc), [], named)).rejects.toThrow(WEAPON_ERRORS.EMPTY);
  });
});

describe('what it costs and what is refused', () => {
  it('is the one Attack Action, with Luck; the placement is none, and open while the GM plays the character', async () => {
    const s = await scene();
    const item = s.armed();
    ok(await post(`/api/game/encounter/${s.id}/initiative`));
    const r = await s.blast(item, [], [2], { distance: 25, luck: 1 });
    expect(r.attack.rollResult).toBe(13);
    const placed = await s.place(r.waiting!.id, at(s.npc), [1, 1, 1]);
    expect(placed.targets).toHaveLength(1);
    await expect(s.blast(item, [], [])).rejects.toThrow(ATTACK_ERRORS.USED);
    const again = await scene();
    const other = again.armed();
    ok(await post(`/api/game/encounter/${again.id}/initiative`));
    ok(await again.http(other));
    expect(await said(again.http(other))).toEqual([409, NETRUN_ERRORS.MEAT_USED]);
    const own = await scene();
    const mine = own.armed();
    const waiting = await own.missed(mine);
    db.getDatabase().prepare("UPDATE characters SET data = json_set(data, '$.humanity', -1, '$.gm_controlled', json('true')) WHERE id = ?").run(own.c);
    ok(await own.land(waiting));
    expect(await said(own.http(mine))).toEqual([409, CONTROL_ERRORS.GM]);
  });

  it('in a run it is the Meat Action of the Turn; the placement needs none', async () => {
    const s = await scene();
    installKit(db, s.c);
    inventoryService.checkout(s.c, [{ itemKey: `programs:${SYN_PROGRAM_CYBERDECK.name.toLowerCase()}`, quantity: 1 }], 'street');
    const item = s.armed();
    await netrunningService.saveArchitecture(s.id, 'net', [{ level: '0', floor_type: 'empty', ice: [] }]);
    ok(await post(`/api/netrunning/jack-in/${s.id}`, { architectureId: 'net' }));
    expect(await said(s.http(item))).toEqual([409, NETRUN_ERRORS.NET_TAKEN]);
    ok(await post(`/api/netrunning/turn/end/${s.id}`));
    const r = ok(await s.http(item)).body as AreaAttackResult;
    await expect(netrunningService.useAbility(s.id, 'cloak')).rejects.toThrow(NETRUN_ERRORS.MEAT_TAKEN);
    if (!r.waiting) await s.missed(item);
    ok(await s.land((await s.view()).blast!.id, [{ id: s.npc }]));
  });

  it('refuses a bad request with nothing rolled, spent or hurt', async () => {
    const s = await scene();
    const item = s.armed();
    const good = { id: s.npc };
    const bad = [undefined, 'x', {}, [null], [{ id: 'x' }], [good, good], [{ ...good, dodge: 1 }], ...[0, -1, 1001, 1.5, '5', null].map((cover_hp) => [{ ...good, cover_hp }]), Array.from({ length: 31 }, () => good)];
    for (const targets of bad) expect(await said(s.http(item, { targets })), JSON.stringify(targets)).toEqual([400, FIRE_ERRORS.BLAST_TARGETS]);
    for (const [more, error] of [
      [{ distance: undefined }, RANGE_ERRORS.DISTANCE_REQUIRED], [{ dv: 1 }, RANGE_ERRORS.DV_FROM_TABLE], [{ attack_kind: 'melee' }, FIRE_ERRORS.BLAST_KIND],
      [{ attack_kind: 'thrown' }, WEAPON_ERRORS.MISMATCH], [{ mode: 'shell', targets: [{ ...good, cover_hp: 5 }] }, FIRE_ERRORS.TARGETS],
    ] as const) expect(await said(s.http(item, more)), JSON.stringify(more)).toEqual([400, error]);
    expect(await said(s.http(item, { distance: 61 }))).toEqual([409, RANGE_ERRORS.OUT_OF_RANGE]);
    expect((await s.http(item, { distance: -1 })).status).toBe(400);
    expect(await said(s.http(s.own('Quick Pistol'), { weapon_type: 'Pistol' }))).toEqual([409, MAGAZINE_ERRORS.EMPTY]);
    expect(await said(s.http(s.own('Tin Knife'), { attack_kind: 'thrown' }))).toEqual([400, FIRE_ERRORS.NO_BLAST]);
    expect(await s.rounds(item)).toBe(2);
    expect((await s.row(s.npc)).hp?.current).toBe(200);
    expect((await s.view()).blast).toBeNull();
    const id = await s.missed(item);
    for (const targets of bad) expect(await said(s.land(id, targets === undefined ? null : targets)), JSON.stringify(targets)).toEqual([400, FIRE_ERRORS.BLAST_TARGETS]);
    for (const blast_id of [undefined, 'x', 7]) expect((await s.land(blast_id)).status).toBe(400);
  });

  it('takes everything back when it fails while it lands', async () => {
    const s = await scene();
    const other = await s.add('Bruiser');
    const item = s.armed();
    await expect(s.blast(item, at(s.npc, other), [5, 6, 6, 6, 1, 1, 1])).rejects.toThrow('rng exhausted');
    const id = await s.missed(item);
    await expect(s.place(id, at(s.npc, other), [6, 6, 6, 1, 1, 1])).rejects.toThrow('rng exhausted');
    expect(await s.row(s.npc)).toMatchObject({ hp: { current: 200 }, critical_injuries: [] });
    expect((await s.view()).blast?.id).toBe(id);
  });
});

describe('fire and tears (#773)', () => {
  const act = (s: { id: string }, who: string) => post(`/api/game/encounter/${s.id}/combatants/${who}/put-out`);

  it('sets everybody on fire whom it hurts through their armor, and each puts it out with an Action', async () => {
    const s = await scene();
    const tank = await s.add('Tank', { armor: { head: { current: 18, max: 18 }, body: { current: 18, max: 18 } } });
    const r = await s.blast(s.armed('Grenade Launcher', 'Hot'), at(s.npc, tank, s.player), [5, 4, 4, 4]);
    expect(r.targets.map((t) => t.ignited)).toEqual([3, undefined, 3]);
    expect([(await s.row(s.npc)).burning, (await s.row(tank)).burning, (await s.row(s.player)).burning, (await s.status()).on_fire]).toEqual([3, null, 3, true]);
    expect(await said(act(s, tank))).toEqual([409, GRAPPLE_ERRORS.NOT_BURNING]);
    ok(await act(s, s.npc));
    const view = ok(await act(s, s.player)).body.encounter as EncounterView;
    expect(view.combatants.map((c) => c.burning)).toEqual([null, null, null]);
    expect((await s.status()).on_fire).toBe(false);
    expect((await act(s, s.player)).status).toBe(409);
    expect((await act(s, '11111111-1111-4111-8111-111111111111')).status).toBe(404);
    expect((await act(s, 'x')).status).toBe(400);
  });

  it('one that missed still burns where the GM puts it', async () => {
    const s = await scene();
    const id = await s.missed(s.armed('Grenade Launcher', 'Hot'));
    expect((await s.place(id, at(s.npc), [4, 4, 4])).targets[0].ignited).toBe(3);
    expect((await s.row(s.npc)).burning).toBe(3);
  });

  it('a flashbang spares the sense that cyberware protects, and does nothing when both are', async () => {
    const hit = async (implants: [string, object][], values: number[]) => { const s = await scene({ implants }); return (await s.blast(s.armed('Grenade Launcher', 'Test Flashbang'), at(s.player), values)).targets[0].resist; };
    expect(await hit([], [5, 2])).toMatchObject({ passed: false, injuries: ['Sore Eye', 'Sore Ear'] });
    expect(await hit([['Shade', {}]], [5, 2])).toMatchObject({ passed: false, injuries: ['Sore Ear'] });
    expect(await hit([['Plug', {}]], [5, 2])).toMatchObject({ passed: false, injuries: ['Sore Eye'] });
    expect(await hit([['Shade', {}], ['Plug', {}]], [5])).toMatchObject({ immune: true });
  });

  it('somebody Unconscious puts out nothing, and goes on burning', async () => {
    const s = await scene();
    await s.blast(s.armed('Grenade Launcher', 'Hot'), at(s.npc), [5, 4, 4, 4]);
    ok(await post(`/api/game/encounter/${s.id}/combatants/${s.npc}/condition`, { unconscious: true }));
    expect((await act(s, s.npc)).status).toBe(409);
    expect((await s.row(s.npc)).burning).toBe(3);
  });

  it('tears need an eye of flesh: with two cybereyes there is nothing to resist', async () => {
    const eye = (side: string): [string, object] => ['Cybereye', { side }];
    const one = await scene({ implants: [eye('left')] });
    expect((await one.blast(one.armed('Grenade Launcher', 'Onion'), at(one.player), [5, 2])).targets[0].resist).toMatchObject({ total: 7, passed: false, injuries: ['Blurred Sight'] });
    const two = await scene({ implants: [eye('left'), eye('right')] });
    expect((await two.blast(two.armed('Grenade Launcher', 'Onion'), at(two.player), [5])).targets[0].resist).toMatchObject({ immune: true });
  });
});
