// #533: injuries to one side of the body, what falls, no dodge, a lost Action and moving too far (Core Rulebook PDF p.180, p.187-189,
// p.221-223). Real app and SQLite, invented [EXAMPLE] rows; the names are those the combat rules know.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, combatService, db, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { updateJson } from '../utils/json.js';
import { SYN_RANGE_TABLE, SYN_SHIELD, SYN_SPECIAL_MOVES, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { CLOSE_ERRORS } from '../../shared/combat/closeCombat.js';
import { INJURY_ERRORS } from '../../shared/combat/injuredParts.js';
import { CRITICAL_BONUS_DAMAGE } from '../../shared/combat/rules.js';
import type { AttackRequest } from '../services/combat/CombatService.js';
import type { CombatStatus, EncounterView } from '../../shared/types/combat.js';
import { helperNpc } from '../services/combat/__fixtures__/helperNpc.js';

const gun = (name: string, more: object = {}) => ({
  name, type: 'ranged', damage: '2d6', rof: 1, cost: 50, skill: 'Shoulder Arms', hands: 1, availability: 'costly', description: '[EXAMPLE] invented.', ...more,
});
const DROPS = "You drop any items in that arm's hand immediately.";
/** What each total of the 2d6 gives on the body. */
const BODY: Record<number, [string, string]> = {
  2: ['Dismembered Arm', `The Dismembered Arm is gone. ${DROPS}`], 3: ['Dismembered Hand', `The Dismembered Hand is gone. ${DROPS}`],
  4: ['Winded', 'Next Turn, you cannot take an Action, but you can still take a Move Action.'], 5: ['Tender Ribs', "At the end of every Turn where you move further than 5m/yds on foot, you re-suffer this Critical Injury's Bonus Damage directly to your Hit Points."],
  6: ['Broken Arm', `The Broken Arm cannot be used. ${DROPS}`], 7: ['Scratch', '-1 to all Actions.'], 8: ['Broken Leg', '-4 to MOVE (minimum 1).'],
  9: ['Dizzy', 'Whenever you move further than 5m/yds on foot in a Turn, you cannot take a Move Action on your next Turn.'],
  10: ['Lame', '-6 to MOVE (minimum 1). You cannot dodge attacks.'], 11: ['Crushed Fingers', '-4 to all Actions involving that hand.'], 12: ['Dismembered Leg', 'The Dismembered Leg is gone. You cannot dodge attacks.'],
};
const rows = (location: string) => Object.entries(BODY).map(([roll, [name, effect]]) => ({ name: location === 'body' ? name : `Head ${name}`, location, roll: Number(roll), effect, quick_fix: 'First Aid DV10', treatment: 'First Aid DV10', death_save_penalty: 0 }));
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [gun('Plain Rifle'), gun('Second Rifle'), gun('Long Rifle', { hands: 2 }), gun('Tin Knife', { type: 'melee', skill: 'Melee Weapon', melee_class: 'light' })],
    'critical-injuries': [...rows('body'), ...rows('head')],
    'range-table': [...SYN_RANGE_TABLE, ...['Plain Rifle', 'Second Rifle', 'Long Rifle'].map((weapon) => ({ name: `[EXAMPLE] ${weapon} range`, mode: 'single', weapon, bands: [{ from: 0, to: 60, dv: 13 }] }))],
    'special-moves': SYN_SPECIAL_MOVES.map((m) => (m.move === 'grab_escape' ? { ...m, injury: 'Broken Arm' } : m)),
  } as never);
  gameDataService.reloadGameData();
});
afterEach(() => { vi.restoreAllMocks(); });

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
const refused = async (p: Promise<unknown>) => p.then(() => 'not refused', (e: Error) => e.message);
/** The server's own dice: the first or the last side of each. */
const own = (side: 'left' | 'right') => vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation((buf) => { (buf as Uint8Array).fill(side === 'left' ? 0 : 1); return buf; });
/** Dice of a hit that brings the injury of this 2d6 total: 9 on d10s, two sixes of damage, then the total. */
const bringing = (total: number) => {
  const d6 = [6, 6, Math.min(6, total - 1), total - Math.min(6, total - 1)];
  return (_min: number, sides: number) => (sides === 10 ? 9 : d6.shift() ?? 3);
};
/** A hit without an injury. */
const plain = (_min: number, sides: number): number => (sides === 10 ? 9 : 3);
const at = (name: string, side?: string, more: object = {}) => ({ name, effect: Object.values(BODY).find(([n]) => n === name)![1], treated: false, body_part: 'body', quick_fix: 'First Aid DV10', treatment: 'First Aid DV10', ...(side ? { side } : {}), ...more });

async function scene() {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Parts', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 90, max: 90 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, death_save: 6, critical_injuries: [],
    skills: ['Shoulder Arms', 'Brawling', 'Melee Weapon', 'Evasion', 'First Aid', 'Martial Arts (Judo)'].map((name) => ({ name, level: 4 })),
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const buy = (itemKey: string) => { const row = inventoryService.checkout(c, [{ itemKey, quantity: 1 }], 'street').items[0].id; inventoryService.setEquipped(c, row, true); return row; };
  const world = (over: object) => updateJson<{ character?: object }>(path.join(getDataDir(), 'campaigns', id, 'world-state.json'), (s) => ({ ...s, character: { ...s.character!, ...over } }), {}, getDataDir());
  const mine = (...injuries: object[]) => world({ critical_injuries: injuries });
  await world({ hp: { current: 90, max: 90 } });
  const e = ok(await post('/api/game/encounter', { campaign_id: id }), 201).body.encounter as EncounterView;
  const url = `/api/game/encounter/${id}`;
  const add = async (name: string, more: object = {}) => ok(await post(`${url}/combatants`, {
    name: `[EXAMPLE] ${name}`, stats: { INT: 4, REF: 8, DEX: 6, WILL: 4, TECH: 5, MOVE: 5, BODY: 5 }, skills: { 'Shoulder Arms': 4, Brawling: 4, 'Martial Arts (Judo)': 4 }, hp_max: 150, ...more,
  }), 201).body.combatant.id as string;
  const guard = await add('Guard', { shield: { current: 10, max: 10 } });
  const set = (column: string, value: unknown, who = guard) => { db.getDatabase().prepare(`UPDATE encounter_combatants SET ${column} = ? WHERE id = ?`).run(JSON.stringify(value), who); };
  const theirs = (...injuries: object[]) => set('critical_injuries', injuries);
  const view = async () => ok(await request(app).get(url)).body.encounter as EncounterView;
  const player = (await view()).combatants.find((x) => x.kind === 'player')!.id;
  const who = async (cid: string) => (await view()).combatants.find((x) => x.id === cid)!;
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const attack = (attackerId: string, targetId: string, more: Partial<AttackRequest> = {}, rng: (min: number, sides: number) => number = plain) => combatService.resolveAttack(id, {
    encounterId: e.id, attackerId, targetId, attackKind: 'brawling', location: 'body', dodge: false,
    modifiers: attackerId === player ? [{ source: 'manual', label: 'Sure', value: 10 }] : [], ...(more.attackKind === 'ranged' ? { distance: 5 } : {}), ...more,
  } as AttackRequest, rng);
  /** The Guard's shot at the player, which has only its DV to beat. */
  const hurt = (total: number) => attack(guard, player, { attackKind: 'ranged', weaponName: 'Plain Rifle' }, bringing(total));
  const hurtGuard = (total: number) => attack(player, guard, {}, bringing(total));
  const next = async () => { const v = await view(); return ok(await post(`${url}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })); };
  const turnOf = async (cid: string) => { for (let i = 0; i < 6 && (await view()).active_combatant_id !== cid; i++) await next(); expect((await view()).active_combatant_id).toBe(cid); };
  const begin = async (cid: string) => {
    let n = 0; // the player comes first
    const dice = vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation((buf) => { (buf as Uint8Array).fill([7, 4, 1][n++] ?? 3); return buf; });
    ok(await post(`${url}/initiative`));
    dice.mockRestore();
    if (cid) await turnOf(cid);
  };
  const moved = (cid: string, distance: unknown) => post(`${url}/combatants/${cid}/moved`, { distance } as object);
  const held = () => inventoryService.getInventory(c).filter((r) => r.equipped === 1).map((r) => r.item_name).sort();
  return { id, c, e, url, guard, player, buy, world, mine, theirs, set, add, view, who, status, attack, hurt, hurtGuard, next, turnOf, begin, moved, held };
}

describe('the side', () => {
  it('is rolled and stays on the record; the next one goes to the other side', async () => {
    const s = await scene();
    own('right');
    expect((await s.hurt(6)).critical_injuries).toMatchObject([{ name: 'Broken Arm', side: 'right' }]);
    expect((await s.hurt(6)).critical_injuries![0].name).not.toBe('Broken Arm'); // suffered already: the table is rolled again
    expect((await s.status()).critical_injuries[0]).toMatchObject({ name: 'Broken Arm', side: 'right' });
    await s.mine(at('Dismembered Arm', 'right'));
    expect((await s.hurt(11)).critical_injuries).toMatchObject([{ name: 'Crushed Fingers', side: 'left' }]); // no fingers on an arm that is gone
    expect((await s.hurt(7)).critical_injuries![0]).not.toHaveProperty('side');
  });

  it('of a Grab Escape is chosen, and refused for an arm that is broken or for another move', async () => {
    const s = await scene();
    const held = () => db.getDatabase().prepare('UPDATE encounters SET grapples = ? WHERE id = ?').run(JSON.stringify([{ attacker: s.guard, defender: s.player }]), s.e.id);
    const move = (more: object) => post('/api/game/special-move', { campaign_id: s.id, attacker_id: s.player, target_id: s.guard, move: 'grab_escape', in_reach: true, modifiers: [{ source: 'manual', label: 'Sure', value: 10 }], ...more });
    held();
    await s.begin(s.player);
    for (let i = 0; i < 2; i++) await s.attack(s.player, s.guard); // what the move asks for
    s.theirs(at('Broken Arm', 'left'));
    expect(await said(move({ side: 'middle' }))).toEqual([400, INJURY_ERRORS.SIDE]);
    expect(await said(move({ side: 'left', move: 'pressure_point' }))).toEqual([400, INJURY_ERRORS.SIDE]);
    expect(await said(move({ side: 'left' }))).toEqual([409, INJURY_ERRORS.SIDE_TAKEN]);
    own('right');
    expect(ok(await move({ side: 'right' })).body).toMatchObject({ success: true, injury: { name: 'Broken Arm', side: 'right' } });
    expect((await s.who(s.guard)).critical_injuries.map((i) => i.side)).toEqual(['left', 'right']);
  });
});

describe('what the hand held falls', () => {
  it('a weapon for two hands with either arm', async () => {
    const s = await scene();
    const row = s.buy('weapons:long rifle');
    own('left');
    expect(await s.hurt(6)).toMatchObject({ dropped_by_injury: ['Long Rifle'] });
    expect(s.held()).toEqual([]);
    expect((await s.status()).weapons).toMatchObject([{ name: 'Long Rifle', dropped: true }]);
    // Picked up, but with one arm nobody shoots it
    ok(await request(app).patch(`/api/inventory/${s.c}/items/${row}`).send({ equipped: true }));
    expect(await refused(s.attack(s.player, s.guard, { attackKind: 'ranged', weaponInventoryId: row }))).toBe(CLOSE_ERRORS.HANDS);
  });

  it('right: the first weapon; left: the shield, or the second weapon', async () => {
    const lose = async (side: 'left' | 'right', shield: boolean) => {
      const s = await scene();
      s.buy('weapons:plain rifle');
      if (shield) s.buy(`armor:${SYN_SHIELD.name.toLowerCase()}`); else s.buy('weapons:second rifle');
      const [first, second] = (await s.status()).weapons!.map((w) => w.name); // in the order of the cards
      const called = (names: readonly string[] | undefined) => (names ?? []).map((n) => (n === first ? 'first' : n === second ? 'second' : 'shield'));
      own(side);
      const r = await s.hurt(3);
      return [called(r.dropped_by_injury), called(s.held())];
    };
    expect(await lose('right', true)).toEqual([['first'], ['shield']]);
    expect(await lose('left', true)).toEqual([['shield'], ['first']]);
    expect(await lose('right', false)).toEqual([['first'], ['second']]);
    expect(await lose('left', false)).toEqual([['second'], ['first']]);
  });

  it('nothing for an arm that was out of use already, everything with the last one', async () => {
    const s = await scene();
    s.buy('weapons:plain rifle');
    await s.mine(at('Broken Arm', 'left'), at('Dismembered Hand', 'right'));
    own('left');
    expect(await s.hurt(2)).not.toHaveProperty('dropped_by_injury');
    await s.mine(at('Broken Arm', 'left'));
    own('right');
    expect(await s.hurt(3)).toMatchObject({ critical_injuries: [{ side: 'right' }], dropped_by_injury: ['Plain Rifle'] });
  });

  it('picking it up again takes an Action', async () => {
    const s = await scene();
    const rifle = s.buy('weapons:plain rifle');
    await s.begin(s.player);
    own('right');
    await s.hurt(3);
    vi.restoreAllMocks();
    const take = () => said(request(app).patch(`/api/inventory/${s.c}/items/${rifle}`).send({ equipped: true }));
    expect(await take()).toEqual([200, undefined]);
    expect([s.held(), (await s.who(s.player)).turn_action]).toEqual([['Plain Rifle'], expect.anything()]);
  });

  it('of an NPC a weapon the catalog knows and the shield; of any other the GM says it (#252)', async () => {
    const s = await scene();
    const arms = (name?: string) => s.set('weapons', { ranged: { quality: 'standard', jammed: false, ...(name ? { name } : {}) }, melee: { quality: 'standard', jammed: false } });
    arms('Long Rifle');
    s.set('shield', { current: 10, max: 10, in_hand: true });
    own('left');
    expect((await s.hurtGuard(6)).dropped_by_injury).toEqual(['Long Rifle', (await s.who(s.guard)).shield!.name]);
    expect(await s.who(s.guard)).toMatchObject({ weapons: { ranged: { dropped: true } }, shield: { in_hand: false } });
    expect(await refused(s.attack(s.guard, s.player, { attackKind: 'ranged', weaponName: 'Long Rifle' }))).not.toBe('not refused');
    s.theirs(at('Broken Arm', 'left'));
    arms();
    expect(await refused(s.attack(s.guard, s.player, { attackKind: 'ranged', weaponName: 'Long Rifle' }))).toBe(CLOSE_ERRORS.HANDS);
    expect(await s.attack(s.guard, s.player, { attackKind: 'ranged', weaponName: 'Plain Rifle' })).toMatchObject({ attack: { hit: true } });
    arms();
    own('right');
    expect(await s.hurtGuard(3)).not.toHaveProperty('dropped_by_injury');
    expect(await refused(s.attack(s.guard, s.player, { attackKind: 'ranged', weaponName: 'Plain Rifle' }))).toBe(CLOSE_ERRORS.HANDS);
  });

  it('a trap that breaks an arm for a minute breaks the same arm again (#584)', async () => {
    const s = await scene();
    s.set('shield', { current: 10, max: 10, in_hand: true });
    const again = () => (combatService as unknown as { sufferForAMinute(id: string, state: object, who: string, list: object[]): string[] }).sufferForAMinute(s.id, {}, s.guard, [rows('body').find((r) => r.name === 'Broken Arm')!]);
    own('right');
    expect(again()).toEqual(['Broken Arm (right)']);
    own('left');
    expect(again()).toEqual(['Broken Arm (right)']);
    expect(await s.who(s.guard)).toMatchObject({ critical_injuries: [{ name: 'Broken Arm', side: 'right' }], shield: { in_hand: true } });
  });

  it('whoever has no hand left holds nobody any more', async () => {
    const s = await scene();
    db.getDatabase().prepare('UPDATE encounters SET grapples = ? WHERE id = ?').run(JSON.stringify([{ attacker: s.guard, defender: s.player }]), s.e.id);
    s.theirs(at('Broken Arm', 'left'));
    own('right');
    await s.hurtGuard(2);
    expect((await s.who(s.player)).grapple).toBeNull();
  });
});

describe('who cannot dodge', () => {
  it('a shot only has its DV to beat, a Melee Attack lands, on either side', async () => {
    const s = await scene();
    expect([(await s.who(s.player)).can_dodge, (await s.who(s.guard)).can_dodge]).toEqual([true, true]);
    await s.mine(at('Lame'));
    s.theirs(at('Lame'));
    expect([(await s.who(s.player)).can_dodge, (await s.who(s.guard)).can_dodge]).toEqual([false, false]);
    for (const [by, to] of [[s.player, s.guard], [s.guard, s.player]]) {
      const blow = await s.attack(by, to);
      expect([blow.attack.hit, blow.defense?.mode]).toEqual([true, 'none']);
    }
    expect(await refused(s.attack(s.guard, s.player, { attackKind: 'ranged', weaponName: 'Plain Rifle', dodge: true }))).not.toBe('not refused');
    // A Grab is no attack one dodges
    expect((await combatService.grab(s.id, { attackerId: s.guard, targetId: s.player, goal: 'hold', modifiers: [] }, () => 5)).opponent).toBeDefined();
    await s.mine(at('Lame', undefined, { quick_fixed: true }));
    expect((await s.who(s.player)).can_dodge).toBe(true);
  });
});

describe('a lost Action', () => {
  it('is the one of the next Turn, for whoever is hurt', async () => {
    const s = await scene();
    await s.begin(s.guard);
    await s.hurt(4); // the player's Turn of this Round is over
    expect((await s.who(s.player)).no_action).toBe(false);
    await s.turnOf(s.player);
    expect(await s.who(s.player)).toMatchObject({ no_action: true, can_move: true });
    expect(await refused(s.attack(s.player, s.guard))).toBe(INJURY_ERRORS.NO_ACTION);
    expect(await said(post(`${s.url}/combatants/${s.player}/get-up`))).toEqual([409, INJURY_ERRORS.NO_ACTION]);
    expect(await said(post('/api/game/stabilize', { campaign_id: s.id, skill: 'First Aid', skill_level: 0, combatant_id: s.player }))).toEqual([409, INJURY_ERRORS.NO_ACTION]);
    expect(await said(post('/api/game/speedware', { campaign_id: s.id }))).not.toEqual([200, undefined]);
    await s.turnOf(s.guard);
    await s.turnOf(s.player);
    expect((await s.who(s.player)).no_action).toBe(false);
    expect((await s.attack(s.player, s.guard)).attack.hit).toBe(true);
  });

  it('is this Round while the Turn is still to come, and comes back with an undone Turn', async () => {
    const s = await scene();
    await s.begin(s.player);
    await s.hurtGuard(4);
    expect(await s.who(s.guard)).toMatchObject({ no_action: true });
    await s.turnOf(s.guard);
    expect(await refused(s.attack(s.guard, s.player))).toBe(INJURY_ERRORS.NO_ACTION);
    await s.turnOf(s.player);
    expect((await s.who(s.guard)).no_action).toBe(false);
    await s.hurtGuard(4);
    s.theirs();
    const v = await s.view();
    ok(await post(`${s.url}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
    await s.turnOf(s.guard);
    expect((await s.who(s.guard)).no_action).toBe(false);
  });

  it('hurt again in a Turn whose Action is lost: the next one is lost too', async () => {
    const s = await scene();
    await s.begin(s.player);
    await s.hurtGuard(4);
    await s.turnOf(s.guard);
    s.theirs(); // it can be suffered again
    await s.hurtGuard(4);
    expect((await s.who(s.guard)).no_action).toBe(true);
    for (const lost of [true, false]) {
      await s.turnOf(s.player);
      await s.turnOf(s.guard);
      expect((await s.who(s.guard)).no_action).toBe(lost);
    }
  });

  it('before Initiative it is the one of the first Round', async () => {
    const s = await scene();
    await s.hurtGuard(4);
    expect((await s.who(s.guard)).no_action).toBe(false);
    await s.begin(s.guard);
    expect((await s.who(s.guard)).no_action).toBe(true);
  });
});

describe('moving on foot', () => {
  const hp = async (s: Awaited<ReturnType<typeof scene>>, cid: string) => (await s.who(cid)).hp!.current;
  it('too far hurts again at the end of the Turn, once per injury, on either side', async () => {
    const s = await scene();
    await s.begin(s.player);
    await s.mine(at('Tender Ribs'));
    s.theirs(at('Tender Ribs'), at('Tender Ribs', undefined, { name: 'More Ribs' }));
    for (const [cid, costs] of [[s.player, CRITICAL_BONUS_DAMAGE], [s.guard, 2 * CRITICAL_BONUS_DAMAGE]] as const) {
      const before = await hp(s, cid);
      expect(ok(await s.moved(cid, 6)).body).toEqual({ moved: 6 });
      expect((await s.who(cid)).moved).toBe(6);
      expect(await hp(s, cid)).toBe(before);
      await s.next();
      expect(await hp(s, cid)).toBe(before - costs);
      expect((await s.who(cid)).moved).toBe(0);
    }
    await s.turnOf(s.player);
    const before = await hp(s, s.player);
    await s.next(); // nothing said about the new Turn
    expect(await hp(s, s.player)).toBe(before);
  });

  it('not for exactly that distance, with a Quick Fix, or for an injury of a minute', async () => {
    const s = await scene();
    await s.begin(s.player);
    for (const [injury, distance] of [[at('Tender Ribs'), 5], [at('Tender Ribs', undefined, { quick_fixed: true }), 50], [at('Tender Ribs', undefined, { until: { encounter: s.e.id, round: 99 } }), 50]] as const) {
      await s.mine(injury);
      await s.turnOf(s.player);
      const before = await hp(s, s.player);
      ok(await s.moved(s.player, distance));
      await s.next();
      expect(await hp(s, s.player)).toBe(before);
    }
  });

  it('can cost the next Move Action, which then allows no distance', async () => {
    const s = await scene();
    await s.begin(s.player);
    await s.mine(at('Dizzy'));
    ok(await s.moved(s.player, 6));
    await s.next();
    await s.turnOf(s.player);
    expect(await s.who(s.player)).toMatchObject({ no_move: true, can_move: false, no_action: false });
    expect(await said(s.moved(s.player, 1))).toEqual([409, INJURY_ERRORS.NO_MOVE]);
    ok(await s.moved(s.player, 0));
    await s.next();
    await s.turnOf(s.player);
    expect((await s.who(s.player)).can_move).toBe(true);
  });

  it('is said in the own Turn only, as a whole number', async () => {
    const s = await scene();
    expect(await said(s.moved(s.player, 3))).toEqual([409, INJURY_ERRORS.NOT_THEIR_TURN]);
    await s.begin(s.player);
    expect(await said(s.moved(s.guard, 3))).toEqual([409, INJURY_ERRORS.NOT_THEIR_TURN]);
    for (const wrong of [-1, 1.5, 1001, '3', null, undefined]) expect(await said(s.moved(s.player, wrong))).toEqual([400, INJURY_ERRORS.DISTANCE]);
  });
});

it('a Treatment goes to the side that was named', async () => {
  const s = await scene();
  await s.mine(at('Broken Arm', 'left'), at('Broken Arm', 'right'));
  vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation((buf) => { (buf as Uint8Array).fill(4); return buf; });
  ok(await post(`/api/game/encounter/${s.id}/end`));
  const treater_id = helperNpc(db, s.id);
  const treat = (more: object) => post('/api/game/treat-injury', { campaign_id: s.id, injury_name: 'Broken Arm', body_part: 'body', kind: 'treatment', skill: 'First Aid', skill_level: 6, treater_id, actor_tech: 6, ...more });
  expect(await said(treat({ side: 'both' }))).toEqual([400, INJURY_ERRORS.SIDE]);
  expect(ok(await treat({ side: 'right' })).body).toMatchObject({ success: true, injury: { side: 'right', treated: true } });
  expect((await s.status()).critical_injuries.map((i) => [i.side, i.treated])).toEqual([['left', false], ['right', true]]);
});
