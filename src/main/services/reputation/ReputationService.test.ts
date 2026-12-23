import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ReputationService } from './ReputationService.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import fs from 'fs';
import path from 'path';

const TEST_DIR = './test-data-reputation';
const TEST_DB = path.join(TEST_DIR, 'test.sqlite');

let db: DatabaseService;
let campaignManager: CampaignManager;
let service: ReputationService;

beforeEach(() => {
  if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true });
  fs.mkdirSync(TEST_DIR, { recursive: true });
  db = new DatabaseService(TEST_DB);
  campaignManager = new CampaignManager(db, TEST_DIR);
  service = new ReputationService(db, campaignManager, TEST_DIR);
});

afterEach(() => {
  db.close();
  if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true });
});

describe('ReputationService', () => {
  describe('modifyReputation', () => {
    it('increases base reputation', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      const result = await service.modifyReputation(campaign.id, 5, 'Saved a nomad');
      expect(result.previous_base).toBe(0);
      expect(result.new_base).toBe(5);
      expect(result.reason).toBe('Saved a nomad');
    });

    it('decreases base reputation', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      await service.modifyReputation(campaign.id, 5, 'Good deed');
      const result = await service.modifyReputation(campaign.id, -3, 'Bad deed');
      expect(result.new_base).toBe(2);
    });

    it('records events, oldest first, cleaned and capped (#487)', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      await service.modifyReputation(campaign.id, 2, `Saved\u202e a\nnomad ${'x'.repeat(400)}`);
      await service.modifyFactionRep(campaign.id, 'Tygers', -1, 'Bad deal');
      await service.modifyReputation(campaign.id, 0, 'Nothing');
      const { events } = await service.getReputation(campaign.id);
      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({ amount: 2 });
      expect(events[0].reason).toMatch(/^Saved a nomad x+$/);
      expect([...events[0].reason]).toHaveLength(200);
      expect(events[1]).toMatchObject({ amount: -1, reason: 'Bad deal', faction: 'Tygers' });
      for (let i = 0; i < 52; i += 1) await service.modifyReputation(campaign.id, 1, `Deed ${i}`);
      const later = (await service.getReputation(campaign.id)).events;
      expect(later).toHaveLength(50);
      expect(later.at(-1)!.reason).toBe('Deed 51');
    });

    it('persists to world-state.json', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      await service.modifyReputation(campaign.id, 7, 'Fame');
      const status = await service.getReputation(campaign.id);
      expect(status.base).toBe(7);
    });

    it('guards against NaN', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      const result = await service.modifyReputation(campaign.id, NaN, 'NaN test');
      expect(Number.isFinite(result.new_base)).toBe(true);
    });

    it('guards against Infinity', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      const result = await service.modifyReputation(campaign.id, Infinity, 'Infinity test');
      expect(Number.isFinite(result.new_base)).toBe(true);
    });

    it('throws NotFoundError for nonexistent campaign', async () => {
      await expect(
        service.modifyReputation('00000000-0000-0000-0000-000000000000', 5, 'test')
      ).rejects.toThrow('not found');
    });

    it('throws ValidationError for malformed campaign ID', async () => {
      await expect(
        service.modifyReputation('nonexistent', 5, 'test')
      ).rejects.toThrow('Invalid campaign ID format');
    });

    it('rejects reason over 500 characters', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      await expect(
        service.modifyReputation(campaign.id, 5, 'x'.repeat(501))
      ).rejects.toThrow('at most 500');
    });
  });

  describe('modifyFactionRep', () => {
    it('tracks faction modifiers independently', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      await service.modifyFactionRep(campaign.id, 'Arasaka', -3, 'Stole data');
      await service.modifyFactionRep(campaign.id, 'Militech', 5, 'Helped them');

      const status = await service.getReputation(campaign.id);
      expect(status.faction_modifiers['Arasaka']).toBe(-3);
      expect(status.faction_modifiers['Militech']).toBe(5);
    });

    it('accumulates faction modifier changes', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      await service.modifyFactionRep(campaign.id, 'Arasaka', 3, 'Helped');
      const result = await service.modifyFactionRep(campaign.id, 'Arasaka', -5, 'Betrayed');
      expect(result.new_base).toBe(-2);
    });

    it('rejects __proto__ as faction name', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      await expect(
        service.modifyFactionRep(campaign.id, '__proto__', 5, 'test')
      ).rejects.toThrow('Invalid faction name');
    });

    it('rejects constructor as faction name', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      await expect(
        service.modifyFactionRep(campaign.id, 'constructor', 5, 'test')
      ).rejects.toThrow('Invalid faction name');
    });

    it('rejects prototype as faction name', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      await expect(
        service.modifyFactionRep(campaign.id, 'prototype', 5, 'test')
      ).rejects.toThrow('Invalid faction name');
    });

    it('rejects faction names with special characters', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      await expect(
        service.modifyFactionRep(campaign.id, 'Corp<script>', 5, 'test')
      ).rejects.toThrow('invalid characters');
    });

    it('accepts valid faction names with spaces hyphens apostrophes', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      await service.modifyFactionRep(campaign.id, 'Night City PD', 3, 'Cooperated');
      await service.modifyFactionRep(campaign.id, 'Kiroshi-Optics', 2, 'Business');
      await service.modifyFactionRep(campaign.id, "Rogue's Bar", 1, 'Hung out');
      const status = await service.getReputation(campaign.id);
      expect(status.faction_modifiers['Night City PD']).toBe(3);
      expect(status.faction_modifiers['Kiroshi-Optics']).toBe(2);
      expect(status.faction_modifiers["Rogue's Bar"]).toBe(1);
    });

    it('rejects faction name over 100 characters', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      await expect(
        service.modifyFactionRep(campaign.id, 'A'.repeat(101), 5, 'test')
      ).rejects.toThrow('1-100 characters');
    });
  });

  describe('corpo heat', () => {
    it('adds heat and tracks source', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      const result = await service.addCorpoHeat(campaign.id, 3, 'Stole from Arasaka');
      expect(result.previous_level).toBe(0);
      expect(result.new_level).toBe(3);
      expect(result.source).toBe('Stole from Arasaka');
    });

    it('applies decay correctly', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      await service.addCorpoHeat(campaign.id, 10, 'Major heist');
      const result = await service.applyHeatDecay(campaign.id);
      expect(result.new_level).toBe(9);
    });

    it('caps sources array at 100 entries', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      for (let i = 0; i < 105; i++) {
        await service.addCorpoHeat(campaign.id, 0.1, `source-${i}`);
      }
      const status = await service.getReputation(campaign.id);
      expect(status.corpo_heat.sources.length).toBeLessThanOrEqual(100);
      expect(status.corpo_heat.sources[0]).toBe('source-5');
    });

    it('rejects source over 500 characters', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      await expect(
        service.addCorpoHeat(campaign.id, 1, 'x'.repeat(501))
      ).rejects.toThrow('at most 500');
    });

    it('guards NaN on decay', async () => {
      const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
      await service.addCorpoHeat(campaign.id, NaN, 'NaN test');
      const level = await service.getHeatLevel(campaign.id);
      expect(Number.isFinite(level.level)).toBe(true);
    });
  });

  describe('heat consequences', () => {
    it('returns none for 0-2', () => {
      expect(service.getHeatConsequences(0)).toBe('none');
      expect(service.getHeatConsequences(2)).toBe('none');
      expect(service.getHeatConsequences(2.9)).toBe('none');
    });

    it('returns surveillance for 3-5', () => {
      expect(service.getHeatConsequences(3)).toBe('surveillance');
      expect(service.getHeatConsequences(5)).toBe('surveillance');
      expect(service.getHeatConsequences(5.9)).toBe('surveillance');
    });

    it('returns active_pursuit for 6-8', () => {
      expect(service.getHeatConsequences(6)).toBe('active_pursuit');
      expect(service.getHeatConsequences(8)).toBe('active_pursuit');
      expect(service.getHeatConsequences(8.9)).toBe('active_pursuit');
    });

    it('returns kill_squad for 9+', () => {
      expect(service.getHeatConsequences(9)).toBe('kill_squad');
      expect(service.getHeatConsequences(15)).toBe('kill_squad');
    });
  });

  describe('campaign validation', () => {
    it('throws NotFoundError for all methods', async () => {
      const badId = '00000000-0000-0000-0000-000000000000';
      await expect(service.modifyReputation(badId, 1, 'test')).rejects.toThrow('not found');
      await expect(service.modifyFactionRep(badId, 'Corp', 1, 'test')).rejects.toThrow('not found');
      await expect(service.addCorpoHeat(badId, 1, 'test')).rejects.toThrow('not found');
      await expect(service.applyHeatDecay(badId)).rejects.toThrow('not found');
      await expect(service.getReputation(badId)).rejects.toThrow('not found');
      await expect(service.getHeatLevel(badId)).rejects.toThrow('not found');
    });

    it('throws ValidationError for malformed UUID in all methods', async () => {
      const malformedId = 'not-a-uuid';
      await expect(service.modifyReputation(malformedId, 1, 'test')).rejects.toThrow('Invalid campaign ID format');
      await expect(service.modifyFactionRep(malformedId, 'Corp', 1, 'test')).rejects.toThrow('Invalid campaign ID format');
      await expect(service.addCorpoHeat(malformedId, 1, 'test')).rejects.toThrow('Invalid campaign ID format');
      await expect(service.applyHeatDecay(malformedId)).rejects.toThrow('Invalid campaign ID format');
      await expect(service.getReputation(malformedId)).rejects.toThrow('Invalid campaign ID format');
      await expect(service.getHeatLevel(malformedId)).rejects.toThrow('Invalid campaign ID format');
    });
  });
});
