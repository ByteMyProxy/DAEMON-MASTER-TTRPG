// #272 Phase 3 (plan .omc/02_plans/resolved/issue-272.md, worked examples A-K): attacks between encounter combatants.
// Every stat block and catalog row here is invented [EXAMPLE] data (RTG policy); rolls come from a strict `seq` rng in
// the order attacker d10 -> defender d10 -> damage dice -> injury 2d6.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { CombatService } from './CombatService.js';
import type { CombatServiceOptions, HitTarget } from './CombatService.js';
import { EncounterService } from './EncounterService.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService } from '../inventory/InventoryService.js';
import { writeJsonAtomic } from '../../utils/json.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import { ENCOUNTER_ERRORS } from '../../../shared/combat/combatants.js';
import { synInjury, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import { atRange } from './__fixtures__/encounter.js';
import { isValidUUID } from '../../../shared/utils/uuid.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { WorldState } from '../../../shared/types/session.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';
import type { CombatantView } from '../../../shared/types/combat.js';
import type { AttackRequest } from './CombatService.js';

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

function makeService(options: CombatServiceOptions = {}): CombatService {
  return new CombatService(db, campaignManager, gameData, dir, inventory, encounters, options);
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
  service = makeService();
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const wsPath = (campaignId: string) => {
  if (!isValidUUID(campaignId)) throw new Error('campaign id must be a UUID');
  return path.join(dir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- campaignId checked by isValidUUID on the line above
};
const readWs = (campaignId: string): string => fs.readFileSync(wsPath(campaignId), 'utf-8');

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

const skill = (name: string, level: unknown) => ({ name, level, stat: 'REF' }) as { name: string; level: number; stat: string };

function encounterOf(campaignId: string): { id: string; player: CombatantView } {
  const view = encounters.start(campaignId, 'V').encounter;
  return { id: view.id, player: view.combatants.find(c => c.kind === 'player')! };
}

function ganger(campaignId: string, input: Record<string, unknown> = {}): CombatantView {
  return encounters.addNpc(campaignId, { name: '[EXAMPLE] Ganger', hp_max: 30, ...input });
}

function npcRow(id: string) {
  return db.getDatabase().prepare('SELECT hp_current, armor, critical_injuries, death_save_penalty, defeated FROM encounter_combatants WHERE id = ?')
    .get(id) as { hp_current: number; armor: string; critical_injuries: string; death_save_penalty: number; defeated: number };
}

function req(encounterId: string, attackerId: string, targetId: string, extra: Partial<AttackRequest> = {}): AttackRequest {
  return {
    encounterId, attackerId, targetId, weaponDamage: '2d6', weaponSkill: 'Handgun', ...atRange(13),
    location: 'body', attackKind: 'ranged', dodge: false, ...extra,
  };
}

async function rejection(p: Promise<unknown>): Promise<Error> {
  return p.then(() => { throw new Error('expected a rejection'); }, (e: Error) => e);
}

describe('CombatService attack modifiers (#468)', () => {
  const MANUAL = { source: 'manual' as const, label: '[EXAMPLE] Bad footing', value: -1 };

  it('C: an aimed attack plus a request term: Aimed Shot first, then the request term, both in the pool', async () => {
    const id = await setup({ skills: [skill('Handgun', 6)] }, { REF: 8 });
    const { id: enc, player } = encounterOf(id);
    const npc = ganger(id, { armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } } });

    // 8 + 6 + 9 - 8 - 1 = 14 > 13; 3d6 = 4 + 3 + 2
    const r = await service.resolveAttack(id, req(enc, player.id, npc.id, { weaponDamage: '3d6', location: 'head', modifiers: [MANUAL] }), seq([9, 4, 3, 2]));
    expect(r.attack).toMatchObject({ hit: true, rollResult: 14, modifier: -9 });
    expect(r.attack.applied_modifiers).toEqual([{ source: 'aimed', label: 'Aimed Shot', value: -8 }, MANUAL]);
  });

  it('D: request terms apply to the attacker only; the defender pool is unchanged', async () => {
    const run = async (modifiers?: AttackRequest['modifiers']) => {
      const id = await setup({ skills: [skill('Evasion', 3)] });
      const { id: enc, player } = encounterOf(id);
      const npc = ganger(id, { stats: { DEX: 7 }, skills: { 'Melee Weapon': 4 } });
      return service.resolveAttack(id, req(enc, npc.id, player.id, { attackKind: 'melee', modifiers }), seq([2, 5, 5, 3]));
    };
    const plain = await run();
    const withTerm = await run([{ source: 'manual', label: '[EXAMPLE] Smoke', value: -2 }]);
    expect(withTerm.defense).toEqual(plain.defense);
    expect(withTerm.defense).toMatchObject({ mode: 'opposed', total: 11, applied_modifiers: [] });
    expect(withTerm.attack.rollResult).toBe(plain.attack.rollResult - 2);
    expect(withTerm.attack.modifier).toBe(-2);
  });
});

describe('CombatService encounter attacks (#272)', () => {
  it('A: ranged DV, player -> NPC: the NPC is damaged, the player is not', async () => {
    const id = await setup({ skills: [skill('Handgun', 5)] });
    const { id: enc, player } = encounterOf(id);
    const npc = ganger(id, { armor: { head: { current: 0, max: 0 }, body: { current: 7, max: 7 } } });
    const before = readWs(id);

    // 7 + 5 + 4 = 16 > DV 13; 2d6 = 5 + 4 = 9, 2 through SP 7
    const r = await service.resolveAttack(id, req(enc, player.id, npc.id), seq([4, 5, 4]));
    expect(r.attack).toMatchObject({ hit: true, rollResult: 16, dv: 13, stat: 7, skill: 5 });
    expect(r.defense).toEqual({ mode: 'dv', dv: 13 });
    expect(r).toMatchObject({ attacker_id: player.id, target_id: npc.id, target_kind: 'npc', hp_before: 30, hp_after: 28 });
    expect(r.damage).toMatchObject({ raw_damage: 9, armor_sp: 7, penetrating_damage: 2, sp_after_ablation: 6, armor_source: null });
    expect(r.damage!.ablated).toEqual([{ inventory_id: null, name: 'Armor', sp_before: 7, sp_after: 6 }]);
    const row = npcRow(npc.id);
    expect(row.hp_current).toBe(28);
    expect(JSON.parse(row.armor)).toEqual({ head: { current: 0, max: 0 }, body: { current: 6, max: 7 } });
    expect(readWs(id)).toBe(before);
  });

  it('B: a dodge tie goes to the defender; REF 7 cannot dodge', async () => {
    const id = await setup({ skills: [skill('Handgun', 5)] });
    const { id: enc, player } = encounterOf(id);
    const npc = ganger(id, { stats: { REF: 8, DEX: 6 }, skills: { Evasion: 4 } });
    const before = npcRow(npc.id);

    // 7 + 5 + 4 = 16 vs 6 + 4 + 6 = 16: miss, no damage die drawn
    const r = await service.resolveAttack(id, req(enc, player.id, npc.id, { dodge: true }), seq([6, 4]));
    expect(r.attack).toMatchObject({ hit: false, rollResult: 16, dv: 16 });
    expect(r.defense).toMatchObject({ mode: 'dodge', total: 16, d10Roll: 6, stat: 6, skill: 4 });
    expect(r.damage).toBeUndefined();
    expect(npcRow(npc.id)).toEqual(before);

    encounters.patch(id, npc.id, { stats: { REF: 7, DEX: 6 } });
    const err = await rejection(service.resolveAttack(id, req(enc, player.id, npc.id, { dodge: true }), seq([6, 4])));
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.message).toBe(ENCOUNTER_ERRORS.DEFENDER_CANNOT_DODGE);
  });

  it('C: melee opposed, NPC -> player (legacy armor): melee halves SP, the player takes the hit', async () => {
    const id = await setup({ skills: [skill('Evasion', 3)] });
    const { id: enc, player } = encounterOf(id);
    const npc = ganger(id, { stats: { DEX: 7 }, skills: { 'Melee Weapon': 4 } });

    // 7 + 4 + 5 = 16 vs 6 + 3 + 2 = 11 hit; 2d6 = 5 + 3 = 8 - ceil(11/2) = 2
    const r = await service.resolveAttack(id, req(enc, npc.id, player.id, { attackKind: 'melee', distance: undefined, weaponType: undefined, weaponSkill: undefined }), seq([2, 5, 5, 3]));
    expect(r.attack).toMatchObject({ hit: true, rollResult: 16, dv: 11, stat: 7, skill: 4 });
    expect(r.defense).toMatchObject({ mode: 'opposed', total: 11, stat: 6, skill: 3 });
    expect(r).toMatchObject({ target_kind: 'player', hp_before: 40, hp_after: 38 });
    expect(r.damage).toMatchObject({ armor_sp: 11, effective_sp: 6, penetrating_damage: 2, sp_after_ablation: 10 });
    const ws = JSON.parse(readWs(id)) as WorldState;
    expect(ws.character!.hp!.current).toBe(38);
    expect(ws.character!.armor!.body_sp).toEqual({ current: 10, max: 11 });
  });

  it('C1: #472 an NPC hit that gets through clears a stabilized player (stabilization_lost)', async () => {
    const id = await setup({ skills: [skill('Evasion', 3)], stabilized: true, hp: { current: 10, max: 40 } });
    const { id: enc, player } = encounterOf(id);
    const npc = ganger(id, { stats: { DEX: 7 }, skills: { 'Melee Weapon': 4 } });

    // Same rolls as C: 2 through the halved SP
    const r = await service.resolveAttack(id, req(enc, npc.id, player.id, { attackKind: 'melee', distance: undefined, weaponType: undefined, weaponSkill: undefined }), seq([2, 5, 5, 3]));
    expect(r).toMatchObject({ hp_before: 10, hp_after: 8, stabilization_lost: true });
    const ws = JSON.parse(readWs(id)) as WorldState;
    expect(ws.character!.stabilized).toBeUndefined();
  });

  it('C2: inventory mode: Evasion comes from characters.data, the inventory armor ablates', async () => {
    const id = await setup({ skills: [skill('Evasion', 9)] });
    const characterId = uuidv4();
    const now = new Date().toISOString();
    db.getDatabase().prepare(
      'INSERT INTO characters (id, name, role, data, origin, campaign_id, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)',
    ).run(characterId, 'V', 'Solo', JSON.stringify({ name: 'V', role: 'Solo', skills: [skill('Evasion', 3)] }), id, now, now);
    const vestId = uuidv4();
    db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data,
      quantity, purchase_price, acquired_at, equipped, slot) VALUES (?, ?, ?, ?, 'armor', ?, 1, 50, ?, 1, 'body')`)
      .run(vestId, characterId, `armor:${VEST.name.toLowerCase()}`, VEST.name, JSON.stringify({ ...VEST }), now);
    const { id: enc, player } = encounterOf(id);
    const npc = ganger(id, { stats: { DEX: 7 }, skills: { 'Melee Weapon': 4 } });

    const r = await service.resolveAttack(id, req(enc, npc.id, player.id, { attackKind: 'melee' }), seq([2, 5, 5, 3]));
    expect(r.defense).toMatchObject({ mode: 'opposed', total: 11, skill: 3 });
    expect(r).toMatchObject({ hp_after: 38 });
    expect(r.damage).toMatchObject({ armor_source: VEST.name, sp_after_ablation: 10 });
    const data = db.getDatabase().prepare('SELECT item_data FROM character_inventory WHERE id = ?').get(vestId) as { item_data: string };
    expect(JSON.parse(data.item_data).current_sp).toBe(10);
  });

  it('D: aimed head with a Cracked Skull on the NPC row: x3', async () => {
    const id = await setup({ skills: [skill('Handgun', 6)] }, { REF: 8 });
    const { id: enc, player } = encounterOf(id);
    const npc = ganger(id, { armor: { head: { current: 4, max: 4 }, body: { current: 0, max: 0 } } });
    db.getDatabase().prepare('UPDATE encounter_combatants SET critical_injuries = ? WHERE id = ?')
      .run(JSON.stringify([{ name: 'Cracked Skull', effect: 'Aimed Shots to your head multiply the damage of this example by 3 instead of 2.', body_part: 'head', treated: false }]), npc.id);

    // 8 + 6 + 9 - 8 = 15 > 13; 3d6 = 9 - SP 4 = 5, x3 = 15
    const r = await service.resolveAttack(id, req(enc, player.id, npc.id, { weaponDamage: '3d6', location: 'head' }), seq([9, 4, 3, 2]));
    expect(r.attack).toMatchObject({ hit: true, rollResult: 15, modifier: -8 });
    expect(r.attack.applied_modifiers).toEqual([{ source: 'aimed', label: 'Aimed Shot', value: -8 }]);
    expect(r.damage).toMatchObject({ multiplier: 3, penetrating_damage: 15, sp_after_ablation: 3 });
    const row = npcRow(npc.id);
    expect(row.hp_current).toBe(15);
    expect(JSON.parse(row.armor).head).toEqual({ current: 3, max: 4 });
  });

  it('E: double sixes on a Mortally Wounded NPC give two different injuries and one step of the penalty (#530)', async () => {
    const id = await setup({ skills: [skill('Handgun', 5)] });
    const { id: enc, player } = encounterOf(id);
    const npc = ganger(id, { hp_current: 0 });
    const r = await service.resolveAttack(id, req(enc, player.id, npc.id), seq([4, 6, 6, 2, 3, 2, 3, 3, 3])); // 5, then 5 again and 6
    const both = [synInjury('body', 5).name, synInjury('body', 6).name];
    expect(r.critical_injuries!.map((i) => i.name)).toEqual(both);
    const row = npcRow(npc.id);
    expect([row.death_save_penalty, JSON.parse(row.critical_injuries).map((i: { name: string }) => i.name)]).toEqual([1, both]);
  });

  it('E: a Mortally Wounded NPC that is damaged gets an injury and +1 penalty, and is not defeated', async () => {
    const id = await setup({ skills: [skill('Handgun', 5)] });
    const { id: enc, player } = encounterOf(id);
    const npc = ganger(id, { hp_current: 0 });

    // 16 > 13; 2d6 = 9 through SP 0; injury 2d6 = 2 + 3 = 5
    const r = await service.resolveAttack(id, req(enc, player.id, npc.id), seq([4, 5, 4, 2, 3]));
    expect(r.critical_injuries![0].name).toBe(synInjury('body', 5).name);
    expect(r.hp_after).toBe(0);
    const row = npcRow(npc.id);
    expect(row.death_save_penalty).toBe(1);
    expect(JSON.parse(row.critical_injuries).map((i: { name: string }) => i.name)).toEqual([synInjury('body', 5).name]);
    expect(row.defeated).toBe(0);
  });

  it('F: a missing STAT a roll needs answers 409, never a default', async () => {
    const id = await setup({ skills: [skill('Handgun', 5)] });
    const { id: enc, player } = encounterOf(id);
    const noRef = ganger(id, { stats: { DEX: 6 } });
    const noDex = ganger(id, { name: '[EXAMPLE] Other', stats: { REF: 6 } });

    const a = await rejection(service.resolveAttack(id, req(enc, noRef.id, player.id), seq([5])));
    expect(a).toBeInstanceOf(ConflictError);
    expect(a.message).toBe(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING);

    const b = await rejection(service.resolveAttack(id, req(enc, player.id, noDex.id, { attackKind: 'melee' }), seq([5, 5])));
    expect(b.message).toBe(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING);

    const id2 = await setup({ skills: [], stats: { REF: 7 } as CyberpunkCharacter['stats'] });
    const e2 = encounterOf(id2);
    const attacker = ganger(id2, { stats: { DEX: 7 } });
    const before = readWs(id2);
    const c = await rejection(service.resolveAttack(id2, req(e2.id, attacker.id, e2.player.id, { attackKind: 'melee' }), seq([5, 5])));
    expect(c.message).toBe(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING);
    expect(readWs(id2)).toBe(before);
  });

  it('G: a world-state validation throw on the player path ablates nothing', async () => {
    const id = await setup();
    const characterId = uuidv4();
    const now = new Date().toISOString();
    db.getDatabase().prepare(
      'INSERT INTO characters (id, name, role, data, origin, campaign_id, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)',
    ).run(characterId, 'V', 'Solo', JSON.stringify({ name: 'V', role: 'Solo' }), id, now, now);
    const vestId = uuidv4();
    db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data,
      quantity, purchase_price, acquired_at, equipped, slot) VALUES (?, ?, ?, ?, 'armor', ?, 1, 50, ?, 1, 'body')`)
      .run(vestId, characterId, `armor:${VEST.name.toLowerCase()}`, VEST.name, JSON.stringify({ ...VEST }), now);
    // An extra reputation key fails the world-state schema at validateAndWrite
    const ws = JSON.parse(readWs(id)) as WorldState;
    (ws.reputation as unknown as Record<string, unknown>).junk = 1;
    await writeJsonAtomic(wsPath(id), ws, dir);
    const before = readWs(id);
    const { id: enc, player } = encounterOf(id);
    const npc = ganger(id, { stats: { REF: 8 }, skills: { Handgun: 5 } });

    const err = await rejection(service.resolveAttack(id, req(enc, npc.id, player.id, { weaponDamage: '3d6' }), seq([5, 5, 5, 5])));
    expect(err).toBeInstanceOf(ValidationError);
    const data = db.getDatabase().prepare('SELECT item_data FROM character_inventory WHERE id = ?').get(vestId) as { item_data: string };
    expect(JSON.parse(data.item_data).current_sp).toBeUndefined();
    expect(readWs(id)).toBe(before);
  });

  describe('H: state changed right before the atomic unit', () => {
    it('NPC target flipped to defeated -> 409, row unchanged', async () => {
      const id = await setup({ skills: [skill('Handgun', 5)] });
      const { id: enc, player } = encounterOf(id);
      const npc = ganger(id);
      const before = npcRow(npc.id);
      const svc = makeService({ beforeUnit: () => { encounters.patch(id, npc.id, { defeated: true }); } });
      const err = await rejection(svc.resolveAttack(id, req(enc, player.id, npc.id), seq([4, 5, 4])));
      expect(err).toBeInstanceOf(ConflictError);
      expect(err.message).toBe(ENCOUNTER_ERRORS.COMBATANT_DEFEATED);
      // The hook's own write was a savepoint of the rolled-back transaction
      expect(npcRow(npc.id)).toEqual(before);
    });

    it('NPC target, encounter ended -> 404 Encounter, row unchanged', async () => {
      const id = await setup({ skills: [skill('Handgun', 5)] });
      const { id: enc, player } = encounterOf(id);
      const npc = ganger(id);
      const before = npcRow(npc.id);
      const svc = makeService({ beforeUnit: () => { encounters.end(id); } });
      const err = await rejection(svc.resolveAttack(id, req(enc, player.id, npc.id), seq([4, 5, 4])));
      expect(err).toBeInstanceOf(NotFoundError);
      expect(err.message).toBe('Encounter not found');
      expect(npcRow(npc.id)).toEqual(before);
    });

    it('player target flipped to defeated -> 409, world-state unchanged', async () => {
      const id = await setup();
      const { id: enc, player } = encounterOf(id);
      const npc = ganger(id, { stats: { REF: 8 }, skills: { Handgun: 5 } });
      const before = readWs(id);
      const svc = makeService({ beforeUnit: () => { encounters.patch(id, player.id, { defeated: true }); } });
      const err = await rejection(svc.resolveAttack(id, req(enc, npc.id, player.id), seq([5, 5, 5])));
      expect(err.message).toBe(ENCOUNTER_ERRORS.COMBATANT_DEFEATED);
      expect(readWs(id)).toBe(before);
    });

    it('player target, encounter ended -> 404 Encounter, world-state unchanged', async () => {
      const id = await setup();
      const { id: enc, player } = encounterOf(id);
      const npc = ganger(id, { stats: { REF: 8 }, skills: { Handgun: 5 } });
      const before = readWs(id);
      const svc = makeService({ beforeUnit: () => { encounters.end(id); } });
      const err = await rejection(svc.resolveAttack(id, req(enc, npc.id, player.id), seq([5, 5, 5])));
      expect(err.message).toBe('Encounter not found');
      expect(readWs(id)).toBe(before);
    });

    it('an NPC attacker STAT/skill come from the row re-read inside the unit', async () => {
      const id = await setup();
      const { id: enc, player } = encounterOf(id);
      const npc = ganger(id, { stats: { REF: 8 }, skills: { Handgun: 5 } });
      const svc = makeService({ beforeUnit: () => { encounters.patch(id, npc.id, { stats: { REF: 3 }, skills: { Handgun: 1 } }); } });
      const r = await svc.resolveAttack(id, req(enc, npc.id, player.id), seq([5]));
      expect(r.attack).toMatchObject({ stat: 3, skill: 1, rollResult: 9, hit: false });
    });
  });

  it('I: no world-state character -> 400 No character in campaign (player as attacker or target)', async () => {
    const campaign = await campaignManager.create({ name: '[EXAMPLE] Empty', tone: 'gritty' });
    const { id: enc, player } = encounterOf(campaign.id);
    const npc = ganger(campaign.id, { stats: { REF: 8, DEX: 6 } });
    for (const [a, t] of [[player.id, npc.id], [npc.id, player.id]]) {
      const err = await rejection(service.resolveAttack(campaign.id, req(enc, a, t), seq([5, 5, 5])));
      expect(err).toBeInstanceOf(ValidationError);
      expect(err.message).toBe('No character in campaign');
    }
  });

  describe('J: applyHit seam', () => {
    const target = (): HitTarget => ({
      hp: { current: 40, max: 40 },
      sources: [{ kind: 'npc', inventoryId: null, name: 'Armor', covers: ['body'], current: 4, max: 4 }],
      injuries: [],
      deathSavePenalty: 0,
    });

    it('{ amount } never crits; { rolls } with two 6s crits', () => {
      const a = service.applyHit(target(), { kind: 'attack', damage: { amount: 10 }, location: 'body', attackKind: 'ranged' }, seq([]));
      expect(a).toMatchObject({ hpAfter: 34, injuries: [], ablate: true });
      expect(a.damage).toMatchObject({ raw_damage: 10, bonus_damage: 0, sp_after_ablation: 3 });

      const b = service.applyHit(target(), { kind: 'attack', damage: { rolls: [6, 6, 1], sides: 6 }, location: 'body', attackKind: 'ranged' }, seq([2, 3]));
      expect(b.damage.bonus_damage).toBe(5);
      expect(b.injuries[0].name).toBe(synInjury('body', 5).name);
      expect(b.hpAfter).toBe(40 - 9 - 5);
    });

    it('a direct hit ignores SP and leaves it unchanged', () => {
      const t = target();
      const r = service.applyHit(t, { kind: 'direct', damage: { amount: 10 } }, seq([]));
      expect(r).toMatchObject({ hpAfter: 30, ablate: false });
      // #472: a non-attack hit reads no armor (SP 0 in the breakdown); the target's source keeps SP 4
      expect(r.damage).toMatchObject({ effective_sp: 0, armor_sp: 0, sp_after_ablation: 0 });
      expect(t.sources[0].current).toBe(4);
    });

    it.each([-5, NaN, 2.5, 1001])('amount %s -> Invalid damage amount, target unchanged', (amount) => {
      const t = target();
      const snapshot = JSON.stringify(t);
      expect(() => service.applyHit(t, { kind: 'attack', damage: { amount }, location: 'body', attackKind: 'ranged' }, seq([])))
        .toThrow(new ValidationError('Invalid damage amount'));
      expect(JSON.stringify(t)).toBe(snapshot);
    });

    it.each([
      { rolls: [7], sides: 6 }, { rolls: [], sides: 6 }, { rolls: [1], sides: 13 }, { rolls: [1], sides: 1 },
      { rolls: Array(21).fill(1), sides: 6 }, { rolls: [0], sides: 6 }, { rolls: [1.5], sides: 6 },
    ])('dice %j -> Invalid damage dice', (damage) => {
      expect(() => service.applyHit(target(), { kind: 'attack', damage, location: 'body', attackKind: 'ranged' }, seq([])))
        .toThrow(new ValidationError('Invalid damage dice'));
    });
  });

  describe('K: player skill values', () => {
    it.each([['9'], [99]])('world-state Handgun %j reads as level 0', async (level) => {
      const id = await setup({ skills: [skill('Handgun', level)] });
      const { id: enc, player } = encounterOf(id);
      const npc = ganger(id);
      const r = await service.resolveAttack(id, req(enc, player.id, npc.id), seq([4]));
      expect(r.attack).toMatchObject({ stat: 7, skill: 0, rollResult: 11, hit: false });
    });

    it('characters.data.skills that is not an array means no skills (world-state not used)', async () => {
      const id = await setup({ skills: [skill('Handgun', 5)] });
      const now = new Date().toISOString();
      const characterId = uuidv4();
      db.getDatabase().prepare(
        'INSERT INTO characters (id, name, role, data, origin, campaign_id, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)',
      ).run(characterId, 'V', 'Solo', JSON.stringify({ name: 'V', role: 'Solo', skills: { Handgun: 5 } }), id, now, now);
      // #470: a linked player's ranged attack names an equipped inventory weapon (invented row, no catalog entry)
      const weaponId = uuidv4();
      db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data,
        quantity, purchase_price, acquired_at, equipped) VALUES (?, ?, 'weapons:[example] pistol', '[EXAMPLE] Pistol', 'weapon', ?, 1, NULL, ?, 1)`)
        .run(weaponId, characterId, JSON.stringify({ name: '[EXAMPLE] Pistol', type: 'ranged', damage: '2d6', skill: 'Handgun' }), now);
      const { id: enc, player } = encounterOf(id);
      const npc = ganger(id);
      const r = await service.resolveAttack(id, req(enc, player.id, npc.id, { weaponInventoryId: weaponId }), seq([4]));
      expect(r.attack).toMatchObject({ skill: 0 });
    });
  });
});
