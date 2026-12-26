// #655: the NPC damage route: body rules, scoping, refusals. Invented [EXAMPLE] data only.
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, db, gameDataService } from '../server.js';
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
  const res = await request(app).post('/api/campaigns').send({ name: '[EXAMPLE] NPC damage', tone: 'gritty' });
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

describe('POST /api/game/encounter/:campaignId/combatants/:combatantId/damage (#655)', () => {
  const damagePath = (cId: string, npcId: string) => `/api/game/encounter/${cId}/combatants/${npcId}/damage`;
  const ARMOR = { head: { current: 0, max: 0 }, body: { current: 11, max: 11 } };
  const npcOf = async (cId: string, npcId: string) => {
    const res = await request(app).get(`/api/game/encounter/${cId}`);
    return res.body.encounter.combatants.find((c: { id: string }) => c.id === npcId);
  };

  it('a located hit goes through SP and ablates; direct damage does not; 0 and 1000 are accepted', async () => {
    const cId = await campaign();
    await start(cId);
    const npcId = await addNpc(cId, { armor: ARMOR });
    const hit = await request(app).post(damagePath(cId, npcId)).send({ amount: 15, location: 'body', attack_kind: 'ranged' });
    expect(hit.status).toBe(200);
    expect(hit.body).toMatchObject({ hp_before: 30, hp_after: 26, damage: { sp_after_ablation: 10 } });
    const direct = await request(app).post(damagePath(cId, npcId)).send({ amount: 2 });
    expect(direct.body).toMatchObject({ hp_after: 24, damage: { kind: 'direct' } });
    expect((await request(app).post(damagePath(cId, npcId)).send({ amount: 0 })).status).toBe(200);
    expect((await request(app).post(damagePath(cId, npcId)).send({ amount: 1000 })).body.hp_after).toBe(0);
    expect(await npcOf(cId, npcId)).toMatchObject({ hp: { current: 0 }, armor: { body: { current: 10 } }, defeated: false });
  });

  it('refuses a malformed body with fixed texts and changes nothing', async () => {
    const cId = await campaign();
    await start(cId);
    const npcId = await addNpc(cId, { armor: ARMOR });
    const before = await npcOf(cId, npcId);
    const amountText = 'amount must be an integer between 0 and 1000';
    const cases: Array<[unknown, string]> = [
      [{}, amountText], [[], amountText], [{ amount: 1.5 }, amountText], [{ amount: -1 }, amountText],
      [{ amount: 1001 }, amountText], [{ amount: '5' }, amountText],
      [{ amount: 5, location: 'leg' }, 'location must be "head" or "body"'],
      [{ amount: 5, location: 'body', attack_kind: 'laser' }, 'attack_kind must be one of: ranged, thrown, melee, martial_arts, brawling'],
      [{ amount: 5, interpose_shield: true }, 'Invalid damage request'],
      [[5], 'Invalid damage request'],
    ];
    for (const [body, error] of cases) {
      const res = await request(app).post(damagePath(cId, npcId)).send(body as object);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body).toEqual({ error });
    }
    for (const url of [damagePath('nope', npcId), damagePath(cId, 'nope')]) {
      expect((await request(app).post(url).send({ amount: 5 })).status).toBe(400);
    }
    expect(await npcOf(cId, npcId)).toEqual(before);
  });

  it('another campaign and an ended encounter are 404, the player row 409', async () => {
    const cId = await campaign();
    const { playerId } = await start(cId);
    const npcId = await addNpc(cId);
    const other = await campaign();
    await start(other);
    expect((await request(app).post(damagePath(other, npcId)).send({ amount: 5 })).status).toBe(404);
    expect((await npcOf(cId, npcId)).hp.current).toBe(30);
    const player = await request(app).post(damagePath(cId, playerId)).send({ amount: 5 });
    expect(player.status).toBe(409);
    expect(player.body).toEqual({ error: 'The player combatant is edited on the character' });
    await request(app).post(`/api/game/encounter/${cId}/end`);
    const stored = () => db.getDatabase().prepare('SELECT * FROM encounter_combatants WHERE id = ?').get(npcId);
    const before = stored();
    expect(before).toBeDefined();
    expect((await request(app).post(damagePath(cId, npcId)).send({ amount: 5 })).status).toBe(404);
    expect(stored()).toEqual(before);
  });
});
