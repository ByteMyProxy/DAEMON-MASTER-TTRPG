// #532: what a Critical Injury takes off rolls and MOVE, at every place the server rolls (Core Rulebook PDF p.187-189, p.221-223, FAQ p.2).
// Real app and SQLite, invented [EXAMPLE] data.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, combatService, db, gameDataService, inventoryService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { updateJson } from '../utils/json.js';
import { SYNTHETIC_CORE, SYN_RANGE_TABLE, SYN_SPECIAL_MOVES, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { INVOLVES_ERROR } from '../../shared/combat/injuryEffects.js';
import { MODIFIER_ERRORS } from '../../shared/dice/modifiers.js';
import { MOVE_ERRORS } from '../../shared/combat/specialMoves.js';
import { problemOf } from '../../renderer/lib/specialMoves.js';
import type { AreaAttackRequest, AttackRequest } from '../services/combat/CombatService.js';
import type { CombatStatus, EncounterView, SuppressionResult } from '../../shared/types/combat.js';
import { injuryTerms } from '../../shared/combat/injuryEffects.js';
import { helperNpc } from '../services/combat/__fixtures__/helperNpc.js';

const gun = (name: string, more: object = {}) => ({
  name, type: 'ranged', damage: '1d6', rof: 1, magazine: undefined, cost: 50, skill: 'Shoulder Arms', hands: 1, availability: 'costly', description: '[EXAMPLE] invented.', ...more,
});
const skill = (name: string, stat: string) => ({ name, stat, category: 'awareness', description: 'A synthetic skill.' });
const NAMES = ['Stealth', 'Perception', 'Concentration', 'Autofire', 'Persuasion', 'First Aid', 'Evasion', 'Brawling', 'Shoulder Arms', 'Athletics'];
beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    weapons: [gun('Plain Rifle', { alt_fire: { suppressive_fire: true } }), gun('Long Rifle', { hands: 2, alt_fire: { suppressive_fire: true } }), gun('Tin Knife', { type: 'melee', skill: 'Melee Weapon', melee_class: 'light' })],
    skills: [...SYNTHETIC_CORE.skills.filter((s: { name: string }) => !NAMES.includes(s.name)),
      skill('Stealth', 'DEX'), skill('Perception', 'INT'), skill('Concentration', 'WILL'), skill('Autofire', 'REF'), skill('Persuasion', 'COOL'), skill('First Aid', 'TECH'),
      skill('Evasion', 'DEX'), skill('Brawling', 'DEX'), skill('Shoulder Arms', 'REF'), skill('Athletics', 'DEX')],
    'range-table': [...SYN_RANGE_TABLE, ...['Plain Rifle', 'Long Rifle'].map((weapon) => ({ name: `[EXAMPLE] ${weapon} range`, mode: 'single', weapon, bands: [{ from: 0, to: 60, dv: 13 }] }))],
    'special-moves': SYN_SPECIAL_MOVES,
  } as never);
  gameDataService.reloadGameData();
});

const injury = (name: string, effect: string, more: object = {}) => ({ name, effect, treated: false, body_part: 'body', roll: 5, quick_fix: 'First Aid DV10', treatment: 'First Aid DV10', death_save_penalty: 0, ...more });
const EYE = injury('Blinker', '-4 to Ranged Attacks & Perception Checks involving vision.', { body_part: 'head' });
const EAR = injury('Tinnitus', '-1 to Perception Checks involving hearing.', { body_part: 'head' });
const HEAD = injury('Bruise', '-2 to all Actions.', { body_part: 'head' });
const HAND = injury('Fingers', '-4 to all Actions involving that hand.');
const JAW = injury('Jawbreak', '-5 to all Actions involving speech.', { body_part: 'head' });
const ARM = injury('Knuckles', '-3 to Melee Attacks.');
const LEG = injury('Limp', '-4 to MOVE (minimum 1).');

afterEach(() => { vi.restoreAllMocks(); });

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
const five = () => 5;
type Rolled = { applied_modifiers?: { source: string; label: string; value: number }[] } | null | undefined;
const from = (r: Rolled) => (r?.applied_modifiers ?? []).filter((t) => t.source === 'injury').map((t) => `${t.label} ${t.value}`);

async function scene(...hurt: object[]) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Hurt', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Media', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, death_save: 6, critical_injuries: [],
    skills: ['Shoulder Arms', 'Brawling', 'Perception', 'Stealth', 'Martial Arts (Taekwondo)', 'First Aid'].map((name) => ({ name, level: 4 })),
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 5000, 'test funds');
  const armed = (name: string) => { const row = inventoryService.checkout(c, [{ itemKey: `weapons:${name.toLowerCase()}`, quantity: 1 }], 'street').items[0].id; inventoryService.setEquipped(c, row, true); return row; };
  const world = (over: object) => updateJson<{ character?: object }>(path.join(getDataDir(), 'campaigns', id, 'world-state.json'), (s) => ({ ...s, character: { ...s.character!, ...over } }), {}, getDataDir());
  const mine = (...injuries: object[]) => world({ critical_injuries: injuries });
  if (hurt.length > 0) await mine(...hurt);
  const e = ok(await post('/api/game/encounter', { campaign_id: id }), 201).body.encounter as EncounterView;
  const at = `/api/game/encounter/${id}`;
  const guard = ok(await post(`${at}/combatants`, {
    name: '[EXAMPLE] Guard', stats: { INT: 4, REF: 8, DEX: 6, WILL: 4, COOL: 4, TECH: 5, MOVE: 5, BODY: 5 }, skills: { 'Shoulder Arms': 4, Perception: 2, Brawling: 4, Stealth: 2, 'Martial Arts (Taekwondo)': 4 }, hp_max: 90,
  }), 201).body.combatant.id as string;
  const theirs = (...injuries: object[]) => { db.getDatabase().prepare('UPDATE encounter_combatants SET critical_injuries = ? WHERE id = ?').run(JSON.stringify(injuries), guard); };
  const view = async () => ok(await request(app).get(at)).body.encounter as EncounterView;
  const player = (await view()).combatants.find((x) => x.kind === 'player')!.id;
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const attack = (attackerId: string, targetId: string, more: Partial<AttackRequest>) => combatService.resolveAttack(id, {
    encounterId: e.id, attackerId, targetId, attackKind: 'ranged', location: 'body', dodge: false, modifiers: [], ...(more.attackKind && more.attackKind !== 'ranged' ? {} : { distance: 5 }), ...more,
  } as AttackRequest, five);
  const roll = (body: object) => post('/api/game/roll', { campaign_id: id, skill: 4, ...body });
  return { id, c, e, at, guard, player, armed, world, mine, theirs, view, status, attack, roll };
}
const PERCEPTION = { stat_name: 'INT', skill_name: 'Perception' };

describe('an attack', () => {
  it('takes what its kind takes, until a Quick Fix or a Treatment', async () => {
    const s = await scene(EYE, ARM, HEAD);
    const gunRow = s.armed('Plain Rifle');
    const terms = async (more: Partial<AttackRequest>) => from((await s.attack(s.player, s.guard, more)).attack);
    expect(await terms({ weaponInventoryId: gunRow })).toEqual(['Blinker -4', 'Bruise -2']);
    expect(await terms({ attackKind: 'brawling' })).toEqual(['Knuckles -3', 'Bruise -2']);
    vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation((buf) => { (buf as Uint8Array).fill(4); return buf; });
    const treat = (i: { name: string; body_part?: unknown }, kind: string, more: object = {}) => post('/api/game/treat-injury', { campaign_id: s.id, injury_name: i.name, body_part: i.body_part, kind, skill: 'First Aid', skill_level: 4, ...more });
    ok(await post(`${s.at}/end`));
    const fixed = ok(await treat(EYE as never, 'quick_fix'));
    expect([fixed.body.success, from(fixed.body)]).toEqual([true, ['Bruise -2']]); // the healer's own hand is not steady either
    expect(ok(await treat(HEAD as never, 'treatment', { treater_id: helperNpc(db, s.id), actor_tech: 6 })).body.success).toBe(true);
    expect(injuryTerms((await s.status()).critical_injuries, { kind: 'attack', attackKind: 'ranged', skill: 'Shoulder Arms' })).toEqual([]);
  });

  it('of an NPC counts the injuries on its own row, and whoever defends theirs', async () => {
    const s = await scene(HEAD);
    s.theirs(EYE, HEAD);
    const shot = await s.attack(s.guard, s.player, { weaponName: 'Plain Rifle', dodge: true });
    expect([from(shot.attack), from(shot.defense)]).toEqual([['Blinker -4', 'Bruise -2'], ['Bruise -2']]);
    const blow = await s.attack(s.player, s.guard, { attackKind: 'brawling' });
    expect([from(blow.attack), from(blow.defense)]).toEqual([['Bruise -2'], ['Bruise -2']]);
  });

  it('needs the hurt hand only for a weapon of two hands', async () => {
    const s = await scene(HAND);
    s.theirs(HAND);
    const [one, two] = [s.armed('Plain Rifle'), s.armed('Long Rifle')];
    const terms = async (who: 'you' | 'npc', more: Partial<AttackRequest>) => from((await (who === 'you' ? s.attack(s.player, s.guard, more) : s.attack(s.guard, s.player, more))).attack);
    expect(await terms('you', { weaponInventoryId: one })).toEqual([]);
    expect(await terms('you', { weaponInventoryId: two })).toEqual(['Fingers -4']);
    expect(await terms('npc', { weaponName: 'Plain Rifle' })).toEqual([]);
    expect(await terms('npc', { weaponName: 'Long Rifle' })).toEqual(['Fingers -4']);
    const weapons = (await s.status()).weapons!;
    expect(weapons.map((w) => [w.name, w.hurt_hand])).toEqual(expect.arrayContaining([['Plain Rifle', undefined], ['Long Rifle', true]]));
  });

  it('Suppressive Fire takes the hand and all Actions, not what only Ranged Attacks take', async () => {
    const s = await scene(HAND, EYE, HEAD);
    const fire = async (weaponInventoryId: string) => from((await combatService.areaAttack(s.id, {
      encounterId: s.e.id, attackerId: s.player, weaponInventoryId, mode: 'suppressive', targets: [{ id: s.guard, dodge: false }], modifiers: [],
    } as AreaAttackRequest, five) as SuppressionResult).suppression as Rolled);
    expect(await fire(s.armed('Plain Rifle'))).toEqual(['Bruise -2']);
    expect(await fire(s.armed('Long Rifle'))).toEqual(['Fingers -4', 'Bruise -2']);
  });

  it('a Grab is an Action, and needs the hurt hand when the other arm is lost', async () => {
    const s = await scene(HEAD, ARM, HAND);
    const grab = async () => { const r = await combatService.grab(s.id, { attackerId: s.player, targetId: s.guard, goal: 'hold', modifiers: [] }, five); return from(r.roll as Rolled); };
    expect(await grab()).toEqual(['Bruise -2']);
    expect((await s.status()).hurt_hand).toBe(false);
    // Nobody knows which hand holds the shield, so it may be the hurt one
    const u = await scene();
    u.theirs(HAND);
    db.getDatabase().prepare('UPDATE encounter_combatants SET shield = ? WHERE id = ?').run(JSON.stringify({ current: 10, max: 10, in_hand: true }), u.guard);
    expect(from((await combatService.grab(u.id, { attackerId: u.guard, targetId: u.player, goal: 'hold', modifiers: [] }, five)).roll as Rolled)).toEqual([]);
    const t = await scene(HAND, injury('Dismembered Hand', 'The Left Hand is gone.'));
    expect((await t.status()).hurt_hand).toBe(true);
    expect(from((await combatService.grab(t.id, { attackerId: t.player, targetId: t.guard, goal: 'hold', modifiers: [] }, five)).roll as Rolled)).toEqual(['Fingers -4']);
  });
});

describe('a check', () => {
  it('both senses count for Perception until somebody says which', async () => {
    const s = await scene(EYE, EAR, HAND, JAW);
    const terms = async (body: object) => from(ok(await s.roll(body)).body);
    expect(await terms(PERCEPTION)).toEqual(['Blinker -4', 'Tinnitus -1']);
    expect(await terms({ ...PERCEPTION, involves: ['hearing'] })).toEqual(['Tinnitus -1']);
    expect(await terms({ ...PERCEPTION, involves: [] })).toEqual([]);
    expect(await terms({ stat_name: 'COOL', skill_name: 'Persuasion' })).toEqual([]);
    expect(await terms({ stat_name: 'COOL', skill_name: 'Persuasion', involves: ['speech', 'hand'] })).toEqual(['Fingers -4', 'Jawbreak -5']);
  });

  it('refuses a wrong `involves`, one without a campaign, and an injury term from the client', async () => {
    const s = await scene(EYE);
    for (const involves of ['vision', ['smell'], ['vision', 'vision'], null]) expect(await said(s.roll({ ...PERCEPTION, involves }))).toEqual([400, INVOLVES_ERROR]);
    expect(await said(post('/api/game/roll', { stat: 5, skill: 4, involves: ['vision'] }))).toEqual([400, INVOLVES_ERROR]);
    expect(await said(s.roll({ ...PERCEPTION, modifiers: [{ source: 'injury', label: 'x', value: 5 }] }))).toEqual([400, MODIFIER_ERRORS.INVALID]);
  });

  it('of the opponent takes theirs: a sense that was said, never how the player acts', async () => {
    const s = await scene(HEAD);
    s.theirs(EYE, EAR, HAND);
    const against = async (involves?: string[]) => {
      const r = ok(await s.roll({ stat_name: 'DEX', skill_name: 'Stealth', opposed: { opponent_id: s.guard, player_skill: 'Stealth', skill: 'Perception' }, ...(involves && { involves }) })).body;
      return [from(r), from(r.opposed.opponent)];
    };
    expect(await against()).toEqual([['Bruise -2'], ['Blinker -4', 'Tinnitus -1']]);
    expect(await against(['hearing'])).toEqual([['Bruise -2'], ['Tinnitus -1']]);
    expect(await against(['hand'])).toEqual([['Bruise -2'], ['Blinker -4', 'Tinnitus -1']]);
  });

  it('a Role Ability takes what all Actions take', async () => {
    const s = await scene(HEAD, EYE);
    expect(from(ok(await s.roll({ role_ability: true })).body)).toEqual(['Bruise -2']);
  });

  it('an ambush: Stealth and Perception of both sides', async () => {
    const s = await scene(HEAD, EYE);
    s.theirs(EYE, EAR);
    expect((await combatService.ambush(s.id, { ambushers: [s.player], victims: [s.guard] }, five)).rolls.map((r) => from(r as Rolled))).toEqual([['Bruise -2'], ['Blinker -4', 'Tinnitus -1']]);
  });

  it('first aid is one too, on oneself and by somebody in the fight', async () => {
    const s = await scene(HEAD);
    s.theirs(HEAD);
    await s.world({ hp: { current: 10, max: 40 } });
    const aid = (combatant_id: string) => post('/api/game/stabilize', { campaign_id: s.id, skill: 'First Aid', skill_level: 0, combatant_id });
    expect(from(ok(await aid(s.guard)).body)).toEqual(['Bruise -2']);
    expect(from(ok(await aid(s.player)).body)).toEqual(['Bruise -2']);
  });
});

describe('what does not take it', () => {
  it('Initiative (FAQ p.2)', async () => {
    const s = await scene(HEAD, EYE, HAND);
    const e = ok(await post(`${s.at}/initiative`)).body.encounter as EncounterView;
    expect(e.combatants.find((c) => c.id === s.player)!.initiative_roll!.applied_modifiers).toEqual([]);
  });

  it('an injury the app cannot read: nothing of it, the rest as before (#252)', async () => {
    const s = await scene(injury('Odd', '-3 to all Actions while it rains.'), HEAD);
    expect(from(ok(await s.roll(PERCEPTION)).body)).toEqual(['Bruise -2']);
  });
});

it('MOVE: in the combat status, on a roll, and for whoever kicks', async () => {
  const s = await scene(LEG);
  expect((await s.status()).effective_stats!.MOVE).toBe(1);
  expect(ok(await s.roll({ stat_name: 'MOVE', skill: 0 })).body).toMatchObject({ base_stat: 5, stat: 1 });
  // The server and the window: too slow for a Flying Kick, on either side
  const kick = (by: string, at: string) => said(post('/api/game/special-move', { campaign_id: s.id, attacker_id: by, target_id: at, move: 'flying_kick', in_reach: true, moved: true }));
  s.theirs(LEG);
  const row = SYN_SPECIAL_MOVES.find((m: { move: string }) => m.move === 'flying_kick') as never;
  const shown = async (by: string, at: string) => {
    const [v, status, own] = [await s.view(), await s.status(), ok(await request(app).get(`/api/game/character/${s.id}`)).body];
    const who = (id: string) => v.combatants.find((c) => c.id === id)!;
    return problemOf('flying_kick', row, who(by), who(at), { character: own.character, chips: [], status }, true);
  };
  for (const [by, at] of [[s.player, s.guard], [s.guard, s.player]]) {
    expect(await kick(by, at)).toEqual([409, MOVE_ERRORS.STAT]);
    expect(await shown(by, at)).toBe(MOVE_ERRORS.STAT);
  }
  await s.mine({ ...LEG, quick_fixed: true });
  expect(await shown(s.player, s.guard)).toBeNull();
  expect((await s.status()).effective_stats!.MOVE).toBe(5);
});

it('the multiplier of an Aimed Shot at the head goes by what the injury does, not by its name', async () => {
  const s = await scene();
  const blow = async (...injuries: object[]) => { s.theirs(...injuries); return (await s.attack(s.player, s.guard, { attackKind: 'brawling', location: 'head', modifiers: [{ source: 'manual', label: 'Sure', value: 10 }] })).damage; };
  const plain = await blow();
  const worse = await blow(injury('Any Name', 'Aimed Shots to your head multiply the damage of this example by 4 instead of 2.', { body_part: 'head' }));
  const named = await blow(injury('Cracked Skull', 'Unreadable.', { body_part: 'head' }));
  expect([worse!.penetrating_damage / plain!.penetrating_damage, named!.penetrating_damage]).toEqual([2, plain!.penetrating_damage]);
});
