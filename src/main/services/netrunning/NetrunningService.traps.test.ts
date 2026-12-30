// #584: Environmental Defenses: traps that hurt or injure whoever they catch (Core PDF p.216-217, p.375-376). Every name, layout and
// number here is invented [EXAMPLE] data.
import { DECK_ERRORS } from '../../../shared/netrunning/deck.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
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
import { NETRUN_ERRORS } from '../../../shared/netrunning/rules.js';
import { DEFENSE_ERRORS } from '../../../shared/netrunning/defenses.js';
import { COMBATANT_LIMITS, ENCOUNTER_ERRORS } from '../../../shared/combat/combatants.js';
import { SYNTHETIC_CORE, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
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
let campaigns: CampaignManager;
const complete = vi.fn();
let id: string;
const wsPath = () => path.join(dir, 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
const world = () => readJson<WorldState>(wsPath(), {} as WorldState, dir);
const run = async () => (await world()).netrun_state!;
const setRun = async (over: Partial<NetrunState>) => { const ws = await world(); await writeJsonAtomic(wsPath(), { ...ws, netrun_state: { ...ws.netrun_state!, ...over } }, dir); };
const refused = (p: Promise<unknown>, message: string, statusCode = 409) => expect(p).rejects.toMatchObject({ statusCode, message });
const seq = (...values: number[]): RngFn => () => { const v = values.shift(); if (v === undefined) throw new Error('rng exhausted'); return v; };
const armor = (current: number) => setCharacter({ armor: { head_sp: { current: 0, max: 0 }, body_sp: { current, max: 11 } } });
const sp = async () => ((await world()).character!.armor as { body_sp: { current: number } }).body_sp.current;
const injuries = async () => (await world()).character!.critical_injuries!;
const lines = async (start: string) => (await run()).encounter_log.filter((l) => l.startsWith(start));
const said = (defense: string, over: object = {}, rng?: RngFn) => service.setDefense(id, { architecture: 'lab', defense, ...over }, rng);
const seen = async (name: string) => (await service.getDefenses(id)).find((d) => d.name === name)!;

const counter = 'DV11 Electronics/Security Tech, 1 min to counter.';
const trap = (name: string, description: string) => ({ name: `[EXAMPLE] ${name}`, kind: 'environmental', data: '9HP', description: `${description} ${counter}` });
const FLOOR = trap('Live Floor', "Invented: 3d6 damage to the target's body, reduced by armor which it doesn't ablate. It bites again at the end of their next Turn.");
const BEAMS = trap('Beams', 'Invented: a touch is a hit in the body with a Heavy Melee Weapon. If perceived, crossed with a DV13 Twisting Check.');
const PIT = trap('Pit', "Invented: a DV12 Twisting Check keeps the target out. It may have 2d6 damage to the target's body, which is reduced by armor.");
const RODS = trap('Rods', 'Invented: 4d6 damage to their body, which is reduced by armor.');
const FLASH = trap('Flash', 'Invented: beat a DV 13 Grit/ Bearing Check or suffer the Dull Eye and Dull Ear Critical Injuries for the next minute.');
const GLUE = trap('Glue', 'Invented: it holds feet.');
const TRAPS = [FLOOR, BEAMS, PIT, RODS, FLASH, GLUE];
const CLUB = { ...SYNTHETIC_CORE.weapons[0] as object, name: 'Practice Club', damage: '3d6', melee_class: 'heavy' };
const injury = (name: string, roll: number) => ({ name, location: 'head', roll, effect: '[EXAMPLE] dulled', quick_fix: 'First Aid DV10', treatment: 'Paramedic DV13', death_save_penalty: 0 });
const DEMON = { type: 'demon', name: GREMLIN.name };
const node = (defenses: object[], dv = 9) => ({ type: 'control_node', name: '[EXAMPLE] Door', dv, defenses });
const lab = (...floors: object[]) => service.importArchitecture(id, 'lab', [{ type: 'empty' }, ...floors]);
const seenByGM = async (name: string) => (await service.getDefenses(id, true)).find((d) => d.name === name)!;
const row = (name: string) => encounters.getActive(id)?.combatants.find((c) => c.name === name);
const hp = async () => (await world()).character!.hp!.current;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'net-defenses-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaigns = new CampaignManager(db, dir);
  encounters = new EncounterService(db);
  writeSyntheticCore(path.join(dir, 'expansions'), {
    programs: [...SYNTHETIC_CORE.programs, GREMLIN] as never, 'net-architecture': [...SYNTHETIC_CORE['net-architecture'], ...TRAPS] as never,
    skills: [...SYNTHETIC_CORE.skills, { ...SYNTHETIC_CORE.skills[0] as object, name: 'Grit/Bearing', stat: 'WILL' }, { ...SYNTHETIC_CORE.skills[0] as object, name: 'Twisting', stat: 'DEX' }] as never,
    weapons: [...SYNTHETIC_CORE.weapons, CLUB] as never,
    'critical-injuries': [...SYNTHETIC_CORE['critical-injuries'].filter((i) => (i as { location: string; roll: number }).location !== 'head'), injury('Dull Eye', 4), injury('Dull Ear', 5)] as never,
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

const setRow = async (over: object) => { const ws = await world(); await writeJsonAtomic(wsPath(), { ...ws, defenses: ws.defenses!.map((d) => ({ ...d, ...over })) }, dir); };
const setCharacter = async (over: object) => { const ws = await world(); await writeJsonAtomic(wsPath(), { ...ws, character: { ...ws.character!, ...over } }, dir); };
const lapTo = async (name: string, rng?: RngFn) => {
  while (order()[(order().indexOf(active()!) + 1) % order().length] !== name) await next(seq());
  await next(rng);
};

/** V's sheet with a worn 11 SP jacket from the inventory; `sp`: what is left of it. */
const linked = () => {
  const [d, character] = [db.getDatabase(), randomUUID()];
  d.prepare("INSERT INTO characters (id, name, role, data, campaign_id, created_at, updated_at) VALUES (?, 'V', 'Netrunner', '{}', ?, 'now', 'now')").run(character, id);
  d.prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, acquired_at, equipped, slot)
    VALUES (?, ?, 'armor:x', '[EXAMPLE] Jacket', 'armor', '{"sp":11,"covers":["body"]}', 1, 'now', 1, 'body')`).run(randomUUID(), character);
  return { sp: () => (JSON.parse((d.prepare('SELECT item_data FROM character_inventory').get() as { item_data: string }).item_data) as { current_sp?: number }).current_sp ?? 11 };
};
const set = (t: { name: string }, targets: string[] | undefined, over: object = {}, rng?: RngFn) => said(t.name, { triggered: true, ...(targets ? { targets } : {}), ...over }, rng);
beforeEach(async () => { await lab(node([...TRAPS.slice(0, 5)]), node([GLUE])); });

describe('a trap hits whom the GM names', () => {
  it('waits while somebody says how they react to an enemy (#787), and goes off after that', async () => {
    const { guard, you } = await fight();
    await next(seq());
    encounters.setEnemyTurn(id, { id: randomUUID(), by: guard, round: 1, step: 'reaction', intent: { act: 'attack', target: you, kind: 'brawling', area: 'body', attacks: 1, line: 'A swing.' }, shot: 1, shots: [] });
    await set(RODS, ['V'], {}, seq());
    expect(await hp()).toBe(40);
    encounters.setEnemyTurn(id, null);
    await next(seq(3, 3, 3, 3));
    expect(await hp()).toBe(28);
  });

  it('damage goes against body armor and wears it down, without a Critical Injury for two 6s', async () => {
    await armor(11);
    encounters.start(id, 'V');
    await set(RODS, ['V'], {}, seq(6, 6, 5, 4));
    expect([await hp(), await sp(), await injuries()]).toEqual([30, 10, []]);
    expect(await seen(RODS.name)).toMatchObject({ said: 'V: 21 damage, 10 to HP' });
    expect(await seen(RODS.name)).not.toHaveProperty('triggered');
  });

  it('new damage ends a stabilization, and the trap says so (#535)', async () => {
    await setCharacter({ stabilized: true });
    encounters.start(id, 'V');
    await set(RODS, ['V'], {}, seq(1, 1, 1, 1));
    expect(await seen(RODS.name)).toMatchObject({ said: 'V: 4 damage, 4 to HP | no longer stabilized' });
    expect((await world()).character!.stabilized).toBeUndefined();
  });

  it('goes off in an open ambush too: a trap is no attack (#528)', async () => {
    const you = encounters.start(id, 'V').encounter.combatants[0].id;
    const guard = encounters.addNpc(id, { name: 'Guard', stats: { REF: 5 }, hp_max: 20 }).id;
    encounters.setAmbush(id, { ambushers: [guard], victims: [you], alarm: false, held: [guard], killed: [] });
    await set(RODS, ['V'], {}, seq(1, 1, 1, 1));
    expect(await hp()).toBe(36);
  });

  it('starts the fight when there is none, and gets no row of its own', async () => {
    await set(RODS, ['V'], {}, seq(1, 1, 1, 1));
    expect(encounters.getActive(id)!.combatants.map((c) => c.name)).toEqual(['V']);
    expect(await hp()).toBe(36);
  });

  it('the live floor leaves the armor as it is', async () => {
    await armor(4);
    encounters.start(id, 'V');
    await set(FLOOR, ['V'], {}, seq(3, 3, 3));
    expect([await hp(), await sp()]).toEqual([35, 4]);
  });

  it('somebody Mortally Wounded suffers nothing beyond the damage', async () => {
    await setCharacter({ hp: { current: 0, max: 40 } });
    encounters.start(id, 'V');
    await set(RODS, ['V'], {}, seq(6, 6, 5, 4));
    expect(await injuries()).toEqual([]);
    expect((await world()).character).not.toHaveProperty('death_save_penalty');
  });

  it('beams hit like the melee weapon of their class: half the armor, ablation and a Critical Injury', async () => {
    await armor(11);
    encounters.start(id, 'V');
    await set(BEAMS, ['V'], {}, seq(6, 6, 2, 3, 3));
    expect(await sp()).toBe(10);
    expect(await hp()).toBe(40 - (14 - 6) - 5);
    expect(await injuries()).toHaveLength(1);
    expect((await injuries())[0]).not.toHaveProperty('until');
  });

  it('beams somebody saw can be crossed with the check; a tie touches one', async () => {
    encounters.start(id, 'V');
    await set(BEAMS, ['V'], { perceived: true }, seq(8));
    expect(await hp()).toBe(40);
    expect(await seen(BEAMS.name)).toMatchObject({ said: 'V: Twisting 14 vs DV 13: SAFE' });
    await set(BEAMS, ['V'], { perceived: true }, seq(7, 1, 1, 1));
    expect(await hp()).toBe(37);
    await set(BEAMS, ['V'], {}, seq(1, 1, 1)); // what was perceived before says nothing now
    expect(await hp()).toBe(34);
  });

  it('a pit hurts only with spikes, and only who fell', async () => {
    encounters.start(id, 'V');
    await set(PIT, ['V'], {}, seq(2));
    expect(await seen(PIT.name)).toMatchObject({ said: 'V: Twisting 8 vs DV 12: CAUGHT, no damage' });
    await set(PIT, ['V'], { spikes: true }, seq(2, 5, 5));
    expect(await hp()).toBe(30);
    await set(PIT, ['V'], { spikes: true }, seq(9));
    expect(await hp()).toBe(30);
  });

  it('spikes and seen beams are forgotten when it is switched off and on again', async () => {
    encounters.start(id, 'V');
    await said(BEAMS.name, { triggered: true, perceived: true }, seq());
    await said(BEAMS.name, { off: true }, seq());
    await said(BEAMS.name, { off: false }, seq());
    await set(BEAMS, ['V'], {}, seq(1, 1, 1)); // no check
    expect(await hp()).toBe(37);
  });

  it('armor in the inventory and an NPC\'s count, and only what wears armor down does', async () => {
    const jacket = linked();
    encounters.start(id, 'V');
    encounters.addNpc(id, { name: 'Guard', stats: { REF: 5 }, hp_max: 20, armor: { body: { current: 4, max: 4 } } });
    await set(FLOOR, ['V', 'Guard'], {}, seq(6, 6, 3, 2, 2, 2));
    expect([await hp(), jacket.sp(), row('Guard')!.hp!.current, row('Guard')!.armor]).toMatchObject([36, 11, 18, { body: { current: 4 } }]);
    await set(RODS, ['V', 'Guard'], {}, seq(3, 3, 3, 4, 2, 2, 2, 2));
    expect([await hp(), jacket.sp(), row('Guard')!.hp!.current, row('Guard')!.armor]).toMatchObject([34, 10, 14, { body: { current: 3 } }]);
  });

  it('takes nobody whose sheet does not say how; the others go on', async () => {
    encounters.start(id, 'V');
    encounters.addNpc(id, { name: 'Blank', hp_max: 10 });
    await set(PIT, ['V', 'Blank'], { spikes: true }, seq(2, 5, 5));
    expect((await seen(PIT.name)).said).toBe('Blank: yours to settle | V: Twisting 8 vs DV 12: CAUGHT, 10 damage, 10 to HP');
  });

  it('works whoever controls it, not when it is off, and asks whom it caught', async () => {
    await freshDive(service, dir, id, 'lab');
    await said(RODS.name, { off: true });
    encounters.start(id, 'V');
    await set(RODS, ['V'], {}, seq());
    expect(await hp()).toBe(40);
    await said(RODS.name, { off: false }, seq());
    await set(RODS, undefined, {}, seq());
    await set(FLASH, undefined, {}, seq());
    expect(await seen(FLASH.name)).toMatchObject({ triggered: true, said: 'Triggered: say whom it catches' });
    await said(FLASH.name, { targets: ['V'] }, seq(9));
    expect((await lines('DEFENSE')).at(-1)).toBe(`DEFENSE: ${FLASH.name}: V: Grit/Bearing 17 vs DV 13: SAFE`);
  });

  it('one the app cannot read is the GM\'s to settle: no fight, whatever the fence says of targets', async () => {
    await set(GLUE, ['Nobody'], { spikes: true, perceived: true, off_it: ['Nobody'] }, seq());
    expect(await seen(GLUE.name)).toMatchObject({ triggered: true, said: 'The GM settles what it does' });
    expect(encounters.getActive(id)).toBeNull();
  });

  it('without the weapon class or the injury in the rulebook data nothing is guessed, and nobody rolls', async () => {
    encounters.start(id, 'V');
    const all = gds.getAll();
    vi.spyOn(gds, 'getAll').mockReturnValue({ ...all, weapons: [], 'critical-injuries': [] } as never);
    await set(BEAMS, ['V'], {}, seq());
    await set(FLASH, ['V'], {}, seq());
    expect((await seen(BEAMS.name)).said).toBe(ENCOUNTER_ERRORS.DEFENSE_WEAPON);
    expect((await seen(FLASH.name)).said).toBe(ENCOUNTER_ERRORS.TRAP_INJURY);
    expect([await hp(), await injuries()]).toEqual([40, []]);
  });
});

describe('a floor that goes on', () => {
  const on = async () => (await seen(FLOOR.name)).on;

  it('hits again at the end of the next Turn and of every one after it, not of the one it was stepped on in', async () => {
    await fight(); // V has the Turn
    await set(FLOOR, ['V', 'Guard'], {}, seq(1, 1, 1, 1, 1, 1));
    expect([await hp(), row('Guard')!.hp!.current, await on()]).toEqual([37, 17, ['V', 'Guard']]);
    await next(seq()); // V's own Turn ends
    expect(await hp()).toBe(37);
    await next(seq(1, 1, 2)); // Guard's ends
    expect(row('Guard')!.hp!.current).toBe(13);
    await next(seq(2, 2, 2));
    expect(await hp()).toBe(31);
    expect((await seen(FLOOR.name)).said).toBe('Again at the end of their Turn. V: 6 damage, 6 to HP');
  });

  it('a second trigger with the same names does not hit them once more; a new name is hit at once', async () => {
    await fight();
    await set(FLOOR, ['V'], {}, seq(1, 1, 1));
    await set(FLOOR, ['V'], {}, seq());
    await set(FLOOR, undefined, {}, seq());
    expect((await seen(FLOOR.name)).said).toBe('V: 3 damage, 3 to HP');
    await said(FLOOR.name, { targets: ['V', 'Guard'] }, seq(1, 1, 1));
    expect([await hp(), row('Guard')!.hp!.current, await on()]).toEqual([37, 17, ['V', 'Guard']]);
  });

  it('lets go of who got off, was taken out, or left the tracker; with nobody left it has stopped', async () => {
    const { guard } = await fight();
    await set(FLOOR, ['V', 'Guard'], {}, seq(1, 1, 1, 1, 1, 1));
    await said(FLOOR.name, { off_it: ['Somebody who left', 'V'] }, seq());
    expect(await seen(FLOOR.name)).toMatchObject({ triggered: true, on: ['Guard'] });
    await service.withTurn(id, () => encounters.patch(id, guard, { defeated: true }));
    expect(await on()).toBeUndefined();
    expect(await seen(FLOOR.name)).not.toHaveProperty('triggered');
    await set(FLOOR, ['V'], {}, seq(1, 1, 1));
    await said(FLOOR.name, { off_it: ['V'] }, seq());
    expect(await seen(FLOOR.name)).not.toHaveProperty('triggered');
    expect((await seen(FLOOR.name)).said).toBe('V: 3 damage, 3 to HP');
  });

  it('the next character of the campaign does not stand on it', async () => {
    await fight();
    await set(FLOOR, ['V', 'Guard'], {}, seq(1, 1, 1, 1, 1, 1));
    const next1 = { ...(await world()).character!, name: 'W', hp: { current: 40, max: 40 } };
    await campaigns.unassignCharacter(id);
    await campaigns.assignCharacter(id, next1 as never);
    expect((await world()).defenses!.find((d) => d.name === FLOOR.name)!.on).toHaveLength(1);
    await next(seq()); // the new character's Turn ends
    await next(seq(1, 1, 2)); // Guard's
    await next(seq());
    expect(await hp()).toBe(40);
    await set(FLOOR, undefined, { off: true }, seq());
    await set(FLOOR, undefined, { off: false }, seq());
    await set(FLOOR, [encounters.getActive(id)!.combatants.find((c) => c.kind === 'player')!.id], {}, seq(1, 1, 1));
    await campaigns.unassignCharacter(id);
    const left = (await world()).defenses!.find((d) => d.name === FLOOR.name)!;
    expect(left).not.toHaveProperty('on');
    expect(left).not.toHaveProperty('triggered');
  });

  it('two of the same name have to be told apart, also by who got off', async () => {
    const { guard } = await fight();
    encounters.addNpc(id, { name: 'Guard', stats: { REF: 5 }, hp_max: 20 }, seq(2));
    await set(FLOOR, [guard], {}, seq(1, 1, 1));
    await refused(said(FLOOR.name, { off_it: ['Guard'] }, seq()), NETRUN_ERRORS.RUNNER_NAMES);
    await said(FLOOR.name, { off_it: [guard] }, seq());
    expect(await on()).toBeUndefined();
  });

  it('named as caught and as off it in one fence: off it, and nobody is left', async () => {
    await fight();
    await set(FLOOR, ['V'], {}, seq(1, 1, 1));
    await said(FLOOR.name, { targets: ['V'], off_it: ['V'] }, seq());
    expect(await seen(FLOOR.name)).not.toHaveProperty('triggered');
    expect(await on()).toBeUndefined();
    await set(FLOOR, ['V'], { off_it: ['V'] }, seq());
    expect(await seen(FLOOR.name)).toMatchObject({ triggered: true, said: 'Triggered: say whom it catches' });
  });

  it('saying it is on when it is does not start it over', async () => {
    await fight();
    await set(FLOOR, ['V'], {}, seq(1, 1, 1));
    await said(FLOOR.name, { off: false }, seq());
    expect(await seen(FLOOR.name)).toMatchObject({ triggered: true, on: ['V'] });
  });

  it('somebody whose last Turn ends with being taken out is not hit again', async () => {
    const { you, guard } = await fight();
    await set(FLOOR, ['Guard'], {}, seq(1, 1, 1));
    expect(await next(seq())).toBe('Guard');
    await service.withTurn(id, () => encounters.patch(id, guard, { defeated: true }), seq());
    expect(row('Guard')!.hp!.current).toBe(17);
    expect((await seen(FLOOR.name)).said).toBe('Guard: 3 damage, 3 to HP');
    expect(encounters.getActive(id)!.active_combatant_id).toBe(you);
  });

  it.each([['off', { off: true }], ['triggered false', { triggered: false }]])('%s stops it', async (_name, over) => {
    await fight();
    await set(FLOOR, ['Guard'], {}, seq(1, 1, 1));
    await said(FLOOR.name, over, seq());
    expect(await on()).toBeUndefined();
    await next(seq());
    await next(seq());
    await said(FLOOR.name, { off: false }, seq());
    expect(await seen(FLOOR.name)).not.toHaveProperty('triggered');
  });

  it('tied to a row it stops when that row is shot down', async () => {
    await fight();
    const plate = encounters.addNpc(id, { name: 'Plate', hp_max: 9 }).id;
    await set(FLOOR, ['V'], { combatant: 'Plate' }, seq(1, 1, 1));
    expect(await on()).toEqual(['V']);
    expect(order()).toEqual(['V', 'Guard']); // the row has no Turn
    await service.withTurn(id, () => encounters.patch(id, plate, { hp_current: 0 }));
    expect(await seen(FLOOR.name)).toMatchObject({ destroyed: true });
    expect(await on()).toBeUndefined();
    await next(seq());
    await lapTo('V', seq());
    await next(seq());
    expect(await hp()).toBe(37);
  });

  it('the end of the fight ends it, and the next one starts without it', async () => {
    await fight();
    await set(FLOOR, ['V'], {}, seq(1, 1, 1));
    await service.endFight(id);
    expect((await world()).defenses![0]).not.toHaveProperty('on');
    encounters.start(id, 'V');
    expect(await seen(FLOOR.name)).not.toHaveProperty('triggered');
  });

  it('before Initiative there are no Turns; from Round 1 on nobody is left out', async () => {
    encounters.start(id, 'V');
    encounters.addNpc(id, { name: 'Guard', stats: { REF: 5 }, hp_max: 20 });
    await set(FLOOR, ['V'], {}, seq(1, 1, 1));
    expect((await seen(FLOOR.name)).said).toContain('Once Initiative is rolled');
    await roll();
    expect(active()).toBe('V');
    await next(seq(1, 1, 1));
    expect(await hp()).toBe(34);
  });

  it('in a run without Initiative the runner\'s own Turns count, before the new Round\'s attacks', async () => {
    await freshDive(service, dir, id, 'lab');
    encounters.start(id, 'V');
    await set(FLOOR, ['V'], {}, seq(1, 1, 1));
    await service.endTurn(id, seq()); // the Turn they stepped on it
    expect(await hp()).toBe(37);
    await service.endTurn(id, seq(1, 1, 1));
    expect(await hp()).toBe(34);
    expect((await lines('DEFENSE')).at(-1)).toBe(`DEFENSE: ${FLOOR.name}: V: 3 damage, 3 to HP`);
    await roll();
    await next(seq(1, 1, 1));
    expect(await hp()).toBe(31);
  });

  it('comes before what acts in the new Round, in a fight with Initiative too', async () => {
    await lab(node([FLOOR]), DEMON);
    await freshDive(service, dir, id, 'lab');
    const { you } = await (async () => { const v = encounters.start(id, 'V').encounter.combatants[0].id; await service.withTurn(id, () => encounters.rollInitiative(id, { playerRef: 8, playerTerms: [] }, seq(8)), seq(9, 2, 9, 2)); return { you: v }; })();
    expect(encounters.getActive(id)!.active_combatant_id).toBe(you);
    await set(FLOOR, ['V'], {}, seq(1, 1, 1));
    await next(seq(9, 2, 9, 2)); // the Turn they stepped on it, then two Zaps that miss
    await next(seq(1, 1, 1, 9, 2, 9, 2));
    expect(await hp()).toBe(34);
  });

  it('stepped on in a run before Initiative: from Round 1 on their first Turn counts', async () => {
    await freshDive(service, dir, id, 'lab');
    encounters.start(id, 'V');
    await set(FLOOR, ['V'], {}, seq(1, 1, 1));
    await roll(seq(8));
    await next(seq(1, 1, 1));
    expect(await hp()).toBe(34);
  });

  it('in a run without Initiative an NPC waits for it, and it says so', async () => {
    await freshDive(service, dir, id, 'lab');
    encounters.start(id, 'V');
    encounters.addNpc(id, { name: 'Guard', stats: { REF: 5 }, hp_max: 20 });
    await set(FLOOR, ['V'], {}, seq(1, 1, 1));
    expect((await seen(FLOOR.name)).said).not.toContain('Initiative');
    await set(FLOOR, ['Guard'], {}, seq(1, 1, 1));
    expect((await seen(FLOOR.name)).said).toContain('Once Initiative is rolled');
  });

  it('comes before what acts in the new Round', async () => {
    await lab(node([FLOOR]), DEMON);
    await freshDive(service, dir, id, 'lab');
    encounters.start(id, 'V');
    await set(FLOOR, ['V'], {}, seq(1, 1, 1));
    await service.endTurn(id, seq(9, 2, 9, 2));
    await service.endTurn(id, seq(1, 1, 1, 9, 2, 9, 2)); // the floor's dice first, then two Zaps that miss
    expect(await hp()).toBe(34);
  });

  it('a row of the rulebook that is gone stops it and says so', async () => {
    await fight();
    await set(FLOOR, ['Guard'], {}, seq(1, 1, 1));
    vi.spyOn(gds, 'getNetArchitecture').mockReturnValue([]);
    await next(seq());
    await next(seq());
    expect(await seen(FLOOR.name)).toMatchObject({ said: expect.stringContaining(DEFENSE_ERRORS.NO_EFFECT) as string });
    expect(await seen(FLOOR.name)).not.toHaveProperty('on');
  });
});

describe('Critical Injuries for a minute', () => {
  const names = async () => (await injuries()).map((i) => [i.name, i.until?.round]);

  it('come without Bonus Damage and go at the top of the Round a minute later, an NPC\'s too', async () => {
    const { guard } = await fight();
    await service.withTurn(id, () => encounters.patch(id, guard, { stats: { REF: 5, WILL: 3 } }));
    await set(FLASH, ['V', 'Guard'], {}, seq(2, 3));
    expect([await hp(), await names()]).toEqual([40, [['Dull Eye', 21], ['Dull Ear', 21]]]);
    expect(row('Guard')).toMatchObject({ hp: { current: 20 }, critical_injuries: [{ name: 'Dull Eye', treated: false }, { name: 'Dull Ear' }] });
    expect((await seen(FLASH.name)).said).toContain('Dull Eye, Dull Ear for a minute (until Round 21)');
    for (let i = 0; i < 39; i++) await next(seq());
    expect(encounters.getActive(id)!.round).toBe(20);
    expect(await names()).toHaveLength(2);
    await next(seq());
    expect(encounters.getActive(id)!.round).toBe(21);
    expect([await names(), row('Guard')!.critical_injuries]).toEqual([[], []]);
  });

  it('the end of the fight ends them, for good', async () => {
    encounters.start(id, 'V');
    await set(FLASH, ['V'], {}, seq(2));
    expect(await names()).toEqual([['Dull Eye', 21], ['Dull Ear', 21]]);
    await service.endFight(id);
    expect(await injuries()).toEqual([]);
    await refused(service.endFight(id), 'Encounter not found', 404);
  });

  it('a stored one with an empty end is a lasting one and blocks nothing', async () => {
    const own = { name: 'Dull Eye', effect: 'x', body_part: 'head' as const, treated: false, until: null };
    await setCharacter({ critical_injuries: [own] });
    await fight();
    await next(seq());
    await service.endFight(id);
    expect(await injuries()).toEqual([own]);
  });

  it('leave a lasting one alone, stand beside one that is treated, and start anew', async () => {
    const own = { name: 'Dull Eye', effect: 'x', body_part: 'head' as const, treated: false };
    await setCharacter({ critical_injuries: [own, { ...own, name: 'Dull Ear', treated: true }] });
    await fight();
    await set(FLASH, ['V'], {}, seq(2));
    expect((await seen(FLASH.name)).said).toContain('Dull Eye already, Dull Ear for a minute');
    expect(await names()).toEqual([['Dull Eye', undefined], ['Dull Ear', undefined], ['Dull Ear', 21]]);
    await next(seq()); await next(seq());
    await set(FLASH, ['V'], {}, seq(2));
    expect(await names()).toEqual([['Dull Eye', undefined], ['Dull Ear', undefined], ['Dull Ear', 22]]);
    await service.endFight(id);
    expect(await names()).toEqual([['Dull Eye', undefined], ['Dull Ear', undefined]]);
  });

  it('cannot be treated, and an hour or a restored snapshot does not keep them', async () => {
    encounters.start(id, 'V');
    await set(FLASH, ['V'], {}, seq(2));
    await refused(combat.treatInjury(id, { injuryName: 'Dull Eye', bodyPart: 'head', kind: 'quick_fix', skill: 'First Aid' }, seq(9)), DECK_ERRORS.TIME_IN_COMBAT, 409);
    encounters.end(id); // as a snapshot of the fight comes back after it
    await combat.passTime(id, 1);
    expect(await injuries()).toEqual([]);
    const old = { name: 'Dull Eye', effect: 'x', body_part: 'head' as const, treated: false, until: { encounter: 'gone', round: 30 } };
    await setCharacter({ critical_injuries: [old] });
    encounters.start(id, 'V');
    await set(RODS, ['V'], {}, seq(1, 1, 1, 1));
    expect(await injuries()).toEqual([]);
  });

  it('a full list is said, not thrown', async () => {
    await setCharacter({ critical_injuries: Array.from({ length: 22 }, (_, i) => ({ name: `Old ${i}`, effect: '', body_part: 'body', treated: false })) });
    encounters.start(id, 'V');
    await set(FLASH, ['V'], {}, seq(2));
    expect((await seen(FLASH.name)).said).toContain('Dull Eye: no more injuries can be noted');
    expect(await injuries()).toHaveLength(22);
  });

  it('an NPC without HP on its sheet can be stunned', async () => {
    encounters.start(id, 'V');
    const blank = encounters.addNpc(id, { name: 'Blank', stats: { WILL: 3 }, hp_max: 5 }).id;
    db.getDatabase().prepare('UPDATE encounter_combatants SET hp_max = NULL WHERE id = ?').run(blank);
    await set(FLASH, ['Blank'], {}, seq(3));
    expect(row('Blank')).toMatchObject({ hp: null, critical_injuries: [{ name: 'Dull Eye' }, { name: 'Dull Ear' }] });
  });
});
