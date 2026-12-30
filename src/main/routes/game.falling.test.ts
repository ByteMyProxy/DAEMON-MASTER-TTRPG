// #538: falling and exposure through the real app and SQLite (Core Rulebook PDF p.182). Invented [EXAMPLE] data.
import { randomUUID } from 'crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, campaignManager, combatService, db, encounterService, gameDataService, inventoryService, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { readJson, updateJson } from '../utils/json.js';
import { SYN_HAZARDS, SYN_PROGRAM_CYBERDECK, synKey, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { freshDive, installKit } from '../services/netrunning/__fixtures__/dive.js';
import { DYING_ERRORS } from '../../shared/combat/dying.js';
import { EXPOSURE_ERRORS } from '../../shared/combat/exposure.js';
import { FALL_ERRORS } from '../../shared/combat/falling.js';
import { HAZARD_ERRORS } from '../../shared/combat/hazards.js';
import type { CombatStatus, EncounterView, FallResult, PassTimeResult, RestResult } from '../../shared/types/combat.js';
import type { WorldState } from '../../shared/types/session.js';

const LEG = { name: 'Cyberleg', type: 'cyberlimbs', cost: 100, humanity_loss: '1d6', install: 'clinic', foundational: true, slots_provided: 3 };
const HAND = { name: 'Grapple Hand', type: 'cyberlimbs', cost: 100, humanity_loss: '1d6', install: 'clinic' };
const GUN = { name: 'Grapple Gun', category: 'Tools', cost: 100, availability: 'premium', description: '[EXAMPLE]' };
const ATHLETICS = { name: 'Athletics', stat: 'DEX', category: 'body', description: '[EXAMPLE]' };
const load = (more: object = {}) => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    armor: [{ name: 'Tin Vest', sp: 3, penalty: 0, covers: ['body'], cost: 50, availability: 'costly', description: '[EXAMPLE]' }], cyberware: [LEG, HAND], gear: [GUN], skills: [ATHLETICS], ...more,
  } as never);
  gameDataService.reloadGameData();
};
beforeAll(() => { load(); });
/** What every die the test does not name shows. */
let face = 1;
beforeEach(() => { face = 1; vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(((a: Uint32Array) => a.fill(face - 1)) as never); });
afterEach(() => { vi.restoreAllMocks(); });

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const no = async (res: PromiseLike<{ status: number; body: { error?: string } }>, text: string, status = 409) => { const r = await res; expect([r.status, r.body.error]).toEqual([status, text]); };
const file = (id: string) => path.join(getDataDir(), 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
const world = (id: string) => readJson<WorldState>(file(id), {} as WorldState, getDataDir());

/** V: BODY 6, DEX 6, no Athletics, 40 HP. The guard: DEX 6, 20 HP, body SP 2. */
async function scene({ fight = false, stats = {}, role = 'Solo' }: { fight?: boolean; stats?: object; role?: string } = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Falls', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role, role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5, ...stats },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, skills: [], death_save: 6, critical_injuries: [],
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  const own = (category: string, item: { name: string }, { equipped = 0, slot = null, data = {} }: { equipped?: 0 | 1; slot?: string | null; data?: object } = {}) => {
    const key = randomUUID();
    db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, ?, ?, ?, ?, 1, 100, 'x', ?, ?)`).run(key, c, `${category}:${item.name}`, item.name, category, JSON.stringify({ ...item, ...data }), equipped, slot);
    return key;
  };
  const at = `/api/game/encounter/${id}`;
  let guard = '';
  if (fight) {
    ok(await post('/api/game/encounter', { campaign_id: id }), 201);
    guard = ok(await post(`${at}/combatants`, { name: '[EXAMPLE] Guard', stats: { REF: 6, DEX: 6, BODY: 5 }, skills: {}, hp_max: 20, armor: { head: { current: 0, max: 0 }, body: { current: 2, max: 2 } } }), 201).body.combatant.id;
  }
  const view = async () => ok(await request(app).get(at)).body.encounter as EncounterView;
  const status = async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus;
  const fall = (more: object) => post('/api/game/fall', { campaign_id: id, ...more });
  /** A fall with its dice named: the d10 of the edge, the damage, the d10 of the landing. */
  const dice = (req: Parameters<typeof netrunningService.fall>[1], ...d: number[]): Promise<FallResult> => netrunningService.fall(id, req, () => { if (d.length === 0) throw new Error('one die too many'); return d.shift()!; });
  const change = (over: object) => updateJson<WorldState>(file(id), (s) => ({ ...s, character: { ...s.character!, ...over } as never }), {} as WorldState, getDataDir());
  return { id, c, own, guard, view, status, fall, dice, change };
}

describe('falling', () => {
  it('an edge that is caught costs nothing; one that is missed leaves the ground', async () => {
    const s = await scene();
    expect(await s.dice({ distance: 16, edge: true }, 6)).toMatchObject({ combatant_id: null, landing: 'caught', edge: { caught: true, by: 'check', check: { total: 12, dv: 11, passed: true } } });
    expect((await s.status()).hp.current).toBe(40);
    // Two stretches: 3 + 4; no armor; then 6 + 7 beats 12
    expect(await s.dice({ distance: 23, edge: true }, 5, 3, 4, 7)).toMatchObject({ landing: 'hurt', edge: { caught: false }, damage: { raw_damage: 7, penetrating_damage: 7 }, check: { total: 13, passed: true }, hp_after: 33 });
    expect(encounterService.getActive(s.id)).toBeNull(); // no fight began
    expect((await world(s.id)).falls_done).toHaveLength(2);
  });

  it('body armor soaks the damage and wears down; a failed landing breaks a leg all the same', async () => {
    const s = await scene();
    s.own('armor', { name: 'Tin Vest' }, { equipped: 1, slot: 'body' });
    const r = await s.dice({ distance: 8 }, 4, 6);
    expect(r).toMatchObject({ damage: { armor_sp: 3, penetrating_damage: 1 }, check: { total: 12, passed: false }, injury: { name: 'Broken Leg', body_part: 'body' }, hp_after: 34 }); // 1 + the 5 Bonus Damage
    expect((await s.status()).armor.body_sp.current).toBe(2);
    expect((await world(s.id)).character!.critical_injuries).toEqual([expect.objectContaining({ name: 'Broken Leg', side: expect.stringMatching(/left|right/) })]);
    // All of it soaked: the check is still there, and the other leg goes
    expect(await s.dice({ distance: 8 }, 1, 2)).toMatchObject({ damage: { penetrating_damage: 0 }, injury: { name: 'Broken Leg' }, hp_after: 29 });
    const third = await s.dice({ distance: 8 }, 1, 2);
    expect([third.injury, third.hp_after]).toEqual([undefined, 29]);
  });

  it('is no Attack: six after six is no Critical Injury, and somebody Mortally Wounded gets nothing extra', async () => {
    load({ hazards: SYN_HAZARDS.map((h) => (h.kind === 'fall' ? { ...h, dice: '2d6' } : h)) });
    try {
      const s = await scene();
      const r = await s.dice({ distance: 8 }, 6, 6, 10, 5);
      expect([r.damage!.bonus_damage, r.injury, r.hp_after]).toEqual([0, undefined, 28]);
      await s.change({ hp: { current: 0, max: 40 } });
      // Mortally Wounded: -4 on the check
      expect(await s.dice({ distance: 8 }, 6, 6, 9)).toMatchObject({ check: { total: 11, passed: false }, injury: { name: 'Broken Leg' }, hp_after: 0 });
      expect((await world(s.id)).character!.death_save_penalty ?? 0).toBe(0);
    } finally { load(); }
  });

  it('the landing is checked as they are after the damage', async () => {
    const s = await scene();
    await s.change({ hp: { current: 21, max: 40 } });
    expect((await s.dice({ distance: 8 }, 4, 8)).check).toMatchObject({ total: 12, passed: false, applied_modifiers: [expect.objectContaining({ source: 'wound', value: -2 })] });
  });

  it('too short a fall does nothing', async () => {
    const s = await scene();
    expect(ok(await s.fall({ distance: 7 })).body).toMatchObject({ landing: 'short', encounter: null });
    expect((await s.status()).hp.current).toBe(40);
  });

  it('a Grapple Hand or a Grapple Gun within reach saves the check, but nobody who is Unconscious', async () => {
    const s = await scene();
    const gun = s.own('gear', GUN);
    expect(await s.dice({ distance: 40, edge: true })).toMatchObject({ landing: 'caught', edge: { caught: true, by: 'grapple' } });
    expect((await s.dice({ distance: 8, edge: true, grapple: false }, 1, 3, 1, 1, 9)).edge).toMatchObject({ caught: false, by: 'check' }); // out of reach, says the table
    db.getDatabase().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ?').run(JSON.stringify({ ...GUN, dropped: true }), gun);
    expect((await s.dice({ distance: 8, edge: true }, 9)).edge).toMatchObject({ by: 'check' });
    expect((await s.dice({ distance: 8, edge: true, grapple: true })).edge).toMatchObject({ by: 'grapple' });
    const hand = await scene();
    hand.own('cyberware', HAND, { equipped: 1 });
    expect((await hand.dice({ distance: 8, edge: true })).edge).toMatchObject({ by: 'grapple' });
    await s.change({ unconscious: { at: 'x', minutes: 1 } });
    const out = await s.dice({ distance: 8, edge: true, grapple: true }, 2);
    expect(out).toMatchObject({ edge: { caught: false, by: 'out' }, injury: { name: 'Broken Leg' } });
    expect(out.check).toBeUndefined();
  });

  it('two working Cyberlegs take the landing up to the limit of the book, and nothing above it', async () => {
    const s = await scene();
    s.own('cyberware', LEG, { equipped: 1, slot: 'left' });
    expect((await s.dice({ distance: 24 }, 1, 1, 1, 9)).landing).toBe('hurt'); // one is not enough
    const right = s.own('cyberware', LEG, { equipped: 1, slot: 'right' });
    const before = (await s.status()).hp.current;
    expect(await s.dice({ distance: 24 })).toMatchObject({ landing: 'cyberlegs' });
    expect((await s.status()).hp.current).toBe(before);
    expect(await s.dice({ distance: 25 }, 1, 1, 1, 2)).toMatchObject({ landing: 'hurt', injury: { name: 'Broken Leg' } });
    db.getDatabase().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ?').run(JSON.stringify({ ...LEG, destroyed: true }), right);
    expect((await s.dice({ distance: 8 }, 1, 9)).landing).toBe('hurt');
  });

  it('from a height nobody survives there is no Death Save, unless an edge is caught', async () => {
    const s = await scene();
    expect((await s.dice({ distance: 0, edge: true, fatal: true }, 9)).landing).toBe('caught');
    expect(await s.dice({ distance: 0, edge: true, fatal: true }, 2)).toMatchObject({ landing: 'dead' });
    expect((await world(s.id)).character!.dead).toMatchObject({ cause: 'fall' });
    await no(s.fall({ distance: 8 }), DYING_ERRORS.DEAD);
  });

  it('in a fight anybody can fall, by id or by name, and what they have is the table\'s word', async () => {
    const s = await scene({ fight: true });
    const row = async () => (await s.view()).combatants.find((c) => c.id === s.guard)!;
    expect(await s.dice({ who: { id: s.guard }, distance: 8 }, 4, 6)).toMatchObject({ combatant_id: s.guard, damage: { penetrating_damage: 2 }, injury: { name: 'Broken Leg' }, hp_after: 13 });
    expect(await row()).toMatchObject({ hp: { current: 13 }, armor: { body: { current: 1 } }, critical_injuries: [{ name: 'Broken Leg' }] });
    expect(await s.dice({ who: { name: '[example] guard' }, distance: 24, cyberlegs: true })).toMatchObject({ landing: 'cyberlegs' });
    ok(await s.fall({ name: '[EXAMPLE] Guard', fatal: true }));
    expect(await row()).toMatchObject({ dead: true, defeated: true });
    await no(s.fall({ combatant_id: s.guard, distance: 8 }), HAZARD_ERRORS.DOWN);
    await no(s.fall({ name: '[EXAMPLE] Nobody', distance: 8 }), HAZARD_ERRORS.WHO);
    // Without a name it is the character, on the board now
    expect((await s.dice({ distance: 7 })).combatant_id).toBe((await s.view()).combatants.find((c) => c.kind === 'player')!.id);
  });

  it('every refusal comes before a die: no data, no DEX, a bad request', async () => {
    const s = await scene({ fight: true });
    const blob = ok(await post(`/api/game/encounter/${s.id}/combatants`, { name: '[EXAMPLE] Blob', stats: {}, skills: {}, hp_max: 20, armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } } }), 201).body.combatant.id;
    await no(s.fall({ combatant_id: blob, distance: 8 }), FALL_ERRORS.STAT);
    for (const bad of [{}, { distance: 0 }, { distance: 501 }, { distance: 8.5 }, { distance: 8, fatal: true }, { distance: 8, edge: 'yes' }, { distance: 8, damage: 1 }, { distance: 8, name: '' }, { distance: 8, combatant_id: 'x' }, { distance: 8, combatant_id: blob, name: 'x' }]) {
      await no(s.fall(bad), FALL_ERRORS.INVALID, 400);
    }
    load({ hazards: SYN_HAZARDS.filter((h) => h.kind !== 'fall') });
    try { await no(s.fall({ distance: 8 }), FALL_ERRORS.NO_DATA); } finally { load(); }
    expect((await s.status()).hp.current).toBe(40);
    expect((await world(s.id)).falls_done).toBeUndefined();
  });

  it('goes with the Turn when it is undone', async () => {
    const s = await scene({ fight: true });
    ok(await post(`/api/game/encounter/${s.id}/initiative`));
    ok(await s.fall({ distance: 8 }));
    expect((await s.status()).hp.current).toBeLessThan(40);
    const v = await s.view();
    ok(await post(`/api/game/encounter/${s.id}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
    expect(await s.status()).toMatchObject({ hp: { current: 40 }, critical_injuries: [] });
  });

  it('a deadly one ends a run', async () => {
    const s = await scene({ role: 'Netrunner' });
    installKit(db, s.c);
    inventoryService.adjustBalance(s.c, 5000, 'test');
    inventoryService.checkout(s.c, [{ itemKey: synKey('programs', SYN_PROGRAM_CYBERDECK), quantity: 1 }] as never, 'street');
    await freshDive(netrunningService, getDataDir(), s.id);
    ok(await s.fall({ fatal: true }));
    const after = await world(s.id);
    expect([after.character!.dead?.cause, after.netrun_state!.active]).toEqual(['fall', false]);
  });

  it('the longest fall still fits one hit', async () => {
    const s = await scene();
    face = 4;
    const r = ok(await s.fall({ distance: 500 })).body as FallResult;
    expect([r.damage!.raw_damage, r.hp_after]).toEqual([248, 0]);
  });

  it('tells the GM once, and another character starts without it', async () => {
    const s = await scene();
    await s.dice({ distance: 8, edge: true }, 9);
    const [done] = (await world(s.id)).falls_done!;
    expect(done.text).toBe('[EXAMPLE] V falls: Athletics 15 vs DV 11: catches the edge. No damage.');
    expect((await combatService.treatmentsForGM(s.id, undefined)).falls).toEqual([done.text]);
    expect((await combatService.treatmentsForGM(s.id, new Date(Date.now() + 1000).toISOString())).falls).toBeUndefined();
    await campaignManager.assignCharacter(s.id, { name: '[EXAMPLE] W', role: 'Solo', stats: { BODY: 5 }, hp: { current: 9, max: 9 } } as never);
    expect((await world(s.id)).falls_done).toBeUndefined();
  });
});

describe('exposure', () => {
  const rest = async (id: string, more: object = {}) => ok(await post('/api/game/rest', { campaign_id: id, ...more })).body as RestResult;
  const pass = async (id: string, hours: number) => ok(await post('/api/game/pass-time', { campaign_id: id, hours })).body as PassTimeResult;
  const set = (id: string, on: boolean, more: object = {}) => post('/api/game/exposure', { campaign_id: id, on, ...more });

  it('a day outside heals nothing, costs HP and ends a stabilization; without exposure the same rest heals', async () => {
    const s = await scene();
    face = 3;
    await s.change({ hp: { current: 20, max: 40 }, stabilized: true });
    expect(await rest(s.id)).toMatchObject({ healed: 6, hp_after: 26 });
    ok(await set(s.id, true));
    expect((await s.status()).exposed).toEqual({ count: 1, sides: 4, hours: 0 });
    expect(await rest(s.id)).toMatchObject({ healed: 0, hp_before: 26, hp_after: 23, exposure: { days: 1, damage: 3, hp_after: 23, stabilization_lost: true } });
    await s.change({ stabilized: true });
    ok(await set(s.id, false));
    const safe = await rest(s.id);
    expect([safe.healed, safe.exposure, (await s.status()).exposed]).toEqual([6, undefined, null]);
  });

  it('asks for no BODY when nothing would heal', async () => {
    const s = await scene({ stats: { BODY: undefined } });
    await s.change({ hp: { current: 20, max: 40 }, stabilized: true });
    ok(await set(s.id, true));
    expect(await rest(s.id)).toMatchObject({ healed: 0, hp_after: 19 });
  });

  it('counts the hours: three times eight are a day; indoors they do not count', async () => {
    const s = await scene();
    ok(await set(s.id, true));
    expect([(await pass(s.id, 8)).exposure, (await pass(s.id, 8)).exposure]).toEqual([undefined, undefined]);
    expect((await pass(s.id, 8)).exposure).toEqual({ days: 1, damage: 1, hp_after: 39 });
    expect((await pass(s.id, 50)).exposure).toMatchObject({ days: 2, damage: 2 });
    expect((await s.status()).exposed!.hours).toBe(2);
    const inside = combatService as unknown as { hoursPass: (c: string, s: WorldState, h: number, o?: object) => { exposure?: unknown } };
    expect(inside.hoursPass(s.id, await world(s.id), 168, { busy: true }).exposure).toBeUndefined();
  });

  it('time stops on the day that brings the character to 0 HP, and goes on from there', async () => {
    const s = await scene();
    face = 4;
    await s.change({ hp: { current: 10, max: 40 } });
    ok(await set(s.id, true));
    expect(await pass(s.id, 24 * 9)).toMatchObject({ hours: 72, stopped: true, exposure: { days: 3, damage: 12, hp_after: 0 } });
    const on = await pass(s.id, 24);
    expect([on.hours, on.stopped, on.exposure]).toEqual([24, undefined, undefined]);
  });

  it('a sheet save cannot bring weather of its own', async () => {
    const s = await scene();
    const row = ok(await request(app).get(`/api/characters/${s.c}`)).body;
    expect((await request(app).put(`/api/characters/${s.c}`).send({ ...row, data: { ...row.data, exposed: { count: 1, sides: 6, hours: 0 } } })).status).toBe(400);
  });

  it('is for the living character only, begun once and ended once', async () => {
    const s = await scene();
    await no(set(s.id, true, { name: '[EXAMPLE] Guard' }), EXPOSURE_ERRORS.WHO);
    await no(set(s.id, false), EXPOSURE_ERRORS.NOT_ON);
    ok(await set(s.id, true, { name: '[example] v' }));
    await no(set(s.id, true), EXPOSURE_ERRORS.ALREADY);
    await no(post('/api/game/exposure', { campaign_id: s.id, on: 1 }), EXPOSURE_ERRORS.INVALID, 400);
    await no(set(s.id, true, { hours: 3 }), EXPOSURE_ERRORS.INVALID, 400);
    await s.change({ dead: { at: 'x', cause: 'fall' } });
    expect((await pass(s.id, 48)).exposure).toBeUndefined();
    const t = await scene();
    load({ hazards: SYN_HAZARDS.filter((h) => h.kind !== 'exposure') });
    try { await no(set(t.id, true), EXPOSURE_ERRORS.NO_DATA); } finally { load(); }
  });
});
