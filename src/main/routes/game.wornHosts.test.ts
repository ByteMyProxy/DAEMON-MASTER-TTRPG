// #609: a glove and glasses that hold cyberware options, through the real app and SQLite (Core Rulebook PDF p.348, p.355). Invented [EXAMPLE] data.
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, db, gameDataService, inventoryService, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { postInstall } from '../services/inventory/__fixtures__/installAverage.js';
import { projectInventoryForGM } from '../services/chat/inventoryProjection.js';
import { installKit } from '../services/netrunning/__fixtures__/dive.js';
import { SYNTHETIC_CORE, SYN_MEDICAL, SYN_HARDWARE, SYN_PROGRAM_BOOSTER, SYN_PROGRAM_CYBERDECK, atDv, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { cachedCyberwareLookup } from '../../shared/data/cyberwareInstall.js';
import { CYBERWEAPON_ERRORS } from '../../shared/data/cyberweapon.js';
import { SHORTED_ERRORS } from '../../shared/data/cyberwareCondition.js';
import { WORN_ERRORS } from '../../shared/data/wornHosts.js';
import { DECK_ERRORS } from '../../shared/netrunning/deck.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';
import { SURGERY_ERRORS } from '../../shared/rules/surgery.js';
import { AIM_ERRORS } from '../../shared/combat/aimedShot.js';
import { WEAPON_ERRORS } from '../../shared/combat/combatants.js';
import type { CombatStatus, EncounterView } from '../../shared/types/combat.js';

const cw = (name: string, more: object = {}) => ({ name, type: 'cyberlimbs', humanity_loss: '0', cost: 10, install: 'clinic', description: '[EXAMPLE] Invented.', ...more });
const arm = (name: string, description = '[EXAMPLE] Invented.', more: object = {}) => cw(name, { requires: 'Cyberarm', slot_cost: 1, limb_type: 'arm', description, ...more });
const eye = (name: string, description: string, more: object = {}) => cw(name, { type: 'cyberoptics', requires: 'Cybereye', slot_cost: 1, description, ...more });
const gun = (name: string, more: object = {}) => ({ name, type: 'ranged', damage: '2d6', rof: 1, magazine: 4, cost: 90, skill: 'Handgun', concealable: true, hands: 1, availability: 'premium', description: '[EXAMPLE]', ...more });

beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    cyberware: [
      ...SYNTHETIC_CORE.cyberware.filter((c: { name: string }) => !/^(Cyberarm|Cybereye|Neural Link)$/.test(c.name)),
      cw('Cyberarm', { foundational: true, slots_provided: 4 }), cw('Cyberleg', { foundational: true, slots_provided: 3, limb_type: 'leg' }), cw('Cybereye', { type: 'cyberoptics', foundational: true, slots_provided: 3 }), cw('Neural Link', { type: 'neuralware', foundational: true, slots_provided: 5 }),
      arm('Kit Finger', 'You get +2 to Crate Hauling checks.', { humanity_loss: '2d6' }), arm('Wide Kit', undefined, { slot_cost: 3 }), arm('Claws', 'Cyberarm Option. A Medium Melee Weapon that can be concealed.', { requires: undefined, meat_limb: true }),
      arm('Plate', 'The cyberlimb and its installed options cannot be rendered inoperable by EMP.', { requires: 'Cyberarm or Cyberleg', limb_type: 'both' }), arm('Cyberdeck'), arm('Link Grip', undefined, { requires: 'Neural Link' }),
      arm('Lid Arm', 'Cyberarm Option. A Tin Shield which is concealed while it is folded in the arm.'), arm('Gun Sleeve', 'Cyberarm Option. A One-Handed Ranged Weapon (any at all) you bring is permanently installed into the arm.'),
      arm('Thumper Arm', 'Cyberarm Option. A One-Handed Thumper with only a single grenade in its magazine is put in the arm.'),
      eye('Far Eye', 'You get +2 to Tide Tables checks.', { requires: 'two Cybereyes', paired: true }), eye('Virtuality', '[EXAMPLE] Invented.', { requires: 'two Cybereyes', paired: true }), eye('Dot', '[EXAMPLE] Invented.'),
    ],
    weapons: [
      ...SYNTHETIC_CORE.weapons, gun('Pocket Gun', { ammo_type: 'heavy_pistol' }), gun('Long Gun', { hands: 2, ammo_type: 'rifle' }), gun('Thumper', { damage: '4d6', skill: 'Heavy Weapons', ammo_type: 'grenade', hands: 2 }),
      // The short wording a catalog row has; the number comes from the weapon's own text, read at import
      { name: 'Glove', type: 'exotic', cost: 500, availability: 'premium', description: '[EXAMPLE] A glove with room in it.', exotic_rules: { option_slots: 3 } },
    ],
    programs: [...SYNTHETIC_CORE.programs, SYN_HARDWARE.drive, SYN_HARDWARE.lock],
    gear: [...SYNTHETIC_CORE.gear, { name: 'Glasses', category: 'Electronics', cost: 300, availability: 'premium', description: '[EXAMPLE] They contain two option slots for Cybereye options.'.replace('They contain', 'Contains') }],
    armor: [...SYNTHETIC_CORE.armor, { name: 'Tin Shield', hp: 6, penalty: 0, covers: ['body'], cost: 80, availability: 'premium', description: '[EXAMPLE]' }],
  } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
const clinic = SYN_MEDICAL.find((r) => r.kind === 'install' && r.venue === 'clinic') as { cost: number };

async function scene() {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Gloves', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, skills: [{ name: 'Handgun', level: 4 }], death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 9000, 'test funds');
  const buy = (name: string, category = 'cyberware', quantity = 1, more: object = {}) => inventoryService.checkout(c, [{ itemKey: `${category}:${name.toLowerCase()}`, quantity, ...more }] as never, 'street').items[0].id;
  const glove = () => buy('Glove', 'weapons');
  const glasses = (quantity = 1) => buy('Glasses', 'gear', quantity);
  const option = (host: string, item_id: unknown, on: unknown = true) => post(`/api/inventory/${c}/worn/${host}/option`, { item_id, on });
  const fill = async (host: string, name: string) => { const item = buy(name); ok(await option(host, item)); return item; };
  const wear = (item: string, slot?: string) => request(app).patch(`/api/inventory/${c}/items/${item}`).send({ equipped: true, ...(slot ? { slot } : {}) });
  const takeOff = (item: string) => request(app).patch(`/api/inventory/${c}/items/${item}`).send({ equipped: false });
  const install = (item: string, side?: string) => postInstall(app, `/api/inventory/${c}/cyberware/${item}/install`, side ? { side } : {});
  const put = async (name: string, side?: string) => { const item = buy(name); ok(await post(`/api/inventory/${c}/cyberware/${item}/hl-roll`, side ? { side } : {})); ok(await install(item, side)); return item; };
  const of = (item: string, what: string, body: object) => post(`/api/inventory/${c}/cyberware/${item}/${what}`, body);
  const rows = () => inventoryService.getInventory(c);
  const row = (which: string) => rows().find((r) => r.id === which)!;
  const data = (which: string) => JSON.parse(row(which).item_data) as Record<string, unknown>;
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const weapon = async (which: string) => (await status()).weapons.find((w) => w.inventory_id === which);
  const drop = (item: string) => post(`/api/inventory/${c}/sell`, { route: 'discard', inventoryId: item });
  const gm = (name: string) => projectInventoryForGM(rows(), cachedCyberwareLookup(gameDataService.getCyberware())).find((i) => i.item_name === name);
  const bonuses = () => inventoryService.skillBonuses(c).map((b) => b.name);
  const money = () => inventoryService.getBalance(c);
  return { id, c, buy, glove, glasses, option, fill, wear, takeOff, install, put, of, rows, row, data, status, weapon, drop, gm, bonuses, money };
}
/** A run with that deck, at the beginning of a Turn. */
async function freshRun(id: string, deck: string) {
  await netrunningService.saveArchitecture(id, 'forty', [{ level: '1', floor_type: 'empty', description: '[EXAMPLE]', ice: [] }] as never);
  await netrunningService.jackIn(id, 'forty', deck);
  ok(await post(`/api/netrunning/turn/end/${id}`));
}
type Scene = Awaited<ReturnType<typeof scene>>;

async function fight(s: Scene) {
  ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
  ok(await post(`/api/game/encounter/${s.id}/combatants`, { name: '[EXAMPLE] Ganger', stats: { REF: 1, DEX: 6, BODY: 6 }, skills: {}, hp_max: 40 }), 201);
  const view = async () => ok(await request(app).get(`/api/game/encounter/${s.id}`)).body.encounter as EncounterView;
  const [player, npc] = await view().then((e) => (['player', 'npc'] as const).map((k) => e.combatants.find((x) => x.kind === k)!.id));
  const next = async () => { const e = await view(); ok(await post(`/api/game/encounter/${s.id}/next-turn`, { expected_active_id: e.active_combatant_id, expected_version: e.turn_version })); };
  const myTurn = async () => { ok(await post(`/api/game/encounter/${s.id}/initiative`)); while ((await view()).active_combatant_id !== player) await next(); };
  return { view, player, npc, next, myTurn };
}

describe('putting in and taking out', () => {
  it('an option works in the glove while it is worn, costs no Humanity and nothing the first time', async () => {
    const s = await scene();
    const g = s.glove();
    const kit = s.buy('Kit Finger');
    const before = s.money();
    const humanity = (await request(app).get(`/api/characters/${s.c}`)).body.data.humanity;
    expect(ok(await s.option(g, kit)).body).toMatchObject({ price: 0, balance: before });
    expect(s.row(kit)).toMatchObject({ equipped: 0, slot: null });
    expect(s.bonuses()).toEqual([]);
    ok(await s.wear(g, 'left'));
    expect(s.row(g)).toMatchObject({ equipped: 1, slot: 'left' });
    expect(s.bonuses()).toEqual(['Kit Finger']);
    expect((await request(app).get(`/api/characters/${s.c}`)).body.data.humanity).toEqual(humanity);
    ok(await s.takeOff(g));
    expect(s.bonuses()).toEqual([]);
  });

  it('a later installation costs the fee of its venue; into the body it is surgery and its Humanity is rolled', async () => {
    const s = await scene();
    const [g, other] = [s.glove(), s.glove()];
    const kit = await s.fill(g, 'Kit Finger');
    expect(await said(s.option(other, kit, false))).toEqual([409, WORN_ERRORS.NOT_IN_IT]);
    expect(await said(s.option(other, kit))).toEqual([409, WORN_ERRORS.IN_ANOTHER]);
    ok(await s.option(g, kit, false));
    const before = s.money();
    expect(ok(await s.option(other, kit)).body).toMatchObject({ price: clinic.cost, balance: before - clinic.cost });
    ok(await s.option(other, kit, false));
    inventoryService.adjustBalance(s.c, 1 - s.money(), 'poor');
    expect(await said(s.option(other, kit))).toEqual([400, SURGERY_ERRORS.FUNDS]);
    inventoryService.adjustBalance(s.c, 500, 'rich');
    await s.put('Cyberarm', 'left');
    expect(await said(s.install(kit, 'left'))).toEqual([400, 'Roll Humanity Loss first']);
    expect(ok(await s.of(kit, 'hl-roll', { side: 'left' })).body.needs_choice).toBe(true);
    ok(await s.install(kit, 'left'));
    expect(s.data(kit)).not.toHaveProperty('worn_in');
  });

  it('only what fits: kind, room, its own requirements', async () => {
    const s = await scene();
    const g = s.glove();
    const refused = async (name: string) => said(s.option(g, s.buy(name)));
    expect(await refused('Dot')).toEqual([409, WORN_ERRORS.NO_OPTION]);
    expect(await refused('Link Grip')).toEqual([400, 'Needs a free slot in another foundation']);
    await s.fill(g, 'Kit Finger');
    expect(await refused('Kit Finger')).toEqual([409, WORN_ERRORS.TWICE]);
    expect(await refused('Wide Kit')).toEqual([409, WORN_ERRORS.NO_ROOM]);
    expect(await said(s.option(s.buy('Long Gun', 'weapons'), s.buy('Claws')))).toEqual([400, WORN_ERRORS.NO_HOST]);
    await s.put('Neural Link');
    await s.fill(g, 'Link Grip');
    const claws = await s.put('Claws', 'left');
    expect(await said(s.option(g, claws))).toEqual([409, WORN_ERRORS.IN_BODY]);
  });

  it('never in two places', async () => {
    const s = await scene();
    const g = s.glove();
    const claws = await s.fill(g, 'Claws');
    expect(await said(s.install(claws, 'left'))).toEqual([400, WORN_ERRORS.TAKE_OUT]);
    expect(await said(s.of(claws, 'hl-roll', { side: 'left' }))).toEqual([400, WORN_ERRORS.TAKE_OUT]);
    ok(await s.option(g, claws, false));
    ok(await s.install(claws, 'left'));
    expect(await said(s.option(g, claws))).toEqual([409, WORN_ERRORS.IN_BODY]);
  });

  it('not in a fight, not while the GM plays the character, and strict bodies', async () => {
    const s = await scene();
    const [g, kit] = [s.glove(), s.buy('Kit Finger')];
    for (const [item, on] of [[kit, 'yes'], ['x', true], [undefined, true]]) expect(await said(s.option(g, item, on))).toEqual([400, WORN_ERRORS.INVALID]);
    expect((await post(`/api/inventory/${s.c}/worn/${g}/option`, { item_id: kit, on: true, price: 0 })).status).toBe(400);
    await fight(s);
    expect((await s.option(g, kit)).status).toBe(409);
    ok(await post(`/api/game/encounter/${s.id}/end`));
    db.getDatabase().prepare("UPDATE characters SET data = json_set(data, '$.humanity', -1, '$.gm_controlled', json('true')) WHERE id = ?").run(s.c);
    expect(await said(s.option(g, kit))).toEqual([409, CONTROL_ERRORS.GM]);
  });

  it('comes out when the catalog no longer knows the glove', async () => {
    const s = await scene();
    const g = s.glove();
    const kit = await s.fill(g, 'Kit Finger');
    db.getDatabase().prepare("UPDATE character_inventory SET item_key = 'weapons:gone' WHERE id = ?").run(g);
    ok(await s.option(g, kit, false));
    expect(s.data(kit)).not.toHaveProperty('worn_in');
  });

  it('a library character too', async () => {
    const s = await scene();
    db.getDatabase().prepare('UPDATE characters SET campaign_id = NULL WHERE id = ?').run(s.c);
    await s.fill(s.glove(), 'Kit Finger');
  });
});

describe('the glove', () => {
  it('needs an arm, one per arm, and is not moved while it is on', async () => {
    const s = await scene();
    const [g, other] = [s.glove(), s.glove()];
    expect(await said(s.wear(g))).toEqual([400, WORN_ERRORS.ARM]);
    expect(await said(s.wear(g, 'mount-1'))).toEqual([400, WORN_ERRORS.ARM]);
    expect(await said(s.wear(s.buy('Long Gun', 'weapons'), 'left'))).toEqual([400, WORN_ERRORS.NO_ARM]);
    ok(await s.wear(g, 'left'));
    expect(await said(s.wear(g, 'right'))).toEqual([409, WORN_ERRORS.MOVE]);
    expect(await said(s.wear(other, 'left'))).toEqual([409, WORN_ERRORS.ARM_TAKEN]);
    ok(await s.wear(other, 'right'));
  });

  it('a glove marked as equipped from before has no arm: it can be put on or thrown away', async () => {
    const s = await scene();
    const [g, other] = [s.glove(), s.glove()];
    db.getDatabase().prepare("UPDATE character_inventory SET equipped = 1 WHERE id IN (?, ?)").run(g, other);
    ok(await s.wear(g, 'right'));
    ok(await s.drop(other));
  });

  it('options in the arm under it are out, and the arm stays', async () => {
    const s = await scene();
    const armRow = await s.put('Cyberarm', 'left');
    const claws = await s.put('Claws', 'left');
    const g = s.glove();
    const inGlove = await s.fill(g, 'Claws');
    expect((await s.weapon(claws))?.equipped).toBe(true);
    ok(await s.wear(g, 'left'));
    expect([await s.weapon(claws), (await s.weapon(inGlove))?.equipped]).toEqual([undefined, true]);
    expect(s.gm('Glove')).toMatchObject({ concealable: false });
    expect((await s.status()).cyberarm).toBe(true);
    expect(await said(post(`/api/inventory/${s.c}/cyberware/${armRow}/uninstall`))).toEqual([409, WORN_ERRORS.GLOVE_ON]);
    ok(await s.takeOff(g));
    expect([(await s.weapon(claws))?.equipped, await s.weapon(inGlove)]).toEqual([true, undefined]);
  });

  it('is no weapon: no attack, no hand, no target, no attachments', async () => {
    const s = await scene();
    const g = s.glove();
    ok(await s.wear(g, 'left'));
    const long = s.buy('Long Gun', 'weapons');
    expect(ok(await s.wear(long)).body.warnings).toBeUndefined();
    expect((await s.weapon(long))?.hands_problem).toBeUndefined();
    expect(await s.weapon(g)).toBeUndefined();
    expect(inventoryService.isHeld(s.c, g)).toBe(false);
    const f = await fight(s);
    const attack = (attacker_id: string, target_id: string, more: object) => post('/api/game/attack', { campaign_id: s.id, encounter_id: undefined, attacker_id, target_id, ...more });
    const e = await f.view();
    expect((await attack(f.player, f.npc, { encounter_id: e.id, attack_kind: 'melee', in_reach: true, location: 'body', weapon_inventory_id: g })).status).toBe(404);
    expect(await said(attack(f.npc, f.player, { encounter_id: e.id, attack_kind: 'ranged', weapon_damage: '2d6', weapon_skill: 'Handgun', weapon_type: 'Pistol', distance: atDv(13), location: 'held_item', held_item: g }))).toEqual([409, AIM_ERRORS.NOT_HELD]);
    expect((await post('/api/game/grab', { campaign_id: s.id, attacker_id: f.npc, target_id: f.player, in_reach: true, goal: 'take', item: g })).status).toBeGreaterThanOrEqual(400);
  });

  it('on and off takes the Action of the Turn, and a refusal costs none', async () => {
    const s = await scene();
    const [g, other] = [s.glove(), s.glove()];
    const f = await fight(s);
    await f.myTurn();
    expect(await said(s.wear(g))).toEqual([400, WORN_ERRORS.ARM]);
    ok(await s.wear(g, 'left'));
    expect((await s.takeOff(g)).status).toBe(409);
    expect((await s.wear(other, 'right')).status).toBe(409);
    expect(await said(s.drop(g))).toEqual([400, WORN_ERRORS.SALE]); // no way past the Action
    await f.next();
    await f.myTurn().catch(() => undefined);
    ok(await s.takeOff(g));
  });

  it('a popup shield comes with the option, folds with the glove, and one in the arm folds under it', async () => {
    const s = await scene();
    const g = s.glove();
    const lid = await s.fill(g, 'Lid Arm');
    const shield = s.rows().find((r) => r.item_name === 'Tin Shield')!.id;
    expect(s.data(shield).in_cyberware).toBe(lid);
    expect(await said(s.wear(shield))).toEqual([409, CYBERWEAPON_ERRORS.NOT_WORKING]);
    ok(await s.wear(g, 'left'));
    ok(await s.wear(shield));
    expect(ok(await s.takeOff(g)).body.unequipped.map((r: { id: string }) => r.id)).toEqual([shield]);
    expect(s.row(shield).equipped).toBe(0);
    await s.put('Cyberarm', 'right');
    const body = await s.put('Lid Arm', 'right');
    const second = s.rows().find((r) => r.item_name === 'Tin Shield' && r.id !== shield)!.id;
    ok(await s.wear(second));
    ok(await s.wear(g, 'right'));
    expect(s.row(second).equipped).toBe(0);
    expect(await said(s.of(body, 'release', { item_id: second }))).toEqual([409, WORN_ERRORS.COVERED]);
  });

  it('#614: a glove option from before gets its shield at the start, also for somebody with no cyberware in the body', async () => {
    const s = await scene();
    const lid = await s.fill(s.glove(), 'Lid Arm');
    db.getDatabase().prepare("DELETE FROM character_inventory WHERE character_id = ? AND item_name = 'Tin Shield'").run(s.c);
    db.getDatabase().prepare("UPDATE character_inventory SET item_data = json_remove(item_data, '$.came_with') WHERE id = ?").run(lid);
    inventoryService.supplyAllShields();
    expect(s.rows().filter((r) => r.item_name === 'Tin Shield')).toHaveLength(1);
  });

  it('built-in guns: fixed in a glove too, and empty until loaded', async () => {
    const s = await scene();
    const g = s.glove();
    const [sleeve, thumper] = [await s.fill(g, 'Gun Sleeve'), await s.fill(g, 'Thumper Arm')];
    const pistol = s.buy('Pocket Gun', 'weapons');
    ok(await s.of(sleeve, 'hold', { item_id: pistol }));
    expect(await said(s.of(sleeve, 'release', { item_id: pistol }))).toEqual([409, CYBERWEAPON_ERRORS.FIXED]);
    ok(await s.wear(g, 'left'));
    expect((await s.weapon(pistol))?.equipped).toBe(true);
    expect((await s.weapon(thumper))?.empty).toBe(true);
    expect(() => inventoryService.attackWeapon(s.c, thumper, { injuries: [], body: 6 })).toThrow(WEAPON_ERRORS.EMPTY);
  });

  it('over an arm that is out its tools go on, its weapons do not', async () => {
    const s = await scene();
    const a = await s.put('Cyberarm', 'left');
    const g = s.glove();
    const claws = await s.fill(g, 'Claws');
    await s.fill(g, 'Kit Finger');
    ok(await s.wear(g, 'left'));
    ok(await s.of(a, 'shorted', { on: true }));
    expect(s.bonuses()).toEqual(['Kit Finger']);
    expect((await s.weapon(claws))?.hands_problem).toBeDefined();
  });

  it('an EMP reaches the glove and what is in it, unless a shielding is there', async () => {
    const s = await scene();
    const g = s.glove();
    const kit = await s.fill(g, 'Kit Finger');
    ok(await s.wear(g, 'left'));
    ok(await s.of(kit, 'shorted', { on: true }));
    expect(s.bonuses()).toEqual([]);
    ok(await s.of(kit, 'shorted', { on: false }));
    ok(await s.of(g, 'shorted', { on: true }));
    expect(s.bonuses()).toEqual([]);
    expect(s.row(g)).toMatchObject({ equipped: 1, slot: 'left' });
    ok(await s.of(g, 'shorted', { on: false }));
    await s.fill(g, 'Plate');
    for (const piece of [g, kit]) expect(await said(s.of(piece, 'shorted', { on: true }))).toEqual([400, SHORTED_ERRORS.SHIELDED]);
    expect(() => inventoryService.findShortable(s.c, 'Glove')).toThrow(SHORTED_ERRORS.UNKNOWN);
  });
});

describe('a glove bought at character creation', () => {
  it('is one as well: its row says "weapon"', async () => {
    const s = await scene();
    const g = s.glove();
    db.getDatabase().prepare("UPDATE character_inventory SET item_category = 'weapon' WHERE id = ?").run(g);
    await s.fill(g, 'Kit Finger');
    ok(await s.wear(g, 'left'));
    expect(s.bonuses()).toContain('Kit Finger');
    expect(await s.weapon(g)).toBeUndefined();
    expect(s.gm('Kit Finger')).toMatchObject({ equipped: true });
  });
});

describe('a cyberdeck in the arm', () => {
  it('does not work under the glove, and no glove goes over the one of a run', async () => {
    const s = await scene();
    const deck = s.buy(SYN_PROGRAM_CYBERDECK.name, 'programs');
    await s.put('Cyberarm', 'left');
    await s.put('Cyberdeck', 'left');
    const g = s.glove();
    const usable = () => netrunningService['decksOf'](netrunningService['deckRows'](s.c)).map((d) => d.usable);
    expect(usable()).toEqual([true]);
    expect(() => inventoryService.setEquipped(s.c, g, true, 'left', true, { deck })).toThrow(WORN_ERRORS.DECK_IN_USE);
    inventoryService.setEquipped(s.c, g, true, 'right', true, { deck });
    ok(await s.takeOff(g));
    ok(await s.wear(g, 'left'));
    expect(usable()).toEqual([false]);
  });
  it('the run is asked by the route', async () => {
    const s = await scene();
    const deck = s.buy(SYN_PROGRAM_CYBERDECK.name, 'programs');
    await s.put('Cyberarm', 'left');
    await s.put('Cyberdeck', 'left');
    const g = s.glove();
    installKit(db, s.c);
    await freshRun(s.id, deck);
    expect(await said(s.wear(g, 'left'))).toEqual([409, WORN_ERRORS.DECK_IN_USE]);
    expect((await s.option(g, s.buy('Kit Finger'))).status).toBe(409);
    ok(await s.wear(g, 'right'));
  });
});

// #865 (Core PDF p.348, p.364-365)
describe('a cyberdeck in the glove', () => {
  const DECK = SYN_PROGRAM_CYBERDECK.name;
  async function gloved() {
    const s = await scene();
    const [deck, g, option] = [s.buy(DECK, 'programs'), s.glove(), s.buy('Cyberdeck')];
    ok(await s.option(g, option));
    const decks = () => netrunningService['decksOf'](netrunningService['deckRows'](s.c));
    const view = (id = deck) => { const d = decks().find((x) => x.row.id === id); return d && { slots: d.slots, usable: d.usable, glove: d.glove, side: d.side }; };
    const load = (id: string, on = deck) => post(`/api/inventory/${s.c}/programs/${id}/install`, { deckId: on });
    return { ...s, deck, g, optionRow: option, view, load };
  }

  it('takes in the deck the character brings, which gets one more slot and works while the glove is worn', async () => {
    const s = await gloved();
    expect(s.view()).toEqual({ slots: SYN_PROGRAM_CYBERDECK.slots + 1, usable: false, glove: 'Glove', side: null });
    const lamp = s.buy(SYN_PROGRAM_BOOSTER.name, 'programs');
    expect(await said(s.load(lamp))).toEqual([400, DECK_ERRORS.GLOVE_UNUSABLE]);
    ok(await s.wear(s.g, 'left'));
    expect(s.view()).toMatchObject({ usable: true });
    ok(await s.load(lamp));
    ok(await s.of(s.optionRow, 'shorted', { on: true }));
    expect(s.view()).toMatchObject({ usable: false });
  });

  it('a refused one changes nothing: no deck, two loose ones, a strange lock, no money', async () => {
    const s = await scene();
    const [g, option] = [s.glove(), s.buy('Cyberdeck')];
    expect(await said(s.option(g, option))).toEqual([400, DECK_ERRORS.ARM_NEEDS_DECK]);
    const [a, b] = [s.buy(DECK, 'programs'), s.buy(DECK, 'programs')];
    expect(await said(s.option(g, option))).toEqual([400, DECK_ERRORS.ARM_WHICH_DECK]);
    ok(await s.wear(b));
    const lock = s.buy(SYN_HARDWARE.lock.name, 'programs');
    const set = (id: string, equipped: number, data: object) => db.getDatabase().prepare('UPDATE character_inventory SET equipped = ?, item_data = json_patch(item_data, ?) WHERE id = ?').run(equipped, JSON.stringify(data), id);
    set(lock, 1, { installed_on: b, locked_to: 'somebody' });
    expect(await said(s.option(g, option))).toEqual([409, DECK_ERRORS.DECK_LOCKED]);
    set(lock, 0, { installed_on: null, locked_to: null });
    set(option, 0, { hl_paid: true });
    inventoryService.adjustBalance(s.c, 1 - s.money(), 'poor');
    expect(await said(s.option(g, option))).toEqual([400, SURGERY_ERRORS.FUNDS]);
    expect([s.money(), s.data(option).worn_in, s.data(a).in_option, s.data(b).in_option]).toEqual([1, undefined, undefined, undefined]);
    inventoryService.adjustBalance(s.c, 900, 'rich');
    ok(await s.option(g, option));
    expect([s.data(a).in_option, s.data(b).in_option]).toEqual([undefined, option]);
  });

  it('a second glove has room for a second deck, and one of a stack goes in', async () => {
    const s = await gloved();
    const pair = s.buy(DECK, 'programs');
    db.getDatabase().prepare('UPDATE character_inventory SET quantity = 2 WHERE id = ?').run(pair);
    ok(await s.option(s.glove(), s.buy('Cyberdeck')));
    expect(s.row(pair).quantity).toBe(1);
    expect(s.rows().filter((r) => r.item_name === DECK && !r.item_data.includes('in_option')).map((r) => r.quantity)).toEqual([1]);
    expect(await said(s.option(s.g, s.buy('Cyberdeck')))).toEqual([409, WORN_ERRORS.TWICE]);
  });

  it('a run with it needs the glove, which then stays on', async () => {
    const s = await gloved();
    installKit(db, s.c);
    const other = s.buy(DECK, 'programs');
    await netrunningService.saveArchitecture(s.id, 'forty', [{ level: '1', floor_type: 'empty', description: '[EXAMPLE]', ice: [] }] as never);
    await expect(netrunningService.jackIn(s.id, 'forty', s.deck)).rejects.toThrow(NETRUN_ERRORS.NO_DECK);
    ok(await s.wear(s.g, 'left'));
    await freshRun(s.id, s.deck);
    expect(await said(s.takeOff(s.g))).toEqual([409, WORN_ERRORS.GLOVE_IN_USE]);
    expect((await s.option(s.g, s.optionRow, false)).status).toBe(409);
    // The link counts, not the catalog: a book that is turned off does not take the glove off
    db.getDatabase().prepare("UPDATE character_inventory SET item_key = 'programs:gone' WHERE id = ?").run(s.deck);
    expect(await said(s.takeOff(s.g))).toEqual([409, WORN_ERRORS.GLOVE_IN_USE]);
    const g2 = s.glove();
    ok(await s.wear(g2, 'right'));
    ok(await post(`/api/netrunning/turn/end/${s.id}`));
    ok(await s.takeOff(g2)); // another glove has nothing to do with it
    await netrunningService.jackOutUnsafe(s.id);
    ok(await s.takeOff(s.g));
    await freshRun(s.id, other);
    ok(await s.wear(s.g, 'left'));
    ok(await post(`/api/netrunning/turn/end/${s.id}`));
    ok(await s.takeOff(s.g));
  });

  it('taking the option out breaks the deck and gives back what was on it, whatever the catalog knows', async () => {
    for (const gone of [false, true]) {
      const s = await gloved();
      const lamp = s.buy(SYN_PROGRAM_BOOSTER.name, 'programs');
      ok(await s.wear(s.g, 'left'));
      ok(await s.load(lamp));
      if (gone) db.getDatabase().prepare("UPDATE character_inventory SET item_key = 'programs:gone' WHERE id = ?").run(s.deck);
      ok(await s.option(s.g, s.optionRow, false));
      expect(s.row(s.deck)).toBeUndefined();
      expect(s.row(lamp).equipped).toBe(0);
      expect(s.data(lamp)).not.toHaveProperty('installed_on');
    }
  });

  it('is not sold out of it; a link to something that is not there keeps nothing', async () => {
    const s = await gloved();
    expect(await said(s.drop(s.deck))).toEqual([400, DECK_ERRORS.ARM_SALE]);
    const loose = s.buy(DECK, 'programs');
    const link = (id: string, to: string) => db.getDatabase().prepare("UPDATE character_inventory SET item_data = json_set(item_data, '$.in_option', ?) WHERE id = ?").run(to, id);
    link(loose, 'nowhere');
    expect(s.view(loose)).toMatchObject({ slots: SYN_PROGRAM_CYBERDECK.slots, usable: true, glove: undefined });
    await s.put('Cyberarm', 'right');
    await s.put('Cyberdeck', 'right');
    expect(s.data(loose)).toMatchObject({ in_cyberarm: 'right' });
    expect(s.data(loose)).not.toHaveProperty('in_option');
    const last = s.buy(DECK, 'programs');
    link(last, 'nowhere');
    ok(await s.drop(last));
  });

  it('a library character too', async () => {
    const s = await scene();
    db.getDatabase().prepare('UPDATE characters SET campaign_id = NULL WHERE id = ?').run(s.c);
    const [deck, g, option] = [s.buy(DECK, 'programs'), s.glove(), s.buy('Cyberdeck')];
    ok(await s.option(g, option));
    expect(s.data(deck)).toMatchObject({ in_option: option });
    ok(await s.option(g, option, false));
    expect(s.row(deck)).toBeUndefined();
  });

  it('an EMP reaches the deck in it', async () => {
    const s = await gloved();
    ok(await s.wear(s.g, 'left'));
    ok(await s.of(s.deck, 'shorted', { on: true }));
    expect(s.view()).toMatchObject({ usable: false, glove: 'Glove' });
  });

  it('a shielding in the glove covers the deck', async () => {
    const s = await gloved();
    await s.fill(s.g, 'Plate');
    expect(await said(s.of(s.deck, 'shorted', { on: true }))).toEqual([400, SHORTED_ERRORS.SHIELDED]);
    expect(() => inventoryService.findShortable(s.c, DECK)).toThrow(SHORTED_ERRORS.UNKNOWN);
  });

  it('a Backup Drive gives nothing back to a deck nobody can reach', async () => {
    const s = await gloved();
    const [drive, lamp] = [s.buy(SYN_HARDWARE.drive.name, 'programs'), s.buy(SYN_PROGRAM_BOOSTER.name, 'programs')];
    const set = (id: string, equipped: number, data: object) => db.getDatabase().prepare('UPDATE character_inventory SET equipped = ?, item_data = json_patch(item_data, ?) WHERE id = ?').run(equipped, JSON.stringify(data), id);
    set(drive, 1, { installed_on: s.deck });
    set(lamp, 0, { saved_on: drive });
    await expect(netrunningService.restorePrograms(s.id)).rejects.toThrow(NETRUN_ERRORS.NOTHING_SAVED);
    ok(await s.wear(s.g, 'left'));
    expect((await netrunningService.restorePrograms(s.id)).restored).toEqual([SYN_PROGRAM_BOOSTER.name]);
  });

  it('the GM reads where it is and that it does nothing while the glove is off', async () => {
    const s = await gloved();
    expect(s.gm(DECK)).toMatchObject({ worn_in: 'Glove', inactive: true });
    ok(await s.wear(s.g, 'left'));
    expect(s.gm(DECK)).toMatchObject({ worn_in: 'Glove' });
    expect(s.gm(DECK)).not.toHaveProperty('inactive');
  });

  it('a copy has its own glove with its own deck in it', async () => {
    const s = await gloved();
    ok(await s.wear(s.g, 'left'));
    ok(await s.wear(s.deck));
    const copy = (await scene()).c;
    inventoryService.cloneInventory(s.c, copy);
    const rows = inventoryService.getInventory(copy);
    const deck = rows.find((r) => r.item_name === DECK)!;
    expect(deck.equipped).toBe(1);
    expect(JSON.parse(deck.item_data).in_option).toBe(rows.find((r) => r.item_name === 'Cyberdeck')!.id);
    expect(netrunningService['decksOf'](netrunningService['deckRows'](copy)).map((d) => [d.usable, d.glove])).toEqual([[true, 'Glove']]);
  });
});

describe('the glasses', () => {
  it('a pair in them is one piece and always counts as paired; one pair is worn', async () => {
    const s = await scene();
    const [a, b] = [s.glasses(), s.glasses()];
    await s.fill(a, 'Far Eye');
    ok(await s.wear(a));
    expect(s.bonuses()).toEqual(['Far Eye']);
    expect(await said(s.wear(b))).toEqual([409, WORN_ERRORS.ONE_PAIR]);
    expect(await said(s.wear(a, 'left'))).toEqual([400, WORN_ERRORS.NO_ARM]);
  });

  it('a stack splits, and the links stay with one of it, also in an EMP', async () => {
    const s = await scene();
    const a = s.glasses(3);
    const dot = await s.fill(a, 'Dot');
    const counts = () => s.rows().filter((r) => r.item_name === 'Glasses').map((r) => [r.id === a, r.quantity, r.equipped]).sort();
    expect(counts()).toEqual([[false, 2, 0], [true, 1, 0]]);
    ok(await s.wear(a));
    const rest = s.rows().find((r) => r.item_name === 'Glasses' && r.id !== a)!.id;
    ok(await s.of(rest, 'shorted', { on: true }));
    expect(counts()).toEqual([[false, 1, 0], [false, 1, 0], [true, 1, 1]]);
    expect(s.gm('Dot')).toMatchObject({ equipped: true, worn_in: 'Glasses' });
    expect(s.data(dot).worn_in).toBe(a);
  });

  it('show Meatspace during a run', async () => {
    const s = await scene();
    const g = s.glasses();
    await s.fill(g, 'Virtuality');
    const { netrunningKit } = await import('../../shared/netrunning/rules.js');
    const sees = () => netrunningKit(s.rows(), cachedCyberwareLookup(gameDataService.getCyberware())).seesMeatspace;
    expect(sees()).toBe(false);
    ok(await s.wear(g));
    expect(sees()).toBe(true);
  });
});

describe('leaving, copies and snapshots', () => {
  it('what is worn or holds something does not leave, nor what is in it', async () => {
    const s = await scene();
    const g = s.glove();
    const kit = await s.fill(g, 'Kit Finger');
    expect(await said(s.drop(g))).toEqual([400, WORN_ERRORS.SALE]);
    expect(await said(s.drop(kit))).toEqual([400, WORN_ERRORS.TAKE_OUT]);
    ok(await s.option(g, kit, false));
    ok(await s.wear(g, 'left'));
    expect(await said(s.drop(g))).toEqual([400, WORN_ERRORS.SALE]);
    ok(await s.takeOff(g));
    ok(await s.drop(g));
    ok(await s.drop(kit));
  });

  it('the GM sees where an option is and why it does nothing', async () => {
    const s = await scene();
    const g = s.glove();
    await s.fill(g, 'Kit Finger');
    expect(s.gm('Kit Finger')).toMatchObject({ equipped: false, worn_in: 'Glove', inactive: true, inactive_reason: 'not_worn' });
    ok(await s.wear(g, 'left'));
    expect(s.gm('Kit Finger')).toMatchObject({ equipped: true, worn_in: 'Glove' });
    expect(s.gm('Kit Finger')).not.toHaveProperty('inactive');
  });

  it('a copy keeps the link to its own glove', async () => {
    const s = await scene();
    const g = s.glove();
    await s.fill(g, 'Kit Finger');
    ok(await s.wear(g, 'left'));
    const copy = (await scene()).c;
    inventoryService.cloneInventory(s.c, copy);
    const rows = inventoryService.getInventory(copy);
    expect(JSON.parse(rows.find((r) => r.item_name === 'Kit Finger')!.item_data).worn_in).toBe(rows.find((r) => r.item_name === 'Glove')!.id);
    expect(inventoryService.skillBonuses(copy).map((b) => b.name)).toEqual(['Kit Finger']);
  });

  it('a snapshot brings the glove back onto its arm', async () => {
    const s = await scene();
    const g = s.glove();
    const kit = await s.fill(g, 'Kit Finger');
    ok(await s.wear(g, 'left'));
    const snap = ok(await post('/api/sessions/snapshots', { campaign_id: s.id, name: '[EXAMPLE]' }), 201).body;
    ok(await s.takeOff(g));
    ok(await s.option(g, kit, false));
    ok(await post(`/api/sessions/snapshots/${s.id}/${snap.id}/restore`));
    expect(s.row(g)).toMatchObject({ equipped: 1, slot: 'left' });
    expect(s.bonuses()).toEqual(['Kit Finger']);
  });
});
