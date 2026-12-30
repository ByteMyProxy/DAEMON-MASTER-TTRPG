// #537: hazards that hurt every Turn through the real app and SQLite (Core Rulebook PDF p.181-182). Invented [EXAMPLE] data.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, db, encounterService, gameDataService, inventoryService, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { readJson, updateJson } from '../utils/json.js';
import { SYNTHETIC_CORE, SYN_HAZARDS, SYN_PROGRAM_CYBERDECK, synKey, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { DYING_ERRORS } from '../../shared/combat/dying.js';
import { GRAPPLE_ERRORS } from '../../shared/combat/grapple.js';
import { HAZARD_ERRORS } from '../../shared/combat/hazards.js';
import { freshDive, installKit } from '../services/netrunning/__fixtures__/dive.js';
import type { CombatStatus, EncounterView } from '../../shared/types/combat.js';
import type { WorldState } from '../../shared/types/session.js';

const load = (more: object = {}) => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), { armor: [{ name: 'Tin Vest', sp: 7, penalty: 0, covers: ['body'], cost: 50, availability: 'costly', description: '[EXAMPLE]' }], ...more } as never);
  gameDataService.reloadGameData();
};
beforeAll(() => { load(); });
/** Every die shows its lowest face but for the ones named: 1 on any die, `3` gives 3 on a d4. */
let face = 1;
beforeEach(() => { face = 1; vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(((a: Uint32Array) => a.fill(face - 1)) as never); });
afterEach(() => { vi.restoreAllMocks(); });

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const no = async (res: PromiseLike<{ status: number; body: { error?: string } }>, text: string, status = 409) => { const r = await res; expect([r.status, r.body.error]).toEqual([status, text]); };
const file = (id: string) => path.join(getDataDir(), 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
const world = (id: string) => readJson<WorldState>(file(id), {} as WorldState, getDataDir());
const setCharacter = (id: string, over: object) => updateJson<WorldState>(file(id), (s) => ({ ...s, character: { ...s.character!, ...over } as never }), {} as WorldState, getDataDir());

/** V: BODY 6, INT 5, 40 HP. The guard and the thug: BODY 5, INT 4, 20 HP, body SP 4. V first, then the guard, then the thug. */
async function scene({ fight = true, begin = true } = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Hazards', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [{ name: 'Brawling', level: 6 }], death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  const at = `/api/game/encounter/${id}`;
  const view = async () => ok(await request(app).get(at)).body.encounter as EncounterView;
  const add = async (name: string, more: object = {}) => ok(await post(`${at}/combatants`, { name: `[EXAMPLE] ${name}`, stats: { INT: 4, REF: 8, DEX: 6, BODY: 5 }, skills: { Brawling: 4 }, hp_max: 20, armor: { head: { current: 0, max: 0 }, body: { current: 4, max: 4 } }, ...more }), 201).body.combatant.id as string;
  let [player, guard, thug] = ['', '', ''];
  if (fight) {
    ok(await post('/api/game/encounter', { campaign_id: id }), 201);
    [guard, thug] = [await add('Guard'), await add('Thug')];
    player = (await view()).combatants.find((x) => x.kind === 'player')!.id;
    const d = [9, 6, 3];
    if (begin) await netrunningService.withTurn(id, () => encounterService.rollInitiative(id, { playerRef: 8, playerTerms: [] }, () => d.shift() ?? 2));
  }
  const row = async (which: string) => (await view()).combatants.find((x) => x.id === which)!;
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const next = async (n = 1) => { for (let i = 0; i < n; i++) { const v = await view(); ok(await post(`${at}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })); } };
  const start = (combatant_id: string, hazard: string, more: object = {}) => post('/api/game/hazard', { campaign_id: id, combatant_id, hazard, ...more });
  const named = (name: string, hazard: string, more: object = {}) => post('/api/game/hazard', { campaign_id: id, name, hazard, ...more });
  const stop = (combatant_id: string, hazard: string) => post('/api/game/hazard/end', { campaign_id: id, combatant_id, hazard });
  const hp = async (which: string) => (which === player ? (await status()).hp.current : (await row(which)).hp!.current);
  const undo = async () => { const v = await view(); ok(await post(`${at}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })); };
  return { id, c, at, player, guard, thug, view, add, row, status, next, start, named, stop, hp, undo };
}

describe('fire and radiation', () => {
  it('hurt straight to HP at the end of the own Turn; only a worse fire takes the place of one', async () => {
    const s = await scene();
    expect(ok(await s.start(s.player, 'fire', { level: 'strong' })).body).toMatchObject({ name: '[EXAMPLE] V', hazard: 'fire' });
    ok(await s.start(s.guard, 'fire', { level: 'mild' }));
    await no(s.start(s.player, 'fire', { level: 'mild' }), HAZARD_ERRORS.ALREADY);
    await no(s.start(s.player, 'fire', { level: 'strong' }), HAZARD_ERRORS.ALREADY);
    expect(await s.hp(s.player)).toBe(40);
    await s.next();
    expect([await s.hp(s.player), await s.hp(s.guard)]).toEqual([35, 20]);
    await s.next();
    expect([(await s.row(s.guard)).hp!.current, (await s.row(s.guard)).armor!.body.current]).toEqual([17, 4]);
    ok(await s.start(s.guard, 'fire', { level: 'deadly' }));
    await s.next(3);
    expect(await s.hp(s.guard)).toBe(10);
    ok(await s.stop(s.guard, 'fire'));
    await no(s.stop(s.guard, 'fire'), HAZARD_ERRORS.NOT_ON);
  });

  it('a hot zone burns like a fire that nobody puts out inside; only the worse of the two counts', async () => {
    const s = await scene();
    ok(await s.start(s.player, 'radiation', { level: 'hot' }));
    await no(s.start(s.player, 'radiation', { level: 'hot' }), HAZARD_ERRORS.ALREADY);
    ok(await s.start(s.player, 'fire', { level: 'strong' }));
    ok(await s.start(s.guard, 'radiation', { level: 'extreme' }));
    await no(post(`${s.at}/combatants/${s.player}/put-out`), HAZARD_ERRORS.HOT_ZONE);
    await s.next();
    expect(await s.hp(s.player)).toBe(35);
    await no(post(`${s.at}/combatants/${s.guard}/put-out`), HAZARD_ERRORS.HOT_ZONE);
    await s.next(2);
    expect([await s.hp(s.guard), (await s.row(s.guard)).hot_zone]).toEqual([13, 7]);
    await no(s.stop(s.player, 'fire'), HAZARD_ERRORS.HOT_ZONE);
    ok(await s.stop(s.player, 'radiation'));
    ok(await post(`${s.at}/combatants/${s.player}/put-out`)); // now their own fire can be put out
    await s.next();
    expect(await s.hp(s.player)).toBe(35);
    ok(await s.start(s.guard, 'radiation', { level: 'hot' })); // another part of the zone
    expect((await s.row(s.guard)).hot_zone).toBe(3);
  });
});

describe('electrocution', () => {
  it('hits at once and at the end of each Turn, through the armor, which wears down; no Attack, so no injury', async () => {
    const s = await scene();
    face = 4; // 16 a time; on a d6 that would be no injury either way: no injury die is rolled at all
    const first = ok(await s.start(s.guard, 'electrocution')).body;
    expect(first).toMatchObject({ hazard: 'electrocution', hit: { hp_after: 8, damage: { raw_damage: 16, penetrating_damage: 12 } } });
    expect(await s.row(s.guard)).toMatchObject({ hp: { current: 8 }, armor: { body: { current: 3 } }, electric: '4d4', critical_injuries: [] });
    await no(s.start(s.guard, 'electrocution'), HAZARD_ERRORS.ALREADY);
    await s.next(2);
    expect(await s.row(s.guard)).toMatchObject({ hp: { current: 0 }, armor: { body: { current: 2 } }, critical_injuries: [], defeated: false });
    ok(await s.stop(s.guard, 'electrocution'));
    expect((await s.row(s.guard)).electric).toBeNull();
  });

  it('begun in the own Turn it comes again only with the next one, and wears down what the character wears', async () => {
    const s = await scene();
    inventoryService.adjustBalance(s.c, 100, 'test');
    const vest = inventoryService.checkout(s.c, [{ itemKey: 'armor:tin vest', quantity: 1 }] as never, 'street').items[0].id;
    inventoryService.setEquipped(s.c, vest, true);
    face = 3; // 12
    expect(ok(await s.start(s.player, 'electrocution')).body.hit).toMatchObject({ hp_after: 35 });
    await s.next();
    expect([await s.hp(s.player), (await s.status()).armor.body_sp.current]).toEqual([35, 6]);
    await s.next(3);
    expect([await s.hp(s.player), (await s.status()).armor.body_sp.current]).toEqual([29, 5]);
  });
});

describe('drowning', () => {
  it('begins when BODY minutes of breath are over: BODY straight to HP at the start of each Turn', async () => {
    const s = await scene();
    ok(await s.start(s.guard, 'drowning'));
    expect((await s.row(s.guard)).breath).toEqual({ rounds_left: 100, vacuum: null });
    await no(s.start(s.guard, 'drowning'), HAZARD_ERRORS.ALREADY);
    await s.next(3);
    expect([(await s.row(s.guard)).breath, await s.hp(s.guard)]).toEqual([{ rounds_left: 99, vacuum: null }, 20]);
    ok(await s.start(s.guard, 'drowning', { out_of_breath: true }));
    await s.next();
    expect(await s.hp(s.guard)).toBe(15); // the start of their Turn
    await s.next();
    expect(await s.hp(s.guard)).toBe(15);
    ok(await s.stop(s.guard, 'drowning'));
    await s.next(2);
    expect([await s.hp(s.guard), (await s.row(s.guard)).breath]).toEqual([15, null]);
  });

  it('counts before the Death Save of the Turn it takes the last HP in', async () => {
    const s = await scene();
    await setCharacter(s.id, { hp: { current: 6, max: 40 } });
    ok(await s.start(s.player, 'drowning', { out_of_breath: true }));
    expect(await s.hp(s.player)).toBe(6);
    await s.next(3);
    expect([await s.hp(s.player), (await s.status()).death_save_due]).toEqual([0, true]);
  });

  it('is refused without a BODY, and needs no data of the book', async () => {
    const s = await scene();
    const ghost = await s.add('Ghost', { stats: { REF: 5 } });
    await no(s.start(ghost, 'drowning'), GRAPPLE_ERRORS.NO_BODY);
    load({ hazards: SYN_HAZARDS.filter((r) => r.kind === 'exposure') });
    try {
      ok(await s.start(s.guard, 'drowning'));
      for (const [h, more] of [['fire', { level: 'mild' }], ['radiation', { level: 'hot' }], ['electrocution', {}], ['vacuum', {}]] as const) await no(s.start(s.thug, h, more), HAZARD_ERRORS.NO_DATA);
      expect((await s.row(s.thug)).burning).toBeNull();
    } finally { load(); }
  });
});

describe('the vacuum', () => {
  it('takes INT, REF and DEX at the end of each Turn without breath, next to drowning; air gives them back', async () => {
    const s = await scene();
    await setCharacter(s.id, { timed_penalties: [{ stat: 'REF', value: 1, source: 'lab/ice-1', label: '[EXAMPLE] Wither' }] });
    ok(await s.start(s.player, 'vacuum'));
    await s.next(3);
    expect([(await s.status()).effective_stats.INT, (await s.row(s.player)).breath]).toEqual([5, { rounds_left: 119, vacuum: '1d4' }]);
    ok(await s.start(s.player, 'vacuum', { out_of_breath: true }));
    face = 2;
    await s.next();
    expect(await s.status()).toMatchObject({ hp: { current: 40 }, effective_stats: { INT: 3, REF: 5, DEX: 4 } });
    face = 1;
    await s.next(2);
    expect(await s.hp(s.player)).toBe(34); // BODY, at the start of the Turn
    await s.next();
    expect((await s.status()).effective_stats).toMatchObject({ INT: 2, REF: 4, DEX: 3 });
    ok(await s.stop(s.player, 'vacuum'));
    expect((await s.status()).effective_stats).toMatchObject({ INT: 5, REF: 7, DEX: 6 });
    expect((await world(s.id)).character!.timed_penalties).toHaveLength(1);
  });

  it('kills at INT 0: an NPC and the character, whose Turn can be undone while it lasts, not later', async () => {
    const s = await scene();
    ok(await s.start(s.guard, 'vacuum', { out_of_breath: true }));
    face = 4;
    await s.next(2);
    expect(await s.row(s.guard)).toMatchObject({ dead: true, defeated: true });
    ok(await s.start(s.player, 'vacuum', { out_of_breath: true }));
    await s.next(2); // the thug, V: 4 of INT 5
    expect(await s.status()).toMatchObject({ dead: null, effective_stats: { INT: 1 } });
    await s.next(2);
    expect(await s.status()).toMatchObject({ dead: 'vacuum' });
    expect(await s.row(s.player)).toMatchObject({ dead: true, defeated: true });
    await no(s.start(s.player, 'fire', { level: 'mild' }), HAZARD_ERRORS.DOWN);
    await no(post('/api/game/heal', { campaign_id: s.id, amount: 5 }), DYING_ERRORS.DEAD);
  });

  it('needs an INT; from under water into space the breath goes on, and the STATs of an NPC come back too', async () => {
    const s = await scene();
    const ghost = await s.add('Ghost', { stats: { REF: 5, BODY: 5 } });
    await no(s.start(ghost, 'vacuum'), HAZARD_ERRORS.INT);
    ok(await s.start(s.thug, 'drowning', { out_of_breath: true }));
    ok(await s.start(s.thug, 'vacuum'));
    expect((await s.row(s.thug)).breath).toEqual({ rounds_left: 0, vacuum: '1d4' });
    for (let i = 0; i < 4 && (await s.row(s.thug)).timed_penalties.length === 0; i++) await s.next();
    expect((await s.row(s.thug)).timed_penalties.map((p) => [p.stat, p.value])).toEqual([['INT', 1], ['REF', 1], ['DEX', 1]]);
    await no(s.stop(s.thug, 'drowning'), HAZARD_ERRORS.NOT_ON);
    ok(await s.start(s.thug, 'drowning')); // back in the water: no air, but no vacuum
    expect((await s.row(s.thug)).timed_penalties).toEqual([]);
  });
});

describe('who and when', () => {
  it('the GM names somebody; without a fight the character\'s name begins one', async () => {
    const s = await scene({ fight: false });
    await no(s.named('[EXAMPLE] Guard', 'electrocution'), HAZARD_ERRORS.WHO);
    const r = ok(await s.named('[example]  v', 'drowning')).body;
    expect(r.encounter.combatants).toHaveLength(1);
    expect(r.encounter.combatants[0]).toMatchObject({ kind: 'player', breath: { rounds_left: 120 } });
    ok(await post('/api/game/hazard/end', { campaign_id: s.id, name: '[EXAMPLE] V', hazard: 'drowning' }));
  });

  it('two of one name are told apart by the window, or by who still stands', async () => {
    const s = await scene();
    const twin = await s.add('Guard');
    await no(s.named('[EXAMPLE] Guard', 'fire', { level: 'mild' }), HAZARD_ERRORS.WHICH);
    ok(await request(app).patch(`${s.at}/combatants/${twin}`).send({ defeated: true }));
    expect(ok(await s.named('[EXAMPLE] Guard', 'fire', { level: 'mild' })).body.combatant_id).toBe(s.guard);
    await no(s.start(twin, 'fire', { level: 'mild' }), HAZARD_ERRORS.DOWN);
  });

  it('refuses what it cannot read, and a dead character', async () => {
    const s = await scene({ fight: false });
    await no(post('/api/game/hazard', { campaign_id: s.id, name: 'x', hazard: 'lava' }), HAZARD_ERRORS.INVALID, 400);
    await no(post('/api/game/hazard/end', { campaign_id: s.id, name: 'x', hazard: 'fire', level: 'mild' }), HAZARD_ERRORS.INVALID, 400);
    expect((await post('/api/game/hazard', { campaign_id: 'nope', name: 'x', hazard: 'fire', level: 'mild' })).status).toBe(400);
    await setCharacter(s.id, { dead: { at: new Date().toISOString(), cause: 'death_save' } });
    await no(s.named('[EXAMPLE] V', 'drowning'), DYING_ERRORS.DEAD);
    expect((await request(app).get(s.at)).body.encounter).toBeNull();
  });

  it('is never set by a client through the tracker', async () => {
    const s = await scene();
    for (const key of ['hot_zone', 'breath', 'electric']) expect((await request(app).patch(`${s.at}/combatants/${s.guard}`).send({ [key]: 3 })).status).toBe(400);
  });

  it('takes no Action and ends with the fight, the lost STATs too', async () => {
    const s = await scene();
    ok(await s.start(s.player, 'vacuum', { out_of_breath: true }));
    await s.next();
    expect((await s.status()).effective_stats.INT).toBe(4);
    ok(await post(`${s.at}/end`));
    expect((await s.status()).effective_stats.INT).toBe(5);
    expect((await world(s.id)).character).not.toHaveProperty('timed_penalties');
  });

  it('before Initiative nothing counts yet', async () => {
    const s = await scene({ begin: false });
    ok(await s.start(s.guard, 'drowning'));
    expect((await s.row(s.guard)).breath!.rounds_left).toBe(100);
    expect(await s.hp(s.guard)).toBe(20);
  });

  it('an undo takes back a hazard begun in the Turn, with what it did', async () => {
    const s = await scene();
    await s.next();
    ok(await s.start(s.player, 'electrocution'));
    expect(await s.hp(s.player)).toBe(36);
    await s.undo();
    expect([await s.hp(s.player), (await s.row(s.player)).electric]).toEqual([40, null]);
  });
});

describe('during a run', () => {
  it('an enemy Netrunner breathes again with the end of the fight too', async () => {
    const s = await scene();
    installKit(db, s.c);
    inventoryService.adjustBalance(s.c, 5000, 'test');
    inventoryService.checkout(s.c, [{ itemKey: synKey('programs', SYN_PROGRAM_CYBERDECK), quantity: 1 }] as never, 'street');
    await freshDive(netrunningService, getDataDir(), s.id);
    await netrunningService.placeRunner(s.id, { name: '[EXAMPLE] Guard', combatantId: s.guard, interface: 4 } as never);
    ok(await s.start(s.guard, 'vacuum', { out_of_breath: true }));
    ok(await s.start(s.guard, 'electrocution'));
    await s.next(2);
    const them = async () => (await netrunningService.getNetrunStatus(s.id))!.netrunners![0];
    expect((await them()).timed_penalties).toHaveLength(3);
    ok(await post(`${s.at}/end`));
    expect(await them()).toMatchObject({ status: 'active' });
    expect((await them()).timed_penalties).toBeUndefined();
  });

  it('the same ticks count, with a line in the log, and a death in the vacuum ends the run', async () => {
    const s = await scene();
    installKit(db, s.c);
    inventoryService.adjustBalance(s.c, 5000, 'test');
    const deck = inventoryService.checkout(s.c, [{ itemKey: synKey('programs', SYN_PROGRAM_CYBERDECK), quantity: 1 }] as never, 'street').items[0].id;
    inventoryService.setEquipped(s.c, deck, true);
    await freshDive(netrunningService, getDataDir(), s.id);
    ok(await s.start(s.player, 'fire', { level: 'mild' }));
    ok(await s.start(s.player, 'vacuum', { out_of_breath: true }));
    face = 3;
    await s.next();
    let log = (await world(s.id)).netrun_state!.encounter_log.join('\n');
    expect(log).toContain('HAZARD: [EXAMPLE] V is in the vacuum');
    expect(await s.hp(s.player)).toBe(37);
    await s.next(2);
    log = (await world(s.id)).netrun_state!.encounter_log.join('\n');
    expect(log).toContain('HAZARD: [EXAMPLE] V has no air: 6 straight to HP');
    await s.next();
    expect([(await s.status()).dead, (await world(s.id)).netrun_state!.active]).toEqual(['vacuum', false]);
  });
});

it('the synthetic rows are what these tests count with', () => { expect(gameDataService.getHazards()).toEqual(SYN_HAZARDS.map((r) => expect.objectContaining(r))); });
