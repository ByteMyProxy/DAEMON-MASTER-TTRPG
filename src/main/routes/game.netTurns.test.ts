// #562: the encounter routes and a run share one Turn: an attack or a cleared jam is the Meat Action, and a Turn that
// moves in the tracker moves in the NET. Invented [EXAMPLE] data only.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { randomUUID } from 'crypto';
import { app, db, chatService, encounterService, gameDataService, llmClient, netrunningService } from '../server.js';
import { readJson, updateJson, writeJsonAtomic } from '../utils/json.js';
import { getDataDir } from '../utils/dataDir.js';
import { isValidUUID } from '../../shared/utils/uuid.js';
import { INJURY_ERRORS } from '../../shared/combat/injuredParts.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import { SYN_ICE, SYN_PROGRAM_CYBERDECK, synIceNodeStats, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { freshDive, installKit } from '../services/netrunning/__fixtures__/dive.js';
import type { WorldState } from '../../shared/types/session.js';
import type { EncounterView } from '../../shared/types/combat.js';

beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'));
  gameDataService.reloadGameData();
});
afterEach(() => { vi.restoreAllMocks(); });

const file = (id: string) => {
  if (!isValidUUID(id)) throw new Error('campaign id must be a UUID');
  return path.join(getDataDir(), 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- id checked by isValidUUID above
};
const run = async (id: string) => (await readJson<WorldState>(file(id), {} as WorldState, getDataDir())).netrun_state!;

/** A jacked-in [EXAMPLE] Netrunner whose Turn it is in a fight with one NPC. */
async function scene() {
  const id = (await request(app).post('/api/campaigns').send({ name: '[EXAMPLE] Net turns', tone: 'gritty' })).body.id as string;
  await writeJsonAtomic(file(id), {
    character: {
      name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4,
      stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
      hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
      skills: [], death_save: 6, critical_injuries: [],
    },
    npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} }, corpo_heat: { level: 0, decay: 0.1, sources: [] },
  });
  await netrunningService.saveArchitecture(id, 'net', [
    { level: '0', floor_type: 'black_ice', ice: [{ name: SYN_ICE.skunk.name, type: 'skunk', status: 'active', ...synIceNodeStats('skunk') }] },
  ]);
  await freshDive(netrunningService, getDataDir(), id, 'net');
  await request(app).post('/api/game/encounter').send({ campaign_id: id });
  const npc = (await request(app).post(`/api/game/encounter/${id}/combatants`).send({ name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 6, BODY: 4 }, hp_max: 30 })).body.combatant.id as string;
  let d = 0;
  const view = encounterService.rollInitiative(id, { playerRef: 6, playerTerms: [], playerArmorPenalty: 0 }, () => (d++ === 0 ? 9 : 2));
  return { id, npc, player: view.active_combatant_id!, encounter: view.id };
}
type Scene = Awaited<ReturnType<typeof scene>>;
const attack = (s: Scene, attacker: string, target: string) => request(app).post('/api/game/attack').send({
  campaign_id: s.id, encounter_id: s.encounter, attacker_id: attacker, target_id: target, attack_kind: 'brawling', in_reach: true,
});
const next = async (id: string) => {
  const e = (await request(app).get(`/api/game/encounter/${id}`)).body.encounter as EncounterView;
  return request(app).post(`/api/game/encounter/${id}/next-turn`).send({ expected_active_id: e.active_combatant_id, expected_version: e.turn_version });
};

describe('an attack is the Meat Action of a jacked-in character', () => {
  it('it ends the NET Actions; a second attack of the same Turn still works', async () => {
    const s = await scene();
    expect((await attack(s, s.player, s.npc)).status).toBe(200);
    expect(await run(s.id)).toMatchObject({ turn_action: 'meat', net_actions_remaining: 0 });
    expect((await attack(s, s.player, s.npc)).status).toBe(200);
  });

  it('an Action that an injury costs is neither: no NET Action, no Meat Action (#533)', async () => {
    const s = await scene();
    db.getDatabase().prepare('UPDATE encounter_combatants SET conditions = ? WHERE id = ?').run(JSON.stringify({ no_action: 1 }), s.player);
    await expect(netrunningService.useAbility(s.id, 'cloak')).rejects.toThrow(INJURY_ERRORS.NO_ACTION);
    expect((await attack(s, s.player, s.npc)).body).toEqual({ error: INJURY_ERRORS.NO_ACTION });
    const meat = await request(app).post(`/api/netrunning/meat-action/${s.id}`).send({});
    expect([meat.status, meat.body.error]).toEqual([409, INJURY_ERRORS.NO_ACTION]);
    expect(await run(s.id)).toMatchObject({ net_actions_remaining: expect.any(Number) });
    // Jack In is a NET Action too
    await updateJson<WorldState>(file(s.id), (w) => ({ ...w, netrun_state: { ...w.netrun_state!, active: false, turn_key: undefined } }), {} as WorldState, getDataDir());
    await expect(netrunningService.jackIn(s.id, 'net')).rejects.toThrow(INJURY_ERRORS.NO_ACTION);
    expect((await run(s.id)).active).toBe(false);
    expect((await next(s.id)).status).toBe(200);
  });

  it('after a NET Action it is refused and nobody is hurt', async () => {
    const s = await scene();
    await netrunningService.useAbility(s.id, 'cloak');
    const before = encounterService.getActive(s.id);
    const res = await attack(s, s.player, s.npc);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: NETRUN_ERRORS.NET_TAKEN });
    expect(encounterService.getActive(s.id)).toEqual(before);
    const jam = await request(app).post('/api/game/clear-jam').send({ campaign_id: s.id, inventory_id: s.npc });
    expect(jam.body).toEqual({ error: NETRUN_ERRORS.NET_TAKEN });
  });

  it('an attack the rules refuse costs nothing, and an NPC\'s attack is not the player\'s Action', async () => {
    const s = await scene();
    expect((await attack(s, s.player, s.player)).status).toBeGreaterThanOrEqual(400);
    expect((await run(s.id)).turn_action).toBeUndefined();
    expect((await attack(s, s.npc, s.player)).status).toBe(200);
    expect(await run(s.id)).toMatchObject({ net_actions_remaining: 3 });
  });
});

describe('a campaign with a linked character', () => {
  it('clearing a jam is the Meat Action, a jam that was not there costs nothing, and an ambush lowers the live HP', async () => {
    const s = await scene();
    const charId = randomUUID();
    const now = new Date().toISOString();
    db.getDatabase().prepare('INSERT INTO characters (id, name, role, data, campaign_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(charId, '[EXAMPLE] V', 'Netrunner', JSON.stringify({ name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4 }), s.id, now, now);
    const weapon = randomUUID();
    db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, 'weapons:x', '[EXAMPLE] Pistol', 'weapons', '{"type":"ranged"}', 1, NULL, ?, 1, NULL)`).run(weapon, charId, now);
    const clear = () => request(app).post('/api/game/clear-jam').send({ campaign_id: s.id, inventory_id: weapon });
    expect((await clear()).body.was_jammed).toBe(false);
    expect((await run(s.id)).turn_action).toBeUndefined();
    db.getDatabase().prepare("UPDATE character_inventory SET item_data = '{\"type\":\"ranged\",\"jammed\":true}' WHERE id = ?").run(weapon);
    expect((await clear()).body.was_jammed).toBe(true);
    expect((await run(s.id)).turn_action).toBe('meat');

    await netrunningService.saveArchitecture(s.id, 'deep', [
      { level: '0', floor_type: 'empty', ice: [] },
      { level: '1', floor_type: 'black_ice', ice: [{ name: SYN_ICE.wisp.name, type: 'wisp', status: 'active', ...synIceNodeStats('wisp') }] },
    ]);
    await netrunningService.jackOutUnsafe(s.id);
    await next(s.id);
    await next(s.id);
    await expect(netrunningService.jackIn(s.id, 'deep')).rejects.toMatchObject({ statusCode: 409 }); // the kit is checked now
    installKit(db, charId);
    db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, ?, ?, 'programs', '{}', 1, NULL, ?, 1, NULL)`).run(randomUUID(), charId, `programs:${SYN_PROGRAM_CYBERDECK.name}`, SYN_PROGRAM_CYBERDECK.name, now);
    await netrunningService.jackIn(s.id, 'deep');
    const dice = [2, 9, 6];
    await netrunningService.navigateToFloor(s.id, 1, () => dice.shift()!);
    expect((await request(app).get(`/api/game/combat-status/${s.id}`)).body.hp.current).toBe(34);
  });
});

describe('the tracker and the run share the Turn', () => {
  it('Initiative rolled through the route starts Round 1 in the NET', async () => {
    const s = await scene();
    await request(app).post(`/api/game/encounter/${s.id}/end`).send({});
    await netrunningService.takeMeatAction(s.id);
    await request(app).post('/api/game/encounter').send({ campaign_id: s.id });
    expect((await request(app).post(`/api/game/encounter/${s.id}/initiative`).send({})).status).toBe(200);
    expect(await run(s.id)).toMatchObject({ turn_number: 2, net_actions_remaining: 3 });
  });

  it('next-turn past the end of the Round gives the NET Actions back', async () => {
    const s = await scene();
    await netrunningService.useAbility(s.id, 'cloak');
    expect((await next(s.id)).status).toBe(200);
    expect(await run(s.id)).toMatchObject({ turn_number: 1, net_actions_remaining: 2 });
    expect((await next(s.id)).body.encounter.round).toBe(2);
    expect(await run(s.id)).toMatchObject({ turn_number: 2, net_actions_remaining: 3 });
  });

  it.each(['patch', 'delete'] as const)('%s of the last NPC on its Turn does the same', async (method) => {
    const s = await scene();
    await netrunningService.useAbility(s.id, 'cloak');
    await next(s.id);
    const res = await request(app)[method](`/api/game/encounter/${s.id}/combatants/${s.npc}`).send(method === 'patch' ? { defeated: true } : undefined);
    expect(res.status).toBe(method === 'patch' ? 200 : 204);
    expect(await run(s.id)).toMatchObject({ turn_number: 2, net_actions_remaining: 3 });
  });

  it('the GM reads met Black ICE on top of the queue and what the Turn went to', async () => {
    const s = await scene();
    await netrunningService.takeMeatAction(s.id);
    vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
    vi.spyOn(llmClient, 'completeStream').mockImplementation((_sys, _usr, onChunk) => ({
      promise: new Promise((resolve) => { setImmediate(() => { onChunk('ok'); resolve({ inputTokens: 1, outputTokens: 1 }); }); }), abort: vi.fn(),
    }));
    const build = vi.spyOn(chatService, 'buildSystemPrompt');
    const session = (await request(app).post('/api/sessions/start').send({ campaign_id: s.id })).body.id as string;
    await request(app).post(`/api/chat/${s.id}/message`).send({ session_id: session, content: 'Who acts?' });
    const world = JSON.parse(build.mock.calls[0][3] as string) as { combat: { queue: Array<{ name: string; initiative: number }> }; netrun: { turn_action: string } };
    expect(world.combat.queue.map((q) => q.initiative)).toEqual([16, 15, 8]);
    expect(world.combat.queue[0].name).toBe(SYN_ICE.skunk.name);
    expect(JSON.stringify(world)).toContain('"turn_action":"meat"');
  });

  it('a run that ended since its last message: the end of the log, once (#568)', async () => {
    const s = await scene();
    vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
    vi.spyOn(llmClient, 'completeStream').mockImplementation((_sys, _usr, onChunk) => ({
      promise: new Promise((resolve) => { setImmediate(() => { onChunk('ok'); resolve({ inputTokens: 1, outputTokens: 1 }); }); }), abort: vi.fn(),
    }));
    const build = vi.spyOn(chatService, 'buildSystemPrompt');
    const session = (await request(app).post('/api/sessions/start').send({ campaign_id: s.id })).body.id as string;
    const say = async () => {
      build.mockClear();
      await request(app).post(`/api/chat/${s.id}/message`).send({ session_id: session, content: 'What now?' });
      await new Promise((r) => setTimeout(r, 5));
      return (JSON.parse(build.mock.calls[0][3] as string) as { netrun_ended?: { outcome: string; log: string[] } }).netrun_ended;
    };
    expect(await say()).toBeUndefined();
    await netrunningService.jackOutUnsafe(s.id);
    expect(await say()).toMatchObject({ outcome: 'unsafe', log: expect.arrayContaining(['Jacked out (unsafe).']) });
    expect(await say()).toBeUndefined();
  });

  it('a cyberdeck that still burns after the run: only the fire, until it is out (#569)', async () => {
    const s = await scene();
    vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
    vi.spyOn(llmClient, 'completeStream').mockImplementation((_sys, _usr, onChunk) => ({
      promise: new Promise((resolve) => { setImmediate(() => { onChunk('ok'); resolve({ inputTokens: 1, outputTokens: 1 }); }); }), abort: vi.fn(),
    }));
    const build = vi.spyOn(chatService, 'buildSystemPrompt');
    const session = (await request(app).post('/api/sessions/start').send({ campaign_id: s.id })).body.id as string;
    const say = async () => {
      build.mockClear();
      await request(app).post(`/api/chat/${s.id}/message`).send({ session_id: session, content: 'What now?' });
      return (JSON.parse(build.mock.calls[0][3] as string) as { netrun_state?: unknown }).netrun_state;
    };
    const fire = { type: 'cyberdeck_fire', value: 2, source: 'ice-0-0' };
    const ws = await readJson<WorldState>(file(s.id), {} as WorldState, getDataDir());
    ws.netrun_state!.status_effects = [{ type: 'slide_penalty', value: 2, source: 'ice-0-1' }, fire as never];
    await writeJsonAtomic(file(s.id), ws);
    await netrunningService.jackOutUnsafe(s.id);
    expect(await say()).toEqual({ active: false, status_effects: [fire] });
    expect((await request(app).get(`/api/game/combat-status/${s.id}`)).body.on_fire).toBe(true);
    expect((await request(app).post(`/api/netrunning/extinguish-fire/${s.id}`).send({})).status).toBe(200);
    expect(await say()).toBeUndefined();
  });
});
