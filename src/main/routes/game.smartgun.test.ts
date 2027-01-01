// #605: a Smartgun Link, a scope and a weapon with a link of its own, through the real app and SQLite (Core Rulebook PDF p.116, p.345, p.349,
// p.367). Invented [EXAMPLE] weapons and numbers; the wording is the one the app reads.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, characterManager, combatService, db, gameDataService, inventoryService } from '../server.js';
import { updateJson } from '../utils/json.js';
import { getDataDir } from '../utils/dataDir.js';
import { atDv, SYN_RANGE_TABLE, SYNTHETIC_CORE, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { EXOTIC_ERRORS } from '../../shared/combat/exoticRules.js';
import { FIT_ERRORS } from '../../shared/data/attachments.js';
import { CYBERWEAPON_ERRORS } from '../../shared/data/cyberweapon.js';
import { cachedCyberwareLookup } from '../../shared/data/cyberwareInstall.js';
import { WORN_ERRORS } from '../../shared/data/wornHosts.js';
import { projectInventoryForGM } from '../services/chat/inventoryProjection.js';
import { DECK_ERRORS } from '../../shared/netrunning/deck.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';
import type { CombatStatus, EncounterView } from '../../shared/types/combat.js';
import type { WorldState } from '../../shared/types/world.js';
import { attackOdds, type OwnFacts } from '../../renderer/lib/attackOdds.js';
import { sumModifiers } from '../../shared/dice/modifiers.js';

const cw = (name: string, more: object = {}) => ({ name, type: 'neuralware', humanity_loss: '0', cost: 10, install: 'clinic', description: '[EXAMPLE] Invented.', ...more });
const gun = (name: string, more: object = {}) => ({ name, type: 'ranged', damage: '3d6', rof: 1, cost: 90, skill: 'Handgun', hands: 1, concealable: true, availability: 'premium', description: '[EXAMPLE]', ...more });
const fit = (name: string, effect: string, more: object = {}) => ({ name, cost: 50, availability: 'premium', slot_cost: 1, eligible_weapons: ['All Non-Exotic Ranged Weapons'], prevents_concealment: false, effect, ...more });
const LINK = '[EXAMPLE]. Installing or uninstalling it takes an hour. It must be connected to you with Interface Plugs or a Subdermal Grip in order to operate. Because when making Ranged Attacks with one, you add a +2 to your Check.';
const SCOPE = "[EXAMPLE] Glass. When attacking a target 23m/yards or further away with either a weapon's single shot firing mode or an Aimed Shot, you can add a +3 to your Check.";
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [
      ...SYNTHETIC_CORE.weapons, gun('Pistol', { counterpart: 'Rifle', alt_fire: { autofire: 3, suppressive_fire: true } }), gun('Shotgun', { skill: 'Shoulder Arms', alt_fire: { shotgun_shell: true }, ammo_type: undefined }),
      gun('Grenade Launcher', { skill: 'Heavy Weapons', damage: '4d6' }), gun('Hand Cannon', { type: 'exotic', counterpart: 'Pistol', quality: 'excellent', exotic_rules: { built_in: 'Smartgun Link', needs_connection: true } }),
      gun('Mud Thrower', { counterpart: 'Grenade Launcher', skill: 'Heavy Weapons', damage: '4d6', ammo_type: 'grenade', magazine: 2 }), { name: 'Mitt', type: 'exotic', cost: 50, availability: 'premium', description: '[EXAMPLE]', exotic_rules: { option_slots: 3 } },
      gun('Odd Cannon', { type: 'exotic', exotic_rules: { built_in: 'Dream Link', needs_connection: true } }),
    ],
    cyberware: [
      cw('Neural Link', { foundational: true, slots_provided: 5 }), cw('Cyberarm', { type: 'cyberlimbs', foundational: true, slots_provided: 9, limb_type: 'arm' }),
      cw('Interface Plugs', { requires: 'Neural Link', description: '[EXAMPLE] Plugs to jack into and make use of Smartguns. Multiple installations allow several things.' }),
      cw('Subdermal Grip', { type: 'cyberlimbs', requires: 'Neural Link', meat_limb: true, limb_type: 'arm', description: '[EXAMPLE] A plate. Allows user to make use of Smartguns.' }),
      cw('Gun Sleeve', { type: 'cyberlimbs', requires: 'Cyberarm', slot_cost: 1, description: 'Cyberarm Option. A One-Handed Ranged Weapon (any at all) you bring is permanently installed into the arm.' }),
      cw('Lid Arm', { type: 'cyberlimbs', requires: 'Cyberarm', slot_cost: 1, description: 'Cyberarm Option. A Tin Shield which is concealed while it is folded in the arm.' }),
      cw('Mud Arm', { type: 'cyberlimbs', requires: 'Cyberarm', slot_cost: 1, description: 'Cyberarm Option. A One-Handed Mud Thrower with only a single grenade in its magazine. It is incompatible with all Weapon Attachments except Smartgun Link.' }),
      cw('Plain Mud Arm', { type: 'cyberlimbs', requires: 'Cyberarm', slot_cost: 1, description: 'Cyberarm Option. A One-Handed Mud Thrower with only a single grenade in its magazine.' }),
      cw('Cybereye', { type: 'cyberoptics', foundational: true, slots_provided: 3 }),
      cw('TeleOptics', { type: 'cyberoptics', requires: 'Cybereye', description: '[EXAMPLE] Zoom. When attacking a target 23m/yds or farther: single shot and Aimed Shot, +1 to your Check.' }),
    ],
    'range-table': [...SYN_RANGE_TABLE, { name: '[EXAMPLE] launcher range', mode: 'single', weapon: 'Grenade Launcher', bands: [{ from: 0, to: 9, dv: 8 }] }],
    ammunition: [...SYNTHETIC_CORE.ammunition, { name: 'Mud', cost: 10, cost_unit: 'per_unit', availability: 'premium', compatible_ammo_types: ['grenade'], effect: 'It has no special features.' }],
    armor: [...SYNTHETIC_CORE.armor, { name: 'Tin Shield', hp: 6, penalty: 0, covers: ['body'], cost: 80, availability: 'premium', description: '[EXAMPLE]' }],
    'weapon-attachments': [fit('Smartgun Link', LINK, { slot_cost: 2 }), fit('Sniping Scope', SCOPE, { does_not_stack_with: ['TeleOptics Cyberware'] }), fit('Glass', '[EXAMPLE] It shows things.')],
  } as never);
  gameDataService.reloadGameData();
});
afterEach(() => { vi.restoreAllMocks(); });

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
const LINKED = { source: 'cyberware', label: 'Smartgun Link', value: 2 };
const SCOPED = { source: 'cyberware', label: 'Sniping Scope', value: 3 };
const UNCONNECTED = [409, EXOTIC_ERRORS.NOT_CONNECTED];

async function scene(...ware: [string, string?][]) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Smart', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 8, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: ['Handgun', 'Shoulder Arms', 'Autofire'].map((name) => ({ name, level: 4 })), death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 9000, 'test funds');
  const buy = (key: string) => inventoryService.checkout(c, [{ itemKey: key, quantity: 1 }], 'street').items[0].id;
  const install = async (name: string, side?: string) => { const row = buy(`cyberware:${name.toLowerCase()}`); ok(await post(`/api/inventory/${c}/cyberware/${row}/install`, side ? { side } : {})); return row; };
  const rows: Record<string, string> = {};
  for (const [name, side] of ware) rows[name] = await install(name, side);
  const held = (name: string) => { const row = buy(`weapons:${name.toLowerCase()}`); inventoryService.setEquipped(c, row, true); return row; };
  const act = (what: string, weapon: string, item_id: string) => post(`/api/inventory/${c}/weapons/${weapon}/${what}`, { item_id });
  const part = (name: string) => buy(`weapon-attachments:${name.toLowerCase()}`);
  const attach = async (weapon: string, name: string) => { const p = part(name); ok(await act('attach', weapon, p)); return p; };
  const world = (change: (s: WorldState) => void) => updateJson<WorldState>(path.join(getDataDir(), 'campaigns', id, 'world-state.json'), (s) => { change(s); return s; }, {} as WorldState);
  const seen = async (weapon: string) => (ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus).weapons.find((w) => w.inventory_id === weapon)!;
  const fittedTo = (item: string) => (JSON.parse(inventoryService.getInventory(c).find((r) => r.id === item)!.item_data) as { attached_to?: string }).attached_to;
  const now = () => campaignManager.gameTime(id);
  return { id, c, buy, install, rows, held, act, part, attach, world, seen, fittedTo, now };
}
type Scene = Awaited<ReturnType<typeof scene>>;

async function fight(s: Scene) {
  ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
  ok(await post(`/api/game/encounter/${s.id}/combatants`, { name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 3, BODY: 6, WILL: 5 }, hp_max: 200 }), 201);
  const view = async () => ok(await request(app).get(`/api/game/encounter/${s.id}`)).body.encounter as EncounterView;
  const e = await view();
  const [player, npc] = (['player', 'npc'] as const).map((k) => e.combatants.find((x) => x.kind === k)!.id);
  const attack = (weapon: string | undefined, more: object = {}) => post('/api/game/attack', {
    campaign_id: s.id, encounter_id: e.id, attacker_id: player, target_id: npc, attack_kind: 'ranged', weapon_inventory_id: weapon, distance: atDv(13), ...more,
  });
  const terms = async (weapon: string, more: object = {}) => ok(await attack(weapon, more)).body.attack.applied_modifiers;
  const area = (weapon: string, mode: string, more: object = {}) => post('/api/game/area-attack', { campaign_id: s.id, encounter_id: e.id, attacker_id: player, weapon_inventory_id: weapon, mode, targets: [{ id: npc }], ...more });
  return { view, attack, terms, area, player, npc, e };
}

const PLUGS: [string, string?][] = [['Neural Link'], ['Interface Plugs']];
const GRIP: [string, string?][] = [['Neural Link'], ['Subdermal Grip', 'left']];

describe('a Smartgun Link (Core PDF p.345)', () => {
  it('adds its bonus while Interface Plugs connect it, to bursts and shells and grenades too, never to Suppressive Fire', async () => {
    const s = await scene(...PLUGS);
    const [pistol, shotgun, bare] = [s.held('Pistol'), s.held('Shotgun'), s.held('Pistol')];
    const launcher = s.held('Grenade Launcher');
    for (const g of [pistol, shotgun, launcher]) await s.attach(g, 'Smartgun Link');
    expect(await s.seen(pistol)).toMatchObject({ smartgun: 'connected', attack_bonuses: [{ name: 'Smartgun Link', kind: 'ranged', value: 2 }] });
    expect(await s.seen(bare)).not.toHaveProperty('smartgun');
    const f = await fight(s);
    expect(await f.terms(pistol)).toEqual([LINKED]);
    expect(await f.terms(pistol, { location: 'head' })).toContainEqual(LINKED);
    expect(await f.terms(pistol, { fire_mode: 'autofire', distance: 3 })).toEqual([LINKED]);
    expect(await f.terms(bare)).toEqual([]);
    expect(ok(await f.area(shotgun, 'shell')).body.attack.applied_modifiers).toEqual([LINKED]);
    expect(ok(await f.area(launcher, 'blast', { distance: 5 })).body.attack.applied_modifiers).toEqual([LINKED]);
    // Suppressive Fire is no attack: its roll has no place for what helps one
    expect(ok(await f.area(pistol, 'suppressive')).body.attack ?? null).toBeNull();
  });

  it('adds nothing without a connection, and the gun fires all the same', async () => {
    for (const ware of [[], [['Neural Link']]] as [string, string?][][]) {
      const s = await scene(...ware);
      const pistol = s.held('Pistol');
      await s.attach(pistol, 'Smartgun Link');
      const seen = await s.seen(pistol);
      expect([seen.smartgun, seen.attack_bonuses, seen.connection_problem]).toEqual(['unconnected', undefined, undefined]);
      expect(await (await fight(s)).terms(pistol)).toEqual([]);
    }
  });

  it('the plugs of a runner are in the deck; a second set is free', async () => {
    const s = await scene(...PLUGS);
    const pistol = s.held('Pistol');
    await s.attach(pistol, 'Smartgun Link');
    const run = (active: boolean) => s.world((w) => { if (active) w.netrun_state = { active, runner_id: s.c, programs: [] } as never; else delete w.netrun_state; });
    await run(true);
    expect((await s.seen(pistol)).smartgun).toBe('unconnected');
    await run(false);
    expect((await s.seen(pistol)).smartgun).toBe('connected');
    await s.install('Interface Plugs');
    await run(true);
    expect((await s.seen(pistol)).smartgun).toBe('connected');
  });

  it('a Subdermal Grip connects the gun in its hand: not one in an implant, nor in an arm that is out of use', async () => {
    const s = await scene(...GRIP, ['Cyberarm', 'right'], ['Gun Sleeve', 'right']);
    const [pistol, sleeved] = [s.held('Pistol'), s.buy('weapons:pistol')];
    for (const g of [pistol, sleeved]) await s.attach(g, 'Smartgun Link');
    ok(await post(`/api/inventory/${s.c}/cyberware/${s.rows['Gun Sleeve']}/hold`, { item_id: sleeved }));
    expect([(await s.seen(pistol)).smartgun, (await s.seen(sleeved)).smartgun]).toEqual(['connected', 'unconnected']);
    const lose = (side?: string) => s.world((w) => { w.character!.critical_injuries = [{ name: 'Dismembered Arm', body_part: 'body', effect: '[EXAMPLE]', ...(side && { side }) }] as never; });
    await lose('right');
    expect((await s.seen(pistol)).smartgun).toBe('connected');
    for (const side of ['left', undefined]) { // nobody knows which arm: it may be this one
      await lose(side);
      expect((await s.seen(pistol)).smartgun).toBe('unconnected');
    }
    await s.install('Interface Plugs');
    expect((await s.seen(sleeved)).smartgun).toBe('connected');
  });

  it('nor in the arm whose popup shield is out', async () => {
    const s = await scene(['Neural Link'], ['Cyberarm', 'right'], ['Lid Arm', 'right'], ['Subdermal Grip', 'right']);
    const pistol = s.held('Pistol');
    await s.attach(pistol, 'Smartgun Link');
    expect((await s.seen(pistol)).smartgun).toBe('connected');
    const shield = inventoryService.getInventory(s.c).find((r) => r.item_name === 'Tin Shield')!.id;
    inventoryService.setEquipped(s.c, shield, true);
    expect((await s.seen(pistol)).smartgun).toBe('unconnected');
  });

  it('both ways need a Neural Link that works', async () => {
    for (const ware of [PLUGS, GRIP]) {
      const s = await scene(...ware);
      const pistol = s.held('Pistol');
      await s.attach(pistol, 'Smartgun Link');
      ok(await post(`/api/inventory/${s.c}/cyberware/${s.rows['Neural Link']}/shorted`, { on: true }));
      expect((await s.seen(pistol)).smartgun).toBe('unconnected');
    }
  });
});

describe('a Sniping Scope (Core PDF p.345)', () => {
  it('counts from its distance on, for a single or an Aimed Shot only', async () => {
    const s = await scene();
    const pistol = s.held('Pistol');
    await s.attach(pistol, 'Sniping Scope');
    const f = await fight(s);
    expect(await f.terms(pistol, { distance: 22 })).toEqual([]);
    expect(await f.terms(pistol, { distance: 23 })).toEqual([SCOPED]);
    expect(await f.terms(pistol, { distance: 23, location: 'head' })).toContainEqual(SCOPED);
    expect(await f.terms(pistol, { distance: 23, fire_mode: 'autofire' })).toEqual([]);
  });

  it('does not stack with TeleOptics, but does with a Smartgun Link', async () => {
    const s = await scene(...PLUGS, ['Cybereye', 'left'], ['TeleOptics', 'left']);
    const [pistol, bare] = [s.held('Pistol'), s.held('Pistol')];
    for (const name of ['Sniping Scope', 'Smartgun Link']) await s.attach(pistol, name);
    const f = await fight(s);
    expect(await f.terms(pistol, { distance: 30 })).toEqual([SCOPED, LINKED]);
    expect((await f.terms(bare, { distance: 30 })).map((t: { label: string }) => t.label)).toEqual(['TeleOptics']);
  });
});

describe('a weapon with a link of its own (Core PDF p.349)', () => {
  it('does not fire unconnected, and that costs no Action; connected it gets both bonuses', async () => {
    const s = await scene();
    const cannon = s.held('Hand Cannon');
    expect(await s.seen(cannon)).toMatchObject({ smartgun: 'unconnected', connection_problem: EXOTIC_ERRORS.NOT_CONNECTED });
    const f = await fight(s);
    ok(await post(`/api/game/encounter/${s.id}/initiative`, {}));
    const before = await f.view();
    expect(await said(f.attack(cannon))).toEqual(UNCONNECTED);
    expect(await f.view()).toEqual(before);
    const spent = (view: EncounterView) => view.combatants.find((x) => x.id === f.player)!.turn_action;
    expect(spent(before)).toBeNull();
    ok(await f.attack(s.held('Pistol'))); // the Action is still there
    expect(spent(await f.view())).not.toBeNull();

    const t = await scene(...GRIP);
    const own = t.held('Hand Cannon');
    expect((await t.seen(own)).connection_problem).toBeUndefined();
    const terms = await (await fight(t)).terms(own);
    expect(terms).toEqual([expect.objectContaining({ source: 'quality', value: 1 }), LINKED]);
  });

  it('has nothing that comes off and no room for more', async () => {
    const s = await scene(...PLUGS);
    const cannon = s.held('Hand Cannon');
    const scope = s.part('Sniping Scope');
    expect((await s.act('attach', cannon, scope)).status).toBe(409);
    expect(await said(s.act('detach', cannon, scope))).toEqual([409, FIT_ERRORS.NOT_ON_IT]);
  });

  it('still needs the connection when the catalog does not know the link, which then adds nothing', async () => {
    const s = await scene();
    const odd = s.held('Odd Cannon');
    expect((await s.seen(odd)).connection_problem).toBe(EXOTIC_ERRORS.NOT_CONNECTED);
    await s.install('Neural Link');
    await s.install('Interface Plugs');
    expect([(await s.seen(odd)).smartgun, (await s.seen(odd)).attack_bonuses]).toEqual(['connected', undefined]);
  });

  it('an NPC with one is not asked: nobody knows their cyberware', async () => {
    const s = await scene();
    const f = await fight(s);
    const res = ok(await f.attack(undefined, { attacker_id: f.npc, target_id: f.player, weapon_name: 'Hand Cannon' }));
    expect(JSON.stringify(res.body.attack.applied_modifiers)).not.toContain('Smartgun Link');
  });
});

describe('the hour a Smartgun Link takes (Core PDF p.345)', () => {
  const hour = (t: string) => Number(t.slice(-2));
  it('passes at the fitting and at the removal, not for other attachments', async () => {
    const s = await scene();
    const pistol = s.held('Pistol');
    const start = hour(s.now());
    await s.attach(pistol, 'Glass');
    expect(hour(s.now())).toBe(start);
    const link = s.part('Smartgun Link');
    const res = ok(await s.act('attach', pistol, link));
    expect(res.body.hours).toBe(1);
    expect(res.body.items.find((i: { id: string }) => i.id === link).item_data).toContain(pistol);
    expect(hour(s.now())).toBe(start + 1);
    ok(await s.act('detach', pistol, link));
    expect([hour(s.now()), s.fittedTo(link)]).toEqual([start + 2, undefined]);
  });

  it('a library character has no clock; a link the catalog lost adds nothing and comes off at once', async () => {
    const lib = (await characterManager.create({ data: { name: '[EXAMPLE] Shelf', role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 5, EMP: 5 }, hp: { current: 30, max: 30 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, skills: [], death_save: 5 } } as never, { seedMoney: 'payload' })).id;
    inventoryService.adjustBalance(lib, 900, 'test funds');
    const [gunRow, link] = ['weapons:pistol', 'weapon-attachments:smartgun link'].map((itemKey) => inventoryService.checkout(lib, [{ itemKey, quantity: 1 }], 'street').items.at(-1)!.id);
    const res = ok(await post(`/api/inventory/${lib}/weapons/${gunRow}/attach`, { item_id: link }));
    expect(res.body).not.toHaveProperty('hours');

    const s = await scene(...PLUGS);
    const pistol = s.held('Pistol');
    const gone = await s.attach(pistol, 'Smartgun Link');
    db.getDatabase().prepare("UPDATE character_inventory SET item_key = 'weapon-attachments:lost' WHERE id = ?").run(gone);
    const at = s.now();
    expect(await s.seen(pistol)).not.toHaveProperty('smartgun');
    ok(await s.act('detach', pistol, gone));
    expect(s.now()).toBe(at);
  });

  it('a refusal costs no hour', async () => {
    const s = await scene();
    const pistol = s.held('Pistol');
    const link = await s.attach(pistol, 'Smartgun Link');
    const at = s.now();
    expect(await said(s.act('attach', pistol, link))).toEqual([409, FIT_ERRORS.FITTED]);
    expect(await said(s.act('attach', pistol, s.part('Smartgun Link')))).toEqual([409, FIT_ERRORS.TWICE]);
    expect((await s.act('attach', pistol, '00000000-0000-4000-8000-000000000000')).status).toBe(404);
    const other = await scene();
    expect((await s.act('attach', pistol, other.part('Smartgun Link'))).status).toBe(404);
    expect(s.now()).toBe(at);
  });

  it('not in a fight, not in a run, not on fire, and not once the GM plays the character, whoever said so last', async () => {
    const s = await scene();
    const [pistol, link] = [s.held('Pistol'), s.part('Smartgun Link')];
    const at = s.now();
    await s.world((w) => { w.netrun_state = { active: true, runner_id: s.c, programs: [] } as never; });
    expect(await said(s.act('attach', pistol, link))).toEqual([409, CYBERWEAPON_ERRORS.IN_COMBAT]);
    await s.world((w) => { w.netrun_state = { active: false, runner_id: s.c, programs: [], status_effects: [{ type: 'cyberdeck_fire', value: 1, source: 'x' }] } as never; });
    expect(await said(s.act('attach', pistol, link))).toEqual([409, DECK_ERRORS.TIME_ON_FIRE]);
    await s.world((w) => { delete w.netrun_state; });
    // Control is lost between the route's own check and the write
    const real = combatService.assertNoFightOrRun.bind(combatService);
    vi.spyOn(combatService, 'assertNoFightOrRun').mockImplementationOnce(async (c) => {
      await real(c);
      db.getDatabase().prepare("UPDATE characters SET data = json_set(data, '$.humanity', -1, '$.gm_controlled', json('true')) WHERE id = ?").run(s.c);
    });
    expect(await said(s.act('attach', pistol, link))).toEqual([409, CONTROL_ERRORS.GM]);
    const t = await scene();
    const [gun2, link2] = [t.held('Pistol'), t.part('Smartgun Link')];
    await fight(t);
    expect(await said(t.act('attach', gun2, link2))).toEqual([409, CYBERWEAPON_ERRORS.IN_COMBAT]);
    expect([s.now(), s.fittedTo(link), t.fittedTo(link2)]).toEqual([at, undefined, undefined]);
  });

  it('a weapon that is sold does not give its link back at once; other attachments come off', async () => {
    const s = await scene();
    const [pistol, other] = [s.held('Pistol'), s.held('Pistol')];
    const link = await s.attach(pistol, 'Smartgun Link');
    const glass = await s.attach(other, 'Glass');
    const discard = (inventoryId: string) => post(`/api/inventory/${s.c}/sell`, { inventoryId, route: 'discard' });
    expect(await said(discard(pistol))).toEqual([400, FIT_ERRORS.HOUR_FIRST]);
    expect(() => inventoryService.rehearseBarter(s.c, [{ inventoryId: pistol, quantity: 1 }] as never, [])).toThrow(FIT_ERRORS.HOUR_FIRST);
    expect(s.fittedTo(link)).toBe(pistol);
    ok(await discard(other));
    expect(s.fittedTo(glass)).toBeUndefined();
    ok(await s.act('detach', pistol, link));
    ok(await discard(pistol));
  });

  it('an outage is over after it', async () => {
    const s = await scene(...PLUGS);
    ok(await post(`/api/inventory/${s.c}/cyberware/${s.rows['Interface Plugs']}/shorted`, { on: true }));
    const pistol = s.held('Pistol');
    await s.attach(pistol, 'Smartgun Link');
    expect((await s.seen(pistol)).smartgun).toBe('connected');
  });
});

// #872 (Core PDF p.366)
describe('a gun in the arm whose text allows a Smartgun Link', () => {
  const ARM: [string, string?][] = [...PLUGS, ['Cyberarm', 'left'], ['Mud Arm', 'left']];
  const load = async (s: Scene, arm: string) => {
    const mud = inventoryService.checkout(s.c, [{ itemKey: 'ammunition:mud', quantity: 1, ammoType: 'grenade' }], 'street').items.at(-1)!.id;
    ok(await post(`/api/inventory/${s.c}/cyberware/${arm}/hold`, { item_id: mud }));
  };

  it('takes it in an hour, and its grenades are connected by free plugs', async () => {
    const s = await scene(...ARM);
    const arm = s.rows['Mud Arm'];
    const link = s.part('Smartgun Link');
    expect(await s.seen(arm)).not.toHaveProperty('smartgun');
    const before = s.now();
    expect(ok(await s.act('attach', arm, link)).body.hours).toBe(1);
    expect([s.fittedTo(link), s.now() === before]).toEqual([arm, false]);
    const seen = await s.seen(arm);
    expect(seen).toMatchObject({ smartgun: 'connected', attack_bonuses: [{ name: 'Smartgun Link', value: 2 }] });
    expect(seen).not.toHaveProperty('untracked');
    await load(s, arm);
    const f = await fight(s);
    expect(ok(await f.area(arm, 'blast', { distance: 5 })).body.attack.applied_modifiers).toEqual([LINKED]);
  });

  it('a grip does not reach it, nor plugs that a run has; the grenade flies all the same', async () => {
    const s = await scene(...GRIP, ['Cyberarm', 'left'], ['Mud Arm', 'left']);
    const arm = s.rows['Mud Arm'];
    await s.attach(arm, 'Smartgun Link');
    expect((await s.seen(arm)).smartgun).toBe('unconnected');
    await load(s, arm);
    const f = await fight(s);
    expect(ok(await f.area(arm, 'blast', { distance: 5 })).body.attack.applied_modifiers).toEqual([]);
    const t = await scene(...ARM);
    await t.attach(t.rows['Mud Arm'], 'Smartgun Link');
    await t.world((w) => { w.netrun_state = { active: true, runner_id: t.c, programs: [] } as never; });
    expect((await t.seen(t.rows['Mud Arm'])).smartgun).toBe('unconnected');
  });

  it('nothing else goes on it, no second one, and nothing on a gun whose text says nothing', async () => {
    const s = await scene(...ARM, ['Plain Mud Arm', 'left']);
    const arm = s.rows['Mud Arm'];
    const at = s.now();
    expect(await said(s.act('attach', arm, s.part('Sniping Scope')))).toEqual([409, FIT_ERRORS.ONLY_ONE]);
    expect(await said(s.act('attach', s.rows['Plain Mud Arm'], s.part('Smartgun Link')))).toEqual([404, 'Inventory item not found']);
    expect((await s.act('attach', s.rows['Cyberarm'], s.part('Smartgun Link'))).status).toBe(404);
    expect(s.now()).toBe(at);
    const first = await s.attach(arm, 'Smartgun Link');
    db.getDatabase().prepare("UPDATE character_inventory SET item_key = 'weapon-attachments:lost' WHERE id = ?").run(first);
    expect(await said(s.act('attach', arm, s.part('Smartgun Link')))).toEqual([409, FIT_ERRORS.TWICE]);
  });

  it('out of the body, destroyed or under a glove: what stays on, what goes on', async () => {
    const s = await scene(...ARM);
    const arm = s.rows['Mud Arm'];
    const link = await s.attach(arm, 'Smartgun Link');
    const glove = s.buy('weapons:mitt');
    const wear = (equipped: boolean) => request(app).patch(`/api/inventory/${s.c}/items/${glove}`).send({ equipped, ...(equipped ? { slot: 'left' } : {}) });
    ok(await wear(true));
    expect(await said(s.act('detach', arm, link))).toEqual([409, WORN_ERRORS.COVERED]);
    // also while it is out of order under the glove, and no hour passes
    const clock = () => (db.getDatabase().prepare('SELECT game_time FROM campaigns WHERE id = ?').get(s.id) as { game_time: string | null }).game_time;
    const before = clock();
    expect(before).not.toBeNull(); // the fitting took its hour
    ok(await post(`/api/inventory/${s.c}/cyberware/${arm}/shorted`, { on: true }));
    expect(await said(s.act('detach', arm, link))).toEqual([409, WORN_ERRORS.COVERED]);
    expect(await said(s.act('attach', arm, link))).toEqual([409, WORN_ERRORS.COVERED]);
    ok(await post(`/api/inventory/${s.c}/cyberware/${arm}/shorted`, { on: false }));
    expect(clock()).toBe(before);
    ok(await wear(false));
    ok(await post(`/api/inventory/${s.c}/cyberware/${arm}/uninstall`));
    expect(s.fittedTo(link)).toBe(arm);
    const discard = (inventoryId: string) => post(`/api/inventory/${s.c}/sell`, { inventoryId, route: 'discard' });
    expect(await said(discard(arm))).toEqual([400, FIT_ERRORS.HOUR_FIRST]);
    expect(await said(discard(link))).toEqual([400, FIT_ERRORS.FITTED]);
    inventoryService.markCyberwareDestroyed(s.c, arm);
    ok(await s.act('detach', arm, link));
    expect(await said(s.act('attach', arm, link))).toEqual([409, CYBERWEAPON_ERRORS.BROKEN]);
    ok(await discard(arm));
  });

  it('comes off also when the catalog no longer knows the gun', async () => {
    const s = await scene(...ARM);
    const arm = s.rows['Mud Arm'];
    const link = await s.attach(arm, 'Smartgun Link');
    db.getDatabase().prepare("UPDATE character_inventory SET item_key = 'cyberware:lost', item_name = 'Lost Arm', item_data = '{}' WHERE id = ?").run(arm);
    ok(await s.act('detach', arm, link));
    expect((await s.act('attach', arm, link)).status).toBe(404);
  });

  it('one in a glove takes it too; a copy keeps it; the GM reads it', async () => {
    const s = await scene(...PLUGS);
    const [glove, arm] = [s.buy('weapons:mitt'), s.buy('cyberware:mud arm')];
    ok(await post(`/api/inventory/${s.c}/worn/${glove}/option`, { item_id: arm, on: true }));
    await s.attach(arm, 'Smartgun Link');
    ok(await request(app).patch(`/api/inventory/${s.c}/items/${glove}`).send({ equipped: true, slot: 'left' }));
    expect((await s.seen(arm)).smartgun).toBe('connected');
    const copy = (await scene()).c;
    inventoryService.cloneInventory(s.c, copy);
    const rows = inventoryService.getInventory(copy);
    const named = (name: string) => rows.find((r) => r.item_name === name)!;
    expect(JSON.parse(named('Smartgun Link').item_data).attached_to).toBe(named('Mud Arm').id);
    const gm = projectInventoryForGM(rows, cachedCyberwareLookup(gameDataService.getCyberware()));
    expect(gm.find((i) => i.item_name === 'Mud Arm')).toMatchObject({ attachments: ['Smartgun Link'] });
    expect(gm.find((i) => i.item_name === 'Smartgun Link')).toMatchObject({ held_in: 'Mud Arm' });
  });

  it('not in a fight; a library character has no clock', async () => {
    const s = await scene(...ARM);
    const link = s.part('Smartgun Link');
    await fight(s);
    expect((await s.act('attach', s.rows['Mud Arm'], link)).status).toBe(409);
    ok(await post(`/api/game/encounter/${s.id}/end`));
    db.getDatabase().prepare('UPDATE characters SET campaign_id = NULL WHERE id = ?').run(s.c);
    expect(ok(await s.act('attach', s.rows['Mud Arm'], link)).body).not.toHaveProperty('hours');
  });
});

it('the window works out the same numbers', async () => {
  const s = await scene(...PLUGS);
  const pistol = s.held('Pistol');
  for (const name of ['Sniping Scope', 'Smartgun Link']) await s.attach(pistol, name);
  const f = await fight(s);
  const status = ok(await request(app).get(`/api/game/combat-status/${s.id}`)).body as CombatStatus;
  const own = ok(await request(app).get(`/api/game/character/${s.id}`)).body;
  const facts: OwnFacts = { status, own: { skillChips: own.skill_chips, skillBonuses: own.skill_bonuses, attackBonuses: own.attack_bonuses } };
  const weapon = await s.seen(pistol);
  for (const burst of [false, true]) {
    const res = ok(await f.attack(pistol, { distance: 23, ...(burst ? { fire_mode: 'autofire' } : {}) })).body;
    const [you, npc] = [f.player, f.npc].map((id) => f.e.combatants.find((c) => c.id === id)!);
    const shown = attackOdds(you, npc, {
      attackKind: 'ranged', location: 'body', dodge: false, skill: burst ? 'Autofire' : 'Handgun', level: 4, distance: 23, dv: res.attack.dv, mode: burst ? 'autofire' : 'single', weaponBonuses: weapon.attack_bonuses,
    }, f.e.combatants, [], facts);
    expect(shown).toMatchObject({ bonus: res.attack.stat + res.attack.skill + sumModifiers(res.attack.applied_modifiers) });
    expect(sumModifiers(res.attack.applied_modifiers)).toBe(burst ? 2 : 5);
  }
});
