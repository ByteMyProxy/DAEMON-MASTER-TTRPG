// Issue #286 (plan: .omc/02_plans/resolved/issue-286.md, Phase 2). Uses the app via supertest.
// Fixture: <per-file DATA_DIR>/expansions/cyberpunk-red.json with the p.725 Bulletproof Shield and an sp 11 body armor.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, gameDataService, inventoryService, campaignManager } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import type { CyberpunkCharacter } from '../../shared/types/character.js';

process.env.NODE_ENV = 'test';

const SHIELD = { name: 'Bulletproof Shield', hp: 10, covers: ['body'], penalty: 0, cost: 100, availability: 'premium' };
const BODY_ARMOR = { name: 'Light Armorjack', sp: 11, covers: ['body'], penalty: 0, cost: 100, availability: 'premium' };
const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');

const baseCharacter = {
  name: 'Shield Bearer',
  role: 'Solo',
  stats: { INT: 5, REF: 7, DEX: 6, TECH: 5, COOL: 6, WILL: 6, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
  hp: { current: 35, max: 35 },
  skills: [], cyberware: [], gear: [], weapons: [],
};

beforeAll(() => {
  fs.mkdirSync(path.dirname(coreFile), { recursive: true });
  fs.writeFileSync(coreFile, JSON.stringify({ armor: [SHIELD, BODY_ARMOR] }));
  gameDataService.reloadGameData();
});

afterAll(() => {
  fs.rmSync(coreFile, { force: true });
  gameDataService.reloadGameData();
});

async function createCharacter(data: Record<string, unknown>): Promise<string> {
  const res = await request(app).post('/api/characters').send({ data });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function buy(characterId: string, itemKey: string): Promise<string> {
  const res = await request(app).post(`/api/inventory/${characterId}/checkout`)
    .send({ items: [{ itemKey, quantity: 1 }], source: 'street' });
  expect(res.status).toBe(201);
  return res.body.items[0].id as string;
}

describe('PATCH /api/inventory/:characterId/items/:inventoryId shield slot', () => {
  let characterId: string;
  beforeAll(async () => {
    characterId = await createCharacter({ ...baseCharacter, name: 'Patch Tester' });
  });

  it("accepts slot 'shield' for a shield", async () => {
    const shieldId = await buy(characterId, 'armor:bulletproof shield');
    const res = await request(app).patch(`/api/inventory/${characterId}/items/${shieldId}`)
      .send({ equipped: true, slot: 'shield' });
    expect(res.status).toBe(200);
    expect(res.body.equipped.slot).toBe('shield');
  });

  it("a shield PATCHed with slot 'body' leaves equipped body armor equipped", async () => {
    const bodyId = await buy(characterId, 'armor:light armorjack');
    const bodyRes = await request(app).patch(`/api/inventory/${characterId}/items/${bodyId}`).send({ equipped: true });
    expect(bodyRes.status).toBe(200);
    const shieldId = await buy(characterId, 'armor:bulletproof shield');
    const res = await request(app).patch(`/api/inventory/${characterId}/items/${shieldId}`)
      .send({ equipped: true, slot: 'body' });
    expect(res.status).toBe(200);
    expect(res.body.equipped.slot).toBe('shield');
    expect(res.body.unequipped.map((u: { id: string }) => u.id)).not.toContain(bodyId);
    const body = inventoryService.getInventory(characterId).find(r => r.id === bodyId)!;
    expect(body.equipped).toBe(1);
    expect(body.slot).toBe('body');
  });

  it("returns 400 for slot 'shield' on a non-shield item", async () => {
    const bodyId = await buy(characterId, 'armor:light armorjack');
    const res = await request(app).patch(`/api/inventory/${characterId}/items/${bodyId}`)
      .send({ equipped: true, slot: 'shield' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Only a shield fits the shield slot');
  });

  it("returns 400 for cyberware with slot 'shield'", async () => {
    const cwId = await buy(characterId, 'cyberware:biomonitor');
    const res = await request(app).patch(`/api/inventory/${characterId}/items/${cwId}`)
      .send({ equipped: true, slot: 'shield' });
    expect(res.status).toBe(400);
  });

  it("returns 400 for cyberware with slot 'head' (forced slots narrowed to left|right)", async () => {
    const cwId = await buy(characterId, 'cyberware:biomonitor');
    const res = await request(app).patch(`/api/inventory/${characterId}/items/${cwId}`)
      .send({ equipped: true, slot: 'head' });
    expect(res.status).toBe(400);
    const row = inventoryService.getInventory(characterId).find(r => r.id === cwId)!;
    expect(row.equipped).toBe(0);
    expect(row.slot).toBeNull();
  });
});

describe('POST /api/campaigns/:campaignId/export-character shield', () => {
  it('carries the campaign shield current_hp and yields exactly one shield row', async () => {
    const data = {
      ...baseCharacter,
      name: 'Shield Exporter',
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, shield_name: 'Bulletproof Shield' },
    };
    const libraryId = await createCharacter(data);
    expect(inventoryService.getShieldStatus(libraryId).shields).toHaveLength(1);

    const campRes = await request(app).post('/api/campaigns').send({ name: 'Shield Export', tone: 'gritty' });
    expect(campRes.status).toBe(201);
    const campaignId = campRes.body.id as string;
    await campaignManager.assignCharacter(campaignId, data as unknown as CyberpunkCharacter, libraryId);

    const campaignCharId = campaignManager.getCampaignCharacterId(campaignId)!;
    expect(campaignCharId).toBeTruthy();
    const [shield] = inventoryService.getShieldStatus(campaignCharId).shields;
    inventoryService.setEquipped(campaignCharId, shield.inventory_id, true);
    inventoryService.damageEquippedShield(campaignCharId, 7);

    const res = await request(app).post(`/api/campaigns/${campaignId}/export-character`);
    expect(res.status).toBe(201);
    const exportedId = res.body.id as string;
    const shieldRows = inventoryService.getInventory(exportedId).filter(r => r.item_key === 'armor:Bulletproof Shield');
    expect(shieldRows).toHaveLength(1);
    expect(inventoryService.getShieldStatus(exportedId).shields).toEqual([expect.objectContaining({ current: 3, max: 10 })]);
  });

  it('succeeds when the campaign shield left the catalog, and the library copy gets the cloned inventory', async () => {
    const data = {
      ...baseCharacter,
      name: 'Orphan Shield Exporter',
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, shield_name: 'Bulletproof Shield' },
    };
    const libraryId = await createCharacter(data);
    const campRes = await request(app).post('/api/campaigns').send({ name: 'Orphan Shield Export', tone: 'gritty' });
    expect(campRes.status).toBe(201);
    const campaignId = campRes.body.id as string;
    await campaignManager.assignCharacter(campaignId, data as unknown as CyberpunkCharacter, libraryId);
    const campaignCharId = campaignManager.getCampaignCharacterId(campaignId)!;
    expect(campaignCharId).toBeTruthy();

    // The shield leaves the catalog (sourcebook deleted or corrected away).
    fs.writeFileSync(coreFile, JSON.stringify({ armor: [BODY_ARMOR] }));
    gameDataService.reloadGameData();
    try {
      const res = await request(app).post(`/api/campaigns/${campaignId}/export-character`);
      expect(res.status).toBe(201);
      const exportedId = res.body.id as string;
      const rows = inventoryService.getInventory(exportedId);
      expect(rows.map(r => r.item_key)).toEqual(['armor:Bulletproof Shield']);
      expect(inventoryService.getBalance(exportedId)).toBe(2550);
    } finally {
      fs.writeFileSync(coreFile, JSON.stringify({ armor: [SHIELD, BODY_ARMOR] }));
      gameDataService.reloadGameData();
    }
  });
});

describe('POST /api/characters unresolvable wizard shield', () => {
  const data = {
    ...baseCharacter,
    name: 'No Such Shield',
    armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, shield_name: 'Imaginary Shield' },
  };

  it('rejects with 400', async () => {
    const res = await request(app).post('/api/characters').send({ data });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Selected shield is not in the catalog. Choose the shield again.');
  });

  it('ignores a body field skipInventorySeed: true and still rejects', async () => {
    const res = await request(app).post('/api/characters').send({ data: { ...data, skipInventorySeed: true }, skipInventorySeed: true });
    expect(res.status).toBe(400);
  });
});
