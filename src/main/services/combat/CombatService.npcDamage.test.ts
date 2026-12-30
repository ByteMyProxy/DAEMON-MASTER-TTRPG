// #655 (plan .omc/02_plans/resolved/issue-655.md): GM-entered damage on an NPC goes through the shared hit function (SP,
// ablation, head x2, melee halving, the Mortally Wounded injury). Every stat block is invented [EXAMPLE] data.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { CombatService } from './CombatService.js';
import { EncounterService } from './EncounterService.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService } from '../inventory/InventoryService.js';
import { writeJsonAtomic } from '../../utils/json.js';
import { ENCOUNTER_ERRORS } from '../../../shared/combat/combatants.js';
import { writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import { isValidUUID } from '../../../shared/utils/uuid.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { WorldState } from '../../../shared/types/session.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';
import type { CombatantView } from '../../../shared/types/combat.js';

const VEST = {
  name: '[EXAMPLE] Padded Vest', sp: 11, penalty: 0, covers: ['body'], cost: 50, availability: 'premium',
  description: '[EXAMPLE] invented armor.',
};

let dir: string;
let db: DatabaseService;
let campaignManager: CampaignManager;
let gameData: GameDataService;
let inventory: InventoryService;
let encounters: EncounterService;
let service: CombatService;

function seq(values: number[]): RngFn {
  let i = 0;
  return () => {
    if (i >= values.length) throw new Error(`rng exhausted after ${values.length} rolls`);
    return values[i++];
  };
}


beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'combat-encounter-'));
  const expansionsDir = path.join(dir, 'expansions');
  writeSyntheticCore(expansionsDir, { armor: [VEST] });
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaignManager = new CampaignManager(db, dir);
  gameData = new GameDataService(undefined, { expansionsDir });
  gameData.init();
  inventory = new InventoryService(db, gameData);
  encounters = new EncounterService(db);
  service = new CombatService(db, campaignManager, gameData, dir, inventory, encounters, {});
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const wsPath = (campaignId: string) => {
  if (!isValidUUID(campaignId)) throw new Error('campaign id must be a UUID');
  return path.join(dir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- campaignId checked by isValidUUID on the line above
};

/** A campaign whose world-state player has the given STATs/skills, HP 40/40 and legacy armor (head 0, body 11). */
async function setup(overrides: Partial<CyberpunkCharacter> = {}, stats: Record<string, number> = {}): Promise<string> {
  const campaign = await campaignManager.create({ name: '[EXAMPLE] Fight', tone: 'gritty' });
  const state: WorldState = {
    character: {
      name: 'V',
      role: 'Solo',
      stats: { INT: 5, REF: 7, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5, ...stats },
      hp: { current: 40, max: 40 },
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 11, max: 11 } },
      skills: [],
      death_save: 6,
      critical_injuries: [],
      ...overrides,
    },
    npcs: [], locations: [], facts: [],
    reputation: { base: 0, faction_modifiers: {} },
    corpo_heat: { level: 0, decay: 0.1, sources: [] },
  };
  await writeJsonAtomic(wsPath(campaign.id), state, dir);
  return campaign.id;
}

const SP11 = { head: { current: 7, max: 7 }, body: { current: 11, max: 11 } };

async function fight(npc: Record<string, unknown> = {}): Promise<{ campaignId: string; npcId: string }> {
  const campaignId = await setup();
  encounters.start(campaignId, 'V');
  const view = encounters.addNpc(campaignId, { name: '[EXAMPLE] Ganger', hp_max: 30, armor: SP11, ...npc } as never);
  return { campaignId, npcId: view.id };
}
const row = (campaignId: string, id: string): CombatantView => encounters.getActive(campaignId)!.combatants.find((c) => c.id === id)!;

describe('applyNpcDamage (#655)', () => {
  it('a body hit loses what passes SP and ablates the body by 1', async () => {
    const { campaignId, npcId } = await fight();
    const res = await service.applyNpcDamage(campaignId, npcId, 15, 'body', 'ranged');
    expect(res).toMatchObject({ target_id: npcId, target_kind: 'npc', hp_before: 30, hp_after: 26, death_save_required: false });
    expect(res.damage).toMatchObject({ raw_damage: 15, armor_sp: 11, sp_after_ablation: 10, location: 'body' });
    expect(res.damage?.ablated).toEqual([{ inventory_id: null, name: 'Armor', sp_before: 11, sp_after: 10 }]);
    expect(row(campaignId, npcId)).toMatchObject({ hp: { current: 26, max: 30 }, armor: { head: { current: 7 }, body: { current: 10 } } });
  });

  it('a hit equal to SP changes nothing', async () => {
    const { campaignId, npcId } = await fight();
    const res = await service.applyNpcDamage(campaignId, npcId, 11, 'body', 'ranged');
    expect(res).toMatchObject({ hp_after: 30, damage: { ablated: [] } });
    expect(row(campaignId, npcId)).toMatchObject({ hp: { current: 30 }, armor: { body: { current: 11 } } });
  });

  it('a head hit doubles what passes and ablates the head only', async () => {
    const { campaignId, npcId } = await fight();
    await service.applyNpcDamage(campaignId, npcId, 10, 'head', 'ranged');
    expect(row(campaignId, npcId)).toMatchObject({ hp: { current: 24 }, armor: { head: { current: 6 }, body: { current: 11 } } });
  });

  it('melee halves SP, rounded up; the default kind is ranged', async () => {
    const { campaignId, npcId } = await fight();
    await service.applyNpcDamage(campaignId, npcId, 10, 'body', 'melee');
    expect(row(campaignId, npcId).hp).toEqual({ current: 26, max: 30 });
    const other = await fight();
    await service.applyNpcDamage(other.campaignId, other.npcId, 10, 'body');
    expect(row(other.campaignId, other.npcId).hp).toEqual({ current: 30, max: 30 });
  });

  it('direct damage lowers HP only', async () => {
    const { campaignId, npcId } = await fight();
    const res = await service.applyNpcDamage(campaignId, npcId, 5);
    expect(res.damage).toMatchObject({ kind: 'direct', raw_damage: 5, ablated: [] });
    expect(row(campaignId, npcId)).toMatchObject({ hp: { current: 25 }, armor: SP11 });
  });

  it('a Mortally Wounded NPC that takes damage suffers one injury and +1 Death Save penalty; never defeated', async () => {
    const { campaignId, npcId } = await fight();
    await service.applyNpcDamage(campaignId, npcId, 1000);
    expect(row(campaignId, npcId)).toMatchObject({ hp: { current: 0 }, defeated: false, critical_injuries: [], death_save_penalty: 0 });
    const res = await service.applyNpcDamage(campaignId, npcId, 15, 'body', 'ranged', seq([3, 4]));
    expect(res.critical_injuries?.[0].name).toEqual(expect.any(String));
    expect(res.death_save_required).toBe(true);
    const after = row(campaignId, npcId);
    expect(after.critical_injuries).toHaveLength(1);
    expect(after.critical_injuries[0].name).toBe(res.critical_injuries![0].name);
    expect(after).toMatchObject({ hp: { current: 0 }, defeated: false, death_save_penalty: 1 });
  });

  it('a Mortally Wounded NPC: SP stops the hit, or direct damage -> no injury, no penalty', async () => {
    const { campaignId, npcId } = await fight();
    await service.applyNpcDamage(campaignId, npcId, 1000);
    await service.applyNpcDamage(campaignId, npcId, 11, 'body', 'ranged', seq([]));
    await service.applyNpcDamage(campaignId, npcId, 20, undefined, undefined, seq([]));
    expect(row(campaignId, npcId)).toMatchObject({ critical_injuries: [], death_save_penalty: 0 });
  });

  it('a defeated NPC can still be damaged', async () => {
    const { campaignId, npcId } = await fight();
    encounters.patch(campaignId, npcId, { defeated: true });
    await service.applyNpcDamage(campaignId, npcId, 5);
    expect(row(campaignId, npcId)).toMatchObject({ hp: { current: 25 }, defeated: true });
  });

  it('unreadable HP -> 409 and the row is unchanged', async () => {
    const { campaignId, npcId } = await fight();
    const raw = () => db.getDatabase().prepare('SELECT * FROM encounter_combatants WHERE id = ?').get(npcId);
    db.getDatabase().prepare('UPDATE encounter_combatants SET hp_max = NULL, hp_current = NULL WHERE id = ?').run(npcId);
    const before = raw();
    await expect(service.applyNpcDamage(campaignId, npcId, 5)).rejects.toThrow(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING);
    expect(raw()).toEqual(before);
  });

  it('the player row is refused, a foreign or ended row is not found', async () => {
    const { campaignId, npcId } = await fight();
    const player = encounters.getActive(campaignId)!.combatants.find((c) => c.kind === 'player')!;
    await expect(service.applyNpcDamage(campaignId, player.id, 5)).rejects.toThrow(ENCOUNTER_ERRORS.PLAYER_LOCKED);
    const other = await fight();
    await expect(service.applyNpcDamage(other.campaignId, npcId, 5)).rejects.toMatchObject({ statusCode: 404 });
    encounters.end(campaignId);
    await expect(service.applyNpcDamage(campaignId, npcId, 5)).rejects.toMatchObject({ statusCode: 404 });
  });
});
