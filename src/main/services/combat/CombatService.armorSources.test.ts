// #270 Phase 3 (plan .omc/02_plans/resolved/issue-270.md): combat reads the linked character's inventory armor
// sources (Core p.343/p.821 highest source wins, every covering source ablates; p.409 cyberware armor recovers with
// rest). Catalog rows are invented [EXAMPLE] data (RTG policy), written with writeSyntheticCore under this file's
// DATA_DIR. The world-state armor (11/11) is deliberately different from the inventory to show which one is read.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { CombatService } from './CombatService.js';
import { npcAttacksPlayer } from './__fixtures__/encounter.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService } from '../inventory/InventoryService.js';
import { writeJsonAtomic } from '../../utils/json.js';
import { SYNTHETIC_CORE, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import { isValidUUID } from '../../../shared/utils/uuid.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { WorldState } from '../../../shared/types/session.js';

const BODY11 = {
  name: 'Example Plate Vest', sp: 11, penalty: 0, covers: ['body'], cost: 50, availability: 'premium',
  description: '[EXAMPLE] invented armor.',
};
const SKIN = {
  name: 'Example Skin Mesh', type: 'internal', humanity_loss: '2', cost: 500, install: 'clinic',
  description: '[EXAMPLE] Woven armor under the skin at SP7. Ablates like worn armor.',
};

let root: string;
let db: DatabaseService;
let campaignManager: CampaignManager;
let inventory: InventoryService;
let service: CombatService;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'combat-armor-'));
  const expansionsDir = path.join(root, 'expansions');
  writeSyntheticCore(expansionsDir, { armor: [BODY11], cyberware: [...SYNTHETIC_CORE.cyberware, SKIN] });
  db = new DatabaseService(path.join(root, 'test.sqlite'));
  campaignManager = new CampaignManager(db, root);
  const gameDataService = new GameDataService(undefined, { expansionsDir });
  gameDataService.init();
  inventory = new InventoryService(db, gameDataService);
  service = new CombatService(db, campaignManager, gameDataService, root, inventory);
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

/** Deterministic rng: d10 first (attack check), then the damage dice. */
function seq(values: number[]): RngFn {
  let i = 0;
  return () => {
    if (i >= values.length) throw new Error(`rng exhausted after ${values.length} rolls`);
    return values[i++];
  };
}

const wsPath = (campaignId: string) => {
  // Same rule as the route layer: only a v4 UUID may reach a campaign path.
  if (!isValidUUID(campaignId)) throw new Error('campaign id must be a UUID');
  return path.join(root, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- campaignId checked by isValidUUID on the line above; UUIDs cannot contain path separators
};
const readState = (campaignId: string) => JSON.parse(fs.readFileSync(wsPath(campaignId), 'utf-8')) as WorldState;

async function createCampaign(): Promise<string> {
  const campaign = await campaignManager.create({ name: 'Armor', tone: 'gritty' });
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

function linkCharacter(campaignId: string): string {
  const id = uuidv4();
  const now = new Date().toISOString();
  db.getDatabase().prepare(
    'INSERT INTO characters (id, name, role, data, origin, campaign_id, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)',
  ).run(id, 'V', 'Solo', JSON.stringify({ name: 'V', role: 'Solo' }), campaignId, now, now);
  return id;
}

let n = 0;
function insertRow(characterId: string, category: 'armor' | 'cyberware', name: string, data: Record<string, unknown>, equipped: 0 | 1, slot: string | null = null): string {
  const id = uuidv4();
  const acquiredAt = new Date(Date.UTC(2026, 0, 1, 0, 0, n++)).toISOString();
  db.getDatabase().prepare(`
    INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
    VALUES (?, ?, ?, ?, ?, ?, 1, 50, ?, ?, ?)
  `).run(id, characterId, `${category}:${name.toLowerCase()}`, name, category, JSON.stringify(data), acquiredAt, equipped, slot);
  return id;
}

const currentSp = (id: string): unknown =>
  (JSON.parse((db.getDatabase().prepare('SELECT item_data FROM character_inventory WHERE id = ?').get(id) as { item_data: string }).item_data) as Record<string, unknown>).current_sp;

/** Campaign with a linked character wearing body SP 11 and installed cyberware armor SP 7. */
async function setup(opts: { skinCurrent?: number; vestEquipped?: 0 | 1 } = {}) {
  const campaignId = await createCampaign();
  const characterId = linkCharacter(campaignId);
  const vest = insertRow(characterId, 'armor', BODY11.name, { ...BODY11 }, opts.vestEquipped ?? 1, opts.vestEquipped === 0 ? null : 'body');
  const skinData: Record<string, unknown> = { name: SKIN.name, type: 'internal' };
  if (opts.skinCurrent !== undefined) skinData.current_sp = opts.skinCurrent;
  const skin = insertRow(characterId, 'cyberware', SKIN.name, skinData, 1);
  return { campaignId, characterId, vest, skin };
}

describe('CombatService armor sources (#270)', () => {
  it('a body hit ablates every body source and status shows the highest', async () => {
    const { campaignId, vest, skin } = await setup();
    // d10 5: 8 + 5 + 5 = 18 vs DV13 hits; 3d6 = 15, 4 through the effective SP 11
    const res = await npcAttacksPlayer(service, campaignId, { stat: 8, skill: 5 }, { weaponDamage: '3d6', dv: 13, location: 'body' }, seq([5, 5, 5, 5]));
    expect(res.attack.hit).toBe(true);
    expect(res.damage).toMatchObject({
      raw_damage: 15, armor_sp: 11, effective_sp: 11, sp_after_ablation: 10, penetrating_damage: 4,
      armor_source: BODY11.name,
    });
    expect(res.damage?.ablated).toEqual([
      { inventory_id: vest, name: BODY11.name, sp_before: 11, sp_after: 10 },
      { inventory_id: skin, name: SKIN.name, sp_before: 7, sp_after: 6 },
    ]);
    expect(res.hp_after).toBe(36);
    expect(currentSp(vest)).toBe(10);
    expect(currentSp(skin)).toBe(6);
    // The world-state copy is neither read nor written in inventory mode
    expect(readState(campaignId).character?.armor).toEqual({ head_sp: { current: 11, max: 11 }, body_sp: { current: 11, max: 11 } });

    const status = await service.getStatus(campaignId);
    expect(status.armor.body_sp).toEqual({ current: 10, max: 11 });
    expect(status.armor.body_source).toEqual({ name: BODY11.name, kind: 'worn' });
    expect(status.armor.head_sp).toEqual({ current: 6, max: 7 });
    expect(status.armor.head_source).toEqual({ name: SKIN.name, kind: 'cyberware' });
    expect(status.armor.sources).toEqual([
      { inventory_id: vest, name: BODY11.name, kind: 'worn', covers: ['body'], current: 10, max: 11 },
      { inventory_id: skin, name: SKIN.name, kind: 'cyberware', covers: ['head', 'body'], current: 6, max: 7 },
    ]);
  });

  it('without worn body armor the cyberware SP applies', async () => {
    const { campaignId, characterId, vest, skin } = await setup();
    inventory.setEquipped(characterId, vest, false);
    const status = await service.getStatus(campaignId);
    expect(status.armor.body_sp).toEqual({ current: 7, max: 7 });
    expect(status.armor.body_source).toEqual({ name: SKIN.name, kind: 'cyberware' });

    // 3d6 = 1 + 2 + 2 = 5: nothing through SP 7, no ablation
    const res = await npcAttacksPlayer(service, campaignId, { stat: 8, skill: 5 }, { weaponDamage: '3d6', dv: 13, location: 'body' }, seq([5, 1, 2, 2]));
    expect(res.damage).toMatchObject({
      raw_damage: 5, armor_sp: 7, effective_sp: 7, sp_after_ablation: 7, penetrating_damage: 0, armor_source: SKIN.name,
    });
    expect(res.damage?.ablated).toEqual([]);
    expect(res.hp_after).toBe(40);
    expect(currentSp(skin)).toBeUndefined();
  });

  it('melee halves the effective SP', async () => {
    const { campaignId, vest } = await setup();
    // #272 opposed: 8 + 5 + 5 = 18 vs the player's DEX 7 + Evasion 0 + d10 3 = 10 hits;
    // effective ceil(11/2) = 6; 3d6 = 5 + 1 + 1 = 7, 1 through
    const res = await npcAttacksPlayer(service, campaignId, { stat: 8, skill: 5, kind: 'melee' }, { weaponDamage: '3d6', location: 'body' }, seq([5, 3, 5, 1, 1]));
    expect(res.damage).toMatchObject({ armor_sp: 11, effective_sp: 6, penetrating_damage: 1, sp_after_ablation: 10 });
    expect(res.hp_after).toBe(39);
    expect(currentSp(vest)).toBe(10);
  });

  it('rest recovers 1 SP on cyberware armor; pushed rest recovers none', async () => {
    const { campaignId, skin, vest } = await setup({ skinCurrent: 6 });
    // The worn row is ablated too, and rest never restores it
    db.getDatabase().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ?')
      .run(JSON.stringify({ ...BODY11, current_sp: 9 }), vest);

    const pushed = await service.rest(campaignId, { pushed: true });
    expect(pushed.armor_recovered).toEqual([]);
    expect(currentSp(skin)).toBe(6);

    const rested = await service.rest(campaignId);
    expect(rested.armor_recovered).toEqual([{ inventory_id: skin, name: SKIN.name, sp_before: 6, sp_after: 7 }]);
    expect(currentSp(skin)).toBe(7);
    expect(currentSp(vest)).toBe(9);
  });

  it('repairArmor raises the worn rows covering the location and reports the effective SP', async () => {
    const { campaignId, vest, skin } = await setup({ skinCurrent: 3 });
    db.getDatabase().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ?')
      .run(JSON.stringify({ ...BODY11, current_sp: 8 }), vest);
    const res = await service.repairArmor(campaignId, 'body', 2);
    expect(res).toEqual({ location: 'body', sp_before: 8, sp_after: 10 });
    expect(currentSp(vest)).toBe(10);
    expect(currentSp(skin)).toBe(3);
    expect(readState(campaignId).character?.armor?.body_sp).toEqual({ current: 11, max: 11 });
  });

  it('a campaign without a linked inventory character keeps the world-state armor path', async () => {
    const campaignId = await createCampaign();
    const res = await npcAttacksPlayer(service, campaignId, { stat: 8, skill: 5 }, { weaponDamage: '3d6', dv: 13, location: 'body' }, seq([5, 5, 5, 5]));
    expect(res.damage).toMatchObject({ armor_sp: 11, effective_sp: 11, sp_after_ablation: 10, penetrating_damage: 4, armor_source: null });
    expect(res.damage?.ablated).toEqual([]);
    expect(readState(campaignId).character?.armor?.body_sp).toEqual({ current: 10, max: 11 });

    const status = await service.getStatus(campaignId);
    expect(status.armor.body_sp).toEqual({ current: 10, max: 11 });
    expect(status.armor.head_sp).toEqual({ current: 11, max: 11 });
    expect(status.armor.body_source).toBeNull();
    expect(status.armor.sources).toEqual([]);

    const repaired = await service.repairArmor(campaignId, 'body', 1);
    expect(repaired).toEqual({ location: 'body', sp_before: 10, sp_after: 11 });
    expect(readState(campaignId).character?.armor?.body_sp).toEqual({ current: 11, max: 11 });

    service.encounters.end(campaignId); // no day passes in a fight (#567)
    const rested = await service.rest(campaignId);
    expect(rested.armor_recovered).toEqual([]);
  });

  it('equipping armor changes combat-status SP', async () => {
    const campaignId = await createCampaign();
    const characterId = linkCharacter(campaignId);
    const vest = insertRow(characterId, 'armor', BODY11.name, { ...BODY11 }, 0);
    // A linked character with no equipped armor has SP 0 (no world-state fallback)
    let status = await service.getStatus(campaignId);
    expect(status.armor.body_sp).toEqual({ current: 0, max: 0 });
    expect(status.armor.body_source).toBeNull();

    inventory.setEquipped(characterId, vest, true);
    status = await service.getStatus(campaignId);
    expect(status.armor.body_sp).toEqual({ current: 11, max: 11 });
    expect(status.armor.body_source).toEqual({ name: BODY11.name, kind: 'worn' });
    expect(status.armor.head_sp).toEqual({ current: 0, max: 0 });
  });
});
