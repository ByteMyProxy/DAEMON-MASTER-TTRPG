import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { DatabaseService } from '../database/sqlite.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { MissionService } from './MissionService.js';
import { LLMClient } from '../llm/LLMClient.js';
import { RAGSearchService } from '../rag/RAGSearchService.js';
import { CognitiveRenderingService } from '../rendering/CognitiveRenderingService.js';
import { ConsequenceService } from '../consequences/ConsequenceService.js';
import { writeJsonAtomic } from '../../utils/json.js';
import type { WorldState } from '../../../shared/types/session.js';

const TEST_DIR = './test-data-integration-missions';
const TEST_DB = path.join(TEST_DIR, 'test.sqlite');

const HAS_LLM_KEY = !!process.env.TEST_LLM_API_KEY;

function sanitizeOutput(text: string): string {
  return text.replace(/sk-[a-zA-Z0-9-_]{20,}/g, '[REDACTED]');
}

async function createCampaignWithCharacter(campaignManager: CampaignManager) {
  const campaign = await campaignManager.create({ name: 'Test Missions', tone: 'gritty' });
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
    npcs: [],
    locations: [],
    facts: [],
    reputation: { base: 0, faction_modifiers: {} },
    corpo_heat: { level: 0, decay: 0.1, sources: [] },
  };
  await writeJsonAtomic(wsPath, state, TEST_DIR);
  return campaign;
}

describe.skipIf(!HAS_LLM_KEY)('MissionService Integration', () => {
  let db: DatabaseService;
  let campaignManager: CampaignManager;
  let llmClient: LLMClient;
  let ragSearch: RAGSearchService;
  let renderingService: CognitiveRenderingService;
  let consequenceService: ConsequenceService;
  let service: MissionService;

  beforeEach(() => {
    if (fs.existsSync(TEST_DIR)) {
      fs.rmSync(TEST_DIR, { recursive: true, force: true });
    }
    fs.mkdirSync(TEST_DIR, { recursive: true });

    db = new DatabaseService(TEST_DB);
    campaignManager = new CampaignManager(db, TEST_DIR);
    llmClient = new LLMClient();

    // Mock RAGSearchService (requires ChromaDB which won't be available)
    ragSearch = { search: async () => [] } as unknown as RAGSearchService;

    // Create real instances of rendering and consequence services
    renderingService = new CognitiveRenderingService(db, campaignManager, TEST_DIR);
    consequenceService = new ConsequenceService(db, campaignManager, TEST_DIR);

    service = new MissionService(
      db,
      campaignManager,
      llmClient,
      ragSearch,
      renderingService,
      consequenceService,
      TEST_DIR
    );
  });

  afterEach(() => {
    db.close();
    if (fs.existsSync(TEST_DIR)) {
      fs.rmSync(TEST_DIR, { recursive: true, force: true });
    }
  });

  it('should generate mission via LLM, accept, reveal info, and complete', async () => {
    try {
      const campaign = await createCampaignWithCharacter(campaignManager);

      // Generate a datasteal mission
      console.log('Generating datasteal mission with LLM...');
      const mission = await service.generateMission(campaign.id, 'datasteal');

      expect(mission).toBeDefined();
      expect(mission.type).toBe('datasteal');
      expect(mission.status).toBe('available');
      expect(mission.name).toBeTruthy();
      expect(mission.objectives.length).toBeGreaterThan(0);
      expect(mission.npcs.length).toBeGreaterThan(0);

      console.log(`Generated mission: ${mission.name}`);
      console.log(`Objectives: ${mission.objectives.length}`);
      console.log(`NPCs: ${mission.npcs.length}`);
      console.log(`Complications: ${mission.complications.length}`);

      // Accept the mission
      const accepted = await service.acceptMission(campaign.id, mission.id);
      expect(accepted.status).toBe('active');
      console.log('Mission accepted');

      // Reveal NPC info
      if (mission.npcs.length > 0) {
        const npcName = mission.npcs[0].name;
        console.log(`Revealing info for NPC: ${npcName}`);
        const revealed = await service.revealInfo(campaign.id, mission.id, npcName, 'player talked to NPC');

        expect(revealed.revealed.length).toBeGreaterThan(0);
        console.log(`Revealed ${revealed.revealed.length} pieces of info`);
      }

      // Complete first objective
      if (mission.objectives.length > 0) {
        const objectiveId = mission.objectives[0].id;
        console.log(`Completing objective: ${mission.objectives[0].description}`);
        const updated = await service.updateMissionProgress(
          campaign.id,
          mission.id,
          objectiveId,
          'completed'
        );

        expect(updated.objectives[0].status).toBe('completed');
        expect(updated.objectives[0].revealed).toBe(true);
        console.log('Objective completed');
      }

      // Complete the mission
      const result = await service.completeMission(campaign.id, mission.id, 'success');
      expect(result.mission.status).toBe('completed');
      console.log('Mission completed successfully');

      const status = await service.getMissionStatus(campaign.id);
      expect(status.completed).toHaveLength(1);
      expect(status.active_missions).toHaveLength(0);

      console.log('✓ Full mission lifecycle completed');
    } catch (error) {
      console.error('Test failed:', sanitizeOutput(String(error)));
      throw error;
    }
  }, 30000); // 30s timeout for LLM calls
});
