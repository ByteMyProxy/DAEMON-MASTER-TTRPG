// Issue #270 (plan .omc/02_plans/resolved/issue-270.md Phase 2): forced armor slots on PATCH equip. Uses the app via
// supertest. Fixture: <per-file DATA_DIR>/expansions/cyberpunk-red.json = the synthetic Core catalog with an invented
// [EXAMPLE] either-slot armor row added.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { app, db, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYNTHETIC_CORE, SYN_BODY_ARMOR, SYN_HEAD_ARMOR, synKey, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';

process.env.NODE_ENV = 'test';

const expansionsDir = path.join(getDataDir(), 'expansions');
const coreFile = path.join(expansionsDir, 'cyberpunk-red.json');
const EITHER = {
  name: 'Example Hood Coat', sp: 9, penalty: 0, covers: ['head', 'body'], cost: 50, availability: 'premium',
  description: '[EXAMPLE] invented armor worn on head or body.',
};

// A set row whose live catalog entry carries is_set (as a Bodyweight Suit has since #379).
const SUIT = {
  name: 'Example Full Suit', sp: 11, penalty: 0, covers: ['head', 'body'], is_set: true, cost: 100, availability: 'premium',
  description: '[EXAMPLE] invented armor worn as a set.',
};

beforeAll(() => {
  writeSyntheticCore(expansionsDir, { armor: [...SYNTHETIC_CORE.armor, EITHER, SUIT] });
  gameDataService.reloadGameData();
});

afterAll(() => {
  fs.rmSync(coreFile, { force: true });
  gameDataService.reloadGameData();
});

const character = {
  name: 'Slot Tester', role: 'Solo',
  ...legalBuild({ BODY: 6, EMP: 5 }),
  hp: { current: 35, max: 35 },
  cyberware: [], gear: [], weapons: [],
};

async function createCharacter(): Promise<string> {
  const res = await request(app).post('/api/characters').send({ data: character });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function buy(characterId: string, itemKey: string): Promise<string> {
  const res = await request(app).post(`/api/inventory/${characterId}/checkout`)
    .send({ items: [{ itemKey, quantity: 1 }], source: 'street' });
  expect(res.status).toBe(201);
  return res.body.items[0].id as string;
}

/** A row stored before #379: covers head and body, no is_set (the catalog row now has is_set). */
function insertPreSetRow(characterId: string): string {
  const id = uuidv4();
  db.getDatabase().prepare(`
    INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
    VALUES (?, ?, ?, ?, 'armor', ?, 1, 100, ?, 0, NULL)
  `).run(id, characterId, synKey('armor', SUIT), SUIT.name, JSON.stringify({ name: SUIT.name, covers: ['head', 'body'] }), new Date().toISOString());
  return id;
}

const bodySp = (characterId: string): number =>
  Math.max(0, ...inventoryService.getArmorSources(characterId).filter(s => s.covers.includes('body')).map(s => s.current));

describe('PATCH /api/inventory/:characterId/items/:inventoryId forced armor slot (#270)', () => {
  it("a helmet PATCHed with slot 'set' -> 400 fixed text, not equipped, body SP stays 0", async () => {
    const c = await createCharacter();
    const helmet = await buy(c, synKey('armor', SYN_HEAD_ARMOR));
    const res = await request(app).patch(`/api/inventory/${c}/items/${helmet}`).send({ equipped: true, slot: 'set' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Armor cannot be worn in that slot');
    const items = (await request(app).get(`/api/inventory/${c}/items`)).body.items as Array<{ id: string; equipped: number }>;
    expect(items.find(i => i.id === helmet)?.equipped).toBe(0);
    expect(bodySp(c)).toBe(0);
  });

  it("either-slot armor PATCHed with slot 'head' -> 200, covers head only; equipped body armor stays", async () => {
    const c = await createCharacter();
    const vest = await buy(c, synKey('armor', SYN_BODY_ARMOR));
    expect((await request(app).patch(`/api/inventory/${c}/items/${vest}`).send({ equipped: true })).status).toBe(200);
    const coat = await buy(c, synKey('armor', EITHER));
    const res = await request(app).patch(`/api/inventory/${c}/items/${coat}`).send({ equipped: true, slot: 'head' });
    expect(res.status).toBe(200);
    expect(res.body.equipped.slot).toBe('head');
    expect(res.body.unequipped).toEqual([]);
    expect(inventoryService.getArmorSources(c).find(s => s.inventoryId === coat)?.covers).toEqual(['head']);
    expect(bodySp(c)).toBe(SYN_BODY_ARMOR.sp);
  });

  it("stored covers-both row without is_set, catalog row is_set: no slot -> 200 slot 'set'; slot 'head' -> 400", async () => {
    const c = await createCharacter();
    const suit = insertPreSetRow(c);
    const refused = await request(app).patch(`/api/inventory/${c}/items/${suit}`).send({ equipped: true, slot: 'head' });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe('Armor cannot be worn in that slot');
    const res = await request(app).patch(`/api/inventory/${c}/items/${suit}`).send({ equipped: true });
    expect(res.status).toBe(200);
    expect(res.body.equipped.slot).toBe('set');
    expect(inventoryService.getArmorSources(c).find(s => s.inventoryId === suit)?.covers).toEqual(['head', 'body']);
  });
});
