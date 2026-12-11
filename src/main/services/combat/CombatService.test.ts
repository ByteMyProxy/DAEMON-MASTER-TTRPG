import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { CombatService } from './CombatService.js';
import { npcAttacksPlayer } from './__fixtures__/encounter.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { writeJsonAtomic } from '../../utils/json.js';
import fs from 'fs';
import path from 'path';
import type { WorldState } from '../../../shared/types/session.js';
import type { RngFn } from '../../../shared/dice/index.js';
import { synInjury, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';

// #255: a fresh dir under this file's DATA_DIR per test, seeded with the synthetic Core catalog.
let TEST_DIR: string;

let db: DatabaseService;
let campaignManager: CampaignManager;
let service: CombatService;

function createSeededRng(values: number[]): RngFn {
  let index = 0;
  return (_min: number, _max: number) => {
    const value = values[index % values.length];
    index++;
    return value;
  };
}

async function createCampaignWithCharacter(hp: number = 40, bodySp: number = 11, headSp: number = 7) {
  const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
  const wsPath = path.join(TEST_DIR, 'campaigns', campaign.id, 'world-state.json');
  const state: WorldState = {
    character: {
      name: 'V',
      role: 'Solo',
      stats: { INT: 6, REF: 8, DEX: 7, COOL: 6, WILL: 5, LUCK: 4, MOVE: 6, BODY: 7, EMP: 5 },
      hp: { current: hp, max: 40 },
      armor: { head_sp: { current: headSp, max: headSp }, body_sp: { current: bodySp, max: bodySp } },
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
  TEST_DIR = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'combat-'));
  db = new DatabaseService(path.join(TEST_DIR, 'test.sqlite'));
  campaignManager = new CampaignManager(db, TEST_DIR);
  writeSyntheticCore(path.join(TEST_DIR, 'expansions'));
  const gameDataService = new GameDataService(undefined, { expansionsDir: path.join(TEST_DIR, 'expansions') });
  gameDataService.init();
  service = new CombatService(db, campaignManager, gameDataService, TEST_DIR);
});

afterEach(() => {
  db.close();
  fs.rmSync(TEST_DIR, { recursive: true, force: true });
});

describe('CombatService', () => {
  describe('resolveAttack', () => {
    it('resolves a hit with damage and SP ablation', async () => {
      const campaign = await createCampaignWithCharacter(40, 11);
      // rollPool: d10=8 (total: stat6+skill5+8=19, vs DV 15 = hit)
      // rollDamage: 3d6 = [3,4,5] = 12
      const rng = createSeededRng([8, 3, 4, 5]);
      const result = await npcAttacksPlayer(service, campaign.id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, rng);
      expect(result.attack.hit).toBe(true);
      expect(result.damage).toBeDefined();
      expect(result.damage!.raw_damage).toBe(12);
      expect(result.damage!.armor_sp).toBe(11);
      expect(result.damage!.sp_after_ablation).toBe(10); // 11 - 1
      expect(result.damage!.penetrating_damage).toBe(1); // 12 - 11
      expect(result.hp_before).toBe(40);
      expect(result.hp_after).toBe(39); // 40 - 1
    });

    it('resolves a miss', async () => {
      const campaign = await createCampaignWithCharacter();
      // d10=2, total = stat6 + skill5 + 2 = 13, vs DV 15 = miss
      const rng = createSeededRng([2]);
      const result = await npcAttacksPlayer(service, campaign.id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, rng);
      expect(result.attack.hit).toBe(false);
      expect(result.damage).toBeUndefined();
      expect(result.hp_after).toBe(40);
    });

    it('assigns a critical injury when two or more damage dice show 6', async () => {
      const campaign = await createCampaignWithCharacter(5, 0);
      // d10=8 (hit), damage: 3d6=[6,6,6]=18, injury 2d6=[2,3]=5 (synthetic body roll 5)
      const rng = createSeededRng([8, 6, 6, 6, 2, 3]);
      const result = await npcAttacksPlayer(service, campaign.id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, rng);
      expect(result.hp_after).toBe(0);
      expect(result.death_save_required).toBe(true);
      expect(result.critical_injury).toBeDefined();
      expect(result.critical_injury!.name).toBe(synInjury('body', 5).name);
      expect(result.critical_injury!.body_part).toBe('body');
      expect(result.critical_injury!.treated).toBe(false);
    });

    it('does not ablate SP when no damage gets through', async () => {
      const campaign = await createCampaignWithCharacter(40, 11);
      const rng1 = createSeededRng([8, 1, 1, 1]); // hit, damage 3 vs SP 11
      await npcAttacksPlayer(service, campaign.id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, rng1);
      const status = await service.getStatus(campaign.id);
      expect(status.armor.body_sp.current).toBe(11);
    });

    it('persists SP ablation across attacks when damage gets through', async () => {
      const campaign = await createCampaignWithCharacter(40, 11);
      const rng1 = createSeededRng([8, 3, 4, 5]); // hit, damage 12 vs SP 11
      await npcAttacksPlayer(service, campaign.id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, rng1);
      const status = await service.getStatus(campaign.id);
      expect(status.armor.body_sp.current).toBe(10); // 11 - 1 ablation
    });

    it('throws for nonexistent campaign', async () => {
      await expect(
        npcAttacksPlayer(service, 'nonexistent', { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15 }),
      ).rejects.toThrow('not found');
    });

    it('throws for no character', async () => {
      const campaign = await campaignManager.create({ name: 'Empty', tone: 'gritty' });
      await expect(
        npcAttacksPlayer(service, campaign.id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15 }),
      ).rejects.toThrow('No character');
    });
  });

  describe('applyDamage', () => {
    it('applies direct damage', async () => {
      const campaign = await createCampaignWithCharacter(40);
      const result = await service.applyDamage(campaign.id, 15);
      expect(result.hp_before).toBe(40);
      expect(result.hp_after).toBe(25);
    });

    it('caps HP at 0', async () => {
      const campaign = await createCampaignWithCharacter(10);
      const result = await service.applyDamage(campaign.id, 20);
      expect(result.hp_after).toBe(0);
      expect(result.death_save_required).toBe(true);
    });
  });

  describe('heal', () => {
    it('restores HP', async () => {
      const campaign = await createCampaignWithCharacter(20);
      const result = await service.heal(campaign.id, 10);
      expect(result.hp_before).toBe(20);
      expect(result.hp_after).toBe(30);
      expect(result.amount_healed).toBe(10);
    });

    it('caps at max HP', async () => {
      const campaign = await createCampaignWithCharacter(35);
      const result = await service.heal(campaign.id, 20);
      expect(result.hp_after).toBe(40);
      expect(result.amount_healed).toBe(5);
    });
  });

  describe('treatInjury', () => {
    it('Quick Fixes the body roll 6 injury (Paramedic DV13) on success', async () => {
      const campaign = await createCampaignWithCharacter(5, 0);
      const row = synInjury('body', 6);
      expect(row.quick_fix).toBe('Paramedic DV13');
      // First cause an injury: d10=8 (hit), damage=[6,6,6]=18, injury 2d6=[3,3]=6
      const rng1 = createSeededRng([8, 6, 6, 6, 3, 3]);
      const attackResult = await npcAttacksPlayer(service, campaign.id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, rng1);
      expect(attackResult.critical_injury!.name).toBe(row.name);

      // Quick Fix: d10=9, total = TECH (default 5) + Paramedic 6 + 9 = 20 vs DV13 => success
      const rng2 = createSeededRng([9]);
      const treatResult = await service.treatInjury(campaign.id, {
        injuryName: row.name, bodyPart: 'body', kind: 'quick_fix', skill: 'Paramedic', skillLevel: 6,
      }, rng2);
      expect(treatResult.success).toBe(true);
      expect(treatResult.dv).toBe(13);
      expect(treatResult.injury.quick_fixed).toBe(true);
      expect(treatResult.injury.treated).toBe(false);
    });
  });

  describe('repairArmor', () => {
    it('repairs armor SP', async () => {
      const campaign = await createCampaignWithCharacter(40, 11);
      // First ablate: damage [6,5,4] = 15 vs SP 11 gets through
      const rng1 = createSeededRng([8, 6, 5, 4]);
      await npcAttacksPlayer(service, campaign.id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, rng1);
      // Repair
      const result = await service.repairArmor(campaign.id, 'body');
      expect(result.sp_before).toBe(10);
      expect(result.sp_after).toBe(11);
    });

    it('does not exceed max SP', async () => {
      const campaign = await createCampaignWithCharacter(40, 11);
      const result = await service.repairArmor(campaign.id, 'body', 5);
      expect(result.sp_after).toBe(11); // already at max
    });
  });

  describe('deathSave', () => {
    it('survives when roll + penalty is under BODY', async () => {
      const campaign = await createCampaignWithCharacter(0);
      const rng = createSeededRng([5]); // roll 5 + penalty 0 < BODY 7 = survive
      const result = await service.deathSave(campaign.id, rng);
      expect(result.survived).toBe(true);
      expect(result.roll).toBe(5);
      expect(result.target).toBe(7);
    });

    it('fails when roll + penalty is not under BODY', async () => {
      const campaign = await createCampaignWithCharacter(0);
      const rng1 = createSeededRng([7]); // roll 7 is not under BODY 7 = fail
      const result = await service.deathSave(campaign.id, rng1);
      expect(result.survived).toBe(false);
    });
  });

  describe('getStatus', () => {
    it('returns current combat state', async () => {
      const campaign = await createCampaignWithCharacter(35, 11, 7);
      const status = await service.getStatus(campaign.id);
      expect(status.hp.current).toBe(35);
      expect(status.hp.max).toBe(40);
      expect(status.armor.body_sp.current).toBe(11);
      expect(status.armor.head_sp.current).toBe(7);
      expect(status.critical_injuries).toEqual([]);
    });
  });

  describe('NaN/Infinity guards', () => {
    it('refuses NaN damage and leaves HP on disk unchanged (#472)', async () => {
      const campaign = await createCampaignWithCharacter(40);
      await expect(service.applyDamage(campaign.id, NaN)).rejects.toThrow('Invalid damage amount');
      expect((await service.getStatus(campaign.id)).hp.current).toBe(40);
    });
  });
});
