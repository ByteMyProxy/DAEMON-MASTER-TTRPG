import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NetrunningService } from './NetrunningService.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { LLMClient } from '../llm/LLMClient.js';
import { writeJsonAtomic } from '../../utils/json.js';
import fs from 'fs';
import path from 'path';
import type { WorldState } from '../../../shared/types/session.js';
import type { NetFloor } from '../../../shared/types/netrun.js';
import type { RngFn } from '../../../shared/dice/index.js';

const TEST_DIR = './test-data-netrunning';
const TEST_DB = path.join(TEST_DIR, 'test.sqlite');

let db: DatabaseService;
let campaignManager: CampaignManager;
let llmClient: LLMClient;
let service: NetrunningService;

function createSeededRng(values: number[]): RngFn {
  let index = 0;
  return (_min: number, _max: number) => {
    const value = values[index % values.length];
    index++;
    return value;
  };
}

const mockLLMClient = {
  complete: vi.fn(),
  parseJSON: (text: string) => {
    const cleaned = text.replace(/```json\n?|\n?```/g, '').trim();
    return JSON.parse(cleaned);
  },
  getProvider: () => 'cli' as const,
} as unknown as LLMClient;

async function createCampaign() {
  const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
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

beforeEach(() => {
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(TEST_DIR, { recursive: true });

  db = new DatabaseService(TEST_DB);
  campaignManager = new CampaignManager(db, TEST_DIR);
  service = new NetrunningService(db, campaignManager, mockLLMClient as LLMClient, TEST_DIR);
});

afterEach(() => {
  db.close();
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }
  vi.clearAllMocks();
});

describe('NetrunningService', () => {
  describe('generateArchitecture', () => {
    it('should generate architecture with mocked LLM', async () => {
      const campaign = await createCampaign();

      const mockResponse: NetFloor[] = [
        {
          level: '0',
          floor_type: 'black_ice',
          description: 'Entry node with basic security',
          ice: [
            {
              name: 'PASSWORD_01',
              type: 'wisp',
              status: 'active',
              per: 4,
              spd: 4,
              atk: 6,
              def: 5,
              rez: { current: 10, max: 10 },
            },
          ],
        },
        {
          level: '1',
          floor_type: 'black_ice',
          description: 'Data vault protected by anti-personnel ICE',
          ice: [
            {
              name: 'SKUNK_01',
              type: 'skunk',
              status: 'active',
              per: 5,
              spd: 5,
              atk: 7,
              def: 6,
              rez: { current: 15, max: 15 },
            },
          ],
          files: ['corporate_data.db', 'encrypted_comms.log'],
        },
      ];

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
        text: JSON.stringify(mockResponse),
        provider: 'cli',
      });

      const floors = await service.generateArchitecture(campaign.id, 2);

      expect(floors).toHaveLength(2);
      expect(floors[0].level).toBe('0');
      expect(floors[0].ice).toHaveLength(1);
      expect(floors[1].files).toEqual(['corporate_data.db', 'encrypted_comms.log']);
    });

    it('should fall back to template generation on LLM failure', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM timeout')
      );

      const floors = await service.generateArchitecture(campaign.id, 3);

      expect(floors).toHaveLength(3);
      expect(floors[0].level).toBe('0');
      expect(floors[2].ice.length).toBeGreaterThan(0);
    });

    it('should sanitize context parameter (SEC-2)', async () => {
      const campaign = await createCampaign();

      const mockResponse: NetFloor[] = [
        {
          level: '0',
          floor_type: 'empty',
          description: 'Test floor',
          ice: [],
        },
      ];

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
        text: JSON.stringify(mockResponse),
        provider: 'cli',
      });

      const contextWithControlChars = 'Corp\x00database\x1fwith\x07hidden\x7fdata';
      await service.generateArchitecture(campaign.id, 1, undefined, contextWithControlChars);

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
        service.generateArchitecture(campaign.id, 1, undefined, longContext)
      ).rejects.toThrow('Context must be 1000 characters or less');
    });
  });

  describe('Architecture persistence', () => {
    it('should save and load architecture', async () => {
      const campaign = await createCampaign();

      const floors: NetFloor[] = [
        {
          level: '0',
          floor_type: 'black_ice',
          description: 'Test floor',
          ice: [
            {
              name: 'TEST_ICE',
              type: 'wisp',
              status: 'active',
              per: 4,
              spd: 4,
              atk: 6,
              def: 5,
              rez: { current: 10, max: 10 },
            },
          ],
        },
      ];

      await service.saveArchitecture(campaign.id, 'test-arch', floors);
      const loaded = await service.loadArchitecture(campaign.id, 'test-arch');

      expect(loaded).toEqual(floors);
    });

    it('should reject invalid architecture names (SEC-1)', async () => {
      const campaign = await createCampaign();
      const floors: NetFloor[] = [{ level: '0', floor_type: 'empty', ice: [] }];

      await expect(
        service.saveArchitecture(campaign.id, '../escape', floors)
      ).rejects.toThrow('Architecture name must be');

      await expect(
        service.saveArchitecture(campaign.id, 'path/traversal', floors)
      ).rejects.toThrow('Architecture name must be');
    });

    it('should reject names >100 chars (SEC-1)', async () => {
      const campaign = await createCampaign();
      const floors: NetFloor[] = [{ level: '0', floor_type: 'empty', ice: [] }];
      const longName = 'a'.repeat(101);

      await expect(
        service.saveArchitecture(campaign.id, longName, floors)
      ).rejects.toThrow('Architecture name must be');
    });

    it('should accept valid architecture name (SEC-1)', async () => {
      const campaign = await createCampaign();
      const floors: NetFloor[] = [{ level: '0', floor_type: 'empty', ice: [] }];

      await expect(
        service.saveArchitecture(campaign.id, 'my-architecture-01', floors)
      ).resolves.not.toThrow();
    });
  });

  describe('Dive lifecycle', () => {
    it('should initiate dive with saved architecture', async () => {
      const campaign = await createCampaign();

      const floors: NetFloor[] = [
        {
          level: '0',
          floor_type: 'black_ice',
          description: 'Entry node',
          ice: [
            {
              name: 'GUARD_01',
              type: 'wisp',
              status: 'active',
              per: 4,
              spd: 4,
              atk: 6,
              def: 5,
              rez: { current: 10, max: 10 },
            },
          ],
        },
        {
          level: '1',
          floor_type: 'empty',
          description: 'Data vault',
          ice: [],
        },
      ];

      await service.saveArchitecture(campaign.id, 'corp-server', floors);
      const state = await service.initiateDive(campaign.id, 'corp-server');

      expect(state.active).toBe(true);
      expect(state.architecture_name).toBe('corp-server');
      expect(state.current_floor).toBe(0);
      expect(state.max_floor).toBe(1);
      expect(state.floors).toEqual(floors);
    });

    it('should generate default architecture if none provided', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      const state = await service.initiateDive(campaign.id);

      expect(state.active).toBe(true);
      expect(state.floors.length).toBe(3);
      expect(state.architecture_name).toBeUndefined();
    });

    it('should end dive', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      await service.initiateDive(campaign.id);
      const endedState = await service.endDive(campaign.id);

      expect(endedState.active).toBe(false);
      expect(endedState.encounter_log).toContain('Dive ended');
    });
  });

  describe('Floor navigation', () => {
    it('should move up to next floor', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      await service.initiateDive(campaign.id);
      const state = await service.moveFloor(campaign.id, 'up');

      expect(state.current_floor).toBe(1);
      expect(state.encounter_log).toContain('Moved up to floor 1');
    });

    it('should move down to previous floor', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      await service.initiateDive(campaign.id);
      await service.moveFloor(campaign.id, 'up');
      const state = await service.moveFloor(campaign.id, 'down');

      expect(state.current_floor).toBe(0);
    });

    it('should error when moving below floor 0', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      await service.initiateDive(campaign.id);

      await expect(service.moveFloor(campaign.id, 'down')).rejects.toThrow(
        'Cannot move down from floor 0'
      );
    });

    it('should error when moving above max floor', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      await service.initiateDive(campaign.id);
      await service.moveFloor(campaign.id, 'up');
      await service.moveFloor(campaign.id, 'up');

      await expect(service.moveFloor(campaign.id, 'up')).rejects.toThrow(
        'Cannot move up from floor 2'
      );
    });
  });

  describe('ICE combat', () => {
    it('should successfully attack ICE with seeded RNG', async () => {
      const campaign = await createCampaign();

      const floors: NetFloor[] = [
        {
          level: '0',
          floor_type: 'black_ice',
          ice: [
            {
              name: 'WEAK_ICE',
              type: 'wisp',
              status: 'active',
              per: 4,
              spd: 4,
              atk: 6,
              def: 5,
              rez: { current: 10, max: 10 },
            },
          ],
        },
      ];

      await service.saveArchitecture(campaign.id, 'test', floors);
      await service.initiateDive(campaign.id, 'test');

      // Seeded RNG: roll 10 (critical success)
      const rng = createSeededRng([10]);
      const result = await service.resolveICEEncounter(campaign.id, 'attack', undefined, rng);

      expect(result.success).toBe(true);
      expect(result.damage).toBeGreaterThan(0);
      expect(result.log).toContain('SUCCESS');
      expect(result.log).toContain('Dealt');
    });

    it('should derez ICE when HP reaches 0', async () => {
      const campaign = await createCampaign();

      const floors: NetFloor[] = [
        {
          level: '0',
          floor_type: 'black_ice',
          ice: [
            {
              name: 'WEAK_ICE',
              type: 'wisp',
              status: 'active',
              per: 4,
              spd: 4,
              atk: 6,
              def: 5,
              rez: { current: 1, max: 10 },
            },
          ],
        },
      ];

      await service.saveArchitecture(campaign.id, 'test', floors);
      await service.initiateDive(campaign.id, 'test');

      const rng = createSeededRng([10]);
      const result = await service.resolveICEEncounter(campaign.id, 'attack', undefined, rng);

      expect(result.ice_status).toBe('derezzed');
      expect(result.log).toContain('DEREZZED');
    });

    it('should allow bypassing ICE', async () => {
      const campaign = await createCampaign();

      const floors: NetFloor[] = [
        {
          level: '0',
          floor_type: 'black_ice',
          ice: [
            {
              name: 'GUARD_ICE',
              type: 'wisp',
              status: 'active',
              per: 4,
              spd: 4,
              atk: 6,
              def: 5,
              rez: { current: 10, max: 10 },
            },
          ],
        },
      ];

      await service.saveArchitecture(campaign.id, 'test', floors);
      await service.initiateDive(campaign.id, 'test');

      const rng = createSeededRng([10]);
      const result = await service.resolveICEEncounter(campaign.id, 'bypass', undefined, rng);

      expect(result.success).toBe(true);
      expect(result.log).toContain('Bypassed');
    });

    it('should handle failed attack with counterattack', async () => {
      const campaign = await createCampaign();

      const floors: NetFloor[] = [
        {
          level: '0',
          floor_type: 'black_ice',
          ice: [
            {
              name: 'STRONG_ICE',
              type: 'killer',
              status: 'active',
              per: 8,
              spd: 8,
              atk: 10,
              def: 9,
              rez: { current: 20, max: 20 },
            },
          ],
        },
      ];

      await service.saveArchitecture(campaign.id, 'test', floors);
      await service.initiateDive(campaign.id, 'test');

      // Seeded RNG: roll 1 (critical fail)
      const rng = createSeededRng([1, 5]);
      const result = await service.resolveICEEncounter(campaign.id, 'attack', undefined, rng);

      expect(result.success).toBe(false);
      expect(result.damage).toBeGreaterThan(0);
      expect(result.log).toContain('FAILED');
      expect(result.log).toContain('counterattacks');
    });
  });

  describe('Program management', () => {
    it('should toggle program activation', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      await service.initiateDive(campaign.id);

      // Manually add a program to the state
      const wsPath = path.join(TEST_DIR, 'campaigns', campaign.id, 'world-state.json');
      const { updateJson } = await import('../../utils/json.js');
      await updateJson<WorldState>(
        wsPath,
        (state) => {
          if (state.netrun_state) {
            state.netrun_state.programs = [
              { name: 'Hammer', type: 'attacker', active: false },
            ];
          }
          return state;
        },
        {
          character: null,
          npcs: [],
          locations: [],
          facts: [],
          reputation: { base: 0, faction_modifiers: {} },
          corpo_heat: { level: 0, decay: 0.1, sources: [] },
        },
        TEST_DIR
      );

      const program = await service.activateProgram(campaign.id, 'Hammer');

      expect(program.active).toBe(true);
      expect(program.name).toBe('Hammer');
    });
  });

  describe('listArchitectures', () => {
    it('should list all saved architectures', async () => {
      const campaign = await createCampaign();

      const floors: NetFloor[] = [{ level: '0', floor_type: 'empty', ice: [] }];
      await service.saveArchitecture(campaign.id, 'arch1', floors);
      await service.saveArchitecture(campaign.id, 'arch2', floors);
      await service.saveArchitecture(campaign.id, 'arch3', floors);

      const list = await service.listArchitectures(campaign.id);

      expect(list).toHaveLength(3);
      expect(list).toContain('arch1');
      expect(list).toContain('arch2');
      expect(list).toContain('arch3');
    });

    it('should return empty array if no architectures exist', async () => {
      const campaign = await createCampaign();

      const list = await service.listArchitectures(campaign.id);

      expect(list).toEqual([]);
    });
  });
});
