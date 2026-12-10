// #270 Phase 3 (plan .omc/02_plans/resolved/issue-270.md): with a campaign character, combat-status SP comes from the
// inventory, so equipping armor through PATCH changes it with no other call; repair-armor repairs the worn row.
// Fixture: synthetic Core catalog (invented rows) in this file's DATA_DIR.
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import fs from 'fs/promises';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { app, db, gameDataService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYN_BODY_ARMOR, synKey, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';

beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'));
  gameDataService.reloadGameData();
});

async function campaignWithCharacter(): Promise<{ campaignId: string; characterId: string; vest: string }> {
  const res = await request(app).post('/api/campaigns').send({ name: 'Armor Route', tone: 'gritty' });
  expect(res.status).toBe(201);
  const campaignId = res.body.id as string;
  const wsDir = path.join(getDataDir(), 'campaigns', campaignId); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture: the id is a server-generated UUID inside the per-file temp DATA_DIR
  await fs.mkdir(wsDir, { recursive: true });
  await fs.writeFile(path.join(wsDir, 'world-state.json'), JSON.stringify({
    character: {
      name: 'V', role: 'Solo',
      stats: { INT: 6, REF: 8, DEX: 7, TECH: 5, COOL: 6, WILL: 5, LUCK: 4, MOVE: 7, BODY: 7, EMP: 5 },
      hp: { current: 40, max: 40 },
      // Not read in inventory mode
      armor: { head_sp: { current: 11, max: 11 }, body_sp: { current: 11, max: 11 } },
      weapons: [], cyberware: [], skills: [], critical_injuries: [], death_save: 0,
    },
    npcs: [], locations: [], facts: [],
    reputation: { base: 0, faction_modifiers: {} },
    corpo_heat: { level: 0, decay: 0.1, sources: [] },
  }));

  const characterId = uuidv4();
  const now = new Date().toISOString();
  db.getDatabase().prepare(
    'INSERT INTO characters (id, name, role, data, origin, campaign_id, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)',
  ).run(characterId, 'V', 'Solo', JSON.stringify({ name: 'V', role: 'Solo' }), campaignId, now, now);
  const vest = uuidv4();
  db.getDatabase().prepare(`
    INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
    VALUES (?, ?, ?, ?, 'armor', ?, 1, 90, ?, 0, NULL)
  `).run(vest, characterId, synKey('armor', SYN_BODY_ARMOR), SYN_BODY_ARMOR.name, JSON.stringify({ ...SYN_BODY_ARMOR, current_sp: 4 }), now);
  return { campaignId, characterId, vest };
}

describe('Game API - armor SP from the inventory (#270)', () => {
  it('PATCH equip changes combat-status SP; repair-armor raises the worn row', async () => {
    const { campaignId, characterId, vest } = await campaignWithCharacter();

    let status = await request(app).get(`/api/game/combat-status/${campaignId}`);
    expect(status.status).toBe(200);
    expect(status.body.armor.body_sp).toEqual({ current: 0, max: 0 });
    expect(status.body.armor.body_source).toBeNull();

    const equip = await request(app).patch(`/api/inventory/${characterId}/items/${vest}`).send({ equipped: true });
    expect(equip.status).toBe(200);

    status = await request(app).get(`/api/game/combat-status/${campaignId}`);
    expect(status.body.armor.body_sp).toEqual({ current: 4, max: 7 });
    expect(status.body.armor.body_source).toEqual({ name: SYN_BODY_ARMOR.name, kind: 'worn' });
    expect(status.body.armor.sources).toEqual([
      { inventory_id: vest, name: SYN_BODY_ARMOR.name, kind: 'worn', covers: ['body'], current: 4, max: 7 },
    ]);

    const repaired = await request(app).post('/api/game/repair-armor').send({ campaign_id: campaignId, location: 'body', amount: 2 });
    expect(repaired.status).toBe(200);
    expect(repaired.body).toEqual({ location: 'body', sp_before: 4, sp_after: 6 });

    const bad = await request(app).post('/api/game/repair-armor').send({ campaign_id: campaignId, location: 'body', amount: 0.5 });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: 'amount must be an integer between 1 and 50' });

    status = await request(app).get(`/api/game/combat-status/${campaignId}`);
    expect(status.body.armor.body_sp).toEqual({ current: 6, max: 7 });
  });
});
