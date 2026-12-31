// #583: Emplaced Defenses: fixed weapons that attack on their own Turn, and one attack on everybody in an area (Core PDF p.213-215,
// p.375, FAQ p.4). Every name, layout and stat here is invented [EXAMPLE] data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { NetrunningService } from './NetrunningService.js';
import { freshDive } from './__fixtures__/dive.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { CombatService } from '../combat/CombatService.js';
import { EncounterService } from '../combat/EncounterService.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import type { LLMClient } from '../llm/LLMClient.js';
import { readJson, writeJsonAtomic } from '../../utils/json.js';
import { ConflictError } from '../../../shared/errors.js';
import { DEFENSE_ERRORS } from '../../../shared/netrunning/defenses.js';
import { COMBATANT_LIMITS, ENCOUNTER_ERRORS } from '../../../shared/combat/combatants.js';
import { SYNTHETIC_CORE, SYN_WEAPON_PISTOL, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import { AMBUSH_ERRORS } from '../../../shared/combat/ambush.js';
import { EXOTIC_ERRORS } from '../../../shared/combat/exoticRules.js';
import { atRange } from '../combat/__fixtures__/encounter.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { NetrunState } from '../../../shared/types/netrun.js';
import type { WorldState } from '../../../shared/types/session.js';

const demonRow = (name: string, rating: number) => ({ name, type: 'demon', cost: 1000, availability: 'very_expensive', demon_stats: { rez: 12, interface: rating, net_actions: 2, combat_number: 7 } });
const GREMLIN = demonRow('[EXAMPLE] Gremlin', 5);

let dir: string;
let db: DatabaseService;
let encounters: EncounterService;
let gds: GameDataService;
let service: NetrunningService;
let combat: CombatService;
const complete = vi.fn();
let id: string;
const wsPath = () => path.join(dir, 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
const world = () => readJson<WorldState>(wsPath(), {} as WorldState, dir);
const run = async () => (await world()).netrun_state!;
const setRun = async (over: Partial<NetrunState>) => { const ws = await world(); await writeJsonAtomic(wsPath(), { ...ws, netrun_state: { ...ws.netrun_state!, ...over } }, dir); };
const refused = (p: Promise<unknown>, message: string, statusCode = 409) => expect(p).rejects.toMatchObject({ statusCode, message });
const seq = (...values: number[]): RngFn => () => { const v = values.shift(); if (v === undefined) throw new Error('rng exhausted'); return v; };
const lines = async (start: string) => (await run()).encounter_log.filter((l) => l.startsWith(start));
const said = (defense: string, over: object = {}, rng?: RngFn) => service.setDefense(id, { architecture: 'lab', defense, ...over }, rng);
const seen = async (name: string) => (await service.getDefenses(id)).find((d) => d.name === name)!;

const TURRET = '[EXAMPLE] Fixed Gun'; // Combat Number 11, 21 HP
const GUN = 'Training Sidearm with 6 Practice Rounds';
const BLADE = 'Practice Cleaver';
const counter = 'DV11 Electronics/Security Tech to counter in 1 minute';
const SAW = { name: '[EXAMPLE] Saw', kind: 'emplaced', data: 'Combat Number 9 14HP', description: `An invented arm with a Practice Cleaver. ${counter}` };
const FOG = { name: '[EXAMPLE] Fog', kind: 'emplaced', data: 'One attack on all', description: `Invented: everybody there must succeed at a DV13 Grit/ Bearing Check. Anyone who fails is dealt 2d6 damage directly to their HP. ${counter}` };
const DEMON = { type: 'demon', name: GREMLIN.name };
const node = (defenses: object[], dv = 9) => ({ type: 'control_node', name: '[EXAMPLE] Door', dv, defenses });
const lab = (...floors: object[]) => service.importArchitecture(id, 'lab', [{ type: 'empty' }, ...floors]);
const seenByGM = async (name: string) => (await service.getDefenses(id, true)).find((d) => d.name === name)!;
const row = (name: string) => encounters.getActive(id)?.combatants.find((c) => c.name === name);
const hp = async () => (await world()).character!.hp!.current;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'net-defenses-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  const campaigns = new CampaignManager(db, dir);
  encounters = new EncounterService(db);
  writeSyntheticCore(path.join(dir, 'expansions'), {
    programs: [...SYNTHETIC_CORE.programs, GREMLIN] as never, 'net-architecture': [...SYNTHETIC_CORE['net-architecture'], SAW, FOG] as never,
    weapons: [...SYNTHETIC_CORE.weapons, { ...SYN_WEAPON_PISTOL, name: 'Big Gun', type: 'exotic', exotic_rules: { min_body: 12, mountable: true, no_aimed: true } }] as never,
    skills: [...SYNTHETIC_CORE.skills, { ...SYNTHETIC_CORE.skills[0] as object, name: 'Grit/Bearing', stat: 'WILL' }] as never,
  });
  gds = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
  gds.init();
  combat = new CombatService(db, campaigns, gds, dir);
  service = new NetrunningService(db, campaigns, { complete, parseJSON: JSON.parse, getProvider: () => 'cli' } as unknown as LLMClient, gds, dir);
  id = (await campaigns.create({ name: '[EXAMPLE] Lab', tone: 'gritty' })).id;
  await writeJsonAtomic(wsPath(), {
    character: {
      name: 'V', role: 'Netrunner', role_ability_rank: 4,
      stats: { INT: 8, REF: 7, DEX: 6, TECH: 5, COOL: 7, WILL: 8, LUCK: 5, MOVE: 6, BODY: 5, EMP: 6 }, skills: [{ name: 'Electronics/Security Tech', level: 4, category: 'Technique' }],
      hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, death_save: 5, critical_injuries: [],
    },
    npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} }, corpo_heat: { level: 0, decay: 0.1, sources: [] },
  }, dir);
});
afterEach(() => { vi.restoreAllMocks(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

/** V 16 (has the Turn), Guard 11: Round 1. */
async function fight() {
  const you = encounters.start(id, 'V').encounter.combatants[0].id;
  const guard = encounters.addNpc(id, { name: 'Guard', stats: { REF: 5 }, hp_max: 20 }).id;
  await roll();
  return { you, guard };
}
const roll = (rng = seq(8, 6)) => service.withTurn(id, () => encounters.rollInitiative(id, { playerRef: 8, playerTerms: [] }, rng), seq());
const order = () => { const v = encounters.getActive(id)!; return v.order.map((x) => v.combatants.find((c) => c.id === x)!.name); };
const active = () => { const v = encounters.getActive(id)!; return v.combatants.find((c) => c.id === v.active_combatant_id)?.name; };
const next = async (rng?: RngFn) => {
  if (encounters.getActive(id)!.combatants.find((c) => c.kind === 'player')?.death_save_due && active() === 'V') await service.deathSave(id, undefined, seq(1)); // #531
  await service.withTurn(id, () => { const v = encounters.getActive(id)!; return encounters.nextTurn(id, { activeId: v.active_combatant_id, version: v.turn_version }); }, rng);
  return active();
};

const setRow = async (over: object) => { const ws = await world(); await writeJsonAtomic(wsPath(), { ...ws, defenses: ws.defenses!.map((d) => ({ ...d, ...over })) }, dir); };
const setCharacter = async (over: object) => { const ws = await world(); await writeJsonAtomic(wsPath(), { ...ws, character: { ...ws.character!, ...over } }, dir); };
const lapTo = async (name: string, rng?: RngFn) => {
  while (order()[(order().indexOf(active()!) + 1) % order().length] !== name) await next(seq());
  await next(rng);
};

describe('a fixed weapon nobody controls', () => {
  const armed = async (over: object = { target: 'V', dv: 13 }) => {
    await lab(node([{ name: TURRET }]));
    const ids = await fight();
    await said(TURRET, { triggered: true, ...over }, seq(0));
    return ids;
  };

  it('holds its fire while an ambush waits for Initiative, and the Turn goes on (#528)', async () => {
    await lab(node([{ name: TURRET }], 5), DEMON);
    await freshDive(service, dir, id, 'lab');
    const you = encounters.start(id, 'V').encounter.combatants[0].id;
    const guard = encounters.addNpc(id, { name: 'Guard', stats: { REF: 5 }, hp_max: 20 }).id;
    await said(TURRET, { triggered: true, target: 'Guard', dv: 13 }, seq(0));
    encounters.setAmbush(id, { ambushers: [you], victims: [guard], alarm: false, held: [you], killed: [] });
    await service.endTurn(id, () => 5);
    expect((await seen(TURRET)).said).toContain(AMBUSH_ERRORS.NOT_YET);
    expect(row('Guard')!.hp!.current).toBe(20);
    expect((await run()).turn_number).toBe(2);
  });

  it('enters the tracker with its HP and attacks on its own place with its own Combat Number, Round after Round', async () => {
    await armed();
    expect(row(TURRET)!.hp).toEqual({ current: 21, max: 21 });
    expect(order()).toEqual(['V', TURRET, 'Guard']);
    await lapTo(TURRET, seq(2)); // 11 + 2 = 13: a tie misses
    expect(await seen(TURRET)).toMatchObject({ controller: 'nobody', said: `${GUN} at V: 13 vs 13 — MISS (5 left)` });
    await lapTo(TURRET, seq(3, 4, 5));
    expect(await hp()).toBe(31);
    await lapTo(TURRET, seq(3, 1, 2));
    expect(await hp()).toBe(28);
    expect((await seen(TURRET)).weapons).toEqual([{ name: GUN, kind: 'ranged', ammo: 3 }]);
  });

  it.each([false, true])('cyberware whose outage ends with the Round works again before the weapon attacks (#555; in a run: %s)', async (inRun) => {
    await armed();
    if (inRun) await freshDive(service, dir, id, 'lab');
    while (active() !== 'V') await next(seq());
    const moved = vi.spyOn(EncounterService.prototype, 'nextTurn');
    const settled = vi.spyOn(CombatService.prototype, 'settleShorted');
    const strike = vi.spyOn(CombatService.prototype, 'defenseStrike');
    expect(await next(seq(2))).toBe(TURRET);
    expect(strike).toHaveBeenCalledTimes(1);
    const at = (spy: { mock: { invocationCallOrder: number[] } }) => spy.mock.invocationCallOrder[0];
    expect([at(moved) < at(settled), at(settled) < at(strike)]).toEqual([true, true]); // of the new Round, and before the attack
  });

  it('goes on at a character who is down, until they are out of it', async () => {
    const { guard } = await armed();
    await setCharacter({ hp: { current: 0, max: 40 } });
    await lapTo(TURRET, seq(2));
    expect((await seen(TURRET)).said).toContain('MISS');
    await said(TURRET, { target: guard, dv: 13 });
    await service.withTurn(id, () => encounters.patch(id, guard, { defeated: true }));
    await lapTo(TURRET, seq());
    expect(await seen(TURRET)).toMatchObject({ said: 'Its attack is due: say whom it attacks', ready: 'nobody' });
  });

  it('stops when it is told to, switched off or destroyed; an attack that was due is lost', async () => {
    const { you } = await armed({});
    await lapTo(TURRET, seq());
    const combatantId = row(TURRET)!.id;
    const attack = { combatantId, targetId: you, weapon: GUN, dv: 13, dodge: false, location: 'body' as const };
    expect((await seen(TURRET)).ready).toBe('nobody');
    await said(TURRET, { triggered: false });
    expect((await seen(TURRET)).ready).toBeUndefined();
    await refused(service.defenseAttack(id, attack, seq()), DEFENSE_ERRORS.NOT_READY);
    expect(order()).toEqual(['V', 'Guard']);
    await said(TURRET, { triggered: true, target: 'V', dv: 13 });
    expect(order()).toContain(TURRET);
    await said(TURRET, { off: true });
    expect(order()).not.toContain(TURRET);
    await said(TURRET, { off: false });
    await service.withTurn(id, () => encounters.patch(id, combatantId, { hp_current: 0 }));
    expect(order()).not.toContain(TURRET);
    expect((await seen(TURRET)).destroyed).toBe(true);
  });

  it('the player can make the attack that is due, and it does not attack twice in the Round', async () => {
    const { you } = await armed({});
    await lapTo(TURRET, seq());
    const done = await service.defenseAttack(id, { combatantId: row(TURRET)!.id, targetId: you, weapon: GUN, dv: 13, dodge: false, location: 'body' }, seq(5, 1, 2));
    expect(done.result).toMatchObject({ attack: { stat: 11, skill: 0, rollResult: 16, hit: true }, hp_after: 37 });
    expect((await world()).defenses![0].acted).toMatch(/:1$/);
  });

  it('a blade its text names is opposed by the target', async () => {
    await lab(node([{ name: SAW.name }]));
    await fight();
    await said(SAW.name, { triggered: true, target: 'V' });
    await lapTo(SAW.name, seq(4, 9, 3, 4)); // 9 + 9 against DEX 6 + 4
    expect((await seen(SAW.name)).said).toBe(`${BLADE} at V: 18 vs 10 — HIT: 7 damage, 7 to HP`);
  });

  it('without a Combat Number in the rulebook it does not guess one', async () => {
    await armed();
    const real = gds.getNetArchitecture.bind(gds);
    vi.spyOn(gds, 'getNetArchitecture').mockImplementation(() => real().map((r) => (r.name === TURRET ? { ...r, data: '21HP' } as never : r)));
    await lapTo(TURRET, seq());
    expect(await seen(TURRET)).toMatchObject({ said: ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING, weapons: [{ ammo: 6 }] });
  });

  it('says that it waits for Initiative', async () => {
    await lab(node([{ name: TURRET }]));
    await said(TURRET, { triggered: true });
    expect((await seen(TURRET)).said).toContain('once Initiative is rolled');
  });

  it('one from an older save gets its weapons at its first Turn', async () => {
    await armed();
    await setRow({ weapons: undefined });
    await lapTo(TURRET, seq(0, 2));
    expect((await seen(TURRET)).said).toContain('MISS (5 left)');
  });
});

describe('a fixed weapon somebody controls', () => {
  it('uses the Combat Number of its Demon, and a NET Action', async () => {
    await lab(node([{ name: TURRET }]), DEMON);
    await freshDive(service, dir, id, 'lab');
    await said(TURRET, { triggered: true, target: 'V', dv: 13 }, seq(0));
    await service.endTurn(id, seq(7, 3, 4, 9, 2)); // the shot, then one Zap
    expect(await lines('DEFENSE')).toEqual([`DEFENSE: ${TURRET} is triggered`, `DEFENSE: ${TURRET}: ${GUN} at V: 14 vs 13 — HIT: 7 damage, 7 to HP | what Practice Rounds does besides is yours to settle (5 left)`]);
  });

  it('uses the runner\'s own Skills when they order it, an Agent\'s owner likewise', async () => {
    await lab(node([{ name: TURRET }]));
    await freshDive(service, dir, id, 'lab');
    await setRun({ floors: (await run()).floors.map((f) => (f.level === '2' ? { ...f, control: { by: 'runner', check: 12 } } : f)) });
    await service.operateNode(id, '2', TURRET, 'use', seq(0));
    const guard = encounters.addNpc(id, { name: 'Guard', hp_max: 20 }).id;
    const { result } = await service.defenseAttack(id, { combatantId: row(TURRET)!.id, targetId: guard, weapon: GUN, dv: 13, dodge: false, location: 'body' }, seq(9, 3, 4));
    expect(result.attack).toMatchObject({ stat: 7, rollResult: 16 });
  });
});

describe('as a target', () => {
  const at = (kind: 'ranged' | 'melee', rng: RngFn, dodge = false) => combat.resolveAttack(id, {
    encounterId: encounters.getActive(id)!.id, attackerId: row('Guard')!.id, targetId: row(TURRET)!.id, attackKind: kind, location: 'body', weaponDamage: '2d6',
    weaponSkill: kind === 'ranged' ? 'Handgun' : undefined, ...(kind === 'ranged' ? atRange(13) : {}), dodge, modifiers: [],
  }, rng);

  it('it stands still, whoever runs it and whatever DEX its row has', async () => {
    await lab(node([{ name: TURRET }]), DEMON);
    await said(TURRET, { triggered: true }, seq(0));
    encounters.addNpc(id, { name: 'Guard', stats: { REF: 5, DEX: 5 }, hp_max: 20 });
    await service.withTurn(id, () => encounters.patch(id, row(TURRET)!.id, { stats: { REF: 8, DEX: 8 } }));
    expect(await at('melee', seq(2, 3, 4))).toMatchObject({ attack: { hit: true }, defense: { mode: 'none' }, hp_after: 14 });
    await refused(at('ranged', seq(), true), ENCOUNTER_ERRORS.DEFENDER_CANNOT_DODGE);
    const view = encounters.getActive(id)!;
    await refused(combat.resolveAttack(id, { encounterId: view.id, attackerId: row(TURRET)!.id, targetId: row('Guard')!.id, attackKind: 'ranged', location: 'body', weaponDamage: '2d6', weaponSkill: 'Handgun', ...atRange(13), dodge: false, modifiers: [] }), ENCOUNTER_ERRORS.DEFENSE_ATTACKS);
  });
});

it('a heavy exotic on it needs no BODY, as it is a mount of its own, but is never aimed where its text forbids it (#602)', async () => {
  const big = 'Big Gun with 6 Practice Rounds';
  await lab(node([{ name: TURRET, weapons: [big] }]));
  const { you } = await fight();
  await said(TURRET, { triggered: true });
  await lapTo(TURRET, seq());
  const attack = { combatantId: row(TURRET)!.id, targetId: you, weapon: big, dv: 13, dodge: false };
  await refused(service.defenseAttack(id, { ...attack, location: 'head' }, seq()), EXOTIC_ERRORS.AIMED);
  expect((await seen(TURRET)).weapons).toMatchObject([{ ammo: 6, no_aimed: true }]);
  await service.defenseAttack(id, { ...attack, location: 'body' }, seq(5, 3, 4));
  expect((await seen(TURRET)).weapons).toMatchObject([{ ammo: 5 }]);
  expect(() => encounters.setCondition(id, attack.combatantId, { mounted: true })).toThrow(EXOTIC_ERRORS.DEFENSE_MOUNT);
});

describe('an import', () => {
  it('takes a weapon of the row, or for a gun another the rulebook has with its rounds', async () => {
    await lab(node([{ name: TURRET, weapons: ['Training Sidearm with 2 Practice Rounds'] }]));
    expect((await service.loadArchitecture(id, 'lab'))![1].defenses).toMatchObject([{ kind: 'emplaced', weapons: ['Training Sidearm with 2 Practice Rounds'] }]);
    await said(TURRET, { triggered: true });
    expect((await seen(TURRET)).weapons).toMatchObject([{ ammo: 2 }]);
    for (const wrong of [{ name: TURRET, weapons: [BLADE] }, { name: TURRET, weapons: ['Laser with 3 Beams'] }, { name: SAW.name, weapons: [GUN] }, { name: FOG.name, weapons: [GUN] }]) {
      await expect(lab(node([wrong]))).rejects.toMatchObject({ statusCode: 400 });
    }
  });
});

describe('an attack on everybody in an area', () => {
  const grit = (level: number) => ({ stats: { REF: 5, WILL: level }, hp_max: 20 });

  it('goes off by itself at everybody the GM names, once: a check each, straight to HP, armor untouched', async () => {
    await lab(node([{ name: FOG.name }]));
    await setCharacter({ armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 9, max: 9 } } });
    const { you } = await fight();
    encounters.addNpc(id, { name: 'Tough', ...grit(9) });
    // V by id and by name is one person; Guard has no WILL. V 8 + 5 = 13: a tie fails
    await said(FOG.name, { triggered: true, targets: [you, 'V', 'Guard', 'Tough'] }, seq(5, 3, 4, 6));
    expect((await seen(FOG.name)).said).toBe('Grit/Bearing DV 13 or 2d6 straight to HP. Guard: yours to settle | V: 13 — 7 to HP | Tough: 15 — RESISTED');
    expect((await world()).character).toMatchObject({ hp: { current: 33 }, armor: { body_sp: { current: 9 } } });
    expect((await world()).defenses![0]).not.toHaveProperty('triggered');
    expect((await world()).defenses![0]).not.toHaveProperty('targets');
    expect(row(FOG.name)).toBeUndefined();
    await lapTo('Guard', seq());
    await lapTo('Guard', seq());
    expect(await hp()).toBe(33);
  });

  it('waits while an ambush is open, and goes off once Initiative is rolled (#528)', async () => {
    await lab(node([{ name: FOG.name }]));
    const you = encounters.start(id, 'V').encounter.combatants[0].id;
    const tough = encounters.addNpc(id, { name: 'Tough', ...grit(3) }).id;
    encounters.setAmbush(id, { ambushers: [you], victims: [tough], alarm: false, held: [you], killed: [] });
    await said(FOG.name, { triggered: true, targets: ['Tough'] }, seq());
    expect(row('Tough')!.hp!.current).toBe(20);
    await service.withTurn(id, () => encounters.rollInitiative(id, { playerRef: 8, playerTerms: [] }, seq(8, 6)), seq(2, 3, 4)); // 5 against DV 13
    expect(row('Tough')!.hp!.current).toBe(13);
  });

  it('starts the fight, waits for who is there, and hits one at 0 HP but nobody defeated and no Defense', async () => {
    await lab(node([{ name: FOG.name }, { name: TURRET }]));
    await said(FOG.name, { triggered: true });
    await said(TURRET, { triggered: true }, seq(0));
    const down = encounters.addNpc(id, { name: 'Down', ...grit(2) }).id;
    const out = encounters.addNpc(id, { name: 'Out', ...grit(2) }).id;
    await service.withTurn(id, () => { encounters.patch(id, down, { hp_current: 0 }); return encounters.patch(id, out, { defeated: true }); });
    await refused(said(FOG.name, { targets: ['Nobody'] }), 'Combatant not found', 404);
    await said(FOG.name, { targets: ['Down', 'Out', TURRET] }, seq(2, 1, 1));
    expect((await seen(FOG.name)).said).toMatch(/HP\. Down: -?\d+ \(Mortally Wounded -4\) — 2 to HP, at 0 HP$/);
  });

  it('with nobody left in it says so; a target alone is a list of one', async () => {
    await lab(node([{ name: FOG.name }]));
    await said(FOG.name, { triggered: true, target: 'V' }, seq(6));
    expect((await seen(FOG.name)).said).toContain('V: 14 — RESISTED');
    encounters.addNpc(id, { name: 'Out', ...grit(2) });
    await service.withTurn(id, () => encounters.patch(id, row('Out')!.id, { defeated: true }));
    await said(FOG.name, { triggered: true, targets: ['Out'] }, seq());
    expect((await seen(FOG.name)).said).toContain('nobody of flesh');
    await refused(said(TURRET, { targets: ['V'] }), 'Defense not found', 404);
  });

  it('forgets who was there when the fight ends or it is switched, and takes targets for no other Defense', async () => {
    await lab(node([{ name: FOG.name }, { name: TURRET }]), DEMON);
    await freshDive(service, dir, id, 'lab');
    await said(FOG.name, { triggered: true, targets: ['V'] }, seq());
    expect(await seenByGM(FOG.name)).toMatchObject({ area: true, triggered: true, targets: ['V'] });
    expect(await seen(FOG.name)).not.toHaveProperty('targets');
    encounters.end(id);
    expect(await seenByGM(FOG.name)).not.toHaveProperty('targets');
    expect(await seenByGM(FOG.name)).not.toHaveProperty('triggered');
    await refused(said(TURRET, { targets: ['V'] }), DEFENSE_ERRORS.NO_AREA, 400);
  });

  it('a Demon spends one NET Action on it, asks once who is there, and it goes off on the answer', async () => {
    await lab(node([{ name: FOG.name }]), DEMON);
    await freshDive(service, dir, id, 'lab');
    await said(FOG.name, { triggered: true });
    await service.endTurn(id, seq(9, 2));
    expect(await seen(FOG.name)).toMatchObject({ ready: 'demon', said: 'Its attack is due: say who is in its area' });
    await service.endTurn(id, seq(9, 2, 9, 2)); // it waits: two Zaps
    expect(await lines('DEMON CONTROL')).toHaveLength(1);
    await said(FOG.name, { targets: ['V'] }, seq(5, 3, 4));
    expect(await hp()).toBe(33);
    expect((await lines('DEFENSE')).at(-1)).toBe(`DEFENSE: ${FOG.name}: V: 13 — 7 to HP`);
    await said(FOG.name, { triggered: true, targets: ['V'] }, seq());
    await service.endTurn(id, seq(5, 3, 4, 9, 2));
    expect(await hp()).toBe(26);
  });

  it("a Demon's order waits for Initiative too while an ambush is open (#528)", async () => {
    await lab(node([{ name: FOG.name }]), DEMON);
    await freshDive(service, dir, id, 'lab');
    const you = encounters.start(id, 'V').encounter.combatants[0].id;
    const tough = encounters.addNpc(id, { name: 'Tough', ...grit(3) }).id;
    encounters.setAmbush(id, { ambushers: [you], victims: [tough], alarm: false, held: [you], killed: [] });
    await said(FOG.name, { triggered: true, targets: ['Tough'] }, seq());
    await service.endTurn(id, () => 5);
    expect(row('Tough')!.hp!.current).toBe(20);
    expect(await seen(FOG.name)).toMatchObject({ ready: 'demon', said: AMBUSH_ERRORS.NOT_YET });
    await service.withTurn(id, () => encounters.rollInitiative(id, { playerRef: 8, playerTerms: [] }, seq(8, 6)), () => 5);
    expect(row('Tough')!.hp!.current).toBe(10);
  });

  it('is not stranded when its Demon goes down or the runner leaves before that Turn', async () => {
    await lab(node([{ name: FOG.name }]), DEMON);
    await freshDive(service, dir, id, 'lab');
    await said(FOG.name, { triggered: true, targets: ['V'] }, seq());
    await service.jackOutUnsafe(id, seq(5, 3, 4)); // the Demon outside a run needs no NET Action
    expect(await hp()).toBe(33);
    expect(await seen(FOG.name)).not.toHaveProperty('triggered');
  });

  it('what the last fight left does not go off in the next one', async () => {
    await lab(node([{ name: FOG.name }]), DEMON);
    await freshDive(service, dir, id, 'lab');
    await said(FOG.name, { triggered: true });
    await service.endTurn(id, seq(9, 2));
    expect(await seen(FOG.name)).toMatchObject({ ready: 'demon' });
    encounters.end(id); // the route writes nothing else
    encounters.start(id, 'V');
    expect(await seen(FOG.name)).not.toHaveProperty('ready');
    await said(FOG.name, { targets: ['V'] }, seq());
    expect(await hp()).toBe(40);
  });

  it('tied to a row, it forgets who was there with the fight', async () => {
    await lab(node([{ name: FOG.name }]));
    encounters.start(id, 'V');
    encounters.addNpc(id, { name: 'Cloud', hp_max: 5 });
    await said(FOG.name, { combatant: 'Cloud', targets: ['V'] }, seq());
    encounters.end(id);
    encounters.start(id, 'V');
    await said(FOG.name, { triggered: true }, seq());
    expect(await seen(FOG.name)).toMatchObject({ triggered: true, said: 'Its attack is due: say who is in its area' });
  });

  it.each(['its last target left', 'it was tied to a row'])('the first trigger of the next fight counts when %s', async (how) => {
    await lab(node([{ name: FOG.name }]));
    encounters.start(id, 'V');
    const cloud = encounters.addNpc(id, { name: 'Cloud', hp_max: 5 }).id;
    await said(FOG.name, { targets: ['Cloud'] }, seq());
    if (how.startsWith('its')) await service.withTurn(id, () => encounters.remove(id, cloud));
    else await said(FOG.name, { combatant: 'Cloud' }, seq());
    encounters.end(id);
    encounters.start(id, 'V');
    await said(FOG.name, { triggered: true, targets: ['V'] }, seq(5, 3, 4));
    expect(await hp()).toBe(33);
  });

  it('set off without names, it asks who is there, also when some were named before', async () => {
    await lab(node([{ name: FOG.name }]));
    await said(FOG.name, { targets: ['V'] }, seq());
    await said(FOG.name, { triggered: true }, seq());
    expect(await seen(FOG.name)).toMatchObject({ triggered: true, said: 'Its attack is due: say who is in its area' });
    expect(await hp()).toBe(40);
    await said(FOG.name, { targets: ['V'] }, seq(5, 3, 4));
    expect(await hp()).toBe(33);
    await said(FOG.name, { triggered: true }, seq());
    await said(FOG.name, { off: true }, seq());
    expect(await seen(FOG.name)).not.toHaveProperty('said'); // off, it asks nothing
  });

  it('for the runner it goes off at who the GM says is there after the order, not before', async () => {
    await lab(node([{ name: FOG.name }]));
    await freshDive(service, dir, id, 'lab');
    await setRun({ floors: (await run()).floors.map((f) => (f.level === '2' ? { ...f, control: { by: 'runner', check: 12 } } : f)) });
    encounters.start(id, 'V');
    const guard = encounters.addNpc(id, { name: 'Guard', ...grit(4) }).id;
    await said(FOG.name, { triggered: true, targets: ['V'] }, seq());
    await service.operateNode(id, '2', FOG.name, 'use', seq());
    expect(await seen(FOG.name)).toMatchObject({ ready: 'runner', area: true });
    expect(await hp()).toBe(40);
    await said(FOG.name, { targets: ['Guard'] }, seq(2, 6, 6));
    expect(encounters.getCombatant(id, encounters.getActive(id)!.id, guard).hp!.current).toBe(8);
    expect((await seen(FOG.name)).ready).toBeUndefined();
  });

  it('for an Agent it takes the order first too', async () => {
    await lab(node([{ name: FOG.name }]));
    await said(FOG.name);
    await service.defenseAction(id, 'lab', 'def-1-0', 'counter', seq(5));
    await service.defenseAction(id, 'lab', 'def-1-0', 'use', seq());
    encounters.addNpc(id, { name: 'Guard', ...grit(4) });
    await said(FOG.name, { targets: ['Guard'] }, seq(2, 6, 6));
    expect(row('Guard')!.hp!.current).toBe(8);
  });
});
