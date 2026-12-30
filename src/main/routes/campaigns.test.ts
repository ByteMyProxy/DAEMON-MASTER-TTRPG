import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, combatService, gameDataService, inventoryService } from '../server.js';
import { readJson, writeJsonAtomic } from '../utils/json.js';
import { getDataDir } from '../utils/dataDir.js';
import type { WorldState } from '../../shared/types/session.js';
import type { RngFn } from '../../shared/dice/index.js';
import { writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { npcAttacksPlayer } from '../services/combat/__fixtures__/encounter.js';
import { isValidUUID } from '../../shared/utils/uuid.js';

/** world-state.json path of a campaign; only a v4 UUID may reach a campaign path (the route-layer rule). */
function campaignWsPath(campaignId: string): string {
  if (!isValidUUID(campaignId)) throw new Error('campaign id must be a UUID');
  return path.join(getDataDir(), 'campaigns', campaignId, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- campaignId checked by isValidUUID on the line above
}

// Set test environment to prevent server from listening
process.env.NODE_ENV = 'test';

// #255: the synthetic Core catalog in this file's DATA_DIR. File scope, so it runs before every describe-level hook.
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'));
  gameDataService.reloadGameData();
});

describe('Campaign API - security', () => {
  it('sets security headers', async () => {
    const res = await request(app).get('/health');

    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
  });

  it('safely stores SQL injection in campaign names', async () => {
    const malicious = "'; DROP TABLE campaigns; --";
    const res = await request(app)
      .post('/api/campaigns')
      .send({ name: malicious, tone: 'gritty' });

    expect(res.status).toBe(201);
    expect(res.body.name).toBe(malicious);

    // Verify API still works
    const listRes = await request(app).get('/api/campaigns');
    expect(listRes.status).toBe(200);
  });

  it('rejects missing campaign name', async () => {
    const res = await request(app)
      .post('/api/campaigns')
      .send({ tone: 'gritty' });

    expect(res.status).toBe(400);
  });

  it('rejects invalid tone', async () => {
    const res = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Test', tone: 'invalid-tone' });

    expect(res.status).toBe(400);
  });

  it('rejects oversized tone strings', async () => {
    const res = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Test', tone: 'a'.repeat(21) });

    expect(res.status).toBe(400);
  });
});

describe('Campaign API - CRUD', () => {
  it('creates a campaign', async () => {
    const res = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Test Campaign', tone: 'neon-noir' });

    expect(res.status).toBe(201);
    expect(res.body.id).toBeTruthy();
    expect(res.body.name).toBe('Test Campaign');
    expect(res.body.tone).toBe('neon-noir');
  });

  it('lists campaigns', async () => {
    await request(app)
      .post('/api/campaigns')
      .send({ name: 'Campaign 1', tone: 'gritty' });

    const res = await request(app).get('/api/campaigns');

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);
  });

  it('gets campaign by id', async () => {
    const createRes = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Get Me', tone: 'heroic' });

    const res = await request(app).get(`/api/campaigns/${createRes.body.id}`);

    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Get Me');
  });

  it('returns 400 for invalid UUID format', async () => {
    const res = await request(app).get('/api/campaigns/nonexistent-id');

    expect(res.status).toBe(400);
  });

  it('returns 404 for nonexistent campaign with valid UUID', async () => {
    const res = await request(app).get('/api/campaigns/00000000-0000-4000-8000-000000000000');

    expect(res.status).toBe(404);
  });

  it('deletes a campaign', async () => {
    const createRes = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Delete Me', tone: 'survival' });

    const deleteRes = await request(app)
      .delete(`/api/campaigns/${createRes.body.id}`);

    expect(deleteRes.status).toBe(204);
  });

  it('activates a campaign', async () => {
    const createRes = await request(app)
      .post('/api/campaigns')
      .send({ name: 'Activate Me', tone: 'gritty' });

    const activateRes = await request(app)
      .post(`/api/campaigns/${createRes.body.id}/activate`);

    expect(activateRes.status).toBe(200);
    expect(activateRes.body.success).toBe(true);

    const activeRes = await request(app).get('/api/campaigns/active/current');
    expect(activeRes.status).toBe(200);
    expect(activeRes.body.name).toBe('Activate Me');
  });
});

describe('Health check', () => {
  it('returns ok', async () => {
    const res = await request(app).get('/health');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });
});

// Export uses the 5/min export limiter: this block makes 5 exports, each with a distinct name
// (the route dedups same-name exports within 60s).
describe('Campaign API - export-character', () => {
  const runTag = Date.now().toString(36);

  async function campaignWithCharacter(name: string, overrides: Record<string, unknown> = {}): Promise<string> {
    const createRes = await request(app).post('/api/campaigns').send({ name: `Export ${name}`, tone: 'gritty' });
    expect(createRes.status).toBe(201);
    const campaignId = createRes.body.id as string;
    const wsPath = campaignWsPath(campaignId);
    const state = await readJson<WorldState>(wsPath, {} as WorldState);
    state.character = {
      name,
      role: 'Solo',
      stats: { INT: 5, REF: 7, DEX: 6, TECH: 5, COOL: 6, WILL: 6, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
      hp: { current: 35, max: 35 },
      armor: { head_sp: { current: 11, max: 11 }, body_sp: { current: 11, max: 11 } },
      critical_injuries: [],
      ...overrides,
    } as WorldState['character'];
    await writeJsonAtomic(wsPath, state);
    return campaignId;
  }

  async function worldCharacter(campaignId: string) {
    const wsPath = campaignWsPath(campaignId);
    return (await readJson<WorldState>(wsPath, {} as WorldState)).character;
  }

  const always = (n: number): RngFn => () => n;

  it('round-trip: critical hit + death save, then export succeeds without the running penalty', async () => {
    const name = `Crit Saver ${runTag}`;
    // #570: a STAT lowered for an hour stays behind too; the library's strict schema knows no such field
    const campaignId = await campaignWithCharacter(name, { timed_penalties: [{ stat: 'REF', value: 2, source: 'net/ice-0-0', label: '[EXAMPLE] Liche' }],
      // #584: one a trap causes for a minute too
      critical_injuries: [{ name: '[EXAMPLE] Dull Eye', effect: '', body_part: 'head', treated: false, until: { encounter: 'e', round: 21 } }],
    });
    // Every die rolls 6: 8d6 = 48 vs SP 11 takes HP 35 to 0 and rolls a critical injury.
    const attack = await npcAttacksPlayer(combatService, campaignId, { stat: 6, skill: 6 }, { weaponDamage: '8d6', dv: 10, location: 'body' }, always(6));
    expect(attack.hp_after).toBe(0);
    expect(attack.critical_injuries).toBeDefined();
    await combatService.deathSave(campaignId, always(10));

    const before = await worldCharacter(campaignId);
    const res = await request(app).post(`/api/campaigns/${campaignId}/export-character`);
    expect(res.status).toBe(201);
    expect(res.body.data.name).toBe(name);
    expect(res.body.data).not.toHaveProperty('death_save_penalty');
    expect(res.body.data).not.toHaveProperty('timed_penalties');
    expect(res.body.data.critical_injuries.map((i: { name: string }) => i.name))
      .toEqual(attack.critical_injuries!.map((i) => i.name));
    expect(res.body.data.death_save ?? 0).toBeLessThanOrEqual(6);
    // The campaign copy is untouched: only the exported copy is reset/clamped.
    expect(await worldCharacter(campaignId)).toEqual(before);
  });

  it('round-trip: a failed Death Save after many others, then the export is a living copy', async () => {
    const name = `Sixty Saves ${runTag}`;
    const campaignId = await campaignWithCharacter(name, { hp: { current: 0, max: 35 }, death_save_penalty: 50 });
    await combatService.deathSave(campaignId, always(10));
    const res = await request(app).post(`/api/campaigns/${campaignId}/export-character`);
    expect(res.status).toBe(201);
    for (const key of ['death_save_penalty', 'dead', 'unconscious']) expect(res.body.data).not.toHaveProperty(key); // #531
    expect((await worldCharacter(campaignId))?.dead).toMatchObject({ cause: 'death_save' });
    expect(res.body.data.death_save ?? 0).toBeLessThanOrEqual(6);
  });

  it('clamps a legacy death_save above BODY to BODY on export (13 with BODY 6 => 6)', async () => {
    const campaignId = await campaignWithCharacter(`Legacy Save ${runTag}`, { death_save: 13 });
    const res = await request(app).post(`/api/campaigns/${campaignId}/export-character`);
    expect(res.status).toBe(201);
    expect(res.body.data.death_save).toBe(6);
    expect((await worldCharacter(campaignId))?.death_save).toBe(13);
  });

  // #473: a legacy campaign (no character row) seeds in payload mode: the exported money is the real balance.
  it('a legacy export keeps the exported money', async () => {
    const campaignId = await campaignWithCharacter(`Legacy Money ${runTag}`, {
      money: 1234, gear: [{ name: 'Pocket Lamp', cost: 0, category: 'Tools' }],
    });
    const res = await request(app).post(`/api/campaigns/${campaignId}/export-character`);
    expect(res.status).toBe(201);
    expect(res.body.data.money).toBe(1234);
    expect(inventoryService.getBalance(res.body.id)).toBe(1234);
    const rows = inventoryService.getInventory(res.body.id);
    expect(rows.map(r => [r.item_key, r.purchase_price])).toEqual([['gear:Pocket Lamp', null]]);
  });

  it('accepts death_save 14 with BODY 14', async () => {
    const campaignId = await campaignWithCharacter(`Body Fourteen ${runTag}`, {
      stats: { INT: 5, REF: 7, DEX: 6, TECH: 5, COOL: 6, WILL: 6, LUCK: 5, MOVE: 5, BODY: 14, EMP: 5 },
      hp: { current: 60, max: 60 },
      death_save: 14,
    });
    const res = await request(app).post(`/api/campaigns/${campaignId}/export-character`);
    expect(res.status).toBe(201);
    expect(res.body.data.death_save).toBe(14);
  });
});
