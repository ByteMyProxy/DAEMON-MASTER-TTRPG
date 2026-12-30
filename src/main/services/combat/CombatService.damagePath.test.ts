// #472 (plan .omc/02_plans/resolved/issue-472.md, Phases 1-2): one hit function (`applyHit` kinds attack/direct/brain)
// and one player writer (`applyHitToPlayer`) behind `applyDamage`. Every row and number here is invented [EXAMPLE]
// data (RTG policy); rolls come from a strict `seq` rng.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { CombatService } from './CombatService.js';
import type { HitInput, HitTarget } from './CombatService.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { writeJsonAtomic } from '../../utils/json.js';
import { ValidationError } from '../../../shared/errors.js';
import { SYN_INJURIES_BODY, synInjury, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import { isValidUUID } from '../../../shared/utils/uuid.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { WorldState } from '../../../shared/types/session.js';
import type { ActiveCriticalInjury, CyberpunkCharacter } from '../../../shared/types/character.js';

const VEST = {
  name: '[EXAMPLE] Vest', sp: 11, penalty: 0, covers: ['body'], cost: 50, availability: 'premium',
  description: '[EXAMPLE] invented armor.',
};

let dir: string;
let db: DatabaseService;
let campaignManager: CampaignManager;
let service: CombatService;

function seq(values: number[]): RngFn {
  let i = 0;
  return () => {
    if (i >= values.length) throw new Error(`rng exhausted after ${values.length} rolls`);
    return values[i++];
  };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'combat-damage-path-'));
  const expansionsDir = path.join(dir, 'expansions');
  writeSyntheticCore(expansionsDir, { armor: [VEST] });
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaignManager = new CampaignManager(db, dir);
  const gameData = new GameDataService(undefined, { expansionsDir });
  gameData.init();
  service = new CombatService(db, campaignManager, gameData, dir);
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const wsPath = (campaignId: string) => {
  if (!isValidUUID(campaignId)) throw new Error('campaign id must be a UUID');
  return path.join(dir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- campaignId checked by isValidUUID on the line above
};
const character = (campaignId: string): CyberpunkCharacter =>
  (JSON.parse(fs.readFileSync(wsPath(campaignId), 'utf-8')) as WorldState).character!;

/** HP 40/40, legacy armor head 0 / body 11 unless overridden. */
async function setup(overrides: Partial<CyberpunkCharacter> = {}): Promise<string> {
  const campaign = await campaignManager.create({ name: '[EXAMPLE] Damage', tone: 'gritty' });
  const state: WorldState = {
    character: {
      name: 'V',
      role: 'Solo',
      stats: { INT: 5, REF: 7, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
      hp: { current: 40, max: 40 },
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 11, max: 11 } },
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

/** Links an inventory character wearing the [EXAMPLE] Vest (inventory armor mode). */
function linkVest(campaignId: string): { characterId: string; vestId: string } {
  const characterId = uuidv4();
  const vestId = uuidv4();
  const now = new Date().toISOString();
  db.getDatabase().prepare(
    'INSERT INTO characters (id, name, role, data, origin, campaign_id, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)',
  ).run(characterId, 'V', 'Solo', JSON.stringify({ name: 'V', role: 'Solo' }), campaignId, now, now);
  db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data,
    quantity, purchase_price, acquired_at, equipped, slot) VALUES (?, ?, ?, ?, 'armor', ?, 1, 50, ?, 1, 'body')`)
    .run(vestId, characterId, `armor:${VEST.name.toLowerCase()}`, VEST.name, JSON.stringify({ ...VEST }), now);
  return { characterId, vestId };
}

const vestSp = (vestId: string): number | undefined => {
  const row = db.getDatabase().prepare('SELECT item_data FROM character_inventory WHERE id = ?').get(vestId) as { item_data: string };
  return (JSON.parse(row.item_data) as { current_sp?: number }).current_sp;
};

const held = (name: string): ActiveCriticalInjury => ({ name, effect: 'e', body_part: 'body', treated: false });

describe('applyHit kinds (#472 Phase 1)', () => {
  const target = (over: Partial<HitTarget> = {}): HitTarget => ({
    hp: { current: 40, max: 40 },
    sources: [{ kind: 'legacy', inventoryId: null, name: 'Armor', covers: ['body'], current: 11, max: 11 }],
    injuries: [],
    deathSavePenalty: 0,
    ...over,
  });

  it('direct: no SP, no ablation, multiplier 1, no location; amount 0 is not damaged', () => {
    const r = service.applyHit(target(), { kind: 'direct', damage: { amount: 15 } }, seq([]));
    expect(r).toMatchObject({ hpAfter: 25, ablate: false, damaged: true, mortal: false });
    expect(r.injuries).toEqual([]);
    expect(r.damage).toMatchObject({ kind: 'direct', effective_sp: 0, multiplier: 1, penetrating_damage: 15 });
    expect(r.damage.location).toBeUndefined();
    expect(r.damage.attack_kind).toBeUndefined();
    expect(service.applyHit(target(), { kind: 'direct', damage: { amount: 0 } }, seq([])).damaged).toBe(false);
  });

  it('brain: dice -> Invalid damage dice; amount 1001 -> Invalid damage amount', () => {
    const dice = { kind: 'brain', damage: { rolls: [3, 4], sides: 6 } } as unknown as HitInput;
    expect(() => service.applyHit(target(), dice, seq([]))).toThrow(new ValidationError('Invalid damage dice'));
    expect(() => service.applyHit(target(), { kind: 'brain', damage: { amount: 1001 } }, seq([])))
      .toThrow(new ValidationError('Invalid damage amount'));
  });

  it('brain at HP 0: HP 0, no injury, penalty unchanged, damaged', () => {
    const r = service.applyHit(target({ hp: { current: 0, max: 40 }, deathSavePenalty: 2 }), { kind: 'brain', damage: { amount: 6 } }, seq([]));
    expect(r).toMatchObject({ hpAfter: 0, deathSavePenaltyAfter: 2, mortal: false, damaged: true });
    expect(r.injuries).toEqual([]);
    expect(r.damage.kind).toBe('brain');
  });

  it('attack at HP 0, 9 through SP 0: Mortally Wounded injury (body roll 7), bonus 5, HP 0, penalty +1', () => {
    const t = target({ hp: { current: 0, max: 40 }, sources: [] });
    const r = service.applyHit(t, { kind: 'attack', damage: { amount: 9 }, location: 'body', attackKind: 'ranged' }, seq([3, 4]));
    expect(r.injuries[0].name).toBe(synInjury('body', 7).name);
    expect(r).toMatchObject({ hpAfter: 0, mortal: true, deathSavePenaltyAfter: 1, damaged: true });
    expect(r.damage.bonus_damage).toBe(5);
  });

  it('attack at HP 0 with every body injury held: no injury, bonus 0, penalty +1 (A8)', () => {
    const t = target({ hp: { current: 0, max: 40 }, sources: [], injuries: SYN_INJURIES_BODY.map((i) => held(i.name)) });
    const r = service.applyHit(t, { kind: 'attack', damage: { amount: 9 }, location: 'body', attackKind: 'ranged' }, seq([]));
    expect(r).toMatchObject({ mortal: true, deathSavePenaltyAfter: 1, hpAfter: 0 });
    expect(r.injuries).toEqual([]);
    expect(r.damage.bonus_damage).toBe(0);
  });

  it('attack dice [6,6] vs SP 15: 0 through, crit -> damaged, HP -5', () => {
    const t = target({ sources: [{ kind: 'legacy', inventoryId: null, name: 'Armor', covers: ['body'], current: 15, max: 15 }] });
    const r = service.applyHit(t, { kind: 'attack', damage: { rolls: [6, 6], sides: 6 }, location: 'body', attackKind: 'ranged' }, seq([4, 4]));
    expect(r).toMatchObject({ hpAfter: 35, damaged: true, ablate: false });
    expect(r.damage).toMatchObject({ penetrating_damage: 0, bonus_damage: 5, kind: 'attack', location: 'body' });
  });
});

describe('applyDamage through applyHitToPlayer (#472 Phase 2)', () => {
  it('inventory mode: a body hit ablates the worn vest; status shows SP 10', async () => {
    const id = await setup();
    const { vestId } = linkVest(id);
    const r = await service.applyDamage(id, 15, 'body');
    expect(r).toMatchObject({ hp_before: 40, hp_after: 36 });
    expect(r.damage).toMatchObject({ penetrating_damage: 4, armor_source: VEST.name, sp_after_ablation: 10 });
    expect(r.damage!.ablated).toEqual([expect.objectContaining({ inventory_id: vestId, sp_before: 11, sp_after: 10 })]);
    expect(vestSp(vestId)).toBe(10);
    const status = await service.getStatus(id);
    expect(status.armor.body_sp.current).toBe(10);
    expect(character(id).hp!.current).toBe(36);
  });

  it('legacy mode: a body hit through SP ablates world-state body SP', async () => {
    const id = await setup();
    const r = await service.applyDamage(id, 15, 'body');
    expect(r.hp_after).toBe(36);
    expect(character(id).armor!.body_sp).toEqual({ current: 10, max: 11 });
  });

  it('head is x2 after SP, x3 with an active Cracked Skull; melee halves body SP', async () => {
    let id = await setup();
    let r = await service.applyDamage(id, 6, 'head');
    expect(r).toMatchObject({ hp_after: 28 });
    expect(r.damage!.multiplier).toBe(2);

    id = await setup({ critical_injuries: [{ name: 'Cracked Skull', effect: 'Aimed Shots to your head multiply the damage of this example by 3 instead of 2.', body_part: 'head', treated: false }] });
    r = await service.applyDamage(id, 6, 'head');
    expect(r).toMatchObject({ hp_after: 22 });
    expect(r.damage!.multiplier).toBe(3);

    id = await setup();
    r = await service.applyDamage(id, 10, 'body', { attackKind: 'melee' });
    expect(r.hp_after).toBe(36);
    expect(r.damage).toMatchObject({ effective_sp: 6, attack_kind: 'melee' });
  });

  it('direct (no location): HP 30, SP 11 kept, no location in the breakdown', async () => {
    const id = await setup();
    const { vestId } = linkVest(id);
    const r = await service.applyDamage(id, 10);
    expect(r.hp_after).toBe(30);
    expect(r.damage!.location).toBeUndefined();
    expect(r.damage!.kind).toBe('direct');
    expect(vestSp(vestId)).toBeUndefined();
    expect(character(id).armor!.body_sp.current).toBe(11);
  });

  it('Mortally Wounded from /damage: the injury and penalty are saved; without a location nothing is added', async () => {
    const id = await setup({ hp: { current: 0, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } } });
    const r = await service.applyDamage(id, 9, 'body', {}, seq([3, 4]));
    expect(r.damage!.bonus_damage).toBe(5);
    expect(r.hp_after).toBe(0);
    expect(r.critical_injuries![0].name).toBe(synInjury('body', 7).name);
    let c = character(id);
    expect(c.critical_injuries!.map((i) => i.name)).toEqual([synInjury('body', 7).name]);
    expect(c.death_save_penalty).toBe(1);
    expect(c.hp!.current).toBe(0);

    await service.applyDamage(id, 9, undefined, {}, seq([]));
    c = character(id);
    expect(c.critical_injuries).toHaveLength(1);
    expect(c.death_save_penalty).toBe(1);
  });

  it('stabilized: cleared by damage that gets through (also direct, also at HP 0), kept when SP stops it', async () => {
    let id = await setup({ stabilized: true, hp: { current: 10, max: 40 } });
    let r = await service.applyDamage(id, 5, 'body');
    expect(r.stabilization_lost).toBeUndefined();
    expect(character(id).stabilized).toBe(true);
    r = await service.applyDamage(id, 15, 'body');
    expect(r.stabilization_lost).toBe(true);
    expect(character(id).stabilized).toBeUndefined();

    id = await setup({ stabilized: true, hp: { current: 10, max: 40 } });
    r = await service.applyDamage(id, 1);
    expect(r.stabilization_lost).toBe(true);
    expect(character(id).stabilized).toBeUndefined();

    id = await setup({ stabilized: true, hp: { current: 0, max: 40 } });
    r = await service.applyDamage(id, 3);
    expect(r.stabilization_lost).toBe(true);
    expect(character(id).stabilized).toBeUndefined();
  });

  it('no world-state character -> 400 No character in campaign', async () => {
    const campaign = await campaignManager.create({ name: '[EXAMPLE] Empty', tone: 'gritty' });
    await expect(service.applyDamage(campaign.id, 5)).rejects.toThrow(new ValidationError('No character in campaign'));
  });
});

describe('applyHitToPlayer finalize (#472 S7)', () => {
  it('ablates inventory armor only in finalize, once', async () => {
    const id = await setup();
    const { vestId } = linkVest(id);
    const state = JSON.parse(fs.readFileSync(wsPath(id), 'utf-8')) as WorldState;
    const applied = service.applyHitToPlayer(id, state, { kind: 'attack', damage: { amount: 15 }, location: 'body', attackKind: 'ranged' });
    expect(state.character!.hp!.current).toBe(36);
    expect(vestSp(vestId)).toBeUndefined();
    applied.finalize();
    applied.finalize();
    expect(vestSp(vestId)).toBe(10);
    expect(applied.damage.ablated).toHaveLength(1);
  });

  it('a direct hit never ablates, even after finalize', async () => {
    const id = await setup();
    const { vestId } = linkVest(id);
    const state = JSON.parse(fs.readFileSync(wsPath(id), 'utf-8')) as WorldState;
    const applied = service.applyHitToPlayer(id, state, { kind: 'direct', damage: { amount: 15 } });
    applied.finalize();
    expect(vestSp(vestId)).toBeUndefined();
    expect(state.character!.hp!.current).toBe(25);
  });
});
