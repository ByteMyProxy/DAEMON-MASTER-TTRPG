import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ConsequenceService } from './ConsequenceService.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { writeJsonAtomic, updateJson } from '../../utils/json.js';
import fs from 'fs';
import path from 'path';
import type { WorldState } from '../../../shared/types/session.js';
import type { Consequence } from '../../../shared/types/consequence.js';

const TEST_DIR = './test-data-consequences';
const TEST_DB = path.join(TEST_DIR, 'test.sqlite');

let db: DatabaseService;
let campaignManager: CampaignManager;
let service: ConsequenceService;

async function createTestCampaign() {
  const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
  const wsPath = path.join(TEST_DIR, 'campaigns', campaign.id, 'world-state.json');
  const state: WorldState = {
    character: {
      name: 'V',
      role: 'Solo',
      stats: { INT: 6, REF: 8, DEX: 7, COOL: 6, WILL: 5, LUCK: 4, MOVE: 6, BODY: 7, EMP: 5 },
      hp: { current: 40, max: 40 },
      humanity: 50,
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
  if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true });
  fs.mkdirSync(TEST_DIR, { recursive: true });
  db = new DatabaseService(TEST_DB);
  campaignManager = new CampaignManager(db, TEST_DIR);
  service = new ConsequenceService(db, campaignManager, TEST_DIR);
});

afterEach(() => {
  db.close();
  if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true });
});

describe('ConsequenceService', () => {
  describe('scheduleConsequence', () => {
    it('schedules a reactive consequence with allowed field', async () => {
      const campaign = await createTestCampaign();

      const consequence = await service.scheduleConsequence(campaign.id, {
        name: 'Corpo Retaliation',
        description: 'Corporate forces mobilize',
        trigger_type: 'reactive',
        reactive_conditions: [
          { field: 'reputation.base', operator: 'gt', value: 5 },
        ],
        effects: ['spawn_corpo_team', 'increase_heat:2'],
      });

      expect(consequence.id).toBeDefined();
      expect(consequence.status).toBe('pending');
      expect(consequence.created_at).toBeDefined();

      const active = await service.getActiveConsequences(campaign.id);
      expect(active).toHaveLength(1);
      expect(active[0].id).toBe(consequence.id);
    });

    it('schedules time-based consequence with sessions_delay', async () => {
      const campaign = await createTestCampaign();

      const consequence = await service.scheduleConsequence(campaign.id, {
        name: 'Investigation Concludes',
        description: 'NCPD closes case',
        trigger_type: 'time_based',
        time_trigger: { type: 'sessions_delay', delay_sessions: 3 },
        effects: ['clear_ncpd_interest'],
      });

      expect(consequence.id).toBeDefined();
      expect(consequence.status).toBe('pending');
      expect(consequence.time_trigger?.delay_sessions).toBe(3);
    });

    it('rejects __proto__ in trigger field (SEC-6)', async () => {
      const campaign = await createTestCampaign();

      await expect(
        service.scheduleConsequence(campaign.id, {
          name: 'Malicious',
          description: 'Attempt to pollute prototype',
          trigger_type: 'reactive',
          reactive_conditions: [
            { field: '__proto__', operator: 'eq', value: 'exploit' },
          ],
          effects: [],
        }),
      ).rejects.toThrow('prototype pollution detected');
    });

    it('rejects constructor.prototype in trigger field (SEC-6)', async () => {
      const campaign = await createTestCampaign();

      await expect(
        service.scheduleConsequence(campaign.id, {
          name: 'Malicious',
          description: 'Attempt to pollute prototype',
          trigger_type: 'reactive',
          reactive_conditions: [
            { field: 'constructor.prototype', operator: 'eq', value: 'exploit' },
          ],
          effects: [],
        }),
      ).rejects.toThrow('prototype pollution detected');
    });

    it('rejects field not in allowlist (SEC-6)', async () => {
      const campaign = await createTestCampaign();

      await expect(
        service.scheduleConsequence(campaign.id, {
          name: 'Invalid',
          description: 'Attempt to access unauthorized field',
          trigger_type: 'reactive',
          reactive_conditions: [
            { field: 'some.random.field', operator: 'eq', value: 'test' },
          ],
          effects: [],
        }),
      ).rejects.toThrow('not allowed in trigger conditions');
    });

    it('accepts allowed field reputation.base (SEC-6)', async () => {
      const campaign = await createTestCampaign();

      const consequence = await service.scheduleConsequence(campaign.id, {
        name: 'Valid',
        description: 'Uses allowed field',
        trigger_type: 'reactive',
        reactive_conditions: [
          { field: 'reputation.base', operator: 'gt', value: 10 },
        ],
        effects: ['test'],
      });

      expect(consequence.id).toBeDefined();
    });
  });

  describe('evaluateReactiveTriggers', () => {
    it('fires consequence when reputation exceeds threshold', async () => {
      const campaign = await createTestCampaign();

      // Schedule consequence: reputation.base > 5
      await service.scheduleConsequence(campaign.id, {
        name: 'Reputation Milestone',
        description: 'Player becomes known',
        trigger_type: 'reactive',
        reactive_conditions: [
          { field: 'reputation.base', operator: 'gt', value: 5 },
        ],
        effects: ['unlock_fixer_tier_2'],
      });

      // Update reputation to 6
      const wsPath = path.join(TEST_DIR, 'campaigns', campaign.id, 'world-state.json');
      await updateJson<WorldState>(
        wsPath,
        (state) => {
          state.reputation.base = 6;
          return state;
        },
        undefined,
        TEST_DIR,
      );

      const fired = await service.evaluateReactiveTriggers(campaign.id, 'reputation.base', 0, 6);
      expect(fired).toHaveLength(1);
      expect(fired[0].name).toBe('Reputation Milestone');
    });

    it('does not fire when condition not met', async () => {
      const campaign = await createTestCampaign();

      await service.scheduleConsequence(campaign.id, {
        name: 'High Rep',
        description: 'Very high rep needed',
        trigger_type: 'reactive',
        reactive_conditions: [
          { field: 'reputation.base', operator: 'gt', value: 20 },
        ],
        effects: ['test'],
      });

      const wsPath = path.join(TEST_DIR, 'campaigns', campaign.id, 'world-state.json');
      await updateJson<WorldState>(
        wsPath,
        (state) => {
          state.reputation.base = 6;
          return state;
        },
        undefined,
        TEST_DIR,
      );

      const fired = await service.evaluateReactiveTriggers(campaign.id, 'reputation.base', 0, 6);
      expect(fired).toHaveLength(0);
    });

    it('evaluates multiple conditions (all must pass)', async () => {
      const campaign = await createTestCampaign();

      await service.scheduleConsequence(campaign.id, {
        name: 'Complex Trigger',
        description: 'Multiple conditions',
        trigger_type: 'reactive',
        reactive_conditions: [
          { field: 'reputation.base', operator: 'gte', value: 5 },
          { field: 'corpo_heat.level', operator: 'lt', value: 3 },
        ],
        effects: ['safe_expansion'],
      });

      // Set reputation to 5, heat to 2 (both conditions met)
      const wsPath = path.join(TEST_DIR, 'campaigns', campaign.id, 'world-state.json');
      await updateJson<WorldState>(
        wsPath,
        (state) => {
          state.reputation.base = 5;
          state.corpo_heat.level = 2;
          return state;
        },
        undefined,
        TEST_DIR,
      );

      const fired = await service.evaluateReactiveTriggers(campaign.id, 'reputation.base', 0, 5);
      expect(fired).toHaveLength(1);
    });
  });

  describe('evaluateTimeTriggers', () => {
    it('fires time-based consequence on correct session', async () => {
      const campaign = await createTestCampaign();

      await service.scheduleConsequence(campaign.id, {
        name: 'Delayed Event',
        description: 'Happens in 3 sessions',
        trigger_type: 'time_based',
        time_trigger: { type: 'sessions_delay', delay_sessions: 3 },
        effects: ['spawn_rival'],
      });

      const fired = await service.evaluateTimeTriggers(campaign.id, 3);
      expect(fired).toHaveLength(1);
      expect(fired[0].name).toBe('Delayed Event');
    });

    it('does not fire before session delay reached', async () => {
      const campaign = await createTestCampaign();

      await service.scheduleConsequence(campaign.id, {
        name: 'Future Event',
        description: 'Not yet',
        trigger_type: 'time_based',
        time_trigger: { type: 'sessions_delay', delay_sessions: 5 },
        effects: ['test'],
      });

      const fired = await service.evaluateTimeTriggers(campaign.id, 2);
      expect(fired).toHaveLength(0);
    });
  });

  describe('fireConsequence', () => {
    it('marks consequence as triggered and moves to history', async () => {
      const campaign = await createTestCampaign();

      const scheduled = await service.scheduleConsequence(campaign.id, {
        name: 'Test Event',
        description: 'Test',
        trigger_type: 'reactive',
        reactive_conditions: [{ field: 'reputation.base', operator: 'gt', value: 0 }],
        effects: ['test_effect'],
      });

      const fired = await service.fireConsequence(campaign.id, scheduled.id);

      expect(fired.status).toBe('triggered');
      expect(fired.triggered_at).toBeDefined();
      expect(fired.effects).toEqual(['test_effect']);

      const active = await service.getActiveConsequences(campaign.id);
      expect(active).toHaveLength(0);
    });
  });

  describe('resolveConsequence', () => {
    it('marks triggered consequence as resolved', async () => {
      const campaign = await createTestCampaign();

      const scheduled = await service.scheduleConsequence(campaign.id, {
        name: 'Test',
        description: 'Test',
        trigger_type: 'reactive',
        reactive_conditions: [{ field: 'reputation.base', operator: 'gt', value: 0 }],
        effects: ['test'],
      });

      await service.fireConsequence(campaign.id, scheduled.id);
      const resolved = await service.resolveConsequence(campaign.id, scheduled.id);

      expect(resolved.status).toBe('resolved');
      expect(resolved.resolved_at).toBeDefined();
    });
  });

  describe('getActiveConsequences', () => {
    it('returns empty array when no consequences', async () => {
      const campaign = await createTestCampaign();
      const active = await service.getActiveConsequences(campaign.id);
      expect(active).toEqual([]);
    });

    it('returns only active consequences', async () => {
      const campaign = await createTestCampaign();

      await service.scheduleConsequence(campaign.id, {
        name: 'Active 1',
        description: 'Test',
        trigger_type: 'reactive',
        reactive_conditions: [{ field: 'reputation.base', operator: 'gt', value: 0 }],
        effects: [],
      });

      const scheduled2 = await service.scheduleConsequence(campaign.id, {
        name: 'Active 2',
        description: 'Test',
        trigger_type: 'reactive',
        reactive_conditions: [{ field: 'reputation.base', operator: 'gt', value: 0 }],
        effects: [],
      });

      await service.fireConsequence(campaign.id, scheduled2.id);

      const active = await service.getActiveConsequences(campaign.id);
      expect(active).toHaveLength(1);
      expect(active[0].name).toBe('Active 1');
    });
  });

  describe('checkAllTriggers', () => {
    it('evaluates time-based triggers when session provided', async () => {
      const campaign = await createTestCampaign();

      await service.scheduleConsequence(campaign.id, {
        name: 'Time Event',
        description: 'Test',
        trigger_type: 'time_based',
        time_trigger: { type: 'sessions_delay', delay_sessions: 2 },
        effects: ['test'],
      });

      const fired = await service.checkAllTriggers(campaign.id, 2);
      expect(fired).toHaveLength(1);
    });

    it('returns empty when no triggers fire', async () => {
      const campaign = await createTestCampaign();

      await service.scheduleConsequence(campaign.id, {
        name: 'Future Event',
        description: 'Test',
        trigger_type: 'time_based',
        time_trigger: { type: 'sessions_delay', delay_sessions: 10 },
        effects: ['test'],
      });

      const fired = await service.checkAllTriggers(campaign.id, 2);
      expect(fired).toHaveLength(0);
    });
  });

  describe('multiple consequences firing from same trigger', () => {
    it('fires all matching consequences', async () => {
      const campaign = await createTestCampaign();

      await service.scheduleConsequence(campaign.id, {
        name: 'Event A',
        description: 'First event',
        trigger_type: 'reactive',
        reactive_conditions: [{ field: 'reputation.base', operator: 'gte', value: 5 }],
        effects: ['effect_a'],
      });

      await service.scheduleConsequence(campaign.id, {
        name: 'Event B',
        description: 'Second event',
        trigger_type: 'reactive',
        reactive_conditions: [{ field: 'reputation.base', operator: 'gt', value: 4 }],
        effects: ['effect_b'],
      });

      const wsPath = path.join(TEST_DIR, 'campaigns', campaign.id, 'world-state.json');
      await updateJson<WorldState>(
        wsPath,
        (state) => {
          state.reputation.base = 5;
          return state;
        },
        undefined,
        TEST_DIR,
      );

      const fired = await service.evaluateReactiveTriggers(campaign.id, 'reputation.base', 0, 5);
      expect(fired).toHaveLength(2);
      expect(fired.map((c) => c.name).sort()).toEqual(['Event A', 'Event B']);
    });
  });
});
