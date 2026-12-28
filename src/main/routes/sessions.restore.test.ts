// #812: a restored snapshot brings the whole campaign back. Real app and SQLite, invented [EXAMPLE] data.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { app, campaignManager, characterManager, db, combatService, encounterService, enemyTurnService, gameDataService, inventoryService, netrunningService, sessionManager } from '../server.js';
import { afterRestore } from '../services/campaign/afterRestore.js';
import { makeOlder } from '../services/campaign/__fixtures__/olderSnapshot.js';
import { gmWrites } from '../services/combat/TurnUndoService.js';
import { SessionManager } from '../services/campaign/SessionManager.js';
import { getDataDir } from '../utils/dataDir.js';
import { underWay } from '../utils/turnDice.js';
import { SYNTHETIC_CORE, SYN_WEAPON_PISTOL, atDv, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { TURN_ERRORS } from '../../shared/combat/combatants.js';
import { SNAPSHOT_ERRORS } from '../../shared/rules/snapshot.js';
import type { EncounterView } from '../../shared/types/combat.js';
import type { SnapshotEnvelope } from '../../shared/types/session.js';

beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), { weapons: SYNTHETIC_CORE.weapons } as never);
  gameDataService.reloadGameData();
});
afterEach(() => { vi.restoreAllMocks(); });

const raw = () => db.getDatabase();
const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const refused = (res: { status: number; body: unknown }, text: string, status = 409) => { expect(res.status, JSON.stringify(res.body)).toBe(status); expect(JSON.stringify(res.body)).toContain(text); };
const floors = [{ level: '1', floor_type: 'file', dv: 8, ice: [] }] as never;
const V = {
  name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 8, TECH: 5, COOL: 5, WILL: 5, LUCK: 8, MOVE: 5, BODY: 8, EMP: 5 },
  hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, death_save: 8, critical_injuries: [], skills: [{ name: 'Brawling', level: 6, stat: 'DEX' }],
};

async function scene() {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Whole', tone: 'gritty' }), 201).body.id as string;
  const dir = path.join(getDataDir(), 'campaigns', id);
  const url = `/api/game/encounter/${id}`;
  const view = async (): Promise<EncounterView | null> => ok(await request(app).get(url)).body.encounter;
  const save = async (name = 'x') => ok(await post('/api/sessions/snapshots', { campaign_id: id, name }), 201).body as { id: string; data_path: string };
  const restore = (snap: { id: string }) => post(`/api/sessions/snapshots/${id}/${snap.id}/restore`);
  const edit = (snap: { data_path: string }, change: (e: SnapshotEnvelope) => void) => {
    const file = path.join(getDataDir(), snap.data_path);
    const envelope = JSON.parse(readFileSync(file, 'utf8')) as SnapshotEnvelope;
    change(envelope);
    writeFileSync(file, JSON.stringify(envelope));
  };
  const rows = (sql: string) => raw().prepare(sql).all({ id });
  const file = (name: string) => { const f = path.join(dir, name); return existsSync(f) ? readFileSync(f, 'utf8') : null; };
  /** Everything of the campaign, but the version of a Turn, which is always a new one. */
  const all = () => ({
    campaign: rows(`SELECT character_name, session_count, COALESCE(game_time, '2045-01-01T08') AS game_time, facedown, restoring FROM campaigns WHERE id = @id`),
    // The HP that are left are the world state's in play; a restore writes them into the row, too
    character: rows("SELECT id, name, role, json_remove(data, '$.hp.current') AS data FROM characters WHERE campaign_id = @id"),
    money: rows('SELECT COALESCE(m.balance, 0) AS balance FROM characters c LEFT JOIN character_money m ON c.id = m.character_id WHERE c.campaign_id = @id'),
    sessions: rows('SELECT * FROM sessions WHERE campaign_id = @id ORDER BY rowid'),
    messages: rows('SELECT * FROM messages WHERE campaign_id = @id ORDER BY rowid'),
    fights: rows('SELECT * FROM encounters WHERE campaign_id = @id ORDER BY rowid').map((r) => ({ ...(r as object), turn_version: 0 })),
    fighters: rows('SELECT c.* FROM encounter_combatants c JOIN encounters e ON e.id = c.encounter_id WHERE e.campaign_id = @id ORDER BY c.rowid'),
    people: ['npcs', 'npc_relations', 'npc_interactions', 'campaign_intel'].map((t) => rows(`SELECT * FROM ${t} WHERE campaign_id = @id ORDER BY id`)),
    gear: ['character_inventory', 'character_transactions', 'character_wishlist'].map((t) => rows(`SELECT t.* FROM ${t} t JOIN characters c ON c.id = t.character_id WHERE c.campaign_id = @id ORDER BY t.id`)),
    world: file('world-state.json'), journal: file('journal.json'),
    nets: ['old', 'lost', 'new'].map((n) => file(`net-architectures/${n}.json`)),
  });
  return { id, dir, url, view, save, restore, edit, file, all };
}
type Scene = Awaited<ReturnType<typeof scene>>;

const session = async (s: Scene) => ok(await post('/api/sessions/start', { campaign_id: s.id }), 201).body.id as string;
const say = (s: Scene, sessionId: string, text: string) => raw().prepare("INSERT INTO messages (id, session_id, campaign_id, role, content, created_at) VALUES (?, ?, ?, 'player', ?, 'now')").run(randomUUID(), sessionId, s.id, text);
/** Two people who know each other, one of them met and sold a rumour to; something bought and something wished for. */
function world(s: Scene) {
  const [boss, friend, own] = [randomUUID(), randomUUID(), campaignManager.getCampaignCharacterId(s.id)!];
  const add = (table: string, row: Record<string, unknown>) => {
    const keys = Object.keys(row);
    raw().prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(Object.values(row));
  };
  for (const [id, name] of [[boss, '[EXAMPLE] Boss'], [friend, '[EXAMPLE] Friend']]) add('npcs', { id, campaign_id: s.id, name, relationship: 'neutral', first_met: 'then', created_at: 'then', updated_at: 'then' });
  add('npc_relations', { id: randomUUID(), campaign_id: s.id, source_npc_id: boss, target_npc_id: friend, relation_type: 'ally', created_at: 'then' });
  add('npc_interactions', { id: randomUUID(), campaign_id: s.id, npc_id: boss, session_id: s.first, summary: '[EXAMPLE]', created_at: 'then' });
  add('campaign_intel', { id: randomUUID(), campaign_id: s.id, description: '[EXAMPLE]', attributed_npc_id: friend, acquired_at: 'then', created_at: 'then' });
  inventoryService.adjustBalance(own, 500, 'found');
  inventoryService.checkout(own, [{ itemKey: `weapons:${SYN_WEAPON_PISTOL.name.toLowerCase()}`, quantity: 1 }], 'street');
  add('character_wishlist', { id: randomUUID(), character_id: own, item_key: 'gear:x', item_name: '[EXAMPLE]', item_data: '{}', added_at: 'then' });
  return { boss, own };
}
async function fight(s: Scene, name = 'Ganger') {
  ok(await post('/api/game/encounter', { campaign_id: s.id }), 201);
  ok(await post(`${s.url}/combatants`, { name: `[EXAMPLE] ${name}`, stats: { REF: 6, DEX: 6, BODY: 6 }, skills: { Handgun: 4, Brawling: 4 }, hp_max: 60 }), 201);
  ok(await post(`${s.url}/initiative`));
  return (await s.view())!;
}
async function played() {
  const s = await scene();
  await campaignManager.assignCharacter(s.id, V as never);
  const first = await session(s);
  say(s, first, '[EXAMPLE] one');
  await netrunningService.saveArchitecture(s.id, 'old', floors, { player_notes: 'then' });
  await netrunningService.saveArchitecture(s.id, 'lost', floors);
  ok(await request(app).patch(`/api/netrunning/${s.id}/journal/Notes`).send({ content: 'then' }));
  return { ...s, first };
}

describe('everything goes back', () => {
  it('a fight that began after the snapshot is gone; one that ended runs again, with the same people; what was written since is gone', async () => {
    const s = await played();
    const { boss, own } = world(s);
    const quiet = await s.save('quiet');
    const calm = s.all();
    await fight(s);
    raw().prepare("UPDATE encounter_combatants SET npc_id = ? WHERE kind = 'npc' AND encounter_id = (SELECT id FROM encounters WHERE campaign_id = ?)").run(boss, s.id);
    const begun = (await s.view())!;
    const mid = await s.save('mid');
    const then = s.all();

    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 5 }));
    ok(await post(`${s.url}/combatants/${begun.combatants.find((c) => c.kind === 'npc')!.id}/damage`, { amount: 7 }));
    ok(await post(`${s.url}/end`));
    await fight(s, 'Somebody Else');
    ok(await post(`/api/sessions/${s.first}/end`, { summary: '', end_reason: 'new_chat' }));
    say(s, await session(s), '[EXAMPLE] two');
    await netrunningService.updateArchitectureNotes(s.id, 'old', 'now');
    await netrunningService.deleteArchitecture(s.id, 'lost');
    await netrunningService.saveArchitecture(s.id, 'new', floors);
    ok(await request(app).patch(`/api/netrunning/${s.id}/journal/Notes`).send({ content: 'now' }));
    ok(await request(app).patch(`/api/netrunning/${s.id}/journal/More`).send({ content: 'now' }));
    raw().prepare('DELETE FROM npcs WHERE campaign_id = ?').run(s.id);
    inventoryService.adjustBalance(own, 5, 'found');
    raw().prepare('DELETE FROM character_inventory WHERE character_id = ?').run(own);
    const now = s.all();
    const late = await s.save('late');

    ok(await s.restore(mid));
    expect(s.all()).toEqual(then);
    const view = (await s.view())!;
    expect(view.combatants.map((c) => c.id)).toEqual(begun.combatants.map((c) => c.id));
    // Somebody who still has the old Turn on screen cannot end this one
    expect(view.turn_version).toBeGreaterThan(begun.turn_version);
    refused(await post(`${s.url}/next-turn`, { expected_active_id: begun.active_combatant_id, expected_version: begun.turn_version }), TURN_ERRORS.TURN_CHANGED);
    ok(await post(`${s.url}/next-turn`, { expected_active_id: view.active_combatant_id, expected_version: view.turn_version }));
    ok(await post(`${s.url}/combatants/${view.combatants.find((c) => c.kind === 'npc')!.id}/damage`, { amount: 7 }));

    // An older one, then a newer one: exactly the newer
    ok(await s.restore(quiet));
    expect([s.all(), await s.view()]).toEqual([calm, null]);
    ok(await s.restore(late));
    expect(s.all()).toEqual(now);
    ok(await s.restore(late));
    expect(s.all()).toEqual(now);
  });

  it('the character of that time is played again, whoever is now; and nobody, if nobody was', async () => {
    const s = await played();
    const own = campaignManager.getCampaignCharacterId(s.id)!;
    raw().prepare('INSERT INTO character_money (character_id, balance, updated_at) VALUES (?, 77, ?) ON CONFLICT(character_id) DO UPDATE SET balance = 77').run(own, 'now');
    ok(await request(app).patch(`/api/characters/${own}/sheet`).send({ housing: '[EXAMPLE] Box' }));
    const then = s.all();
    const snap = await s.save();
    // A field that came later goes, too
    ok(await request(app).patch(`/api/characters/${own}/sheet`).send({ addictions: ['[EXAMPLE] Tea'] }));
    ok(await s.restore(snap));
    expect(s.all()).toEqual(then);
    await campaignManager.assignCharacter(s.id, { ...V, name: '[EXAMPLE] W' } as never);
    expect(campaignManager.getCampaignCharacterId(s.id)).not.toBe(own);
    ok(await s.restore(snap));
    expect(s.all()).toEqual(then);

    const t = await scene();
    const empty = await t.save();
    await campaignManager.assignCharacter(t.id, V as never);
    ok(await t.restore(empty));
    expect(campaignManager.getCampaignCharacterId(t.id)).toBeNull();
    expect(ok(await request(app).get(`/api/game/character/${t.id}`)).body.character).toBeNull();
  });

  it('files that are damaged or of an older shape come back to the letter', async () => {
    const s = await played();
    const nets = path.join(s.dir, 'net-architectures');
    writeFileSync(path.join(nets, 'old.json'), '{ "broken');
    writeFileSync(path.join(nets, 'lost.json'), '[{"level":"1"}]\n');
    mkdirSync(nets, { recursive: true });
    const then = s.all();
    const snap = await s.save();
    writeFileSync(path.join(nets, 'old.json'), '{}');
    writeFileSync(path.join(nets, 'lost.json'), '{}');
    ok(await s.restore(snap));
    expect(s.all()).toEqual(then);
  });

  it('the story of an attack that is open again changes nothing', async () => {
    const s = await played();
    await fight(s);
    for (let i = 0; i < 3; i++) {
      const v = (await s.view())!;
      if (v.combatants.find((c) => c.kind === 'npc')!.id === v.active_combatant_id) break;
      ok(await post(`${s.url}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
    }
    const complete = vi.spyOn((enemyTurnService as unknown as { llm: { complete: () => Promise<{ text: string }> } }).llm, 'complete');
    complete.mockResolvedValueOnce({ text: JSON.stringify({ act: 'attack', target: 'A', kind: 'ranged', weapon: SYN_WEAPON_PISTOL.name, distance: atDv(13), line: 'The ganger aims.' }) });
    const v = (await s.view())!;
    const turn = ok(await post(`${s.url}/enemy-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version, session_id: s.first })).body.encounter.enemy_turn as { id: string };
    const snap = await s.save();
    const then = s.all();
    ok(await post(`${s.url}/enemy-turn/react`, { id: turn.id, shot: 1, reaction: 'none' }));
    let tell!: (v: { text: string }) => void;
    complete.mockReturnValueOnce(new Promise((r) => { tell = r; }));
    const story = post(`${s.url}/enemy-turn/story`, { id: turn.id }).then((r) => r);
    await vi.waitFor(() => { expect(tell).toBeDefined(); });
    ok(await s.restore(snap));
    tell({ text: 'It hurt.' });
    await story;
    expect(s.all()).toEqual(then);
  });
});

describe('an older snapshot', () => {
  it('leaves alone what it does not know, and still restores the rest', async () => {
    const s = await played();
    const snap = await s.save();
    makeOlder(getDataDir(), snap.data_path);
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 5 }));
    const running = await fight(s);
    await netrunningService.updateArchitectureNotes(s.id, 'old', 'now');
    ok(await request(app).patch(`/api/netrunning/${s.id}/journal/Notes`).send({ content: 'now' }));
    const [nets, journal] = [s.all().nets, s.all().journal];
    ok(await s.restore(snap));
    expect((await s.view())!.id).toBe(running.id);
    expect([s.all().nets, s.all().journal]).toEqual([nets, journal]);
    expect((JSON.parse(s.file('world-state.json')!) as { character: { hp: { current: number } } }).character.hp.current).toBe(40);
    // `whole` in a file that says it is older is not read
    s.edit(snap, (e) => { e.whole = { character: null, character_name: null, session_count: 0, chat: { sessions: [], messages: [] }, fights: { encounters: [], combatants: [] }, files: { architectures: [], journal: null } }; });
    ok(await s.restore(snap));
    expect((await s.view())!.id).toBe(running.id);
  });
});

describe('a file somebody changed', () => {
  const invalid = 'Invalid snapshot envelope';
  it.each<[string, (e: SnapshotEnvelope) => void]>([
    ['a name that is a path', (e) => { e.whole!.files.architectures[0].name = '../../../evil'; }],
    ['a name with a line end', (e) => { e.whole!.files.architectures[0].name = 'old\n'; }],
    ['the same name twice', (e) => { e.whole!.files.architectures[1].name = e.whole!.files.architectures[0].name; }],
    ['no parts at all', (e) => { delete e.whole; }],
    ['a character that is no sheet', (e) => { e.whole!.character!.data = '[]'; }],
    ['a value that is no column', (e) => { (e.whole!.fights.encounters as unknown[]).push({ id: 'x', round: {} }); }],
  ])('%s is refused, and nothing changes', async (_, change) => {
    const s = await played();
    const snap = await s.save();
    s.edit(snap, change);
    await netrunningService.updateArchitectureNotes(s.id, 'old', 'now');
    const now = s.all();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    refused(await s.restore(snap), invalid, 400);
    expect(s.all()).toEqual(now);
    expect(existsSync(path.join(getDataDir(), 'evil.json'))).toBe(false);
  });

  it('cannot take another campaign\'s character, sessions or fights, or one of the Library', async () => {
    const [s, other] = [await played(), await played()];
    await fight(other);
    const theirs = other.all();
    const snap = await s.save();
    const whole = path.join(getDataDir(), snap.data_path);
    const good = readFileSync(whole, 'utf8');
    const library = await characterManager.create({ data: V } as never, { seedMoney: 'payload' });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const id of [campaignManager.getCampaignCharacterId(other.id)!, library.id]) {
      s.edit(snap, (e) => { e.whole!.character!.id = id; });
      refused(await s.restore(snap), SNAPSHOT_ERRORS.OTHER_CHARACTER, 400);
      writeFileSync(whole, good);
    }
    // An id that is taken elsewhere fails; a campaign id in a row says nothing
    s.edit(snap, (e) => { e.whole!.chat.sessions[0].id = other.first; });
    expect((await s.restore(snap)).status).toBeGreaterThanOrEqual(400);
    writeFileSync(whole, good);
    s.edit(snap, (e) => { for (const r of [...e.whole!.chat.sessions, ...e.whole!.chat.messages, e.whole!.character!]) r.campaign_id = other.id; });
    ok(await s.restore(snap));
    expect(other.all()).toEqual(theirs);
    expect(raw().prepare('SELECT COUNT(*) AS n FROM characters WHERE id = ?').get(library.id)).toEqual({ n: 1 });
    // Rows that belong to nothing in the file are left out; a column nobody knows is ignored
    s.edit(snap, (e) => {
      e.whole!.chat.messages[0].session_id = randomUUID();
      e.whole!.chat.sessions[0]['x) VALUES (1); --'] = 1;
    });
    ok(await s.restore(snap));
    expect(s.all().messages).toEqual([]);
  });
});

it('data that a restore would refuse is not saved', async () => {
  const s = await played();
  raw().prepare("UPDATE characters SET data = '[]' WHERE campaign_id = ?").run(s.id);
  refused(await post('/api/sessions/snapshots', { campaign_id: s.id, name: 'x' }), SNAPSHOT_ERRORS.INVALID, 400);
});

it('a character row whose world state does not know them yet comes back with paid months and I.P. history', async () => {
  const s = await played();
  raw().prepare("INSERT INTO ip_history (id, campaign_id, session_id, type, total_ip, created_at) VALUES (?, ?, ?, 'earn', 10, 'then')").run(randomUUID(), s.id, s.first);
  raw().prepare("UPDATE characters SET data = json_set(data, '$.living', json('{\"lifestyle\":{\"name\":\"[EXAMPLE]\",\"paid_through\":\"2045-02\"}}')) WHERE campaign_id = ?").run(s.id);
  const file = path.join(s.dir, 'world-state.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), character: null }));
  const then = [s.all().character, raw().prepare('SELECT * FROM ip_history WHERE campaign_id = ?').all(s.id)];
  const snap = await s.save();
  raw().prepare('DELETE FROM ip_history WHERE campaign_id = ?').run(s.id);
  ok(await s.restore(snap));
  expect([s.all().character, raw().prepare('SELECT * FROM ip_history WHERE campaign_id = ?').all(s.id)]).toEqual(then);
});

describe('nothing else goes on', () => {
  it('waits while the GM or anybody writes, for saving and restoring, and the Turn can still be undone', async () => {
    const s = await played();
    await fight(s);
    const snap = await s.save();
    const v = (await s.view())!;
    ok(await post(`${s.url}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }));
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 5 }));
    const now = s.all();
    const undo = (await s.view())!.undo;
    expect(undo).toBe(true);
    const save = () => post('/api/sessions/snapshots', { campaign_id: s.id, name: 'busy' });
    for (const [begin, text] of [[() => gmWrites(s.id), SNAPSHOT_ERRORS.GM_WRITING], [() => underWay(s.id), SNAPSHOT_ERRORS.BUSY], [() => underWay(s.first), SNAPSHOT_ERRORS.BUSY]] as const) {
      const done = begin();
      refused(await s.restore(snap), text);
      refused(await save(), text);
      done();
    }
    expect([s.all(), (await s.view())!.undo]).toEqual([now, true]);
    ok(await save(), 201);
    ok(await s.restore(snap));
    expect((await s.view())!.undo).toBe(false);
  });

  it('a campaign that would not fit into a file is not saved', async () => {
    const s = await played();
    for (let i = 0; i < 52; i++) raw().prepare("INSERT INTO messages (id, session_id, campaign_id, role, content, created_at) VALUES (?, ?, ?, 'player', ?, 'now')").run(randomUUID(), s.first, s.id, 'é'.repeat(512 * 1024));
    refused(await post('/api/sessions/snapshots', { campaign_id: s.id, name: 'big' }), SNAPSHOT_ERRORS.TOO_LARGE, 400);
    expect(raw().prepare('SELECT COUNT(*) AS n FROM snapshots WHERE campaign_id = ?').get(s.id)).toEqual({ n: 0 });
  });
});

describe('all or nothing', () => {
  it('a restore that a crash cut off after the files is finished at the next start, once', async () => {
    const s = await played();
    await fight(s);
    const snap = await s.save();
    const then = s.all();
    ok(await post(`${s.url}/end`));
    ok(await post('/api/game/damage', { campaign_id: s.id, amount: 5 }));
    await netrunningService.updateArchitectureNotes(s.id, 'old', 'now');
    // What such a crash leaves: the mark, some of the files, none of the rows
    raw().prepare('UPDATE campaigns SET restoring = ? WHERE id = ?').run(snap.id, s.id);
    writeFileSync(path.join(s.dir, 'world-state.json'), then.world!);
    const started = new SessionManager(db, campaignManager, getDataDir());
    expect(started.resumeRestores()).toEqual([s.id]);
    await afterRestore(s.id, { campaignManager, combatService, encounterService, inventoryService });
    expect(s.all()).toEqual(then);
    ok(await post(`${s.url}/end`));
    const now = s.all();
    expect(started.resumeRestores()).toEqual([]);
    expect(s.all()).toEqual(now);
  });

  it('a mark whose file is gone goes, and the app starts', async () => {
    const s = await played();
    const snap = await s.save();
    writeFileSync(path.join(getDataDir(), snap.data_path), '{');
    raw().prepare('UPDATE campaigns SET restoring = ? WHERE id = ?').run(snap.id, s.id);
    const now = { ...s.all(), campaign: [expect.objectContaining({ restoring: null })] };
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(sessionManager.resumeRestores()).toEqual([]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(s.all()).toEqual(now);
  });

  it('an error in the middle leaves files and rows as they were', async () => {
    const s = await played();
    await fight(s);
    const snap = await s.save();
    ok(await post(`${s.url}/end`));
    await netrunningService.updateArchitectureNotes(s.id, 'old', 'now');
    s.edit(snap, (e) => { e.whole!.fights.encounters.push({ ...e.whole!.fights.encounters[0] }); }); // the same id twice
    const now = s.all();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await s.restore(snap)).status).toBeGreaterThanOrEqual(400);
    expect(s.all()).toEqual(now);
    expect(encounterService.getActive(s.id)).toBeNull();
  });

  it('a commit that fails puts the files back, and the mark goes as soon as it can: no later start restores over new play', async () => {
    const s = await played();
    const snap = await s.save();
    await netrunningService.updateArchitectureNotes(s.id, 'old', 'now');
    const now = s.all();
    // Every write that clears the mark fails at its commit, as on a full disk
    raw().exec(`CREATE TABLE no_commit (id TEXT REFERENCES campaigns(id) DEFERRABLE INITIALLY DEFERRED);
      CREATE TRIGGER no_commit AFTER UPDATE OF restoring ON campaigns WHEN NEW.restoring IS NULL BEGIN INSERT INTO no_commit VALUES ('nobody'); END`);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const later: (() => void)[] = [];
    const timer = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => { if (ms === 5000) later.push(fn); return { unref: () => undefined }; }) as never);
    try {
      await expect(sessionManager.restoreSnapshot(snap.id, s.id)).rejects.toThrow('FOREIGN KEY');
    } finally {
      timer.mockRestore();
      raw().exec('DROP TRIGGER no_commit; DROP TABLE no_commit');
    }
    expect({ ...s.all(), campaign: now.campaign }).toEqual(now);
    expect(raw().prepare('SELECT restoring FROM campaigns WHERE id = ?').pluck().get(s.id)).toBe(snap.id);
    expect(later).toHaveLength(1);
    later[0]();
    expect(s.all()).toEqual(now);
    expect(sessionManager.resumeRestores()).toEqual([]);
  });

  it('a restore stands when the work after it fails: the player sees it', async () => {
    const s = await played();
    const snap = await s.save();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(combatService, 'settleShortedNow').mockRejectedValue(new Error('x'));
    ok(await s.restore(snap));
  });
});

it('two pages of the journal that are written at once are both kept', async () => {
  const s = await played();
  const write = (page: string) => request(app).patch(`/api/netrunning/${s.id}/journal/${page}`).send({ content: page });
  for (const r of await Promise.all([write('A'), write('B'), write('C')])) ok(r);
  ok(await request(app).delete(`/api/netrunning/${s.id}/journal/B`));
  expect(ok(await request(app).get(`/api/netrunning/${s.id}/journal`)).body.pages).toEqual({ Notes: 'then', A: 'A', C: 'C' });
});
