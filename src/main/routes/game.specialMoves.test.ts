// #527: the Special Moves of Martial Arts through the real app and SQLite (Core Rulebook PDF p.179-181, FAQ p.4-5). Invented [EXAMPLE] data.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, combatService, db, encounterService, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYNTHETIC_CORE, SYN_INJURIES_BODY, SYN_INJURIES_HEAD, SYN_SPECIAL_MOVES, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { ATTACK_ERRORS } from '../../shared/combat/attackAction.js';
import { CLOSE_ERRORS } from '../../shared/combat/closeCombat.js';
import { ENCOUNTER_ERRORS } from '../../shared/combat/combatants.js';
import { GRAPPLE_ERRORS } from '../../shared/combat/grapple.js';
import { MOVE_ERRORS, type SpecialMoveId } from '../../shared/combat/specialMoves.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';
import { LUCK_ERRORS } from '../../shared/rules/luck.js';
import type { AttackRequest, SpecialMoveRequest } from '../services/combat/CombatService.js';
import type { CombatResult, EncounterView, SpecialMoveResult } from '../../shared/types/combat.js';

const [RIBS, ARM, SPINE] = SYN_INJURIES_BODY.map((r) => r.name);
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [...SYNTHETIC_CORE.weapons, { name: 'Tin Knife', type: 'melee', damage: '1d6', rof: 2, cost: 50, skill: 'Melee Weapon', melee_class: 'light', hands: 1, availability: 'costly', description: '[EXAMPLE] invented.' }],
    armor: [
      ...['Vest', 'Hat'].map((name, i) => ({ name: `Tin ${name}`, sp: 7, penalty: 0, covers: [i ? 'head' : 'body'], cost: 50, availability: 'costly', description: '[EXAMPLE]' })),
      { name: 'Tin Shield', hp: 12, penalty: 0, covers: ['body'], cost: 80, availability: 'premium', description: '[EXAMPLE]' },
    ],
  } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
/** Exactly these dice, and every one of them. */
async function dice<T>(run: (rng: () => number) => Promise<T>, values: number[]): Promise<T> {
  const left = [...values];
  const r = await run(() => { const d = left.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; });
  expect(left).toEqual([]);
  return r;
}

/** V: DEX 6, BODY 6 (2d6), WILL 5, MOVE 5, 40 HP; Karate and Judo 4, Taekwondo 2. The guard and the thug: DEX 6, BODY 5 (2d6), 20 HP, body SP 4, head SP 0; the thug knows all forms. */
async function scene(skills: Record<string, number> = { 'Martial Arts (Karate)': 4, 'Martial Arts (Judo)': 4, 'Martial Arts (Taekwondo)': 2, 'Melee Weapon': 6, Brawling: 6 }) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Forms', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: Object.entries(skills).map(([name, level]) => ({ name, level })), death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const own = (itemKey: string) => { const row = inventoryService.checkout(c, [{ itemKey, quantity: 1 }] as never, 'street').items[0].id; inventoryService.setEquipped(c, row, true); return row; };
  const knife = own('weapons:tin knife');
  const e = ok(await post('/api/game/encounter', { campaign_id: id }), 201).body.encounter as EncounterView;
  const at = `/api/game/encounter/${id}`;
  const view = async () => ok(await request(app).get(at)).body.encounter as EncounterView;
  const add = async (name: string, more: object = {}) => ok(await post(`${at}/combatants`, {
    name: `[EXAMPLE] ${name}`, stats: { REF: 8, DEX: 6, WILL: 4, MOVE: 4, BODY: 5 }, skills: { 'Melee Weapon': 4, Brawling: 4 }, hp_max: 20, armor: { head: { current: 0, max: 0 }, body: { current: 4, max: 4 } }, ...more,
  }), 201).body.combatant.id as string;
  const guard = await add('Guard', { shield: { current: 10, max: 10 } });
  const thug = await add('Thug', { skills: { 'Melee Weapon': 4, Brawling: 4, 'Martial Arts (Karate)': 4, 'Martial Arts (Judo)': 4, 'Martial Arts (Taekwondo)': 4 } });
  const player = (await view()).combatants.find((x) => x.kind === 'player')!.id;
  const row = async (which: string) => (await view()).combatants.find((x) => x.id === which)!;
  const patch = async (which: string, body: object) => ok(await request(app).patch(`${at}/combatants/${which}`).send(body));
  const move = (attackerId: string, targetId: string, what: SpecialMoveId, values: number[], more: Partial<SpecialMoveRequest> = {}): Promise<SpecialMoveResult> =>
    dice((rng) => combatService.specialMove(id, { attackerId, targetId, move: what, modifiers: [], ...more }, rng), values);
  /** A Melee Attack; `values`: the defender's d10, the attacker's, the damage. */
  const hit = (attackerId: string, targetId: string, attackKind: 'melee' | 'martial_arts' | 'brawling', values: number[], more: Partial<AttackRequest> = {}): Promise<CombatResult> => dice((rng) => combatService.resolveAttack(id, {
    encounterId: e.id, attackerId, targetId, attackKind, location: 'body', dodge: false, modifiers: [],
    ...(attackKind !== 'melee' ? {} : attackerId === player ? { weaponInventoryId: knife } : { weaponName: 'Tin Knife' }), ...more,
  } as AttackRequest, rng), values);
  const hold = async (attackerId: string, targetId: string) => dice((rng) => combatService.grab(id, { attackerId, targetId, goal: 'hold', modifiers: [] }, rng), [9, 2]);
  const roll = async () => { const d = [9, 6, 3]; encounterService.rollInitiative(id, { playerRef: 8, playerTerms: [] }, () => d.shift() ?? 2); expect((await view()).order).toEqual([player, guard, thug]); };
  const next = async () => { const v = await view(); ok(await post(`${at}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })); };
  const round = async () => { for (let i = 0; i < 3; i++) await next(); };
  const http = (attacker_id: string, target_id: string, what: string, more: object = {}) => post('/api/game/special-move', { campaign_id: id, attacker_id, target_id, move: what, in_reach: true, ...more });
  return { id, c, e, at, guard, thug, player, own, view, add, row, patch, move, hit, hold, roll, next, round, http };
}

describe('a strike', () => {
  it('meets the bulletproof glass of a vehicle (#593), unless the table says that the window is open', async () => {
    const s = await scene();
    const van = ok(await post(`/api/game/encounter/${s.id}/vehicles`, { name: '[EXAMPLE] Van', sdp: 50, glass: 100 }), 201).body.combatant.id as string;
    ok(await post(`/api/game/encounter/${s.id}/combatants/${s.guard}/condition`, { aboard: van }));
    const { strike } = await s.move(s.player, s.guard, 'bone_breaking', [2, 9, 1, 1]);
    expect(strike).toMatchObject({ window: { hp_after: 98 }, hp_after: 20 });
    expect(strike).not.toHaveProperty('aimed_injury');
    const open = ok(await s.http(s.thug, s.guard, 'bone_breaking', { no_glass: true })).body.strike;
    expect(open).not.toHaveProperty('window');
    await expect(s.move(s.thug, s.guard, 'armor_breaking', [], { noGlass: true })).rejects.toThrow(MOVE_ERRORS.NO_GLASS);
  });
  it('is one attack with its own form that takes the whole Action, and gives its injury also when armor stops the damage', async () => {
    const s = await scene();
    await s.roll();
    const { strike } = await s.move(s.player, s.guard, 'bone_breaking', [2, 9, 1, 1]); // 6 + 4 + 9 against 6 + 2; 2 against half of SP 4
    expect(strike).toMatchObject({
      special_move: 'bone_breaking', attack: { hit: true, rollResult: 19, skill: 4 }, defense: { total: 8 }, damage_dice: '2d6',
      damage: { penetrating_damage: 0, bonus_damage: 5 }, hp_after: 15, aimed_injury: { name: RIBS },
    });
    expect(strike).not.toHaveProperty('prone');
    expect(await s.row(s.guard)).toMatchObject({ hp: { current: 15 }, armor: { body: { current: 4 } }, critical_injuries: [{ name: RIBS, body_part: 'body', treated: false }] });
    await expect(s.hit(s.player, s.guard, 'martial_arts', [])).rejects.toThrow(ATTACK_ERRORS.USED);
    await s.round();
    await s.hit(s.player, s.guard, 'martial_arts', [9, 2]);
    await expect(s.move(s.player, s.guard, 'bone_breaking', [])).rejects.toThrow(MOVE_ERRORS.WHOLE_ACTION);
    await s.hit(s.player, s.guard, 'martial_arts', [9, 2]); // the refusal cost nothing
  });

  it('never gives the same injury twice, and two sixes give another one next to it', async () => {
    const s = await scene();
    const double = await s.move(s.player, s.guard, 'bone_breaking', [2, 9, 6, 6, 1, 1, 3, 3]); // the table says the ribs first, which they have by now
    expect(double.strike).toMatchObject({ damage: { penetrating_damage: 10, bonus_damage: 10 }, hp_after: 0, aimed_injury: { name: RIBS }, critical_injuries: [{ roll: 6 }] });
    await s.patch(s.guard, { hp_current: 20 });
    const again = (await s.move(s.player, s.guard, 'bone_breaking', [2, 9, 1, 1])).strike!;
    expect(again).toMatchObject({ damage: { bonus_damage: 0 }, hp_after: 20 });
    expect(again).not.toHaveProperty('aimed_injury');
    expect((await s.row(s.guard)).critical_injuries).toHaveLength(2);
  });

  it('a stored injury without a name does not stop the hit', () => {
    const out = combatService.applyHit(
      { hp: { current: 20, max: 20 }, injuries: [{ body_part: 'body', treated: false }], sources: [], deathSavePenalty: 0 } as never,
      { kind: 'direct', damage: { amount: 0 }, named: { name: RIBS, body_part: 'body', treated: false } } as never,
    );
    expect(out.aimedInjury).toMatchObject({ name: RIBS });
  });

  it('at the head it is an Aimed Shot, and the skull cracks after the damage is counted', async () => {
    const s = await scene();
    const { strike } = await s.move(s.player, s.guard, 'bone_breaking', [2, 8, 2, 2], { head: true }); // 6 + 4 - 8 + 8 against 8
    expect(strike).toMatchObject({ attack: { rollResult: 10, applied_modifiers: [{ value: -8 }] }, damage: { location: 'head', multiplier: 2, penetrating_damage: 8, bonus_damage: 5 }, hp_after: 7, aimed_injury: { name: 'Cracked Skull', body_part: 'head' } });
    expect((await s.move(s.player, s.guard, 'bone_breaking', [2, 8, 1, 1], { head: true })).strike).toMatchObject({ damage: { multiplier: 3 } });
    expect((await s.move(s.thug, s.guard, 'pressure_point', [2, 8, 1, 1], { head: true }).catch((e: Error) => e.message))).toBe(MOVE_ERRORS.STAT); // WILL 4
    await s.patch(s.thug, { stats: { REF: 8, DEX: 6, WILL: 5, MOVE: 4, BODY: 5 } });
    await s.patch(s.guard, { hp_current: 20 });
    expect((await s.move(s.thug, s.guard, 'pressure_point', [2, 9, 1, 1], { head: true })).strike).toMatchObject({ aimed_injury: { name: SYN_INJURIES_HEAD[0].name } });
  });

  it('hurts a Mortally Wounded target although armor stops the damage', async () => {
    const s = await scene();
    await s.patch(s.guard, { hp_current: 0 });
    const { strike } = await s.move(s.player, s.guard, 'pressure_point', [2, 9, 1, 1, 3, 3]); // #530: the strike's own injury hurts them, so they suffer another one
    expect(strike).toMatchObject({ aimed_injury: { name: SPINE }, critical_injuries: [{ roll: 6 }], death_save_required: true });
    expect(await s.row(s.guard)).toMatchObject({ death_save_penalty: 1, critical_injuries: [{ roll: 6 }, { name: SPINE }] });
  });

  it('works on the player, and something in the way takes the hit and nothing else happens', async () => {
    const s = await scene();
    s.own('armor:tin vest');
    expect((await s.move(s.thug, s.player, 'bone_breaking', [2, 9, 1, 1])).strike).toMatchObject({ hp_before: 40, hp_after: 35, aimed_injury: { name: RIBS } });
    expect((await request(app).get(`/api/game/combat-status/${s.id}`)).body.critical_injuries).toMatchObject([{ name: RIBS }]);
    const { strike } = await s.move(s.player, s.guard, 'flying_kick', [5, 3, 3], { interpose: true, moved: true });
    expect(strike).toMatchObject({ shield: { hp_after: 4 }, hp_after: 20 });
    expect(await s.row(s.guard)).toMatchObject({ prone: false, critical_injuries: [], hp: { current: 20 } });
  });

  it('a Flying Kick knocks down, needs a run-up and somebody who can move, and uses its own level', async () => {
    const s = await scene();
    await expect(s.move(s.player, s.guard, 'flying_kick', [])).rejects.toThrow(MOVE_ERRORS.NOT_MOVED);
    const { strike } = await s.move(s.player, s.guard, 'flying_kick', [2, 9, 3, 3], { moved: true });
    expect(strike).toMatchObject({ attack: { skill: 2, rollResult: 17 }, prone: true, damage: { penetrating_damage: 4, bonus_damage: 0 }, hp_after: 16 });
    expect((await s.row(s.guard)).prone).toBe(true);
    expect((await s.move(s.player, s.thug, 'flying_kick', [9, 2], { moved: true })).strike).toMatchObject({ attack: { hit: false } });
    expect((await s.row(s.thug)).prone).toBe(false);
    expect((await s.move(s.thug, s.player, 'flying_kick', [2, 9, 1, 1], { moved: true })).strike).toMatchObject({ prone: true });
    await expect(s.move(s.player, s.guard, 'flying_kick', [], { moved: true })).rejects.toThrow(MOVE_ERRORS.CANNOT_MOVE);
  });
});

describe('Armor Breaking', () => {
  it('takes SP off all worn armor after a hit with a weapon and one with Martial Arts, once per Turn', async () => {
    const s = await scene();
    await expect(s.move(s.player, s.guard, 'armor_breaking', [])).rejects.toThrow(MOVE_ERRORS.NO_TURNS);
    await s.roll();
    await s.hit(s.player, s.guard, 'melee', [2, 9, 1]);
    await expect(s.move(s.player, s.guard, 'armor_breaking', [])).rejects.toThrow(MOVE_ERRORS.COMBO);
    await s.hit(s.player, s.guard, 'martial_arts', [2, 9, 1, 1]);
    await expect(s.move(s.player, s.thug, 'armor_breaking', [])).rejects.toThrow(MOVE_ERRORS.COMBO);
    expect(await s.move(s.player, s.guard, 'armor_breaking', [3])).toMatchObject({ roll: { total: 13, stat: 6, skill: 4 }, dv: 12, success: true, ablated: [{ name: 'Armor (body)', sp_before: 4, sp_after: 1 }] });
    expect(await s.row(s.guard)).toMatchObject({ armor: { body: { current: 1 }, head: { current: 0 } }, hp: { current: 20 } });
    await expect(s.move(s.player, s.guard, 'armor_breaking', [])).rejects.toThrow(MOVE_ERRORS.USED);
    await s.round();
    await expect(s.move(s.player, s.guard, 'armor_breaking', [])).rejects.toThrow(MOVE_ERRORS.COMBO);
  });

  it('a tie with the DV fails and is still the try of this Turn; an attack that something else took is no hit', async () => {
    const s = await scene();
    await s.roll();
    await s.hit(s.player, s.guard, 'melee', [2, 9, 1]);
    await s.hit(s.player, s.guard, 'martial_arts', [5, 1, 1], { interpose: true });
    await expect(s.move(s.player, s.guard, 'armor_breaking', [])).rejects.toThrow(MOVE_ERRORS.COMBO);
    await s.hit(s.thug, s.guard, 'melee', [2, 9, 1]);
    await s.hit(s.thug, s.guard, 'martial_arts', [2, 9, 1, 1]);
    const r = await s.move(s.thug, s.guard, 'armor_breaking', [2]);
    expect(r).toMatchObject({ success: false, roll: { total: 12 } });
    expect(r).not.toHaveProperty('ablated');
    await expect(s.move(s.thug, s.guard, 'armor_breaking', [])).rejects.toThrow(MOVE_ERRORS.USED);
  });

  it("wears down every worn piece of the player's, each once", async () => {
    const s = await scene();
    const rows = [s.own('armor:tin vest'), s.own('armor:tin hat')];
    await s.roll();
    await s.hit(s.thug, s.player, 'melee', [2, 9, 1]);
    await s.hit(s.thug, s.player, 'martial_arts', [2, 9, 1, 1]);
    const { ablated } = await s.move(s.thug, s.player, 'armor_breaking', [5]);
    expect(ablated!.map((a) => [a.inventory_id, a.sp_before, a.sp_after]).sort()).toEqual(rows.map((r) => [r, 7, 4]).sort());
    expect((await request(app).get(`/api/game/combat-status/${s.id}`)).body.armor).toMatchObject({ head_sp: { current: 4 }, body_sp: { current: 4 } });
  });
});

describe('Counter Throw', () => {
  it('throws somebody whose Melee Attack was dodged, an Action without a Grapple', async () => {
    const s = await scene();
    await s.roll();
    await expect(s.move(s.player, s.guard, 'counter_throw', [])).rejects.toThrow(MOVE_ERRORS.NOT_DODGED);
    await s.hit(s.guard, s.player, 'melee', [9, 2]);
    await expect(s.move(s.player, s.thug, 'counter_throw', [])).rejects.toThrow(MOVE_ERRORS.NOT_DODGED); // only whoever attacked
    expect(await s.move(s.player, s.guard, 'counter_throw', [5])).toMatchObject({ success: true, target: { damage: 6, hp_before: 20, hp_after: 14 } });
    expect(await s.row(s.guard)).toMatchObject({ prone: true, hp: { current: 14 } });
    await expect(s.hit(s.player, s.guard, 'martial_arts', [])).rejects.toThrow(ATTACK_ERRORS.USED);
  });

  it('one that landed spoils it until the next own Turn is over', async () => {
    const s = await scene();
    await s.roll();
    await s.hit(s.guard, s.player, 'melee', [9, 2]);
    await s.hit(s.thug, s.player, 'brawling', [2, 9, 1, 1]);
    await expect(s.move(s.player, s.guard, 'counter_throw', [])).rejects.toThrow(MOVE_ERRORS.NOT_DODGED);
    await s.next(); // the end of V's Turn
    expect((await s.row(s.player)).turn_log?.faced).toEqual({ hit: false, dodged: [] });
    await s.hit(s.guard, s.player, 'melee', [9, 2]);
    await s.next();
    await s.next(); // V again, in the next Round
    expect((await s.move(s.player, s.guard, 'counter_throw', [2])).success).toBe(true); // 12 against 11
  });

  it('ends a Grapple between the two and no other one', async () => {
    const s = await scene();
    await s.hold(s.guard, s.player);
    await s.roll();
    await s.hit(s.thug, s.player, 'melee', [9, 2]);
    await s.move(s.player, s.thug, 'counter_throw', [8]);
    expect((await s.row(s.player)).grapple?.other).toBe(s.guard);
    await s.round();
    await s.hit(s.guard, s.player, 'melee', [9, 2]);
    await s.move(s.player, s.guard, 'counter_throw', [8]);
    expect((await s.row(s.player)).grapple).toBeNull();
  });
});

describe('Grab Escape', () => {
  it('needs two hits on whoever holds them; then they are free and the arm breaks, without an Action', async () => {
    const s = await scene();
    await s.hold(s.guard, s.player);
    await s.roll();
    await s.hit(s.player, s.guard, 'brawling', [2, 9, 1, 1]);
    await expect(s.move(s.player, s.guard, 'grab_escape', [])).rejects.toThrow(MOVE_ERRORS.TWO_HITS);
    await expect(s.move(s.player, s.thug, 'grab_escape', [])).rejects.toThrow(MOVE_ERRORS.NOT_HELD);
    await s.hit(s.player, s.guard, 'martial_arts', [2, 9, 1, 1]);
    const r = await s.move(s.player, s.guard, 'grab_escape', [6]); // 6 + 4 - 2 + 6 against 13
    expect(r).toMatchObject({ success: true, roll: { total: 14, applied_modifiers: [{ source: 'grapple', value: -2 }] }, injury: { name: ARM }, target: { damage: 5, hp_before: 20, hp_after: 15 } });
    expect([(await s.row(s.player)).grapple, (await s.row(s.guard)).grapple]).toEqual([null, null]);
    expect((await s.row(s.guard)).critical_injuries).toMatchObject([{ name: ARM }]);
  });

  it('a broken arm does not break again, on the player either', async () => {
    const s = await scene();
    for (const again of [false, true]) {
      if (again) await s.round(); else { await s.hold(s.player, s.thug); await s.roll(); }
      if (again) await s.hold(s.player, s.thug);
      await s.hit(s.thug, s.player, 'brawling', [2, 9, 1, 1]);
      await s.hit(s.thug, s.player, 'brawling', [2, 9, 1, 1]);
      const r = await s.move(s.thug, s.player, 'grab_escape', [8]);
      expect(r.target).toMatchObject({ damage: again ? 0 : 5 });
      expect(r.injury?.name).toBe(again ? undefined : ARM);
    }
  });
});

describe('refusals', () => {
  it('a form nobody learned, a STAT nobody knows, an injury or a row the catalog lacks', async () => {
    const s = await scene({ 'Martial Arts (Karate)': 0, 'Martial Arts (Aikido)': 6 });
    await expect(s.move(s.player, s.guard, 'bone_breaking', [])).rejects.toThrow(MOVE_ERRORS.NO_FORM); // the best form does not count
    await expect(s.move(s.guard, s.player, 'flying_kick', [], { moved: true })).rejects.toThrow(MOVE_ERRORS.NO_FORM);
    await s.patch(s.thug, { stats: { REF: 8, DEX: 6, BODY: 5 } });
    await expect(s.move(s.thug, s.guard, 'bone_breaking', [])).rejects.toThrow(MOVE_ERRORS.NO_STAT);
    await s.patch(s.thug, { stats: { REF: 8, DEX: 6, WILL: 4, BODY: 5 } });
    const rows = vi.spyOn(gameDataService, 'getSpecialMoves');
    rows.mockReturnValue(SYN_SPECIAL_MOVES.map((r) => (r.injury ? { ...r, injury: 'Nothing Such' } : r)));
    await expect(s.move(s.thug, s.guard, 'bone_breaking', [])).rejects.toThrow(MOVE_ERRORS.NO_INJURY);
    rows.mockReturnValue([]);
    await expect(s.move(s.thug, s.guard, 'bone_breaking', [])).rejects.toThrow(MOVE_ERRORS.NO_ROW);
    rows.mockRestore();
    ok(await post(`${s.at}/combatants/${s.thug}/condition`, { unconscious: true }));
    await expect(s.move(s.thug, s.guard, 'bone_breaking', [])).rejects.toThrow(GRAPPLE_ERRORS.UNCONSCIOUS);
    await s.patch(s.guard, { defeated: true });
    await expect(s.move(s.thug, s.guard, 'armor_breaking', [])).rejects.toThrow(ENCOUNTER_ERRORS.COMBATANT_DEFEATED);
  });

  it('a Defense does none, a strike neither', async () => {
    const s = await scene();
    db.getDatabase().prepare("UPDATE encounter_combatants SET defense_spot = '' WHERE id = ?").run(s.thug);
    for (const what of ['bone_breaking', 'counter_throw'] as const) await expect(s.move(s.thug, s.guard, what, [])).rejects.toThrow(MOVE_ERRORS.BY_DEFENSE);
  });

  it('through HTTP: fixed texts, and nothing is spent', async () => {
    const s = await scene();
    await s.roll();
    expect(await said(s.http(s.player, s.guard, 'moonwalk'))).toEqual([400, MOVE_ERRORS.MOVE]);
    expect(await said(s.http(s.player, s.guard, '__proto__'))).toEqual([400, MOVE_ERRORS.MOVE]);
    expect(await said(s.http(s.player, s.guard, 'bone_breaking', { in_reach: undefined }))).toEqual([400, CLOSE_ERRORS.REACH_REQUIRED]);
    expect(await said(s.http(s.player, s.guard, 'bone_breaking', { in_reach: false }))).toEqual([409, CLOSE_ERRORS.OUT_OF_REACH]);
    expect(await said(s.http(s.player, s.guard, 'bone_breaking', { moved: true }))).toEqual([400, MOVE_ERRORS.MOVED]);
    expect(await said(s.http(s.player, s.guard, 'flying_kick', { head: true, moved: true }))).toEqual([400, MOVE_ERRORS.HEAD]);
    expect(await said(s.http(s.player, s.guard, 'armor_breaking', { interpose: true }))).toEqual([400, MOVE_ERRORS.NO_SHIELD]);
    expect(await said(s.http(s.player, s.player, 'bone_breaking'))).toEqual([400, ENCOUNTER_ERRORS.SAME_COMBATANT]);
    expect(await said(s.http(s.thug, s.guard, 'bone_breaking', { luck_spent: 1 }))).toEqual([400, LUCK_ERRORS.ROLL_TYPE]);
    expect(await said(s.http(s.player, s.guard, 'armor_breaking', { luck_spent: 2 }))).toEqual([409, MOVE_ERRORS.COMBO]);
    expect(await said(s.http(s.player, s.guard, 'counter_throw', { luck_spent: 2 }))).toEqual([409, MOVE_ERRORS.NOT_DODGED]);
    expect((await s.row(s.player)).turn_action).toBeNull();
    const luck = async () => (await request(app).get(`/api/game/character/${s.id}`)).body.character.current_luck ?? 5;
    expect(await luck()).toBe(5);
    const r = ok(await s.http(s.player, s.guard, 'bone_breaking', { luck_spent: 2 })).body as SpecialMoveResult;
    expect(r.strike?.attack.applied_modifiers).toContainEqual(expect.objectContaining({ source: 'luck', value: 2 }));
    expect(await luck()).toBe(3);
    expect(await said(s.http(s.player, s.guard, 'flying_kick', { moved: true }))).toEqual([409, NETRUN_ERRORS.MEAT_USED]);
    expect(await said(s.http(s.thug, '99999999-9999-4999-8999-999999999999', 'bone_breaking'))).toEqual([404, 'Combatant not found']);
  });

  it('while the GM plays the character these are not the player\'s to do', async () => {
    const s = await scene();
    const spy = vi.spyOn(inventoryService, 'isGmControlled').mockReturnValue(true);
    for (const what of ['bone_breaking', 'armor_breaking', 'counter_throw']) expect(await said(s.http(s.player, s.guard, what))).toEqual([409, CONTROL_ERRORS.GM]);
    spy.mockRestore();
  });
});

it('what a character did and faced in the Turn does not pass to the next one', async () => {
  const s = await scene();
  await s.roll();
  await s.hit(s.guard, s.player, 'melee', [9, 2]); // dodged: the player could throw them
  await s.hit(s.player, s.guard, 'melee', [2, 9, 1]);
  await s.patch(s.player, { defeated: true });
  expect((await s.row(s.guard)).turn_log?.faced).not.toEqual([]);
  await campaignManager.assignCharacter(s.id, {
    name: '[EXAMPLE] W', role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [{ name: 'Martial Arts (Judo)', level: 4 }], death_save: 6, critical_injuries: [],
  } as never);
  expect(await s.row(s.player)).toMatchObject({ defeated: false, turn_action: null });
  expect(JSON.stringify([(await s.row(s.player)).turn_log, (await s.row(s.guard)).turn_log])).not.toMatch(new RegExp(`${s.guard}|${s.player}`));
});

it('who lost a Facedown to the target strikes at -2, and nobody else (#626)', async () => {
  const s = await scene();
  encounterService.facedowns.write(s.id, { fears: [{ id: 'f', by: 'player', name: '[EXAMPLE] Guard', row: s.guard, at: '2026-01-01' }] });
  const held = async (target: string) => (await s.move(s.player, target, 'bone_breaking', [9, 2])).strike!.attack.applied_modifiers!.filter((t) => t.source === 'fear').length;
  expect([await held(s.guard), await held(s.thug)]).toEqual([1, 0]);
});
