// #582: Active Defenses (drones): fielding, attacks by Combat Number or a character's Skills, rounds, special ammunition (Core PDF
// p.213-216, p.344-346, FAQ p.4). Every name, layout and stat here is invented [EXAMPLE] data.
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
import { CONTROL_ERRORS } from '../../../shared/rules/cyberpsychosis.js';
import { SHIELD_ERRORS } from '../../../shared/combat/shield.js';
import { DEFENSE_ERRORS } from '../../../shared/netrunning/defenses.js';
import { COMBATANT_LIMITS, ENCOUNTER_ERRORS } from '../../../shared/combat/combatants.js';
import { SYNTHETIC_CORE, SYN_AMMO, SYN_WEAPON_PISTOL, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import { atRange } from '../combat/__fixtures__/encounter.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { NetrunState } from '../../../shared/types/netrun.js';
import type { WorldState } from '../../../shared/types/session.js';

const demonRow = (name: string, rating: number) => ({ name, type: 'demon', cost: 1000, availability: 'very_expensive', demon_stats: { rez: 12, interface: rating, net_actions: 2, combat_number: 11 } });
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

const WALKER = '[EXAMPLE] Walker';
const GUN = 'Training Sidearm with 3 Practice Rounds';
const BLADE = 'Practice Cleaver';
const AMMO = [
  { ...SYN_AMMO, effect: 'An invented round with no special features.' },
  { ...SYN_AMMO, name: 'Piercing Rounds', effect: 'An invented round. Hits ablate armor by 2 instead of 1.' },
  { ...SYN_AMMO, name: 'Padded Rounds', effect: 'Invented: it cannot cause a Critical Injury, it cannot ablate armor, and a target is left at 1 HP.' },
  { ...SYN_AMMO, name: 'Venom Rounds', effect: 'Invented: they deal no damage. The target must beat a DV13 Grit Check. Anyone who fails is dealt 2d6 damage directly to their HP.' },
];
const CARRIER = {
  name: '[EXAMPLE] Carrier', kind: 'active', data: '5 MOVE•20HP',
  description: 'Equipped with 1 of the following: • Training Sidearm with 3 Piercing Rounds • Training Sidearm with 3 Padded Rounds • Training Sidearm with 3 Venom Rounds DV11 Electronics/Security Tech to counter',
};
const SHOTGUN = { ...SYN_WEAPON_PISTOL, name: '[EXAMPLE] Boomstick', skill: 'Shoulder Arms', ammo_type: 'slug', alt_fire: { shotgun_shell: true } };
const LOBBER = {
  name: '[EXAMPLE] Lobber', kind: 'active', data: '5 MOVE•20HP',
  description: 'Equipped with 1 of the following: • Practice Grenade Launcher with 3 Practice Rounds • Practice Grenade Launcher with 3 Venom Rounds DV11 Electronics/Security Tech to counter',
};
const DEMON = { type: 'demon', name: GREMLIN.name };
const node = (defenses: object[], dv = 9) => ({ type: 'control_node', name: '[EXAMPLE] Door', dv, defenses });
const lab = (...floors: object[]) => service.importArchitecture(id, 'lab', [{ type: 'empty' }, ...floors]);
const walker = (...weapons: string[]) => ({ name: WALKER, ...(weapons.length > 0 ? { weapons } : {}) });
const row = (name: string) => encounters.getActive(id)?.combatants.find((c) => c.name === name);
const hp = async () => (await world()).character!.hp!.current;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'net-defenses-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  const campaigns = new CampaignManager(db, dir);
  encounters = new EncounterService(db);
  writeSyntheticCore(path.join(dir, 'expansions'), {
    weapons: [...SYNTHETIC_CORE.weapons, SHOTGUN, { ...SYN_WEAPON_PISTOL, name: 'Practice Grenade Launcher', damage: '3d6' }] as never, programs: [...SYNTHETIC_CORE.programs, GREMLIN] as never, ammunition: AMMO as never, 'net-architecture': [...SYNTHETIC_CORE['net-architecture'], CARRIER, LOBBER] as never,
    skills: [...SYNTHETIC_CORE.skills, { ...SYNTHETIC_CORE.skills[0] as object, name: 'Grit', stat: 'WILL' }] as never,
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
  await service.withTurn(id, () => { const v = encounters.getActive(id)!; return encounters.nextTurn(id, { activeId: v.active_combatant_id, version: v.turn_version }); }, rng);
  return active();
};

describe('coming into play', () => {
  it('a drone that is triggered starts a fight, with its HP and what its row lists, drawn when the GM names nothing', async () => {
    await lab(node([{ name: WALKER }]));
    const { defenses } = await said(WALKER, { triggered: true }, seq(2, 0));
    expect(encounters.getActive(id)!.combatants.map((c) => [c.name, c.hp])).toEqual([['V', null], [WALKER, { current: 18, max: 18 }]]);
    expect(defenses[0]).toMatchObject({ kind: 'active', controller: 'nobody', problem: DEFENSE_ERRORS.IDLE, weapons: [{ name: 'Observation camera' }, { name: GUN, kind: 'ranged', ammo: 3 }] });
    expect((await service.getDefenses(id, true))[0].counter_dv).toBe(11);
  });

  it('two of a kind get names apart, the GM\'s own row wins, and a hurt one comes back as it was', async () => {
    await lab(node([walker(GUN), walker(BLADE)]));
    await said('def-1-0', { triggered: true });
    await said('def-1-1', { triggered: true });
    expect(encounters.getActive(id)!.combatants.map((c) => c.name)).toEqual(['V', WALKER, `${WALKER} 2`]);
    await service.withTurn(id, () => encounters.patch(id, row(WALKER)!.id, { hp_current: 7 }));
    encounters.end(id);
    expect(await said('def-1-0', { triggered: true })).toMatchObject({ defenses: [{ hp: 7 }, {}] });
    expect(row(WALKER)!.hp).toEqual({ current: 7, max: 18 });
    encounters.addNpc(id, { name: 'Mine', hp_max: 30 });
    await said('def-1-0', { combatant: 'Mine' });
    expect(encounters.getActive(id)!.combatants.map((c) => c.name)).toEqual(['V', 'Mine']);
  });

  it('a full tracker refuses it, and nothing is stored', async () => {
    await lab(node([walker(GUN)]));
    encounters.start(id, 'V');
    for (let n = 1; n < COMBATANT_LIMITS.combatants; n++) encounters.addNpc(id, { name: `N${n}`, hp_max: 5 });
    await expect(said(WALKER, { triggered: true })).rejects.toMatchObject({ statusCode: 409 });
    expect((await world()).defenses).toBeUndefined();
  });

  it('one shot to pieces stays so', async () => {
    await lab(node([walker(GUN)]), DEMON);
    await said(WALKER, { triggered: true });
    await service.withTurn(id, () => encounters.patch(id, row(WALKER)!.id, { hp_current: 0 }));
    encounters.end(id);
    await refused(said(WALKER, { triggered: true }), DEFENSE_ERRORS.DESTROYED);
    expect(encounters.getActive(id)).toBeNull();
  });

  it('an Architecture built anew takes its drones out of the fight, and Initiative still rolls', async () => {
    await lab(node([walker(GUN)]), DEMON);
    encounters.start(id, 'V');
    encounters.addNpc(id, { name: 'Guard', stats: { REF: 5 }, hp_max: 20 });
    await said(WALKER, { triggered: true });
    await lab(node([walker(GUN)]));
    expect(row(WALKER)).toBeUndefined();
    await roll();
    expect(order()).toEqual(['V', 'Guard']);
  });

  it('an import takes the kind and the loadout from the rulebook\'s row, and refuses what it does not list', async () => {
    await lab(node([walker(BLADE, GUN), { name: '[EXAMPLE] Fixed Gun' }]));
    expect((await service.loadArchitecture(id, 'lab'))![1].defenses).toMatchObject([{ kind: 'active', weapons: [BLADE, GUN] }, { kind: 'emplaced' }]);
    for (const bad of [
      { name: '[EXAMPLE] Unknown' }, { name: WALKER, kind: 'emplaced' }, walker('Laser Whip'), walker(GUN, GUN), walker(GUN, BLADE, 'Observation camera'),
      { name: WALKER, weapons: [] }, { name: WALKER, weapons: 'x' },
      { name: 'My own', kind: 'active', weapons: [GUN] },
    ]) await expect(lab(node([bad])), JSON.stringify(bad)).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe('an attack of a Demon\'s drone', () => {
  const ready = async (weapons = [GUN], aim: object = { target: 'V', dv: 13 }) => {
    await lab(node([walker(...weapons)]), DEMON);
    const ids = await fight();
    await said(WALKER, { triggered: true, ...aim });
    return ids;
  };
  /** On to its next Turn, whose dice `rng` rolls. */
  const its = async (rng?: RngFn) => {
    while (order()[(order().indexOf(active()!) + 1) % order().length] !== WALKER) await next(seq());
    await next(rng);
    return seen(WALKER);
  };

  it('rolls its Combat Number against the DV and spends a round, hit or miss, once per Round', async () => {
    await ready();
    expect(order()).toEqual([WALKER, 'V', 'Guard']);
    await next();
    expect((await next(seq(2, 3, 4)))).toBe(WALKER); // 11 + 2 = 13: a tie misses
    expect(await seen(WALKER)).toMatchObject({ weapons: [{ ammo: 2 }], said: `${GUN} at V: 13 vs 13 — MISS (2 left)` });
    expect(await hp()).toBe(40);
    await next(); await next();
    await next(seq(3, 4, 5));
    expect(await hp()).toBe(31);
    expect(await seen(WALKER)).toMatchObject({ weapons: [{ ammo: 1 }], said: `${GUN} at V: 14 vs 13 — HIT: 9 damage, 9 to HP (1 left)` });
  });

  it('two sixes are a Critical Injury here too', async () => {
    await ready();
    await its(seq(5, 6, 6, 1, 1));
    expect(await hp()).toBe(40 - 12 - 5);
    expect((await world()).character!.critical_injuries).toHaveLength(1);
  });

  it('says what is missing instead of guessing, and the player can make the attack once it is known', async () => {
    const { you } = await ready([GUN], {});
    expect((await its(seq())).said).toBe('Its attack is due: say whom it attacks');
    expect((await seen(WALKER)).ready).toBe('demon');
    const combatantId = row(WALKER)!.id;
    const attack = { combatantId, targetId: you, weapon: GUN, dv: 13, dodge: false, location: 'body' as const };
    await refused(service.defenseAttack(id, { ...attack, weapon: BLADE }, seq()), DEFENSE_ERRORS.NO_WEAPON);
    const played = vi.spyOn(service, 'assertByPlayer');
    expect((await service.defenseAttack(id, attack, seq(5, 1, 2))).result).toMatchObject({ attack: { hit: true, rollResult: 16 }, hp_after: 37 });
    expect(played).not.toHaveBeenCalled(); // #557: a Demon's Defense is no action of the character
    await refused(service.defenseAttack(id, attack, seq(5, 1, 2)), DEFENSE_ERRORS.NOT_READY);
  });

  it('asks for the DV, for the weapon, and for a dodge the target could make; the answer stands', async () => {
    const ws = await world();
    await writeJsonAtomic(wsPath(), { ...ws, character: { ...ws.character!, stats: { ...ws.character!.stats, REF: 8 } } }, dir);
    await ready([GUN, BLADE], { target: 'V' });
    expect((await its(seq())).said).toBe('Its attack is due: say which weapon it uses');
    await said(WALKER, { weapon: 'Training Sidearm' });
    expect((await its(seq())).said).toBe('Its attack is due: say the DV to hit its target from where it stands');
    await said(WALKER, { dv: 13 });
    expect((await its(seq())).said).toBe('Its attack is due: say whether its target dodges');
    await said(WALKER, { dodge: true });
    expect((await its(seq(9, 4))).said).toBe(`${GUN} at V: 15 vs 15 — MISS (2 left)`); // DEX 6 + 9
    expect((await service.getDefenses(id, true))[0].aim).toEqual({ target: 'V', weapon: GUN, dv: 13, dodge: true });
    expect((await seen(WALKER))).not.toHaveProperty('aim');
  });

  it('asks for a shield the target could put in the way, a blade too, and the shield takes it (#525)', async () => {
    const { guard } = await ready([GUN, BLADE], { target: 'Guard', dv: 13, weapon: 'Training Sidearm' });
    await service.withTurn(id, () => encounters.patch(id, guard, { shield: { current: 5, max: 5 } }));
    expect((await its(seq())).said).toBe('Its attack is due: say whether its target puts their shield in the way');
    await said(WALKER, { interpose: true });
    expect((await its(seq(5, 1, 2))).said).toBe(`${GUN} at Guard: 16 vs 13 — HIT: Shield takes 3 (2 HP left) (2 left)`);
    await refused(said(WALKER, { interpose: true, dodge: true }), SHIELD_ERRORS.NOT_BOTH, 400);
    await said(WALKER, { weapon: BLADE });
    expect((await its(seq(4, 3, 4))).said).toBe(`${BLADE} at Guard: the shield is in the way — HIT: Shield takes 2 and is destroyed`);
    // broken, it is in nobody's way: the answer that stands no longer counts, and nobody is asked again
    await said(WALKER, { weapon: 'Training Sidearm' });
    expect((await its(seq(5, 1, 2))).said).toBe(`${GUN} at Guard: 16 vs 13 — HIT: 3 damage, 3 to HP (1 left)`);
    expect((await service.getDefenses(id, true))[0].aim).toMatchObject({ interpose: true });
    await said(WALKER, { dodge: true });
    expect((await service.getDefenses(id, true))[0].aim).not.toHaveProperty('interpose');
  });

  it('a dodge said for a target that cannot make one is no refusal', async () => {
    await ready([GUN], { target: 'V', dv: 13, dodge: true });
    expect((await its(seq(5, 1, 2))).said).toBe(`${GUN} at V: 16 vs 13 — HIT: 3 damage, 3 to HP (2 left)`);
  });

  it('never attacks a character at 0 HP unasked', async () => {
    await ready();
    const ws = await world();
    await writeJsonAtomic(wsPath(), { ...ws, character: { ...ws.character!, hp: { current: 0, max: 40 } } }, dir);
    expect(await its(seq())).toMatchObject({ said: 'Its attack is due: say whom it attacks', weapons: [{ ammo: 3 }] });
  });

  it('a blade is opposed by the target and halves its armor; a target that is down is no target', async () => {
    const { guard } = await ready([BLADE], { target: 'V' });
    expect((await its(seq(4, 5, 3, 4))).said).toBe(`${BLADE} at V: 16 vs 10 — HIT: 7 damage, 7 to HP`);
    await said(WALKER, { target: guard });
    await service.withTurn(id, () => encounters.patch(id, guard, { hp_current: 0 }));
    expect((await its(seq())).said).toBe('Its attack is due: say whom it attacks');
  });

  it('out of rounds it has nothing left', async () => {
    await ready();
    await setDefense({ weapons: [{ name: GUN, ammo: 0 }] });
    const d = await its(seq());
    expect(d.said).toBe('It has nothing left to attack with');
    expect(d.ready).toBeUndefined();
  });

  it('a refusal after dice were rolled leaves nothing behind', async () => {
    await ready();
    const spy = vi.spyOn(service as unknown as { putDefense: (...a: unknown[]) => void }, 'putDefense');
    const real = spy.getMockImplementation();
    let once = true;
    spy.mockImplementation(function (this: unknown, ...a: unknown[]) {
      if (once && (a[1] as { said?: string }).said?.includes('HIT')) { once = false; throw new ConflictError('[EXAMPLE] refused'); }
      return (real ?? Object.getPrototypeOf(service).putDefense).apply(service, a);
    });
    const d = await its(seq(5, 3, 4));
    expect(d).toMatchObject({ said: '[EXAMPLE] refused', ready: 'demon', weapons: [{ ammo: 3 }] });
    expect(await hp()).toBe(40);
  });
});

const setDefense = async (over: object) => { const ws = await world(); await writeJsonAtomic(wsPath(), { ...ws, defenses: ws.defenses!.map((d) => ({ ...d, ...over })) }, dir); };

describe('a grenade or rocket of a Defense against a shield (#525)', () => {
  const its = async (rounds: string, hp: number, rng: RngFn) => {
    await lab(node([{ name: LOBBER.name, weapons: [`Practice Grenade Launcher with 3 ${rounds}`] }]), DEMON);
    const { guard } = await fight();
    await service.withTurn(id, () => encounters.patch(id, guard, { shield: { current: hp, max: hp } }));
    await said(LOBBER.name, { triggered: true, target: 'Guard', dv: 13, interpose: true });
    await next(); await next(rng);
    return seen(LOBBER.name);
  };

  it('the shield is cover: it holds, or the whole damage goes through', async () => {
    expect((await its('Practice Rounds', 12, seq(5, 3, 4, 4))).said).toContain('16 vs 13 — HIT: Shield takes 11 (1 HP left) (2 left)');
    expect(row('Guard')!.hp!.current).toBe(20);
  });

  it('destroyed, it reaches them as well', async () => {
    expect((await its('Practice Rounds', 11, seq(5, 3, 4, 4))).said).toContain('HIT: Shield takes 11 and is destroyed | 11 damage, 11 to HP');
    expect(row('Guard')!.hp!.current).toBe(9);
  });

  it('without damage it is the GM\'s to settle', async () => {
    expect((await its('Venom Rounds', 11, seq(5))).said).toContain('does besides is yours to settle');
    expect(row('Guard')).toMatchObject({ hp: { current: 20 }, shield: { current: 11 } });
  });
});

describe('special ammunition', () => {
  const its = async (weapon: string, rng: RngFn, target = 'V') => {
    await lab(node([{ name: CARRIER.name, weapons: [weapon] }]), DEMON);
    const ids = await fight();
    await said(CARRIER.name, { triggered: true, target, dv: 13 });
    await next(); await next(rng);
    return { ...ids, d: await seen(CARRIER.name) };
  };
  const VENOM = 'Training Sidearm with 3 Venom Rounds';

  it('takes more armor with it when its text says so', async () => {
    const ws = await world();
    await writeJsonAtomic(wsPath(), { ...ws, character: { ...ws.character!, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 7, max: 7 } } } }, dir);
    await its('Training Sidearm with 3 Piercing Rounds', seq(5, 5, 4));
    expect((await world()).character).toMatchObject({ hp: { current: 38 }, armor: { body_sp: { current: 5 } } });
  });

  it('soft rounds leave the armor alone and nobody below 1 HP, without a Critical Injury', async () => {
    const ws = await world();
    await writeJsonAtomic(wsPath(), { ...ws, character: { ...ws.character!, hp: { current: 3, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 7, max: 7 } } } }, dir);
    await its('Training Sidearm with 3 Padded Rounds', seq(5, 5, 6, 6));
    expect((await world()).character).toMatchObject({ hp: { current: 1 }, armor: { body_sp: { current: 7 } }, critical_injuries: [] });
  });

  it('a poison: no damage, a check of the target, and dice straight to HP when it fails', async () => {
    const { d } = await its(VENOM, seq(5, 5, 3, 4)); // WILL 8 + 0 + 5 = 13: a tie does not beat the DV
    expect(await hp()).toBe(33);
    expect(d.said).toBe(`${VENOM} at V: 16 vs 13 — HIT: Grit 13 vs DV 13: 7 straight to HP (2 left)`);
    encounters.end(id);
  });

  it('beaten it does nothing; for a combatant without that STAT the GM settles it', async () => {
    expect((await its(VENOM, seq(5, 6))).d.said).toContain('Grit 14 vs DV 13: RESISTED');
    expect(await hp()).toBe(40);
    encounters.end(id);
    expect((await its(VENOM, seq(5), 'Guard')).d.said).toContain('Grit DV 13 or 2d6 straight to HP: yours to settle');
    expect(row('Guard')!.hp!.current).toBe(20);
  });
});

describe('during a run', () => {
  const held = async (...floors: object[]) => {
    await lab(node([walker(GUN)]), ...floors);
    await freshDive(service, dir, id, 'lab');
    if (floors.length === 0) await setRun({ floors: (await run()).floors.map((f) => (f.level === '2' ? { ...f, control: { by: 'runner', check: 12 } } : f)) });
  };

  it('the Demon attacks with a NET Action on its own Turn, and not twice in a Round', async () => {
    await held(DEMON);
    await said(WALKER, { triggered: true, target: 'V', dv: 13 });
    await service.endTurn(id, seq(5, 3, 4, 9, 2)); // the shot, then one Zap
    expect(await hp()).toBe(33);
    expect(await lines('DEFENSE')).toEqual([`DEFENSE: ${WALKER} is triggered`, `DEFENSE: ${WALKER}: ${GUN} at V: 16 vs 13 — HIT: 7 damage, 7 to HP (2 left)`]);
  });

  it('attacks in the next run too: that one counts its own Turns', async () => {
    await held(DEMON);
    await said(WALKER, { triggered: true, target: 'V', dv: 13 });
    await service.endTurn(id, seq(5, 3, 4, 9, 2));
    await service.jackOutUnsafe(id, seq(...Array(20).fill(2)));
    await freshDive(service, dir, id, 'lab');
    await service.endTurn(id, seq(5, 3, 4, 9, 2));
    expect((await lines('DEFENSE')).at(-1)).toContain('(1 left)');
  });

  it('one that can only watch takes no NET Action', async () => {
    await lab(node([walker('Observation camera')]), DEMON);
    await freshDive(service, dir, id, 'lab');
    await said(WALKER, { triggered: true, target: 'V' });
    await service.endTurn(id, seq(9, 2, 9, 2));
    expect(await lines('DEMON CONTROL')).toEqual([]);
    expect(await lines('DEMON ZAP')).toHaveLength(2);
  });

  it('switched off it starts no fight; it comes out when its Demon switches it on', async () => {
    await held(DEMON);
    await said(WALKER, { triggered: true, off: true, target: undefined });
    expect(encounters.getActive(id)).toBeNull();
    await service.endTurn(id, seq(9, 2));
    expect(row(WALKER)!.hp).toEqual({ current: 18, max: 18 });
    expect((await seen(WALKER)).off).toBeUndefined();
  });

  it('a full tracker does not stop the queue when a Demon switches one on; it comes out when there is room', async () => {
    await held(DEMON);
    await said(WALKER, { triggered: true, off: true });
    encounters.start(id, 'V');
    for (let n = 1; n < COMBATANT_LIMITS.combatants; n++) encounters.addNpc(id, { name: `N${n}`, hp_max: 5 });
    const turn = (await run()).turn_number;
    await service.endTurn(id, seq(9, 2));
    expect((await run()).turn_number).toBe(turn + 1);
    expect(await seen(WALKER)).toMatchObject({ said: 'Encounter is full' });
    await service.withTurn(id, () => encounters.remove(id, row('N1')!.id));
    await said(WALKER, { off: false, target: 'V', dv: 13 });
    expect(row(WALKER)).toBeDefined();
  });

  it('takes the node back and fires in the same Turn', async () => {
    await held(DEMON);
    await setRun({ floors: (await run()).floors.map((f) => (f.level === '2' ? { ...f, control: { by: 'runner', check: 12 } } : f)) });
    await said(WALKER, { triggered: true, target: 'V', dv: 13 });
    await service.endTurn(id, seq(8, 5, 3, 4, ...[9, 2]));
    expect((await run()).floors[1].control).toMatchObject({ by: GREMLIN.name });
    expect((await seen(WALKER)).said).toContain('HIT');
  });

  it('a second drone meets the armor the first one left', async () => {
    const ws = await world();
    await writeJsonAtomic(wsPath(), { ...ws, character: { ...ws.character!, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 4, max: 4 } } } }, dir);
    await lab(node([walker(GUN)]), node([walker(GUN)]), DEMON);
    await freshDive(service, dir, id, 'lab');
    for (const d of ['def-1-0', 'def-2-0']) await said(d, { triggered: true, target: 'V', dv: 13 });
    await service.endTurn(id, seq(5, 3, 4, 5, 3, 4)); // 7 - 4, then 7 - 3
    expect((await world()).character).toMatchObject({ hp: { current: 33 }, armor: { body_sp: { current: 2 } } });
  });

  it('the runner\'s own Skills when they use it; the order costs the NET Action, the attack nothing', async () => {
    await held();
    await service.operateNode(id, '2', WALKER, 'use');
    const d = await seen(WALKER);
    expect(d).toMatchObject({ controller: 'runner', ready: 'runner', combatant_id: row(WALKER)!.id });
    const guard = encounters.addNpc(id, { name: 'Guard', stats: { REF: 5 }, hp_max: 20 }).id;
    const left = (await run()).net_actions_remaining;
    const order = { combatantId: d.combatant_id!, targetId: guard, weapon: GUN, dv: 13, dodge: false, location: 'body' as const };
    const played = vi.spyOn(service, 'assertByPlayer').mockImplementationOnce(() => { throw new ConflictError(CONTROL_ERRORS.GM); }); // #557
    await refused(service.defenseAttack(id, order, seq()), CONTROL_ERRORS.GM);
    expect(played).toHaveBeenCalledWith(id);
    const { result, state } = await service.defenseAttack(id, order, seq(9, 3, 4));
    expect(result).toMatchObject({ attack: { stat: 7, skill: 0, rollResult: 16, hit: true }, hp_after: 13 });
    expect(state!.net_actions_remaining).toBe(left);
    expect(await lines('DEFENSE')).toEqual([`DEFENSE: ${WALKER}: ${GUN} at Guard: 16 vs 13 — HIT: 7 damage, 7 to HP (2 left)`]);
  });

  it('an attack that is due is lost when the order can no longer stand', async () => {
    await held();
    await service.operateNode(id, '2', WALKER, 'use');
    await service.jackOutUnsafe(id);
    expect((await seen(WALKER)).ready).toBeUndefined();
    await refused(service.defenseAttack(id, { combatantId: row(WALKER)!.id, targetId: row('V')!.id, weapon: GUN, dv: 13, dodge: false, location: 'body' }), DEFENSE_ERRORS.IDLE);
  });
});

describe('a countered drone', () => {
  it('attacks for the character\'s Agent with their Skills', async () => {
    await lab(node([walker(BLADE)]));
    await said(WALKER);
    expect((await service.defenseAction(id, 'lab', 'def-1-0', 'counter', seq(5))).countered).toBe(true);
    await service.defenseAction(id, 'lab', 'def-1-0', 'use');
    const guard = encounters.addNpc(id, { name: 'Guard', stats: { REF: 5, DEX: 4 }, hp_max: 20 }).id;
    const { result } = await service.defenseAttack(id, { combatantId: row(WALKER)!.id, targetId: guard, weapon: BLADE, dodge: false, location: 'body' }, seq(2, 9, 3, 4));
    expect(result).toMatchObject({ attack: { stat: 6, rollResult: 15 }, defense: { mode: 'opposed', total: 6 }, hp_after: 13 });
  });
});

describe('as a target', () => {
  const at = async (kind: 'ranged' | 'melee', rng: RngFn, dodge = false) => {
    const view = encounters.getActive(id)!;
    return combat.resolveAttack(id, { encounterId: view.id, attackerId: row('Guard')!.id, targetId: row(WALKER)!.id, attackKind: kind, location: 'body', weaponDamage: '2d6', weaponSkill: kind === 'ranged' ? 'Handgun' : undefined, ...(kind === 'ranged' ? atRange(13) : {}), dodge, modifiers: [] }, rng);
  };
  const facing = async (...floors: object[]) => {
    await lab(node([walker(GUN)]), ...floors);
    await said(WALKER, { triggered: true });
    encounters.addNpc(id, { name: 'Guard', stats: { REF: 5, DEX: 5 }, hp_max: 20 });
  };

  it('a Demon\'s defends with its Combat Number', async () => {
    await facing(DEMON);
    expect(await at('melee', seq(4, 9))).toMatchObject({ attack: { hit: false, rollResult: 14, dv: 15 }, defense: { mode: 'opposed', stat: 11, skill: 0, combat_number: true } });
    expect(await at('ranged', seq(2, 9, 3, 4), true)).toMatchObject({ attack: { hit: true, dv: 13 }, defense: { mode: 'dodge' } });
  });

  it('nobody\'s cannot dodge, and every Melee Attack hits it', async () => {
    await facing();
    expect(await at('melee', seq(2, 3, 4))).toMatchObject({ attack: { hit: true }, defense: { mode: 'none' }, hp_after: 11 });
    await refused(at('ranged', seq(), true), ENCOUNTER_ERRORS.DEFENDER_CANNOT_DODGE);
  });

  it('the character\'s defends with their Skills', async () => {
    await facing();
    await setDefense({ countered: true });
    expect(await at('melee', seq(4, 9, 3, 4))).toMatchObject({ attack: { hit: true, dv: 10 }, defense: { mode: 'opposed', stat: 6 } });
  });

  it('is hit by a shotgun shell like anybody else in front, and never fires one (#271)', async () => {
    await facing(DEMON);
    encounters.addNpc(id, { name: 'Bystander', hp_max: 20 });
    const shell = (attacker: string, targets: { id: string; dodge: boolean }[], rng: RngFn) => combat.areaAttack(id, {
      encounterId: encounters.getActive(id)!.id, attackerId: row(attacker)!.id, mode: 'shell', weaponName: SHOTGUN.name, targets,
    }, rng);
    const both = [{ id: row(WALKER)!.id, dodge: true }, { id: row('Bystander')!.id, dodge: false }];
    // attack 5 + 9 = 14; its Combat Number 11 + 2 = 13 does not reach it
    expect((await shell('Guard', both, seq(9, 2, 3, 3, 4))).targets).toMatchObject([
      { name: WALKER, defense: { combat_number: true, total: 13 }, hp_before: 18, hp_after: 8 }, { hp_after: 10 },
    ]);
    expect(row(WALKER)!.hp!.current).toBe(8);
    await refused(shell(WALKER, [both[1]], seq()), ENCOUNTER_ERRORS.DEFENSE_ATTACKS);
  });

  it('it never attacks through the Attack form\'s own route', async () => {
    await facing(DEMON);
    const view = encounters.getActive(id)!;
    await refused(combat.resolveAttack(id, { encounterId: view.id, attackerId: row(WALKER)!.id, targetId: row('Guard')!.id, attackKind: 'ranged', location: 'body', weaponDamage: '2d6', weaponSkill: 'Handgun', ...atRange(13), dodge: false, modifiers: [] }), ENCOUNTER_ERRORS.DEFENSE_ATTACKS);
  });
});

describe('a generated Architecture', () => {
  it('takes only Defenses the rulebook has from the model, two per node', async () => {
    let i = 0;
    const known = [WALKER, '[EXAMPLE] Swarm', '[EXAMPLE] Fixed Gun'];
    const levels = Array.from({ length: 12 }, (_, i) => [`${i + 1}`, `${i + 1}a`, `${i + 1}b`]).flat();
    complete.mockResolvedValue({ text: JSON.stringify(levels.map((level) => ({ level, controls: ['Door'], defenses: ['Invented', ...known] }))) });
    await service.generateArchitecture(id, 'basic', 'made', '[EXAMPLE] place', 12, (min, max) => min + (i++ % (max - min + 1)));
    const nodes = (await service.loadArchitecture(id, 'made'))!.filter((f) => f.floor_type === 'control_node');
    expect(nodes.length).toBeGreaterThan(0);
    for (const f of nodes) expect(f.defenses!.map((d) => [d.name, d.kind])).toEqual([[WALKER, 'active'], ['[EXAMPLE] Swarm', 'active']]);
  });
});
