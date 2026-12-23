/**
 * E2E Tests: Character-Campaign Integration
 *
 * Tests the complete character-campaign assignment and export flows,
 * validating data integrity between SQLite and world-state.json.
 *
 * NOTE: Some older tests in this file use service-layer methods directly
 * for assignment/export operations. This is historical -- the auth middleware
 * (src/main/middleware/auth.ts) uses (req as ServiceRequest).services correctly,
 * and supertest imports the same app instance with services attached.
 * Newer tests (e.g., Assignment Conflict 409) use supertest HTTP requests directly.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { app } from '../../main/server.js';
import { DatabaseService } from '../../main/services/database/sqlite.js';
import { CampaignManager } from '../../main/services/campaign/CampaignManager.js';
import { CharacterManager } from '../../main/services/character/CharacterManager.js';
import { GameDataService } from '../../main/services/GameDataService.js';
import { InventoryService } from '../../main/services/inventory/InventoryService.js';
import fs from 'fs';
import path from 'path';
import type { CyberpunkCharacter } from '../../shared/types/character.js';
import type { WorldState } from '../../shared/types/session.js';
import type { Campaign } from '../../shared/types/campaign.js';
import type { LibraryCharacter } from '../../shared/types/character.js';
import { legalBuild, legalStats } from '../../shared/data/__fixtures__/legalCharacter.js';

// Set test environment to prevent server from listening
process.env.NODE_ENV = 'test';

const TEST_DIR = './test-data-e2e';
const TEST_DB = path.join(TEST_DIR, 'test.sqlite');

let db: DatabaseService;
let campaignManager: CampaignManager;
let characterManager: CharacterManager;
let gameDataService: GameDataService;
let inventoryService: InventoryService;

// Helper: Create valid test character data
const createValidCharacter = (): CyberpunkCharacter => ({
  name: 'V',
  role: 'Solo',
  ...legalBuild({ BODY: 7, EMP: 5 }),
  hp: { current: 40, max: 40 },
  cyberware: [
    { name: 'Cybereyes', type: 'neuralware', humanity_cost: 7, active: true }
  ],
  gear: ['Medkit', 'Ammo'],
  weapons: [
    { name: 'Heavy Pistol', type: 'ranged', damage: '3d6', equipped: true }
  ]
});

// Helper: Create test character in library via service layer (ensures same DB instance)
async function createTestCharacter(overrides: Partial<CyberpunkCharacter> = {}): Promise<LibraryCharacter> {
  const characterData = { ...createValidCharacter(), ...overrides };
  return await characterManager.create({ data: characterData });
}

// Helper: A character past the creation limits (#480), stored the way the campaign export route stores one
async function createAdvancedCharacter(data: CyberpunkCharacter): Promise<LibraryCharacter> {
  return await characterManager.create({ data }, { seedMoney: 'payload' });
}

// Helper: Create test campaign via service layer
async function createTestCampaign(name: string = 'Test Campaign'): Promise<Campaign> {
  return await campaignManager.create({ name, tone: 'gritty' });
}

// Helper: Read world-state.json for a campaign
function readWorldState(campaignId: string): WorldState {
  const wsPath = path.join(TEST_DIR, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: path-join-resolve-traversal -- test helper; campaignId is a UUID returned by the API under our control
  expect(fs.existsSync(wsPath)).toBe(true);
  return JSON.parse(fs.readFileSync(wsPath, 'utf-8')) as WorldState;
}

// Helper: Update world-state.json character directly (simulates in-game mutations)
function modifyWorldStateCharacter(campaignId: string, updates: Partial<CyberpunkCharacter>): void {
  const wsPath = path.join(TEST_DIR, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: path-join-resolve-traversal -- test helper; campaignId is a UUID returned by the API under our control
  const worldState = readWorldState(campaignId);

  if (!worldState.character) {
    throw new Error('No character in world state to modify');
  }

  worldState.character = { ...worldState.character, ...updates };
  fs.writeFileSync(wsPath, JSON.stringify(worldState, null, 2), 'utf-8');

  // #292 (F8): exportCharacter overlays the fields characters.data is authoritative for (skills, ip,
  // role_ability_rank, humanity); in play IpService writes them there, so the simulation does too.
  const authoritative = (['skills', 'ip', 'role_ability_rank', 'humanity'] as const).filter(k => k in updates);
  if (authoritative.length > 0) {
    const row = db.getDatabase().prepare('SELECT id, data FROM characters WHERE campaign_id = ?').get(campaignId) as { id: string; data: string };
    const data = JSON.parse(row.data) as Record<string, unknown>;
    for (const k of authoritative) data[k] = updates[k];
    db.getDatabase().prepare('UPDATE characters SET data = ? WHERE id = ?').run(JSON.stringify(data), row.id);
  }
}

beforeEach(() => {
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true });
  }
  fs.mkdirSync(TEST_DIR, { recursive: true });

  db = new DatabaseService(TEST_DB);
  gameDataService = new GameDataService();
  gameDataService.init();
  inventoryService = new InventoryService(db, gameDataService);
  campaignManager = new CampaignManager(db, TEST_DIR, inventoryService);
  characterManager = new CharacterManager(db, inventoryService);
});

afterEach(() => {
  db.close();
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true });
  }
});

describe('Character-Campaign Integration E2E', () => {
  describe('Assignment Flow (Service Layer)', () => {
    it('should assign library character to campaign and update world-state.json', async () => {
      // 1. Create character in library
      const character = await createTestCharacter({ name: 'Johnny Silverhand', role: 'Rockerboy' });

      // 2. Create campaign
      const campaign = await createTestCampaign('Night City Blues');

      // 3. Assign character to campaign via service layer
      await campaignManager.assignCharacter(campaign.id, character.data);

      // 4. Verify world-state.json contains character
      const worldState = readWorldState(campaign.id);
      expect(worldState.character).not.toBeNull();
      expect(worldState.character!.name).toBe('Johnny Silverhand');
      expect(worldState.character!.role).toBe('Rockerboy');
      expect(worldState.character!.stats).toEqual(character.data.stats);

      // 5. Verify campaign.character_name updated
      const updatedCampaign = await campaignManager.get(campaign.id);
      expect(updatedCampaign).not.toBeNull();
      expect(updatedCampaign!.character_name).toBe('Johnny Silverhand');
    });

    // Service layer allows direct replacement (route handler enforces 409 conflict check)
    it('should replace existing character when assigning new one', async () => {
      const char1 = await createTestCharacter({ name: 'V' });
      const char2 = await createTestCharacter({ name: 'Johnny' });
      const campaign = await createTestCampaign();

      // Assign first character
      await campaignManager.assignCharacter(campaign.id, char1.data);
      const wsAfterFirst = readWorldState(campaign.id);
      expect(wsAfterFirst.character!.name).toBe('V');

      // Assign second character (should replace)
      await campaignManager.assignCharacter(campaign.id, char2.data);
      const wsAfterSecond = readWorldState(campaign.id);
      expect(wsAfterSecond.character!.name).toBe('Johnny');
    });

    it('should preserve all character fields during assignment (snapshot isolation)', async () => {
      const characterData: CyberpunkCharacter = {
        name: 'Test Merc',
        role: 'Solo',
        stats: { INT: 6, REF: 8, DEX: 7, TECH: 5, COOL: 6, WILL: 5, LUCK: 4, MOVE: 7, BODY: 7, EMP: 5 },
        hp: { current: 35, max: 40 },
        skills: [
          { name: 'Handgun', level: 6, stat: 'REF' },
          { name: 'Stealth', level: 4, stat: 'DEX' }
        ],
        cyberware: [
          { name: 'Cybereyes', type: 'neuralware', humanity_cost: 7, active: true },
          { name: 'Cyberarm', type: 'cyberarm', humanity_cost: 10, active: true }
        ],
        gear: ['Armor Jacket', 'Ammo'],
        weapons: [
          { name: 'Assault Rifle', type: 'ranged', damage: '5d6', equipped: true }
        ]
      };

      const character = await createAdvancedCharacter(characterData);
      const campaign = await createTestCampaign();

      await campaignManager.assignCharacter(campaign.id, character.data);

      const worldState = readWorldState(campaign.id);
      const assignedChar = worldState.character!;

      // Verify all fields preserved
      expect(assignedChar.name).toBe(characterData.name);
      expect(assignedChar.role).toBe(characterData.role);
      expect(assignedChar.stats).toEqual(characterData.stats);
      expect(assignedChar.hp).toEqual(characterData.hp);
      expect(assignedChar.skills).toEqual(characterData.skills);
      expect(assignedChar.cyberware).toEqual(characterData.cyberware);
      expect(assignedChar.gear).toEqual(characterData.gear);
      expect(assignedChar.weapons).toEqual(characterData.weapons);
    });
  });

  describe('Export Flow (Service Layer)', () => {
    it('should export campaign character as new library entry', async () => {
      // Create character with specific name for this test
      const originalChar = await createTestCharacter({
        name: 'Export Test Char', stat_rank: 'major_hero', stats: legalStats({}, 'major_hero'), // #482
      });
      const campaign = await createTestCampaign();

      // Assign character
      await campaignManager.assignCharacter(campaign.id, originalChar.data);

      // Verify assignment succeeded before modifying
      const wsBeforeMod = readWorldState(campaign.id);
      expect(wsBeforeMod.character).not.toBeNull();

      // Modify character in campaign (simulate in-game mutations)
      modifyWorldStateCharacter(campaign.id, {
        hp: { current: 20, max: 40 },
        skills: [
          { name: 'Handgun', level: 7, stat: 'REF' }, // Increased level
          { name: 'Athletics', level: 3, stat: 'DEX' },
          { name: 'Stealth', level: 2, stat: 'DEX' } // New skill
        ]
      });

      // Export character via service layer
      const exportedCharData = await campaignManager.exportCharacter(campaign.id);
      expect(exportedCharData).not.toBeNull();

      // Create library entry from exported data (new character in same test's DB instance)
      const libraryChar = await createAdvancedCharacter(exportedCharData!);

      // Verify mutations were preserved in export
      expect(libraryChar.data.hp.current).toBe(20);
      expect(libraryChar.data.hp.max).toBe(40);
      expect(libraryChar.data.stat_rank).toBe('major_hero');
      expect(libraryChar.data.skills).toHaveLength(3);
      expect(libraryChar.data.skills.find(s => s.name === 'Handgun')?.level).toBe(7);

      // Verify original library character is unchanged (snapshot isolation)
      // Use the same characterManager instance that created it
      const originalFetched = await characterManager.get(originalChar.id);
      expect(originalFetched).not.toBeNull();
      if (originalFetched) {
        expect(originalFetched.data.hp.current).toBe(40); // Original HP
        expect(originalFetched.data.skills).toEqual(originalChar.data.skills); // Original skills
      }
    });

    it('should return null when exporting from campaign with no character', async () => {
      const campaign = await createTestCampaign();

      const result = await campaignManager.exportCharacter(campaign.id);
      expect(result).toBeNull();
    });

    it('should handle complex character with all fields populated', async () => {
      const complexChar: CyberpunkCharacter = {
        name: 'Maxed Out Merc',
        role: 'Netrunner',
        stats: { INT: 10, REF: 8, DEX: 7, TECH: 9, COOL: 8, WILL: 9, LUCK: 6, MOVE: 7, BODY: 6, EMP: 5 },
        hp: { current: 25, max: 50 },
        skills: [
          { name: 'Interface', level: 10, stat: 'TECH' },
          { name: 'Programming', level: 8, stat: 'TECH' },
          { name: 'Electronics', level: 6, stat: 'TECH' },
          { name: 'Stealth', level: 5, stat: 'DEX' },
          { name: 'Handgun', level: 4, stat: 'REF' }
        ],
        cyberware: [
          { name: 'Neural Link', type: 'neuralware', humanity_cost: 14, active: true },
          { name: 'Cyberdeck', type: 'neuralware', humanity_cost: 10, active: true },
          { name: 'Cybereyes', type: 'neuralware', humanity_cost: 7, active: true }
        ],
        gear: ['Programs', 'Armor Jacket', 'Tech Tools'],
        weapons: [
          { name: 'Light Pistol', type: 'ranged', damage: '2d6', equipped: true },
          { name: 'Monowire', type: 'melee', damage: '3d6', equipped: false }
        ]
      };

      const character = await createAdvancedCharacter(complexChar);
      const campaign = await createTestCampaign();

      await campaignManager.assignCharacter(campaign.id, character.data);

      // Modify heavily (increase skill levels, cap at 10)
      const updatedSkills = complexChar.skills.map(s => ({ ...s, level: Math.min(10, s.level + 2) }));
      modifyWorldStateCharacter(campaign.id, {
        hp: { current: 10, max: 50 },
        skills: updatedSkills
      });

      const exportedData = await campaignManager.exportCharacter(campaign.id);
      expect(exportedData).not.toBeNull();

      const exported = await createAdvancedCharacter(exportedData!);

      // Verify all complex fields preserved
      expect(exported.data.hp.current).toBe(10);
      expect(exported.data.skills).toHaveLength(5);
      // Verify skills increased: Interface 10->10, Programming 8->10, Electronics 6->8
      expect(exported.data.skills.find(s => s.name === 'Programming')?.level).toBe(10);
      expect(exported.data.skills.find(s => s.name === 'Electronics')?.level).toBe(8);
      expect(exported.data.cyberware).toHaveLength(3);
      expect(exported.data.gear).toHaveLength(3);
      expect(exported.data.weapons).toHaveLength(2);
    });
  });

  describe('Data Integrity', () => {
    it('should maintain SQLite ↔ world-state.json synchronization', async () => {
      const character = await createTestCharacter({ name: 'Sync Test' });
      const campaign = await createTestCampaign();

      // Assign character
      await campaignManager.assignCharacter(campaign.id, character.data);

      // Read from both sources
      const campaignFromDB = await campaignManager.get(campaign.id);
      const worldState = readWorldState(campaign.id);

      // Verify synchronization
      expect(campaignFromDB).not.toBeNull();
      expect(campaignFromDB!.character_name).toBe('Sync Test');
      expect(worldState.character!.name).toBe('Sync Test');
    });

    it('should preserve NPCs, locations, and facts during character assignment', async () => {
      const character = await createTestCharacter();
      const campaign = await createTestCampaign();

      // Manually add world state data
      const wsPath = path.join(TEST_DIR, 'campaigns', campaign.id, 'world-state.json'); // nosemgrep: path-join-resolve-traversal -- test helper; campaign.id is a UUID returned by the API under our control
      const initialState: WorldState = {
        character: null,
        npcs: [{ name: 'Rogue', role: 'Fixer', faction: 'Afterlife', attitude: 'friendly' }],
        locations: [{ name: 'Afterlife Bar', district: 'Watson', type: 'bar', dangerLevel: 'moderate' }],
        facts: [{ content: 'The Afterlife is a legendary merc hangout', category: 'lore' }],
        reputation: { base: 5, faction_modifiers: { 'Nomads': 3 } },
        corpo_heat: { level: 2, decay: 0.1, sources: ['Arasaka job'] }
      };
      fs.writeFileSync(wsPath, JSON.stringify(initialState, null, 2), 'utf-8');

      // Assign character
      await campaignManager.assignCharacter(campaign.id, character.data);

      // Verify other world state data preserved
      const worldState = readWorldState(campaign.id);
      expect(worldState.character).not.toBeNull();
      expect(worldState.npcs).toEqual(initialState.npcs);
      expect(worldState.locations).toEqual(initialState.locations);
      expect(worldState.facts).toEqual(initialState.facts);
      expect(worldState.reputation).toEqual(initialState.reputation);
      expect(worldState.corpo_heat).toEqual(initialState.corpo_heat);
    });
  });

  describe('Edge Cases', () => {
    it('should handle character with minimal data', async () => {
      const minimalChar: CyberpunkCharacter = {
        name: 'Minimal',
        role: 'Solo',
        stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 5, EMP: 5 },
        hp: { current: 25, max: 25 },
        skills: [],
        cyberware: [],
        gear: [],
        weapons: []
      };

      const character = await createAdvancedCharacter(minimalChar);
      const campaign = await createTestCampaign();

      await campaignManager.assignCharacter(campaign.id, character.data);

      const worldState = readWorldState(campaign.id);
      expect(worldState.character!.name).toBe('Minimal');
      expect(worldState.character!.skills).toEqual([]);
    });

    it('should handle deletion of campaign after character assignment', async () => {
      const character = await createTestCharacter({ name: 'Campaign Delete Test' });
      const campaign = await createTestCampaign('Delete Test Campaign');

      await campaignManager.assignCharacter(campaign.id, character.data);

      // Verify character exists before campaign deletion
      const charBeforeDelete = await characterManager.get(character.id);
      expect(charBeforeDelete).not.toBeNull();

      // Delete campaign
      await campaignManager.delete(campaign.id);

      // Verify original library character still exists (uses same DB connection)
      const charAfterDelete = await characterManager.get(character.id);
      expect(charAfterDelete).not.toBeNull();
      if (charAfterDelete) {
        expect(charAfterDelete.id).toBe(character.id);
      }

      // Verify campaign directory removed
      const campaignDir = path.join(TEST_DIR, 'campaigns', campaign.id); // nosemgrep: path-join-resolve-traversal -- test helper; campaign.id is a UUID returned by the API under our control
      expect(fs.existsSync(campaignDir)).toBe(false);
    });

    it('should handle deletion of library character after assignment', async () => {
      const character = await createTestCharacter({ name: 'Char Delete Test' });
      const campaign = await createTestCampaign();

      await campaignManager.assignCharacter(campaign.id, character.data);

      // Verify character is in world-state before deletion
      const wsBeforeDelete = readWorldState(campaign.id);
      expect(wsBeforeDelete.character).not.toBeNull();
      expect(wsBeforeDelete.character!.name).toBe('Char Delete Test');

      // Verify character exists in library before deletion
      const charBeforeDelete = await characterManager.get(character.id);
      expect(charBeforeDelete).not.toBeNull();

      // Delete library character
      await characterManager.delete(character.id);

      // Verify deletion from library
      const charAfterDelete = await characterManager.get(character.id);
      expect(charAfterDelete).toBeNull();

      // Campaign world-state.json should still have character (snapshot isolation)
      const worldState = readWorldState(campaign.id);
      expect(worldState.character).not.toBeNull();
      expect(worldState.character!.name).toBe('Char Delete Test');
    });
  });

  describe('Character Library CRUD via API', () => {
    it('should create, retrieve, update, and delete characters', async () => {
      // Create
      const createRes = await request(app)
        .post('/api/characters')
        .send({ data: createValidCharacter() });
      expect(createRes.status).toBe(201);
      const characterId = createRes.body.id;

      // Retrieve
      const getRes = await request(app).get(`/api/characters/${characterId}`);
      expect(getRes.status).toBe(200);
      expect(getRes.body.name).toBe('V');

      // Update
      const updatedData = { ...createValidCharacter(), name: 'Johnny' };
      const updateRes = await request(app)
        .put(`/api/characters/${characterId}`)
        .send({ data: updatedData });
      expect(updateRes.status).toBe(200);
      expect(updateRes.body.name).toBe('Johnny');

      // Delete
      const deleteRes = await request(app).delete(`/api/characters/${characterId}`);
      expect(deleteRes.status).toBe(204);

      // Verify deletion
      const getAfterDelete = await request(app).get(`/api/characters/${characterId}`);
      expect(getAfterDelete.status).toBe(404);
    });

    it('should list all characters', async () => {
      // Create characters via HTTP (same DB as the app)
      await request(app).post('/api/characters').send({ data: { ...createValidCharacter(), name: 'Char1' } });
      await request(app).post('/api/characters').send({ data: { ...createValidCharacter(), name: 'Char2' } });

      const res = await request(app).get('/api/characters');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('Campaign CRUD via API', () => {
    it('should create, retrieve, activate, and delete campaigns', async () => {
      // Create
      const createRes = await request(app)
        .post('/api/campaigns')
        .send({ name: 'Test Campaign', tone: 'gritty' });
      expect(createRes.status).toBe(201);
      const campaignId = createRes.body.id;

      // Retrieve
      const getRes = await request(app).get(`/api/campaigns/${campaignId}`);
      expect(getRes.status).toBe(200);
      expect(getRes.body.name).toBe('Test Campaign');

      // Activate
      const activateRes = await request(app).post(`/api/campaigns/${campaignId}/activate`);
      expect(activateRes.status).toBe(200);

      // Verify active
      const activeRes = await request(app).get('/api/campaigns/active/current');
      expect(activeRes.status).toBe(200);
      expect(activeRes.body.id).toBe(campaignId);

      // Delete
      const deleteRes = await request(app).delete(`/api/campaigns/${campaignId}`);
      expect(deleteRes.status).toBe(204);
    });
  });

  describe('Campaign Inventory Isolation', () => {
    it('should create a campaign character row in characters table on assignment', async () => {
      const char = await createTestCharacter({ name: 'Iso Test' });
      const campaign = await createTestCampaign();

      await campaignManager.assignCharacter(campaign.id, char.data, char.id);

      // A characters row with campaign_id = campaign.id should exist
      const row = db.getDatabase()
        .prepare('SELECT id, campaign_id, source_character_id FROM characters WHERE campaign_id = ?')
        .get(campaign.id) as { id: string; campaign_id: string; source_character_id: string | null } | undefined;
      expect(row).toBeDefined();
      expect(row!.campaign_id).toBe(campaign.id);
      expect(row!.source_character_id).toBe(char.id);
    });

    it('should isolate inventory between two campaigns sharing the same library character', async () => {
      const char = await createTestCharacter({ name: 'Shared Char' });
      const campaign1 = await createTestCampaign('Camp A');
      const campaign2 = await createTestCampaign('Camp B');

      // Assign same library char to both campaigns
      await campaignManager.assignCharacter(campaign1.id, char.data, char.id);
      await campaignManager.assignCharacter(campaign2.id, char.data, char.id);

      // Each campaign gets its own campaign character row
      const row1 = db.getDatabase().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(campaign1.id) as { id: string } | undefined;
      const row2 = db.getDatabase().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(campaign2.id) as { id: string } | undefined;
      expect(row1).toBeDefined();
      expect(row2).toBeDefined();
      expect(row1!.id).not.toBe(row2!.id);

      // Give money only to campaign1's copy
      inventoryService.adjustBalance(row1!.id, 500, 'Test grant', 'adjustment');

      const bal1 = inventoryService.getBalance(row1!.id);
      const bal2 = inventoryService.getBalance(row2!.id);

      // Campaign2 balance should be unaffected
      expect(bal1).toBeGreaterThan(bal2);
    });

    it('should not expose campaign character copies in library list', async () => {
      const char = await createTestCharacter({ name: 'Library Char' });
      const campaign = await createTestCampaign();

      await campaignManager.assignCharacter(campaign.id, char.data, char.id);

      // Library list should only show library characters (campaign_id IS NULL)
      const libraryChars = await characterManager.list();
      const campaignCopies = libraryChars.filter(c => c.name === 'Library Char');
      // Only the original (campaign_id=NULL) should appear
      expect(campaignCopies).toHaveLength(1);

      // Total characters in DB: 1 library + 1 campaign copy
      const allRows = db.getDatabase()
        .prepare('SELECT id, campaign_id FROM characters WHERE name = ?')
        .all('Library Char') as Array<{ id: string; campaign_id: string | null }>;
      expect(allRows).toHaveLength(2);
      expect(allRows.filter(r => r.campaign_id === null)).toHaveLength(1);
      expect(allRows.filter(r => r.campaign_id === campaign.id)).toHaveLength(1);
    });

    it('should delete campaign character row on unassign', async () => {
      const char = await createTestCharacter({ name: 'Unassign Test' });
      const campaign = await createTestCampaign();

      await campaignManager.assignCharacter(campaign.id, char.data, char.id);

      // Verify campaign copy exists
      const rowBefore = db.getDatabase()
        .prepare('SELECT id FROM characters WHERE campaign_id = ?')
        .get(campaign.id);
      expect(rowBefore).toBeDefined();

      await campaignManager.unassignCharacter(campaign.id);

      // Campaign copy should be deleted
      const rowAfter = db.getDatabase()
        .prepare('SELECT id FROM characters WHERE campaign_id = ?')
        .get(campaign.id);
      expect(rowAfter).toBeUndefined();

      // Library character should be untouched
      const libChar = await characterManager.get(char.id);
      expect(libChar).not.toBeNull();
    });

    it('should delete campaign character rows when campaign is deleted', async () => {
      const char = await createTestCharacter({ name: 'Delete Campaign Test' });
      const campaign = await createTestCampaign();

      await campaignManager.assignCharacter(campaign.id, char.data, char.id);

      // Verify campaign copy exists before delete
      const rowBefore = db.getDatabase()
        .prepare('SELECT id FROM characters WHERE campaign_id = ?')
        .get(campaign.id);
      expect(rowBefore).toBeDefined();

      await campaignManager.delete(campaign.id);

      // Campaign copy should be gone
      const rowAfter = db.getDatabase()
        .prepare('SELECT id FROM characters WHERE campaign_id = ?')
        .get(campaign.id);
      expect(rowAfter).toBeUndefined();

      // Library character remains
      const libChar = await characterManager.get(char.id);
      expect(libChar).not.toBeNull();
    });
  });

  describe('Assignment Conflict (409)', () => {
    // These tests use HTTP endpoints exclusively (not the local service layer)
    // because supertest's app instance uses its own DB/services.

    it('should return 409 when campaign already has a character assigned', async () => {
      // Create entities via HTTP so the app's services know about them
      const char1Res = await request(app)
        .post('/api/characters')
        .send({ data: { ...createValidCharacter(), name: 'Existing Char' } });
      expect(char1Res.status).toBe(201);

      const char2Res = await request(app)
        .post('/api/characters')
        .send({ data: { ...createValidCharacter(), name: 'New Char' } });
      expect(char2Res.status).toBe(201);

      const campaignRes = await request(app)
        .post('/api/campaigns')
        .send({ name: 'Occupied Campaign', tone: 'gritty' });
      expect(campaignRes.status).toBe(201);

      // Assign first character via HTTP (should succeed -- empty campaign)
      const assignRes = await request(app)
        .post(`/api/characters/${char1Res.body.id}/assign/${campaignRes.body.id}`)
        .send({});
      expect(assignRes.status).toBe(200);

      // Attempt second assignment via HTTP -- hits the 409 conflict check
      const res = await request(app)
        .post(`/api/characters/${char2Res.body.id}/assign/${campaignRes.body.id}`)
        .send({});

      expect(res.status).toBe(409);
      expect(res.body.error).toBe('Campaign already has a character assigned');
      expect(res.body.characterName).toBe('Existing Char');
    });

    it('should allow assignment to campaign with no character', async () => {
      const charRes = await request(app)
        .post('/api/characters')
        .send({ data: { ...createValidCharacter(), name: 'Fresh Char' } });
      expect(charRes.status).toBe(201);

      const campaignRes = await request(app)
        .post('/api/campaigns')
        .send({ name: 'Empty Campaign', tone: 'gritty' });
      expect(campaignRes.status).toBe(201);

      const res = await request(app)
        .post(`/api/characters/${charRes.body.id}/assign/${campaignRes.body.id}`)
        .send({});

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);

      // Verify assignment succeeded via HTTP
      const getRes = await request(app).get(`/api/campaigns/${campaignRes.body.id}`);
      expect(getRes.body.character_name).toBe('Fresh Char');
    });

    it('should allow assignment after unassigning existing character', async () => {
      const char1Res = await request(app)
        .post('/api/characters')
        .send({ data: { ...createValidCharacter(), name: 'First' } });
      expect(char1Res.status).toBe(201);

      const char2Res = await request(app)
        .post('/api/characters')
        .send({ data: { ...createValidCharacter(), name: 'Second' } });
      expect(char2Res.status).toBe(201);

      const campaignRes = await request(app)
        .post('/api/campaigns')
        .send({ name: 'Test Campaign', tone: 'gritty' });
      expect(campaignRes.status).toBe(201);

      // Assign first character
      const assignRes = await request(app)
        .post(`/api/characters/${char1Res.body.id}/assign/${campaignRes.body.id}`)
        .send({});
      expect(assignRes.status).toBe(200);

      // Unassign via HTTP
      const unassignRes = await request(app)
        .post(`/api/campaigns/${campaignRes.body.id}/unassign-character`)
        .send({});
      expect(unassignRes.status).toBe(200);

      // Assign second character via HTTP (should succeed, no conflict)
      const res = await request(app)
        .post(`/api/characters/${char2Res.body.id}/assign/${campaignRes.body.id}`)
        .send({});

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);

      // Verify via HTTP
      const getRes = await request(app).get(`/api/campaigns/${campaignRes.body.id}`);
      expect(getRes.body.character_name).toBe('Second');
    });
  });
});
