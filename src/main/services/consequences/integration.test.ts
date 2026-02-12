import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { DatabaseService } from '../database/sqlite.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { ConsequenceService } from './ConsequenceService.js';
import { writeJsonAtomic } from '../../utils/json.js';
import type { WorldState } from '../../../shared/types/session.js';
import type { Consequence } from '../../../shared/types/consequence.js';

const TEST_DIR = './test-data-integration-consequences';
const TEST_DB = path.join(TEST_DIR, 'test.sqlite');

const HAS_LLM_KEY = !!process.env.TEST_LLM_API_KEY;

function sanitizeOutput(text: string): string {
  return text.replace(/sk-[a-zA-Z0-9-_]{20,}/g, '[REDACTED]');
}

async function createCampaignWithWorldState(campaignManager: CampaignManager) {
  const campaign = await campaignManager.create({ name: 'Test Consequences', tone: 'gritty' });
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

describe.skipIf(!HAS_LLM_KEY)('ConsequenceService Integration', () => {
  let db: DatabaseService;
  let campaignManager: CampaignManager;
  let service: ConsequenceService;

  beforeEach(() => {
    if (fs.existsSync(TEST_DIR)) {
      fs.rmSync(TEST_DIR, { recursive: true, force: true });
    }
    fs.mkdirSync(TEST_DIR, { recursive: true });

    db = new DatabaseService(TEST_DB);
    campaignManager = new CampaignManager(db, TEST_DIR);
    service = new ConsequenceService(db, campaignManager, TEST_DIR);
  });

  afterEach(() => {
    db.close();
    if (fs.existsSync(TEST_DIR)) {
      fs.rmSync(TEST_DIR, { recursive: true, force: true });
    }
  });

  it('should schedule, trigger, and resolve a consequence', async () => {
    try {
      const campaign = await createCampaignWithWorldState(campaignManager);

      // Schedule a reactive consequence that triggers when corpo heat changes
      console.log('Scheduling reactive consequence...');
      const scheduled = await service.scheduleConsequence(campaign.id, {
        name: 'Corporate Retaliation',
        description: 'Arasaka sends enforcers after you',
        trigger_type: 'reactive',
        reactive_conditions: [
          {
            field: 'corpo_heat.level',
            operator: 'gte',
            value: 5,
          },
        ],
        effects: [
          {
            type: 'spawn_encounter',
            description: 'Arasaka security team appears',
          },
        ],
      });

      expect(scheduled.status).toBe('pending');
      expect(scheduled.id).toBeTruthy();
      console.log(`Consequence scheduled: ${scheduled.id}`);

      // Verify it's in active consequences
      const active = await service.getActiveConsequences(campaign.id);
      expect(active).toHaveLength(1);
      expect(active[0].id).toBe(scheduled.id);
      console.log('Consequence is active');

      // Evaluate triggers with changed field
      console.log('Evaluating reactive triggers (corpo_heat.level changed)...');
      const fired = await service.evaluateReactiveTriggers(
        campaign.id,
        'corpo_heat.level',
        0,
        5
      );

      expect(fired).toHaveLength(1);
      expect(fired[0].id).toBe(scheduled.id);
      console.log('Consequence triggered');

      // Fire the consequence
      const triggered = await service.fireConsequence(campaign.id, scheduled.id);
      expect(triggered.status).toBe('triggered');
      expect(triggered.triggered_at).toBeTruthy();
      console.log('Consequence fired');

      // Verify it moved to triggered_history
      const stillActive = await service.getActiveConsequences(campaign.id);
      expect(stillActive).toHaveLength(0);
      console.log('Consequence removed from active list');

      // Resolve the consequence
      const resolved = await service.resolveConsequence(campaign.id, scheduled.id);
      expect(resolved.status).toBe('resolved');
      expect(resolved.resolved_at).toBeTruthy();
      console.log('Consequence resolved');

      console.log('✓ Full consequence lifecycle completed');
    } catch (error) {
      console.error('Test failed:', sanitizeOutput(String(error)));
      throw error;
    }
  });

  it('should handle time-based consequence triggers', async () => {
    try {
      const campaign = await createCampaignWithWorldState(campaignManager);

      // Schedule a time-based consequence
      console.log('Scheduling time-based consequence...');
      const scheduled = await service.scheduleConsequence(campaign.id, {
        name: 'Heat Decay',
        description: 'Corporate heat naturally decreases over time',
        trigger_type: 'time_based',
        time_trigger: {
          type: 'sessions_delay',
          delay_sessions: 3,
        },
        effects: [
          {
            type: 'modify_heat',
            description: 'Reduce corpo heat by 2',
          },
        ],
      });

      expect(scheduled.status).toBe('pending');
      console.log(`Time-based consequence scheduled: ${scheduled.id}`);

      // Evaluate at session 2 (should not fire)
      console.log('Evaluating time triggers at session 2...');
      const notFired = await service.evaluateTimeTriggers(campaign.id, 2);
      expect(notFired).toHaveLength(0);
      console.log('Consequence not yet triggered (session 2 < 3)');

      // Evaluate at session 3 (should fire)
      console.log('Evaluating time triggers at session 3...');
      const fired = await service.evaluateTimeTriggers(campaign.id, 3);
      expect(fired).toHaveLength(1);
      expect(fired[0].id).toBe(scheduled.id);
      console.log('Consequence triggered at session 3');

      // Verify checkAllTriggers includes time-based
      console.log('Verifying checkAllTriggers...');
      const allFired = await service.checkAllTriggers(campaign.id, 3);
      expect(allFired.length).toBeGreaterThan(0);
      console.log('checkAllTriggers includes time-based consequences');

      console.log('✓ Time-based consequence validation completed');
    } catch (error) {
      console.error('Test failed:', sanitizeOutput(String(error)));
      throw error;
    }
  });
});
