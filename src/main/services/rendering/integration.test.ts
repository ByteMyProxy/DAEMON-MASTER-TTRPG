import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { DatabaseService } from '../database/sqlite.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { CognitiveRenderingService } from './CognitiveRenderingService.js';
import { writeJsonAtomic } from '../../utils/json.js';
import type { WorldState } from '../../../shared/types/session.js';

const TEST_DIR = './test-data-integration-rendering';
const TEST_DB = path.join(TEST_DIR, 'test.sqlite');

const HAS_LLM_KEY = !!process.env.TEST_LLM_API_KEY;

function sanitizeOutput(text: string): string {
  return text.replace(/sk-[a-zA-Z0-9-_]{20,}/g, '[REDACTED]');
}

async function createCampaignWithWorldState(campaignManager: CampaignManager) {
  const campaign = await campaignManager.create({ name: 'Test Rendering', tone: 'gritty' });
  const wsPath = path.join(TEST_DIR, 'campaigns', campaign.id, 'world-state.json');
  const state: WorldState = {
    character: {
      name: 'V',
      role: 'Solo',
      stats: { INT: 8, REF: 7, DEX: 6, COOL: 7, WILL: 8, LUCK: 5, MOVE: 6, BODY: 5, EMP: 6 },
      hp: { current: 35, max: 35 },
      armor: { head: 7, body: 11 },
      death_save: 0,
      critical_injuries: [],
    },
    npcs: [
      {
        name: 'Rogue',
        handle: 'Queen of the Afterlife',
        role: 'Fixer',
        faction: 'Afterlife',
        description: 'Legendary fixer who runs the Afterlife club',
        stats: { INT: 8, REF: 7, DEX: 6, COOL: 9, WILL: 8, LUCK: 5, MOVE: 6, BODY: 5, EMP: 7 },
        attitude: 'neutral',
        location_id: 'Afterlife',
        notes: ['Has deep connections with all major fixers'],
        source: 'core-rulebook',
      },
      {
        name: 'Wakako',
        role: 'Fixer',
        faction: 'Tyger Claws',
        description: 'Japantown fixer with Tyger Claws connections',
        attitude: 'friendly',
        location_id: 'Japantown',
        source: 'generated',
      },
    ],
    locations: [
      {
        name: 'Afterlife',
        district: 'Watson',
        type: 'bar',
        description: 'Iconic mercenary hangout in Night City',
        notable_npcs: ['Rogue'],
        dangerLevel: 'low',
        notes: ['Safe zone for known mercs'],
        source: 'core-rulebook',
      },
      {
        name: 'Japantown',
        district: 'Westbrook',
        type: 'district',
        description: 'Cultural center with heavy Tyger Claws presence',
        notable_npcs: ['Wakako'],
        dangerLevel: 'medium',
        source: 'core-rulebook',
      },
      {
        name: 'Abandoned Factory',
        district: 'Pacifica',
        type: 'industrial',
        description: 'Derelict factory rumored to be a gang hideout',
        dangerLevel: 'high',
        source: 'generated',
      },
    ],
    facts: [
      {
        content: 'Rogue knows about a major corporate data leak',
        category: 'intel',
        tags: ['Afterlife', 'Rogue'],
        source: 'conversation',
        created_at: new Date().toISOString(),
      },
      {
        content: 'Tyger Claws are planning a raid on a rival gang',
        category: 'gang-activity',
        tags: ['Japantown', 'Tyger Claws'],
        source: 'street-rumor',
        created_at: new Date().toISOString(),
      },
    ],
    reputation: { base: 0, faction_modifiers: {} },
    corpo_heat: { level: 0, decay: 0.1, sources: [] },
    rendering_context: {
      player_location: 'Afterlife',
    },
  };
  await writeJsonAtomic(wsPath, state, TEST_DIR);
  return campaign;
}

describe.skipIf(!HAS_LLM_KEY)('CognitiveRenderingService Integration', () => {
  let db: DatabaseService;
  let campaignManager: CampaignManager;
  let service: CognitiveRenderingService;

  beforeEach(() => {
    if (fs.existsSync(TEST_DIR)) {
      fs.rmSync(TEST_DIR, { recursive: true, force: true });
    }
    fs.mkdirSync(TEST_DIR, { recursive: true });

    db = new DatabaseService(TEST_DB);
    campaignManager = new CampaignManager(db, TEST_DIR);
    service = new CognitiveRenderingService(db, campaignManager, TEST_DIR);
  });

  afterEach(() => {
    db.close();
    if (fs.existsSync(TEST_DIR)) {
      fs.rmSync(TEST_DIR, { recursive: true, force: true });
    }
  });

  it('should filter location info based on detail level', async () => {
    try {
      const campaign = await createCampaignWithWorldState(campaignManager);
      const wsPath = path.join(TEST_DIR, 'campaigns', campaign.id, 'world-state.json');
      const { readJson } = await import('../../utils/json.js');
      const state = await readJson<WorldState>(wsPath, {} as WorldState, TEST_DIR);

      const afterlife = state.locations.find(l => l.name === 'Afterlife')!;
      const japantown = state.locations.find(l => l.name === 'Japantown')!;
      const factory = state.locations.find(l => l.name === 'Abandoned Factory')!;

      // Immediate (same location) - 100% info
      const immediate = service.filterLocationInfo(afterlife, 'immediate');
      expect(immediate.detail_level).toBe('immediate');
      expect(immediate.filtered_fields).toHaveLength(0);
      expect(immediate.content).toContain('notes');
      expect(immediate.content).toContain('dangerLevel');
      console.log('Immediate detail: 100% fields visible');

      // Adjacent (same district) - 60% info
      const adjacent = service.filterLocationInfo(japantown, 'adjacent');
      expect(adjacent.detail_level).toBe('adjacent');
      expect(adjacent.filtered_fields).toContain('notes');
      expect(adjacent.filtered_fields).toContain('dangerLevel');
      expect(adjacent.content).toContain('description');
      expect(adjacent.content).not.toContain('dangerLevel');
      console.log('Adjacent detail: notes and dangerLevel filtered');

      // Distant (different district) - 20% info
      const distant = service.filterLocationInfo(factory, 'distant');
      expect(distant.detail_level).toBe('distant');
      expect(distant.filtered_fields.length).toBeGreaterThan(2);
      expect(distant.content).toContain('name');
      expect(distant.content).toContain('district');
      expect(distant.content).not.toContain('description');
      console.log('Distant detail: only name and district visible');

      // Rumored - 5% info
      const rumored = service.filterLocationInfo(factory, 'rumored');
      expect(rumored.detail_level).toBe('rumored');
      expect(rumored.content).toContain('rumor');
      expect(rumored.content).not.toContain('district');
      console.log('Rumored detail: only vague hint visible');

      console.log('✓ Location filtering validated');
    } catch (error) {
      console.error('Test failed:', sanitizeOutput(String(error)));
      throw error;
    }
  });

  it('should filter NPC info based on detail level', async () => {
    try {
      const campaign = await createCampaignWithWorldState(campaignManager);
      const wsPath = path.join(TEST_DIR, 'campaigns', campaign.id, 'world-state.json');
      const { readJson } = await import('../../utils/json.js');
      const state = await readJson<WorldState>(wsPath, {} as WorldState, TEST_DIR);

      const rogue = state.npcs.find(n => n.name === 'Rogue')!;

      // Immediate - full info
      const immediate = service.filterNPCInfo(rogue, 'immediate');
      expect(immediate.content).toContain('stats');
      expect(immediate.content).toContain('attitude');
      console.log('Immediate NPC: full stats visible');

      // Adjacent - no stats
      const adjacent = service.filterNPCInfo(rogue, 'adjacent');
      expect(adjacent.filtered_fields).toContain('stats');
      expect(adjacent.content).not.toContain('stats');
      expect(adjacent.content).toContain('description');
      console.log('Adjacent NPC: stats filtered');

      // Distant - name and role only
      const distant = service.filterNPCInfo(rogue, 'distant');
      expect(distant.content).toContain('name');
      expect(distant.content).toContain('role');
      expect(distant.content).not.toContain('description');
      console.log('Distant NPC: name and role only');

      // Rumored - name only
      const rumored = service.filterNPCInfo(rogue, 'rumored');
      expect(rumored.content).toContain('Rogue');
      expect(rumored.content).not.toContain('role');
      console.log('Rumored NPC: name only');

      console.log('✓ NPC filtering validated');
    } catch (error) {
      console.error('Test failed:', sanitizeOutput(String(error)));
      throw error;
    }
  });

  it('should render a complete scene', async () => {
    try {
      const campaign = await createCampaignWithWorldState(campaignManager);

      // Render scene at Afterlife (player location)
      const scene = await service.renderScene(campaign.id, 'Afterlife');

      expect(scene.location.detail_level).toBe('immediate');
      expect(scene.npcs.length).toBeGreaterThan(0);
      expect(scene.facts.length).toBeGreaterThan(0);

      console.log('Scene rendered:');
      console.log(`  Location detail: ${scene.location.detail_level}`);
      console.log(`  NPCs: ${scene.npcs.length}`);
      console.log(`  Facts: ${scene.facts.length}`);

      // Verify NPCs at this location
      const rogueListed = scene.npcs.some(npc =>
        npc.content.includes('Rogue')
      );
      expect(rogueListed).toBe(true);
      console.log('  ✓ Rogue present at Afterlife');

      // Verify facts tagged with location
      const relevantFacts = scene.facts.filter(fact =>
        fact.content.includes('Rogue') || fact.content.includes('Afterlife')
      );
      expect(relevantFacts.length).toBeGreaterThan(0);
      console.log(`  ✓ ${relevantFacts.length} relevant fact(s) included`);

      console.log('✓ Complete scene rendering validated');
    } catch (error) {
      console.error('Test failed:', sanitizeOutput(String(error)));
      throw error;
    }
  });
});
