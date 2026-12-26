// #519: POST /api/game/attack takes the DV from the range table and counts one Attack Action per combatant and Round
// (Core Rulebook PDF p.127, p.170-177). Through the real app and SQLite; invented [EXAMPLE] data only.
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, combatService, encounterService, gameDataService, inventoryService, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYNTHETIC_CORE, SYN_RANGE_TABLE, atDv, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { DISTANCE_ERROR } from '../../shared/data/attackBonus.js';
import { ATTACK_ERRORS } from '../../shared/combat/attackAction.js';
import { ENCOUNTER_ERRORS, WEAPON_ERRORS } from '../../shared/combat/combatants.js';
import { RANGE_ERRORS } from '../../shared/combat/rangeTable.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import type { CombatResult, EncounterView } from '../../shared/types/combat.js';

const gun = (name: string, more: object = {}) => ({
  name, type: 'ranged', damage: '2d6', rof: 2, magazine: 8, cost: 50, skill: 'Handgun', availability: 'costly', quality: 'average', description: '[EXAMPLE] invented.', ...more,
});
const WEAPONS = [
  gun('Quick Pistol'), gun('Second Pistol'), gun('Junk Pistol', { quality: 'poor' }), gun('Fine Pistol', { quality: 'excellent' }),
  gun('Slow Rifle', { rof: 1, skill: 'Shoulder Arms' }), gun('Whatsit'), gun('Glow Thing', { counterpart: 'Quick Pistol' }),
  { name: 'Practice Baton', type: 'melee', damage: '1d6', rof: 2, cost: 50, skill: 'Melee Weapon', availability: 'costly', description: '[EXAMPLE] invented.', melee_class: 'light' },
  { name: 'Practice Maul', type: 'melee', damage: '4d6', rof: 1, cost: 50, skill: 'Melee Weapon', availability: 'costly', description: '[EXAMPLE] invented.', melee_class: 'very_heavy' },
];
const seed = (over: object = {}) => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), { weapons: WEAPONS, ...over } as never);
  gameDataService.reloadGameData();
};
beforeAll(() => { seed(); });

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };

async function scene(stats: object = {}, npcStats: object = { REF: 8, DEX: 6 }) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Shots', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5, ...stats },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [], death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const own = (name: string) => {
    const row = inventoryService.checkout(c, [{ itemKey: `weapons:${name.toLowerCase()}`, quantity: 1 }], 'street').items[0].id;
    inventoryService.setEquipped(c, row, true);
    return row;
  };
  ok(await post('/api/game/encounter', { campaign_id: id }), 201);
  ok(await post(`/api/game/encounter/${id}/combatants`, { name: '[EXAMPLE] Ganger', stats: npcStats, hp_max: 200, skills: { Handgun: 4 } }), 201);
  const view = async () => ok(await request(app).get(`/api/game/encounter/${id}`)).body.encounter as EncounterView;
  const e = await view();
  const [player, npc] = ['player', 'npc'].map((k) => e.combatants.find((x) => x.kind === k)!.id);
  const base = { campaign_id: id, encounter_id: e.id, attacker_id: player, target_id: npc };
  const shot = (row: string, more: object = {}) => post('/api/game/attack', { ...base, attack_kind: 'ranged', weapon_inventory_id: row, distance: atDv(13), ...more });
  const hit = (row: string, more: object = {}) => post('/api/game/attack', { ...base, attack_kind: 'melee', in_reach: true, weapon_inventory_id: row, ...more });
  const theirs = (more: object = {}) => post('/api/game/attack', {
    ...base, attacker_id: npc, target_id: player, attack_kind: 'ranged', weapon_name: 'Quick Pistol', distance: atDv(13), ...more,
  });
  const next = async () => {
    const now = await view();
    return ok(await post(`/api/game/encounter/${id}/next-turn`, { expected_active_id: now.active_combatant_id, expected_version: now.turn_version })).body.encounter as EncounterView;
  };
  /** Initiative is rolled and it is Round 1. */
  const count = async () => { ok(await post(`/api/game/encounter/${id}/initiative`)); };
  const round = async () => { await next(); await next(); };
  const row = async (which: string) => (await view()).combatants.find((x) => x.id === which)!;
  return { id, c, own, e, player, npc, base, shot, hit, theirs, view, count, round, row };
}
const seq = (...dice: number[]) => () => { const d = dice.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; };

describe('the DV comes from the range table', () => {
  it('by the type of the weapon and the distance, said in the result', async () => {
    const s = await scene();
    const pistol = s.own('Quick Pistol');
    for (const dv of [5, 13, 29]) {
      const r = ok(await s.shot(pistol, { distance: atDv(dv) })).body as CombatResult;
      expect(r).toMatchObject({ attack: { dv }, defense: { mode: 'dv', dv }, range: { weapon: 'Pistol', from: atDv(dv) - 3, to: atDv(dv) + 6, dv } });
    }
    expect((ok(await s.shot(s.own('Glow Thing'))).body as CombatResult).range).toMatchObject({ weapon: 'Pistol' }); // by its counterpart
  });

  it('refuses a DV from the client, a missing or bad distance, and a target out of range', async () => {
    const s = await scene();
    const pistol = s.own('Quick Pistol');
    expect(await said(s.shot(pistol, { dv: 1 }))).toEqual([400, RANGE_ERRORS.DV_FROM_TABLE]);
    expect(await said(s.shot(pistol, { distance: undefined }))).toEqual([400, RANGE_ERRORS.DISTANCE_REQUIRED]);
    for (const distance of [-1, 1.5, '13', 10_001, null]) expect(await said(s.shot(pistol, { distance }))).toEqual([400, DISTANCE_ERROR]);
    for (const distance of [175, 10_000]) expect(await said(s.shot(pistol, { distance }))).toEqual([409, RANGE_ERRORS.OUT_OF_RANGE]);
  });

  it('a weapon the table does not list needs a type; one it lists keeps its own', async () => {
    const s = await scene();
    const odd = s.own('Whatsit');
    expect(await said(s.shot(odd))).toEqual([409, RANGE_ERRORS.TYPE_UNKNOWN]);
    for (const weapon_type of ['Catapult', '', 7, 'x'.repeat(201)]) expect(await said(s.shot(odd, { weapon_type }))).toEqual([400, RANGE_ERRORS.TYPE_INVALID]);
    expect((ok(await s.shot(odd, { weapon_type: 'rifle' })).body as CombatResult).range).toMatchObject({ weapon: 'Rifle' });
    expect(await said(s.shot(s.own('Quick Pistol'), { weapon_type: 'Rifle' }))).toEqual([400, WEAPON_ERRORS.MISMATCH]);
  });

  it('without the table a shot is refused, a blow is not', async () => {
    const s = await scene();
    const [pistol, baton] = [s.own('Quick Pistol'), s.own('Practice Baton')];
    seed({ 'range-table': SYN_RANGE_TABLE.filter((r) => r.mode === 'autofire') });
    try {
      expect(await said(s.shot(pistol))).toEqual([409, RANGE_ERRORS.NO_TABLE]);
      ok(await s.hit(baton));
    } finally {
      seed();
    }
  });

  it('a catalog weapon by name: its dice, skill and type for an NPC; never next to a row, never unknown', async () => {
    const s = await scene();
    const r = ok(await s.theirs()).body as CombatResult;
    expect(r).toMatchObject({ attack: { stat: 8, skill: 4 }, range: { weapon: 'Pistol' } });
    expect(await said(s.theirs({ weapon_damage: '9d6' }))).toEqual([400, WEAPON_ERRORS.MISMATCH]);
    expect(await said(s.theirs({ weapon_name: 'Nothing Such' }))).toEqual([400, WEAPON_ERRORS.NAME]);
    expect(await said(s.shot(s.own('Quick Pistol'), { weapon_name: 'Quick Pistol' }))).toEqual([400, WEAPON_ERRORS.NAME_AND_ROW]);
  });
});

describe('dodging', () => {
  const shoot = async (s: Awaited<ReturnType<typeof scene>>, dodge: boolean, ...dice: number[]) => combatService.resolveAttack(s.id, {
    encounterId: s.e.id, attackerId: s.player, targetId: s.npc, attackKind: 'ranged', weaponInventoryId: s.own('Quick Pistol'), distance: atDv(5), location: 'body', dodge, modifiers: [],
  }, seq(...dice));

  it('the dodge is rolled first and its total is the DV; a tie goes to the defender, and there is no upper limit', async () => {
    const s = await scene();
    // dodge 6 + 8, shot 8 + 6: a tie; the DV 5 of the table no longer counts
    expect(await shoot(s, true, 8, 6)).toMatchObject({ defense: { mode: 'dodge', total: 14, d10Roll: 8 }, attack: { dv: 14, rollResult: 14, hit: false } });
    expect(await shoot(s, true, 8, 7, 1, 1)).toMatchObject({ attack: { rollResult: 15, hit: true } });
    expect(await shoot(s, true, 7, 7, 1, 1)).toMatchObject({ attack: { hit: true } }); // a third one, as often as it is shot at
    expect(await shoot(s, false, 6, 1, 1)).toMatchObject({ defense: { mode: 'dv', dv: 5 }, attack: { rollResult: 14, hit: true } });
  });

  it('one who cannot dodge is refused before a die', async () => {
    const s = await scene({}, { REF: 7, DEX: 6 });
    await expect(shoot(s, true)).rejects.toThrow(ENCOUNTER_ERRORS.DEFENDER_CANNOT_DODGE);
  });
});

describe('one Attack Action per Round (Core PDF p.127, p.170-171)', () => {
  it('two shots at ROF 2, with one weapon or two; the third is refused until the next Round', async () => {
    const s = await scene();
    const [a, b] = [s.own('Quick Pistol'), s.own('Second Pistol')];
    await s.count();
    ok(await s.shot(a));
    expect((await s.row(s.player)).turn_action).toEqual({ round: 1, attacks: 1, more: true });
    ok(await s.shot(b, { distance: atDv(29) })); // a miss counts like a hit
    const hp = (await s.row(s.npc)).hp.current;
    expect(await said(s.shot(a))).toEqual([409, NETRUN_ERRORS.MEAT_USED]);
    expect((await s.row(s.npc)).hp.current).toBe(hp);
    await s.round();
    ok(await s.shot(a));
    expect((await s.row(s.player)).turn_action).toMatchObject({ round: 2, attacks: 1 });
  });

  it('ROF 1 is one attack, also as the second one; a Very Heavy Melee Weapon too, other melee weapons twice', async () => {
    const s = await scene();
    const [pistol, rifle, baton, maul] = ['Quick Pistol', 'Slow Rifle', 'Practice Baton', 'Practice Maul'].map(s.own);
    await s.count();
    ok(await s.shot(rifle));
    expect(await said(s.shot(pistol))).toEqual([409, NETRUN_ERRORS.MEAT_USED]);
    await s.round();
    ok(await s.shot(pistol));
    expect(await said(s.shot(rifle))).toEqual([409, ATTACK_ERRORS.ROF_ONE]);
    expect(await said(s.hit(maul))).toEqual([409, ATTACK_ERRORS.ROF_ONE]);
    ok(await s.hit(baton)); // a refused one cost nothing
    await s.round();
    ok(await s.hit(maul));
    expect(await said(s.hit(baton))).toEqual([409, NETRUN_ERRORS.MEAT_USED]);
  });

  it('an Aimed Shot is the whole Action', async () => {
    const s = await scene();
    const pistol = s.own('Quick Pistol');
    await s.count();
    ok(await s.shot(pistol));
    expect(await said(s.shot(pistol, { location: 'head' }))).toEqual([409, ATTACK_ERRORS.AIMED]);
    ok(await s.shot(pistol));
    await s.round();
    ok(await s.shot(pistol, { location: 'head' }));
    expect(await said(s.shot(pistol))).toEqual([409, NETRUN_ERRORS.MEAT_USED]);
  });

  it('an NPC is counted the same way, also against another NPC, and by itself', async () => {
    const s = await scene();
    const pistol = s.own('Quick Pistol');
    const other = ok(await post(`/api/game/encounter/${s.id}/combatants`, { name: '[EXAMPLE] Other', stats: { REF: 6, DEX: 6 }, hp_max: 200 }), 201).body.combatant.id as string;
    await s.count();
    ok(await s.shot(pistol));
    ok(await s.theirs());
    ok(await s.theirs({ target_id: other }));
    for (const target_id of [s.player, other]) expect(await said(s.theirs({ target_id }))).toEqual([409, ATTACK_ERRORS.USED]);
    expect((await s.row(s.player)).turn_action).toMatchObject({ attacks: 1, more: true });
    // typed-in dice say no Rate of Fire: one attack
    ok(await s.theirs({ attacker_id: other, target_id: s.npc, weapon_name: undefined, weapon_type: 'Pistol', weapon_skill: 'Handgun', weapon_damage: '2d6' }));
    expect(await said(s.theirs({ attacker_id: other, target_id: s.npc }))).toEqual([409, ATTACK_ERRORS.USED]);
  });

  it('a refused attack costs nothing, against either kind of target', async () => {
    const s = await scene();
    const pistol = s.own('Quick Pistol');
    await s.count();
    expect(await said(s.shot(pistol, { distance: 175, luck_spent: 1 }))).toEqual([409, RANGE_ERRORS.OUT_OF_RANGE]);
    expect(await said(s.theirs({ dodge: true, target_id: s.npc, attacker_id: s.npc }))).toEqual([400, expect.any(String)]);
    expect(await said(s.theirs({ distance: 175 }))).toEqual([409, RANGE_ERRORS.OUT_OF_RANGE]);
    expect([(await s.row(s.player)).turn_action, (await s.row(s.npc)).turn_action]).toEqual([null, null]);
    ok(await s.shot(pistol));
    ok(await s.shot(pistol));
    ok(await s.theirs());
  });

  it('a refusal after the count gives the NPC their attack back: the character cannot dodge', async () => {
    const s = await scene({ REF: 7 });
    await s.count();
    expect(await said(s.theirs({ dodge: true }))).toEqual([409, ENCOUNTER_ERRORS.DEFENDER_CANNOT_DODGE]);
    expect((await s.row(s.npc)).turn_action).toBeNull();
    ok(await s.theirs());
  });

  it('nothing is counted before Initiative is rolled', async () => {
    const s = await scene();
    const pistol = s.own('Quick Pistol');
    for (let i = 0; i < 4; i++) { ok(await s.shot(pistol)); ok(await s.theirs()); }
    expect((await s.row(s.player)).turn_action).toBeNull();
  });

  it('two shots sent at once are two shots, and a third is not', async () => {
    const s = await scene();
    const pistol = s.own('Quick Pistol');
    await s.count();
    expect((await Promise.all([1, 2, 3].map(() => s.shot(pistol)))).map((r) => r.status).sort()).toEqual([200, 200, 409]);
  });

  it('any other Action of the character is the Action too, and shows in the tracker', async () => {
    const s = await scene();
    const [pistol, junk] = [s.own('Quick Pistol'), s.own('Junk Pistol')];
    await s.count();
    inventoryService.markJammed(s.c, inventoryService.getInventory(s.c).find((r) => r.id === junk)!);
    ok(await post('/api/game/clear-jam', { campaign_id: s.id, inventory_id: junk }));
    expect((await s.row(s.player)).turn_action).toEqual({ round: 1, attacks: 0, more: false });
    expect(await said(s.shot(pistol))).toEqual([409, NETRUN_ERRORS.MEAT_USED]);
    await s.round();
    ok(await s.shot(pistol));
    await expect(netrunningService.meatAction(s.id, () => 1)).rejects.toThrow(NETRUN_ERRORS.MEAT_USED); // an open second attack is no other Action
    ok(await s.shot(pistol));
  });

  it('clearing an NPC\'s jam is their Action; without a jam it is none', async () => {
    const s = await scene();
    await s.count();
    const clear = () => post(`/api/game/encounter/${s.id}/combatants/${s.npc}/clear-jam`, { attack_kind: 'ranged' });
    expect(ok(await clear()).body.was_jammed).toBe(false);
    ok(await request(app).patch(`/api/game/encounter/${s.id}/combatants/${s.npc}`).send({ weapon_quality: { ranged: 'poor' } }));
    encounterService.markNpcJammed(s.id, s.e.id, s.npc, 'ranged');
    expect(ok(await clear()).body.was_jammed).toBe(true);
    expect(await said(s.theirs())).toEqual([409, ATTACK_ERRORS.USED]);
    await s.round();
    ok(await s.theirs());
    encounterService.markNpcJammed(s.id, s.e.id, s.npc, 'ranged');
    expect(await said(clear())).toEqual([409, ATTACK_ERRORS.USED]);
  });

  it('another character starts with an unused Action', async () => {
    const s = await scene();
    const pistol = s.own('Quick Pistol');
    await s.count();
    ok(await s.shot(pistol));
    await campaignManager.unassignCharacter(s.id);
    expect(encounterService.getActive(s.id)!.combatants.find((x) => x.kind === 'player')!.turn_action).toBeNull();
  });

  it('quality still reaches the roll', async () => {
    const s = await scene();
    expect((ok(await s.shot(s.own('Fine Pistol'))).body as CombatResult).attack.applied_modifiers).toEqual([{ source: 'quality', label: 'Excellent Quality', value: 1 }]);
  });
});
