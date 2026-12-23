// Issue #286 (plan: .omc/02_plans/resolved/issue-286.md, Phase 3). Uses the app via supertest.
// Fixture: <per-file DATA_DIR>/expansions/cyberpunk-red.json with the p.725 Bulletproof Shield (10 HP).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, gameDataService, inventoryService, campaignManager } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import type { CyberpunkCharacter } from '../../shared/types/character.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';

process.env.NODE_ENV = 'test';

const SHIELD = { name: 'Bulletproof Shield', hp: 10, covers: ['body'], penalty: 0, cost: 100, availability: 'premium' };
const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const baseCharacter = {
  name: 'Shield Bearer',
  role: 'Solo',
  ...legalBuild({ BODY: 6, EMP: 5 }),
  hp: { current: 35, max: 35 },
  cyberware: [], gear: [], weapons: [],
};

beforeAll(() => {
  fs.mkdirSync(path.dirname(coreFile), { recursive: true });
  fs.writeFileSync(coreFile, JSON.stringify({ armor: [SHIELD] }));
  gameDataService.reloadGameData();
});

afterAll(() => {
  fs.rmSync(coreFile, { force: true });
  gameDataService.reloadGameData();
});

/** Campaign whose character row owns one wizard-seeded shield; equipped when `equip`. */
async function campaignWithShield(equip: boolean): Promise<{ campaignId: string; characterId: string }> {
  const data = {
    ...baseCharacter,
    armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, shield_name: 'Bulletproof Shield' },
  };
  const charRes = await request(app).post('/api/characters').send({ data });
  expect(charRes.status).toBe(201);
  const campRes = await request(app).post('/api/campaigns').send({ name: 'Shield Combat', tone: 'gritty' });
  expect(campRes.status).toBe(201);
  const campaignId = campRes.body.id as string;
  await campaignManager.assignCharacter(campaignId, data as unknown as CyberpunkCharacter, charRes.body.id as string);
  const characterId = campaignManager.getCampaignCharacterId(campaignId)!;
  expect(characterId).toBeTruthy();
  if (equip) {
    const [shield] = inventoryService.getShieldStatus(characterId).shields;
    inventoryService.setEquipped(characterId, shield.inventory_id, true);
  }
  return { campaignId, characterId };
}

describe('POST /api/game/damage interpose_shield', () => {
  it('returns the shield block and unchanged character HP', async () => {
    const { campaignId } = await campaignWithShield(true);
    const res = await request(app).post('/api/game/damage')
      .send({ campaign_id: campaignId, amount: 7, location: 'body', interpose_shield: true });
    expect(res.status).toBe(200);
    expect(res.body.hp_before).toBe(res.body.hp_after);
    expect(res.body.death_save_required).toBe(false);
    expect(res.body.shield.hp_before).toBe(10);
    expect(res.body.shield.hp_after).toBe(3);
    expect(res.body.shield.absorbed).toBe(7);
  });

  it('rejects a non-boolean interpose_shield', async () => {
    const { campaignId } = await campaignWithShield(true);
    const res = await request(app).post('/api/game/damage')
      .send({ campaign_id: campaignId, amount: 7, location: 'body', interpose_shield: 'yes' });
    expect(res.status).toBe(400);
  });

  it('returns 400 when no shield is equipped', async () => {
    const { campaignId } = await campaignWithShield(false);
    const res = await request(app).post('/api/game/damage')
      .send({ campaign_id: campaignId, amount: 7, location: 'body', interpose_shield: true });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('No shield equipped');
  });

  it('behaves as before when the flag is omitted', async () => {
    const { campaignId, characterId } = await campaignWithShield(true);
    const res = await request(app).post('/api/game/damage')
      .send({ campaign_id: campaignId, amount: 7, location: 'body' });
    expect(res.status).toBe(200);
    expect(res.body.hp_before - res.body.hp_after).toBe(7);
    expect(res.body.shield).toBeUndefined();
    expect(inventoryService.getShieldStatus(characterId).shields).toEqual([expect.objectContaining({ current: 10, max: 10 })]);
  });
});

describe('GET /api/game/combat-status/:campaignId shields', () => {
  it('includes shields and inventory_character_id', async () => {
    const { campaignId, characterId } = await campaignWithShield(true);
    const res = await request(app).get(`/api/game/combat-status/${campaignId}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.shields)).toBe(true);
    expect(res.body.inventory_character_id).toMatch(UUID_RE);
    expect(res.body.inventory_character_id).toBe(characterId);
    expect(res.body.shields).toEqual([expect.objectContaining({ name: 'Bulletproof Shield', current: 10, max: 10, equipped: true })]);
  });
});
