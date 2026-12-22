// #649: NPC weapon quality / armor penalty fields and the NPC clear-jam route. Invented [EXAMPLE] data only.
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, encounterService, gameDataService } from '../server.js';
import { writeJsonAtomic } from '../utils/json.js';
import { getDataDir } from '../utils/dataDir.js';
import { writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { isValidUUID } from '../../shared/utils/uuid.js';
import type { WorldState } from '../../shared/types/session.js';

process.env.NODE_ENV = 'test';

beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'));
  gameDataService.reloadGameData();
});

async function campaign(withCharacter = true): Promise<string> {
  const res = await request(app).post('/api/campaigns').send({ name: '[EXAMPLE] Encounter', tone: 'gritty' });
  expect(res.status).toBe(201);
  const id = res.body.id as string;
  if (!isValidUUID(id)) throw new Error('campaign id must be a UUID');
  if (withCharacter) {
    const state: WorldState = {
      character: {
        name: 'V', role: 'Solo',
        stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
        hp: { current: 40, max: 40 },
        armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 11, max: 11 } },
        skills: [{ name: 'Handgun', level: 5, stat: 'REF' }, { name: 'Evasion', level: 2, stat: 'DEX' }],
        death_save: 6, critical_injuries: [],
      },
      npcs: [], locations: [], facts: [],
      reputation: { base: 0, faction_modifiers: {} },
      corpo_heat: { level: 0, decay: 0.1, sources: [] },
    };
    await writeJsonAtomic(path.join(getDataDir(), 'campaigns', id, 'world-state.json'), state); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- id checked by isValidUUID above
  }
  return id;
}

async function start(cId: string): Promise<{ encounterId: string; playerId: string }> {
  const res = await request(app).post('/api/game/encounter').send({ campaign_id: cId });
  expect([200, 201]).toContain(res.status);
  const player = res.body.encounter.combatants.find((c: { kind: string }) => c.kind === 'player');
  return { encounterId: res.body.encounter.id, playerId: player.id };
}

async function addNpc(cId: string, body: Record<string, unknown> = {}): Promise<string> {
  const res = await request(app).post(`/api/game/encounter/${cId}/combatants`)
    .send({ name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 6 }, hp_max: 30, ...body });
  expect(res.status).toBe(201);
  return res.body.combatant.id as string;
}

describe('NPC gear routes (#649)', () => {
  const clearPath = (cId: string, npcId: string) => `/api/game/encounter/${cId}/combatants/${npcId}/clear-jam`;

  it('add and PATCH accept the bounded fields and refuse a client-set jam', async () => {
    const cId = await campaign();
    await start(cId);
    const npcId = await addNpc(cId, { weapon_quality: { ranged: 'poor' }, armor_penalty: -2 });
    const ok = await request(app).patch(`/api/game/encounter/${cId}/combatants/${npcId}`).send({ armor_penalty: -4 });
    expect(ok.status).toBe(200);
    expect(ok.body.combatant).toMatchObject({ armor_penalty: -4, weapons: { ranged: { quality: 'poor', jammed: false } } });
    const bad = await request(app).patch(`/api/game/encounter/${cId}/combatants/${npcId}`).send({ weapons: { ranged: { quality: 'poor', jammed: true } } });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: 'Invalid combatant' });
  });

  it('clear-jam clears a stored jam and reports was_jammed', async () => {
    const cId = await campaign();
    const { encounterId } = await start(cId);
    const npcId = await addNpc(cId, { weapon_quality: { ranged: 'poor' } });
    encounterService.markNpcJammed(cId, encounterId, npcId, 'ranged');
    const res = await request(app).post(clearPath(cId, npcId)).send({ attack_kind: 'ranged' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ was_jammed: true, combatant: { id: npcId, weapons: { ranged: { quality: 'poor', jammed: false } } } });
    expect((await request(app).post(clearPath(cId, npcId)).send({ attack_kind: 'ranged' })).body.was_jammed).toBe(false);
  });

  it('clear-jam refuses a bad body, a bad id, a foreign NPC and the player row', async () => {
    const cId = await campaign();
    const { playerId } = await start(cId);
    const npcId = await addNpc(cId);
    for (const body of [{}, { attack_kind: 'brawling' }, { attack_kind: ['ranged'] }, { attack_kind: 'ranged', id: 'x' }]) {
      const res = await request(app).post(clearPath(cId, npcId)).send(body);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'attack_kind must be ranged or melee' });
    }
    expect((await request(app).post(clearPath(cId, 'nope')).send({ attack_kind: 'ranged' })).status).toBe(400);
    expect((await request(app).post(clearPath(cId, playerId)).send({ attack_kind: 'ranged' })).status).toBe(409);
    const other = await campaign();
    await start(other);
    expect((await request(app).post(clearPath(other, npcId)).send({ attack_kind: 'ranged' })).status).toBe(404);
  });
});
