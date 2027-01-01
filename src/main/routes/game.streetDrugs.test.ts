// #611: street drugs through the real app and SQLite (Core Rulebook PDF p.228, p.353, p.358). Invented [EXAMPLE] drugs; the wording is the one the app reads.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, characterManager, combatService, db, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { readJson, updateJson } from '../utils/json.js';
import { atDv, SYNTHETIC_CORE, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { CLOSE_ERRORS } from '../../shared/combat/closeCombat.js';
import { RESIST_SKILL } from '../../shared/combat/doses.js';
import { DYING_ERRORS } from '../../shared/combat/dying.js';
import { STASIS_ERRORS } from '../../shared/combat/stasis.js';
import { GRAPPLE_ERRORS } from '../../shared/combat/grapple.js';
import { DRUG_ERRORS } from '../../shared/rules/streetDrugs.js';
import type { AttackRequest } from '../services/combat/CombatService.js';
import type { CombatResult, CombatStatus, EncounterView } from '../../shared/types/combat.js';
import type { WorldState } from '../../shared/types/session.js';

const drug = (name: string, hours: number, dv: number) => ({
  name, category: 'Street Drugs', cost: 20, availability: 'everyday',
  description: `Primary Effect: Lasts ${hours} Hours\n\n- [EXAMPLE] User hums. \n\nSecondary Effect (DV${dv}):\n\n- [EXAMPLE] User is addicted.`,
});
const AIRHYPO = { name: 'Puffer', category: 'Tools', cost: 50, availability: 'premium', description: '[EXAMPLE] As an Action, gives a single dose of a desired drug to a willing target. A User can also try to use it as a Melee Weapon Attack on an unwilling target, for no damage but the dose.' };
const FIZZ = '[EXAMPLE] Fizz';
const ZAP = '[EXAMPLE] Zap';
const ODD = '[EXAMPLE] Hum <New>';
const gear = [...SYNTHETIC_CORE.gear, AIRHYPO, drug(ODD, 4, 13), drug(FIZZ, 4, 13), drug(ZAP, 24, 15), { ...drug('[EXAMPLE] Smudge', 4, 13), description: '[EXAMPLE] The page is torn. Primary Effect: Lasts 4 Hours' }];
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), { gear, skills: [...SYNTHETIC_CORE.skills.filter((k: { name: string }) => k.name !== RESIST_SKILL), { name: RESIST_SKILL, stat: 'WILL', category: 'body', description: '[EXAMPLE]' }] } as never);
  gameDataService.reloadGameData();
});
/** What every die shows that a test does not name. */
let face = 5;
beforeEach(() => { face = 5; vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(((a: Uint32Array) => a.fill(face - 1)) as never); });
afterEach(() => { vi.restoreAllMocks(); });

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const no = async (res: PromiseLike<{ status: number; body: { error?: string } }>, text: string, status = 409) => { const r = await res; expect([r.status, r.body.error]).toEqual([status, text]); };
const file = (id: string) => path.join(getDataDir(), 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids

/** V: WILL 5, no level in the Skill: a d10 of 5 makes 10. DEX 6 and Melee Weapon 4. The guard: DEX 3, 20 HP. */
async function scene({ more = {}, puffer = true }: { more?: object; puffer?: boolean } = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Drugs', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [{ name: 'Melee Weapon', stat: 'DEX', level: 4 }, { name: 'Brawling', stat: 'DEX', level: 4 }], death_save: 6, critical_injuries: [], ...more,
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 9000, 'test funds');
  const buy = (name: string, quantity = 1, category = 'gear') => inventoryService.checkout(c, [{ itemKey: `${category}:${name.toLowerCase()}`, quantity }], 'street').items[0].id;
  const hypo = puffer ? buy('Puffer') : '';
  const count = (item: string) => inventoryService.getInventory(c).find((r) => r.id === item)?.quantity ?? 0;
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const world = () => readJson<WorldState>(file(id), {} as WorldState, getDataDir());
  const change = (over: object) => updateJson<WorldState>(file(id), (s) => ({ ...s, character: { ...s.character!, ...over } as never }), {} as WorldState, getDataDir());
  const take = (body: object) => post('/api/game/street-drug', { campaign_id: id, ...body });
  const end = (body: object) => post('/api/game/street-drug/end', { campaign_id: id, ...body });
  const pass = async (hours: number) => ok(await post('/api/game/pass-time', { campaign_id: id, hours })).body as { living: { kind: string; date: string; name?: string }[] };
  const stored = async () => (await characterManager.get(c))!.data as unknown as { addictions?: string[]; addiction_recovery?: unknown };
  const on = async () => (await status()).street_drugs.map((d) => [d.name, d.hours_left]);
  return { id, c, hypo, buy, count, status, world, change, take, end, pass, stored, on };
}
type Scene = Awaited<ReturnType<typeof scene>>;

async function fight(s: Scene, npc: object = {}) {
  ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
  const at = `/api/game/encounter/${s.id}`;
  const add = async (name: string, more: object = {}) => ok(await post(`${at}/combatants`, { name: `[EXAMPLE] ${name}`, stats: { REF: 6, DEX: 3, BODY: 6, WILL: 4 }, skills: {}, hp_max: 20, ...more }), 201).body.combatant.id as string;
  const guard = await add('Guard', npc);
  const view = async () => ok(await request(app).get(at)).body.encounter as EncounterView;
  const e = await view();
  const player = e.combatants.find((x) => x.kind === 'player')!.id;
  const row = async (id = guard) => (await view()).combatants.find((x) => x.id === id)!;
  const attack = (more: object = {}) => post('/api/game/attack', { campaign_id: s.id, encounter_id: e.id, attacker_id: player, target_id: guard, attack_kind: 'melee', in_reach: true, weapon_inventory_id: s.hypo, ...more });
  return { at, e, guard, player, view, row, attack, add };
}

describe('a dose somebody wants', () => {
  it('uses it up, lasts its hours, and another dose of the same drug makes it last longer', async () => {
    const s = await scene();
    const [fizz, zap] = [s.buy(FIZZ, 3), s.buy(ZAP)];
    expect(await s.status()).toMatchObject({ airhypo: { inventory_id: s.hypo }, drug_doses: [{ inventory_id: fizz, name: FIZZ, quantity: 3, hours: 4, dv: 13 }, { inventory_id: zap, name: ZAP, quantity: 1, hours: 24, dv: 15 }], street_drugs: [] });
    expect(ok(await s.take({ item_id: fizz })).body.dosed).toEqual({ name: '[EXAMPLE] V', drug: FIZZ, hours_left: 4 });
    await s.pass(1);
    ok(await s.take({ item_id: fizz }));
    ok(await s.take({ item_id: zap }));
    expect([await s.on(), s.count(fizz), s.count(zap)]).toEqual([[[FIZZ, 7], [ZAP, 24]], 1, 0]);
    expect((await s.world()).doses_done!.at(-1)!.text).toBe(`[EXAMPLE] V is on ${ZAP} now: the Primary Effect lasts 24 hours.`);
  });

  it('says when each one ends, in game time, also after the date was corrected', async () => {
    const s = await scene();
    ok(await s.take({ item_id: s.buy(FIZZ) }));
    const ends = async () => [(await s.status()).street_drugs[0].ends, (ok(await request(app).get(`/api/game/character/${s.id}`)).body.street_drugs as { ends: string }[])[0].ends];
    const [a, b] = await ends();
    expect(a).toBe(b);
    ok(await request(app).put('/api/game/date').send({ campaign_id: s.id, date: '2046-03-31' }));
    expect(await ends()).toEqual(['2046-03-31T12', '2046-03-31T12']);
  });

  it('takes the Action in a fight, and a refusal takes neither Action nor dose', async () => {
    const s = await scene();
    const fizz = s.buy(FIZZ, 3);
    const f = await fight(s);
    ok(await post(`${f.at}/initiative`));
    while ((await f.view()).active_combatant_id !== f.player) { const v = await f.view(); ok(await post(`${f.at}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })); }
    ok(await post(`${f.at}/combatants/${f.guard}/condition`, { machine: true }));
    await no(s.take({ item_id: fizz, patient_id: f.guard }), DRUG_ERRORS.MACHINE);
    ok(await post(`${f.at}/combatants/${f.guard}/condition`, { machine: false, asleep: true }));
    const r = ok(await s.take({ item_id: fizz, patient_id: f.guard })).body;
    expect(r.dosed).toEqual({ name: '[EXAMPLE] Guard', drug: FIZZ });
    const row = (r.encounter as EncounterView).combatants.find((x) => x.id === f.guard)!;
    expect(row).toMatchObject({ street_drugs: [{ name: FIZZ }], unconscious: false }); // the touch woke them
    expect((await s.take({ item_id: fizz })).status).toBe(409); // the Action is used
    expect([await s.on(), s.count(fizz)]).toEqual([[], 2]);
  });

  it('is undone with the Turn', async () => {
    const s = await scene();
    const fizz = s.buy(FIZZ, 2);
    const f = await fight(s, { stats: { REF: 1, DEX: 3, BODY: 6 } });
    ok(await post(`${f.at}/initiative`));
    expect((await f.view()).active_combatant_id).toBe(f.player);
    ok(await s.take({ item_id: fizz }));
    expect([(await f.row(f.player)).street_drugs.length, s.count(fizz)]).toEqual([1, 1]);
    const v = await f.view();
    ok(await post(`${f.at}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
    expect([await s.on(), s.count(fizz)]).toEqual([[], 2]);
  });

  it('needs an Airhypo that works, a hand for it and a text that says how long it lasts', async () => {
    const s = await scene({ puffer: false });
    const [fizz, smudge] = [s.buy(FIZZ), s.buy('[EXAMPLE] Smudge')];
    expect((await s.status()).airhypo).toBeNull();
    await no(s.take({ item_id: fizz }), DRUG_ERRORS.NO_AIRHYPO);
    const hypo = s.buy('Puffer');
    await no(s.take({ item_id: smudge }), DRUG_ERRORS.UNREADABLE);
    await no(s.take({ item_id: hypo }), DRUG_ERRORS.UNREADABLE);
    ok(await post(`/api/inventory/${s.c}/cyberware/${hypo}/shorted`, { on: true }));
    expect((await s.status()).airhypo).toEqual({ inventory_id: hypo, problem: DRUG_ERRORS.AIRHYPO_OUT });
    await no(s.take({ item_id: fizz }), DRUG_ERRORS.AIRHYPO_OUT);
    ok(await post(`/api/inventory/${s.c}/cyberware/${hypo}/shorted`, { on: false }));
    await s.change({ critical_injuries: (['left', 'right'] as const).map((side) => ({ name: 'Dismembered Arm', side, body_part: 'body', effect: '[EXAMPLE]', death_save_penalty: 0, treated: false })) });
    await no(s.take({ item_id: fizz }), CLOSE_ERRORS.HANDS);
    expect([s.count(fizz), await s.on()]).toEqual([1, []]);
  });

  it('bad requests, somebody else\'s item, a patient without a fight, the dead, in stasis, too many', async () => {
    const [s, other] = [await scene(), await scene()];
    const fizz = s.buy(FIZZ, 2);
    for (const body of [{}, { item_id: 'x' }, { item_id: fizz, name: FIZZ }, { item_id: fizz, luck: 1 }, { name: '' }]) await no(s.take(body), DRUG_ERRORS.INVALID, 400);
    expect((await s.take({ item_id: other.buy(FIZZ) })).status).toBe(404);
    expect((await s.take({ item_id: fizz, patient_id: fizz })).status).toBe(404);
    await s.change({ street_drugs: [{ name: FIZZ, hours_left: 8758 }] });
    await no(s.take({ item_id: fizz }), DRUG_ERRORS.TOO_LONG);
    await s.change({ street_drugs: Array.from({ length: 10 }, (_, i) => ({ name: `[EXAMPLE] ${i}`, hours_left: 9 })) });
    await no(s.take({ item_id: fizz }), DRUG_ERRORS.FULL);
    await s.change({ street_drugs: undefined, stasis: { kind: 'tank', name: '[EXAMPLE] Tub', hp: 10, max: 10 } });
    await no(s.take({ name: FIZZ }), STASIS_ERRORS.INSIDE);
    await s.change({ stasis: undefined, dead: { at: 'x', cause: 'fall' } });
    await no(s.take({ name: FIZZ }), DYING_ERRORS.DEAD);
    expect(s.count(fizz)).toBe(2);
    expect(await s.world()).not.toHaveProperty('doses_done');
  });
});

it('somebody else gives the character a drug of the catalog, without an item or an Action, and the table takes it back', async () => {
  const s = await scene({ puffer: false });
  const f = await fight(s);
  await no(s.take({ name: '[EXAMPLE] Nothing' }), DRUG_ERRORS.UNKNOWN);
  expect(ok(await s.take({ name: '[example] fizz' })).body.dosed).toEqual({ name: '[EXAMPLE] V', drug: FIZZ, hours_left: 4 });
  expect((await f.row(f.player)).street_drugs).toMatchObject([{ name: FIZZ, hours_left: 4 }]);
  await no(s.end({ name: ZAP }), DRUG_ERRORS.NOT_ON);
  await no(s.end({ name: FIZZ, combatant_id: f.guard }), DRUG_ERRORS.NOT_ON);
  await no(s.end({ name: FIZZ, more: 1 }), DRUG_ERRORS.INVALID, 400);
  expect(ok(await s.end({ name: FIZZ })).body.ended).toEqual({ name: '[EXAMPLE] V', drug: FIZZ });
  expect((await s.world()).character).not.toHaveProperty('street_drugs');
});

describe('a dose forced on somebody', () => {
  it('a hit gives it and deals no damage; a miss keeps it', async () => {
    const s = await scene();
    const fizz = s.buy(FIZZ, 3);
    const f = await fight(s);
    const hit = ok(await f.attack({ drug_inventory_id: fizz })).body as CombatResult;
    expect(hit).toMatchObject({ attack: { hit: true }, dosed: { name: '[EXAMPLE] Guard', drug: FIZZ }, hp_after: 20 });
    expect(hit).not.toHaveProperty('gm_effect');
    expect(hit).not.toHaveProperty('damage');
    expect([(await f.row()).street_drugs, s.count(fizz)]).toEqual([[{ name: FIZZ, hours_left: 4 }], 2]);
    expect((await s.world()).doses_done!.at(-1)!.text).toBe(`[EXAMPLE] Guard is on ${FIZZ} now.`);
    ok(await request(app).patch(`${f.at}/combatants/${f.guard}`).send({ stats: { REF: 6, DEX: 15, BODY: 6 } }));
    const miss = ok(await f.attack({ drug_inventory_id: fizz })).body as CombatResult;
    expect([miss.attack!.hit, miss.dosed, s.count(fizz)]).toEqual([false, undefined, 2]);
    ok(await s.end({ name: FIZZ, combatant_id: f.guard }));
    expect((await f.row()).street_drugs).toEqual([]);
  });

  it('an Airhypo and its dose belong together, in one Melee Attack that is not aimed', async () => {
    const s = await scene();
    const [fizz, pole] = [s.buy(FIZZ), s.buy('practice baton', 1, 'weapons')];
    inventoryService.setEquipped(s.c, pole, true);
    const f = await fight(s);
    await no(f.attack(), DRUG_ERRORS.NO_DOSE, 400);
    for (const more of [
      { weapon_inventory_id: pole }, { weapon_inventory_id: undefined, weapon_damage: '1d6' }, { location: 'head' }, { weapon_damage: '1d6' },
      { attack_kind: 'thrown', distance: 5, in_reach: undefined }, { attack_kind: 'ranged', distance: atDv(13), in_reach: undefined, weapon_skill: undefined },
    ]) await no(f.attack({ drug_inventory_id: fizz, ...more }), DRUG_ERRORS.AIRHYPO_ONLY, 400);
    await no(f.attack({ drug_inventory_id: 'x' }), 'Invalid drug_inventory_id format', 400);
    await no(f.attack({ drug_inventory_id: fizz, in_reach: false }), CLOSE_ERRORS.OUT_OF_REACH);
    expect((await f.attack({ drug_inventory_id: fizz, attacker_id: f.guard, target_id: f.player })).status).toBe(400);
    expect((await post('/api/game/area-attack', { campaign_id: s.id, encounter_id: f.e.id, attacker_id: f.player, mode: 'blast', attack_kind: 'thrown', distance: 5, weapon_inventory_id: s.hypo, targets: [{ id: f.guard }] })).status).toBe(400);
    expect([s.count(fizz), (await f.row()).street_drugs]).toEqual([1, []]);
  });

  it('who cannot get it is refused before the Action, the Luck and the dose', async () => {
    const s = await scene();
    const fizz = s.buy(FIZZ);
    const f = await fight(s);
    const luck = async () => (await characterManager.get(s.c))!.data.current_luck;
    const before = await luck();
    const set = (sql: string) => db.getDatabase().prepare(`UPDATE encounter_combatants SET ${sql} WHERE id = ?`).run(f.guard);
    const tries = (text: string) => no(f.attack({ drug_inventory_id: fizz, luck_spent: 1 }), text);
    set(`conditions = '{"machine":true}'`); await tries(DRUG_ERRORS.MACHINE);
    set(`conditions = '{"stasis":{"kind":"tank","name":"[EXAMPLE] Tub","hp":10,"max":10}}'`); await tries(STASIS_ERRORS.INSIDE);
    set(`conditions = '${JSON.stringify({ street_drugs: Array.from({ length: 10 }, (_, i) => ({ name: `d${i}`, hours_left: 1 })) })}'`); await tries(DRUG_ERRORS.FULL);
    set(`conditions = NULL, defense_spot = ''`); await tries(DRUG_ERRORS.DEFENSE);
    expect([s.count(fizz), await luck(), (await f.row(f.player)).turn_action]).toEqual([1, before, null]);
  });

  it('a shield takes it and the dose is gone; a person held in the way stops no Melee Attack', async () => {
    const s = await scene();
    const fizz = s.buy(FIZZ, 3);
    const f = await fight(s, { shield: { current: 10, max: 10 } });
    ok(await post(`${f.at}/combatants/${f.guard}/shield`, { in_hand: true }));
    const r = ok(await f.attack({ drug_inventory_id: fizz, interpose: true })).body as CombatResult;
    expect(r).toMatchObject({ dose_wasted: FIZZ, shield: { hp_after: 10 } });
    expect([r.dosed, (await f.row()).street_drugs, s.count(fizz)]).toEqual([undefined, [], 2]);
    ok(await post(`${f.at}/combatants/${f.guard}/shield`, { in_hand: false }));
    const thug = await f.add('Thug');
    const dice = [9, 2];
    await combatService.grab(s.id, { attackerId: f.guard, targetId: thug, goal: 'hold', modifiers: [] }, () => dice.shift()!);
    await combatService.grappleAct(s.id, f.guard, 'human_shield');
    await no(f.attack({ drug_inventory_id: fizz, interpose: true }), GRAPPLE_ERRORS.MELEE);
    expect((ok(await f.attack({ drug_inventory_id: fizz })).body as CombatResult).dosed!.name).toBe('[EXAMPLE] Guard');
    expect([(await f.row(thug)).street_drugs.length, s.count(fizz)]).toEqual([0, 1]);
  });

  it('a dose that went while the attack waited is no attack', async () => {
    const s = await scene();
    const fizz = s.buy(FIZZ);
    const f = await fight(s);
    combatService.beforeUnit = () => { inventoryService.useDose(s.c, fizz); };
    try {
      await expect(combatService.resolveAttack(s.id, { encounterId: f.e.id, attackerId: f.player, targetId: f.guard, attackKind: 'melee', location: 'body', dodge: false, weaponInventoryId: s.hypo, drugId: fizz } as AttackRequest)).rejects.toThrow('Inventory item');
    } finally { combatService.beforeUnit = undefined; }
    expect((await f.row()).street_drugs).toEqual([]);
  });
});

describe('when it is over', () => {
  it('the character resists, or is addicted until therapy', async () => {
    const s = await scene();
    const fizz = s.buy(FIZZ, 4);
    face = 9; // 5 + 9 beats 13
    ok(await s.take({ item_id: fizz }));
    expect((await s.pass(3)).living).toEqual([]);
    expect((await s.pass(1)).living).toMatchObject([{ kind: 'drug', name: `${FIZZ} wears off. Secondary Effect: WILL + Resist Torture/Drugs 14 vs DV 13, resisted.` }]);
    expect([await s.on(), (await s.stored()).addictions]).toEqual([[], undefined]);
    face = 8; // a tie is no success
    ok(await s.take({ item_id: fizz }));
    expect((await s.pass(8)).living[0].name).toContain(`failed. Addicted to ${FIZZ} until therapy.`);
    expect([(await s.stored()).addictions, (await s.world()).character!.addictions]).toEqual([[FIZZ], [FIZZ]]);
    ok(await s.take({ item_id: fizz }));
    expect((await s.pass(4)).living[0].name).toContain('Still addicted');
    expect((await s.stored()).addictions).toEqual([FIZZ]);
  });

  it('#614: the check is found also for a name that is stored without its signs', async () => {
    const s = await scene();
    face = 9;
    ok(await s.take({ name: ODD }));
    expect((await s.on()).map(([name]) => name)).toEqual(['[EXAMPLE] Hum New']);
    expect((await s.pass(4)).living[0].name).toContain('14 vs DV 13, resisted');
  });

  it('several in one rest: each at its own hour, with the date on which it ended', async () => {
    const s = await scene();
    face = 1;
    ok(await s.take({ item_id: s.buy(ZAP, 2) }));
    await s.change({ street_drugs: [{ name: ZAP, hours_left: 48 }, { name: FIZZ, hours_left: 4 }] });
    const { living } = await s.pass(72);
    expect(living.map((e) => e.name!.split(' wears')[0])).toEqual([FIZZ, ZAP]);
    expect(living[0].date < living[1].date).toBe(true);
    expect((await s.stored()).addictions).toEqual([FIZZ, ZAP]);
  });

  it('a rest counts as its hours, and so do hours in stasis', async () => {
    const s = await scene();
    face = 1;
    await s.change({ street_drugs: [{ name: FIZZ, hours_left: 24 }, { name: ZAP, hours_left: 25 }] });
    const rest = ok(await post('/api/game/rest', { campaign_id: s.id })).body as { living: { name?: string }[] };
    expect([rest.living.map((e) => e.name!.split(' wears')[0]), await s.on()]).toEqual([[FIZZ], [[ZAP, 1]]]);
    await s.change({ stasis: { kind: 'tank', name: '[EXAMPLE] Tub', hp: 10, max: 10 } });
    expect((await s.pass(1)).living[0].name).toContain(ZAP);
    expect((await s.stored()).addictions).toEqual([FIZZ, ZAP]);
  });

  it('a snapshot brings back what was in them, and takes back the addiction', async () => {
    const s = await scene();
    face = 1;
    await s.change({ street_drugs: [{ name: FIZZ, hours_left: 2 }] });
    ok(await post('/api/sessions/snapshots', { campaign_id: s.id, name: '[EXAMPLE]' }), 201);
    const saved = (await request(app).get(`/api/sessions/snapshots/${s.id}`)).body[0].id as string;
    await s.pass(2);
    expect([await s.on(), (await s.stored()).addictions]).toEqual([[], [FIZZ]]);
    ok(await post(`/api/sessions/snapshots/${s.id}/${saved}/restore`));
    expect([await s.on(), (await s.stored()).addictions]).toEqual([[[FIZZ, 2]], undefined]);
  });

  it('in the year after therapy it fails without a roll, while that year still lasts at that hour', async () => {
    const s = await scene();
    face = 9;
    const clean = (hours: number) => characterManager.get(s.c).then((c) => db.getDatabase().prepare('UPDATE characters SET data = ? WHERE id = ?').run(JSON.stringify({ ...c!.data, addictions: undefined, addiction_recovery: [{ name: FIZZ, hours_left: hours }] }), s.c));
    await s.change({ street_drugs: [{ name: FIZZ, hours_left: 4 }] });
    await clean(4);
    expect((await s.pass(6)).living[0].name).toContain('failed, less than a year after therapy. Addicted');
    await s.change({ street_drugs: [{ name: FIZZ, hours_left: 4 }] });
    await clean(3);
    expect((await s.pass(6)).living[0].name).toContain('resisted');
  });

  it('a full list keeps what it has, and nobody knows the DV of a drug that left the catalog', async () => {
    const s = await scene({ more: { addictions: Array.from({ length: 20 }, (_, i) => `[EXAMPLE] ${i}`) } });
    face = 1;
    await s.change({ street_drugs: [{ name: FIZZ, hours_left: 1 }, { name: '[EXAMPLE] Gone', hours_left: 2 }] });
    const { living } = await s.pass(2);
    expect(living.map((e) => e.name)).toEqual([expect.stringContaining('the list on the sheet is full'), expect.stringContaining('Settle it at the table')]);
    expect((await s.stored()).addictions).toHaveLength(20);
  });

  it('gained in the week of its own therapy', async () => {
    const s = await scene({ more: { addictions: [FIZZ], humanity: 40 } });
    await s.change({ street_drugs: [{ name: FIZZ, hours_left: 4 }] });
    face = 1;
    ok(await post(`/api/inventory/${s.c}/humanity/therapy`, { kind: 'addiction', by: 'clinic', addiction: FIZZ }));
    expect([(await s.stored()).addictions ?? [], await s.on()]).toEqual([[], []]); // the therapy ends after it
  });

  it('a campaign without a character row keeps it in the world-state; the dead resist nothing', async () => {
    const s = await scene();
    await s.change({ street_drugs: [{ name: FIZZ, hours_left: 1 }] });
    db.getDatabase().prepare('UPDATE characters SET campaign_id = NULL WHERE id = ?').run(s.c);
    face = 1;
    await s.pass(1);
    const w = await s.world();
    expect([w.character!.addictions, w.character!.street_drugs, w.doses_done!.at(-1)!.text]).toEqual([[FIZZ], undefined, expect.stringContaining('wears off')]);
    const d = await scene();
    await d.change({ street_drugs: [{ name: FIZZ, hours_left: 1 }], dead: { at: 'x', cause: 'fall' } });
    await d.pass(5);
    expect([(await d.stored()).addictions, (await d.world()).doses_done]).toEqual([undefined, undefined]);
  });
});

it('is neither for a copy in the Library nor for another character', async () => {
  const s = await scene();
  ok(await s.take({ item_id: s.buy(FIZZ) }));
  expect(ok(await post(`/api/campaigns/${s.id}/export-character`), 201).body.data).not.toHaveProperty('street_drugs');
  await campaignManager.assignCharacter(s.id, { ...(await s.world()).character!, name: '[EXAMPLE] W', street_drugs: undefined } as never);
  expect(await s.on()).toEqual([]);
});
