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
import { FIRE_ERRORS } from '../../../shared/combat/fireModes.js';
import { AIM_ERRORS } from '../../../shared/combat/aimedShot.js';
import { NETRUN_ERRORS } from '../../../shared/netrunning/rules.js';
import { GRAPPLE_ERRORS } from '../../../shared/combat/grapple.js';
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
  { ...SYN_AMMO, name: 'Practice Ammunition', effect: 'An invented shell with no special features.' },
  { ...SYN_AMMO, name: 'Piercing Rounds', effect: 'An invented round. Hits ablate armor by 2 instead of 1.' },
  { ...SYN_AMMO, name: 'Padded Rounds', effect: 'Invented: it cannot cause a Critical Injury, it cannot ablate armor, and a target is left at 1 HP.' },
  { ...SYN_AMMO, name: 'Blazing Ammunition', effect: 'Invented: damage through armor will ignite the target. Until an Action puts it out, they take 2 damage directly to their HP whenever they end their Turn.' },
  { ...SYN_AMMO, name: 'Onion Rounds', effect: 'Invented: they deal no damage. Anyone with meat eyes must beat a DV13 Grit Check. Anyone who fails suffers the Blurred Sight Critical Injury for the next minute.' },
  { ...SYN_AMMO, name: 'Odd Rounds', effect: 'Invented: they hum.' },
  { ...SYN_AMMO, name: 'Venom Rounds', effect: 'Invented: they deal no damage. The target must beat a DV13 Grit Check. Anyone who fails is dealt 2d6 damage directly to their HP.' },
  { ...SYN_AMMO, name: 'Pulse Rounds', effect: 'Invented: they deal no damage. The target must beat a DV13 Grit Check. If they fail, the GM chooses 2 pieces of their cyberware or carried electronics to become inoperable for 1 minute.' },
];
const CARRIER = {
  name: '[EXAMPLE] Carrier', kind: 'active', data: '5 MOVE•20HP',
  description: 'Equipped with 1 of the following: • Training Sidearm with 3 Piercing Rounds • Training Sidearm with 3 Padded Rounds • Training Sidearm with 3 Venom Rounds • Training Sidearm with 3 Pulse Rounds • Training Sidearm with 3 Blazing Rounds • [EXAMPLE] Boomstick with 2 Practice Shells DV11 Electronics/Security Tech to counter',
};
const TWIN = { ...CARRIER, name: '[EXAMPLE] Twin', description: CARRIER.description.replace('with 1 of', 'with 2 of') };
const SHOTGUN = { ...SYN_WEAPON_PISTOL, name: '[EXAMPLE] Boomstick', skill: 'Shoulder Arms', ammo_type: 'slug', alt_fire: { shotgun_shell: true } };
const TORCH = { ...SHOTGUN, name: '[EXAMPLE] Torch', type: 'exotic', skill: 'Heavy Weapons', alt_fire: undefined, counterpart: SHOTGUN.name, burns: 4, no_critical_injury: true };
const NEST = {
  name: '[EXAMPLE] Nest', kind: 'emplaced', data: 'Combat Number 14•20HP',
  description: 'Most Ranged Weapons can be installed as one, equipped with 1 of the following: • Training Sidearm with 3 Practice Rounds DV11 Electronics/Security Tech to counter',
};
const LOBBER = {
  name: '[EXAMPLE] Lobber', kind: 'active', data: '5 MOVE•20HP',
  description: 'Equipped with 1 of the following: • Practice Grenade Launcher with 3 Practice Rounds • Practice Grenade Launcher with 3 Venom Rounds • Practice Grenade Launcher with 3 Odd Rounds • Practice Grenade Launcher with 3 Onion Rounds DV11 Electronics/Security Tech to counter',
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
    weapons: [...SYNTHETIC_CORE.weapons, SHOTGUN, TORCH, { ...SYN_WEAPON_PISTOL, name: 'Practice Grenade Launcher', damage: '3d6' }] as never, programs: [...SYNTHETIC_CORE.programs, GREMLIN] as never, ammunition: AMMO as never, 'net-architecture': [...SYNTHETIC_CORE['net-architecture'], CARRIER, TWIN, LOBBER, NEST] as never,
    'critical-injuries': SYNTHETIC_CORE['critical-injuries'].map((r) => ((r as { location: string; roll: number }).location === 'head' && (r as { roll: number }).roll === 2 ? { ...r as object, name: 'Blurred Sight' } : r)) as never,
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
    const { result } = await service.defenseAttack(id, attack, seq(5, 1, 2));
    expect(result).toMatchObject({ attack: { hit: true, rollResult: 16 }, hp_after: 37 });
    expect(result).not.toHaveProperty('fumble'); // #599: only of the roll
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
    await said(LOBBER.name, { triggered: true, targets: [{ name: 'Guard', interpose: true }], dv: 13 });
    await next(); await next(rng);
    return seen(LOBBER.name);
  };

  it('the shield is cover: it holds, or the whole damage goes through', async () => {
    expect((await its('Practice Rounds', 12, seq(5, 3, 4, 4))).said).toContain('16 vs 13 — HIT. Guard: Shield holds (2 left)');
    expect(row('Guard')!.shield).toMatchObject({ current: 1 });
    expect(row('Guard')!.hp!.current).toBe(20);
  });

  it('destroyed, it reaches them as well', async () => {
    expect((await its('Practice Rounds', 11, seq(5, 3, 4, 4))).said).toContain('Guard: Shield is destroyed, 11 to HP');
    expect(row('Guard')!.hp!.current).toBe(9);
  });

  it('without damage it is the GM\'s to settle', async () => {
    expect((await its('Venom Rounds', 11, seq(5))).said).toContain('Guard: yours to settle');
    expect(row('Guard')).toMatchObject({ hp: { current: 20 }, shield: { current: 11 } });
  });
});

describe('a Defense that hits an area (#773)', () => {
  const grenades = (rounds = 'Practice Rounds') => `Practice Grenade Launcher with 3 ${rounds}`;
  /** V has the Turn, the Defense is next but one. */
  const ready = async (name: string, weapon: string, over: object, floors: object[] = [DEMON]) => {
    await lab(node([{ name, weapons: [weapon] }]), ...floors);
    const ids = await fight();
    await said(name, { triggered: true, ...over });
    return ids;
  };
  const its = async (name: string, rng: RngFn) => { await next(); await next(rng); return seen(name); };
  const blast = () => encounters.getActive(id)!.blast;

  it('one roll against the square, one roll of the damage for everybody in it, each with their own armor and injury', async () => {
    await ready(LOBBER.name, grenades(), { targets: ['V', 'Guard'], dv: 13 });
    const d = await its(LOBBER.name, seq(5, 6, 6, 1, 1, 2, 1, 2)); // 11 + 5; 13; an injury each
    expect(d).toMatchObject({ weapons: [{ ammo: 2, area: 'blast' }] });
    expect(d.said).toContain('16 vs 13 — HIT. V: 18 to HP');
    expect([await hp(), row('Guard')!.hp!.current]).toEqual([40 - 18, 20 - 18]);
    expect([(await world()).character!.critical_injuries!.length, row('Guard')!.critical_injuries.length]).toEqual([1, 1]);
    expect(blast()).toBeNull();
  });

  it('names both injuries of somebody Mortally Wounded that double sixes hit (#530)', async () => {
    await ready(LOBBER.name, grenades(), { targets: ['Guard'], dv: 13 });
    encounters.patch(id, row('Guard')!.id, { hp_current: 0 });
    const { said: line } = (await its(LOBBER.name, seq(5, 6, 6, 1, 1, 1, 1, 2)))!;
    const names = row('Guard')!.critical_injuries.map((i) => i.name);
    expect(names).toHaveLength(2);
    expect(line).toContain(`Critical Injury: ${names.join(', ')}`);
  });

  it('says the side of an injury and what fell because of it (#533)', async () => {
    const all = gds.getAll();
    vi.spyOn(gds, 'getAll').mockReturnValue({ ...all, 'critical-injuries': (all['critical-injuries'] as object[]).map((i) => ({ ...i, name: 'Broken Arm', effect: "The Broken Arm cannot be used. You drop any items in that arm's hand immediately." })) } as never);
    await ready(LOBBER.name, grenades(), { targets: [{ name: 'Guard', interpose: false }], dv: 13 });
    encounters.patch(id, row('Guard')!.id, { shield: { current: 5, max: 5 } });
    encounters.setShield(id, row('Guard')!.id, true);
    vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation((buf) => { (buf as Uint8Array).fill(0); return buf; });
    const { said: line } = (await its(LOBBER.name, seq(5, 6, 6, 1, 1, 2)))!;
    expect(line).toContain(`Critical Injury: Broken Arm (left) (Drops: ${row('Guard')!.shield!.name})`);
    expect(row('Guard')!.shield).toMatchObject({ in_hand: false });
  });

  it('asks who is there before each attack, the DV of the square, and what each does about it', async () => {
    await ready(LOBBER.name, grenades(), {});
    expect((await its(LOBBER.name, seq())).said).toBe('Its attack is due: say who is in its area');
    await said(LOBBER.name, { targets: ['Guard'] });
    await next(); await next(); await next();
    expect((await seen(LOBBER.name)).said).toBe('Its attack is due: say the DV to hit the square it aims at');
    await service.withTurn(id, () => encounters.patch(id, row('Guard')!.id, { shield: { current: 5, max: 5 } }));
    await said(LOBBER.name, { dv: 13 });
    await next(); await next(); await next();
    expect((await seen(LOBBER.name)).said).toBe('Its attack is due: say of everybody in the area whether they dodge, are in cover or put a shield in the way');
    await said(LOBBER.name, { targets: [{ name: 'Guard', cover_hp: 30 }] });
    await next(); await next(); await next(seq(5, 3, 4, 4));
    expect((await seen(LOBBER.name)).said).toContain('Guard: the cover holds');
    expect(row('Guard')!.hp!.current).toBe(20);
    await next(); await next(); await next();
    expect((await seen(LOBBER.name)).said).toBe('Its attack is due: say who is in its area'); // who was there says nothing about the next one
    expect((await service.getDefenses(id)).every((d) => d.aim === undefined)).toBe(true);
    expect((await service.getDefenses(id, true))[0].aim).toEqual({ dv: 13 });
  });

  it('a miss spends the round and goes off where the GM says; until then no other blast', async () => {
    const { you } = await ready(LOBBER.name, grenades(), { targets: ['Guard'], dv: 25 });
    const d = await its(LOBBER.name, seq(5));
    expect(d).toMatchObject({ said: expect.stringContaining('16 vs 25 — MISS, but it goes off: the GM says where'), weapons: [{ ammo: 2 }] });
    expect(blast()).toMatchObject({ attacker: LOBBER.name, weapon: grenades(), total: 16 });
    await said(LOBBER.name, { targets: ['Guard'] });
    await next(); await next(); await next(seq());
    expect((await seen(LOBBER.name)).said).toContain('a blast that missed is still to go off');
    await refused(service.defenseAttack(id, { combatantId: row(LOBBER.name)!.id, weapon: grenades(), dv: 13, dodge: false, location: 'body', targets: [{ id: you, dodge: false }] }, seq()), FIRE_ERRORS.BLAST_WAITS);
    const placed = await combat.placeBlast(id, blast()!.id, [{ id: you, dodge: false }], seq(3, 4, 4));
    expect(placed).toMatchObject({ placed: true, targets: [{ name: 'V', hp_after: 29 }] });
    expect(blast()).toBeNull();
  });

  it('its own shell or grenade is dodged like any other: higher than the attack for a blast, a tie is enough for a shell', async () => {
    const quick = async (weapon: string, over: object, rng: RngFn) => {
      await lab(node([{ name: NEST.name, weapons: [weapon] }]));
      const { guard } = await fight();
      encounters.end(id);
      expect(guard).toBeTruthy();
      encounters.start(id, 'V');
      encounters.addNpc(id, { name: 'Dancer', stats: { REF: 8, DEX: 8 }, skills: { Evasion: 4 }, hp_max: 20 });
      await service.withTurn(id, () => encounters.rollInitiative(id, { playerRef: 8, playerTerms: [] }, seq(9, 2)), seq());
      await said(NEST.name, { triggered: true, targets: [{ name: 'Dancer', dodge: true }], ...over });
      await next(rng); // on its own place, after V
      const d = await seen(NEST.name);
      encounters.end(id);
      return d;
    };
    expect((await quick('[EXAMPLE] Boomstick with 4 Practice Shells', {}, seq(5, 7, 1, 1, 1))).said).toContain('19 vs 13 — HIT. Dancer: out of the way'); // 14 + 5; 12 + 7
    expect((await quick(grenades(), { dv: 13 }, seq(5, 7, 3, 4, 4))).said).toContain('19 vs 13 — HIT. Dancer: 11 to HP');
  });

  it('a shell has the DV and the dice of a shell, hits nobody in cover, and is spent on a miss', async () => {
    await ready(CARRIER.name, '[EXAMPLE] Boomstick with 2 Practice Shells', { targets: ['V', { name: 'Guard', cover_hp: 5 }] });
    const d = await its(CARRIER.name, seq(5, 3, 4, 5));
    expect(d.said).toBe('[EXAMPLE] Boomstick with 2 Practice Shells: 16 vs 13 — HIT. V: 12 to HP (1 left)');
    expect([await hp(), row('Guard')!.hp!.current]).toEqual([28, 20]);
    await said(CARRIER.name, { targets: ['V'] });
    await next(); await next(); await next(seq(2));
    expect(await seen(CARRIER.name)).toMatchObject({ said: expect.stringContaining('MISS (0 left)'), weapons: [{ ammo: 0, area: 'shell' }] });
    expect(blast()).toBeNull();
  });

  it('a gun loaded with shells it cannot fire is no weapon', async () => {
    await expect(lab(node([{ name: NEST.name, weapons: ['Training Sidearm with 3 Practice Shells'] }]))).rejects.toMatchObject({ statusCode: 400 });
  });

  it('for a character who runs it with their own Skills, and it asks the form for everybody in the area', async () => {
    const { you, guard } = await ready(LOBBER.name, grenades('Odd Rounds'), {}, []);
    await setDefense({ countered: true });
    await service.defenseAction(id, 'lab', 'def-1-0', 'use');
    const combatantId = row(LOBBER.name)!.id;
    const attack = { combatantId, weapon: grenades('Odd Rounds'), dv: 13, dodge: false, location: 'body' as const };
    await refused(service.defenseAttack(id, { ...attack, targetId: guard }, seq()), DEFENSE_ERRORS.AREA_TARGETS, 400);
    await refused(service.defenseAttack(id, { ...attack, location: 'head', targets: [] }, seq()), AIM_ERRORS.AREA_ATTACK, 400);
    await refused(service.defenseAttack(id, { ...attack, dv: undefined, targets: [] }, seq()), 'dv is required for ranged attacks', 400);
    const { result, defenses } = await service.defenseAttack(id, { ...attack, targets: [{ id: guard, dodge: false }, { id: you, dodge: false, cover_hp: 5 }] }, seq(7, 1, 2, 3)); // REF 7 + 7
    expect(result).toMatchObject({ area: 'blast', attack: { stat: 7, rollResult: 14 }, damage_rolls: [1, 2, 3], ammo: { name: 'Odd Rounds', gm: true, left: 2 }, targets: [{ hp_after: 14 }, { cover: { hp: 5, left: 0 }, hp_after: 34 }] });
    expect(defenses[0].said).toContain('What Odd Rounds does besides is yours to settle');
    expect(defenses[0].ready).toBeUndefined();
  });

  it('the newer word says which attack it is: one target takes the place of an area that waited, and the other way round', async () => {
    const [shells, gun] = ['[EXAMPLE] Boomstick with 2 Practice Shells', 'Training Sidearm with 3 Blazing Rounds'];
    await lab(node([{ name: TWIN.name, weapons: [shells, gun] }]), DEMON);
    await fight();
    await said(TWIN.name, { triggered: true, targets: ['V'] });
    await said(TWIN.name, { target: 'Guard', dv: 13 });
    expect((await its(TWIN.name, seq(5, 1, 2))).said).toContain(gun);
    expect([await hp(), row('Guard')!.hp!.current]).toEqual([40, 17]);
    await said(TWIN.name, { target: 'Guard', dv: 13, weapon: gun });
    await said(TWIN.name, { targets: ['V'] });
    await next(); await next(); await next(seq(5, 3, 4, 5));
    expect((await seen(TWIN.name)).said).toContain(`${shells}: 16 vs 13 — HIT. V: 12 to HP`);
    await said(TWIN.name, { targets: ['V'], weapon: shells });
    await said(TWIN.name, { target: 'Guard', dv: 13 }); // the same target as before
    await next(); await next(); await next(seq(5, 1, 1));
    expect((await seen(TWIN.name)).said).toContain(gun);
  });

  it('an Agent runs it with the Skills of its owner; a shell hits somebody', async () => {
    const shells = '[EXAMPLE] Boomstick with 2 Practice Shells';
    const { guard } = await ready(CARRIER.name, shells, {}, []);
    await setDefense({ countered: true });
    await service.defenseAction(id, 'lab', 'def-1-0', 'use');
    const attack = { combatantId: row(CARRIER.name)!.id, weapon: shells, dodge: false, location: 'body' as const };
    await refused(service.defenseAttack(id, { ...attack, targets: [] }, seq()), FIRE_ERRORS.TARGETS, 400);
    expect((await seen(CARRIER.name)).weapons).toMatchObject([{ ammo: 2 }]);
    const { result } = await service.defenseAttack(id, { ...attack, targets: [{ id: guard, dodge: false }] }, seq(9, 1, 1, 2));
    expect(result).toMatchObject({ area: 'shell', attack: { stat: 7, rollResult: 16, dv: 13 }, targets: [{ hp_after: 16 }] });
  });

  it('a weapon for one target takes no list of them', async () => {
    const { you } = await ready(WALKER, GUN, { target: 'V' });
    await refused(said(WALKER, { targets: ['V'] }), DEFENSE_ERRORS.NO_AREA, 400);
    await its(WALKER, seq());
    await refused(service.defenseAttack(id, { combatantId: row(WALKER)!.id, weapon: GUN, dv: 13, dodge: false, location: 'body', targets: [{ id: you, dodge: false }] }, seq()), DEFENSE_ERRORS.NO_AREA, 400);
  });

  it('whoever does two things at once is refused, and a name nobody has', async () => {
    await ready(LOBBER.name, grenades(), {});
    await refused(said(LOBBER.name, { targets: [{ name: 'Guard', dodge: true, cover_hp: 4 }] }), SHIELD_ERRORS.NOT_BOTH, 400);
    await expect(said(LOBBER.name, { targets: ['Nobody'] })).rejects.toMatchObject({ statusCode: 404 });
  });

  describe('teargas and the like', () => {
    it('no damage: whoever fails the check sees badly for a minute, without the Bonus Damage', async () => {
      await ready(LOBBER.name, grenades('Onion Rounds'), { targets: ['V', 'Guard'], dv: 13 });
      const d = await its(LOBBER.name, seq(5, 5)); // WILL 8 + 5: a tie does not beat the DV
      expect(d.said).toContain('Guard: Grit DV 13 or Blurred Sight for a minute: yours to settle'); // no WILL on its sheet
      expect(d.said).toContain('V: Grit 13 vs DV 13: Blurred Sight for a minute');
      expect((await world()).character).toMatchObject({ hp: { current: 40 }, critical_injuries: [{ name: 'Blurred Sight', until: { round: 22 } }] });
    });
    it('beaten, or without an eye of flesh, nothing', async () => {
      await ready(LOBBER.name, grenades('Onion Rounds'), { targets: ['V'], dv: 13 });
      expect((await its(LOBBER.name, seq(5, 6))).said).toContain('RESISTED');
      vi.spyOn((service as unknown as { combatService: { hasMeatEye: () => boolean } }).combatService, 'hasMeatEye').mockReturnValue(false);
      await said(LOBBER.name, { targets: ['V'] });
      await next(); await next(); await next(seq(5));
      expect((await seen(LOBBER.name)).said).toContain('V: no eye of flesh: nothing happens');
      expect((await world()).character!.critical_injuries).toEqual([]);
    });
  });

  describe('fire', () => {
    const FLAMES = '[EXAMPLE] Torch with 4 Blazing Shells';
    it('the weapon says how much and that it wounds nobody critically; only damage through armor ignites', async () => {
      await ready(NEST.name, FLAMES, { targets: ['V', 'Guard'] }, []);
      await service.withTurn(id, () => encounters.patch(id, row('Guard')!.id, { armor: { head: { current: 0, max: 0 }, body: { current: 18, max: 18 } } }));
      await next(seq(5, 6, 6, 5)); // on its own place, after V
      expect((await seen(NEST.name)).said).toContain('V: 17 to HP, on fire (4 each Turn)');
      expect((await world()).character).toMatchObject({ hp: { current: 23 }, critical_injuries: [] });
      expect([encounters.getActive(id)!.combatants.find((c) => c.kind === 'player')!.burning, row('Guard')!.burning]).toEqual([4, null]);
    });

    const alight = async (who: string) => {
      await ready(CARRIER.name, 'Training Sidearm with 3 Blazing Rounds', { target: who, dv: 13 });
      const d = await its(CARRIER.name, seq(5, 1, 2));
      await said(CARRIER.name, { off: true }); // one shot is enough
      return d;
    };
    it('burns at the end of each own Turn, straight to HP, until an Action puts it out', async () => {
      expect((await alight('V')).said).toContain('on fire: 2 straight to HP at the end of each of their Turns');
      expect(await hp()).toBe(37);
      while (active() !== 'V') await next();
      expect(await hp()).toBe(37);
      await next();
      expect(await hp()).toBe(35);
      while (active() !== 'V') await next();
      expect(await service.extinguishFire(id)).toBeNull(); // nobody is in the NET
      await next();
      expect(await hp()).toBe(35);
      await refused(service.extinguishFire(id), NETRUN_ERRORS.NO_FIRE);
    });
    it('an NPC puts itself out with its Action, once, and a worse fire takes the place of a lesser one', async () => {
      await alight('Guard');
      const guard = row('Guard')!.id;
      encounters.ignite(id, guard, 4);
      encounters.ignite(id, guard, 2);
      expect(row('Guard')).toMatchObject({ burning: 4, hp: { current: 17 } });
      while (active() !== 'Guard') await next();
      expect(encounters.putOut(id, guard)).toMatchObject({ burning: null, turn_action: { more: false } });
      expect(() => encounters.putOut(id, guard)).toThrow(GRAPPLE_ERRORS.NOT_BURNING);
      await next();
      expect(row('Guard')!.hp!.current).toBe(17);
    });
    it('goes out with the fight', async () => {
      await alight('Guard');
      encounters.end(id);
      await fight();
      expect(encounters.getActive(id)!.combatants.every((c) => c.burning === null)).toBe(true);
    });
    it('a Defense burns too', async () => {
      await ready(WALKER, GUN, {});
      encounters.ignite(id, row(WALKER)!.id, 3);
      expect(() => encounters.putOut(id, row(WALKER)!.id)).toThrow(GRAPPLE_ERRORS.NO_CREW);
      while (active() !== WALKER) await next();
      expect(row(WALKER)!.hp!.current).toBe(18);
      await next();
      expect(row(WALKER)!.hp!.current).toBe(15);
    });
    it('together with a burning cyberdeck only the worse one hurts', async () => {
      await alight('V');
      await freshDive(service, dir, id, 'lab');
      await setRun({ active: false, status_effects: [{ type: 'cyberdeck_fire', value: 3, source: '[EXAMPLE]' }] as never });
      while (active() !== 'V') await next();
      const before = await hp();
      await next();
      expect(before - await hp()).toBe(3);
      while (active() !== 'V') await next();
      await service.extinguishFire(id);
      const out = await hp();
      await next();
      expect(await hp()).toBe(out);
    });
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

  it('an EMP round leaves pieces to pick (#601)', async () => {
    const { d } = await its('Training Sidearm with 3 Pulse Rounds', seq(5, 5));
    expect(d.said).toContain('2 piece(s) of cyberware or electronics out of order for a minute');
    expect(row('V')!.outage).toMatchObject([{ pieces: 2 }]);
    expect(await hp()).toBe(40);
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
    expect(played).toHaveBeenCalledWith(id, expect.anything());
    const { result, state } = await service.defenseAttack(id, order, seq(9, 3, 4));
    expect(result).toMatchObject({ attack: { stat: 7, skill: 0, rollResult: 16, hit: true }, hp_after: 13 });
    expect(state!.net_actions_remaining).toBe(left);
    expect(await lines('DEFENSE')).toEqual([`DEFENSE: ${WALKER}: ${GUN} at Guard: 16 vs 13 — HIT: 7 damage, 7 to HP (2 left)`]);
  });

  it('whoever runs it is held back by a Facedown they lost to the target (#626)', async () => {
    await held();
    await service.operateNode(id, '2', WALKER, 'use');
    const guard = encounters.addNpc(id, { name: 'Guard', stats: { REF: 5 }, hp_max: 20 }).id;
    encounters.facedowns.write(id, { fears: [{ id: 'f', by: 'player', name: 'Guard', row: guard, at: '2026-01-01' }] });
    const { result } = await service.defenseAttack(id, { combatantId: row(WALKER)!.id, targetId: guard, weapon: GUN, dv: 13, dodge: false, location: 'body' }, seq(5));
    expect(result.attack).toMatchObject({ rollResult: 10, applied_modifiers: [{ source: 'fear', value: -2 }] });
  });

  it('the Critical Injuries of whoever runs it count, in its attack and its defense (#532)', async () => {
    await held();
    await service.operateNode(id, '2', WALKER, 'use');
    const effect = '-4 to Ranged Attacks & Perception Checks involving vision.';
    const ws = await world();
    const injury = (name: string, text: string) => ({ name, effect: text, body_part: 'head', treated: false });
    await writeJsonAtomic(wsPath(), { ...ws, character: { ...ws.character!, critical_injuries: [injury('Eye', effect), injury('Bruise', '-2 to all Actions.')] } }, dir);
    const guard = encounters.addNpc(id, { name: 'Guard', stats: { REF: 5, DEX: 5 }, hp_max: 20 }).id;
    const { result } = await service.defenseAttack(id, { combatantId: row(WALKER)!.id, targetId: guard, weapon: GUN, dv: 13, dodge: false, location: 'body' }, seq(5));
    expect(result.attack).toMatchObject({ rollResult: 6, applied_modifiers: [{ source: 'injury', label: 'Eye', value: -4 }, { source: 'injury', label: 'Bruise', value: -2 }] });
    const blow = await combat.resolveAttack(id, { encounterId: encounters.getActive(id)!.id, attackerId: guard, targetId: row(WALKER)!.id, attackKind: 'melee', location: 'body', weaponDamage: '2d6', dodge: false, modifiers: [] }, seq(5, 9, 3, 3));
    expect(blow.defense).toMatchObject({ mode: 'opposed', applied_modifiers: [{ source: 'injury', label: 'Bruise', value: -2 }] });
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
