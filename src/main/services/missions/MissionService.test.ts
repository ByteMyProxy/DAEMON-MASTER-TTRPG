import { SYN_ECONOMY } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import { JOB_ERRORS } from '../../../shared/rules/jobs.js';
import { BEAT_CHART_ERRORS } from '../../../shared/rules/beatChart.js';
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

    type Beat = Record<string, unknown> & { type: string };
    const makeBeats = (count: number): Beat[] => [
      { type: 'hook', subtype: 'Opening', summary: 'Ambush at the meet', completed: false },
      ...Array.from({ length: count - 3 }, (_, i) => ({ type: i % 2 === 0 ? 'development' : 'cliffhanger', subtype: 'Mid', summary: 'Things happen', completed: false })),
      { type: 'climax', kind: 'Final Battle', subtype: 'Showdown', summary: 'Final confrontation', completed: false },
      { type: 'resolution', kind: 'Pyrrhic Victory', subtype: 'Aftermath', summary: 'Consequences play out', completed: false },
    ];

    const complete = mockLLMClient.complete as ReturnType<typeof vi.fn>;
    /** The mission, then these answers; a function runs while the model writes. */
    const answers = (...charts: Array<unknown[] | string | (() => unknown[])>) => {
      complete.mockReset();
      complete.mockResolvedValueOnce({ text: JSON.stringify(baseMissionResponse) });
      for (const chart of charts) {
        complete.mockImplementationOnce(async () => {
          const beats = typeof chart === 'function' ? chart() : chart;
          return { text: typeof beats === 'string' ? beats : JSON.stringify(beats) };
        });
      }
    };
    /** The questions about the chart: [system part, user part]. */
    const asked = () => complete.mock.calls.slice(1) as Array<[string, string]>;

    async function withSession(): Promise<{ campaignId: string; sessionId: string }> {
      const campaign = await createCampaign();
      const sessionId = crypto.randomUUID();
      db.getDatabase().prepare(
        'INSERT INTO sessions (id, campaign_id, started_at, name, name_locked) VALUES (?, ?, ?, ?, ?)'
      ).run(sessionId, campaign.id, new Date().toISOString(), 'Test Session', 0);
      return { campaignId: campaign.id, sessionId };
    }
    const chartOf = (sessionId: string) => {
      const { beat_chart } = db.getDatabase().prepare('SELECT beat_chart FROM sessions WHERE id = ?').get(sessionId) as { beat_chart: string | null };
      return beat_chart === null ? null : JSON.parse(beat_chart) as { beats: Beat[]; current_index: number };
    };
    const generate = (ids: { campaignId: string; sessionId: string }, hours = 2) =>
      service.generateMission(ids.campaignId, 'extraction', 'typical', undefined, ids.sessionId, hours);

    // Core PDF p.396: a beat is half an hour, six hours are twelve beats
    it.each([[1.5, 3], [4, 8], [6, 12], [12, 24]])('%s hours: asks for %s beats and stores them', async (hours, count) => {
      const ids = await withSession();
      answers(makeBeats(count));
      expect((await generate(ids, hours)).beat_chart_generated).toBe(true);
      expect(asked()).toHaveLength(1);
      expect(asked()[0][0]).toContain(`Exactly ${count} beats`);
      const chart = chartOf(ids.sessionId)!;
      expect(chart.beats).toHaveLength(count);
      expect(chart.beats[0].type).toBe('hook');
      expect(chart.beats.at(-2)!.kind).toBe('Final Battle');
      expect(chart.current_index).toBe(0);
    });

    it('skips beat chart when no sessionId', async () => {
      const campaign = await createCampaign();
      answers();
      const mission = await service.generateMission(campaign.id, 'extraction', 'typical');
      expect(mission.beat_chart_generated).toBeFalsy();
      expect(asked()).toHaveLength(0);
    });

    it('a call that fails costs the chart, not the mission, and is not repeated', async () => {
      const ids = await withSession();
      answers();
      complete.mockRejectedValueOnce(new Error('LLM timeout'));
      const mission = await generate(ids);
      expect(mission.name).toBe('Arasaka Extraction');
      expect(mission.beat_chart_generated).toBeFalsy();
      expect(asked()).toHaveLength(1);
    });

    it('a wrong number of beats is asked for again once, with the reason', async () => {
      const ids = await withSession();
      answers(makeBeats(5), makeBeats(4));
      expect((await generate(ids)).beat_chart_generated).toBe(true);
      expect(asked()).toHaveLength(2);
      expect(asked()[0][1]).not.toContain('refused');
      expect(asked()[1][1]).toContain('The Beat Chart must have exactly 4 beats');
      expect(chartOf(ids.sessionId)!.beats).toHaveLength(4);
    });

    const changed = (index: number, change: Record<string, unknown>) => makeBeats(4).map((beat, i) => (i === index ? { ...beat, ...change } : beat));
    it.each<[string, unknown[] | string, string]>([
      ['no JSON', 'Here is your chart!', BEAT_CHART_ERRORS.UNREADABLE],
      ['no list', '{"beats":[]}', BEAT_CHART_ERRORS.COUNT],
      ['no leading Hook', changed(0, { type: 'cliffhanger' }), BEAT_CHART_ERRORS.HOOK_FIRST],
      ['a second Hook', changed(1, { type: 'hook' }), BEAT_CHART_ERRORS.ONE_HOOK],
      ['no Climax', changed(2, { type: 'cliffhanger' }), BEAT_CHART_ERRORS.ONE_CLIMAX],
      ['a Climax of its own invention', changed(2, { kind: 'Boss fight' }), BEAT_CHART_ERRORS.CLIMAX_KIND],
      ['no kind of Resolution', changed(3, { kind: undefined }), BEAT_CHART_ERRORS.RESOLUTION_KIND],
      ['a summary of invisible characters', changed(1, { summary: '\u200b\u202e' }), BEAT_CHART_ERRORS.SUMMARY],
    ])('%s twice: no chart, but the mission', async (_name, wrong, reason) => {
      const ids = await withSession();
      answers(wrong as string, wrong as string);
      const mission = await generate(ids);
      expect(mission.name).toBe('Arasaka Extraction');
      expect(mission.beat_chart_generated).toBeFalsy();
      expect(asked()).toHaveLength(2);
      expect(asked()[1][1]).toContain(reason);
      expect(chartOf(ids.sessionId)).toBeNull();
    });

    const [HOOK, DEVELOPMENT, CLIFFHANGER, CLIMAX, RESOLUTION] = makeBeats(5);
    it.each([
      ['two Developments in a row', [HOOK, DEVELOPMENT, DEVELOPMENT, CLIMAX, RESOLUTION], BEAT_CHART_ERRORS.ALTERNATE],
      ['two Cliffhangers in a row', [HOOK, CLIFFHANGER, CLIFFHANGER, CLIMAX, RESOLUTION], BEAT_CHART_ERRORS.ALTERNATE],
      ['a beat between Climax and Resolution', [HOOK, DEVELOPMENT, CLIMAX, CLIFFHANGER, RESOLUTION], BEAT_CHART_ERRORS.ENDING],
      ['a beat after the Resolution', [HOOK, DEVELOPMENT, CLIMAX, RESOLUTION, CLIFFHANGER], BEAT_CHART_ERRORS.ENDING],
    ])('%s are refused', async (_name, wrong, reason) => {
      const ids = await withSession();
      answers(wrong, wrong);
      await generate(ids, 2.5);
      expect(asked()[1][1]).toContain(reason);
      expect(chartOf(ids.sessionId)).toBeNull();
    });

    it('far too few beats are told the number too', async () => {
      const ids = await withSession();
      answers([HOOK, RESOLUTION], makeBeats(4));
      await generate(ids);
      expect(asked()[1][1]).toContain('The Beat Chart must have exactly 4 beats');
    });

    it('stores the texts plain, on one line, within the length asked for, and nothing completed', async () => {
      const ids = await withSession();
      answers(changed(1, { subtype: 'x'.repeat(150), summary: ' "Quoted"\n<b>&\u202e text ', completed: true, note: 'x' }));
      await generate(ids);
      expect(chartOf(ids.sessionId)!.beats[1]).toEqual({ type: 'development', subtype: 'x'.repeat(100), summary: '"Quoted" <b>& text', completed: false });
    });

    it('the names of the mission reach the model as they are read, in the user part', async () => {
      const ids = await withSession();
      complete.mockReset();
      complete
        .mockResolvedValueOnce({ text: JSON.stringify({ ...baseMissionResponse, name: '[EXAMPLE] The "Quiet" Job' }) })
        .mockResolvedValueOnce({ text: JSON.stringify(makeBeats(4)) });
      await generate(ids);
      expect(asked()[0][1]).toContain('[EXAMPLE] The "Quiet" Job');
      expect(asked()[0][0]).not.toContain('Quiet');
    });

    it('a veil added while the model writes counts for the second question', async () => {
      const ids = await withSession();
      answers(() => {
        db.getDatabase().prepare('UPDATE campaigns SET veils = ? WHERE id = ?').run('["[EXAMPLE] surgery"]', ids.campaignId);
        return makeBeats(9);
      }, makeBeats(4));
      await generate(ids);
      expect(asked()[0][0]).not.toContain('[EXAMPLE] surgery');
      expect(asked()[1][0]).toContain('[EXAMPLE] surgery');
    });

    it('a chart the player wrote meanwhile stays', async () => {
      const ids = await withSession();
      answers(() => {
        db.getDatabase().prepare('UPDATE sessions SET beat_chart = ? WHERE id = ?').run('{"mine":true}', ids.sessionId);
        return makeBeats(4);
      });
      expect((await generate(ids)).beat_chart_generated).toBeFalsy();
      expect(chartOf(ids.sessionId)).toEqual({ mine: true });
    });

    it('a new mission replaces the chart of the one before', async () => {
      const ids = await withSession();
      db.getDatabase().prepare('UPDATE sessions SET beat_chart = ? WHERE id = ?').run('{"old":true}', ids.sessionId);
      answers(makeBeats(4));
      expect((await generate(ids)).beat_chart_generated).toBe(true);
      expect(chartOf(ids.sessionId)!.beats).toHaveLength(4);
    });

    it('a session that ended meanwhile gets none', async () => {
      const ids = await withSession();
      answers(() => {
        db.getDatabase().prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run(new Date().toISOString(), ids.sessionId);
        return makeBeats(4);
      });
      expect((await generate(ids)).beat_chart_generated).toBeFalsy();
      expect(chartOf(ids.sessionId)).toBeNull();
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
