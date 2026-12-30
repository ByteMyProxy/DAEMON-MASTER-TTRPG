// #259 Phase 2b (Core Rulebook): Quick Fix / Treatment with the table's skill + DV options, Rest, armor ablation
// only when damage gets through, melee / Martial Arts halve SP (Brawling does not), Aimed Shot to the head
// (-8, x2, x3 with an active Cracked Skull), Stabilization DVs 10/13/15, natural healing, ties go to the Defender.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { CombatService } from './CombatService.js';
import { npcAttacksPlayer } from './__fixtures__/encounter.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { writeJsonAtomic, readJson } from '../../utils/json.js';
import { ConflictError, ValidationError, NotFoundError } from '../../../shared/errors.js';
import { isValidUUID } from '../../../shared/utils/uuid.js';
import type { WorldState } from '../../../shared/types/session.js';
import type { CyberpunkCharacter, ActiveCriticalInjury } from '../../../shared/types/character.js';
import type { RngFn } from '../../../shared/dice/index.js';
import { SYN_INJURY_CRACKED_SKULL, synInjury, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import { helped, helperNpc } from './__fixtures__/helperNpc.js';
import { CARE_ERRORS } from '../../../shared/combat/care.js';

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

// #255: synthetic Core rows with the cell shapes these rules need (see __fixtures__/syntheticCatalog.ts).
const RIBS = synInjury('body', 5);    // Paramedic DV13 / Paramedic DV15 or Surgery DV13
const FOREIGN = synInjury('body', 7); // First Aid or Paramedic DV13 / Quick Fix removes Injury Effect permanently (same name at head 7)
const ARM = synInjury('body', 2);     // N/A / Surgery DV17
const LUNG = synInjury('body', 4);    // Paramedic DV15 / Surgery DV15, penalty 1
const SKULL = SYN_INJURY_CRACKED_SKULL;

const TABLE: Record<string, { name: string; location: 'body' | 'head'; roll: number; quick_fix: string; treatment: string; death_save_penalty: number }> = {
  ribs: RIBS,
  'foreign-body': FOREIGN,
  'foreign-head': synInjury('head', 7),
  arm: ARM,
  lung: LUNG,
  skull: SKULL,
};

function injury(key: keyof typeof TABLE & string, extra: Partial<ActiveCriticalInjury> = {}): ActiveCriticalInjury {
  const { name, location, roll, quick_fix, treatment, death_save_penalty } = TABLE[key];
  return { name, effect: key === 'skull' ? SKULL.effect : 'e', body_part: location, treated: false, roll, quick_fix, treatment, death_save_penalty, ...extra };
}

const wsPath = (id: string) => {
  // Same rule as the route layer: only a v4 UUID may reach a campaign path.
  if (!isValidUUID(id)) throw new Error('campaign id must be a UUID');
  return path.join(dir, 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- id checked by isValidUUID on the line above
};

async function setup(overrides: Partial<CyberpunkCharacter> = {}) {
  const campaign = await campaignManager.create({ name: 'Rules', tone: 'gritty' });
  const state: WorldState = {
    character: {
      name: 'V',
      role: 'Medtech',
      stats: { INT: 6, REF: 8, DEX: 7, TECH: 5, COOL: 6, WILL: 5, LUCK: 4, MOVE: 6, BODY: 6, EMP: 5 },
      hp: { current: 40, max: 40 },
      armor: { head_sp: { current: 11, max: 11 }, body_sp: { current: 11, max: 11 } },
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

async function character(id: string): Promise<CyberpunkCharacter> {
  return (await readJson<WorldState>(wsPath(id), {} as WorldState, dir)).character!;
}

const withStats = (patch: Record<string, number>) => ({
  stats: { INT: 6, REF: 8, DEX: 7, TECH: 5, COOL: 6, WILL: 5, LUCK: 4, MOVE: 6, BODY: 6, EMP: 5, ...patch },
});
const armor = (head: number, body: number) => ({
  armor: { head_sp: { current: head, max: head }, body_sp: { current: body, max: body } },
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'combat-rules-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaignManager = new CampaignManager(db, dir);
  writeSyntheticCore(path.join(dir, 'expansions'));
  const gameData = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
  gameData.init();
  service = new CombatService(db, campaignManager, gameData, dir);
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── 2b-1 Quick Fix / Treatment ───────────────────────────────────────────────
describe('treatInjury', () => {
  const quickFix = (injuryName: string, bodyPart: 'head' | 'body', skill: 'First Aid' | 'Paramedic' | 'Surgery', skillLevel: number, actorTech?: number) =>
    ({ injuryName, bodyPart, kind: 'quick_fix' as const, skill, skillLevel, actorTech });
  const treatment = (injuryName: string, bodyPart: 'head' | 'body', skill: 'First Aid' | 'Paramedic' | 'Surgery', skillLevel: number, actorTech?: number) =>
    ({ injuryName, bodyPart, kind: 'treatment' as const, skill, skillLevel, actorTech });

  it('body roll 5 injury Quick Fix, Paramedic 4, TECH 6, d10 4 => 14 vs DV13 succeeds and sets quick_fixed', async () => {
    const id = await setup({ critical_injuries: [injury('ribs')] });
    const r = await service.treatInjury(id, helped(db, id, quickFix(RIBS.name, 'body', 'Paramedic', 4, 6)), seq([4]));
    expect(r).toMatchObject({ success: true, roll: 14, dv: 13, kind: 'quick_fix', skill_used: 'Paramedic' });
    const stored = (await character(id)).critical_injuries![0];
    expect(stored.quick_fixed).toBe(true);
    expect(stored.treated).toBe(false);
  });

  it('d10 3 => 13 vs DV13 fails (the Defender wins ties)', async () => {
    const id = await setup({ critical_injuries: [injury('ribs')] });
    const r = await service.treatInjury(id, helped(db, id, quickFix(RIBS.name, 'body', 'Paramedic', 4, 6)), seq([3]));
    expect(r.success).toBe(false);
    expect((await character(id)).critical_injuries![0].quick_fixed).toBeUndefined();
  });

  it('First Aid is not an option for a body roll 5 injury Quick Fix => ValidationError', async () => {
    const id = await setup({ critical_injuries: [injury('ribs')] });
    await expect(service.treatInjury(id, helped(db, id, quickFix(RIBS.name, 'body', 'First Aid', 4, 6)), seq([9])))
      .rejects.toBeInstanceOf(ValidationError);
  });

  it('body roll 7 injury Quick Fix (First Aid) success sets treated (removes the effect permanently)', async () => {
    const id = await setup({ critical_injuries: [injury('foreign-body')] });
    const r = await service.treatInjury(id, helped(db, id, quickFix(FOREIGN.name, 'body', 'First Aid', 4, 6)), seq([4]));
    expect(r.success).toBe(true);
    const stored = (await character(id)).critical_injuries![0];
    expect(stored.treated).toBe(true);
    expect(stored.quick_fixed).toBeUndefined();
  });

  it('Treatment on body roll 7 injury => ValidationError', async () => {
    const id = await setup({ critical_injuries: [injury('foreign-body')] });
    await expect(service.treatInjury(id, helped(db, id, treatment(FOREIGN.name, 'body', 'Paramedic', 4, 6)), seq([9])))
      .rejects.toBeInstanceOf(ValidationError);
  });

  it('body roll 2 injury Quick Fix (N/A) => ValidationError', async () => {
    const id = await setup({ critical_injuries: [injury('arm')] });
    await expect(service.treatInjury(id, helped(db, id, quickFix(ARM.name, 'body', 'Paramedic', 4, 6)), seq([9])))
      .rejects.toBeInstanceOf(ValidationError);
  });

  it('body roll 2 injury Treatment Surgery DV17, TECH 8, level 6, d10 2 => 16 fails, injury unchanged', async () => {
    const id = await setup({ critical_injuries: [injury('arm')] });
    const r = await service.treatInjury(id, helped(db, id, treatment(ARM.name, 'body', 'Surgery', 6, 8)), seq([2]));
    expect(r).toMatchObject({ success: false, roll: 16, dv: 17 });
    expect((await character(id)).critical_injuries![0]).toEqual(injury('arm'));
  });

  it('Treatment by the patient => ValidationError', async () => {
    const id = await setup({ critical_injuries: [injury('ribs')] });
    await expect(service.treatInjury(id, helped(db, id, treatment(RIBS.name, 'body', 'Surgery', 6)), seq([9])))
      .rejects.toBeInstanceOf(ValidationError);
  });

  it('Treatment success sets treated and clears quick_fixed', async () => {
    const id = await setup({ critical_injuries: [injury('ribs', { quick_fixed: true })] });
    // Paramedic DV15: TECH 6 + 5 + 5 = 16
    const r = await service.treatInjury(id, helped(db, id, treatment(RIBS.name, 'body', 'Paramedic', 5, 6)), seq([5]));
    expect(r).toMatchObject({ success: true, dv: 15, kind: 'treatment' });
    const stored = (await character(id)).critical_injuries![0];
    expect(stored.treated).toBe(true);
    expect(stored).not.toHaveProperty('quick_fixed');
  });

  it('Cybertech on a body part that is no cyberware => ConflictError, before any roll', async () => {
    const id = await setup({ critical_injuries: [injury('ribs')] });
    await expect(service.treatInjury(id, { ...treatment(RIBS.name, 'body', 'Paramedic', 4, 6), skill: 'Cybertech', treaterId: helperNpc(db, id) }, () => { throw new Error('rolled'); }))
      .rejects.toThrow(CARE_ERRORS.NOT_CYBER);
  });

  it('Quick Fix on an already quick-fixed injury => ValidationError', async () => {
    const id = await setup({ critical_injuries: [injury('ribs', { quick_fixed: true })] });
    await expect(service.treatInjury(id, helped(db, id, quickFix(RIBS.name, 'body', 'Paramedic', 4, 6)), seq([9])))
      .rejects.toBeInstanceOf(ValidationError);
  });

  it('a treated injury is not found', async () => {
    const id = await setup({ critical_injuries: [injury('ribs', { treated: true })] });
    await expect(service.treatInjury(id, helped(db, id, treatment(RIBS.name, 'body', 'Paramedic', 4, 6)), seq([9])))
      .rejects.toBeInstanceOf(NotFoundError);
  });

  it('same name on head and body: only the given bodyPart changes', async () => {
    const id = await setup({ critical_injuries: [injury('foreign-body'), injury('foreign-head')] });
    await service.treatInjury(id, helped(db, id, quickFix(FOREIGN.name, 'head', 'Paramedic', 4, 6)), seq([4]));
    const [bodyInj, headInj] = (await character(id)).critical_injuries!;
    expect(bodyInj.treated).toBe(false);
    expect(headInj.treated).toBe(true);
  });

  it('an old stored injury without table text resolves its options from the catalog', async () => {
    const id = await setup({ critical_injuries: [{ name: RIBS.name, effect: 'e', body_part: 'body', treated: false }] });
    const r = await service.treatInjury(id, helped(db, id, quickFix(RIBS.name, 'body', 'Paramedic', 4, 6)), seq([4]));
    expect(r).toMatchObject({ success: true, dv: 13 });
  });

  it("Quick Fix without a treater uses the character's own numbers (TECH 7, level 3, d10 4 => 14 > 13), not the request's", async () => {
    const id = await setup({ ...withStats({ TECH: 7 }), skills: [{ name: 'Paramedic', level: 3 }], critical_injuries: [injury('ribs')] });
    const r = await service.treatInjury(id, helped(db, id, quickFix(RIBS.name, 'body', 'Paramedic', 9)), seq([4]));
    expect(r).toMatchObject({ success: true, roll: 14 });
  });
});

// ── 2b-2 Rest / penalty ──────────────────────────────────────────────────────
describe('rest', () => {
  it('a quick-fixed body roll 4 injury is excluded from the penalty and counted again after rest', async () => {
    const id = await setup({ critical_injuries: [injury('lung', { quick_fixed: true })] });
    expect((await service.getStatus(id)).death_save_penalty).toBe(0);
    await service.rest(id);
    expect((await service.getStatus(id)).death_save_penalty).toBe(1);
  });

  it('reverts every quick_fixed, returns their names and leaves treated injuries', async () => {
    const id = await setup({
      critical_injuries: [
        injury('ribs', { quick_fixed: true }),
        injury('foreign-head', { treated: true }),
        injury('skull', { quick_fixed: true }),
      ],
    });
    const r = await service.rest(id);
    expect(r.reverted).toEqual([{ name: RIBS.name, body_part: 'body' }, { name: 'Cracked Skull', body_part: 'head' }]);
    const stored = (await character(id)).critical_injuries!;
    expect(stored.some(i => i.quick_fixed)).toBe(false);
    expect(stored[1].treated).toBe(true);
  });
});

// ── 2b-3 ablation, 2b-4 melee armor, 2b-5 Aimed Shot ─────────────────────────
// Body attacks: stat 6 + skill 5 + d10 8 = 19 vs DV 15 => hit. An [EXAMPLE] NPC attacks the player (#272); melee kinds
// are opposed by the player's DEX 7 + Evasion 1 + the inserted defender d10 (5 => 13), so the original hits hold.
const EVASION = { skills: [{ name: 'Evasion', level: 1, stat: 'DEX' }] };
describe('resolveAttack armor and hit location', () => {
  it('ranged 3 vs SP11 => SP 11, HP unchanged', async () => {
    const id = await setup();
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, seq([8, 1, 1, 1]));
    expect(r.damage).toMatchObject({ armor_sp: 11, effective_sp: 11, sp_after_ablation: 11, penetrating_damage: 0, multiplier: 1, attack_kind: 'ranged' });
    expect(r.hp_after).toBe(40);
    expect((await character(id)).armor!.body_sp.current).toBe(11);
  });

  it('ranged 12 vs SP11 => 1 through, SP 10', async () => {
    const id = await setup();
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, seq([8, 3, 4, 5]));
    expect(r.damage).toMatchObject({ penetrating_damage: 1, sp_after_ablation: 10 });
    expect(r.hp_after).toBe(39);
    expect((await character(id)).armor!.body_sp.current).toBe(10);
  });

  it('melee 7 vs SP11 => effective SP 6, 1 through, armor ablates to 10 (Core Rulebook example)', async () => {
    const id = await setup(EVASION);
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5, kind: 'melee' }, { weaponDamage: '2d6', location: 'body' }, seq([5, 8, 3, 4]));
    expect(r.damage).toMatchObject({ armor_sp: 11, effective_sp: 6, penetrating_damage: 1, sp_after_ablation: 10, multiplier: 1, attack_kind: 'melee' });
    expect(r.hp_after).toBe(39);
  });

  it('martial_arts 7 vs SP11 => effective 6, 1 through, SP 10', async () => {
    const id = await setup(EVASION);
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5, kind: 'martial_arts' }, { weaponDamage: '2d6', location: 'body' }, seq([5, 8, 3, 4]));
    expect(r.damage).toMatchObject({ effective_sp: 6, penetrating_damage: 1, sp_after_ablation: 10, attack_kind: 'martial_arts' });
  });

  it('brawling 7 vs SP11 => 0 through, SP 11 (Brawling does not halve armor)', async () => {
    const id = await setup(EVASION);
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5, kind: 'brawling' }, { weaponDamage: '2d6', location: 'body' }, seq([5, 8, 3, 4]));
    expect(r.damage).toMatchObject({ effective_sp: 11, penetrating_damage: 0, sp_after_ablation: 11, attack_kind: 'brawling' });
    expect(r.hp_after).toBe(40);
  });

  it('brawling attack with BODY-table 3d6 vs SP11 uses the full SP', async () => {
    const id = await setup(EVASION);
    const r = await npcAttacksPlayer(service, id, { stat: 7, skill: 5, kind: 'brawling' }, { weaponDamage: '3d6', location: 'body' }, seq([8, 5, 4, 4, 4]));
    expect(r.damage).toMatchObject({ raw_damage: 12, effective_sp: 11, penetrating_damage: 1, sp_after_ablation: 10 });
  });

  // Aimed Shot: 6 + 5 + d10 8 - 8 = 11 vs DV 10 => hit.
  it('aimed head: attack total = stat + skill + d10 - 8 and attack.modifier -8', async () => {
    const id = await setup();
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 10, location: 'head' }, seq([8, 1, 1, 1]));
    expect(r.attack.rollResult).toBe(11);
    expect(r.attack.modifier).toBe(-8);
    expect(r.attack.hit).toBe(true);
  });

  it('aimed head: 12 vs head SP4 => 8 through x2 = 16', async () => {
    const id = await setup(armor(4, 11));
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 10, location: 'head' }, seq([8, 3, 4, 5]));
    expect(r.damage).toMatchObject({ penetrating_damage: 16, multiplier: 2, effective_sp: 4, location: 'head', sp_after_ablation: 3 });
    expect(r.hp_after).toBe(24);
  });

  it('aimed head with an active Cracked Skull => x3 = 24', async () => {
    const id = await setup({ ...armor(4, 11), critical_injuries: [injury('skull')] });
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 10, location: 'head' }, seq([8, 3, 4, 5]));
    expect(r.damage).toMatchObject({ penetrating_damage: 24, multiplier: 3 });
  });

  it('a quick-fixed Cracked Skull gives x2 = 16', async () => {
    const id = await setup({ ...armor(4, 11), critical_injuries: [injury('skull', { quick_fixed: true })] });
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 10, location: 'head' }, seq([8, 3, 4, 5]));
    expect(r.damage).toMatchObject({ penetrating_damage: 16, multiplier: 2 });
  });

  it('head dice [6,6,1] vs SP11 => 2 through x2 = 4, +5 bonus (not multiplied) => HP -9', async () => {
    const id = await setup();
    // injury 2d6 [2,3] = 5 => head roll 5
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 10, location: 'head' }, seq([8, 6, 6, 1, 2, 3]));
    expect(r.damage).toMatchObject({ penetrating_damage: 4, bonus_damage: 5, multiplier: 2 });
    expect(r.critical_injuries![0].name).toBe(synInjury('head', 5).name);
    expect(r.hp_after).toBe(31);
  });

  it('a Cracked Skull rolled by this hit does not apply x3 to it', async () => {
    const id = await setup();
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 10, location: 'head' }, seq([8, 6, 6, 1, 4, 5]));
    expect(r.critical_injuries![0].name).toBe('Cracked Skull');
    expect(r.damage).toMatchObject({ penetrating_damage: 4, multiplier: 2 });
    expect(r.hp_after).toBe(31);
  });

  it('aimed melee 13 vs head SP11 => effective 6, 7 through x2 = 14, SP 10', async () => {
    const id = await setup(EVASION);
    // Opposed: the player's DEX 7 + Evasion 1 + d10 2 = 10 < 11
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5, kind: 'melee' }, { weaponDamage: '3d6', location: 'head' }, seq([2, 8, 5, 4, 4]));
    expect(r.damage).toMatchObject({ armor_sp: 11, effective_sp: 6, penetrating_damage: 14, sp_after_ablation: 10, multiplier: 2, attack_kind: 'melee' });
    expect((await character(id)).armor!.head_sp.current).toBe(10);
  });

  it('ties go to the Defender: total 15 vs DV 15 misses, 16 hits', async () => {
    const id = await setup();
    expect((await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, seq([4]))).attack.hit).toBe(false);
    expect((await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, seq([5, 1, 1, 1]))).attack.hit).toBe(true);
  });
});

// ── 2b-6 Stabilization ───────────────────────────────────────────────────────
describe('stabilize', () => {
  const hp = (current: number) => ({ hp: { current, max: 40 } });

  it('full HP => ValidationError', async () => {
    const id = await setup();
    await expect(service.stabilize(id, helped(db, id, { skill: 'Paramedic', skillLevel: 6, actorTech: 6 }), seq([9])))
      .rejects.toBeInstanceOf(ValidationError);
  });

  it.each([[39, 10, 'light'], [19, 13, 'serious'], [0, 15, 'mortal']])('HP %i/40 => DV %i (%s)', async (current, dv, ws) => {
    const id = await setup(hp(current));
    const r = await service.stabilize(id, helped(db, id, { skill: 'First Aid', skillLevel: 2, actorTech: 5 }), seq([3]));
    expect(r.dv).toBe(dv);
    expect(r.wound_state).toBe(ws);
  });

  it('a total equal to the DV fails (5 + 2 + 3 = 10 vs DV10)', async () => {
    const id = await setup(hp(39));
    const r = await service.stabilize(id, helped(db, id, { skill: 'First Aid', skillLevel: 2, actorTech: 5 }), seq([3]));
    expect(r.success).toBe(false);
    expect((await character(id)).stabilized).toBeUndefined();
  });

  it('a Cybertech skill is rejected', async () => {
    const id = await setup(hp(20));
    await expect(service.stabilize(id, helped(db, id, { skill: 'Cybertech' as never, skillLevel: 6, actorTech: 6 }), seq([9])))
      .rejects.toBeInstanceOf(ValidationError);
  });

  it('mortal success => HP 1, running penalty cleared, injury penalties remain, unconscious', async () => {
    const id = await setup({ ...hp(0), death_save_penalty: 4, critical_injuries: [injury('lung')] });
    const r = await service.stabilize(id, helped(db, id, { skill: 'Paramedic', skillLevel: 6, actorTech: 6 }), seq([5]));
    expect(r).toEqual({
      success: true, roll: 17, dv: 15, wound_state: 'mortal', hp_before: 0, hp_after: 1, unconscious: true, modifier: 0, applied_modifiers: [],
    });
    const c = await character(id);
    expect(c.hp!.current).toBe(1);
    expect(c).not.toHaveProperty('death_save_penalty');
    expect(c.stabilized).toBe(true);
    expect((await service.getStatus(id)).death_save_penalty).toBe(1);
  });

  it('failure changes nothing', async () => {
    const id = await setup({ ...hp(0), death_save_penalty: 4 });
    const before = fs.readFileSync(wsPath(id), 'utf8');
    const r = await service.stabilize(id, helped(db, id, { skill: 'Paramedic', skillLevel: 6, actorTech: 6 }), seq([2]));
    expect(r.success).toBe(false);
    expect(r.unconscious).toBe(false);
    expect(JSON.parse(fs.readFileSync(wsPath(id), 'utf8'))).toEqual(JSON.parse(before));
  });

  it('light success => HP unchanged', async () => {
    const id = await setup(hp(39));
    const r = await service.stabilize(id, helped(db, id, { skill: 'First Aid', skillLevel: 4, actorTech: 5 }), seq([5]));
    expect(r).toMatchObject({ success: true, hp_before: 39, hp_after: 39, unconscious: false });
  });

  it('serious (19/40) success => HP 19, running penalty unchanged', async () => {
    const id = await setup({ ...hp(19), death_save_penalty: 2 });
    const r = await service.stabilize(id, helped(db, id, { skill: 'Paramedic', skillLevel: 4, actorTech: 5 }), seq([5]));
    expect(r).toMatchObject({ success: true, hp_after: 19 });
    expect((await character(id)).death_save_penalty).toBe(2);
  });

  it('without actorTech uses stats.TECH (self-stabilization allowed)', async () => {
    const id = await setup({ ...hp(39), ...withStats({ TECH: 7 }), skills: [{ name: 'First Aid', level: 1 }] });
    const r = await service.stabilize(id, helped(db, id, { skill: 'First Aid' }), seq([3]));
    expect(r).toMatchObject({ roll: 11, success: true });
  });
});

// ── 2b-10 serialization ──────────────────────────────────────────────────────
describe('serialization', () => {
  it('concurrent death saves at HP 0 are counted one by one, and none is made after death', async () => {
    const id = await setup({ hp: { current: 0, max: 40 } });
    const made = await Promise.allSettled(Array.from({ length: 20 }, () => service.deathSave(id, () => 1)));
    const { death_save_penalty: penalty, death_save: body, dead } = await character(id);
    expect(made.map((m) => m.status === 'fulfilled' && m.value.survived)).toEqual(Array.from({ length: 20 }, (_, i) => 1 + i < body!));
    expect(made.filter((m) => m.status === 'fulfilled')).toHaveLength(body!); // the last one failed
    expect([penalty, dead?.cause]).toEqual([body, 'death_save']);
  });
});

// ── 2b-15 natural healing ────────────────────────────────────────────────────
describe('rest natural healing', () => {
  it('at a lowered maximum the healing closes the carried damage first, then the stabilization ends', async () => {
    const id = await setup({ hp: { current: 20, max: 20, carried_damage: 9 }, stabilized: true });
    expect(await service.rest(id)).toMatchObject({ healed: 0, hp_after: 20 });
    expect(await character(id)).toMatchObject({ hp: { current: 20, max: 20, carried_damage: 3 }, stabilized: true });
    await service.rest(id);
    expect((await character(id)).hp).toEqual({ current: 20, max: 20 });
    expect((await character(id)).stabilized).toBeUndefined();
  });

  it('stabilized BODY 6 at 20/40 => 26, stabilized kept', async () => {
    const id = await setup({ hp: { current: 20, max: 40 }, stabilized: true });
    const r = await service.rest(id);
    expect(r).toMatchObject({ healed: 6, hp_before: 20, hp_after: 26, reopened: false });
    expect((await character(id)).stabilized).toBe(true);
  });

  it('37/40 => 40 and stabilized cleared', async () => {
    const id = await setup({ hp: { current: 37, max: 40 }, stabilized: true });
    const r = await service.rest(id);
    expect(r).toMatchObject({ healed: 3, hp_after: 40 });
    expect((await character(id)).stabilized).toBeUndefined();
  });

  it('with Enhanced Antibodies => BODY x 2 = +12', async () => {
    const id = await setup({ hp: { current: 20, max: 40 }, stabilized: true, cyberware: ['Enhanced Antibodies'] });
    expect((await service.rest(id)).hp_after).toBe(32);
  });

  it('Enhanced Antibodies with active: false => +6, not +12', async () => {
    const id = await setup({
      hp: { current: 20, max: 40 }, stabilized: true,
      cyberware: [{ name: 'Enhanced Antibodies', type: 'internal', humanity_cost: 7, active: false }],
    });
    expect((await service.rest(id)).hp_after).toBe(26);
  });

  it('not stabilized => +0', async () => {
    const id = await setup({ hp: { current: 20, max: 40 } });
    const r = await service.rest(id);
    expect(r).toMatchObject({ healed: 0, hp_after: 20 });
  });

  it('pushed: true => +0, stabilized cleared, reopened, Quick Fixes still reverted', async () => {
    const id = await setup({ hp: { current: 20, max: 40 }, stabilized: true, critical_injuries: [injury('ribs', { quick_fixed: true })] });
    const r = await service.rest(id, { pushed: true });
    expect(r).toMatchObject({ healed: 0, hp_after: 20, reopened: true, reverted: [{ name: RIBS.name, body_part: 'body' }] });
    const c = await character(id);
    expect(c.stabilized).toBeUndefined();
    expect(c.critical_injuries![0].quick_fixed).toBeUndefined();
  });

  it('a successful Stabilize at 30/40 sets stabilized; a failed one does not', async () => {
    const ok = await setup({ hp: { current: 30, max: 40 } });
    await service.stabilize(ok, helped(db, ok, { skill: 'First Aid', skillLevel: 4, actorTech: 5 }), seq([5]));
    expect((await character(ok)).stabilized).toBe(true);
    const fail = await setup({ hp: { current: 30, max: 40 } });
    await service.stabilize(fail, helped(db, fail, { skill: 'First Aid', skillLevel: 2, actorTech: 5 }), seq([2]));
    expect((await character(fail)).stabilized).toBeUndefined();
  });
});

// ── #650 a missing STAT refuses the action, never a default (#252) ───────────
describe('missing TECH or BODY (#650)', () => {
  const NO_TECH = 'Your character has no usable TECH STAT for this action';
  const NO_BODY = 'Your character has no usable BODY STAT for this action';
  const noRoll: RngFn = () => { throw new Error('rolled'); };
  /** Stored stats with one STAT removed (undefined) or replaced by an unusable value. */
  const statsWith = (stat: 'TECH' | 'BODY', value: unknown) =>
    ({ stats: { ...withStats({}).stats, [stat]: value } as unknown as CyberpunkCharacter['stats'] });

  /** The action is refused with a 409 and this text, without a roll and without a write. */
  async function refused(id: string, action: () => Promise<unknown>, text: string) {
    const before = fs.readFileSync(wsPath(id), 'utf8');
    const err = await action().then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toBe(text);
    expect(fs.readFileSync(wsPath(id), 'utf8')).toBe(before);
  }

  describe.each([['absent', undefined], ['null', null], ['text', '7'], ['zero', 0], ['a fraction', 2.5], ['over 20', 21]])('TECH %s', (_label, value) => {
    it('refuses a self-stabilization', async () => {
      const id = await setup({ ...statsWith('TECH', value), hp: { current: 10, max: 40 } });
      await refused(id, () => service.stabilize(id, helped(db, id, { skill: 'First Aid', skillLevel: 4 }), noRoll), NO_TECH);
    });

    it('refuses a self-performed Quick Fix', async () => {
      const id = await setup({ ...statsWith('TECH', value), critical_injuries: [injury('ribs')] });
      await refused(id, () => service.treatInjury(id, helped(db, id, { injuryName: RIBS.name, bodyPart: 'body', kind: 'quick_fix', skill: 'Paramedic', skillLevel: 4 }), noRoll), NO_TECH);
    });
  });

  it("another person's TECH still works for a character without one", async () => {
    const id = await setup({ ...statsWith('TECH', undefined), hp: { current: 39, max: 40 }, critical_injuries: [injury('ribs')] });
    // TECH 6 + First Aid 2 + d10 5 = 13; TECH 6 + Paramedic 4 + d10 4 = 14
    expect(await service.stabilize(id, helped(db, id, { skill: 'First Aid', skillLevel: 2, actorTech: 6 }), seq([5]))).toMatchObject({ roll: 13 });
    expect(await service.treatInjury(id, helped(db, id, { injuryName: RIBS.name, bodyPart: 'body', kind: 'quick_fix', skill: 'Paramedic', skillLevel: 4, actorTech: 6 }), seq([4]))).toMatchObject({ roll: 14 });
  });

  it('refuses a Death Save without BODY and without a stored death_save; the running penalty does not grow', async () => {
    const id = await setup({ ...statsWith('BODY', undefined), death_save: 0, death_save_penalty: 2, hp: { current: 0, max: 40 } });
    await refused(id, () => service.deathSave(id, noRoll), NO_BODY);
  });

  it('a Death Save without BODY uses a stored death_save of 6', async () => {
    const id = await setup({ ...statsWith('BODY', undefined), death_save: 6, hp: { current: 0, max: 40 } });
    expect(await service.deathSave(id, seq([5]))).toEqual({ roll: 5, target: 6, survived: true });
  });

  it('refuses a healing rest without BODY and keeps the Quick Fix', async () => {
    const id = await setup({
      ...statsWith('BODY', undefined), hp: { current: 20, max: 40 }, stabilized: true, critical_injuries: [injury('ribs', { quick_fixed: true })],
    });
    await refused(id, () => service.rest(id), NO_BODY);
  });

  it('a rest that heals nothing by rule needs no BODY: pushed, not stabilized, or at full HP', async () => {
    const noBody = statsWith('BODY', undefined);
    const pushed = await setup({ ...noBody, hp: { current: 20, max: 40 }, stabilized: true });
    expect(await service.rest(pushed, { pushed: true })).toMatchObject({ healed: 0, reopened: true });
    const open = await setup({ ...noBody, hp: { current: 20, max: 40 } });
    expect(await service.rest(open)).toMatchObject({ healed: 0, hp_after: 20 });
    const full = await setup({ ...noBody, stabilized: true });
    expect(await service.rest(full)).toMatchObject({ healed: 0, hp_after: 40 });
  });
});
