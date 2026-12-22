// #469 Phase 3 (plan .omc/02_plans/resolved/issue-469.md): Initiative and next-turn routes. Invented [EXAMPLE] data only.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, gameDataService, encounterService, combatService } from '../server.js';
import { writeJsonAtomic } from '../utils/json.js';
import { getDataDir } from '../utils/dataDir.js';
import { writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { isValidUUID } from '../../shared/utils/uuid.js';
import { initiativeRef } from '../../shared/combat/rules.js';
import type { WorldState } from '../../shared/types/session.js';
import type { EncounterView } from '../../shared/types/combat.js';

process.env.NODE_ENV = 'test';

beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'));
  gameDataService.reloadGameData();
});

afterEach(() => { vi.restoreAllMocks(); });

const STATS = { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 };

function worldState(character: Record<string, unknown> | undefined): WorldState {
  return {
    ...(character ? { character } : {}),
    npcs: [], locations: [], facts: [],
    reputation: { base: 0, faction_modifiers: {} },
    corpo_heat: { level: 0, decay: 0.1, sources: [] },
  } as unknown as WorldState;
}

function characterWith(stats: Record<string, number>): Record<string, unknown> {
  return {
    name: '[EXAMPLE] V', role: 'Solo', stats,
    hp: { current: 40, max: 40 },
    armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 11, max: 11 } },
    skills: [{ name: 'Evasion', level: 2, stat: 'DEX' }],
    death_save: 6, critical_injuries: [],
  };
}

async function writeState(id: string, character: Record<string, unknown> | undefined): Promise<void> {
  if (!isValidUUID(id)) throw new Error('campaign id must be a UUID');
  await writeJsonAtomic(path.join(getDataDir(), 'campaigns', id, 'world-state.json'), worldState(character)); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- id checked by isValidUUID above
}

async function campaign(stats: Record<string, number> | null = STATS): Promise<string> {
  const res = await request(app).post('/api/campaigns').send({ name: '[EXAMPLE] Initiative', tone: 'gritty' });
  expect(res.status).toBe(201);
  const id = res.body.id as string;
  if (stats) await writeState(id, characterWith(stats));
  return id;
}

async function start(cId: string): Promise<EncounterView> {
  const res = await request(app).post('/api/game/encounter').send({ campaign_id: cId });
  expect([200, 201]).toContain(res.status);
  return res.body.encounter as EncounterView;
}

async function addNpc(cId: string, body: Record<string, unknown> = {}): Promise<{ id: string; initiative: number | null }> {
  const res = await request(app).post(`/api/game/encounter/${cId}/combatants`)
    .send({ name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 6 }, hp_max: 30, ...body });
  expect(res.status).toBe(201);
  return { id: res.body.combatant.id as string, initiative: res.body.combatant.initiative as number | null };
}

const roll = (cId: string, body: Record<string, unknown> = {}) =>
  request(app).post(`/api/game/encounter/${cId}/initiative`).send(body);

const next = (cId: string, body: Record<string, unknown>) =>
  request(app).post(`/api/game/encounter/${cId}/next-turn`).send(body);

const turnOf = (e: EncounterView) => ({ expected_active_id: e.active_combatant_id, expected_version: e.turn_version });

describe('Initiative routes (#469)', () => {
  it('reload keeps the queue, round, active combatant and version (real CSPRNG)', async () => {
    const cId = await campaign();
    await start(cId);
    await addNpc(cId, { name: '[EXAMPLE] Ganger A' });
    await addNpc(cId, { name: '[EXAMPLE] Ganger B', stats: { REF: 4 } });
    const rolled = await roll(cId);
    expect(rolled.status).toBe(200);
    let view = rolled.body.encounter as EncounterView;
    expect(view.round).toBe(1);
    expect(view.order).toHaveLength(3);
    expect(view.active_combatant_id).toBe(view.order[0]);
    for (let i = 0; i < 2; i++) {
      const res = await next(cId, turnOf(view));
      expect(res.status).toBe(200);
      view = res.body.encounter as EncounterView;
    }
    expect(view.active_combatant_id).toBe(view.order[2]);
    const reloaded = (await request(app).get(`/api/game/encounter/${cId}`)).body.encounter as EncounterView;
    expect(reloaded.order).toEqual(view.order);
    expect(reloaded.round).toBe(view.round);
    expect(reloaded.active_combatant_id).toBe(view.active_combatant_id);
    expect(reloaded.turn_version).toBe(view.turn_version);
    for (const c of reloaded.combatants) expect(typeof c.initiative).toBe('number');
    // the player row keeps its stored Initiative and record through the live world-state merge
    const player = reloaded.combatants.find((c) => c.kind === 'player');
    expect(player?.initiative_roll?.ref).toBe(8);
  });

  it('routes pass no rng or registry (S1); rng/seed body keys are ignored', async () => {
    const cId = await campaign();
    await start(cId);
    const addSpy = vi.spyOn(encounterService, 'addNpc');
    await addNpc(cId);
    expect(addSpy).toHaveBeenCalledTimes(1);
    expect(addSpy.mock.calls[0].length).toBe(2);
    const rollSpy = vi.spyOn(encounterService, 'rollInitiative');
    const res = await roll(cId, { rng: 'x', seed: 4 });
    expect(res.status).toBe(200);
    expect(rollSpy).toHaveBeenCalledTimes(1);
    expect(rollSpy.mock.calls[0].length).toBe(2);
  });

  it('next-turn: CAS 409, not rolled 409, strict body 400s', async () => {
    const cId = await campaign();
    const enc = await start(cId);
    const notRolled = await next(cId, turnOf(enc));
    expect(notRolled.status).toBe(409);
    expect(notRolled.body).toEqual({ error: 'Initiative has not been rolled' });

    await addNpc(cId);
    const view = (await roll(cId)).body.encounter as EncounterView;
    const ok = await next(cId, turnOf(view));
    expect(ok.status).toBe(200);
    const stale = await next(cId, turnOf(view));
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({ error: 'The turn has already changed' });

    const missing = [{}, { expected_active_id: view.active_combatant_id }, { expected_version: view.turn_version }];
    for (const body of missing) {
      const res = await next(cId, body);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'expected_active_id and expected_version are required' });
    }
    const badId = await next(cId, { expected_active_id: 'x', expected_version: 1 });
    expect(badId.status).toBe(400);
    expect(badId.body).toEqual({ error: 'Invalid expected_active_id' });
    for (const v of [-1, 1.5, '3', 2147483648, null]) {
      const res = await next(cId, { expected_active_id: null, expected_version: v });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'expected_version must be a non-negative integer' });
    }
    const after = (await request(app).get(`/api/game/encounter/${cId}`)).body.encounter;
    for (const extra of [{ round: 5 }, { active_combatant_id: after.active_combatant_id }, { rng: 1 }]) {
      const res = await next(cId, { ...turnOf(after), ...extra });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'Invalid next-turn request' });
    }
    const unchanged = (await request(app).get(`/api/game/encounter/${cId}`)).body.encounter;
    expect(unchanged.turn_version).toBe(after.turn_version);
  });

  it('an NPC without REF is added unrolled; Initiative then refuses 409 with fixed text', async () => {
    const cId = await campaign();
    await start(cId);
    const npc = await addNpc(cId, { stats: { DEX: 6 } });
    expect(npc.initiative).toBeNull();
    const res = await roll(cId);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'Combatant has no REF for Initiative' });
  });

  it('a world-state character without REF refuses 409 (no default REF)', async () => {
    const { REF: _ref, ...noRef } = STATS;
    const cId = await campaign(noRef);
    await start(cId);
    const res = await roll(cId);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'Combatant has no REF for Initiative' });
  });

  it('no world-state character: 400 while the player row is unrolled; an NPC-only roll proceeds', async () => {
    const cId = await campaign();
    await start(cId);
    await writeState(cId, undefined);
    const refused = await roll(cId);
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({ error: 'No character in campaign' });

    const cId2 = await campaign();
    await start(cId2);
    expect((await roll(cId2)).status).toBe(200);
    const npc = await addNpc(cId2, { stats: { DEX: 6 } });
    const patched = await request(app).patch(`/api/game/encounter/${cId2}/combatants/${npc.id}`).send({ stats: { REF: 5 } });
    expect(patched.status).toBe(200);
    await writeState(cId2, undefined);
    const npcOnly = await roll(cId2);
    expect(npcOnly.status).toBe(200);
    const row = (npcOnly.body.encounter as EncounterView).combatants.find((c) => c.id === npc.id);
    expect(typeof row?.initiative).toBe('number');
  });

  it('foreign campaign: initiative and next-turn answer 404, campaign A unchanged (S5)', async () => {
    const a = await campaign();
    await start(a);
    await addNpc(a);
    const view = (await roll(a)).body.encounter as EncounterView;
    const b = await campaign();
    const init = await roll(b);
    expect(init.status).toBe(404);
    const nt = await next(b, turnOf(view));
    expect(nt.status).toBe(404);
    const after = (await request(app).get(`/api/game/encounter/${a}`)).body.encounter as EncounterView;
    expect(after.turn_version).toBe(view.turn_version);
    expect(after.active_combatant_id).toBe(view.active_combatant_id);
  });

  it('turn fields in add combatant are refused 400 Invalid combatant', async () => {
    const cId = await campaign();
    await start(cId);
    for (const extra of [{ initiative: 20 }, { round: 3 }]) {
      const res = await request(app).post(`/api/game/encounter/${cId}/combatants`)
        .send({ name: '[EXAMPLE] Ganger', stats: { REF: 6 }, hp_max: 30, ...extra });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'Invalid combatant' });
    }
  });

  it('request modifiers apply to the player roll only; a gm source is refused', async () => {
    const cId = await campaign();
    await start(cId);
    await addNpc(cId);
    const term = { source: 'manual', label: '[EXAMPLE] Ambushed', value: -2 };
    const res = await roll(cId, { modifiers: [term] });
    expect(res.status).toBe(200);
    const view = res.body.encounter as EncounterView;
    expect(view.combatants.find((c) => c.kind === 'player')?.initiative_roll?.applied_modifiers).toEqual([term]);
    expect(view.combatants.find((c) => c.kind === 'npc')?.initiative_roll?.applied_modifiers).toEqual([]);

    const cId2 = await campaign();
    await start(cId2);
    for (const source of ['gm', 'program']) {
      const bad = await roll(cId2, { modifiers: [{ source, label: '[EXAMPLE] Smoke', value: -2 }] });
      expect(bad.status).toBe(400);
      expect(bad.body).toEqual({ error: 'Invalid modifiers' });
    }
  });

  it('initiativeRef and the player STAT reader share the REF rule', () => {
    const read = (stats: unknown) => (combatService as unknown as {
      playerStat(s: WorldState, k: 'REF'): number | null;
    }).playerStat({ character: { stats } } as unknown as WorldState, 'REF');
    for (const stats of [{ REF: 7 }, { REF: 1 }, { REF: 20 }, { REF: 0 }, { REF: 21 }, { REF: '7' }, { REF: 7.5 }, Object.create({ REF: 7 }), {}]) {
      expect(initiativeRef(stats)).toBe(read(stats));
    }
  });
});
