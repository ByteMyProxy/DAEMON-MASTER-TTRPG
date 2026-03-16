import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { DatabaseService } from '../database/sqlite.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { NetrunningService } from './NetrunningService.js';
import { LLMClient } from '../llm/LLMClient.js';
import { writeJsonAtomic } from '../../utils/json.js';
import type { WorldState } from '../../../shared/types/session.js';

const TEST_DIR = './test-data-integration-netrunning';
const TEST_DB = path.join(TEST_DIR, 'test.sqlite');

const HAS_LLM_KEY = !!process.env.TEST_LLM_API_KEY;

function sanitizeOutput(text: string): string {
  return text.replace(/sk-[a-zA-Z0-9-_]{20,}/g, '[REDACTED]');
}

async function createCampaignWithCharacter(campaignManager: CampaignManager) {
  const campaign = await campaignManager.create({ name: 'Test Netrun', tone: 'gritty' });
  const wsPath = path.join(TEST_DIR, 'campaigns', campaign.id, 'world-state.json');
  const state: WorldState = {
    character: {
      name: 'V',
      role: 'Netrunner',
      stats: { INT: 8, REF: 7, DEX: 6, COOL: 7, WILL: 8, LUCK: 5, MOVE: 6, BODY: 5, EMP: 6 },
      hp: { current: 35, max: 35 },
      armor: { head: 7, body: 11 },
      death_save: 0,
      critical_injuries: [],
    },
    npcs: [],
    locations: [],
    facts: [],
    reputation: { base: 0, faction_modifiers: {} },
    corpo_heat: { level: 0, decay: 0.1, sources: [] },
  };
  await writeJsonAtomic(wsPath, state, TEST_DIR);
  return campaign;
}

describe.skipIf(!HAS_LLM_KEY)('NetrunningService Integration', () => {
  let db: DatabaseService;
  let campaignManager: CampaignManager;
  let llmClient: LLMClient;
  let service: NetrunningService;

  beforeEach(() => {
    if (fs.existsSync(TEST_DIR)) {
      fs.rmSync(TEST_DIR, { recursive: true, force: true });
    }
    fs.mkdirSync(TEST_DIR, { recursive: true });

    db = new DatabaseService(TEST_DB);
    campaignManager = new CampaignManager(db, TEST_DIR);
    llmClient = new LLMClient();
    service = new NetrunningService(db, campaignManager, llmClient, TEST_DIR);
  });

  afterEach(() => {
    db.close();
    if (fs.existsSync(TEST_DIR)) {
      fs.rmSync(TEST_DIR, { recursive: true, force: true });
    }
  });

  it('should generate architecture, dive, navigate, and end dive', async () => {
    try {
      const campaign = await createCampaignWithCharacter(campaignManager);

      // Generate architecture with difficulty 3
      console.log('Generating architecture with LLM...');
      const floors = await service.generateArchitecture(campaign.id, 3);

      expect(floors).toBeDefined();
      expect(floors.length).toBe(3);
      console.log(`Generated ${floors.length} floors`);

      for (let i = 0; i < floors.length; i++) {
        const floor = floors[i];
        expect(floor.level).toBe(String(i));
        expect(floor.description).toBeTruthy();
        console.log(`Floor ${i}: ${floor.description}`);
        console.log(`  ICE count: ${floor.ice?.length || 0}`);
      }

      // Save architecture
      await service.saveArchitecture(campaign.id, 'test-net', floors);
      console.log('Architecture saved');

      // Initiate dive
      const diveState = await service.initiateDive(campaign.id, 'test-net');
      expect(diveState.active).toBe(true);
      expect(diveState.current_floor).toBe(0);
      expect(diveState.floor_count).toBe(3);
      expect(diveState.floors).toHaveLength(3);
      console.log('Dive initiated on floor 0');

      // Check ICE on current floor
      const currentFloor = diveState.floors[diveState.current_floor];
      console.log(`Current floor ICE count: ${currentFloor.ice?.length || 0}`);

      // Move up to floor 1
      const movedState = await service.moveFloor(campaign.id, 'up');
      expect(movedState.current_floor).toBe(1);
      expect(movedState.encounter_log).toContain('Moved up to floor 1');
      console.log('Moved up to floor 1');

      // Check ICE on floor 1
      const floor1 = movedState.floors[1];
      console.log(`Floor 1 ICE count: ${floor1.ice?.length || 0}`);

      // End dive
      const endedState = await service.endDive(campaign.id);
      expect(endedState.active).toBe(false);
      expect(endedState.encounter_log).toContain('Dive ended');
      console.log('Dive ended successfully');

      console.log('✓ Full netrunning lifecycle completed');
    } catch (error) {
      console.error('Test failed:', sanitizeOutput(String(error)));
      throw error;
    }
  }, 30000); // 30s timeout for LLM calls
});
