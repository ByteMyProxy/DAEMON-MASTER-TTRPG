// #468 Phase 3 (plan .omc/02_plans/resolved/issue-468.md): modifier lists on /attack and /roll.
// Situational rows come from the synthetic catalog (invented [EXAMPLE] data, RTG policy).
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, gameDataService } from '../server.js';
import { writeJsonAtomic } from '../utils/json.js';
import { getDataDir } from '../utils/dataDir.js';
import { atDv, SYN_SITUATIONAL, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { isValidUUID } from '../../shared/utils/uuid.js';
import type { WorldState } from '../../shared/types/session.js';

process.env.NODE_ENV = 'test';

beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'));
  gameDataService.reloadGameData();
});

const GLARE = SYN_SITUATIONAL[1]; // value -2
const MANUAL = { source: 'manual', label: '[EXAMPLE] Bad footing', value: -1 };

/** total minus the dice equals stat + skill + the applied sum. */
function poolBase(body: { total: number; d10Roll: number; explodingD10?: number; penaltyD10?: number }): number {
  return body.total - body.d10Roll - (body.explodingD10 ?? 0) + (body.penaltyD10 ?? 0);
}

async function attackSetup(): Promise<{ cId: string; encounterId: string; playerId: string; npcId: string }> {
  const res = await request(app).post('/api/campaigns').send({ name: '[EXAMPLE] Modifiers', tone: 'gritty' });
  expect(res.status).toBe(201);
  const cId = res.body.id as string;
  if (!isValidUUID(cId)) throw new Error('campaign id must be a UUID');
  const state: WorldState = {
    character: {
      name: 'V', role: 'Solo',
      stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
      hp: { current: 40, max: 40 },
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 11, max: 11 } },
      skills: [{ name: 'Handgun', level: 6, stat: 'REF' }],
      death_save: 6, critical_injuries: [],
    },
    npcs: [], locations: [], facts: [],
    reputation: { base: 0, faction_modifiers: {} },
    corpo_heat: { level: 0, decay: 0.1, sources: [] },
  };
  await writeJsonAtomic(path.join(getDataDir(), 'campaigns', cId, 'world-state.json'), state); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- cId checked by isValidUUID above
  const enc = await request(app).post('/api/game/encounter').send({ campaign_id: cId });
  expect([200, 201]).toContain(enc.status);
  const player = enc.body.encounter.combatants.find((c: { kind: string }) => c.kind === 'player');
  const npc = await request(app).post(`/api/game/encounter/${cId}/combatants`)
    .send({ name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 6 }, hp_max: 30 });
  expect(npc.status).toBe(201);
  return { cId, encounterId: enc.body.encounter.id, playerId: player.id, npcId: npc.body.combatant.id };
}

describe('Game API roll modifiers (#468)', () => {
  it('POST /api/game/roll applies a modifier list and echoes applied_modifiers (catalog value wins)', async () => {
    const res = await request(app).post('/api/game/roll').send({
      stat: 6, skill: 4, dv: 9,
      modifiers: [{ source: 'situational', name: GLARE.name.toLowerCase(), value: 9 }, MANUAL],
    });
    expect(res.status).toBe(200);
    expect(res.body.applied_modifiers).toEqual([
      { source: 'situational', label: GLARE.name, value: -2 },
      MANUAL,
    ]);
    expect(res.body.modifier).toBe(-3);
    expect(poolBase(res.body)).toBe(6 + 4 - 3);
    expect(res.body.success).toBe(res.body.total > 9);
  });

  it('POST /api/game/roll without modifiers echoes an empty list', async () => {
    const res = await request(app).post('/api/game/roll').send({ stat: 6, skill: 4, dv: 9 });
    expect(res.status).toBe(200);
    expect(res.body.applied_modifiers).toEqual([]);
    expect(poolBase(res.body)).toBe(10);
  });

  it('POST /api/game/attack applies a modifier list on the attacker and echoes the terms after aimed', async () => {
    const { cId, encounterId, playerId, npcId } = await attackSetup();
    const res = await request(app).post('/api/game/attack').send({
      campaign_id: cId, encounter_id: encounterId, attacker_id: playerId, target_id: npcId,
      weapon_damage: '2d6', weapon_skill: 'Handgun', distance: atDv(13), weapon_type: 'Pistol', location: 'head', modifiers: [MANUAL],
    });
    expect(res.status).toBe(200);
    expect(res.body.attack.applied_modifiers).toEqual([{ source: 'aimed', label: 'Aimed Shot', value: -8 }, MANUAL]);
    expect(res.body.attack.modifier).toBe(-9);
    const a = res.body.attack;
    expect(a.rollResult - a.d10Roll - (a.explodingD10 ?? 0) + (a.penaltyD10 ?? 0)).toBe(8 + 6 - 9);
  });

  it('an unknown situational name answers 400 with fixed text on /roll and /attack (never 500)', async () => {
    const unknown = [{ source: 'situational', name: '[EXAMPLE] Not in catalog' }];
    const roll = await request(app).post('/api/game/roll').send({ stat: 6, skill: 4, dv: 9, modifiers: unknown });
    expect(roll.status).toBe(400);
    expect(roll.body).toEqual({ error: 'Unknown situational modifier' });

    const { cId, encounterId, playerId, npcId } = await attackSetup();
    const attack = await request(app).post('/api/game/attack').send({
      campaign_id: cId, encounter_id: encounterId, attacker_id: playerId, target_id: npcId,
      weapon_damage: '2d6', weapon_skill: 'Handgun', distance: atDv(13), weapon_type: 'Pistol', modifiers: unknown,
    });
    expect(attack.status).toBe(400);
    expect(attack.body).toEqual({ error: 'Unknown situational modifier' });
  });

  it('out-of-range, too many, duplicate or derived-source terms answer 400 with fixed text', async () => {
    const cases: unknown[] = [
      [{ ...MANUAL, value: 11 }],
      Array.from({ length: 13 }, () => ({ ...MANUAL, value: 0 })),
      [{ source: 'situational', name: GLARE.name }, { source: 'situational', name: GLARE.name.toUpperCase() }],
      [{ source: 'gm', label: '[EXAMPLE] GM', value: 11 }],
      [{ source: 'gm', label: '[EXAMPLE] GM', value: -10 }, { source: 'gm', label: '[EXAMPLE] GM2', value: -10 }, { ...MANUAL, value: -1 }],
      [{ source: 'aimed', label: 'Aimed Shot', value: -8 }],
      [{ source: 'program', label: '[EXAMPLE] Program', value: 1 }],
      'x',
    ];
    for (const modifiers of cases) {
      const res = await request(app).post('/api/game/roll').send({ stat: 6, skill: 4, dv: 9, modifiers });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'Invalid modifiers' });
    }
  });

  it('#471: /roll accepts a gm term (manual rules) and answers without success when no DV is sent', async () => {
    const smoke = { source: 'gm', label: '[EXAMPLE] Smoke', value: -2 };
    const res = await request(app).post('/api/game/roll').send({ stat: 6, skill: 4, dv: 9, modifiers: [smoke] });
    expect(res.status).toBe(200);
    expect(res.body.applied_modifiers).toEqual([smoke]);
    expect(res.body.modifier).toBe(-2);
    expect(poolBase(res.body)).toBe(6 + 4 - 2);
    expect(typeof res.body.success).toBe('boolean');

    const free = await request(app).post('/api/game/roll').send({ stat: 6, skill: 4 });
    expect(free.status).toBe(200);
    expect(Object.hasOwn(free.body, 'success')).toBe(false);
    expect(poolBase(free.body)).toBe(10);
  });

  it('#471: dv 0, -1 or a string answers 400 with fixed text', async () => {
    for (const dv of [0, -1, 'x']) {
      const res = await request(app).post('/api/game/roll').send({ stat: 6, skill: 4, dv });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'dv must be a positive number' });
    }
  });

  it('#471: /attack still refuses a gm term', async () => {
    const { cId, encounterId, playerId, npcId } = await attackSetup();
    const res = await request(app).post('/api/game/attack').send({
      campaign_id: cId, encounter_id: encounterId, attacker_id: playerId, target_id: npcId,
      weapon_damage: '2d6', weapon_skill: 'Handgun', distance: atDv(13), weapon_type: 'Pistol', modifiers: [{ source: 'gm', label: '[EXAMPLE] Smoke', value: -2 }],
    });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Invalid modifiers' });
  });

  it('the removed /roll `modifier` field answers 400 with fixed text', async () => {
    const res = await request(app).post('/api/game/roll').send({ stat: 6, skill: 4, dv: 9, modifier: 2 });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'modifier is replaced by modifiers' });
  });
});
