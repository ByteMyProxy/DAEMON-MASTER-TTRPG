import { SYN_ECONOMY } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import { JOB_ERRORS } from '../../../shared/rules/jobs.js';
import type { EconomyRow } from '../../../shared/types/gamedata.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { MissionService } from './MissionService.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { LLMClient } from '../llm/LLMClient.js';
import { RAGSearchService } from '../rag/RAGSearchService.js';
import { CognitiveRenderingService } from '../rendering/CognitiveRenderingService.js';
import { ConsequenceService } from '../consequences/ConsequenceService.js';
import { writeJsonAtomic } from '../../utils/json.js';
import fs from 'fs';
import path from 'path';
import type { WorldState } from '../../../shared/types/session.js';
import type { Mission, MissionType } from '../../../shared/types/mission.js';

const TEST_DIR = './test-data-missions';
const TEST_DB = path.join(TEST_DIR, 'test.sqlite');

let db: DatabaseService;
let campaignManager: CampaignManager;
let llmClient: LLMClient;
let ragSearch: RAGSearchService;
let renderingService: CognitiveRenderingService;
let consequenceService: ConsequenceService;
let service: MissionService;

const mockLLMClient = {
  complete: vi.fn(),
  parseJSON: (text: string) => {
    const cleaned = text.replace(/```json\n?|\n?```/g, '').trim();
    return JSON.parse(cleaned);
  },
  getProvider: () => 'cli' as const,
} as unknown as LLMClient;

const mockRAGSearchService = {
  search: vi.fn().mockResolvedValue([]),
  getGMContext: vi.fn().mockResolvedValue(''),
} as unknown as RAGSearchService;

const mockCognitiveRenderingService = {
  filterMissionInfo: vi.fn().mockImplementation((mission: Mission) => ({
    id: mission.id,
    name: mission.name,
    type: mission.type,
    status: mission.status,
  })),
} as unknown as CognitiveRenderingService;

const mockConsequenceService = {
  scheduleConsequence: vi.fn().mockResolvedValue({
    id: 'test-consequence',
    status: 'pending',
  }),
} as unknown as ConsequenceService;

async function createCampaign() {
  const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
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

let economy: readonly EconomyRow[] = SYN_ECONOMY;
const mockInventory = { adjustBalance: vi.fn(() => 0) };

beforeEach(() => {
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(TEST_DIR, { recursive: true });

  economy = SYN_ECONOMY;
  db = new DatabaseService(TEST_DB);
  campaignManager = new CampaignManager(db, TEST_DIR);
  service = new MissionService(
    db,
    campaignManager,
    mockLLMClient as LLMClient,
    mockRAGSearchService,
    mockCognitiveRenderingService,
    mockConsequenceService,
    { getEconomy: () => [...economy] },
    mockInventory,
    TEST_DIR
  );
});

afterEach(() => {
  db.close();
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }
  vi.clearAllMocks();
});

describe('MissionService', () => {
  describe('generateMission', () => {
    it('should generate mission with mocked LLM', async () => {
      const campaign = await createCampaign();

      const mockResponse: Mission = {
        id: 'test-mission-1',
        name: 'Corporate Data Heist',
        type: 'datasteal',
        status: 'available',
        fixer: 'Rogue',
        objectives: [
          {
            id: 'obj-1',
            description: 'Infiltrate Arasaka subnet',
            status: 'pending',
            revealed: false,
          },
          {
            id: 'obj-2',
            description: 'Extract encrypted files',
            status: 'pending',
            revealed: false,
          },
        ],
        npcs: [
          {
            name: 'Rogue',
            role: 'Fixer',
            known_info: ['Runs the Afterlife club'],
            hidden_info: ['Has insider contact at Arasaka'],
          },
        ],
        complications: [
          {
            description: 'Security sweep detected',
            probability: 0.4,
            triggered: false,
          },
        ],
        rewards: [
          { type: 'eurodollars', amount: 5000, description: 'Payment on delivery of data' },
          { type: 'item', amount: 1, description: 'A key card' },
        ],
        revealed_info: [],
        created_at: new Date().toISOString(),
      };

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
        text: JSON.stringify(mockResponse),
        provider: 'cli',
      });

      const mission = await service.generateMission(campaign.id, 'datasteal', 'typical');

      expect(mission).toBeDefined();
      expect(mission.type).toBe('datasteal');
      expect(mission.status).toBe('available');
      expect(mission.name).toBeTruthy();
      expect(mission.objectives.length).toBeGreaterThan(0);
      expect(mission.npcs.length).toBeGreaterThan(0);
      expect(mission.complications.length).toBeGreaterThan(0);
      // #622: the pay is the table's; money the model wrote is dropped
      expect([mission.danger, mission.pay, mission.rewards]).toEqual(['typical', 620, [{ type: 'item', amount: 1, description: 'A key card' }]]);
      expect(mission.id).not.toBe('test-mission-1');
      expect((mockLLMClient.complete as ReturnType<typeof vi.fn>).mock.calls[0][0]).toContain('pays 620 eurobucks per person');
    });

    it('should fall back to template on LLM failure', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM timeout')
      );

      const mission = await service.generateMission(campaign.id, 'extraction', 'typical');

      expect(mission).toBeDefined();
      expect(mission.type).toBe('extraction');
      expect(mission.status).toBe('available');
      expect(mission.name).toBe('Personnel Extraction');
      expect(mission.fixer).toBe('Unknown Fixer');
      expect(mission.objectives.length).toBe(2);
      expect(mission.npcs.length).toBe(1);
      expect(mission.complications.length).toBe(1);
      expect([mission.danger, mission.pay, mission.rewards]).toEqual(['typical', 620, []]);
    });

    it('refuses a danger the catalog has no pay for, before any model call (#622)', async () => {
      const campaign = await createCampaign();
      economy = SYN_ECONOMY.filter((r) => r.kind !== 'job-pay');
      await expect(service.generateMission(campaign.id, 'datasteal', 'easy')).rejects.toThrow(JOB_ERRORS.NO_PAY);
      expect(mockLLMClient.complete).not.toHaveBeenCalled();
    });

    it('should sanitize context parameter (SEC-2)', async () => {
      const campaign = await createCampaign();

      const mockResponse: Mission = {
        id: 'test-mission-2',
        name: 'Test Mission',
        type: 'sabotage',
        status: 'available',
        fixer: 'Test Fixer',
        objectives: [{ id: 'obj-1', description: 'Test', status: 'pending', revealed: false }],
        npcs: [],
        complications: [],
        rewards: [],
        revealed_info: [],
        created_at: new Date().toISOString(),
      };

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
        text: JSON.stringify(mockResponse),
        provider: 'cli',
      });

      const contextWithControlChars = 'Corp\x00database\x1fwith\x07hidden\x7fdata';
      await service.generateMission(campaign.id, 'sabotage', 'typical', contextWithControlChars);

      expect(mockLLMClient.complete).toHaveBeenCalled();
      const callArgs = (mockLLMClient.complete as ReturnType<typeof vi.fn>).mock.calls[0];
      const userPrompt = callArgs[1];

      // Control chars should be stripped
      expect(userPrompt).not.toMatch(/\x00|\x1f|\x07|\x7f/);
      // Should be XML-delimited
      expect(userPrompt).toContain('<user_context>');
      expect(userPrompt).toContain('</user_context>');
    });

    it('should reject context >1000 chars (SEC-2)', async () => {
      const campaign = await createCampaign();
      const longContext = 'a'.repeat(1001);

      await expect(
        service.generateMission(campaign.id, 'datasteal', 'typical', longContext)
      ).rejects.toThrow('Context must be 1000 characters or less');
    });

    it('should HTML-encode LLM output (SEC-3)', async () => {
      const campaign = await createCampaign();

      const mockResponse: Mission = {
        id: 'test-mission-3',
        name: '<script>alert("xss")</script>',
        type: 'datasteal',
        status: 'available',
        fixer: 'Fixer <img src=x>',
        objectives: [
          {
            id: 'obj-1',
            description: 'Objective with <b>html</b>',
            status: 'pending',
            revealed: false,
          },
        ],
        npcs: [
          {
            name: 'NPC <div>',
            role: 'Role <span>',
            known_info: ['Info <a>'],
            hidden_info: ['Hidden <p>'],
          },
        ],
        complications: [
          {
            description: 'Complication <style>',
            probability: 0.5,
            triggered: false,
          },
        ],
        rewards: [
          {
            type: 'item',
            amount: 1000,
            description: 'Reward <iframe>',
          },
        ],
        revealed_info: ['Info <object>'],
        created_at: new Date().toISOString(),
      };

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
        text: JSON.stringify(mockResponse),
        provider: 'cli',
      });

      const mission = await service.generateMission(campaign.id, 'datasteal', 'typical');

      expect(mission.name).not.toContain('<script>');
      expect(mission.name).toContain('&lt;script&gt;');
      expect(mission.fixer).toContain('&lt;img');
      expect(mission.objectives[0].description).toContain('&lt;b&gt;');
      expect(mission.npcs[0].name).toContain('&lt;div&gt;');
      expect(mission.complications[0].description).toContain('&lt;style&gt;');
    });
  });

  describe('generateMission — beat chart', () => {
    const baseMissionResponse = {
      id: 'beat-mission-1',
      name: 'Arasaka Extraction',
      type: 'extraction' as const,
      status: 'available' as const,
      fixer: 'Rogue',
      objectives: [{ id: 'obj-1', description: 'Extract the target', status: 'pending' as const, revealed: false }],
      npcs: [],
      complications: [],
      rewards: [],
      revealed_info: [],
      created_at: new Date().toISOString(),
    };

    const makeBeats = (count: number): Array<{ type: string; subtype: string; summary: string; completed: boolean }> => {
      const beats: Array<{ type: string; subtype: string; summary: string; completed: boolean }> = [];
      beats.push({ type: 'hook', subtype: 'Opening', summary: 'Ambush at the meet', completed: false });
      for (let i = 1; i < count - 2; i++) {
        beats.push({ type: i % 2 === 1 ? 'development' : 'cliffhanger', subtype: 'Mid', summary: 'Things happen', completed: false });
      }
      beats.push({ type: 'climax', subtype: 'Showdown', summary: 'Final confrontation', completed: false });
      beats.push({ type: 'resolution', subtype: 'Aftermath', summary: 'Consequences play out', completed: false });
      return beats;
    };

    it('writes beat chart to session when sessionId provided', async () => {
      const campaign = await createCampaign();

      // Insert a session row directly
      const sessionId = crypto.randomUUID();
      db.getDatabase().prepare(
        'INSERT INTO sessions (id, campaign_id, started_at, name, name_locked) VALUES (?, ?, ?, ?, ?)'
      ).run(sessionId, campaign.id, new Date().toISOString(), 'Test Session', 0);

      // Mock: first call → mission, second call → beat chart
      (mockLLMClient.complete as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ text: JSON.stringify(baseMissionResponse) })
        .mockResolvedValueOnce({ text: JSON.stringify(makeBeats(8)) });

      const mission = await service.generateMission(campaign.id, 'extraction', 'typical', undefined, sessionId, 4);

      expect(mission.beat_chart_generated).toBe(true);

      const row = db.getDatabase().prepare('SELECT beat_chart FROM sessions WHERE id = ?').get(sessionId) as { beat_chart: string };
      expect(row.beat_chart).toBeTruthy();
      const chart = JSON.parse(row.beat_chart);
      expect(chart.beats).toHaveLength(8);
      expect(chart.beats[0].type).toBe('hook');
      expect(chart.current_index).toBe(0);
    });

    it('skips beat chart when no sessionId', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ text: JSON.stringify(baseMissionResponse) });

      const mission = await service.generateMission(campaign.id, 'extraction', 'typical');

      expect(mission.beat_chart_generated).toBeFalsy();
      expect((mockLLMClient.complete as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
    });

    it('returns mission even when beat chart LLM call fails', async () => {
      const campaign = await createCampaign();

      const sessionId = crypto.randomUUID();
      db.getDatabase().prepare(
        'INSERT INTO sessions (id, campaign_id, started_at, name, name_locked) VALUES (?, ?, ?, ?, ?)'
      ).run(sessionId, campaign.id, new Date().toISOString(), 'Test Session', 0);

      (mockLLMClient.complete as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ text: JSON.stringify(baseMissionResponse) })
        .mockRejectedValueOnce(new Error('LLM timeout'));

      const mission = await service.generateMission(campaign.id, 'extraction', 'typical', undefined, sessionId, 4);

      expect(mission).toBeDefined();
      expect(mission.name).toBe('Arasaka Extraction');
      expect(mission.beat_chart_generated).toBeFalsy();
    });

    it('derives correct beat count from sessionLengthHours', async () => {
      const campaign = await createCampaign();

      const sessionId = crypto.randomUUID();
      db.getDatabase().prepare(
        'INSERT INTO sessions (id, campaign_id, started_at, name, name_locked) VALUES (?, ?, ?, ?, ?)'
      ).run(sessionId, campaign.id, new Date().toISOString(), 'Test Session', 0);

      // sessionLengthHours=2 → Math.max(4, Math.round(2*2)) = 4 beats
      (mockLLMClient.complete as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ text: JSON.stringify(baseMissionResponse) })
        .mockResolvedValueOnce({ text: JSON.stringify(makeBeats(4)) });

      const mission = await service.generateMission(campaign.id, 'extraction', 'typical', undefined, sessionId, 2);

      expect(mission.beat_chart_generated).toBe(true);
      const row = db.getDatabase().prepare('SELECT beat_chart FROM sessions WHERE id = ?').get(sessionId) as { beat_chart: string };
      const chart = JSON.parse(row.beat_chart);
      expect(chart.beats).toHaveLength(4);
    });
  });

  describe('getAvailableGigs', () => {
    it('should return generated missions', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      await service.generateMission(campaign.id, 'datasteal', 'typical');
      await service.generateMission(campaign.id, 'extraction', 'typical');

      const gigs = await service.getAvailableGigs(campaign.id);

      expect(gigs).toHaveLength(2);
      expect(gigs[0].type).toBe('datasteal');
      expect(gigs[1].type).toBe('extraction');
    });

    it('should return empty array if no missions exist', async () => {
      const campaign = await createCampaign();

      const gigs = await service.getAvailableGigs(campaign.id);

      expect(gigs).toEqual([]);
    });
  });

  describe('acceptMission', () => {
    it('should move mission from available to active', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      const generated = await service.generateMission(campaign.id, 'datasteal', 'typical');
      const accepted = await service.acceptMission(campaign.id, generated.id);

      expect(accepted.id).toBe(generated.id);
      expect(accepted.status).toBe('active');

      const gigs = await service.getAvailableGigs(campaign.id);
      expect(gigs).toHaveLength(0);

      const status = await service.getMissionStatus(campaign.id);
      expect(status.active_missions).toHaveLength(1);
      expect(status.active_missions[0].id).toBe(generated.id);
    });

    it('should throw NotFoundError on non-existent missionId', async () => {
      const campaign = await createCampaign();

      await expect(
        service.acceptMission(campaign.id, 'non-existent-id')
      ).rejects.toThrow('Mission not found');
    });
  });

  describe('revealInfo', () => {
    it('should move items from hidden_info to known_info', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      const generated = await service.generateMission(campaign.id, 'datasteal', 'typical');
      await service.acceptMission(campaign.id, generated.id);

      const npcName = generated.npcs[0].name;
      const result = await service.revealInfo(campaign.id, generated.id, npcName, 'player talked to NPC');

      expect(result.revealed.length).toBeGreaterThan(0);
      expect(result.mission.npcs[0].hidden_info).toHaveLength(0);
      expect(result.mission.npcs[0].known_info.length).toBeGreaterThan(1);
    });

    it('should throw NotFoundError if NPC not found', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      const generated = await service.generateMission(campaign.id, 'datasteal', 'typical');
      await service.acceptMission(campaign.id, generated.id);

      await expect(
        service.revealInfo(campaign.id, generated.id, 'NonExistentNPC', 'context')
      ).rejects.toThrow('NPC not found');
    });
  });

  describe('updateMissionProgress', () => {
    it('should update objective status', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      const generated = await service.generateMission(campaign.id, 'datasteal', 'typical');
      await service.acceptMission(campaign.id, generated.id);

      const objectiveId = generated.objectives[0].id;
      const updated = await service.updateMissionProgress(
        campaign.id,
        generated.id,
        objectiveId,
        'completed'
      );

      expect(updated.objectives[0].status).toBe('completed');
      expect(updated.objectives[0].revealed).toBe(true);
    });

    it('should throw NotFoundError if objective not found', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      const generated = await service.generateMission(campaign.id, 'datasteal', 'typical');
      await service.acceptMission(campaign.id, generated.id);

      await expect(
        service.updateMissionProgress(campaign.id, generated.id, 'non-existent-obj', 'completed')
      ).rejects.toThrow('Objective not found');
    });
  });

  describe('completeMission', () => {
    it('should move mission to completed with success outcome', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      const generated = await service.generateMission(campaign.id, 'datasteal', 'typical');
      await service.acceptMission(campaign.id, generated.id);

      const result = await service.completeMission(campaign.id, generated.id, 'success');

      expect(result.mission.status).toBe('completed');
      expect(result.consequences).toHaveLength(0);

      const status = await service.getMissionStatus(campaign.id);
      expect(status.active_missions).toHaveLength(0);
      expect(status.completed).toHaveLength(1);
      expect(status.completed[0].id).toBe(generated.id);
    });

    it('should call consequenceService.scheduleConsequence on failure', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      const generated = await service.generateMission(campaign.id, 'datasteal', 'typical');
      await service.acceptMission(campaign.id, generated.id);

      const result = await service.completeMission(campaign.id, generated.id, 'failure');

      expect(result.mission.status).toBe('failed');
      expect(result.consequences).toHaveLength(1);
      expect(mockConsequenceService.scheduleConsequence).toHaveBeenCalled();

      const callArgs = (mockConsequenceService.scheduleConsequence as ReturnType<typeof vi.fn>).mock
        .calls[0];
      expect(callArgs[0]).toBe(campaign.id);
      expect(callArgs[1].name).toContain('Mission Failure');
    });

    it('should set status to failed for partial outcome', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      const generated = await service.generateMission(campaign.id, 'datasteal', 'typical');
      await service.acceptMission(campaign.id, generated.id);

      const result = await service.completeMission(campaign.id, generated.id, 'partial');

      expect(result.mission.status).toBe('failed');
    });
  });

  describe('Mission lifecycle', () => {
    it('should complete full lifecycle: generate -> accept -> reveal -> progress -> complete', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      // Generate
      const generated = await service.generateMission(campaign.id, 'datasteal', 'typical');
      expect(generated.status).toBe('available');

      // Accept
      const accepted = await service.acceptMission(campaign.id, generated.id);
      expect(accepted.status).toBe('active');

      // Reveal info
      const npcName = generated.npcs[0].name;
      const revealed = await service.revealInfo(campaign.id, generated.id, npcName, 'talked to NPC');
      expect(revealed.revealed.length).toBeGreaterThan(0);

      // Progress objectives
      const objectiveId = generated.objectives[0].id;
      await service.updateMissionProgress(campaign.id, generated.id, objectiveId, 'completed');

      // Complete mission
      const result = await service.completeMission(campaign.id, generated.id, 'success');
      expect(result.mission.status).toBe('completed');

      const status = await service.getMissionStatus(campaign.id);
      expect(status.active_missions).toHaveLength(0);
      expect(status.completed).toHaveLength(1);
    });
  });

  describe('getVisibleMissionInfo', () => {
    it('should filter mission info using rendering service', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      const generated = await service.generateMission(campaign.id, 'datasteal', 'typical');
      await service.acceptMission(campaign.id, generated.id);

      const filtered = await service.getVisibleMissionInfo(campaign.id, generated.id);

      expect(mockCognitiveRenderingService.filterMissionInfo).toHaveBeenCalled();
      expect(filtered).toBeDefined();
      expect(filtered.id).toBe(generated.id);
    });
  });

  describe('getMissionStatus', () => {
    it('should return complete mission state', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      await service.generateMission(campaign.id, 'datasteal', 'typical');
      const generated2 = await service.generateMission(campaign.id, 'extraction', 'typical');
      await service.acceptMission(campaign.id, generated2.id);

      const status = await service.getMissionStatus(campaign.id);

      expect(status.available_gigs).toHaveLength(1);
      expect(status.active_missions).toHaveLength(1);
      expect(status.completed).toHaveLength(0);
    });
  });
});
