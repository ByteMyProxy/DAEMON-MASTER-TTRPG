// #259 Phase 2 (Core Rulebook): two or more damage dice showing 6 inflict a Critical Injury; Mortally Wounded
// characters suffer one whenever damaged by an attack (and their Death Save Penalty rises by 1). Roll 2d6 on the
// location table until the target is not already suffering the result. Every Critical Injury deals 5 Bonus Damage
// directly to HP (no SP, no ablation, no hit-location multiplier). Death Save: d10 + penalty must be under BODY,
// a natural 10 always fails, every save adds +1 to the running penalty.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { CombatService } from './CombatService.js';
import { npcAttacksPlayer } from './__fixtures__/encounter.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { writeJsonAtomic, readJson } from '../../utils/json.js';
import { ValidationError } from '../../../shared/errors.js';
import { isValidUUID } from '../../../shared/utils/uuid.js';
import type { WorldState } from '../../../shared/types/session.js';
import type { CyberpunkCharacter, ActiveCriticalInjury } from '../../../shared/types/character.js';
import type { RngFn } from '../../../shared/dice/index.js';
import { SYN_INJURIES_BODY, SYN_RANGE_TABLE, synInjury, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';

let dir: string;
let db: DatabaseService;
let campaignManager: CampaignManager;
let gameData: GameDataService;
let service: CombatService;

/** Strict rng: returns the given values in order and throws when an unexpected roll is drawn. */
function seq(values: number[]): RngFn {
  let i = 0;
  return () => {
    if (i >= values.length) throw new Error(`rng exhausted after ${values.length} rolls`);
    return values[i++];
  };
}

// #255: synthetic Core rows (rolls 2..12); B(roll) / H(roll) is the synthetic name at that roll.
const BODY_INJURIES = SYN_INJURIES_BODY.map(r => r.name);
const B = (roll: number) => synInjury('body', roll).name;
const H = (roll: number) => synInjury('head', roll).name;

const names = (r: { critical_injuries?: ActiveCriticalInjury[] }) => r.critical_injuries?.map((i) => i.name);

function held(name: string, bodyPart: 'head' | 'body' = 'body', extra: Partial<ActiveCriticalInjury> = {}): ActiveCriticalInjury {
  return { name, effect: 'e', body_part: bodyPart, treated: false, ...extra };
}

function wsPath(campaignId: string) {
  // Same rule as the route layer: only a v4 UUID may reach a campaign path.
  if (!isValidUUID(campaignId)) throw new Error('campaign id must be a UUID');
  return path.join(dir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- campaignId checked by isValidUUID on the line above
}

async function setup(overrides: Partial<CyberpunkCharacter> = {}) {
  const campaign = await campaignManager.create({ name: 'Crit', tone: 'gritty' });
  const state: WorldState = {
    character: {
      name: 'V',
      role: 'Solo',
      stats: { INT: 6, REF: 8, DEX: 7, TECH: 5, COOL: 6, WILL: 5, LUCK: 4, MOVE: 6, BODY: 7, EMP: 5 },
      hp: { current: 40, max: 40 },
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
      death_save: 7,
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

async function character(campaignId: string): Promise<CyberpunkCharacter> {
  const state = await readJson<WorldState>(wsPath(campaignId), {} as WorldState, dir);
  return state.character!;
}

function stubCatalog(rows: unknown[]): GameDataService {
  return { getAll: () => ({ 'critical-injuries': rows }), getRangeTables: () => SYN_RANGE_TABLE } as unknown as GameDataService;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'combat-crit-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaignManager = new CampaignManager(db, dir);
  writeSyntheticCore(path.join(dir, 'expansions'));
  gameData = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
  gameData.init();
  service = new CombatService(db, campaignManager, gameData, dir);
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

// Attack rolls below: stat 6 + skill 5 + d10 8 = 19 vs DV 15 => hit (body, no modifier).
describe('critical injuries', () => {
  it('one 6 on the damage dice does not inflict a critical injury', async () => {
    const id = await setup();
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, seq([8, 6, 3, 2]));
    expect(r.critical_injuries).toBeUndefined();
    expect(r.damage!.bonus_damage).toBe(0);
    expect(r.hp_after).toBe(29);
  });

  it('two 6s on d8 damage dice never trigger', async () => {
    const id = await setup();
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d8', dv: 15, location: 'body' }, seq([8, 6, 6, 2]));
    expect(r.critical_injuries).toBeUndefined();
    expect(r.hp_after).toBe(26);
  });

  it('HP reaching 0 without two 6s does not inflict a critical injury', async () => {
    const id = await setup({ hp: { current: 5, max: 40 } });
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, seq([8, 5, 4, 3]));
    expect(r.hp_after).toBe(0);
    expect(r.death_save_required).toBe(true);
    expect(r.critical_injuries).toBeUndefined();
    expect((await character(id)).death_save_penalty ?? 0).toBe(0);
  });

  it('two 6s inflict a 2d6 table injury and 5 bonus damage; persisted HP equals hp_after', async () => {
    const id = await setup();
    // 3d6 [6,6,2] = 14 through SP 0 => 26, +5 bonus => 21; injury 2d6 [3,2] = 5 => body roll 5.
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, seq([8, 6, 6, 2, 3, 2]));
    const row = synInjury('body', 5);
    expect(r.critical_injuries).toEqual([{
      name: row.name,
      effect: expect.any(String),
      body_part: 'body',
      treated: false,
      roll: 5,
      quick_fix: row.quick_fix,
      treatment: row.treatment,
      death_save_penalty: row.death_save_penalty,
    }]);
    expect(r.damage!.bonus_damage).toBe(5);
    expect(r.damage!.penetrating_damage).toBe(14);
    expect(r.hp_after).toBe(21);
    expect((await character(id)).hp!.current).toBe(21);
  });

  it('two 6s, 0 penetrating, HP > 0 => HP -5, SP unchanged, penalty unchanged', async () => {
    const id = await setup({ armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 15, max: 15 } } });
    // 2d6 [6,6] = 12 vs SP 15 => 0 through; injury 2d6 [4,4] = 8 => body roll 8.
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '2d6', dv: 15, location: 'body' }, seq([8, 6, 6, 4, 4]));
    expect(r.damage!.penetrating_damage).toBe(0);
    expect(r.damage!.sp_after_ablation).toBe(15);
    expect(r.hp_after).toBe(35);
    expect(names(r)).toEqual([B(8)]);
    const c = await character(id);
    expect(c.armor!.body_sp.current).toBe(15);
    expect(c.death_save_penalty ?? 0).toBe(0);
  });

  it('HP 0 + penetrating damage => critical injury and running penalty +1', async () => {
    const id = await setup({ hp: { current: 0, max: 40 } });
    // 3d6 [2,3,4] = 9 through; Mortally Wounded => injury 2d6 [3,4] = 7 => body roll 7.
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, seq([8, 2, 3, 4, 3, 4]));
    expect(names(r)).toEqual([B(7)]);
    // #472 (A8): the Mortally Wounded Critical Injury deals its 5 Bonus Damage too (Core p.188, FAQ p.5); HP floors at 0
    expect(r.damage!.bonus_damage).toBe(5);
    expect(r.hp_after).toBe(0);
    expect((await character(id)).death_save_penalty).toBe(1);
  });

  it('HP 0 + two 6s + 0 penetrating => two injuries, penalty +1 once, HP 0 (#530)', async () => {
    const id = await setup({
      hp: { current: 0, max: 40 },
      armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 15, max: 15 } },
    });
    // The double sixes give roll 2; the Mortally Wounded one rolls 2 again (held by then), then 4
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '2d6', dv: 15, location: 'body' }, seq([8, 6, 6, 1, 1, 1, 1, 2, 2]));
    expect(names(r)).toEqual([B(2), B(4)]);
    const c = await character(id);
    expect(c.critical_injuries!.map((i) => i.name)).toEqual([B(2), B(4)]);
    expect(c.death_save_penalty).toBe(1);
    expect(c.hp!.current).toBe(0);
  });

  it('HP 0 + two 6s that get through => two injuries as well, penalty +1 once', async () => {
    const id = await setup({ hp: { current: 0, max: 40 } });
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '2d6', dv: 15, location: 'body' }, seq([8, 6, 6, 1, 1, 3, 3]));
    expect(names(r)).toEqual([B(2), B(6)]);
    expect((await character(id)).death_save_penalty).toBe(1);
  });

  it('the first injury takes the last free row: one is recorded and nothing throws', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const id = await setup({ hp: { current: 0, max: 40 }, critical_injuries: BODY_INJURIES.filter(n => n !== B(10)).map(n => held(n)) });
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '2d6', dv: 15, location: 'body' }, seq([8, 6, 6, 5, 5]));
    expect(names(r)).toEqual([B(10)]);
    expect(await character(id)).toMatchObject({ death_save_penalty: 1, hp: { current: 0 } });
    expect((await character(id)).critical_injuries).toHaveLength(11);
  });

  it('GM-entered damage has no dice: a Mortally Wounded character suffers one injury', async () => {
    const id = await setup({ hp: { current: 0, max: 40 } });
    const r = await service.applyDamage(id, 12, 'body', {}, seq([2, 2]));
    expect(names(r)).toEqual([B(4)]);
    expect((await character(id)).death_save_penalty).toBe(1);
  });

  it.each([
    [[3, 4], B(7)], [[4, 4], B(8)], [[4, 5], B(9)],
    [[5, 5], B(10)], [[5, 6], B(11)], [[6, 6], B(12)],
  ])('2d6 %j (7-12) is reachable => %s', async (dice, name) => {
    const id = await setup();
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, seq([8, 6, 6, 2, ...dice]));
    expect(names(r)).toEqual([name]);
  });

  it('re-rolls when the rolled injury is already suffered (one unheld row)', async () => {
    const id = await setup({ critical_injuries: BODY_INJURIES.filter(n => n !== B(10)).map(n => held(n)) });
    // 2d6 [1,1] = 2 (held) => re-roll [5,5] = 10 => body roll 10.
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, seq([8, 6, 6, 2, 1, 1, 5, 5]));
    expect(names(r)).toEqual([B(10)]);
  });

  it('finds the unheld row by fallback when the rng never rolls it (terminates)', async () => {
    const id = await setup({ critical_injuries: BODY_INJURIES.filter(n => n !== B(10)).map(n => held(n)) });
    let n = 0;
    const rng: RngFn = () => (n++ < 4 ? [8, 6, 6, 2][n - 1] : 1); // 2d6 always 2 (held)
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, rng);
    expect(names(r)).toEqual([B(10)]);
  });

  it('terminates when every injury for the location is held: no record, bonus still applied', async () => {
    const id = await setup({ critical_injuries: BODY_INJURIES.map(n => held(n)) });
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, seq([8, 6, 6, 2]));
    expect(r.critical_injuries).toBeUndefined();
    expect(r.hp_after).toBe(40 - 14 - 5);
    expect((await character(id)).critical_injuries).toHaveLength(11);
  });

  it('quick-fixed injuries count as held, healed ones can come again (#530)', async () => {
    const others = BODY_INJURIES.filter(n => n !== B(8)).map(n => held(n, 'body', { quick_fixed: true }));
    const id = await setup({ critical_injuries: [held(B(8), 'body', { treated: true }), ...others] });
    // 2d6 [1,1] = 2 is quick-fixed => re-roll [4,4] = 8, which was healed
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, seq([8, 6, 6, 2, 1, 1, 4, 4]));
    expect(names(r)).toEqual([B(8)]);
    expect((await character(id)).critical_injuries!.filter((i) => i.name === B(8)).map((i) => i.treated)).toEqual([true, false]);
  });

  it('a record full of healed injuries takes a new one in place of the oldest', async () => {
    const healed = [...BODY_INJURIES.map(n => held(n, 'body', { treated: true })), ...Array.from({ length: 11 }, (_, i) => held(H(i + 2), 'head', { treated: true }))];
    const id = await setup({ critical_injuries: healed });
    await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, seq([8, 6, 6, 2, 1, 1]));
    const now = (await character(id)).critical_injuries!;
    expect(now).toHaveLength(22);
    expect(now[21]).toMatchObject({ name: B(2), treated: false });
  });

  it('a body injury does not block the same-named head injury', async () => {
    const id = await setup({ critical_injuries: [held(B(7), 'body')] });
    // Aimed Shot: 6 + 5 + 8 - 8 = 11 vs DV 10 => hit; head SP 0.
    const r = await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 10, location: 'head' }, seq([8, 6, 6, 2, 3, 4]));
    expect(r.critical_injuries).toMatchObject([{ name: H(7), body_part: 'head' }]);
    expect((await character(id)).critical_injuries).toHaveLength(2);
  });

  it('40 mortal hits on each location never store more than 22 injuries', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const id = await setup({ hp: { current: 0, max: 40 } });
    for (let i = 0; i < 40; i++) {
      await npcAttacksPlayer(service, id, { stat: 10, skill: 10 }, { weaponDamage: '3d6', dv: 1, location: i % 2 ? 'head' : 'body' });
    }
    const c = await character(id);
    expect(c.critical_injuries!.length).toBeLessThanOrEqual(22);
    const keys = c.critical_injuries!.map(i => `${i.body_part}:${i.name}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(c.death_save_penalty).toBe(40);
  });

  it('truncates copied text fields and drops out-of-range numbers from the stored record', async () => {
    const svc = new CombatService(db, campaignManager, stubCatalog([
      { name: 'Never', location: 'body', roll: 13, effect: 'x', quick_fix: 'N/A', treatment: 'N/A', death_save_penalty: 0 },
      { name: 'N'.repeat(300), location: 'body', roll: 7, effect: 'E'.repeat(1000), quick_fix: 'Q'.repeat(800), treatment: { bad: 1 }, death_save_penalty: 99 },
    ]), dir);
    const id = await setup();
    const r = await npcAttacksPlayer(svc, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, seq([8, 6, 6, 2, 3, 4]));
    const inj = r.critical_injuries![0];
    expect(inj.name).toHaveLength(200);
    expect(inj.effect).toHaveLength(500);
    expect(inj.quick_fix).toHaveLength(500);
    expect(inj).not.toHaveProperty('treatment');
    expect(inj).not.toHaveProperty('death_save_penalty');
    expect(inj.roll).toBe(7);
  });

  it('a stored injury penalty of 99 counts as 10', async () => {
    const id = await setup({ critical_injuries: [held('Odd', 'body', { death_save_penalty: 99 })] });
    expect((await service.getStatus(id)).death_save_penalty).toBe(10);
  });

  it('combat never modifies death_save (BODY)', async () => {
    const id = await setup({ hp: { current: 0, max: 40 } });
    await npcAttacksPlayer(service, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, seq([8, 2, 3, 4, 3, 4]));
    await service.deathSave(id, seq([3]));
    await service.deathSave(id, seq([9]));
    expect((await character(id)).death_save).toBe(7);
  });

  it('empty catalog: bonus damage applies, no injury record, no throw', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const svc = new CombatService(db, campaignManager, stubCatalog([]), dir);
    const id = await setup();
    const r = await npcAttacksPlayer(svc, id, { stat: 6, skill: 5 }, { weaponDamage: '3d6', dv: 15, location: 'body' }, seq([8, 6, 6, 2]));
    expect(r.critical_injuries).toBeUndefined();
    expect(r.hp_after).toBe(21);
    expect(warn).toHaveBeenCalled();
  });

  it('death save penalty sums death_save_penalty of active injuries (1 + 0 = 1)', async () => {
    const id = await setup({
      critical_injuries: [
        held(B(4), 'body', { death_save_penalty: 1 }),
        held(B(8), 'body', { death_save_penalty: 0 }),
      ],
    });
    expect((await service.getStatus(id)).death_save_penalty).toBe(1);
  });
});

describe('deathSave', () => {
  const mortal = (extra: Partial<CyberpunkCharacter> = {}) => setup({ hp: { current: 0, max: 40 }, ...extra });
  const body = (BODY: number) => ({ stats: { INT: 6, REF: 8, DEX: 7, TECH: 5, COOL: 6, WILL: 5, LUCK: 4, MOVE: 6, BODY, EMP: 5 } });

  it('a natural 10 always fails (even under BODY 14)', async () => {
    const id = await mortal({ ...body(14), death_save: 14 });
    const r = await service.deathSave(id, seq([10]));
    expect(r.survived).toBe(false);
  });

  it('3 vs BODY 6 survives; target 6', async () => {
    const id = await mortal({ ...body(6), death_save: 6 });
    const r = await service.deathSave(id, seq([3]));
    expect(r).toEqual({ roll: 3, target: 6, survived: true });
  });

  it('5 + penalty 1 vs BODY 6 fails; target 5', async () => {
    const id = await mortal({ ...body(6), death_save: 6, death_save_penalty: 1 });
    const r = await service.deathSave(id, seq([5]));
    expect(r).toEqual({ roll: 5, target: 5, survived: false });
  });

  it('the running penalty rises by 1 after a success and after a failure', async () => {
    const id = await mortal({ ...body(6), death_save: 6 });
    expect((await service.deathSave(id, seq([2]))).survived).toBe(true);
    expect((await character(id)).death_save_penalty).toBe(1);
    expect((await service.deathSave(id, seq([9]))).survived).toBe(false);
    expect((await character(id)).death_save_penalty).toBe(2);
  });

  it('active injuries add their penalty; treated and quick-fixed injuries do not', async () => {
    const id = await mortal({
      ...body(6),
      critical_injuries: [
        held(B(4), 'body', { death_save_penalty: 1 }),
        held(H(8), 'head', { death_save_penalty: 1, treated: true }),
        held(B(10), 'body', { death_save_penalty: 1, quick_fixed: true }),
      ],
    });
    const r = await service.deathSave(id, seq([5]));
    expect(r).toEqual({ roll: 5, target: 5, survived: false });
  });

  it('heal (0 -> 5) leaves the running penalty unchanged', async () => {
    const id = await mortal({ death_save_penalty: 3 });
    await service.heal(id, 5);
    const c = await character(id);
    expect(c.hp!.current).toBe(5);
    expect(c.death_save_penalty).toBe(3);
  });

  it('a legacy character (no penalty fields) has penalty 0', async () => {
    const id = await mortal({ critical_injuries: [held(B(6))] });
    expect((await service.getStatus(id)).death_save_penalty).toBe(0);
  });

  it('uses stats.BODY as threshold when a legacy death_save is BODY + 3', async () => {
    const id = await mortal({ ...body(6), death_save: 9 });
    const r = await service.deathSave(id, seq([7]));
    expect(r).toEqual({ roll: 7, target: 6, survived: false });
  });

  it('no stats + death_save 6 => threshold 6', async () => {
    const id = await mortal({ stats: undefined, death_save: 6 });
    const r = await service.deathSave(id, seq([5]));
    expect(r).toEqual({ roll: 5, target: 6, survived: true });
  });

  it('HP 40 => ValidationError, state unchanged', async () => {
    const id = await setup();
    const before = fs.readFileSync(wsPath(id), 'utf8');
    await expect(service.deathSave(id, seq([3]))).rejects.toBeInstanceOf(ValidationError);
    expect(fs.readFileSync(wsPath(id), 'utf8')).toBe(before);
  });

  it('missing HP => ValidationError, state unchanged', async () => {
    const id = await setup({ hp: undefined });
    const before = fs.readFileSync(wsPath(id), 'utf8');
    await expect(service.deathSave(id, seq([3]))).rejects.toBeInstanceOf(ValidationError);
    expect(fs.readFileSync(wsPath(id), 'utf8')).toBe(before);
  });

  it('the running penalty stays at its cap of 50', async () => {
    const id = await mortal({ death_save_penalty: 50 });
    await service.deathSave(id, seq([9]));
    expect((await character(id)).death_save_penalty).toBe(50);
  });
});
