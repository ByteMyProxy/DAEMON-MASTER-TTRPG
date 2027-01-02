// #557: Humanity in play, through the real app and SQLite (Core PDF p.227-228, p.232-233). Invented [EXAMPLE] rows: "trauma <n>" costs
// <n>d6; standard Bodysculpting 440eb, DV12, materials 80; exotic 940eb, DV14, materials 440, 3d6.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { helperNpc } from '../services/combat/__fixtures__/helperNpc.js';
import { app, campaignManager, chatService, db, gameDataService, inventoryService, llmClient } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { isValidUUID } from '../../shared/utils/uuid.js';
import { SYN_MEDICAL, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';
import { HUMANITY_MIN } from '../../shared/rules/humanity.js';
import { TRAUMA_ERRORS } from '../../shared/rules/trauma.js';
import { SCULPT_ERRORS } from '../../shared/rules/bodysculpt.js';
import type { WorldState } from '../../shared/types/session.js';

const expansions = () => path.join(getDataDir(), 'expansions');
beforeAll(() => { writeSyntheticCore(expansions()); gameDataService.reloadGameData(); });

const seam = inventoryService as unknown as { rng: (min: number, max: number) => number };
const realRng = seam.rng;
/** The dice in order; one die more than the list is an error. */
const dice = (...values: number[]) => { seam.rng = () => { if (values.length === 0) throw new Error('unexpected die'); return values.shift()!; }; };
afterEach(() => { seam.rng = realRng; vi.restoreAllMocks(); });

const raw = () => db.getDatabase();
const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const file = (id: string) => {
  if (!isValidUUID(id)) throw new Error('campaign id must be a UUID');
  return path.join(getDataDir(), 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- id checked by isValidUUID above
};
type Data = Record<string, any>;
const loss = (n: number) => `It hurts.\n<!--HUMANITY_LOSS\n{"event":"[EXAMPLE] Trauma ${n}"}\nHUMANITY_LOSS-->`;
let clock = Date.now() - 3_600_000;

/** A campaign whose character (EMP 6) has `humanity` and 2000eb. */
async function scene(humanity = 30, more: Data = {}) {
  const id = (await campaignManager.create({ name: '[EXAMPLE] Edge', tone: 'gritty' })).id;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 6 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [], death_save: 6, critical_injuries: [], humanity, ...more,
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 2000 - inventoryService.getBalance(c), 'test funds');
  const stored = () => JSON.parse((raw().prepare('SELECT data FROM characters WHERE id = ?').get(c) as { data: string }).data) as Data;
  const world = () => JSON.parse(fs.readFileSync(file(id), 'utf8')) as WorldState & Data;
  let session = (await post('/api/sessions/start', { campaign_id: id })).body.id as string;
  return {
    id, c, stored, world,
    get session() { return session; },
    newSession: async () => { session = (await post('/api/sessions/start', { campaign_id: id })).body.id as string; },
    money: () => inventoryService.getBalance(c),
    /** Humanity and who plays the character: the row and the world state never disagree. */
    now: () => {
      const of = (d: Data) => [d.humanity, d.gm_controlled === true];
      expect(of(world().character!)).toEqual(of(stored()));
      return of(stored());
    },
    /** A stored message of the GM, or of the player. */
    say: (content: string, role: 'assistant' | 'player' = 'assistant') => {
      const m = chatService.persistMessage(id, session, role, content).id;
      raw().prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(new Date(clock += 1000).toISOString(), m);
      return m;
    },
    take: (message_id: unknown) => post('/api/game/humanity-loss', { campaign_id: id, message_id }),
    sculpt: (body: object, who = c) => post(`/api/inventory/${who}/bodysculpt`, { change: '[EXAMPLE] fox ears', ...body }),
    therapy: () => post(`/api/inventory/${c}/humanity/therapy`, { kind: 'standard', by: 'clinic' }),
    status: async () => (await request(app).get(`/api/game/combat-status/${id}`)).body as Data,
  };
}
const refused = (res: { status: number; body: { error?: string } }) => [res.status, res.body.error];

describe('an event costs Humanity (Core PDF p.232)', () => {
  it('the server reads the message, rolls the row\'s dice and stores it, once per message', async () => {
    const s = await scene();
    const m = s.say(loss(2));
    expect((await s.status()).trauma_message_id).toBeNull();
    dice(3, 5);
    const res = await s.take(m);
    expect([res.status, res.body]).toEqual([200, { character_id: s.c, event: '[EXAMPLE] trauma 2', dice: [3, 5], rolled: 8, before: 30, after: 22, gm_controlled: false }]);
    expect(s.now()).toEqual([22, false]);
    expect((await s.status()).trauma_message_id).toBe(m);
    expect(refused(await s.take(m))).toEqual([409, TRAUMA_ERRORS.TAKEN]);
    expect(s.now()).toEqual([22, false]);
  });

  it('two clicks at once cost one loss', async () => {
    const s = await scene();
    const m = s.say(loss(1));
    dice(4);
    const both = await Promise.all([s.take(m), s.take(m)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(s.now()).toEqual([26, false]);
  });

  it('only the newest message of the GM, only with an event, only one the catalog has', async () => {
    const s = await scene();
    const old = s.say(loss(1));
    const player = s.say(loss(1), 'player');
    const plain = s.say('Nothing happens.');
    dice();
    for (const id of [old, player, randomUUID()]) expect(refused(await s.take(id))).toEqual([409, TRAUMA_ERRORS.NOT_NEWEST]);
    expect(refused(await s.take(plain))).toEqual([409, TRAUMA_ERRORS.NO_EVENT]);
    expect(refused(await s.take(s.say('<!--HUMANITY_LOSS\n{"event":"A bad hair day"}\nHUMANITY_LOSS-->')))).toEqual([409, TRAUMA_ERRORS.NO_TABLE]);
    expect((await s.take('x')).status).toBe(400);
    const other = await scene();
    expect(refused(await other.take(s.say(loss(1))))).toEqual([409, TRAUMA_ERRORS.NOT_NEWEST]);
    expect([s.now(), other.now()]).toEqual([[30, false], [30, false]]);
  });

  it('never goes below the floor; a campaign without an inventory character has none to lose', async () => {
    const s = await scene(HUMANITY_MIN + 3);
    dice(6);
    expect((await s.take(s.say(loss(1)))).body).toMatchObject({ rolled: 6, after: HUMANITY_MIN, gm_controlled: true });
    expect(s.now()).toEqual([HUMANITY_MIN, true]);
    const m = s.say(loss(1));
    raw().prepare('DELETE FROM characters WHERE id = ?').run(s.c);
    expect(refused(await s.take(m))).toEqual([409, TRAUMA_ERRORS.NO_CHARACTER]);
  });

  it('without catalog rows nothing is invented (#252)', async () => {
    const s = await scene();
    const m = s.say(loss(1));
    vi.spyOn(gameDataService, 'getMedicalServices').mockReturnValue([]);
    expect(refused(await s.take(m))).toEqual([409, TRAUMA_ERRORS.NO_TABLE]);
  });

  it('a deleted session does not bring an older loss back; a restored snapshot does', async () => {
    const s = await scene();
    const m = s.say(loss(1));
    expect((await post('/api/sessions/snapshots', { campaign_id: s.id, name: '[EXAMPLE] before' })).status).toBe(201);
    dice(6, 6);
    expect((await s.take(m)).status).toBe(200);
    await s.newSession();
    const later = s.say(loss(1));
    raw().prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(new Date(Date.now() + 1000).toISOString(), later);
    expect((await s.take(later)).status).toBe(200);
    raw().prepare('DELETE FROM messages WHERE id = ?').run(later);
    expect(refused(await s.take(m))).toEqual([409, TRAUMA_ERRORS.TAKEN]);
    const snap = (raw().prepare('SELECT id FROM snapshots WHERE campaign_id = ?').get(s.id) as { id: string }).id;
    expect((await post(`/api/sessions/snapshots/${s.id}/${snap}/restore`)).status).toBe(200);
    expect(s.now()).toEqual([30, false]);
    dice(2);
    expect((await s.take(m)).body).toMatchObject({ after: 28 });
  });

  it('a failed write leaves the character alone', async () => {
    const s = await scene();
    const m = s.say(loss(1));
    const file0 = s.world();
    fs.writeFileSync(file(s.id), JSON.stringify({ ...file0, corpo_heat: 'broken' }));
    expect((await s.take(m)).status).toBeGreaterThanOrEqual(400);
    expect(s.stored().humanity).toBe(30);
  });
});

describe('the GM plays the character (Core PDF p.233)', () => {
  it('from below 0 until Humanity is above 0', async () => {
    const s = await scene(3);
    dice(3);
    expect((await s.take(s.say(loss(1)))).body).toMatchObject({ after: 0, gm_controlled: false });
    expect(s.now()).toEqual([0, false]);
    dice(6);
    const m = s.say(loss(1));
    raw().prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(new Date(Date.now() + 1000).toISOString(), m);
    expect((await s.take(m)).body).toMatchObject({ after: -6, gm_controlled: true });
    expect([s.now(), (await s.status()).gm_controlled]).toEqual([[-6, true], true]);
    dice(1, 2, 3);
    expect((await s.therapy()).body.humanity).toMatchObject({ after: 0 });
    expect([s.now(), (await s.status()).gm_controlled]).toEqual([[0, true], true]); // 0 is no positive number
    dice(1, 1, 1);
    expect((await s.therapy()).status).toBe(200);
    expect([s.now(), (await s.status()).gm_controlled]).toEqual([[3, false], false]);
  });

  it('a character who was already below 0 needs no flag, and keeps the GM at 0', async () => {
    const s = await scene(-3);
    expect((await s.status()).gm_controlled).toBe(true);
    dice(1, 1, 1);
    await s.therapy();
    expect(s.now()).toEqual([0, true]);
  });

  it('snapshots, exports and saves of the sheet keep Humanity and control together', async () => {
    const s = await scene(-3);
    const save = async (name: string) => {
      expect((await post('/api/sessions/snapshots', { campaign_id: s.id, name })).status).toBe(201);
      return (raw().prepare('SELECT id FROM snapshots WHERE campaign_id = ? AND name = ?').get(s.id, name) as { id: string }).id;
    };
    const restore = async (snap: string) => expect((await post(`/api/sessions/snapshots/${s.id}/${snap}/restore`)).status).toBe(200);
    dice(1, 1, 1, 2, 2, 2);
    await s.therapy();
    const atZero = await save('[EXAMPLE] zero');
    expect((await post(`/api/campaigns/${s.id}/export-character`)).status).toBeLessThan(300);
    const copy = raw().prepare("SELECT id, data FROM characters WHERE origin = 'exported' ORDER BY rowid DESC LIMIT 1").get() as { id: string; data: string };
    expect(JSON.parse(copy.data)).toMatchObject({ humanity: 0, gm_controlled: true });
    expect(inventoryService.isGmControlled(copy.id)).toBe(false); // nobody plays a character of the library
    await s.therapy();
    const back = await save('[EXAMPLE] back');
    await restore(atZero);
    expect(s.now()).toEqual([0, true]);
    // An envelope from before the flag, over a flagged row: control goes with the Humanity it brings
    const edit = (snap: string, change: (e: Data) => void) => {
      const at = path.join(getDataDir(), (raw().prepare('SELECT data_path FROM snapshots WHERE id = ?').get(snap) as { data_path: string }).data_path); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- the test's own row
      const e = JSON.parse(fs.readFileSync(at, 'utf8')) as Data;
      change(e);
      fs.writeFileSync(at, JSON.stringify(e));
    };
    edit(atZero, (e) => { delete e.world_state.character.gm_controlled; });
    await restore(atZero);
    expect(s.now()).toEqual([0, false]);
    raw().prepare("UPDATE characters SET data = json_set(data, '$.gm_controlled', json('true')) WHERE id = ?").run(s.c);
    edit(atZero, (e) => { e.snapshot_version = 3; delete e.world_state.character.humanity; }); // knows neither: both stay
    await restore(atZero);
    expect([s.stored().humanity, s.stored().gm_controlled]).toEqual([0, true]);
    await restore(back);
    expect(s.now()).toEqual([6, false]);
    const put = await request(app).put(`/api/characters/${copy.id}`).send({ data: { ...JSON.parse(copy.data), gm_controlled: false, humanity: 50 } });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.data).toMatchObject({ humanity: 0, gm_controlled: true }); // the server's, not the client's
  });

  it('a new character cannot start with the flag; another character of the campaign pays nothing for what the first one took', async () => {
    const s = await scene(-3);
    dice(4);
    const taken = s.say(loss(1));
    await s.take(taken);
    const lib = await post('/api/characters', { data: { name: '[EXAMPLE] Neu', role: 'Solo', ...legalBuild(), cyberware: [], gear: [], weapons: [], gm_controlled: true } });
    expect(lib.status, JSON.stringify(lib.body)).toBe(201);
    expect(lib.body.data).not.toHaveProperty('gm_controlled');
    await campaignManager.assignCharacter(s.id, lib.body.data, lib.body.id);
    expect(s.world().trauma_done).toEqual({ message_id: taken, at: expect.any(String) }); // nothing to tell the GM
    expect(refused(await s.take(taken))).toEqual([409, TRAUMA_ERRORS.TAKEN]);
    expect((await s.status()).gm_controlled).toBe(false);
  });

  it('the player does nothing as the character; the ways back and the GM\'s own calls stay open', async () => {
    const s = await scene(-1);
    const x = randomUUID();
    await post('/api/game/encounter', { campaign_id: s.id });
    expect((await post(`/api/game/encounter/${s.id}/combatants`, { name: '[EXAMPLE] Thug', stats: { REF: 6, DEX: 6, BODY: 6 }, hp_max: 200 })).status).toBe(201);
    const enc = (await request(app).get(`/api/game/encounter/${s.id}`)).body.encounter as { id: string; combatants: { id: string; kind: string }[] };
    const [me, npcId] = ['player', 'npc'].map((kind) => enc.combatants.find((k) => k.kind === kind)!.id);
    const attack = (attacker_id: string, target_id: string) => post('/api/game/attack', {
      campaign_id: s.id, encounter_id: enc.id, attacker_id, target_id, attack_kind: 'brawling', in_reach: true,
    });
    const inv = `/api/inventory/${s.c}`;
    const net = '/api/netrunning';
    const blocked: [string, () => Promise<{ status: number; body: Data }>][] = [
      ['attack', () => attack(me, npcId)],
      ['clear-jam', () => post('/api/game/clear-jam', { campaign_id: s.id, inventory_id: x })],
      ['speedware', () => post('/api/game/speedware', { campaign_id: s.id })],
      ['repair', () => post('/api/game/repair', { campaign_id: s.id, inventory_id: x })],
      ['checkout', () => post(`${inv}/checkout`, { items: [], source: 'street' })],
      ['equip', () => request(app).patch(`${inv}/items/${x}`).send({ equipped: true })],
      ['install', () => post(`${inv}/cyberware/${x}/install`)],
      ['hl-roll', () => post(`${inv}/cyberware/${x}/hl-roll`)],
      ['hold', () => post(`${inv}/cyberware/${x}/hold`, { item_id: x })],
      ['release', () => post(`${inv}/cyberware/${x}/release`, { item_id: x })],
      ['coat', () => post(`${inv}/cyberware/${x}/coat`, { on: true })],
      ['program install', () => post(`${inv}/programs/${x}/install`, { deckId: x })],
      ['program uninstall', () => post(`${inv}/programs/${x}/uninstall`)],
      ['bodysculpt', () => s.sculpt({ type: 'standard', by: 'bought' })],
      ['jack-in', () => post(`${net}/jack-in/${s.id}`, { architectureId: 'x' })],
      ['buy-architecture', () => post(`${net}/buy-architecture/${s.id}`, { name: 'x', floors: [], total: 1 })],
      ['meat-action', () => post(`${net}/meat-action/${s.id}`)],
      ['defense-action', () => post(`${net}/defense-action/${s.id}`, { architecture: 'x', defense: 'def-0-0', action: 'counter' })],
      ['restore-programs', () => post(`${net}/restore-programs/${s.id}`)],
      ['unlock-deck', () => post(`${net}/unlock-deck/${s.id}`, { deck: x })],
    ];
    for (const [name, call] of blocked) expect([name, ...refused(await call())]).toEqual([name, 409, CONTROL_ERRORS.GM]);
    const open: [string, () => Promise<{ status: number; body: Data }>][] = [
      ['attack of an NPC', () => attack(npcId, me)],
      ['repair by a helper', () => post('/api/game/repair', { campaign_id: s.id, inventory_id: x, treater_id: helperNpc(db, s.id), actor_tech: 5, skill_level: 5 })],
      ['roll', () => post('/api/game/roll', { campaign_id: s.id, stat_name: 'REF', skill: 2 })],
      ['damage', () => post('/api/game/damage', { campaign_id: s.id, amount: 1 })],
      ['heal', () => post('/api/game/heal', { campaign_id: s.id, amount: 1 })],
      ['sell', () => post(`${inv}/sell`, { route: 'discard', inventoryId: x })],
      ['uninstall', () => post(`${inv}/cyberware/${x}/uninstall`)],
      ['balance', () => request(app).patch(`${inv}/balance`).send({ amount: 5, description: 'x' })],
      ['jack-out', () => post(`${net}/jack-out/${s.id}`, { safe: false })],
      ['turn end', () => post(`${net}/turn/end/${s.id}`)],
      ['extinguish-fire', () => post(`${net}/extinguish-fire/${s.id}`)],
      ['scanner (a GM fence)', () => post(`${net}/abilities/scanner/${s.id}`)],
      ['navigate', () => post(`${net}/navigate/${s.id}`, { direction: 'up' })],
      ['name a skill', () => post(`/api/campaigns/${s.id}/ip/name-skill`, { skill_name: 'Science', specialisation: 'x' })],
      ['end of the fight', () => post(`/api/game/encounter/${s.id}/end`)],
      ['pass time', () => post('/api/game/pass-time', { campaign_id: s.id, hours: 1 })],
      ['rest', () => post('/api/game/rest', { campaign_id: s.id })],
      ['therapy', () => s.therapy()],
    ];
    for (const [name, call] of open) expect([name, (await call()).body.error]).not.toEqual([name, CONTROL_ERRORS.GM]);
    expect(s.now()[0]).toBeGreaterThan(0); // the therapy at the end
  });
});

describe('Bodysculpting (Core PDF p.227-228)', () => {
  it('a bought one works: price, four hours, and Humanity only for an exotic one that is not therapeutic', async () => {
    const s = await scene();
    dice();
    expect((await s.sculpt({ type: 'standard', by: 'bought' })).body).toEqual({
      type: 'standard', by: 'bought', price: 440, balance: 1560, check: null, success: true, hours: 4, change: '[EXAMPLE] fox ears',
    });
    expect([s.now(), s.money()]).toEqual([[30, false], 1560]);
    inventoryService.adjustBalance(s.c, 1000, 'more');
    expect((await s.sculpt({ type: 'exotic', by: 'bought', therapeutic: true })).body).not.toHaveProperty('humanity');
    dice(2, 3, 4);
    expect((await s.sculpt({ type: 'exotic', by: 'bought' })).body.humanity).toEqual({ dice: [2, 3, 4], rolled: 9, before: 30, after: 21, gm_controlled: false });
    expect([s.now(), s.money()]).toEqual([[21, false], 680]);
    expect(s.world().bodysculpt_done).toMatchObject({ type: 'exotic', lost: 9, success: true });
  });

  it('another Medtech rolls; a failure costs the materials and two hours', async () => {
    const s = await scene(30, { addiction_recovery: [{ name: '[EXAMPLE] Fizz', hours_left: 100 }] });
    dice(3);
    expect((await s.sculpt({ type: 'exotic', by: 'medtech', tech: 5, skill_level: 4 })).body).toMatchObject({ success: false, price: 440, balance: 1560, hours: 2, check: { total: 12, dv: 14 } });
    expect([s.now()[0], s.stored().addiction_recovery[0].hours_left]).toEqual([30, 98]);
    dice(6, 1, 1, 1);
    expect((await s.sculpt({ type: 'exotic', by: 'medtech', tech: 5, skill_level: 4 })).body).toMatchObject({ success: true, hours: 4, humanity: { after: 27 } });
    expect(s.stored().addiction_recovery[0].hours_left).toBe(94);
  });

  it('refusals cost nothing', async () => {
    const s = await scene();
    dice();
    const bought = { type: 'standard', by: 'bought' };
    expect(refused(await s.sculpt({ type: 'standard', by: 'self', tech: 8, skill_level: 6 }))).toEqual([400, SCULPT_ERRORS.SELF]);
    expect(refused(await s.sculpt({ type: 'standard', by: 'medtech', tech: 8 }))).toEqual([400, SCULPT_ERRORS.MEDTECH]);
    expect(refused(await s.sculpt({ ...bought, therapeutic: true }))).toEqual([400, SCULPT_ERRORS.THERAPEUTIC]);
    expect(refused(await s.sculpt({ ...bought, change: ' \u200b ' }))).toEqual([400, SCULPT_ERRORS.CHANGE]);
    expect((await s.sculpt({ ...bought, change: 'x'.repeat(201) })).status).toBe(400);
    expect((await s.sculpt({ ...bought, price: 1 })).status).toBe(400);
    expect((await s.sculpt(bought, 'nope')).status).toBe(400);
    expect((await s.sculpt(bought, randomUUID())).status).toBe(404);
    await post('/api/game/encounter', { campaign_id: s.id });
    expect((await s.sculpt(bought)).status).toBe(409);
    await post(`/api/game/encounter/${s.id}/end`);
    for (const run of [{ active: true }, { active: false, status_effects: [{ type: 'cyberdeck_fire' }] }]) {
      fs.writeFileSync(file(s.id), JSON.stringify({ ...s.world(), netrun_state: run }));
      expect((await s.sculpt(bought)).status).toBe(409);
    }
    const { netrun_state: _run, ...calm } = s.world();
    fs.writeFileSync(file(s.id), JSON.stringify(calm));
    for (const rows of [[], SYN_MEDICAL.map((r) => (r.kind === 'bodysculpt' ? { ...r, humanity_loss: undefined } : r))]) {
      vi.spyOn(gameDataService, 'getMedicalServices').mockReturnValue(rows as never);
      expect(refused(await s.sculpt({ type: 'exotic', by: 'bought' }))).toEqual([409, SCULPT_ERRORS.NO_TABLE]);
    }
    vi.restoreAllMocks();
    inventoryService.adjustBalance(s.c, -1600, 'gone');
    expect(refused(await s.sculpt(bought))).toEqual([400, SCULPT_ERRORS.FUNDS]);
    expect([s.now(), s.money()]).toEqual([[30, false], 400]);
    expect(s.world()).not.toHaveProperty('bodysculpt_done');
  });

  it('works for a character of the library, where no time passes', async () => {
    const lib = await post('/api/characters', { data: { name: '[EXAMPLE] Neu', role: 'Solo', ...legalBuild(), cyberware: [], gear: [], weapons: [] } });
    const res = await post(`/api/inventory/${lib.body.id}/bodysculpt`, { type: 'standard', by: 'bought', change: '[EXAMPLE] a new nose' });
    expect([res.status, res.body.hours]).toEqual([200, 0]);
  });
});

it('the GM reads the events, each result once, and how far the cyberpsychosis has gone', async () => {
  const s = await scene(14);
  vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
  vi.spyOn(llmClient, 'completeStream').mockImplementation((_sys, _usr, onChunk) => ({
    promise: new Promise((resolve) => { setImmediate(() => { onChunk(loss(3)); resolve({ inputTokens: 1, outputTokens: 1 }); }); }), abort: vi.fn(),
  }));
  const build = vi.spyOn(chatService, 'buildSystemPrompt');
  const say = async () => {
    build.mockClear();
    const done = (await post(`/api/chat/${s.id}/message`, { session_id: s.session, content: 'What now?' })).text;
    await new Promise((r) => setTimeout(r, 5));
    return { world: JSON.parse(build.mock.calls[0][3] as string) as Data, id: /"messageId":"([^"]+)"/.exec(done)![1] };
  };
  const first = await say();
  expect(first.world.humanity_events).toEqual([1, 2, 3, 4].map((n) => ({ event: `[EXAMPLE] trauma ${n}`, example: '[EXAMPLE] a bad day' })));
  expect(first.world.character.cyberpsychosis).toEqual({ tier: 'borderline_cyberpsychosis' });
  expect(first.world).not.toHaveProperty('trauma');
  dice(5, 5, 6);
  expect((await s.sculpt({ type: 'standard', by: 'bought' })).status).toBe(200);
  expect((await s.take(first.id)).status).toBe(200);
  await new Promise((r) => setTimeout(r, 5));
  const second = await say();
  expect(second.world.trauma).toEqual({ event: '[EXAMPLE] trauma 3', humanity_lost: 16, humanity: -2 });
  expect(second.world.bodysculpting).toEqual({ bodysculpting: 'Standard Bodysculpting', by: 'a clinic or hospital', success: true, change: '[EXAMPLE] fox ears', humanity_lost: 0, hours: 4 });
  expect(second.world.character.cyberpsychosis).toEqual({ tier: 'extreme', gm_controlled: true });
  expect(second.world.character).not.toHaveProperty('gm_controlled');
  const third = await say();
  expect(third.world).not.toHaveProperty('trauma');
  expect(third.world).not.toHaveProperty('bodysculpting');
});
