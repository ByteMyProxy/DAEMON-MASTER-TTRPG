// Issue #286 (plan: .omc/02_plans/resolved/issue-286.md, Phase 3). Rules: Core Rulebook p.723.
// Setup: campaign with character HP 40/40, head SP 11/11, body SP 11/11; campaign character row
// owns an equipped Bulletproof Shield (10 HP, p.725).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { CombatService } from './CombatService.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { writeJsonAtomic } from '../../utils/json.js';
import { ValidationError } from '../../../shared/errors.js';
import type { WorldState } from '../../../shared/types/session.js';

const SHIELD = { name: 'Bulletproof Shield', hp: 10, covers: ['body'], penalty: 0, cost: 100, availability: 'premium' };

let root: string;
let db: DatabaseService;
let campaignManager: CampaignManager;
let service: CombatService;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'combat-shield-'));
  db = new DatabaseService(path.join(root, 'test.sqlite'));
  campaignManager = new CampaignManager(db, root);
  const gameDataService = new GameDataService(undefined, { expansionsDir: path.join(root, 'expansions') });
  gameDataService.init();
  service = new CombatService(db, campaignManager, gameDataService, root);
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function wsPath(campaignId: string): string {
  return path.join(root, 'campaigns', campaignId, 'world-state.json');
}

function readState(campaignId: string): WorldState {
  return JSON.parse(fs.readFileSync(wsPath(campaignId), 'utf-8')) as WorldState;
}

async function createCampaign(): Promise<string> {
  const campaign = await campaignManager.create({ name: 'Shield', tone: 'gritty' });
  const state: WorldState = {
    character: {
      name: 'V',
      role: 'Solo',
      stats: { INT: 6, REF: 8, DEX: 7, COOL: 6, WILL: 5, LUCK: 4, MOVE: 6, BODY: 7, EMP: 5 },
      hp: { current: 40, max: 40 },
      armor: { head_sp: { current: 11, max: 11 }, body_sp: { current: 11, max: 11 } },
      death_save: 0,
      critical_injuries: [],
    },
    npcs: [],
    locations: [],
    facts: [],
    reputation: { base: 0, faction_modifiers: {} },
    corpo_heat: { level: 0, decay: 0.1, sources: [] },
  };
  await writeJsonAtomic(wsPath(campaign.id), state, root);
  return campaign.id;
}

function insertCampaignCharacter(campaignId: string): string {
  const id = uuidv4();
  const now = new Date().toISOString();
  db.getDatabase().prepare(
    'INSERT INTO characters (id, name, role, data, origin, campaign_id, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)'
  ).run(id, 'V', 'Solo', JSON.stringify({ name: 'V', role: 'Solo' }), campaignId, now, now);
  return id;
}

function insertShield(characterId: string, data: Record<string, unknown>, equipped: 0 | 1 = 1): string {
  const id = uuidv4();
  db.getDatabase().prepare(`
    INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
    VALUES (?, ?, ?, ?, 'armor', ?, 1, 100, ?, ?, ?)
  `).run(id, characterId, 'armor:Bulletproof Shield', 'Bulletproof Shield', JSON.stringify(data),
    new Date().toISOString(), equipped, equipped ? 'shield' : null);
  return id;
}

function shieldCurrentHp(inventoryId: string): unknown {
  const row = db.getDatabase().prepare('SELECT item_data FROM character_inventory WHERE id = ?').get(inventoryId) as { item_data: string };
  return (JSON.parse(row.item_data) as Record<string, unknown>).current_hp;
}

async function setupWithShield(data: Record<string, unknown> = SHIELD) {
  const campaignId = await createCampaign();
  const characterId = insertCampaignCharacter(campaignId);
  const shieldId = insertShield(characterId, data);
  return { campaignId, characterId, shieldId };
}

describe('CombatService.applyDamage interpose', () => {
  it('sends the entire damage to the shield and leaves HP and armor SP untouched', async () => {
    const { campaignId, shieldId } = await setupWithShield();
    const before = fs.readFileSync(wsPath(campaignId), 'utf-8');
    const res = await service.applyDamage(campaignId, 7, 'body', { interposeShield: true });
    expect(res.hp_before).toBe(40);
    expect(res.hp_after).toBe(40);
    expect(res.damage?.penetrating_damage).toBe(0);
    expect(res.damage?.armor_sp).toBe(0);
    expect(res.death_save_required).toBe(false);
    expect(res.shield).toEqual({
      inventory_id: shieldId, name: 'Bulletproof Shield',
      hp_before: 10, hp_after: 3, hp_max: 10, absorbed: 7, excess_lost: 0, destroyed: false,
    });
    const state = readState(campaignId);
    expect(state.character?.hp).toEqual({ current: 40, max: 40 });
    expect(state.character?.armor?.head_sp).toEqual({ current: 11, max: 11 });
    expect(state.character?.armor?.body_sp).toEqual({ current: 11, max: 11 });
    // Interpose never writes world-state
    expect(fs.readFileSync(wsPath(campaignId), 'utf-8')).toBe(before);
    expect(shieldCurrentHp(shieldId)).toBe(3);
  });

  it('rounds fractional damage down before it reaches the shield', async () => {
    const { campaignId } = await setupWithShield();
    const res = await service.applyDamage(campaignId, 7.5, 'body', { interposeShield: true });
    expect(res.shield?.absorbed).toBe(7);
    expect(res.shield?.hp_after).toBe(3);
    expect(readState(campaignId).character?.hp?.current).toBe(40);
  });

  it('loses excess damage over the shield HP', async () => {
    const { campaignId } = await setupWithShield();
    const res = await service.applyDamage(campaignId, 12, 'body', { interposeShield: true });
    expect(res.shield?.hp_after).toBe(0);
    expect(res.shield?.absorbed).toBe(10);
    expect(res.shield?.excess_lost).toBe(2);
    expect(res.shield?.destroyed).toBe(true);
    expect(res.hp_after).toBe(40);
    expect(readState(campaignId).character?.hp?.current).toBe(40);
  });

  it('refuses to interpose a destroyed shield', async () => {
    const { campaignId, shieldId } = await setupWithShield({ ...SHIELD, current_hp: 0 });
    const before = fs.readFileSync(wsPath(campaignId), 'utf-8');
    const p = service.applyDamage(campaignId, 5, 'body', { interposeShield: true });
    await expect(p).rejects.toBeInstanceOf(ValidationError);
    await expect(p).rejects.toThrow('Shield is destroyed');
    expect(shieldCurrentHp(shieldId)).toBe(0);
    expect(fs.readFileSync(wsPath(campaignId), 'utf-8')).toBe(before);
  });

  it('refuses to interpose without an equipped shield', async () => {
    const campaignId = await createCampaign();
    const characterId = insertCampaignCharacter(campaignId);
    insertShield(characterId, SHIELD, 0);
    const p = service.applyDamage(campaignId, 7, 'body', { interposeShield: true });
    await expect(p).rejects.toBeInstanceOf(ValidationError);
    await expect(p).rejects.toThrow('No shield equipped');
    expect(readState(campaignId).character?.hp?.current).toBe(40);
  });

  it('refuses to interpose when the campaign has no character row', async () => {
    const campaignId = await createCampaign();
    const p = service.applyDamage(campaignId, 7, 'body', { interposeShield: true });
    await expect(p).rejects.toBeInstanceOf(ValidationError);
    await expect(p).rejects.toThrow('No shield equipped');
    expect(readState(campaignId).character?.hp?.current).toBe(40);
  });

  it('without interposeShield behaves as before', async () => {
    const { campaignId, shieldId } = await setupWithShield();
    const res = await service.applyDamage(campaignId, 7, 'body');
    expect(res.hp_after).toBe(33);
    expect(res.shield).toBeUndefined();
    expect(readState(campaignId).character?.hp?.current).toBe(33);
    expect(shieldCurrentHp(shieldId)).toBeUndefined();
    const status = await service.getStatus(campaignId);
    expect(status.shields).toEqual([expect.objectContaining({ inventory_id: shieldId, current: 10, max: 10 })]);
  });
});

describe('CombatService.getStatus shields', () => {
  it('reports owned shields and the inventory character id', async () => {
    const { campaignId, characterId, shieldId } = await setupWithShield();
    const status = await service.getStatus(campaignId);
    expect(status.inventory_character_id).toBe(characterId);
    expect(status.shields).toEqual([
      { inventory_id: shieldId, name: 'Bulletproof Shield', current: 10, max: 10, equipped: true },
    ]);
  });

  it('reports an empty list when the campaign has no character row', async () => {
    const campaignId = await createCampaign();
    const status = await service.getStatus(campaignId);
    expect(status.shields).toEqual([]);
    expect(status.inventory_character_id).toBeNull();
  });
});
