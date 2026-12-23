// Issue #286 (plan: .omc/02_plans/resolved/issue-286.md, Phase 2). Uses the app via supertest.
// Fixture: <per-file DATA_DIR>/expansions/cyberpunk-red.json = the synthetic Core catalog (#255), armor = a shield + body armor.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, gameDataService, inventoryService, campaignManager } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import type { CyberpunkCharacter } from '../../shared/types/character.js';
import { SYN_BODY_ARMOR, SYN_CYBER_SINGLE, SYN_SHIELD, synKey, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';

process.env.NODE_ENV = 'test';

const expansionsDir = path.join(getDataDir(), 'expansions');
const coreFile = path.join(expansionsDir, 'cyberpunk-red.json');
const SHIELD_KEY = synKey('armor', SYN_SHIELD);
const BODY_ARMOR_KEY = synKey('armor', SYN_BODY_ARMOR);
const CYBERWARE_KEY = synKey('cyberware', SYN_CYBER_SINGLE);

const baseCharacter = {
  name: 'Shield Bearer',
  role: 'Solo',
  ...legalBuild({ BODY: 6, EMP: 5 }),
  hp: { current: 35, max: 35 },
  cyberware: [], gear: [], weapons: [],
};

beforeAll(() => {
  writeSyntheticCore(expansionsDir, { armor: [SYN_SHIELD, SYN_BODY_ARMOR] });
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
    const shieldId = await buy(characterId, SHIELD_KEY);
    const res = await request(app).patch(`/api/inventory/${characterId}/items/${shieldId}`)
      .send({ equipped: true, slot: 'shield' });
    expect(res.status).toBe(200);
    expect(res.body.equipped.slot).toBe('shield');
  });

  it("a shield PATCHed with slot 'body' leaves equipped body armor equipped", async () => {
    const bodyId = await buy(characterId, BODY_ARMOR_KEY);
    const bodyRes = await request(app).patch(`/api/inventory/${characterId}/items/${bodyId}`).send({ equipped: true });
    expect(bodyRes.status).toBe(200);
    const shieldId = await buy(characterId, SHIELD_KEY);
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
    const bodyId = await buy(characterId, BODY_ARMOR_KEY);
    const res = await request(app).patch(`/api/inventory/${characterId}/items/${bodyId}`)
      .send({ equipped: true, slot: 'shield' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Only a shield fits the shield slot');
  });

  it("returns 400 for cyberware with slot 'shield'", async () => {
    const cwId = await buy(characterId, CYBERWARE_KEY);
    const res = await request(app).patch(`/api/inventory/${characterId}/items/${cwId}`)
      .send({ equipped: true, slot: 'shield' });
    expect(res.status).toBe(400);
  });

  it("returns 400 for cyberware with slot 'head' (forced slots narrowed to left|right)", async () => {
    const cwId = await buy(characterId, CYBERWARE_KEY);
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
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, shield_name: SYN_SHIELD.name },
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
    const shieldRows = inventoryService.getInventory(exportedId).filter(r => r.item_key === `armor:${SYN_SHIELD.name}`);
    expect(shieldRows).toHaveLength(1);
    expect(inventoryService.getShieldStatus(exportedId).shields).toEqual([expect.objectContaining({ current: SYN_SHIELD.hp - 7, max: SYN_SHIELD.hp })]);
  });

  it('succeeds when the campaign shield left the catalog, and the library copy gets the cloned inventory', async () => {
    const data = {
      ...baseCharacter,
      name: 'Orphan Shield Exporter',
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, shield_name: SYN_SHIELD.name },
    };
    const libraryId = await createCharacter(data);
    const campRes = await request(app).post('/api/campaigns').send({ name: 'Orphan Shield Export', tone: 'gritty' });
    expect(campRes.status).toBe(201);
    const campaignId = campRes.body.id as string;
    await campaignManager.assignCharacter(campaignId, data as unknown as CyberpunkCharacter, libraryId);
    const campaignCharId = campaignManager.getCampaignCharacterId(campaignId)!;
    expect(campaignCharId).toBeTruthy();

    // The shield leaves the catalog (sourcebook deleted or corrected away).
    writeSyntheticCore(expansionsDir, { armor: [SYN_BODY_ARMOR] });
    gameDataService.reloadGameData();
    try {
      const res = await request(app).post(`/api/campaigns/${campaignId}/export-character`);
      expect(res.status).toBe(201);
      const exportedId = res.body.id as string;
      const rows = inventoryService.getInventory(exportedId);
      expect(rows.map(r => r.item_key)).toEqual([`armor:${SYN_SHIELD.name}`]);
      // #473: creation charged the catalog shield; the clone carries that balance.
      expect(inventoryService.getBalance(exportedId)).toBe(2550 - SYN_SHIELD.cost);
    } finally {
      writeSyntheticCore(expansionsDir, { armor: [SYN_SHIELD, SYN_BODY_ARMOR] });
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
