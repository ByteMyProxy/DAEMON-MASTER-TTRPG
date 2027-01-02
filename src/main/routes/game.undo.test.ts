// #789: the last Turn is taken back. Real app and SQLite with a stubbed model, invented [EXAMPLE] data.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import request from 'supertest';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { app, campaignManager, chatService, db, encounterService, enemyTurnService, gameDataService, inventoryService, llmClient, netrunningService, sessionManager } from '../server.js';
import { TurnUndoService, gmWrites } from '../services/combat/TurnUndoService.js';
import * as json from '../utils/json.js';
import { getDataDir } from '../utils/dataDir.js';
import { aside, isUnderWay, oneOperation, streamOf } from '../utils/turnDice.js';
import { SYNTHETIC_CORE, SYN_WEAPON_PISTOL, atDv, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { TURN_ERRORS } from '../../shared/combat/combatants.js';
import { IP_AWARD_ERRORS } from '../../shared/rules/ipAward.js';
import { UNDO_ERRORS } from '../../shared/combat/undo.js';
import type { EncounterView } from '../../shared/types/combat.js';
import type { WorldState } from '../../shared/types/session.js';

beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), { weapons: SYNTHETIC_CORE.weapons } as never);
  gameDataService.reloadGameData();
});
afterEach(() => { vi.restoreAllMocks(); });

const raw = () => db.getDatabase();
const post = (url: string, body: object) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const refused = (res: { status: number; body: unknown }, text: string, status = 409) => { expect(res.status, JSON.stringify(res.body)).toBe(status); expect(JSON.stringify(res.body)).toContain(text); };

async function scene(first = 'V') {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Undo', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 8, TECH: 5, COOL: 5, WILL: 5, LUCK: 8, MOVE: 5, BODY: 8, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, death_save: 8, critical_injuries: [], skills: [{ name: 'Brawling', level: 6, stat: 'DEX' }],
  } as never);
  const character = campaignManager.getCampaignCharacterId(id)!;
  const session = ok(await post('/api/sessions/start', { campaign_id: id }), 201).body.id as string;
  await post('/api/game/encounter', { campaign_id: id });
  ok(await post(`/api/game/encounter/${id}/combatants`, { name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 6, BODY: 6 }, skills: { Handgun: 4, Brawling: 4 }, hp_max: 60 }), 201);
  const url = `/api/game/encounter/${id}`;
  const view = async (): Promise<EncounterView> => ok(await request(app).get(url)).body.encounter;
  const who = async (name: string) => (await view()).combatants.find((c) => c.name === `[EXAMPLE] ${name}`)!;
  const next = async () => { const v = await view(); return ok(await post(`${url}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })); };
  const turnOf = async (name: string) => { for (let i = 0; i < 4 && (await view()).active_combatant_id !== (await who(name)).id; i++) await next(); };
  const begin = async () => { ok(await post(`${url}/initiative`, {})); await turnOf(first); };
  await begin();
  const undo = async (more: object = {}) => { const v = await view(); return post(`${url}/undo`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version, session_id: session, ...more }); };
  const world = async (): Promise<WorldState> => JSON.parse(readFileSync(path.join(getDataDir(), 'campaigns', id, 'world-state.json'), 'utf8'));
  const worldFile = path.join(getDataDir(), 'campaigns', id, 'world-state.json');
  const hit = async (more: object = {}) => post('/api/game/attack', { campaign_id: id, encounter_id: (await view()).id, attacker_id: (await who('V')).id, target_id: (await who('Ganger')).id, attack_kind: 'brawling', in_reach: true, ...more });
  return { id, character, session, url, view, who, next, turnOf, undo, world, worldFile, hit };
}
const dump = (character: string, id: string) => ({
  rows: ['character_money', 'character_inventory'].map((t) => raw().prepare(`SELECT * FROM ${t} WHERE character_id = ? ORDER BY rowid`).all(character)),
  sheet: raw().prepare('SELECT data FROM characters WHERE id = ?').get(character),
  fighters: raw().prepare('SELECT c.* FROM encounter_combatants c JOIN encounters e ON e.id = c.encounter_id WHERE e.campaign_id = ? ORDER BY c.sort').all(id),
});

describe('undo of the player\'s Turn', () => {
  it('puts the fight, the sheet, the money and the world back, and the same dice come again', async () => {
    const s = await scene();
    const [before, file, seen] = [dump(s.character, s.id), readFileSync(s.worldFile, 'utf8'), await s.view()];
    expect(seen.undo).toBe(true);
    refused(await s.undo(), UNDO_ERRORS.NOTHING);

    const first = ok(await s.hit({ luck_spent: 2 })).body;
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 7 }));
    inventoryService.adjustBalance(s.character, 500, 'found');
    inventoryService.checkout(s.character, [{ itemKey: `weapons:${SYN_WEAPON_PISTOL.name.toLowerCase()}`, quantity: 1 }], 'street');
    ok(await post(`${s.url}/combatants/${(await s.who('V')).id}/condition`, { prone: true }));
    ok(await post(`${s.url}/combatants`, { name: '[EXAMPLE] Late', stats: { REF: 1 }, hp_max: 10 }), 201);
    ok(await post('/api/game/place', { campaign_id: s.id, name: '[EXAMPLE] Dock', threat_rating: 'Combat', here: true })); // #636
    expect(dump(s.character, s.id)).not.toEqual(before);

    const { body } = ok(await s.undo());
    expect(dump(s.character, s.id)).toEqual(before);
    expect(readFileSync(s.worldFile, 'utf8')).toBe(file);
    expect(raw().prepare("SELECT COUNT(*) AS n FROM character_transactions WHERE character_id = ? AND description = 'found'").get(s.character)).toEqual({ n: 0 });
    expect({ ...body.encounter, turn_version: 0 }).toEqual({ ...seen, turn_version: 0 });
    expect(body.encounter.turn_version).toBe(seen.turn_version + 1);

    // The die of the attack is the same, whatever is done with it
    const again = ok(await s.hit()).body;
    expect([again.attack.d10Roll, again.defense.d10Roll]).toEqual([first.attack.d10Roll, first.defense.d10Roll]);
    ok(await s.undo());
    const grab = ok(await post('/api/game/grab', { campaign_id: s.id, attacker_id: (await s.who('V')).id, target_id: (await s.who('Ganger')).id, in_reach: true, goal: 'hold' })).body;
    expect(grab.roll.d10Roll).toBe(first.attack.d10Roll);
    expect(grab.opponent.d10Roll).toBe(first.defense.d10Roll);
    expect((await s.who('V')).grapple).toEqual(grab.won ? expect.anything() : null);
    ok(await s.undo());
    expect((await s.who('V')).grapple).toBeNull();
  });

  it('takes an I.P. award back whole, so the session can be awarded again (#628)', async () => {
    const s = await scene();
    const award = () => post(`/api/campaigns/${s.id}/ip/award`, { session_id: s.session, warrior_ip: 40, total_ip: 40 });
    const ip = async () => [(JSON.parse((raw().prepare('SELECT data FROM characters WHERE id = ?').get(s.character) as { data: string }).data) as { ip?: number }).ip ?? 0, (await s.world()).character?.ip ?? 0];
    ok(await award(), 204);
    refused(await award(), IP_AWARD_ERRORS.AWARDED);
    expect(await ip()).toEqual([40, 40]);
    ok(await s.undo());
    expect(await ip()).toEqual([0, 0]);
    ok(await award(), 204);
    expect(await ip()).toEqual([40, 40]);
  });

  it('cannot shift the dice with free rolls, and gives those back too', async () => {
    const s = await scene();
    const roll = async () => ok(await post('/api/game/roll', { campaign_id: s.id, stat_name: 'REF', skill: 2 })).body.d10Roll as number;
    const free = [await roll(), await roll()];
    const die = ok(await s.hit()).body.attack.d10Roll;
    ok(await s.undo());
    expect(ok(await s.hit()).body.attack.d10Roll).toBe(die);
    expect([await roll(), await roll()]).toEqual(free);
  });

  it('is gone with the Turn, before Initiative and after the fight; a new Turn has its own', async () => {
    const s = await scene();
    ok(await s.hit());
    await s.next();
    refused(await s.undo(), UNDO_ERRORS.NOTHING); // the Turn before is out of reach
    ok(await post(`${s.url}/end`, {}));
    expect(raw().prepare('SELECT COUNT(*) AS n FROM turn_undo WHERE campaign_id = ?').get(s.id)).toEqual({ n: 0 });
    refused(await post(`${s.url}/undo`, { expected_active_id: s.id, expected_version: 0 }), UNDO_ERRORS.NONE);
    ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
    expect((await s.view()).undo).toBe(false);
  });

  it('refuses a Turn that is not the one seen, a foreign session and bad ids', async () => {
    const s = await scene();
    ok(await s.hit());
    refused(await s.undo({ expected_version: 999 }), TURN_ERRORS.TURN_CHANGED);
    const other = await scene();
    expect((await s.undo({ session_id: other.session })).status).toBe(400);
    expect((await s.undo({ expected_active_id: 'x' })).status).toBe(400);
    expect((await s.undo({ expected_version: -1 })).status).toBe(400);
  });

  it('does not outlive a snapshot restored while a Turn begins', async () => {
    const s = await scene();
    const made = await sessionManager.saveSnapshot(s.id, 'x');
    const v = await s.view();
    await Promise.all([
      netrunningService.withTurn(s.id, () => encounterService.nextTurn(s.id, { activeId: v.active_combatant_id, version: v.turn_version })),
      sessionManager.restoreSnapshot(made.id, s.id),
    ]);
    expect(raw().prepare('SELECT COUNT(*) AS n FROM turn_undo WHERE campaign_id = ?').get(s.id)).toEqual({ n: 0 });
  });

  it('goes with another character, and with a restored snapshot', async () => {
    const s = await scene();
    ok(await s.hit());
    const made = await sessionManager.saveSnapshot(s.id, 'x');
    await sessionManager.restoreSnapshot(made.id, s.id);
    expect((await s.view()).undo).toBe(false);
    refused(await s.undo(), UNDO_ERRORS.NONE);
  });
});

describe('nobody else moves a die', () => {
  it('neither an attack of somebody else nor one the player makes in an enemy\'s Turn', async () => {
    const s = await scene();
    const theirs = async () => post('/api/game/attack', { campaign_id: s.id, encounter_id: (await s.view()).id, attacker_id: (await s.who('Ganger')).id, target_id: (await s.who('V')).id, attack_kind: 'brawling', in_reach: true });
    const d10 = async (r: Promise<{ status: number; body: { attack: { d10Roll: number } } }>) => ok(await r).body.attack.d10Roll;
    const mine = [await d10(s.hit()), await d10(s.hit())];
    ok(await s.undo());
    const first = await d10(theirs());
    expect([await d10(s.hit()), await d10(s.hit())]).toEqual(mine);
    ok(await s.undo());
    expect([await d10(s.hit()), await d10(theirs())]).toEqual([mine[0], first]);
  });

  it('nor a dodge that is left out: the second attack meets the same one', async () => {
    const s = await scene('Ganger');
    const shot = async (dodge: boolean) => ok(await post('/api/game/attack', {
      campaign_id: s.id, encounter_id: (await s.view()).id, attacker_id: (await s.who('Ganger')).id, target_id: (await s.who('V')).id, attack_kind: 'ranged',
      weapon_name: SYN_WEAPON_PISTOL.name, distance: atDv(13), dodge,
    })).body.defense.d10Roll as number | undefined;
    const [, second] = [await shot(true), await shot(true)];
    ok(await s.undo());
    expect(await shot(false)).toBeUndefined();
    expect(await shot(true)).toBe(second);
  });

  it('gives a combatant who comes in when nobody was left a Turn that can be undone', async () => {
    const s = await scene();
    for (const c of (await s.view()).combatants) ok(await request(app).patch(`${s.url}/combatants/${c.id}`).send({ defeated: true }));
    expect((await s.view()).undo).toBe(false);
    ok(await post(`${s.url}/combatants`, { name: '[EXAMPLE] Late', stats: { REF: 5 }, hp_max: 10 }), 201);
    expect(await s.view()).toMatchObject({ undo: true, active_combatant_id: (await s.who('Late')).id });
  });
});

describe('what is still being written', () => {
  it('counts for every writing route under /api, by any id in it, decoded, until the handler answers', () => {
    const [id, other] = ['6f9619ff-8b86-4d01-b42d-00c04fc964ff', '7f9619ff-8b86-4d01-b42d-00c04fc964ff'];
    const send = (method: string, p: string, body: object = {}) => {
      const res = { end: vi.fn() };
      oneOperation({ method, path: p, body } as never, res as never, () => undefined);
      const held = [isUnderWay(id), isUnderWay(other)];
      res.end();
      expect([isUnderWay(id), isUnderWay(other)]).toEqual([false, false]);
      return held;
    };
    expect(send('POST', `/missions/complete/${id}/${other}`)).toEqual([true, true]);
    expect(send('POST', `/campaigns/%36${id.slice(1)}/ip/award`)).toEqual([true, false]);
    expect(send('POST', '/game/attack', { campaign_id: id.toUpperCase() })).toEqual([true, false]);
    for (const m of ['GET', 'HEAD', 'OPTIONS']) expect(send(m, `/chat/${id}/export-training-data`), m).toEqual([false, false]);
    expect(send('DELETE', `/netrunning/architectures/${id}/undo`)).toEqual([true, false]);
    expect(send('DELETE', `/netrunning/architectures/${id}/enemy-turn`)).toEqual([true, false]);
    for (const p of [`/game/encounter/${id}/undo`, `/game/encounter/${id}/enemy-turn`, `/game/encounter/${id}/enemy-turn/react`, `/netrunning/generate/${id}`, `/missions/generate/${id}/`, `/campaigns/${id}/npcs/generate`]) expect(send('POST', p), p).toEqual([false, false]);
    expect(send('GET', `/netrunning/architectures/${id}`)).toEqual([false, false]);
    expect(send('POST', '/x/%zz', { campaign_id: 3 })).toEqual([false, false]);
  });

  it('is waited for, whatever the client does', async () => {
    const s = await scene();
    ok(await s.hit());
    let go!: () => void;
    const held = new Promise<void>((r) => { go = r; });
    const real = netrunningService.withTurn.bind(netrunningService);
    const spy = vi.spyOn(netrunningService, 'withTurn').mockImplementationOnce(async (...a) => { await held; return real(...a); });
    const late = request(app).patch(`${s.url}/combatants/${(await s.who('Ganger')).id}`).send({ hp_current: 50 });
    void late.then(() => undefined, () => undefined);
    await vi.waitFor(() => { expect(spy).toHaveBeenCalled(); });
    late.abort();
    refused(await s.undo(), UNDO_ERRORS.BUSY);
    go();
    await vi.waitFor(async () => { ok(await s.undo()); });
    expect((await s.who('Ganger')).hp!.current).toBe(60);
  });

  it('is waited for in the chat too, also when the page was closed', async () => {
    const s = await scene();
    ok(await s.hit());
    let answer!: (v: { inputTokens: number; outputTokens: number }) => void;
    vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
    const stream = vi.spyOn(llmClient, 'completeStream').mockReturnValueOnce({ promise: new Promise((r) => { answer = r as typeof answer; }), abort: () => undefined } as never);
    const asked = post(`/api/chat/${s.id}/message`, { session_id: s.session, content: 'I shoot' });
    void asked.then(() => undefined, () => undefined);
    await vi.waitFor(() => { expect(stream).toHaveBeenCalled(); }, 10_000);
    asked.abort();
    await new Promise((r) => { setTimeout(r, 50); });
    refused(await s.undo(), UNDO_ERRORS.GM_WRITING);
    answer({ inputTokens: 0, outputTokens: 0 });
    await vi.waitFor(async () => { ok(await s.undo()); });
    expect(chatService.getHistory(s.id, s.session).every((m) => m.metadata?.undo)).toBe(true);
  }, 20_000);

  it('knows the messages of the Turn also after the newest session was deleted', async () => {
    const s = await scene();
    for (let i = 0; i < 3; i++) chatService.persistMessage(s.id, s.session, 'player', `old ${i}`);
    await s.next(); await s.turnOf('V');
    ok(await post(`/api/sessions/${s.session}/end`, {}));
    const session = ok(await post('/api/sessions/start', { campaign_id: s.id }), 201).body.id as string;
    await sessionManager.deleteSession(s.session);
    chatService.persistMessage(s.id, session, 'player', 'I shoot');
    ok(await s.undo({ session_id: session }));
    expect(chatService.getHistory(s.id, session).map((m) => m.metadata?.undo)).toEqual([true]);
  });
});

describe('the chat', () => {
  it('marks what was said, tells the GM once, and lets nobody read it as their last answer', async () => {
    const s = await scene();
    chatService.persistMessage(s.id, s.session, 'assistant', 'before', { retrieval: { query: '', chunks: [] }, tokens: { prompt: 0, completion: 0 }, latency_ms: 0 });
    await s.next(); await s.turnOf('V');
    chatService.persistMessage(s.id, s.session, 'player', 'I shoot');
    const said = chatService.persistMessage(s.id, s.session, 'assistant', 'You hit', { retrieval: { query: '', chunks: [] }, tokens: { prompt: 0, completion: 0 }, latency_ms: 0 });
    ok(await s.hit());
    const { message } = ok(await s.undo()).body;
    expect(message.content).toContain('The Turn of [EXAMPLE] V was taken back');
    expect(chatService.getHistory(s.id, s.session).map((m) => m.content)).toEqual(['before', message.content]);
    const shown = ok(await request(app).get(`/api/chat/${s.id}/messages?session_id=${s.session}`)).body.messages as { content: string; metadata?: { undone?: true; undo?: true; latency_ms?: number } }[];
    expect(shown.map((m) => [m.content, m.metadata?.undone ?? false])).toEqual([['before', false], ['I shoot', true], ['You hit', true], [message.content, false]]);
    expect(shown[2].metadata!.latency_ms).toBe(0);
    expect(chatService.editMessage(s.id, said.id, 'changed')).toBeNull();
    const rows: string[] = [];
    for await (const row of chatService.exportTrainingData(s.id)) rows.push(row);
    expect(rows).toEqual([]);

    // A second undo leaves the first notice alone
    ok(await s.hit());
    ok(await s.undo());
    expect(chatService.getHistory(s.id, s.session)).toHaveLength(3);
  });

  it('waits while the GM writes', async () => {
    const s = await scene();
    ok(await s.hit());
    const [done, twice] = [gmWrites(s.id), gmWrites(s.id)];
    refused(await s.undo(), UNDO_ERRORS.GM_WRITING);
    done(); done();
    refused(await s.undo(), UNDO_ERRORS.GM_WRITING);
    twice();
    ok(await s.undo());
  });
});

describe('undo of an enemy\'s Turn', () => {
  it('takes the attack, its line and its story back; it can begin anew with the same dice', async () => {
    const s = await scene('Ganger');
    const complete = vi.spyOn((enemyTurnService as unknown as { llm: { complete: () => Promise<{ text: string }> } }).llm, 'complete');
    const shoots = () => complete.mockResolvedValueOnce({ text: JSON.stringify({ act: 'attack', target: 'A', kind: 'ranged', weapon: SYN_WEAPON_PISTOL.name, distance: atDv(13), line: 'The ganger aims.' }) });
    const begin = async () => { shoots(); const v = await s.view(); return ok(await post(`${s.url}/enemy-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version, session_id: s.session })).body.encounter as EncounterView; };
    const react = async (v: EncounterView, reaction: string) => (ok(await post(`${s.url}/enemy-turn/react`, { id: v.enemy_turn!.id, shot: 1, reaction })).body.encounter as EncounterView).enemy_turn!.shots[0].result;

    const open = await begin();
    ok(await s.undo()); // also before the dice
    expect((await s.view()).enemy_turn).toBeNull();
    expect((await post(`${s.url}/enemy-turn/react`, { id: open.enemy_turn!.id, shot: 1, reaction: 'none' })).status).toBe(409);

    const dodged = await react(await begin(), 'dodge');
    ok(await s.undo());
    const stood = await react(await begin(), 'none');
    expect(stood.attack.d10Roll).toBe(dodged.attack.d10Roll);
    ok(await s.undo());
    expect((await s.who('V')).hp!.current).toBe(40);
    expect(chatService.getHistory(s.id, s.session).every((m) => m.metadata?.undo)).toBe(true);
    expect((await react(await begin(), 'dodge')).defense!.d10Roll).toBe(dodged.defense!.d10Roll);
  });

  it('is not answered by a model that was still thinking', async () => {
    const s = await scene('Ganger');
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 3 }));
    let answer!: (v: { text: string }) => void;
    vi.spyOn((enemyTurnService as unknown as { llm: { complete: () => Promise<{ text: string }> } }).llm, 'complete').mockReturnValueOnce(new Promise((r) => { answer = r; }));
    const v = await s.view();
    const asked = post(`${s.url}/enemy-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version, session_id: s.session }).then((r) => r);
    await vi.waitFor(() => { expect(answer).toBeDefined(); });
    ok(await s.undo());
    answer({ text: JSON.stringify({ act: 'other', line: 'Hm.' }) });
    refused(await asked, TURN_ERRORS.TURN_CHANGED);
    expect(chatService.getHistory(s.id, s.session)).toHaveLength(1);
  });
});

describe('Architecture files', () => {
  const floors = [{ level: '1', floor_type: 'file', dv: 8, ice: [] }] as never;
  it('come back as they were, a new one goes, a deleted one returns', async () => {
    const s = await scene();
    await netrunningService.saveArchitecture(s.id, 'old', floors, { player_notes: 'then' });
    await netrunningService.saveArchitecture(s.id, 'lost', floors);
    await s.next(); await s.turnOf('V');
    await netrunningService.updateArchitectureNotes(s.id, 'old', 'now');
    await netrunningService.updateArchitectureNotes(s.id, 'old', 'later');
    await netrunningService.deleteArchitecture(s.id, 'lost');
    await netrunningService.saveArchitecture(s.id, 'new', floors);
    ok(await s.undo());
    expect((await netrunningService.loadArchitectureFile(s.id, 'old'))!.player_notes).toBe('then');
    expect((await netrunningService.listArchitectures(s.id)).sort()).toEqual(['lost', 'old']);
  });
});

describe('all or nothing', () => {
  it('leaves everything as it was when the files cannot be written', async () => {
    const s = await scene();
    ok(await s.hit());
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 5 }));
    const [now, file] = [dump(s.character, s.id), readFileSync(s.worldFile, 'utf8')];
    vi.spyOn(raw(), 'transaction').mockImplementationOnce(() => { throw new Error('disk'); });
    const v = await s.view();
    await expect(new TurnUndoService(db, getDataDir()).undo(s.id, { activeId: v.active_combatant_id!, version: v.turn_version })).rejects.toThrow('disk');
    vi.restoreAllMocks();
    expect(dump(s.character, s.id)).toEqual(now);
    expect(readFileSync(s.worldFile, 'utf8')).toBe(file);
    ok(await s.undo());
  });

  it('is finished at the next start after a crash between the files and the database', async () => {
    const s = await scene();
    const [before, file] = [dump(s.character, s.id), readFileSync(s.worldFile, 'utf8')];
    ok(await s.hit());
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 5 }));
    raw().prepare('UPDATE turn_undo SET restoring = 1 WHERE campaign_id = ?').run(s.id);
    writeFileSync(s.worldFile, file); // the files are there already, the rows are not
    expect((await s.view()).undo).toBe(false);
    new TurnUndoService(db, getDataDir()).resume();
    expect(dump(s.character, s.id)).toEqual(before);
    expect(readFileSync(s.worldFile, 'utf8')).toBe(file);
    expect((await s.view()).undo).toBe(true);
  });

  it('drops a point another version wrote, and one that cannot be finished', async () => {
    const [s, t] = [await scene(), await scene()];
    raw().prepare('UPDATE turn_undo SET schema = 1 WHERE campaign_id = ?').run(s.id);
    raw().prepare("UPDATE turn_undo SET restoring = 1, rows = '{' WHERE campaign_id = ?").run(t.id);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    new TurnUndoService(db, getDataDir()).resume();
    expect(log).toHaveBeenCalledTimes(1);
    expect([(await s.view()).undo, (await t.view()).undo]).toEqual([false, false]);
  });

  it('puts the files before a failing one back', () => {
    const dir = path.join(getDataDir(), 'swap');
    const [a, b] = [path.join(dir, 'a.json'), path.join(dir, 'b.json')];
    json.swapFiles([{ path: a, content: '1' }]);
    json.swapFiles([{ path: path.join(b, 'inside.json'), content: 'x' }]); // b is a directory: no file can take its place
    expect(() => json.swapFiles([{ path: a, content: '2' }, { path: b, content: '3' }])).toThrow();
    expect(readFileSync(a, 'utf8')).toBe('1');
    expect(() => json.swapFiles([{ path: path.join(getDataDir(), '..', 'x.json'), content: '' }])).toThrow('traversal');
  });

  it('puts the old files back without writing, and leaves no copies', () => {
    const dir = path.join(getDataDir(), 'swap-back');
    const [a, b, c] = [path.join(dir, 'a.json'), path.join(dir, 'b.json'), path.join(dir, 'c.json')];
    json.swapFiles([{ path: a, content: '1' }, { path: b, content: '1' }]).done();
    const swap = json.swapFiles([{ path: a, content: '2' }, { path: b, content: null }, { path: c, content: '2' }]);
    expect([readFileSync(a, 'utf8'), existsSync(b), readFileSync(c, 'utf8')]).toEqual(['2', false, '2']);
    swap.putBack();
    expect([readFileSync(a, 'utf8'), readFileSync(b, 'utf8'), existsSync(c)]).toEqual(['1', '1', false]);
    expect(readdirSync(dir).sort()).toEqual(['a.json', 'b.json']);
  });
});

describe('streams of dice', () => {
  const id = '6f9619ff-8b86-4d01-b42d-00c04fc964ff';
  it('gives the Actions one, every other route its own, and a request without a campaign none', () => {
    const of = (area: string, p: string, body: object = {}) => streamOf(area, p, body)?.stream;
    for (const p of ['/attack', '/area-attack', '/grab', '/special-move']) expect(of('game', p, { campaign_id: id, attacker_id: id, combatant_id: 'x' }), p).toBe(`action/${id}`);
    expect(of('game', '/stabilize', { campaign_id: id, combatant_id: id, actor_tech: 5 })).toBe(`action/${id}`);
    expect(of('game', '/stabilize', { campaign_id: id, combatant_id: id })).toBe(`action/${id}`); // #534: a stored TECH is not sent along
    expect(of('game', '/stabilize', { campaign_id: id })).toBe('action/player');
    for (const p of ['/grapple', '/defense-attack']) expect(of('game', p, { campaign_id: id, combatant_id: id.toUpperCase() }), p).toBe(`action/${id}`);
    for (const p of [`/encounter/${id}/enemy-turn`, `/encounter/${id}/enemy-turn/react`]) expect(of('game', p), p).toBe('action/active');
    for (const at of [id, `%36${id.slice(1)}`]) expect(streamOf('netrunning', `/ice-action/${at}`, {})).toEqual({ owner: id, stream: 'action/player' });
    expect(of('game', `/encounter/${id}/blast`)).toBe('game/encounter/blast');
    expect(of('game', '/stabilize', { campaign_id: id, treater_id: id })).toBe('game/stabilize');
    for (const p of ['/roll', '/death-save']) expect(of('game', p, { campaign_id: id })).toBe(`game${p}`);
    expect(of('netrunning', `/defense/${id}`)).toBe('netrunning/defense');
    expect(of('game', '/roll')).toBeUndefined();
    expect(of('game', '/roll', { campaign_id: { a: 1 } })).toBeUndefined();
    expect(aside('x', () => 3)).toBe(3);
  });
});
