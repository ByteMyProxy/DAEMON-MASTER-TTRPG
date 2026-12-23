// Issue #295 (plan: .omc/02_plans/resolved/issue-295.md, Phase 2). Uses the app via supertest.
// Fixture: <per-file DATA_DIR>/expansions/cyberpunk-red.json with the p.725 Bulletproof Shield (10 HP, 100eb,
// Premium). Repair rule: Core Rulebook PDF p.723, p.480 (Premium = DV17, 1 Day; repair to perfect condition).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { app, db, gameDataService, inventoryService, campaignManager } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import type { CyberpunkCharacter } from '../../shared/types/character.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';

process.env.NODE_ENV = 'test';

const SHIELD = { name: 'Bulletproof Shield', hp: 10, covers: ['body'], penalty: 0, cost: 100, availability: 'premium' };
const PREMIUM_HINT = { category: 'premium', dv: 17, time: '1 Day' };
const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');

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
async function campaignWithShield(equip: boolean): Promise<{ campaignId: string; characterId: string; shieldId: string }> {
  const data = {
    ...baseCharacter,
    armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, shield_name: 'Bulletproof Shield' },
  };
  const charRes = await request(app).post('/api/characters').send({ data });
  expect(charRes.status).toBe(201);
  const campRes = await request(app).post('/api/campaigns').send({ name: 'Shield Repair', tone: 'gritty' });
  expect(campRes.status).toBe(201);
  const campaignId = campRes.body.id as string;
  await campaignManager.assignCharacter(campaignId, data as unknown as CyberpunkCharacter, charRes.body.id as string);
  const characterId = campaignManager.getCampaignCharacterId(campaignId)!;
  expect(characterId).toBeTruthy();
  const [shield] = inventoryService.getShieldStatus(characterId).shields;
  if (equip) inventoryService.setEquipped(characterId, shield.inventory_id, true);
  return { campaignId, characterId, shieldId: shield.inventory_id };
}

function interpose(campaignId: string, amount: number) {
  return request(app).post('/api/game/damage')
    .send({ campaign_id: campaignId, amount, location: 'body', interpose_shield: true });
}

function repair(body: Record<string, unknown>) {
  return request(app).post('/api/game/repair-shield').send(body);
}

describe('POST /api/game/repair-shield', () => {
  it("repairs the campaign character's damaged shield: 3/10 -> 10/10", async () => {
    const { campaignId, shieldId } = await campaignWithShield(true);
    expect((await interpose(campaignId, 7)).body.shield.hp_after).toBe(3);
    const res = await repair({ campaign_id: campaignId, inventory_id: shieldId });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      inventory_id: shieldId, name: 'Bulletproof Shield',
      hp_before: 3, hp_after: 10, hp_max: 10, repaired: true, hint: PREMIUM_HINT,
    });
  });

  it('repairs a destroyed shield and a following interpose is accepted again', async () => {
    const { campaignId, shieldId } = await campaignWithShield(true);
    expect((await interpose(campaignId, 10)).body.shield.destroyed).toBe(true);
    const res = await repair({ campaign_id: campaignId, inventory_id: shieldId });
    expect(res.status).toBe(200);
    expect(res.body.hp_after).toBe(10);
    const again = await interpose(campaignId, 4);
    expect(again.status).toBe(200);
    expect(again.body.shield.hp_after).toBe(6);
  });

  it('full shield -> 200 no-op with repaired false', async () => {
    const { campaignId, shieldId } = await campaignWithShield(false);
    const res = await repair({ campaign_id: campaignId, inventory_id: shieldId });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ hp_before: 10, hp_after: 10, repaired: false });
  });

  it("404 for a shield row owned by another campaign's character", async () => {
    const a = await campaignWithShield(true);
    const b = await campaignWithShield(true);
    await interpose(b.campaignId, 7);
    const res = await repair({ campaign_id: a.campaignId, inventory_id: b.shieldId });
    expect(res.status).toBe(404);
    const status = await request(app).get(`/api/game/combat-status/${b.campaignId}`);
    expect(status.body.shields).toEqual([expect.objectContaining({ inventory_id: b.shieldId, current: 3, max: 10 })]);
  });

  it('404 when the campaign has no assigned library character (interpose gives 400 here, by design)', async () => {
    const campRes = await request(app).post('/api/campaigns').send({ name: 'No Character Row', tone: 'gritty' });
    expect(campRes.status).toBe(201);
    const campaignId = campRes.body.id as string;
    // World-state character present, but no campaign-character row (inventory owner).
    await campaignManager.assignCharacter(campaignId, baseCharacter as unknown as CyberpunkCharacter);
    db.getDatabase().prepare('DELETE FROM characters WHERE campaign_id = ?').run(campaignId);
    expect(campaignManager.getCampaignCharacterId(campaignId)).toBeNull();

    const res = await repair({ campaign_id: campaignId, inventory_id: uuidv4() });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('Inventory item not found');

    const dmg = await interpose(campaignId, 3);
    expect(dmg.status).toBe(400);
    expect(dmg.body.error).toBe('No shield equipped');
  });

  it('400 with fixed text for a non-shield armor row', async () => {
    const { campaignId, characterId } = await campaignWithShield(false);
    const bodyId = uuidv4();
    db.getDatabase().prepare(`
      INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(bodyId, characterId, 'armor:Light Armorjack', 'Light Armorjack', 'armor',
      JSON.stringify({ name: 'Light Armorjack', sp: 11, covers: ['body'], penalty: 0, cost: 100, availability: 'premium' }),
      1, 100, new Date().toISOString(), 0, null);
    const res = await repair({ campaign_id: campaignId, inventory_id: bodyId });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Item is not a shield');
  });

  it('400 for missing or malformed ids', async () => {
    const { campaignId, shieldId } = await campaignWithShield(false);
    const missing = await repair({ campaign_id: campaignId });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toBe('inventory_id required');
    const bad = await repair({ campaign_id: campaignId, inventory_id: 'not-a-uuid' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('Invalid inventory_id format');
    const badCampaign = await repair({ campaign_id: 'x', inventory_id: shieldId });
    expect(badCampaign.status).toBe(400);
    expect(badCampaign.body.error).toBe('Invalid campaign_id format');
  });

  it('ignores client-supplied HP fields', async () => {
    const { campaignId, shieldId } = await campaignWithShield(true);
    await interpose(campaignId, 7);
    const res = await repair({ campaign_id: campaignId, inventory_id: shieldId, hp: 1, current_hp: 99, amount: 2 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ hp_before: 3, hp_after: 10, hp_max: 10 });
  });

  it('combat-status exposes the repair hint per shield', async () => {
    const { campaignId, shieldId } = await campaignWithShield(true);
    const res = await request(app).get(`/api/game/combat-status/${campaignId}`);
    expect(res.status).toBe(200);
    expect(res.body.shield_repair).toEqual([{ inventory_id: shieldId, hint: PREMIUM_HINT }]);
  });
});
