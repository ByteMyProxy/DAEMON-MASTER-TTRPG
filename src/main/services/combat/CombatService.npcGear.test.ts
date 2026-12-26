// #649 (plan .omc/02_plans/resolved/issue-649.md): NPC weapon quality, jams and armor penalty in attacks. Every stat block is
// invented [EXAMPLE] data; rolls come from a strict `seq` rng (attacker d10 -> defender d10 -> damage dice).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { CombatService } from './CombatService.js';
import type { CombatServiceOptions } from './CombatService.js';
import { EncounterService } from './EncounterService.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { InventoryService } from '../inventory/InventoryService.js';
import { writeJsonAtomic } from '../../utils/json.js';
import { ENCOUNTER_ERRORS, WEAPON_ERRORS } from '../../../shared/combat/combatants.js';
import { writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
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

function encounterOf(campaignId: string): { id: string; player: CombatantView } {
  const view = encounters.start(campaignId, 'V').encounter;
  return { id: view.id, player: view.combatants.find(c => c.kind === 'player')! };
}

function ganger(campaignId: string, input: Record<string, unknown> = {}): CombatantView {
  return encounters.addNpc(campaignId, { name: '[EXAMPLE] Ganger', hp_max: 30, ...input });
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

const QUALITY_TERM = { source: 'quality', label: 'Excellent Quality', value: 1 };
const HANDGUN = { stats: { REF: 6, DEX: 6, BODY: 4 }, skills: { Handgun: 4, 'Melee Weapon': 4, Brawling: 4 } };
const weaponsOf = (campaignId: string, encounterId: string, id: string) => encounters.getCombatant(campaignId, encounterId, id).weapons!;

describe('STATs lowered for an hour (#580, Core PDF p.369)', () => {
  const low = (stat: 'REF' | 'DEX', value: number) => ({ stat, value, source: 'net/p1', label: '[EXAMPLE] Wither' });
  it('count for the attack, the dodge and a later Initiative of an NPC, minimum 1, then the armor', async () => {
    const id = await setup();
    const { id: enc } = encounterOf(id);
    const npc = ganger(id, HANDGUN);
    const target = ganger(id, { name: '[EXAMPLE] Target', stats: { REF: 9, DEX: 8 } });
    expect(target.can_dodge).toBe(true);
    encounters.lowerNpc(id, enc, npc.id, [low('REF', 2)]);
    encounters.lowerNpc(id, enc, target.id, [low('REF', 2), low('DEX', 3)]);
    // REF 6 - 2 + Handgun 4 + 5
    expect((await service.resolveAttack(id, req(enc, npc.id, target.id, { ...atRange(20) }), seq([5]))).attack.rollResult).toBe(13);
    // DEX 6 + 4 + 2 against DEX 8 - 3 + 9
    expect((await service.resolveAttack(id, req(enc, npc.id, target.id, { attackKind: 'melee' }), seq([9, 2]))).defense).toMatchObject({ total: 14 });
    expect(encounters.getCombatant(id, enc, target.id)).toMatchObject({ can_dodge: false, stats: { REF: 9, DEX: 8 } });
    encounters.lowerNpc(id, enc, npc.id, [low('REF', 6)]); // the same source: the higher value, never below 1
    const rolled = encounters.rollInitiative(id, { playerRef: 5, playerTerms: [], playerArmorPenalty: 0 }, seq([5, 5, 5]));
    expect(rolled.combatants.find((c) => c.id === npc.id)!.initiative_roll!.ref).toBe(1);
  });
});

describe('NPC weapon quality (#649)', () => {
  it('an Excellent NPC weapon adds +1: REF 6 + 4 + 5 + 1 = 16; brawling and the other kind get none', async () => {
    const id = await setup();
    const { id: enc } = encounterOf(id);
    const npc = ganger(id, { ...HANDGUN, weapon_quality: { ranged: 'excellent' } });
    const target = ganger(id, { name: '[EXAMPLE] Target', stats: { REF: 5, DEX: 8 } });
    const shot = await service.resolveAttack(id, req(enc, npc.id, target.id, { ...atRange(20) }), seq([5]));
    expect(shot.attack).toMatchObject({ rollResult: 16, applied_modifiers: [QUALITY_TERM] });
    const punch = await service.resolveAttack(id, req(enc, npc.id, target.id, { attackKind: 'brawling', weaponDamage: undefined }), seq([9, 5]));
    expect(punch.attack.applied_modifiers).toEqual([]);
    const blade = await service.resolveAttack(id, req(enc, npc.id, target.id, { attackKind: 'melee' }), seq([9, 5]));
    expect(blade.attack.applied_modifiers).toEqual([]);
  });

  it('an Excellent NPC weapon also counts against the player', async () => {
    const id = await setup();
    const { id: enc, player } = encounterOf(id);
    const npc = ganger(id, { ...HANDGUN, weapon_quality: { ranged: 'excellent' } });
    const r = await service.resolveAttack(id, req(enc, npc.id, player.id, { ...atRange(20) }), seq([5]));
    expect(r.attack).toMatchObject({ rollResult: 16, applied_modifiers: [QUALITY_TERM] });
  });

  it.each(['npc', 'player'] as const)('a Poor weapon jams on a natural 1 against the %s, on a miss and on a hit', async (kind) => {
    const id = await setup();
    const { id: enc, player } = encounterOf(id);
    const npc = ganger(id, { ...HANDGUN, weapon_quality: { ranged: 'poor' } });
    const target = kind === 'player' ? player : ganger(id, { name: '[EXAMPLE] Target', stats: { REF: 5, DEX: 8 } });

    // natural 1, then the subtracted die: 6 + 4 + 1 - 3 = 8 vs 13
    const miss = await service.resolveAttack(id, req(enc, npc.id, target.id), seq([1, 3]));
    expect(miss).toMatchObject({ weapon_jammed: true, attack: { hit: false, weapon_jammed: true } });
    expect(miss).not.toHaveProperty('jammed_inventory_id');
    expect(weaponsOf(id, enc, npc.id).ranged).toEqual({ quality: 'poor', jammed: true });

    const refused = await rejection(service.resolveAttack(id, req(enc, npc.id, target.id), seq([])));
    expect(refused).toMatchObject({ statusCode: 409, message: WEAPON_ERRORS.JAMMED });
    // the other weapon and unarmed attacks still work (defender 9, attacker 5)
    await service.resolveAttack(id, req(enc, npc.id, target.id, { attackKind: 'melee' }), seq([9, 5]));
    await service.resolveAttack(id, req(enc, npc.id, target.id, { attackKind: 'brawling', weaponDamage: undefined }), seq([9, 5]));

    encounters.clearNpcJam(id, npc.id, 'ranged');
    // a natural 1 that still hits: 8 vs DV 5, damage 2 + 3
    const hit = await service.resolveAttack(id, req(enc, npc.id, target.id, { ...atRange(5) }), seq([1, 3, 2, 3]));
    expect(hit).toMatchObject({ weapon_jammed: true, attack: { hit: true } });
    expect(weaponsOf(id, enc, npc.id).ranged.jammed).toBe(true);
  });

  it('a standard weapon never jams, and a Poor ranged weapon does not jam on a brawling natural 1', async () => {
    const id = await setup();
    const { id: enc, player } = encounterOf(id);
    const plain = ganger(id, HANDGUN);
    expect(await service.resolveAttack(id, req(enc, plain.id, player.id), seq([1, 3]))).not.toHaveProperty('weapon_jammed');
    const poor = ganger(id, { ...HANDGUN, weapon_quality: { ranged: 'poor', melee: 'poor' } });
    await service.resolveAttack(id, req(enc, poor.id, player.id, { attackKind: 'brawling', weaponDamage: undefined }), seq([9, 1, 3]));
    expect(weaponsOf(id, enc, poor.id)).toMatchObject({ ranged: { jammed: false }, melee: { jammed: false } });
  });

  it.each(['npc', 'player'] as const)('the jam is re-read inside the %s unit: one stored while the attack waited refuses before any roll', async (kind) => {
    const id = await setup();
    const { id: enc, player } = encounterOf(id);
    const npc = ganger(id, { ...HANDGUN, weapon_quality: { ranged: 'poor' } });
    const target = kind === 'player' ? player : ganger(id, { name: '[EXAMPLE] Target' });
    const racing = makeService({ beforeUnit: () => encounters.markNpcJammed(id, enc, npc.id, 'ranged') });
    expect(await rejection(racing.resolveAttack(id, req(enc, npc.id, target.id), seq([]))))
      .toMatchObject({ statusCode: 409, message: WEAPON_ERRORS.JAMMED });
  });
});

describe('NPC armor penalty (#649)', () => {
  it('lowers the attack STAT: REF 6 - 2 + 4 + 5 = 13, echoed as armor_penalty', async () => {
    const id = await setup();
    const { id: enc, player } = encounterOf(id);
    const npc = ganger(id, { ...HANDGUN, armor_penalty: -2 });
    const r = await service.resolveAttack(id, req(enc, npc.id, player.id, { ...atRange(20) }), seq([5]));
    expect(r.attack).toMatchObject({ rollResult: 13, stat: 4, armor_penalty: -2 });
    const plain = ganger(id, HANDGUN);
    expect((await service.resolveAttack(id, req(enc, plain.id, player.id, { ...atRange(20) }), seq([5]))).attack).not.toHaveProperty('armor_penalty');
  });

  it('REF 9 - 2 cannot dodge; REF 10 - 2 dodges with DEX 7 - 2 + Evasion 3 + 5 = 13', async () => {
    const id = await setup({}, { REF: 8 });
    const { id: enc, player } = encounterOf(id);
    const slow = ganger(id, { stats: { REF: 9, DEX: 7 }, armor_penalty: -2 });
    expect(await rejection(service.resolveAttack(id, req(enc, player.id, slow.id, { dodge: true }), seq([]))))
      .toMatchObject({ statusCode: 409, message: ENCOUNTER_ERRORS.DEFENDER_CANNOT_DODGE });
    const quick = ganger(id, { stats: { REF: 10, DEX: 7 }, skills: { Evasion: 3 }, armor_penalty: -2 });
    const r = await service.resolveAttack(id, req(enc, player.id, quick.id, { dodge: true }), seq([5, 2])); // attacker 8 + 0 + 2 = 10, a miss
    expect(r.defense).toMatchObject({ mode: 'dodge', total: 13, stat: 5, armor_penalty: -2 });
  });

  it('a melee attack is opposed by the lowered DEX', async () => {
    const id = await setup();
    const { id: enc } = encounterOf(id);
    const npc = ganger(id, HANDGUN);
    const target = ganger(id, { name: '[EXAMPLE] Plated', stats: { DEX: 7 }, armor_penalty: -4 });
    const r = await service.resolveAttack(id, req(enc, npc.id, target.id, { attackKind: 'melee' }), seq([9, 2]));
    expect(r.defense).toMatchObject({ mode: 'opposed', total: 12, stat: 3 });
  });

  it('the encounter view reports the player penalty from combat status and no weapons for the player', async () => {
    const id = await setup();
    encounterOf(id);
    const view = await service.getEncounterView(id);
    expect(view!.combatants.find((c) => c.kind === 'player')).toMatchObject({ armor_penalty: 0, weapons: null });
  });
});
