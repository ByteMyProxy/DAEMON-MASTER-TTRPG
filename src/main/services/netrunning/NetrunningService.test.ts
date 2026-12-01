import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NetrunningService } from './NetrunningService.js';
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
  SYN_ICE, SYN_PROGRAM_ATTACKER_DUAL, SYN_PROGRAM_ATTACKER_NODAMAGE, SYN_PROGRAM_ATTACKER_SIMPLE, writeSyntheticCore,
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

      const floors = await service.generateArchitecture(campaign.id, 3, 'flat-net');
      expect(floors).toHaveLength(3);

      const dive = await service.initiateDive(campaign.id, 'flat-net');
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

      const floors = await service.generateArchitecture(campaign.id, 3, 'branch-net');
      expect(floors.map((f) => f.level)).toEqual(['0', '1', '2a', '2b']);

      const loaded = await service.loadArchitecture(campaign.id, 'branch-net');
      expect(loaded?.map((f) => f.level)).toEqual(['0', '1', '2a', '2b']);

      const dive = await service.initiateDive(campaign.id, 'branch-net');
      expect(dive.floor_count).toBe(4);
      expect(dive.floors).toHaveLength(4);
      // Characterisation of the current rule (last element is terminal), not a spec: both 2a and 2b
      // could arguably be terminal. Update if branch terminals are ever modelled.
      expect(dive.terminal_floor_levels).toEqual(['2b']);
    });

    it('template fallback honours floor_count over difficulty', async () => {
      const campaign = await createCampaign();
      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('LLM timeout'));

      const floors = await service.generateArchitecture(campaign.id, 2, undefined, undefined, 5);

      // The fallback is normalised with catalog ICE stats (#252); this test asserts count and levels only
      expect(floors).toHaveLength(5);
      expect(floors.map((f) => f.level)).toEqual(['0', '1', '2', '3', '4']);
    });

    it.each([0, 21, 2.5, '5' as unknown as number, NaN])(
      'rejects an invalid floor_count (%s) without calling the LLM',
      async (bad) => {
        const campaign = await createCampaign();

        await expect(
          service.generateArchitecture(campaign.id, 2, undefined, undefined, bad)
        ).rejects.toThrow('floor_count must be an integer between 1 and 20');
        expect(mockLLMClient.complete).not.toHaveBeenCalled();
      }
    );

    it.each([2.5, NaN])('rejects a non-integer difficulty (%s)', async (bad) => {
      const campaign = await createCampaign();

      await expect(service.generateArchitecture(campaign.id, bad)).rejects.toThrow(
        'Difficulty must be between 1 and 10'
      );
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
      const state = await service.initiateDive(campaign.id, 'corp-server');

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

      // Attack step: seeded roll 10 → iceRoll=catalog Wisp DEF + 10 (< 16), playerTotal=skill(6)+10=16 → HIT
      const rng = createSeededRng([10]);
      const attackResult = await service.resolveICEEncounter(campaign.id, 'attack', undefined, undefined, rng);

      expect(attackResult.success).toBe(true);
      expect(attackResult.log).toContain('SUCCESS');
      expect(attackResult.log).toContain('HIT');

      // Damage step: player submits roll — damage applied to ICE REZ
      const damageResult = await service.resolveICEEncounter(campaign.id, 'damage', undefined, 5);

      expect(damageResult.success).toBe(true);
      expect(damageResult.damage).toBeGreaterThan(0);
      expect(damageResult.log).toContain('DAMAGE');
    });

    describe('attack HIT damage text (never invents dice for a program missing from the catalog)', () => {
      async function diveWithProgram(programName: string) {
        const campaign = await createCampaign();
        const floors: NetFloor[] = [{
          level: '0',
          floor_type: 'black_ice',
          ice: [{ name: 'WEAK_ICE', type: 'wisp', status: 'active', per: 4, spd: 4, atk: 6, def: 5, rez: { current: 10, max: 10 } }],
        }];
        await service.saveArchitecture(campaign.id, 'test', floors);
        await service.initiateDive(campaign.id, 'test');
        const wsPath = path.join(TEST_DIR, 'campaigns', campaign.id, 'world-state.json');
        const ws = JSON.parse(fs.readFileSync(wsPath, 'utf8'));
        ws.netrun_state.programs = [
          { name: programName, type: 'attacker', active: false, rez_cost: 0, rez: null, slots: 1, status: 'ready' },
        ];
        await writeJsonAtomic(wsPath, ws, TEST_DIR);
        return campaign;
      }

      it('a catalog attacker keeps its parsed dice (simple attacker vs Black ICE: 3d6)', async () => {
        const name = SYN_PROGRAM_ATTACKER_SIMPLE.name;
        const campaign = await diveWithProgram(name);
        const res = await service.resolveICEEncounter(campaign.id, 'attack', name, undefined, createSeededRng([10]));
        expect(res.success).toBe(true);
        expect(res.log).toContain('HIT — Roll 3d6 damage');
      });

      it('a dual-damage attacker uses its Black ICE dice against Black ICE (4d6)', async () => {
        const name = SYN_PROGRAM_ATTACKER_DUAL.name;
        const campaign = await diveWithProgram(name);
        const res = await service.resolveICEEncounter(campaign.id, 'attack', name, undefined, createSeededRng([10]));
        expect(res.success).toBe(true);
        expect(res.log).toContain('HIT — Roll 4d6 damage');
      });

      it('a catalog program whose effect has no damage dice logs fixed text and no dice', async () => {
        const name = SYN_PROGRAM_ATTACKER_NODAMAGE.name;
        const campaign = await diveWithProgram(name);
        const res = await service.resolveICEEncounter(campaign.id, 'attack', name, undefined, createSeededRng([10]));
        expect(res.success).toBe(true);
        expect(res.log).toContain('HIT — damage unknown (no damage in catalog entry)');
        expect(res.log).not.toMatch(/\d+d\d+/);
      });

      it('a program not in the catalog logs fixed text and no dice', async () => {
        const campaign = await diveWithProgram('Synthetic Unlisted Program');
        const res = await service.resolveICEEncounter(campaign.id, 'attack', 'Synthetic Unlisted Program', undefined, createSeededRng([10]));
        expect(res.success).toBe(true);
        expect(res.log).toContain('HIT — damage unknown (program not in catalog)');
        expect(res.log).not.toMatch(/\d+d\d+/);
      });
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

      // Attack step: confirm HIT (does not derezz by itself)
      const rng = createSeededRng([10]);
      const attackResult = await service.resolveICEEncounter(campaign.id, 'attack', undefined, undefined, rng);
      expect(attackResult.success).toBe(true);

      // Damage step: 1 damage to ICE with rez.current=1 → DEREZZED
      const damageResult = await service.resolveICEEncounter(campaign.id, 'damage', undefined, 1);

      expect(damageResult.ice_status).toBe('derezzed');
      expect(damageResult.log).toContain('DEREZZED');
    });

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
      ];

      await service.saveArchitecture(campaign.id, 'test', floors);
      await service.initiateDive(campaign.id, 'test');

      // Seeded RNG [10]: player slide roll high (interface_skill=6, d10=10 crit, extra=10 → total=26),
      // ICE roll low (catalog Wisp stat + d10=10 cycling, well under 26) → ESCAPED.
      const rng = createSeededRng([10]);
      const result = await service.resolveICEEncounter(campaign.id, 'slide', undefined, undefined, rng);

      expect(result.success).toBe(true);
      expect(result.log).toContain('SLIDE');
      expect(result.log).toContain('ESCAPED');
    });

    it('should handle attack miss (no free ICE counterattack — ICE acts on its own turn)', async () => {
      const campaign = await createCampaign();

      // CPR RAW: ICE does NOT get a free counterattack on a missed attack.
      // ICE acts on its own initiative turn — player uses a Defend chip to resist.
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
              rez: { current: 20, max: 20 },
            },
          ],
        },
      ];

      await service.saveArchitecture(campaign.id, 'test', floors);
      await service.initiateDive(campaign.id, 'test');

      // playerRoll=1 ensures miss regardless of ICE def roll
      const rng = createSeededRng([10, 1]);
      const result = await service.resolveICEEncounter(campaign.id, 'attack', undefined, 1, rng);

      expect(result.success).toBe(false);
      expect(result.damage).toBeUndefined();
      expect(result.log).toContain('MISS');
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
      ];
      await service.saveArchitecture(campaign.id, 'test', floors);
      await service.initiateDive(campaign.id, 'test');
      return campaign;
    }

    it('attack: player equal to ICE DEF + d10 => fail', async () => {
      const campaign = await diveWithIce();
      // Dive stats come from the catalog Wisp: DEF + d10 10
      const result = await service.resolveICEEncounter(campaign.id, 'attack', undefined, WISP.def + 10, createSeededRng([10]));
      expect(result.iceRoll).toBe(WISP.def + 10);
      expect(result.success).toBe(false);
      expect(result.log).toContain('MISS');
    });

    it('attack: player one above ICE DEF + d10 => success', async () => {
      const campaign = await diveWithIce();
      const result = await service.resolveICEEncounter(campaign.id, 'attack', undefined, WISP.def + 11, createSeededRng([10]));
      expect(result.iceRoll).toBe(WISP.def + 10);
      expect(result.success).toBe(true);
    });

    it('defend: player equal to ICE ATK + d10 => success (Netrunner is the Defender)', async () => {
      const campaign = await diveWithIce();
      // ICE ATK + d10 8
      const result = await service.resolveICEEncounter(campaign.id, 'defend', undefined, WISP.atk + 8, createSeededRng([8]));
      expect(result.iceRoll).toBe(WISP.atk + 8);
      expect(result.success).toBe(true);
      expect(result.damage).toBeUndefined();
    });

    it('Slide: player equal to ICE PER + d10 => fail', async () => {
      const campaign = await diveWithIce();
      // ICE PER + d10 9
      const result = await service.resolveICEEncounter(campaign.id, 'slide', undefined, WISP.per + 9, createSeededRng([9]));
      expect(result.iceRoll).toBe(WISP.per + 9);
      expect(result.success).toBe(false);
      expect(result.log).toContain('CAUGHT');
    });

    it('Interface Ability: 12 vs DV 12 => fail; 13 vs 12 => success', async () => {
      const campaign = await diveWithIce();
      const tie = await service.resolveInterfaceAbility(campaign.id, 'backdoor', 12, 12);
      expect(tie.success).toBe(false);
      expect(tie.log).toContain('failed');
      const beat = await service.resolveInterfaceAbility(campaign.id, 'backdoor', 13, 12);
      expect(beat.success).toBe(true);
    });
  });

  // CPR: Initiative ties are re-rolled until they differ.
  describe('Initiative tie re-roll', () => {
    async function diveWithWispIce() {
      const campaign = await createCampaign();
      const floors: NetFloor[] = [
        {
          level: '0',
          floor_type: 'black_ice',
          ice: [
            {
              name: 'SPD_ICE',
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
      ];
      await service.saveArchitecture(campaign.id, 'test', floors);
      await service.initiateDive(campaign.id, 'test');
      return campaign;
    }

    it('tie (player vs catalog SPD + 10), re-roll player 2 vs ICE 8 => ICE first, iceRoll unchanged', async () => {
      const campaign = await diveWithWispIce();
      const result = await service.resolveInitiative(campaign.id, WISP.spd + 10, createSeededRng([10, 2, 8]));
      expect(result.success).toBe(false);
      expect(result.iceRoll).toBe(WISP.spd + 10);
      expect(result.log).toContain('tie re-rolled');
      expect(result.log).toContain('ICE ACTS FIRST');
    });

    it('tie, re-roll player 8 vs ICE 2 => player first', async () => {
      const campaign = await diveWithWispIce();
      const result = await service.resolveInitiative(campaign.id, WISP.spd + 10, createSeededRng([10, 8, 2]));
      expect(result.success).toBe(true);
      expect(result.iceRoll).toBe(WISP.spd + 10);
      expect(result.log).toContain('tie re-rolled');
      expect(result.log).toContain('YOU ACT FIRST');
    });

    it('re-rolls always equal => ICE first after 20 rounds', async () => {
      const campaign = await diveWithWispIce();
      let calls = 0;
      const rng: RngFn = () => { calls++; return 10; };
      const result = await service.resolveInitiative(campaign.id, WISP.spd + 10, rng);
      expect(result.success).toBe(false);
      expect(result.iceRoll).toBe(WISP.spd + 10);
      // 1 original ICE d10 + 20 rounds x (player d10 + ICE d10)
      expect(calls).toBe(41);
    });

    it('no tie => no re-roll', async () => {
      const campaign = await diveWithWispIce();
      let calls = 0;
      const rng: RngFn = () => { calls++; return 5; };
      const result = await service.resolveInitiative(campaign.id, WISP.spd + 10, rng);
      expect(result.success).toBe(true);
      expect(result.iceRoll).toBe(WISP.spd + 5);
      expect(result.log).not.toContain('tie re-rolled');
      expect(calls).toBe(1);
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
              { name: SYN_PROGRAM_ATTACKER_SIMPLE.name, type: 'attacker', active: false },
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

      const program = await service.activateProgram(campaign.id, SYN_PROGRAM_ATTACKER_SIMPLE.name);

      expect(program.active).toBe(true);
      expect(program.name).toBe(SYN_PROGRAM_ATTACKER_SIMPLE.name);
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
