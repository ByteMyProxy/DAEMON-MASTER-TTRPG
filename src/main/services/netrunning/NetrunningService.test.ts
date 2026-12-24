import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NET_RATING_ERROR, NetrunningService } from './NetrunningService.js';
import { freshDive } from './__fixtures__/dive.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { LLMClient } from '../llm/LLMClient.js';
import { writeJsonAtomic } from '../../utils/json.js';
import fs from 'fs';
import path from 'path';
import type { WorldState } from '../../../shared/types/session.js';
import type { NetFloor } from '../../../shared/types/netrun.js';
import type { RngFn } from '../../../shared/dice/index.js';
import {
  SYN_ICE, writeSyntheticCore,
} from '../../../shared/data/__fixtures__/syntheticCatalog.js';

// #255: a fresh dir under this file's DATA_DIR per test, seeded with the synthetic Core catalog.
let TEST_DIR: string;
// Catalog Wisp stats: dives normalise every wisp node to these.
const WISP = SYN_ICE.wisp.stats;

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
      role: 'Netrunner', role_ability_rank: 4,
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
  TEST_DIR = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'netrunning-'));
  db = new DatabaseService(path.join(TEST_DIR, 'test.sqlite'));
  campaignManager = new CampaignManager(db, TEST_DIR);
  writeSyntheticCore(path.join(TEST_DIR, 'expansions'));
  const gameDataService = new GameDataService(undefined, { expansionsDir: path.join(TEST_DIR, 'expansions') });
  gameDataService.init();
  service = new NetrunningService(db, campaignManager, mockLLMClient as LLMClient, gameDataService, TEST_DIR);
});

afterEach(() => {
  db.close();
  fs.rmSync(TEST_DIR, { recursive: true, force: true });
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

      const floors = await service.generateArchitecture(campaign.id, 'standard');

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

      const floors = await service.generateArchitecture(campaign.id, 'standard', undefined, undefined, 3);

      expect(floors).toHaveLength(3);
      expect(floors[0].level).toBe('0');
      expect(floors[2].ice.length).toBeGreaterThan(0);
    });

    // #280: floor_count is only a prompt hint; the model may return a flat or a branched result
    const mockFloors = (levels: string[]): NetFloor[] =>
      levels.map((level) => ({
        level,
        floor_type: 'empty' as const,
        description: `Floor ${level}`,
        ice: [],
      }));

    it('returns a flat 3-floor result and dives with floor_count 3', async () => {
      const campaign = await createCampaign();
      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
        text: JSON.stringify(mockFloors(['0', '1', '2'])),
        provider: 'cli',
      });

      const floors = await service.generateArchitecture(campaign.id, 'standard', 'flat-net', undefined, 3);
      expect(floors).toHaveLength(3);

      const dive = await freshDive(service, TEST_DIR, campaign.id, 'flat-net');
      expect(dive.floor_count).toBe(3);
      expect(dive.floors).toHaveLength(3);
      expect(dive.terminal_floor_levels).toEqual(['2']);
    });

    it('does not trim a branched result: 4 elements for a 3-floor request', async () => {
      const campaign = await createCampaign();
      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
        text: JSON.stringify(mockFloors(['0', '1', '2a', '2b'])),
        provider: 'cli',
      });

      const floors = await service.generateArchitecture(campaign.id, 'standard', 'branch-net', undefined, 3);
      expect(floors.map((f) => f.level)).toEqual(['0', '1', '2a', '2b']);

      const loaded = await service.loadArchitecture(campaign.id, 'branch-net');
      expect(loaded?.map((f) => f.level)).toEqual(['0', '1', '2a', '2b']);

      const dive = await freshDive(service, TEST_DIR, campaign.id, 'branch-net');
      expect(dive.floor_count).toBe(4);
      expect(dive.floors).toHaveLength(4);
      // Characterisation of the current rule (last element is terminal), not a spec: both 2a and 2b
      // could arguably be terminal. Update if branch terminals are ever modelled.
      expect(dive.terminal_floor_levels).toEqual(['2b']);
    });

    it('template fallback honours floor_count', async () => {
      const campaign = await createCampaign();
      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('LLM timeout'));

      const floors = await service.generateArchitecture(campaign.id, 'standard', undefined, undefined, 5);

      // The fallback is normalised with catalog ICE stats (#252); this test asserts count and levels only
      expect(floors).toHaveLength(5);
      expect(floors.map((f) => f.level)).toEqual(['0', '1', '2', '3', '4']);
    });

    it.each([0, 21, 2.5, '5' as unknown as number, NaN])(
      'rejects an invalid floor_count (%s) without calling the LLM',
      async (bad) => {
        const campaign = await createCampaign();

        await expect(
          service.generateArchitecture(campaign.id, 'standard', undefined, undefined, bad)
        ).rejects.toThrow('floor_count must be an integer between 1 and 20');
        expect(mockLLMClient.complete).not.toHaveBeenCalled();
      }
    );

    it.each([3, 'STANDARD', 'deadly', undefined])('rejects a Difficulty Rating that is none of the four words (%s)', async (bad) => {
      const campaign = await createCampaign();
      await expect(service.generateArchitecture(campaign.id, bad as never)).rejects.toThrow(NET_RATING_ERROR);
      expect(mockLLMClient.complete).not.toHaveBeenCalled();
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
      await service.generateArchitecture(campaign.id, 'standard', undefined, contextWithControlChars);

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
        service.generateArchitecture(campaign.id, 'standard', undefined, longContext)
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

      // loadArchitecture normalizes ICE stats AND names from catalog (wisp → the catalog Wisp row)
      expect(loaded).toHaveLength(1);
      expect(loaded![0].level).toBe('0');
      expect(loaded![0].ice).toHaveLength(1);
      expect(loaded![0].ice[0].name).toBe(SYN_ICE.wisp.name);
      expect(loaded![0].ice[0].type).toBe('wisp');
      expect(loaded![0].ice[0].status).toBe('active');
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
      const state = await freshDive(service, TEST_DIR, campaign.id, 'corp-server');

      expect(state.active).toBe(true);
      expect(state.architecture_name).toBe('corp-server');
      expect(state.current_floor).toBe(0);
      expect(state.floor_count).toBe(2);
      // loadArchitecture normalizes ICE stats AND names from catalog (wisp → the catalog Wisp row)
      expect(state.floors).toHaveLength(2);
      expect(state.floors[0].level).toBe('0');
      expect(state.floors[0].ice).toHaveLength(1);
      expect(state.floors[0].ice[0].name).toBe(SYN_ICE.wisp.name);
      expect(state.floors[1].ice).toHaveLength(0);
    });

    it('should end dive', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      await freshDive(service, TEST_DIR, campaign.id);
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

      await freshDive(service, TEST_DIR, campaign.id);
      const state = await service.moveFloor(campaign.id, 'up');

      expect(state.current_floor).toBe(1);
      expect(state.encounter_log).toContain('Moved down to floor 1');
    });

    it('should move down to previous floor', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      await freshDive(service, TEST_DIR, campaign.id);
      await service.moveFloor(campaign.id, 'up');
      const state = await service.moveFloor(campaign.id, 'down');

      expect(state.current_floor).toBe(0);
    });

    it('should error when moving below floor 0', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      await freshDive(service, TEST_DIR, campaign.id);

      await expect(service.moveFloor(campaign.id, 'down')).rejects.toThrow(
        'Cannot move down from floor 0'
      );
    });

    it('should error when moving above max floor', async () => {
      const campaign = await createCampaign();

      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('LLM unavailable')
      );

      await freshDive(service, TEST_DIR, campaign.id);
      await service.moveFloor(campaign.id, 'up');
      await service.moveFloor(campaign.id, 'up');

      await expect(service.moveFloor(campaign.id, 'up')).rejects.toThrow(
        'Cannot move up from floor 2'
      );
    });
  });

  describe('ICE combat', () => {
    it('should allow sliding past ICE', async () => {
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
        { level: '1', floor_type: 'empty', ice: [] },
      ];

      await service.saveArchitecture(campaign.id, 'test', floors);
      await freshDive(service, TEST_DIR, campaign.id, 'test');

      // Seeded RNG [10]: player slide roll high (role rank + d10=10 crit + extra 10),
      // ICE roll low (catalog Wisp stat + d10=10 cycling, well under 26) → ESCAPED.
      const rng = createSeededRng([10]);
      const result = await service.slidePastICE(campaign.id, {}, rng);

      expect(result.success).toBe(true);
      expect(result.log).toContain('SLIDE');
      expect(result.log).toContain('ESCAPED');
    });

  });

  // CPR: "In case of a tie, the Defender always wins". When the Netrunner acts (attack, Slide,
  // Interface Abilities) a tie fails; when the Netrunner defends against ICE, a tie succeeds.
  describe('Ties go to the Defender', () => {
    async function diveWithIce() {
      const campaign = await createCampaign();
      const floors: NetFloor[] = [
        {
          level: '0',
          floor_type: 'black_ice',
          ice: [
            {
              name: 'TIE_ICE',
              type: 'wisp',
              status: 'active',
              per: 4,
              spd: 4,
              atk: 4,
              def: 2,
              rez: { current: 20, max: 20 },
            },
          ],
        },
        { level: '1', floor_type: 'empty', ice: [] },
      ];
      await service.saveArchitecture(campaign.id, 'test', floors);
      await freshDive(service, TEST_DIR, campaign.id, 'test');
      return campaign;
    }

    it('Slide: player equal to ICE PER + d10 => fail', async () => {
      const campaign = await diveWithIce();
      // rank 4 + 5 against PER + the die that makes it a tie
      const result = await service.slidePastICE(campaign.id, {}, createSeededRng([5, 4 + 5 - WISP.per]));
      expect([result.playerTotal, result.iceRoll]).toEqual([9, 9]);
      expect(result.success).toBe(false);
      expect(result.log).toContain('CAUGHT');
    });

    it('Interface Ability: 12 vs DV 12 => fail; 13 vs 12 => success', async () => {
      const campaign = await diveWithIce();
      const tie = await service.resolveInterfaceAbility(campaign.id, 'cloak', 12, 12);
      expect(tie.success).toBe(false);
      expect(tie.log).toContain('failed');
      const beat = await service.resolveInterfaceAbility(campaign.id, 'cloak', 13, 12);
      expect(beat.success).toBe(true);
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

  describe('importArchitecture', () => {
    // parseGMFloors uses GM fence format: { type: 'password'|'file'|'control_node'|'empty' }
    // or { type: 'ice', name: '<ice-type>' } for black ice floors.
    const validFloor = { type: 'password' };
    const iceFloor = { type: 'ice', name: 'raven' };

    it('should import a valid GM-authored architecture and persist it', async () => {
      const campaign = await createCampaign();
      await service.importArchitecture(campaign.id, 'Test_Arch', [validFloor, iceFloor]);

      const loaded = await service.loadArchitectureFile(campaign.id, 'Test_Arch');
      expect(loaded).not.toBeNull();
      expect(loaded!.floors).toHaveLength(2);
      expect(loaded!.floors[0].floor_type).toBe('password');
      expect(loaded!.floors[1].floor_type).toBe('black_ice');
      expect(loaded!.floors[1].ice[0].type).toBe('raven');
    });

    it('should persist arch_meta when provided', async () => {
      const campaign = await createCampaign();
      const meta = { node_name: 'Arasaka Subnet Alpha', associated_npc: 'Agent Lyra', location: 'Sub-basement server room' };
      await service.importArchitecture(campaign.id, 'Meta_Arch', [validFloor], meta);

      const loaded = await service.loadArchitectureFile(campaign.id, 'Meta_Arch');
      expect(loaded!.meta?.node_name).toBe('Arasaka Subnet Alpha');
      expect(loaded!.meta?.associated_npc).toBe('Agent Lyra');
      expect(loaded!.meta?.location).toBe('Sub-basement server room');
    });

    it('should reject unknown ICE types', async () => {
      const campaign = await createCampaign();
      await expect(
        service.importArchitecture(campaign.id, 'Bad_Arch', [{ type: 'ice', name: 'unknown_ice' }])
      ).rejects.toThrow();
    });

    it('should reject invalid floor types', async () => {
      const campaign = await createCampaign();
      await expect(
        service.importArchitecture(campaign.id, 'Bad_Arch2', [{ type: 'turret' }])
      ).rejects.toThrow();
    });

    it('should reject floors exceeding 20 elements', async () => {
      const campaign = await createCampaign();
      const manyFloors = Array.from({ length: 21 }, () => ({ type: 'empty' }));
      await expect(service.importArchitecture(campaign.id, 'Bad_Arch3', manyFloors)).rejects.toThrow();
    });
  });

  describe('listArchitecturesWithMeta', () => {
    it('should include meta fields when set', async () => {
      const campaign = await createCampaign();
      await service.importArchitecture(campaign.id, 'Enriched_Arch', [{ type: 'empty' }], {
        node_name: 'My Node', associated_npc: 'Smasher', location: 'Night City',
      });

      const list = await service.listArchitecturesWithMeta(campaign.id);
      const entry = list.find((a) => a.name === 'Enriched_Arch');
      expect(entry).toBeDefined();
      expect(entry!.display).toBe('My Node');
      expect(entry!.associated_npc).toBe('Smasher');
      expect(entry!.location).toBe('Night City');
    });

    it('should return entries without meta fields when not set', async () => {
      const campaign = await createCampaign();
      const floor: NetFloor = { level: '1', floor_type: 'empty', ice: [] };
      await service.saveArchitecture(campaign.id, 'Plain_Arch', [floor]);

      const list = await service.listArchitecturesWithMeta(campaign.id);
      const entry = list.find((a) => a.name === 'Plain_Arch');
      expect(entry).toBeDefined();
      expect(entry!.display).toBeUndefined();
      expect(entry!.associated_npc).toBeUndefined();
    });
  });
});
