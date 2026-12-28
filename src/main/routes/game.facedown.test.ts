// #626: Facedowns through the real app and SQLite (Core Rulebook PDF p.194-195). Invented [EXAMPLE] data.
import { randomUUID } from 'crypto';
import { makeOlder } from '../services/campaign/__fixtures__/olderSnapshot.js';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { app, campaignManager, combatService, db, encounterService, gameDataService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { FACEDOWN_ERRORS as E, facedownForGM } from '../../shared/combat/facedown.js';
import type { AttackRequest } from '../services/combat/CombatService.js';
import type { CombatStatus, EncounterView } from '../../shared/types/combat.js';
import type { RollModifier } from '../../shared/dice/modifiers.js';

beforeAll(() => { writeSyntheticCore(path.join(getDataDir(), 'expansions')); gameDataService.reloadGameData(); });

const FEAR = { source: 'fear', label: 'Fear (Facedown)', value: -2 };
const raw = () => db.getDatabase();
const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const said = async (res: PromiseLike<{ status: number; body: { error?: string } }>) => { const r = await res; return [r.status, r.body.error]; };
const scripted = (...values: number[]) => () => { const d = values.shift(); if (d === undefined) throw new Error('rng exhausted'); return d; };
const feared = (terms: RollModifier[] | undefined) => (terms ?? []).filter((t) => t.source === 'fear').length;

/** V: COOL 5, Reputation 4. The boss: COOL 6, Reputation 3. The thug: COOL 4, nothing known. */
async function scene() {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Facedown', tone: 'gritty' }), 201).body.id as string;
  const character = {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, skills: [{ name: 'Brawling', level: 6 }], death_save: 6, critical_injuries: [],
  } as never;
  await campaignManager.assignCharacter(id, character);
  const reputation = async (level: number, more: object = {}) => ok(await post('/api/game/reputation', { campaign_id: id, level, deed: '[EXAMPLE] deed', correction: true, ...more }));
  await reputation(4);
  const at = `/api/game/encounter/${id}`;
  const view = async () => ok(await request(app).get(at)).body.encounter as EncounterView;
  const add = async (name: string, more: object = {}) => ok(await post(`${at}/combatants`, { name: `[EXAMPLE] ${name}`, stats: { REF: 6, DEX: 6, COOL: 4, BODY: 5, WILL: 4 }, skills: { Brawling: 4 }, hp_max: 30, ...more }), 201).body.combatant.id as string;
  ok(await post('/api/game/encounter', { campaign_id: id }), 201);
  const [boss, thug] = [await add('Boss', { stats: { REF: 6, DEX: 6, COOL: 6, BODY: 5 }, reputation: 3 }), await add('Thug')];
  const player = (await view()).combatants.find((c) => c.kind === 'player')!.id;
  const face = (opponent_id: string, ...dice: number[]) => combatService.facedown(id, { opponent_id }, [], scripted(...dice));
  const lose = async (to = boss) => expect((await face(to, 2, 9)).outcome).toBe('npc');
  const win = async (from = boss) => expect((await face(from, 9, 2)).outcome).toBe('player');
  const status = async () => (ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus).facedown;
  const hit = async (attackerId: string, targetId: string) => (await combatService.resolveAttack(id, {
    encounterId: (await view()).id, attackerId, targetId, attackKind: 'brawling', location: 'body', inReach: true, dodge: false, modifiers: [],
  } as unknown as AttackRequest));
  const patch = (which: string, body: object) => request(app).patch(`${at}/combatants/${which}`).send(body);
  const http = (body: object, more = '') => post(`/api/game/facedown${more}`, { campaign_id: id, ...body });
  const session = ok(await post('/api/sessions/start', { campaign_id: id }), 201).body.id as string;
  let n = 0;
  const gm = (content: string, role = 'assistant') => {
    const message = randomUUID();
    raw().prepare('INSERT INTO messages (id, campaign_id, session_id, role, content, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(message, id, session, role, content, new Date(Date.now() - 60_000 + 1000 * n++).toISOString());
    return message;
  };
  const calls = (block: object) => gm(`[EXAMPLE] They stare.\n<!--FACEDOWN\n${JSON.stringify(block)}\nFACEDOWN-->`);
  return { id, at, character, player, boss, thug, view, add, face, lose, win, status, hit, patch, http, reputation, gm, calls };
}

describe('the rolls', () => {
  it('COOL + Reputation + 1d10 on both sides; a tie changes nothing and may be tried again', async () => {
    const s = await scene();
    const tie = await s.face(s.boss, 5, 5); // 5 + 4 + 5 and 6 + 3 + 5
    expect(tie).toMatchObject({ outcome: 'tie', player: { cool: 5, reputation: 4, total: 14 }, opponent: { cool: 6, reputation: 3, total: 14 } });
    expect(await s.status()).toMatchObject({ fears: [], decided: [], last: { id: tie.id } });
    expect((await s.face(s.boss, 6, 5)).outcome).toBe('player');
    expect((await s.status()).fears).toMatchObject([{ by: 'npc', name: '[EXAMPLE] Boss', row: s.boss }]);
  });

  it('cowardice is subtracted, for either side; a Reputation nobody entered is 0', async () => {
    const s = await scene();
    await s.reputation(4, { negative: true });
    ok(await s.patch(s.boss, { reputation: -3 }));
    expect(await s.face(s.boss, 5, 5)).toMatchObject({ player: { reputation: -4, total: 6 }, opponent: { reputation: -3, total: 8 }, outcome: 'npc' });
    expect((await s.face(s.thug, 5, 5)).opponent).toMatchObject({ reputation: 0, total: 9 });
  });

  it('named modifiers and wounds count, Luck is refused', async () => {
    const s = await scene();
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 25 }));
    const res = ok(await s.http({ opponent_id: s.boss, modifiers: [{ source: 'manual', label: '[EXAMPLE] Crowd', value: 2 }] })).body;
    expect(res.player.applied_modifiers.map((t: RollModifier) => t.source)).toEqual(['wound', 'manual']);
    expect((await s.http({ opponent_id: s.thug, luck_spent: 1 })).status).toBe(400);
  });
});

describe('the penalty', () => {
  it('is on every Action of the loser against that opponent, and on nothing else', async () => {
    const s = await scene();
    await s.lose();
    expect((await s.view()).fears).toEqual([{ by: s.player, of: s.boss }]);
    const [atBoss, atThug, byBoss] = [await s.hit(s.player, s.boss), await s.hit(s.player, s.thug), await s.hit(s.boss, s.player)];
    expect([atBoss, atThug, byBoss].map((r) => feared(r.attack.applied_modifiers))).toEqual([1, 0, 0]);
    expect(atBoss.attack.applied_modifiers).toContainEqual(FEAR);
    expect(feared(byBoss.defense!.applied_modifiers)).toBe(0); // a defense is no Action
    const grab = await combatService.grab(s.id, { attackerId: s.player, targetId: s.boss, goal: 'hold', modifiers: [] });
    expect([feared(grab.roll.applied_modifiers), feared(grab.opponent!.applied_modifiers)]).toEqual([1, 0]);
    // Another try against them is one too; losing again adds nothing up
    const again = await combatService.facedown(s.id, { message_id: s.calls({ opponent: '[EXAMPLE] Boss' }) }, [], scripted(2, 9));
    expect([feared(again.player.applied_modifiers), feared(again.opponent.applied_modifiers)]).toEqual([1, 0]);
    expect((await s.status()).fears).toHaveLength(1);
  });

  it('is on an NPC that lost, against the character only', async () => {
    const s = await scene();
    await s.win(s.thug);
    expect(feared((await s.hit(s.thug, s.player)).attack.applied_modifiers)).toBe(1);
    expect(feared((await s.hit(s.thug, s.boss)).attack.applied_modifiers)).toBe(0);
    expect(feared((await s.hit(s.player, s.thug)).attack.applied_modifiers)).toBe(0);
  });

  it('is on an opposed check the loser starts, not on one they defend with', async () => {
    const s = await scene();
    await s.lose();
    const check = async (side: string) => ok(await post('/api/game/roll', { campaign_id: s.id, stat_name: 'COOL', skill: 2, opposed: { side, opponent_id: s.boss, skill: 'Persuasion', stat: 'COOL' } })).body;
    expect(feared((await check('attacker')).applied_modifiers)).toBe(1);
    expect(feared((await check('defender')).applied_modifiers)).toBe(0);
    expect(feared(ok(await post('/api/game/roll', { campaign_id: s.id, stat_name: 'COOL', skill: 2, dv: 13 })).body.applied_modifiers)).toBe(0);
  });

  it('ends when the tracker marks the opponent defeated, and is there again for nobody', async () => {
    const s = await scene();
    await s.lose();
    ok(await s.patch(s.thug, { defeated: true }));
    expect((await s.status()).fears).toHaveLength(1);
    ok(await s.patch(s.boss, { defeated: true }));
    expect([(await s.status()).fears, (await s.view()).fears]).toEqual([[], []]);
    ok(await s.patch(s.boss, { defeated: false }));
    expect(feared((await s.hit(s.player, s.boss)).attack.applied_modifiers)).toBe(0);
  });

  it("an NPC's ends when the character is defeated", async () => {
    const s = await scene();
    await s.win();
    ok(await s.patch(s.player, { defeated: true }));
    expect((await s.status()).fears).toEqual([]);
  });

  it('outlives the fight and finds the same person in the next one, not a second one of that name', async () => {
    const s = await scene();
    await s.lose();
    ok(await post(`${s.at}/end`));
    expect((await s.status()).fears).toHaveLength(1);
    ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
    const [first, second] = [await s.add('Boss'), await s.add('Boss')];
    const { fears, combatants } = await s.view();
    expect(fears).toEqual([{ by: combatants.find((c) => c.kind === 'player')!.id, of: first }]);
    expect((await s.status()).decided).toEqual([]);
    ok(await s.patch(second, { defeated: true }));
    expect((await s.status()).fears).toHaveLength(1);
    ok(await s.patch(first, { name: '[EXAMPLE] Chief' }));
    expect((await s.status()).fears[0].name).toBe('[EXAMPLE] Chief');
  });

  it('an older snapshot restored in a later fight finds whoever stands in it; a new one ends that fight', async () => {
    const s = await scene();
    await s.lose();
    ok(await post(`${s.at}/end`));
    const snap = ok(await post('/api/sessions/snapshots', { campaign_id: s.id, name: '[EXAMPLE] y' }), 201).body.id as string;
    ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
    const [down, boss] = [await s.add('Boss'), await s.add('Boss')];
    ok(await s.patch(down, { defeated: true }));
    const file = (db.getDatabase().prepare('SELECT data_path FROM snapshots WHERE id = ?').get(snap) as { data_path: string }).data_path;
    const whole = fs.readFileSync(path.join(getDataDir(), file), 'utf8');
    makeOlder(getDataDir(), file);
    ok(await post(`/api/sessions/snapshots/${s.id}/${snap}/restore`));
    expect((await s.view()).fears.map((f) => f.of)).toEqual([boss]);
    fs.writeFileSync(path.join(getDataDir(), file), whole);
    ok(await post(`/api/sessions/snapshots/${s.id}/${snap}/restore`));
    expect([encounterService.getActive(s.id), (await s.status()).fears.length]).toEqual([null, 1]);
  });

  it('undone, it meets the same dice', async () => {
    const s = await scene();
    encounterService.rollInitiative(s.id, { playerRef: 8, playerTerms: [] }, scripted(9, 3, 2));
    const v = await s.view();
    ok(await post(`${s.at}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
    const dice = async () => { const f = ok(await s.http({ opponent_id: s.boss })).body; return [f.player.d10Roll, f.opponent.d10Roll, f.player.total, f.opponent.total]; };
    const first = await dice();
    const w = await s.view();
    ok(await post(`${s.at}/undo`, { expected_active_id: w.active_combatant_id, expected_version: w.turn_version }));
    expect(await dice()).toEqual(first);
  });

  it('goes with the character, and comes back with a snapshot and an undone Turn', async () => {
    const s = await scene();
    await s.lose();
    const snap = ok(await post('/api/sessions/snapshots', { campaign_id: s.id, name: '[EXAMPLE] x' }), 201).body.id as string;
    const roll = scripted(9, 3, 2);
    encounterService.rollInitiative(s.id, { playerRef: 8, playerTerms: [] }, roll);
    const next = async () => { const v = await s.view(); ok(await post(`${s.at}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })); };
    await next();
    await next(); // the thug: a defeat of somebody else does not move the Turn on
    ok(await s.patch(s.boss, { defeated: true }));
    await s.win(s.thug);
    expect((await s.status()).fears).toMatchObject([{ by: 'npc' }]);
    const v = await s.view();
    ok(await post(`${s.at}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
    expect((await s.status()).fears).toMatchObject([{ by: 'player', row: s.boss }]);
    ok(await s.http({ fear_id: (await s.status()).fears[0].id }, '/over'));
    expect((await s.status()).fears).toEqual([]);
    ok(await post(`/api/sessions/snapshots/${s.id}/${snap}/restore`));
    expect((await s.status()).fears).toHaveLength(1);
    await campaignManager.assignCharacter(s.id, s.character);
    expect(await s.status()).toMatchObject({ fears: [], last: null });
  });
});

describe('the choice of the loser', () => {
  it('is said once; standing firm is the default, and the penalty waits for whoever backed down and acts after all', async () => {
    const s = await scene();
    const last = await s.face(s.boss, 2, 9);
    expect(feared((await s.hit(s.player, s.boss)).attack.applied_modifiers)).toBe(1); // nothing said yet
    expect(await said(s.http({ choice: 'back_down', by: 'gm', name: '[EXAMPLE] Boss' }, '/choice'))).toEqual([409, E.NO_CHOICE]); // not the GM's
    ok(await s.http({ id: last.id, choice: 'back_down' }, '/choice'));
    expect(await s.status()).toMatchObject({ last: { choice: 'back_down' }, fears: [{ backed_down: true }] });
    expect(feared((await s.hit(s.player, s.boss)).attack.applied_modifiers)).toBe(1);
    expect(await said(s.http({ id: last.id, choice: 'stand' }, '/choice'))).toEqual([409, E.NO_CHOICE]);
  });

  it("is the GM's for an opponent", async () => {
    const s = await scene();
    const last = await s.face(s.boss, 9, 2);
    expect(await said(s.http({ id: last.id, choice: 'stand' }, '/choice'))).toEqual([409, E.NO_CHOICE]);
    // Told of the boss, they may answer after another Facedown was won
    expect(await said(s.http({ choice: 'stand', by: 'gm', name: '[EXAMPLE] Thug' }, '/choice'))).toEqual([409, E.NO_CHOICE]);
    ok(await s.patch(s.boss, { name: '[EXAMPLE] Chief' })); // renamed between the roll and the answer
    expect(ok(await s.http({ choice: 'stand', by: 'gm', name: '[example] chief' }, '/choice')).body.last.choice).toBe('stand');
  });

  it('is gone with the fear', async () => {
    const s = await scene();
    const last = await s.face(s.boss, 2, 9);
    ok(await s.patch(s.boss, { defeated: true }));
    expect(await said(s.http({ id: last.id, choice: 'back_down' }, '/choice'))).toEqual([409, E.NO_CHOICE]);
    expect((await s.status()).last).not.toHaveProperty('choice');
  });

  it('a defeat in the story: by name and winner', async () => {
    const s = await scene();
    await s.lose();
    expect(await said(s.http({ name: '[example] boss', winner: 'npc' }, '/over'))).toEqual([409, E.NOT_AFRAID]);
    expect(ok(await s.http({ name: '[example] boss', winner: 'player' }, '/over')).body.fears).toEqual([]);
  });
});

describe('the call of the GM', () => {
  it('is rolled once, from the newest message; the numbers of the row win over the words of the GM', async () => {
    const s = await scene();
    const old = s.calls({ opponent: '[EXAMPLE] Boss' });
    const call = s.calls({ opponent: '[EXAMPLE] Boss', cool: 20, reputation: -9 });
    expect(await said(s.http({ message_id: old }))).toEqual([409, E.NOT_NEWEST]);
    expect(ok(await s.http({ message_id: call })).body).toMatchObject({ message_id: call, opponent: { cool: 6, reputation: 3 } });
    expect(await said(s.http({ message_id: call }))).toEqual([409, E.DONE]);
    expect((await s.status()).done).toBe(call);
    expect(await said(s.http({ message_id: s.gm('[EXAMPLE] Nothing.') }))).toEqual([409, E.NO_CALL]);
  });

  it('works without a fight, for somebody nobody has written down, and the fear waits for them', async () => {
    const s = await scene();
    ok(await post(`${s.at}/end`));
    expect(await said(s.http({ message_id: s.calls({ opponent: '[EXAMPLE] Stranger' }) }))).toEqual([409, E.NO_COOL]);
    const call = s.calls({ opponent: '[EXAMPLE] Stranger', cool: 8, reputation: 6 });
    expect(await combatService.facedown(s.id, { message_id: call }, [], scripted(2, 5))).toMatchObject({ outcome: 'npc', opponent: { cool: 8, reputation: 6, total: 19 } });
    ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
    const row = await s.add('Stranger');
    expect((await s.view()).fears.map((f) => f.of)).toEqual([row]);
  });

  it('names with other characters stay apart outside a fight', async () => {
    const s = await scene();
    ok(await post(`${s.at}/end`));
    for (const [i, opponent] of ['Unit_7', 'Unit_8'].entries()) {
      const message_id = s.calls({ opponent, cool: 8, reputation: 6 });
      raw().prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(new Date(Date.now() + 1000 * i).toISOString(), message_id); // later than the roll before
      await combatService.facedown(s.id, { message_id }, [], scripted(2, 5));
    }
    expect((await s.status()).fears.map((f) => f.name)).toEqual(['Unit_7', 'Unit_8']);
    const roll = ok(await post('/api/game/roll', { campaign_id: s.id, stat_name: 'COOL', skill: 2, opposed: { side: 'attacker', opponent: 'Unit_7', skill: 'Persuasion', stat: 'COOL', stat_value: 5 } })).body;
    expect(feared(roll.applied_modifiers)).toBe(1);
    ok(await s.http({ name: 'Unit_7', winner: 'player' }, '/over'));
    expect((await s.status()).fears.map((f) => f.name)).toEqual(['Unit_8']);
  });

  it('tells the GM of the result once, and of the fears always', async () => {
    const s = await scene();
    s.gm('[EXAMPLE] Before.');
    await s.lose();
    const now = new Date(Date.now() + 1000).toISOString();
    const stored = encounterService.facedowns.read(s.id);
    expect(facedownForGM(stored, '2026-01-01T00:00:00Z')).toMatchObject({ last: { opponent: '[EXAMPLE] Boss', winner: 'opponent', loser: 'character' }, afraid: [{ who: 'character', of: '[EXAMPLE] Boss', penalty: -2 }] });
    expect(facedownForGM(stored, now)).toEqual({ afraid: [{ who: 'character', of: '[EXAMPLE] Boss', penalty: -2 }] });
  });
});

describe('refusals', () => {
  it('404 for somebody unknown, 400 for anything malformed, 409 for what cannot be', async () => {
    const s = await scene();
    expect((await s.http({ opponent_id: randomUUID() })).status).toBe(404);
    expect((await post('/api/game/facedown', { campaign_id: randomUUID(), opponent_id: s.boss })).status).toBe(404);
    for (const body of [{}, { opponent_id: 'x' }, { opponent_id: s.boss, message_id: randomUUID() }, { opponent_id: s.boss, total: 30 }, { opponent_id: [s.boss] }, { message_id: 5 }]) {
      expect(await said(s.http(body)), JSON.stringify(body)).toEqual([400, E.INVALID]);
    }
    for (const body of [{}, { choice: 'stand' }, { id: randomUUID(), choice: 'run' }, { id: randomUUID(), choice: 'stand', by: 'gm', name: 'x' }, { choice: 'stand', by: 'gm' }, { id: randomUUID(), choice: 'stand', name: 'x' }]) expect(await said(s.http(body, '/choice'))).toEqual([400, E.INVALID]);
    for (const body of [{}, { name: 'x' }, { name: 'x', winner: 'gm' }, { fear_id: 'x' }, { fear_id: randomUUID(), name: 'x' }]) expect(await said(s.http(body, '/over'))).toEqual([400, E.INVALID]);
    expect(await said(s.http({ opponent_id: s.player }))).toEqual([409, E.SELF]);
    ok(await s.patch(s.thug, { stats: { REF: 6 } }));
    expect(await said(s.http({ opponent_id: s.thug }))).toEqual([409, E.NO_COOL]);
    await s.lose();
    expect(await said(s.http({ opponent_id: s.boss }))).toEqual([409, E.DECIDED]);
    ok(await s.patch(s.boss, { defeated: true }));
    expect((await s.http({ opponent_id: s.boss })).status).toBe(409);
    ok(await post(`${s.at}/combatants/${s.thug}/condition`, { unconscious: true }));
    ok(await s.patch(s.thug, { stats: { COOL: 5 } }));
    expect(await said(s.http({ opponent_id: s.thug }))).toEqual([409, E.UNCONSCIOUS]);
  });

  it("an NPC's Reputation is a whole number from -10 to 10, or none", async () => {
    const s = await scene();
    for (const reputation of [11, -11, 1.5, '3']) expect((await s.patch(s.boss, { reputation })).status).toBe(400);
    ok(await s.patch(s.boss, { reputation: null }));
    expect((await s.view()).combatants.map((c) => c.reputation)).toEqual([null, null, null]);
  });
});
