import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { CognitiveRenderingService } from './CognitiveRenderingService.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { writeJsonAtomic } from '../../utils/json.js';
import fs from 'fs';
import path from 'path';
import type { WorldState, WorldStateLocation, WorldStateNPC, WorldStateFact } from '../../../shared/types/session.js';

const TEST_DIR = './test-data-rendering';
const TEST_DB = path.join(TEST_DIR, 'test.sqlite');

let db: DatabaseService;
let campaignManager: CampaignManager;
let service: CognitiveRenderingService;

beforeEach(() => {
  if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true });
  fs.mkdirSync(TEST_DIR, { recursive: true });
  db = new DatabaseService(TEST_DB);
  campaignManager = new CampaignManager(db, TEST_DIR);
  service = new CognitiveRenderingService(db, campaignManager, TEST_DIR);
});

afterEach(() => {
  db.close();
  if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true });
});

async function createCampaignWithLocations() {
  const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
  const wsPath = path.join(TEST_DIR, 'campaigns', campaign.id, 'world-state.json');

  const locations: WorldStateLocation[] = [
    {
      name: 'Afterlife',
      district: 'Watson',
      type: 'bar',
      description: 'Merc hangout',
      dangerLevel: 'medium',
      notable_npcs: ['Rogue'],
      notes: 'Secret intel drops here',
    },
    {
      name: 'Corpo Plaza',
      district: 'City Center',
      type: 'commercial',
      description: 'Corporate district',
      dangerLevel: 'low',
      notable_npcs: [],
      notes: 'High security',
    },
    {
      name: 'Jig-Jig Street',
      district: 'Watson',
      type: 'street',
      description: 'Red light district',
      dangerLevel: 'high',
      notable_npcs: [],
      notes: 'Avoid at night',
    },
    {
      name: 'Unknown Safehouse',
      type: 'safehouse',
      description: 'Hidden location',
    },
  ];

  const npcs: WorldStateNPC[] = [
    {
      name: 'Rogue',
      handle: 'Queen of the Afterlife',
      role: 'Fixer',
      faction: 'Afterlife',
      description: 'Veteran fixer',
      stats: { INT: 8, COOL: 9, EMP: 6 },
      attitude: 'neutral',
      location_id: 'Afterlife',
      notes: 'Has connections everywhere',
    },
    {
      name: 'Random Corpo',
      role: 'Corporate',
      location_id: 'Corpo Plaza',
    },
  ];

  const facts: WorldStateFact[] = [
    {
      content: 'Rogue knows about the heist',
      category: 'relationship',
      tags: ['Afterlife', 'Watson'],
    },
    {
      content: 'Corpo Plaza has new security protocols',
      category: 'event',
      tags: ['Corpo Plaza', 'City Center'],
    },
  ];

  const state: WorldState = {
    character: {
      name: 'V',
      role: 'Solo',
      stats: { INT: 6, REF: 8, DEX: 7, COOL: 6, WILL: 5, LUCK: 4, MOVE: 6, BODY: 7, EMP: 5 },
    },
    npcs,
    locations,
    facts,
    reputation: { base: 0, faction_modifiers: {} },
    corpo_heat: { level: 0, decay: 0.1, sources: [] },
    rendering_context: {
      player_location: 'Afterlife',
      known_locations: ['Afterlife', 'Jig-Jig Street'],
      detail_overrides: {},
    },
  };

  await writeJsonAtomic(wsPath, state, TEST_DIR);
  return { campaign, state };
}

describe('CognitiveRenderingService', () => {
  describe('getDetailLevel', () => {
    it('returns immediate for same location', async () => {
      const { campaign, state } = await createCampaignWithLocations();
      const level = service.getDetailLevel('Afterlife', 'Afterlife', state);
      expect(level).toBe('immediate');
    });

    it('returns adjacent for same district', async () => {
      const { campaign, state } = await createCampaignWithLocations();
      const level = service.getDetailLevel('Afterlife', 'Jig-Jig Street', state);
      expect(level).toBe('adjacent');
    });

    it('returns distant for different district', async () => {
      const { campaign, state } = await createCampaignWithLocations();
      const level = service.getDetailLevel('Afterlife', 'Corpo Plaza', state);
      expect(level).toBe('distant');
    });

    it('returns rumored for unknown location', async () => {
      const { campaign, state } = await createCampaignWithLocations();
      const level = service.getDetailLevel('Afterlife', 'Unknown Safehouse', state);
      expect(level).toBe('rumored');
    });

    it('respects detail overrides', async () => {
      const { campaign, state } = await createCampaignWithLocations();
      state.rendering_context!.detail_overrides['Corpo Plaza'] = 'immediate';
      const level = service.getDetailLevel('Afterlife', 'Corpo Plaza', state);
      expect(level).toBe('immediate');
    });
  });

  describe('filterLocationInfo', () => {
    const testLocation: WorldStateLocation = {
      name: 'Test Location',
      district: 'Watson',
      type: 'bar',
      description: 'A place',
      dangerLevel: 'medium',
      notable_npcs: ['NPC1'],
      notes: 'Secret notes',
    };

    it('returns all fields for immediate', () => {
      const result = service.filterLocationInfo(testLocation, 'immediate');
      expect(result.detail_level).toBe('immediate');
      expect(result.filtered_fields).toEqual([]);
      const parsed = JSON.parse(result.content);
      expect(parsed.notes).toBe('Secret notes');
      expect(parsed.dangerLevel).toBe('medium');
    });

    it('removes notes and dangerLevel for adjacent', () => {
      const result = service.filterLocationInfo(testLocation, 'adjacent');
      expect(result.detail_level).toBe('adjacent');
      expect(result.filtered_fields).toContain('notes');
      expect(result.filtered_fields).toContain('dangerLevel');
      const parsed = JSON.parse(result.content);
      expect(parsed.notes).toBeUndefined();
      expect(parsed.dangerLevel).toBeUndefined();
      expect(parsed.name).toBe('Test Location');
      expect(parsed.description).toBe('A place');
    });

    it('returns only name and district for distant', () => {
      const result = service.filterLocationInfo(testLocation, 'distant');
      expect(result.detail_level).toBe('distant');
      expect(result.filtered_fields.length).toBeGreaterThan(2);
      const parsed = JSON.parse(result.content);
      expect(parsed.name).toBe('Test Location');
      expect(parsed.district).toBe('Watson');
      expect(parsed.description).toBeUndefined();
    });

    it('returns only name with rumor marker for rumored', () => {
      const result = service.filterLocationInfo(testLocation, 'rumored');
      expect(result.detail_level).toBe('rumored');
      const parsed = JSON.parse(result.content);
      expect(parsed.name).toBe('Test Location');
      expect(parsed.rumor).toBeDefined();
      expect(parsed.district).toBeUndefined();
    });
  });

  describe('filterNPCInfo', () => {
    const testNPC: WorldStateNPC = {
      name: 'Test NPC',
      handle: 'The Tester',
      role: 'Fixer',
      faction: 'Test Faction',
      description: 'A test character',
      stats: { INT: 8, COOL: 9 },
      attitude: 'neutral',
      location_id: 'Test Location',
      notes: 'Secret info',
    };

    it('returns all fields for immediate', () => {
      const result = service.filterNPCInfo(testNPC, 'immediate');
      expect(result.detail_level).toBe('immediate');
      expect(result.filtered_fields).toEqual([]);
      const parsed = JSON.parse(result.content);
      expect(parsed.stats).toEqual({ INT: 8, COOL: 9 });
    });

    it('removes stats for adjacent', () => {
      const result = service.filterNPCInfo(testNPC, 'adjacent');
      expect(result.detail_level).toBe('adjacent');
      expect(result.filtered_fields).toContain('stats');
      const parsed = JSON.parse(result.content);
      expect(parsed.stats).toBeUndefined();
      expect(parsed.name).toBe('Test NPC');
      expect(parsed.role).toBe('Fixer');
      expect(parsed.description).toBe('A test character');
    });

    it('returns only name and role for distant', () => {
      const result = service.filterNPCInfo(testNPC, 'distant');
      expect(result.detail_level).toBe('distant');
      const parsed = JSON.parse(result.content);
      expect(parsed.name).toBe('Test NPC');
      expect(parsed.role).toBe('Fixer');
      expect(parsed.description).toBeUndefined();
    });

    it('returns only name for rumored', () => {
      const result = service.filterNPCInfo(testNPC, 'rumored');
      expect(result.detail_level).toBe('rumored');
      const parsed = JSON.parse(result.content);
      expect(parsed.name).toBe('Test NPC');
      expect(parsed.role).toBeUndefined();
    });
  });

  describe('filterFactInfo', () => {
    const testFact: WorldStateFact = {
      content: 'Secret information',
      category: 'lore',
      tags: ['important'],
    };

    it('returns full fact for immediate and adjacent', () => {
      const immediateResult = service.filterFactInfo(testFact, 'immediate');
      const adjacentResult = service.filterFactInfo(testFact, 'adjacent');

      expect(immediateResult.filtered_fields).toEqual([]);
      expect(adjacentResult.filtered_fields).toEqual([]);

      const parsedImmediate = JSON.parse(immediateResult.content);
      const parsedAdjacent = JSON.parse(adjacentResult.content);

      expect(parsedImmediate.content).toBe('Secret information');
      expect(parsedAdjacent.content).toBe('Secret information');
    });

    it('returns only category for distant', () => {
      const result = service.filterFactInfo(testFact, 'distant');
      expect(result.detail_level).toBe('distant');
      const parsed = JSON.parse(result.content);
      expect(parsed.category).toBe('lore');
      expect(parsed.content).toBeUndefined();
    });

    it('returns vague hint for rumored', () => {
      const result = service.filterFactInfo(testFact, 'rumored');
      expect(result.detail_level).toBe('rumored');
      const parsed = JSON.parse(result.content);
      expect(parsed.hint).toBeDefined();
      expect(parsed.content).toBeUndefined();
    });
  });

  describe('renderScene', () => {
    it('returns composite scene with all elements filtered', async () => {
      const { campaign } = await createCampaignWithLocations();

      // Player at Afterlife, rendering Afterlife (immediate)
      const scene = await service.renderScene(campaign.id, 'Afterlife');

      expect(scene.location.detail_level).toBe('immediate');
      const locationData = JSON.parse(scene.location.content);
      expect(locationData.name).toBe('Afterlife');
      expect(locationData.notes).toBeDefined(); // immediate includes notes

      expect(scene.npcs.length).toBe(1);
      expect(scene.npcs[0].detail_level).toBe('immediate');
      const npcData = JSON.parse(scene.npcs[0].content);
      expect(npcData.name).toBe('Rogue');
      expect(npcData.stats).toBeDefined(); // immediate includes stats

      expect(scene.facts.length).toBe(1);
      const factData = JSON.parse(scene.facts[0].content);
      expect(factData.content).toContain('Rogue');
    });

    it('filters based on distance when rendering different location', async () => {
      const { campaign } = await createCampaignWithLocations();

      // Player at Afterlife, rendering Corpo Plaza (distant - different district)
      const scene = await service.renderScene(campaign.id, 'Corpo Plaza');

      expect(scene.location.detail_level).toBe('distant');
      const locationData = JSON.parse(scene.location.content);
      expect(locationData.name).toBe('Corpo Plaza');
      expect(locationData.district).toBe('City Center');
      expect(locationData.description).toBeUndefined(); // distant filters description

      expect(scene.npcs.length).toBe(1);
      expect(scene.npcs[0].detail_level).toBe('distant');
    });

    it('handles empty world state', async () => {
      const campaign = await campaignManager.create({ name: 'Empty', tone: 'gritty' });
      const wsPath = path.join(TEST_DIR, 'campaigns', campaign.id, 'world-state.json');

      const emptyState: WorldState = {
        character: null,
        npcs: [],
        locations: [{ name: 'Solo Location', district: 'Nowhere' }],
        facts: [],
        reputation: { base: 0 },
        corpo_heat: { level: 0, decay: 0.1 },
      };

      await writeJsonAtomic(wsPath, emptyState, TEST_DIR);

      const scene = await service.renderScene(campaign.id, 'Solo Location');
      expect(scene.npcs).toEqual([]);
      expect(scene.facts).toEqual([]);
      expect(scene.location.detail_level).toBe('immediate'); // defaults to same location
    });

    it('throws NotFoundError for unknown location', async () => {
      const { campaign } = await createCampaignWithLocations();

      await expect(
        service.renderScene(campaign.id, 'Nonexistent Place')
      ).rejects.toThrow('Location');
    });
  });

  describe('edge cases', () => {
    it('handles no player_location set (defaults to rumored)', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      const wsPath = path.join(TEST_DIR, 'campaigns', campaign.id, 'world-state.json');

      const state: WorldState = {
        character: null,
        npcs: [],
        locations: [
          { name: 'Loc1', district: 'D1' },
          { name: 'Loc2', district: 'D2' },
        ],
        facts: [],
        reputation: { base: 0 },
        corpo_heat: { level: 0, decay: 0.1 },
        // No rendering_context at all
      };

      await writeJsonAtomic(wsPath, state, TEST_DIR);

      // When rendering without player_location, defaults to rendering target as player location
      const scene = await service.renderScene(campaign.id, 'Loc1');
      expect(scene.location.detail_level).toBe('immediate');
    });

    it('handles location without district', async () => {
      const { campaign, state } = await createCampaignWithLocations();
      const level = service.getDetailLevel('Afterlife', 'Unknown Safehouse', state);
      expect(level).toBe('rumored'); // No district = rumored
    });
  });
});
