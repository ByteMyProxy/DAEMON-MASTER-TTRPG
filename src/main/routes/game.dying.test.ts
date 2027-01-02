// #531: Death Saves, death and being out for a minute through the real app and SQLite (Core Rulebook PDF p.187, p.189, p.223-224; FAQ p.3).
// Invented [EXAMPLE] data.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, chatService, combatService, db, encounterService, gameDataService, inventoryService, llmClient, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { readJson, updateJson } from '../utils/json.js';
import { SYNTHETIC_CORE, SYN_PROGRAM_CYBERDECK, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { DYING_ERRORS } from '../../shared/combat/dying.js';
import { GRAPPLE_ERRORS } from '../../shared/combat/grapple.js';
import { freshDive, installKit } from '../services/netrunning/__fixtures__/dive.js';
import type { CombatStatus, EncounterView } from '../../shared/types/combat.js';
import type { WorldState } from '../../shared/types/session.js';
import { helperNpc } from '../services/combat/__fixtures__/helperNpc.js';

beforeAll(() => {
  const skill = (name: string, stat: string) => ({ ...SYNTHETIC_CORE.skills[0] as object, name, stat });
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), { skills: [...SYNTHETIC_CORE.skills.filter((k: { name: string }) => !/^(Stealth|Perception)$/.test(k.name)), skill('Stealth', 'DEX'), skill('Perception', 'INT')] } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const no = async (res: PromiseLike<{ status: number; body: { error?: string } }>, text: string, status = 409) => { const r = await res; expect([r.status, r.body.error]).toEqual([status, text]); };
const one = (n: number) => () => n;
const file = (id: string) => path.join(getDataDir(), 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
const world = (id: string) => readJson<WorldState>(file(id), {} as WorldState, getDataDir());
const setCharacter = (id: string, over: object) => updateJson<WorldState>(file(id), (s) => ({ ...s, character: { ...s.character!, ...over } as never }), {} as WorldState, getDataDir());

/** V: BODY 6, TECH 5, REF 8. The guard and the thug: BODY 5, 20 HP. `fight: false`: nobody fights yet. */
async function scene({ fight = true, over = {} as object } = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Dying', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [{ name: 'Brawling', level: 6 }, { name: 'Paramedic', level: 6 }], death_save: 6, critical_injuries: [], ...over,
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  const at = `/api/game/encounter/${id}`;
  const view = async () => ok(await request(app).get(at)).body.encounter as EncounterView;
  const add = async (name: string, more: object = {}) => ok(await post(`${at}/combatants`, { name: `[EXAMPLE] ${name}`, stats: { INT: 4, REF: 8, DEX: 6, BODY: 5 }, skills: { Brawling: 4 }, hp_max: 20, ...more }), 201).body.combatant.id as string;
  const row = async (which: string) => (await view()).combatants.find((x) => x.id === which)!;
  const patch = (which: string, body: object) => request(app).patch(`${at}/combatants/${which}`).send(body);
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const next = async () => { const v = await view(); return post(`${at}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }); };
  const down = (current = 0) => setCharacter(id, { hp: { current, max: 40 } });
  const save = (die: number, who?: string) => netrunningService.deathSave(id, who, one(die));
  const httpSave = (more: object = {}) => post('/api/game/death-save', { campaign_id: id, ...more });
  const stabilize = (die: number) => combatService.stabilize(id, { skill: 'Paramedic', skillLevel: 6 }, one(die));
  const start = async () => {
    ok(await post('/api/game/encounter', { campaign_id: id }), 201);
    const [guard, thug] = [await add('Guard'), await add('Thug')];
    return { guard, thug, player: (await view()).combatants.find((x) => x.kind === 'player')!.id };
  };
  const { guard, thug, player } = fight ? await start() : { guard: '', thug: '', player: '' };
  /** V first, then the guard, then the thug, as the route does it. */
  const roll = (...d: number[]) => netrunningService.withTurn(id, () => encounterService.rollInitiative(id, { playerRef: 8, playerTerms: [] }, () => d.shift() ?? 2));
  const begin = async () => { await roll(9, 6, 3); expect((await view()).order).toEqual([player, guard, thug]); };
  const active = async () => (await view()).active_combatant_id;
  const punch = (attacker: string, target: string) => view().then((v) => post('/api/game/attack', { campaign_id: id, encounter_id: v.id, attacker_id: attacker, target_id: target, attack_kind: 'brawling', in_reach: true }));
  return { id, c, at, guard, thug, player, view, add, row, patch, status, next, down, save, httpSave, stabilize, start, roll, begin, active, punch };
}

describe('a Death Save in a fight', () => {
  it('is due once, at the start of the Turn, and comes before anything else in it', async () => {
    const s = await scene();
    await s.begin();
    await s.down();
    // Mortally Wounded in the own Turn: not before the next one
    expect(await s.status()).toMatchObject({ death_save_due: false, dead: null });
    await no(s.httpSave(), DYING_ERRORS.NOT_NOW);
    ok(await s.next()); ok(await s.next());
    await no(s.httpSave(), DYING_ERRORS.NOT_NOW); // the thug's Turn
    ok(await s.next());
    expect([await s.active(), (await s.status()).death_save_due, (await s.row(s.player)).death_save_due]).toEqual([s.player, true, true]);
    await no(s.next(), DYING_ERRORS.DUE);
    await no(s.punch(s.player, s.guard), DYING_ERRORS.DUE);
    await no(post('/api/game/clear-jam', { campaign_id: s.id, inventory_id: '11111111-1111-4111-8111-111111111111' }), DYING_ERRORS.DUE);
    expect(await s.save(3)).toEqual({ roll: 3, target: 6, survived: true });
    await no(s.httpSave(), DYING_ERRORS.NOT_NOW); // once per Turn
    expect([(await s.status()).death_save_due, (await s.status()).death_save_penalty]).toEqual([false, 1]);
    expect((await s.punch(s.player, s.guard)).status).toBe(200);
    ok(await s.next());
  });

  it('that fails is death: the Turn can still end, and nothing brings them back', async () => {
    const s = await scene();
    await s.down();
    await s.begin();
    expect((await s.status()).death_save_due).toBe(true); // the first Turn of the fight too
    expect(await s.save(10)).toMatchObject({ survived: false });
    expect(await s.row(s.player)).toMatchObject({ dead: true, defeated: true, death_save_due: false });
    expect(await s.status()).toMatchObject({ dead: 'death_save', death_save_due: false });
    expect((await world(s.id)).character!.dead).toMatchObject({ cause: 'death_save' });
    await no(s.httpSave(), DYING_ERRORS.DEAD);
    await no(post('/api/game/stabilize', { campaign_id: s.id, skill: 'Paramedic', treater_id: helperNpc(db, s.id), actor_tech: 8, skill_level: 6 }), DYING_ERRORS.DEAD);
    await no(post('/api/game/heal', { campaign_id: s.id, amount: 5 }), DYING_ERRORS.DEAD);
    await no(s.punch(s.player, s.guard), DYING_ERRORS.DEAD);
    await no(s.patch(s.player, { defeated: false }), DYING_ERRORS.FINAL);
    ok(await s.next());
    expect(await s.active()).toBe(s.guard);
    ok(await s.next()); ok(await s.next());
    expect(await s.active()).toBe(s.guard); // no Turn for the dead
    ok(await post(`${s.at}/end`));
    await no(post('/api/game/rest', { campaign_id: s.id }), DYING_ERRORS.DEAD);
    await no(request(app).post(`/api/inventory/${s.c}/checkout`).send({ items: [], source: 'street' }), DYING_ERRORS.DEAD);
  });

  it('is taken back with the Turn by an undo', async () => {
    const s = await scene();
    await s.down();
    await s.begin();
    await s.next().then(() => undefined); // refused: due
    await s.save(10);
    const v = await s.view();
    ok(await post(`${s.at}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
    expect(await s.status()).toMatchObject({ dead: null, death_save_due: true });
    expect(await s.row(s.player)).toMatchObject({ dead: false, defeated: false });
  });

  it('is not needed any more once somebody stabilized or healed them', async () => {
    for (const help of [
      (s: Awaited<ReturnType<typeof scene>>) => post('/api/game/heal', { campaign_id: s.id, amount: 3 }),
      async (s: Awaited<ReturnType<typeof scene>>) => { const r = await combatService.stabilize(s.id, { skill: 'Paramedic', treaterId: helperNpc(db, s.id), skillLevel: 8, actorTech: 8 }, one(9)); expect(r.success).toBe(true); },
    ]) {
      const s = await scene();
      await s.down();
      await s.begin();
      await help(s);
      expect((await s.status()).death_save_due).toBe(false);
      ok(await s.next());
      expect(await s.active()).toBe(s.guard);
    }
  });

  it('before Initiative is rolled by hand', async () => {
    const s = await scene();
    await s.down();
    expect((await s.status()).death_save_due).toBeNull();
    expect(await s.save(2)).toMatchObject({ survived: true });
    expect(await s.save(2)).toMatchObject({ target: 5, survived: true });
    await s.down(1);
    await no(s.httpSave(), DYING_ERRORS.HP, 400);
  });
});

describe('an NPC', () => {
  it('with a known BODY rolls their own at the start of their Turn, and dies of a failure', async () => {
    const s = await scene();
    await s.begin();
    ok(await s.patch(s.guard, { hp_current: 0 }));
    ok(await s.next());
    expect(await s.row(s.guard)).toMatchObject({ death_save_due: true });
    await no(s.punch(s.guard, s.player), DYING_ERRORS.DUE);
    await no(s.next(), DYING_ERRORS.DUE);
    await no(post(`${s.at}/enemy-turn`, { expected_active_id: s.guard, expected_version: (await s.view()).turn_version }), DYING_ERRORS.DUE);
    expect(await s.save(2, s.guard)).toEqual({ roll: 2, target: 5, survived: true, name: '[EXAMPLE] Guard' });
    expect((await s.row(s.guard)).death_save_penalty).toBe(1);
    ok(await s.next()); ok(await s.next()); ok(await s.next());
    expect(await s.save(4, s.guard)).toMatchObject({ target: 4, survived: false });
    expect(await s.row(s.guard)).toMatchObject({ dead: true, defeated: true });
    await no(s.httpSave({ combatant_id: s.guard }), DYING_ERRORS.THEY_ARE_DEAD);
    expect((await s.status()).dead).toBeNull(); // not the player's
    ok(await s.next());
    expect(await s.active()).toBe(s.thug);
    // The tracker is the GM's: they can say otherwise
    ok(await s.patch(s.guard, { defeated: false }));
    expect((await s.row(s.guard)).dead).toBe(false);
  });

  it('without a known BODY never has one, and nobody rolls for a stranger', async () => {
    const s = await scene();
    const late = await s.add('Nobody', { stats: { REF: 8 } });
    await s.roll(9, 6, 3, 2);
    ok(await s.patch(late, { hp_current: 0 }));
    ok(await s.next()); ok(await s.next()); ok(await s.next());
    expect([await s.active(), (await s.row(late)).death_save_due]).toEqual([late, false]);
    await no(s.httpSave({ combatant_id: late }), GRAPPLE_ERRORS.NO_BODY);
    ok(await s.next());
    expect((await s.httpSave({ combatant_id: '11111111-1111-4111-8111-111111111111' })).status).toBe(404);
    expect((await s.httpSave({ combatant_id: 'x' })).status).toBe(400);
  });
});

describe('one Death Save a Turn', () => {
  it('that an NPC never had to roll does not come back after their Turn', async () => {
    const s = await scene();
    await s.begin();
    ok(await s.patch(s.guard, { hp_current: 0 }));
    ok(await s.next());
    expect((await s.row(s.guard)).death_save_due).toBe(true);
    ok(await s.patch(s.guard, { hp_current: 3 })); // healed first
    ok(await s.next());
    ok(await s.patch(s.guard, { hp_current: 0 })); // and hit again in the thug's Turn
    expect([await s.active(), (await s.row(s.guard)).death_save_due]).toEqual([s.thug, false]);
    ok(await s.next()); ok(await s.next());
    expect([await s.active(), (await s.row(s.guard)).death_save_due]).toEqual([s.guard, true]); // the next one is due
  });

  it('nor in the Turn of somebody else, when nobody was left to act in between', async () => {
    const s = await scene();
    await s.begin();
    ok(await s.patch(s.guard, { hp_current: 0 }));
    ok(await s.next());
    for (const who of [s.player, s.thug, s.guard]) ok(await s.patch(who, { defeated: true }));
    expect(await s.active()).toBeNull();
    for (const who of [s.thug, s.guard]) ok(await s.patch(who, { defeated: false }));
    expect([await s.active(), (await s.row(s.guard)).death_save_due]).toEqual([s.thug, false]);
  });

  it('also when the tracker says defeated and takes it back', async () => {
    const s = await scene();
    await s.begin();
    ok(await s.patch(s.guard, { hp_current: 0 }));
    ok(await s.next());
    await s.save(2, s.guard);
    for (const other of [s.player, s.thug]) ok(await s.patch(other, { defeated: true }));
    ok(await s.patch(s.guard, { defeated: true }));
    ok(await s.patch(s.guard, { defeated: false }));
    expect([await s.active(), (await s.row(s.guard)).death_save_due]).toEqual([s.guard, false]);
  });
});

describe('Unconscious after a stabilization', () => {
  it('outside a fight blocks what they do, until a minute or an hour has passed', async () => {
    const s = await scene({ fight: false, over: { hp: { current: 0, max: 40 } } });
    expect(await s.stabilize(9)).toMatchObject({ success: true, unconscious: true, hp_after: 1 });
    expect(await s.status()).toMatchObject({ unconscious: true, dead: null, hp: { current: 1 } });
    await no(request(app).post(`/api/inventory/${s.c}/checkout`).send({ items: [], source: 'street' }), GRAPPLE_ERRORS.UNCONSCIOUS);
    await no(post('/api/game/stabilize', { campaign_id: s.id, skill: 'Paramedic', skill_level: 6 }), GRAPPLE_ERRORS.UNCONSCIOUS);
    ok(await post('/api/game/wake', { campaign_id: s.id }));
    expect((await s.status()).unconscious).toBe(false);
    await no(post('/api/game/wake', { campaign_id: s.id }), DYING_ERRORS.NOT_OUT);

    await setCharacter(s.id, { unconscious: { at: 'x', minutes: 1 } });
    await combatService.passTime(s.id, 1);
    expect((await s.status()).unconscious).toBe(false);
  });

  it('goes into a fight with them, which counts the minute, passes over their Turns and ends it', async () => {
    const s = await scene({ fight: false, over: { hp: { current: 0, max: 40 } } });
    await s.stabilize(9);
    const { player, guard, thug } = await s.start();
    expect([(await s.row(player)).unconscious, (await world(s.id)).character!.unconscious]).toEqual([true, undefined]);
    await no(post('/api/game/wake', { campaign_id: s.id }), DYING_ERRORS.IN_FIGHT);
    await no(s.punch(player, guard), GRAPPLE_ERRORS.UNCONSCIOUS);
    await s.roll(9, 6, 3);
    const seen: (string | null)[] = [];
    for (let i = 0; i < 4; i += 1) { seen.push(await s.active()); ok(await s.next()); }
    expect(seen).toEqual([guard, thug, guard, thug]);
    ok(await post(`${s.at}/end`));
    expect((await s.status()).unconscious).toBe(false);
  });

  it('a fire goes on in the Turn that passes over them; with nobody else awake the Turns stay', async () => {
    const s = await scene();
    await s.begin();
    ok(await post(`${s.at}/combatants/${s.guard}/condition`, { unconscious: true }));
    encounterService.ignite(s.id, s.guard, 3);
    ok(await s.next());
    expect([await s.active(), (await s.row(s.guard)).hp!.current]).toEqual([s.thug, 17]);
    for (const id of [s.player, s.thug]) ok(await post(`${s.at}/combatants/${id}/condition`, { unconscious: true }));
    ok(await s.next());
    expect(await s.active()).toBe(s.player);
    ok(await s.next());
    expect(await s.active()).toBe(s.guard);
  });
});

describe('death elsewhere', () => {
  it('a fight that begins with a dead character has them dead in it', async () => {
    const s = await scene({ fight: false, over: { hp: { current: 0, max: 40 } } });
    await s.save(10);
    const { player } = await s.start();
    expect(await s.row(player)).toMatchObject({ dead: true, defeated: true });
  });

  it('a silent kill needs no roll and is final, and so is hunger', async () => {
    const s = await scene();
    await s.down(3);
    await updateJson<WorldState>(file(s.id), (st) => { combatService.rollDeathSave(s.id, st, { forceFail: 'silent_kill' }, () => { throw new Error('no die'); }); return st; }, {} as WorldState, getDataDir());
    expect(await s.status()).toMatchObject({ dead: 'silent_kill' });
    expect((await s.row(s.player)).dead).toBe(true);

    const t = await scene({ fight: false });
    await setCharacter(t.id, { living: { hunger: { saves: 1, failed: true } } });
    expect((await t.status()).dead).toBe('hunger');
    await no(post('/api/game/heal', { campaign_id: t.id, amount: 5 }), DYING_ERRORS.DEAD);
  });

  it.each(['a failed Death Save', 'a silent kill'])('%s ends a run, with an entry in the dive log', async (how) => {
    const s = await scene();
    installKit(db, s.c);
    inventoryService.adjustBalance(s.c, 5000, 'test funds');
    inventoryService.checkout(s.c, [{ itemKey: `programs:${SYN_PROGRAM_CYBERDECK.name.toLowerCase()}`, quantity: 1 }], 'street');
    await netrunningService.saveArchitecture(s.id, 'net', [{ level: '0', floor_type: 'empty', ice: [] }]);
    await freshDive(netrunningService, getDataDir(), s.id, 'net');
    if (how === 'a silent kill') {
      await s.down(1);
      const d = [9, 2];
      await combatService.ambush(s.id, { ambushers: [s.guard], victims: [s.player] }, () => d.shift()!);
      expect(ok(await s.punch(s.guard, s.player)).body).toMatchObject({ death_save_failed: true });
    } else {
      await s.down();
      await s.begin();
      await s.save(10);
    }
    const { netrun_state: run } = await world(s.id);
    expect([run!.active, run!.encounter_log.at(-1)]).toEqual([false, 'The runner is dead. The run is over.']);
    expect((await netrunningService.loadArchitectureFile(s.id, 'net'))!.dive_logs).toHaveLength(1);
  });

  it.each(['jackOutUnsafe', 'endTurn'] as const)('a run still open when the runner is dead only ends: %s', async (how) => {
    const s = await scene({ fight: false });
    installKit(db, s.c);
    inventoryService.adjustBalance(s.c, 5000, 'test funds');
    inventoryService.checkout(s.c, [{ itemKey: `programs:${SYN_PROGRAM_CYBERDECK.name.toLowerCase()}`, quantity: 1 }], 'street');
    await netrunningService.saveArchitecture(s.id, 'net', [{ level: '0', floor_type: 'black_ice', ice: [{ id: 'ice-0-0', name: 'Hellhound', status: 'active', per: 1, spd: 1, atk: 1, def: 1, rez: 10, max_rez: 10 }] }] as never);
    await freshDive(netrunningService, getDataDir(), s.id, 'net');
    await setCharacter(s.id, { hp: { current: 5, max: 40 }, dead: { at: 'x', cause: 'silent_kill' } }); // as a crash leaves it
    const run = await netrunningService[how](s.id, () => { throw new Error('no die'); });
    expect([run.active, run.encounter_log.at(-1), (await world(s.id)).character!.hp]).toEqual([false, 'The runner is dead. The run is over.', { current: 5, max: 40 }]);
  });

  it('a snapshot brings them back, and one taken while they are dead keeps them dead', async () => {
    const s = await scene();
    const session = ok(await post('/api/sessions/start', { campaign_id: s.id }), 201).body.id as string;
    await s.down();
    await s.begin();
    const alive = ok(await post('/api/sessions/snapshots', { campaign_id: s.id, session_id: session, name: 'alive' }), 201).body;
    await s.save(10);
    const dead = ok(await post('/api/sessions/snapshots', { campaign_id: s.id, session_id: session, name: 'dead' }), 201).body;
    const restore = async (snap: { id: string }) => ok(await post(`/api/sessions/snapshots/${s.id}/${snap.id}/restore`));
    await restore(alive);
    expect([(await s.status()).dead, (await s.row(s.player)).dead]).toEqual([null, false]);
    await restore(dead);
    expect([(await s.status()).dead, (await s.row(s.player)).dead]).toEqual(['death_save', true]);
  });

  it('is not the next character\'s, and the row in the fight is theirs', async () => {
    const s = await scene();
    await s.down();
    await s.begin();
    await s.save(10);
    const { character } = await world(s.id);
    await campaignManager.assignCharacter(s.id, { ...character!, name: '[EXAMPLE] W', hp: { current: 30, max: 40 } } as never);
    expect(await s.status()).toMatchObject({ dead: null });
    expect(await s.row(s.player)).toMatchObject({ dead: false, defeated: false });
  });

  it('is told to the GM', async () => {
    const s = await scene();
    const session = ok(await post('/api/sessions/start', { campaign_id: s.id }), 201).body.id as string;
    await s.down();
    await s.begin();
    await s.save(10);
    vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
    vi.spyOn(llmClient, 'completeStream').mockImplementation((_sys, _usr, onChunk) => ({
      promise: new Promise((resolve) => { setImmediate(() => { onChunk('ok'); resolve({ inputTokens: 1, outputTokens: 1 }); }); }), abort: vi.fn(),
    }));
    const build = vi.spyOn(chatService, 'buildSystemPrompt');
    await post(`/api/chat/${s.id}/message`, { session_id: session, content: 'What now?' });
    const told = JSON.parse(build.mock.calls[0][3] as string);
    expect(told.character.unpaid_this_month).toBeUndefined();
    expect(told).toMatchObject({ character: { dead: 'death_save' }, combat: { dead: ['[EXAMPLE] V'] } });
    vi.restoreAllMocks();
  });
});
