// #528: an ambush before Initiative through the real app and SQLite (Core Rulebook PDF p.127, p.400, FAQ p.3). Invented [EXAMPLE] data.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, combatService, db, encounterService, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYNTHETIC_CORE, SYN_RANGE_TABLE, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { AMBUSH_ERRORS } from '../../shared/combat/ambush.js';
import { ENCOUNTER_ERRORS, TURN_ERRORS } from '../../shared/combat/combatants.js';
import { FIRE_ERRORS } from '../../shared/combat/fireModes.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';
import { LUCK_ERRORS } from '../../shared/rules/luck.js';
import type { AmbushRequest, AreaAttackRequest, AreaTarget, AttackRequest, GrabRequest } from '../services/combat/CombatService.js';
import type { AmbushResult, AreaAttackResult, CombatResult, EncounterView, SuppressionResult } from '../../shared/types/combat.js';

const weapon = (name: string, more: object = {}) => ({
  name, type: 'ranged', skill: 'Handgun', damage: '4d6', rof: 2, magazine: 8, hands: 1, ammo_type: 'bullet', cost: 50, availability: 'costly', description: '[EXAMPLE] invented.', ...more,
});
const skill = (name: string, stat: string) => ({ name, stat, category: 'awareness', description: 'A synthetic skill.' });
const RANGED = ['Quick Pistol', 'Dart Gun', 'Tin Bow', 'Grenade Launcher', 'Loud Rifle'];
const seed = (over: object = {}) => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [
      weapon('Quick Pistol'), weapon('Dart Gun'), weapon('Tin Bow', { skill: 'Archery', rof: 1, ammo_type: 'arrow', magazine: undefined }),
      weapon('Loud Rifle', { skill: 'Shoulder Arms', rof: 1, alt_fire: { autofire: 4, suppressive_fire: true, shotgun_shell: true } }), weapon('Grenade Launcher', { skill: 'Heavy Weapons', damage: '3d6', rof: 1, ammo_type: 'grenade' }),
      weapon('Tin Knife', { type: 'melee', skill: 'Melee Weapon', melee_class: 'light', damage: '1d6', ammo_type: undefined, magazine: undefined }),
    ],
    skills: [...SYNTHETIC_CORE.skills.filter((s: { name: string }) => !/^(Stealth|Perception|Concentration|Autofire)$/.test(s.name)), skill('Stealth', 'DEX'), skill('Perception', 'INT'), skill('Concentration', 'WILL'), skill('Autofire', 'REF')],
    'range-table': [...SYN_RANGE_TABLE, ...RANGED.map((name) => ({ name: `[EXAMPLE] ${name} range`, mode: 'single', weapon: name, bands: [{ from: 0, to: 9, dv: 10 }, { from: 10, to: 60, dv: 15 }] }))],
    ...over,
  } as never);
  gameDataService.reloadGameData();
};
beforeAll(() => { seed(); });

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
const refused = (p: Promise<unknown>) => p.then(() => 'not refused', (e: Error) => e.message);

/** V: Stealth 6 + 4, Perception 5 + 2. An NPC: Stealth 6 + 3, Perception 4 + 2, DEX 6 without Evasion, REF 8. */
async function scene({ hp = 40 } = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Alley', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: hp, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: Object.entries({ Stealth: 4, Perception: 2, 'Melee Weapon': 4, Brawling: 4, 'Martial Arts (Karate)': 4 }).map(([name, level]) => ({ name, level })), death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const knife = inventoryService.checkout(c, [{ itemKey: 'weapons:tin knife', quantity: 1 }] as never, 'street').items[0].id;
  inventoryService.setEquipped(c, knife, true);
  const e = ok(await post('/api/game/encounter', { campaign_id: id }), 201).body.encounter as EncounterView;
  const at = `/api/game/encounter/${id}`;
  const view = async () => ok(await request(app).get(at)).body.encounter as EncounterView;
  const add = async (name: string, more: object = {}) => ok(await post(`${at}/combatants`, {
    name: `[EXAMPLE] ${name}`, stats: { INT: 4, REF: 8, DEX: 6, WILL: 4, MOVE: 4, BODY: 5 }, skills: { Stealth: 3, Perception: 2, Handgun: 4, Archery: 4, 'Melee Weapon': 4, Brawling: 4, 'Heavy Weapons': 4 }, hp_max: 20, ...more,
  }), 201).body.combatant.id as string;
  const guard = await add('Guard', { shield: { current: 10, max: 10 } });
  const thug = await add('Thug');
  const player = (await view()).combatants.find((x) => x.kind === 'player')!.id;
  const row = async (which: string) => (await view()).combatants.find((x) => x.id === which)!;
  const patch = async (which: string, body: object) => ok(await request(app).patch(`${at}/combatants/${which}`).send(body));
  const ambush = (ambushers: string[], victims: string[], values: number[], more: Partial<AmbushRequest> = {}): Promise<AmbushResult> => dice((rng) => combatService.ambush(id, { ambushers, victims, ...more }, rng), values);
  /** Nobody notices: V and the thug wait for the guard. */
  const hidden = () => ambush([player, thug], [guard], [5, 5, 2]);
  const attack = (attackerId: string, targetId: string, attackKind: AttackRequest['attackKind'], values: number[], more: Partial<AttackRequest> = {}): Promise<CombatResult> => dice((rng) => combatService.resolveAttack(id, {
    encounterId: e.id, attackerId, targetId, attackKind, location: 'body', dodge: false, modifiers: [], ...(attackKind === 'ranged' ? { distance: 5 } : {}),
    ...(attackKind !== 'melee' ? {} : attackerId === player ? { weaponInventoryId: knife } : { weaponName: 'Tin Knife' }), ...more,
  } as AttackRequest, rng), values);
  const area = (attackerId: string, targets: AreaTarget[], values: number[], more: Partial<AreaAttackRequest>) => dice((rng) => combatService.areaAttack(id, {
    encounterId: e.id, attackerId, targets, modifiers: [], ...more,
  } as AreaAttackRequest, rng), values);
  const grab = (attackerId: string, targetId: string, values: number[], more: Partial<GrabRequest> = {}) => dice((rng) => combatService.grab(id, { attackerId, targetId, goal: 'hold', modifiers: [], ...more } as GrabRequest, rng), values);
  const initiative = () => { let d = 9; encounterService.rollInitiative(id, { playerRef: 8, playerTerms: [] }, () => (d -= 2)); };
  const http = (body: object) => post(`${at}/ambush`, body);
  return { id, c, e, at, knife, guard, thug, player, view, add, row, patch, ambush, hidden, attack, area, grab, initiative, http };
}

describe('the roll', () => {
  it('compares every Stealth with every Perception; one that is noticed raises the alarm, and a tie is noticed', async () => {
    const s = await scene();
    const r = await s.ambush([s.player, s.thug], [s.guard], [9, 2, 5]); // 19 and 11 against 11
    expect(r).toMatchObject({ alarm: true, noticed_by: [s.guard] });
    expect(r.rolls).toMatchObject([
      { id: s.player, side: 'ambusher', stat: 6, skill: 4, total: 19 }, { id: s.thug, side: 'ambusher', stat: 6, skill: 3, total: 11 }, { id: s.guard, side: 'victim', stat: 4, skill: 2, total: 11 },
    ]);
    expect((await s.view()).ambush).toEqual({ ambushers: [s.player, s.thug], victims: [s.guard], alarm: true, held: [], killed: [] });
    expect(await refused(s.attack(s.player, s.guard, 'melee', []))).toBe(AMBUSH_ERRORS.ROLL_INITIATIVE);
    s.initiative();
    await s.attack(s.player, s.guard, 'melee', [2, 9, 3]);
  });

  it('gives everybody who hid one attack when nobody notices', async () => {
    const s = await scene();
    expect(await s.hidden()).toMatchObject({ alarm: false, noticed_by: [] });
    expect((await s.view()).ambush).toMatchObject({ alarm: false, held: [s.player, s.thug] });
  });

  it('counts wounds, and puts modifiers and Luck into the own roll only, on either side', async () => {
    const s = await scene({ hp: 15 }); // Seriously Wounded
    const r = await s.ambush([s.thug], [s.player], [2, 5], { modifiers: [{ source: 'manual', label: 'Dark', value: -1 }], luck: 2 });
    expect(r.rolls[0]).toMatchObject({ total: 11, applied_modifiers: [] });
    expect(r.rolls[1]).toMatchObject({ total: 11, applied_modifiers: [{ source: 'wound', value: -2 }, { source: 'manual', value: -1 }, { source: 'luck', value: 2 }] });
    expect(r.alarm).toBe(true);
    expect((await request(app).get(`/api/game/character/${s.id}`)).body.character.current_luck).toBe(3);
  });

  it('refuses modifiers and Luck when the player rolls nothing, and spends none', async () => {
    const s = await scene();
    for (const more of [{ luck: 2 }, { modifiers: [{ source: 'manual' as const, label: 'x', value: 1 }] }]) expect(await refused(s.ambush([s.thug], [s.guard], [], more))).toBe(AMBUSH_ERRORS.NOT_IN);
    encounterService.setUnconscious(s.id, s.player, true);
    expect(await refused(s.ambush([s.thug], [s.player], [], { luck: 1 }))).toBe(AMBUSH_ERRORS.NOT_IN);
    expect((await request(app).get(`/api/game/character/${s.id}`)).body.character.current_luck ?? 5).toBe(5);
    expect((await s.view()).ambush).toBeNull();
  });

  it('an Unconscious victim rolls nothing and notices nothing', async () => {
    const s = await scene();
    encounterService.setUnconscious(s.id, s.guard, true);
    const r = await s.ambush([s.player], [s.guard], [2]);
    expect(r).toMatchObject({ alarm: false, noticed_by: [] });
    expect(r.rolls).toHaveLength(1);
  });
});

describe('what refuses it, before any die', () => {
  it('both sides, Initiative, a second one, somebody who cannot take part', async () => {
    const s = await scene();
    expect(await refused(s.ambush([s.player], [s.player, s.guard], []))).toBe(AMBUSH_ERRORS.BOTH);
    encounterService.setUnconscious(s.id, s.thug, true);
    expect(await refused(s.ambush([s.thug], [s.guard], []))).toBe(AMBUSH_ERRORS.OUT);
    encounterService.setUnconscious(s.id, s.thug, false);
    await s.patch(s.thug, { defeated: true });
    expect(await refused(s.ambush([s.thug], [s.guard], []))).toBe(ENCOUNTER_ERRORS.COMBATANT_DEFEATED);
    await s.patch(s.thug, { defeated: false });
    encounterService.setDefenseSpot(s.id, s.thug, '');
    expect(await refused(s.ambush([s.player], [s.thug], []))).toBe(AMBUSH_ERRORS.DEFENSE);
    encounterService.setDefenseSpot(s.id, s.thug, null);
    await s.ambush([s.player], [s.guard], [9, 2]);
    expect(await refused(s.ambush([s.player], [s.guard], []))).toBe(AMBUSH_ERRORS.ROLLED);
    const t = await scene();
    t.initiative();
    expect(await refused(t.ambush([t.player], [t.guard], []))).toBe(AMBUSH_ERRORS.TOO_LATE);
  });

  it('a STAT nobody knows, a REF Initiative will need, a catalog without the Skills, a blast that waits', async () => {
    const s = await scene();
    const stranger = await s.add('Stranger', { stats: { REF: 5 } });
    expect(await refused(s.ambush([s.player], [stranger], []))).toBe(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING);
    const nobody = await s.add('Nobody', { stats: { INT: 5 } });
    expect(await refused(s.ambush([s.player], [s.guard], []))).toBe(TURN_ERRORS.INITIATIVE_REF_MISSING);
    ok(await request(app).delete(`${s.at}/combatants/${nobody}`), 204);
    await s.area(s.thug, [], [2], { mode: 'blast', attackKind: 'ranged', weaponName: 'Grenade Launcher', distance: 20 });
    expect(await refused(s.ambush([s.player], [s.guard], []))).toBe(FIRE_ERRORS.BLAST_WAITS);
    const t = await scene();
    seed({ skills: SYNTHETIC_CORE.skills.filter((k: { name: string }) => !/^(Stealth|Perception)$/.test(k.name)) });
    try {
      expect(await refused(t.ambush([t.player], [t.guard], []))).toBe(AMBUSH_ERRORS.NO_SKILLS);
    } finally { seed(); }
  });
});

describe('the attack that was held', () => {
  it('is one each, whatever the rate of fire, hit or miss, and a refused one costs nothing', async () => {
    const s = await scene();
    await s.hidden();
    expect(await refused(s.attack(s.thug, s.player, 'ranged', [], { weaponName: 'Quick Pistol' }))).toBe(AMBUSH_ERRORS.NOT_A_VICTIM);
    expect(await refused(s.attack(s.guard, s.player, 'melee', []))).toBe(AMBUSH_ERRORS.NOT_YET);
    const r = await s.attack(s.thug, s.guard, 'ranged', [2], { weaponName: 'Quick Pistol', distance: 20 }); // 8 + 4 + 2 against 15
    expect(r).toMatchObject({ attack: { hit: false }, unseen: true });
    expect(await refused(s.attack(s.thug, s.guard, 'ranged', [], { weaponName: 'Quick Pistol' }))).toBe(AMBUSH_ERRORS.NOT_YET);
    expect((await s.view()).ambush!.held).toEqual([s.player]);
    const last = await s.attack(s.player, s.guard, 'melee', [2, 3]); // the last one lands as well
    expect(last).toMatchObject({ defense: { mode: 'none' }, attack: { hit: true }, unseen: true, hp_after: 17 });
    for (const who of [s.guard, s.player]) expect(await refused(s.attack(who, who === s.guard ? s.player : s.guard, 'melee', []))).toBe(AMBUSH_ERRORS.ROLL_INITIATIVE);
    s.initiative();
    expect((await s.view()).ambush).toMatchObject({ alarm: false, held: [], victims: [s.guard] });
    expect(await s.attack(s.player, s.guard, 'melee', [2, 9, 3])).toMatchObject({ defense: { mode: 'opposed' } });
  });

  it('cannot be dodged or blocked, not even at the head, and those refusals keep it', async () => {
    const s = await scene();
    await s.hidden();
    expect(await refused(s.attack(s.thug, s.guard, 'ranged', [], { weaponName: 'Quick Pistol', dodge: true }))).toBe(AMBUSH_ERRORS.UNSEEN);
    expect(await refused(s.attack(s.player, s.guard, 'melee', [], { interpose: true }))).toBe(AMBUSH_ERRORS.UNSEEN);
    expect(await s.attack(s.player, s.guard, 'melee', [2, 3], { location: 'head' })).toMatchObject({ attack: { hit: true }, damage: { location: 'head', multiplier: 2 }, hp_after: 14 });
    expect((await s.view()).ambush!.held).toEqual([s.thug]);
  });

  it('works on the player, who senses nothing either', async () => {
    const s = await scene();
    await s.ambush([s.thug], [s.player], [9, 2]);
    expect(await refused(s.attack(s.thug, s.player, 'ranged', [], { weaponName: 'Quick Pistol', dodge: true }))).toBe(AMBUSH_ERRORS.UNSEEN);
    expect(await s.attack(s.thug, s.player, 'melee', [2, 4])).toMatchObject({ defense: { mode: 'none' }, unseen: true, hp_after: 36, death_save_required: false });
  });

  it('is used up by a Grab, a strike of Martial Arts and Suppressive Fire; a shell needs a victim in front of it', async () => {
    const s = await scene();
    const more = await s.add('Third');
    await s.ambush([s.player, s.thug, more], [s.guard], [5, 5, 5, 2]);
    expect(await refused(s.grab(s.thug, more, []))).toBe(AMBUSH_ERRORS.NOT_A_VICTIM);
    const held = await s.grab(s.thug, s.guard, [1, 1]); // one roll, criticals and all: whoever senses nothing does not resist
    expect(held).toMatchObject({ won: true });
    expect(held).not.toHaveProperty('opponent');
    expect(await refused(combatService.grappleAct(s.id, s.thug, 'throw'))).toBe(AMBUSH_ERRORS.NOT_YET);
    await combatService.grappleAct(s.id, s.thug, 'release'); // always free
    const shell = { mode: 'shell', weaponName: 'Loud Rifle' } as const;
    expect(await refused(s.area(more, [{ id: s.thug, dodge: false }], [], shell))).toBe(AMBUSH_ERRORS.NOT_A_VICTIM);
    expect(await refused(s.area(more, [{ id: s.guard, dodge: true }], [], shell))).toBe(AMBUSH_ERRORS.UNSEEN);
    const wide = await s.area(more, [{ id: s.guard, dodge: false }, { id: s.thug, dodge: true }], [9, 1, 1, 1, 1, 1], shell) as AreaAttackResult; // 17 against 13
    expect(wide.targets).toMatchObject([{ target_id: s.guard }, { target_id: s.thug }]);
    expect(wide.targets[1].defense).toBeDefined(); // no victim, so the usual dodge
    expect(await s.attack(s.player, s.guard, 'martial_arts', [2, 1, 1])).toMatchObject({ attack: { hit: true } });
    expect((await s.view()).ambush!.held).toEqual([]);
    const t = await scene();
    await t.hidden();
    await t.patch(t.guard, { shield: null });
    const fire = await t.area(t.thug, [{ id: t.guard, dodge: false }], [5, 5], { mode: 'suppressive', weaponName: 'Loud Rifle' }) as SuppressionResult;
    expect(fire.targets).toHaveLength(1);
    expect((await t.view()).ambush!.held).toEqual([t.player]);
  });

  it('a blast that missed is still not sensed when it goes off, also after Initiative; cover holds', async () => {
    const s = await scene();
    await s.hidden();
    const r = await s.area(s.thug, [], [2], { mode: 'blast', attackKind: 'ranged', weaponName: 'Grenade Launcher', distance: 20 }) as AreaAttackResult;
    expect((await s.view()).ambush!.held).toEqual([s.player]);
    s.initiative();
    const place = (target: AreaTarget, values: number[] = []) => dice((rng) => combatService.placeBlast(s.id, r.waiting!.id, [target], rng), values);
    expect(await refused(place({ id: s.guard, dodge: true }))).toBe(AMBUSH_ERRORS.UNSEEN);
    expect(await refused(place({ id: s.guard, dodge: false, interpose: true }))).toBe(AMBUSH_ERRORS.UNSEEN);
    expect((await place({ id: s.guard, dodge: false, cover_hp: 30 }, [1, 2, 3])).targets[0]).toMatchObject({ cover: { left: 24 }, hp_after: 20 });
  });

  it('goes for a Choke or a Throw of somebody already held too, and leaves reloading and getting up alone', async () => {
    const s = await scene();
    await s.grab(s.thug, s.guard, [9, 2]); // before anybody hides
    encounterService.setProne(s.id, s.player, true);
    await s.hidden();
    expect(await refused(combatService.grappleAct(s.id, s.guard, 'throw'))).not.toBe('not refused');
    ok(await post(`${s.at}/combatants/${s.player}/get-up`));
    expect((await s.view()).ambush!.held).toEqual([s.player, s.thug]);
    await combatService.grappleAct(s.id, s.thug, 'throw');
    expect(await s.row(s.guard)).toMatchObject({ prone: true, hp: { current: 15 } });
    expect((await s.view()).ambush!.held).toEqual([s.player]);
  });

  it('is used up by a Special Move and by a body held in the way; a combo needs Turns first', async () => {
    const s = await scene();
    const master = await s.add('Master', { skills: { Stealth: 3, 'Martial Arts (Karate)': 6 } });
    await s.grab(s.thug, s.guard, [9, 2]);
    await s.ambush([s.player, s.thug, master], [s.guard], [5, 5, 5, 2]);
    const move = (which: 'bone_breaking', values: number[]) => dice((rng) => combatService.specialMove(s.id, { attackerId: master, targetId: s.guard, move: which, modifiers: [] } as never, rng), values);
    expect((await move('bone_breaking', [2, 1, 1])).strike).toMatchObject({ attack: { hit: true }, defense: { mode: 'none' }, unseen: true });
    expect(await refused(move('bone_breaking', []))).toBe(AMBUSH_ERRORS.NOT_YET);
    expect((await s.view()).ambush!.held).toEqual([s.player, s.thug]);
    await combatService.grappleAct(s.id, s.thug, 'human_shield');
    expect((await s.view()).ambush!.held).toEqual([s.player]);
    expect(await refused(combatService.grappleAct(s.id, s.thug, 'choke'))).toBe(AMBUSH_ERRORS.NOT_YET);
  });

  it('stays with the others when one of them leaves, and a Defense does not attack meanwhile', async () => {
    const s = await scene();
    const more = await s.add('Third');
    const gun = await s.add('Gun');
    encounterService.setDefenseSpot(s.id, gun, '');
    await s.ambush([s.player, s.thug, more], [s.guard], [5, 5, 5, 2]);
    await s.patch(s.thug, { defeated: true });
    ok(await request(app).delete(`${s.at}/combatants/${more}`), 204);
    expect((await s.view()).ambush).toMatchObject({ ambushers: [s.player, s.thug], held: [s.player] });
    const strike = { combatantId: gun, targetId: s.guard, arm: { name: '[EXAMPLE] Gun', kind: 'ranged', damage: '4d6', effect: {} }, location: 'body', dodge: false, dv: 13, modifiers: [], combatNumber: 14 } as never;
    expect(() => combatService.defenseStrike(s.id, {} as never, strike, () => { throw new Error('no die'); })).toThrow(AMBUSH_ERRORS.NOT_YET);
  });
});

describe('a silent weapon', () => {
  it.each([
    ['a knife', 'melee', { weaponName: 'Tin Knife' }, [2, 6], true],
    ['a dart gun', 'ranged', { weaponName: 'Dart Gun' }, [5, 6, 1, 1, 1], true],
    ['a bow', 'ranged', { weaponName: 'Tin Bow' }, [5, 6, 1, 1, 1], true],
    ['a typed bow', 'ranged', { weaponDamage: '4d6', weaponSkill: 'Archery', weaponType: 'Tin Bow' }, [5, 6, 1, 1, 1], true],
    ['a pistol', 'ranged', { weaponName: 'Quick Pistol' }, [5, 6, 1, 1, 1], false],
  ] as const)('that takes a victim to 0 HP fails the Death Save at once: %s', async (_name, kind, more, values, dies) => {
    const s = await scene();
    await s.patch(s.guard, { hp_current: 5 });
    await s.hidden();
    const r = await s.attack(s.thug, s.guard, kind, [...values], more as Partial<AttackRequest>);
    expect(r).toMatchObject(dies ? { hp_after: 0, death_save_required: false, death_save_failed: true } : { hp_after: 0, death_save_required: true });
    expect(r.death_save_failed).toBe(dies ? true : undefined);
    expect((await s.row(s.guard)).defeated).toBe(dies);
    expect((await s.view()).ambush!.killed).toEqual(dies ? [s.guard] : []);
    await s.patch(s.guard, { defeated: false }); // the GM decides otherwise: nobody is told they are dead
    expect((await s.view()).ambush!.killed).toEqual([]);
  });

  it('takes the player too, but nobody who was at 0 HP already, and nobody after Initiative', async () => {
    const s = await scene({ hp: 3 });
    await s.ambush([s.thug], [s.player], [9, 2]);
    expect(await s.attack(s.thug, s.player, 'melee', [2, 6])).toMatchObject({ hp_after: 0, death_save_failed: true, death_save_required: false });
    expect((await s.row(s.player)).defeated).toBe(true);
    const t = await scene();
    await t.patch(t.guard, { hp_current: 0 });
    await t.hidden();
    expect(await t.attack(t.thug, t.guard, 'melee', [2, 4, 1, 1])).toMatchObject({ hp_after: 0, death_save_required: true }); // Mortally Wounded: an injury
    await t.patch(t.guard, { hp_current: 2 });
    t.initiative();
    const late = await t.attack(t.thug, t.guard, 'melee', [2, 9, 4]);
    expect(late).toMatchObject({ hp_after: 0, death_save_required: true });
    expect(late).not.toHaveProperty('unseen');
  });
});

describe('the route, the GM and the row', () => {
  it('reads two lists of ids, tells what was rolled, and refuses anything else', async () => {
    const s = await scene();
    for (const body of [{}, { ambushers: [], victims: [s.guard] }, { ambushers: [s.player], victims: 'all' }, { ambushers: ['x'], victims: [s.guard] }, { ambushers: Array(31).fill(s.player), victims: [s.guard] }]) {
      expect(await said(s.http(body))).toEqual([400, AMBUSH_ERRORS.SIDES]);
    }
    expect(await said(s.http({ ambushers: [s.player], victims: [s.guard], luck_spent: 99 }))).toEqual([400, LUCK_ERRORS.INVALID]);
    expect((await s.http({ ambushers: [s.player], victims: ['11111111-1111-4111-8111-111111111111'] })).status).toBe(404);
    const r = ok(await s.http({ ambushers: [s.player, s.player], victims: [s.guard], luck_spent: 1 })).body as AmbushResult;
    expect(r.rolls).toHaveLength(2);
    expect(r.rolls[0].applied_modifiers).toContainEqual(expect.objectContaining({ source: 'luck', value: 1 }));
    expect((await s.view()).ambush!.ambushers).toEqual([s.player]);
    const other = await scene();
    expect((await other.http({ ambushers: [s.player], victims: [s.guard] })).status).toBe(404);
  });

  it('is not the player’s to do while the GM plays the character; being ambushed is', async () => {
    const s = await scene();
    const spy = vi.spyOn(inventoryService, 'isGmControlled').mockReturnValue(true);
    try {
      expect(await said(s.http({ ambushers: [s.player], victims: [s.guard] }))).toEqual([409, CONTROL_ERRORS.GM]);
      ok(await s.http({ ambushers: [s.guard], victims: [s.player] }));
    } finally { spy.mockRestore(); }
  });

  it('another character of the campaign was on no side of it, and what cannot be read is no ambush', async () => {
    const s = await scene();
    await s.hidden();
    await campaignManager.assignCharacter(s.id, { name: '[EXAMPLE] W', role: 'Solo', role_ability_rank: 4, stats: { REF: 5, BODY: 5 }, hp: { current: 20, max: 20 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, skills: [], death_save: 5, critical_injuries: [] } as never);
    expect((await s.view()).ambush).toMatchObject({ ambushers: [s.thug], held: [s.thug], victims: [s.guard] });
    const waits = { id: 'b', attacker_id: s.thug, attacker: 'x', weapon: 'x', total: 7, dv: 13, attackKind: 'ranged' as const, dice: { count: 6, sides: 6 }, effect: {}, unseen: [s.player, s.guard] };
    encounterService.setWaitingBlast(s.id, waits);
    await campaignManager.assignCharacter(s.id, { name: '[EXAMPLE] X', role: 'Solo', role_ability_rank: 4, stats: { REF: 5, BODY: 5 }, hp: { current: 20, max: 20 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, skills: [], death_save: 5, critical_injuries: [] } as never);
    expect(encounterService.waitingBlast(s.id)).toEqual({ ...waits, unseen: [s.guard] });
    for (const bad of ['{', '[]', '{"alarm":1}', 'null']) {
      db.getDatabase().prepare('UPDATE encounters SET ambush = ? WHERE id = ?').run(bad, s.e.id);
      expect((await s.view()).ambush).toBeNull();
    }
  });
});

it('who lost a Facedown hides from that opponent at -2; whoever looks out for them does not (#626)', async () => {
  const s = await scene();
  encounterService.facedowns.write(s.id, { fears: [{ id: 'f', by: 'player', name: '[EXAMPLE] Guard', row: s.guard, at: '2026-01-01' }] });
  const held = (r: AmbushResult) => r.rolls.map((x) => (x.applied_modifiers ?? []).filter((t) => t.source === 'fear').length);
  expect(held(await s.ambush([s.player], [s.guard, s.thug], [5, 5, 5]))).toEqual([1, 0, 0]);
  const other = await scene();
  encounterService.facedowns.write(other.id, { fears: [{ id: 'f', by: 'player', name: '[EXAMPLE] Guard', row: other.guard, at: '2026-01-01' }] });
  expect(held(await other.ambush([other.guard], [other.player], [5, 5]))).toEqual([0, 0]);
});

it('a blast that has somebody they are afraid of in it is thrown at -2 (#626)', async () => {
  const s = await scene();
  encounterService.facedowns.write(s.id, { fears: [{ id: 'f', by: 'npc', name: '[EXAMPLE] Thug', row: s.thug, at: '2026-01-01' }] });
  const held = async (targets: string[]) => {
    const r = await combatService.areaAttack(s.id, { encounterId: s.e.id, attackerId: s.thug, targets: targets.map((id) => ({ id, dodge: false })), modifiers: [], mode: 'blast', weaponName: 'Grenade Launcher', distance: 5 } as AreaAttackRequest, () => 2);
    encounterService.patch(s.id, s.player, { defeated: false });
    return (r as unknown as { attack: { applied_modifiers: { source: string }[] } }).attack.applied_modifiers.filter((t) => t.source === 'fear').length;
  };
  db.getDatabase().prepare('UPDATE encounters SET blast = NULL WHERE id = ?').run(s.e.id);
  const first = await held([s.guard, s.player]);
  db.getDatabase().prepare('UPDATE encounters SET blast = NULL WHERE id = ?').run(s.e.id);
  expect([first, await held([s.guard])]).toEqual([1, 0]);
});
