// #640: Corporate police come some Rounds after a fight began at a place rated Corporate (Core Rulebook PDF p.418). Real app, SQLite and world-state file; every row is invented.
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app, campaignManager, combatService, db, encounterService, enemyTurnService, gameDataService, llmClient, netrunningService, ragSearch, turnUndoService } from '../server.js';
import { NOBODY_READY } from '../../shared/combat/corpPolice.js';
import { ConflictError } from '../../shared/errors.js';
import { setDiceSource } from '../../shared/dice/index.js';
import { SYN_ENCOUNTERS, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import type { EncounterRow } from '../../shared/types/gamedata.js';
import type { CombatantView, EncounterView } from '../../shared/types/combat.js';
import type { WorldState } from '../../shared/types/session.js';
import { freshDive } from '../services/netrunning/__fixtures__/dive.js';
import { getDataDir } from '../utils/dataDir.js';
import { diceStream } from '../utils/turnDice.js';

const EXPANSIONS = path.join(getDataDir(), 'expansions');
const guards = (more: Partial<EncounterRow> = {}): EncounterRow => ({
  name: 'Daytime 20-30: Corporate Guards', table: 'daytime', from: 20, to: 30, title: 'Corporate Guards', text: '[EXAMPLE] Two guards with whistles.', groups: [{ block: 'Dock Rowdys', size: { count: 2 } }], ...more,
});
const catalog = (...rows: EncounterRow[]) => { mkdirSync(EXPANSIONS, { recursive: true }); writeSyntheticCore(EXPANSIONS, { encounters: [...SYN_ENCOUNTERS.filter((r) => r.table !== 'daytime'), ...rows] }); gameDataService.reloadGameData(); };
/** The police die, the Initiative dice of their guards (one and the next in turn, so that a tie ends), and every other die: each by its stream. */
let [police, fast, dice, streams]: [number, number, number, string[]] = [2, 5, 0, []];
let steady = true; // false: real dice, for so many people that ties would never end
beforeEach(() => {
  [police, fast, dice, streams] = [2, 5, 0, []];
  steady = true;
  catalog(guards());
  setDiceSource((min, max, fresh) => {
    const stream = diceStream()?.stream ?? '';
    streams.push(stream);
    if (stream.endsWith('/corp-police/roll')) return police;
    if (stream.endsWith('/corp-police/arrive')) return fast + (dice++ % 2);
    return steady && max === 10 && min === 1 ? 5 : fresh();
  });
});
afterEach(() => { vi.restoreAllMocks(); setDiceSource(turnUndoService.roll); });

const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: any }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };

async function scene({ rating = 'Corporate', fight = true }: { rating?: string | null; fight?: boolean } = {}) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Plaza', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 8, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, death_save: 6, critical_injuries: [], skills: [],
  } as never);
  if (rating !== null) ok(await post('/api/game/place', { campaign_id: id, name: '[EXAMPLE] Plaza', here: true, ...(rating ? { threat_rating: rating } : {}) }));
  const url = `/api/game/encounter/${id}`;
  const answers: unknown[] = [];
  const kept = <T extends { body: unknown }>(res: T): T => { answers.push(res.body); return res; };
  const start = async () => kept(ok(await post('/api/game/encounter', { campaign_id: id }), 201));
  const view = async (): Promise<EncounterView> => kept(ok(await request(app).get(url))).body.encounter;
  const add = async (name: string, ref: number) => ok(await post(`${url}/combatants`, { name: `[EXAMPLE] ${name}`, stats: { REF: ref, DEX: 6, BODY: 6 }, skills: {}, hp_max: 30, armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } } }), 201).body.combatant.id as string;
  const initiative = async () => kept(ok(await post(`${url}/initiative`)));
  const next = async () => { const v = await view(); return kept(ok(await post(`${url}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }))).body.encounter as EncounterView; };
  /** Ends Turns until this Round is on. */
  const round = async (n: number) => { let v = await view(); while (v.round! < n) v = await next(); return v; };
  if (fight) { await start(); await add('Thug', 3); }
  const file = path.join(getDataDir(), 'campaigns', id, 'world-state.json');
  const world = () => JSON.parse(readFileSync(file, 'utf8')) as WorldState;
  return {
    id, url, answers, start, view, add, initiative, next, round, world,
    sheet: (more: object) => { const w = world(); writeFileSync(file, JSON.stringify({ ...w, character: { ...w.character!, ...more } })); },
    stored: () => encounterService.corpPolice(id),
  };
}
const cops = (v: EncounterView | null): CombatantView[] => (v?.combatants ?? []).filter((c) => c.name.startsWith('Corporate Guards'));

describe('the timer', () => {
  it('starts with a fight in a Corporate Zone, with a die of its own, and nobody but the server knows', async () => {
    const s = await scene();
    expect(s.stored()).toEqual({ round: 3 });
    expect(streams.filter((x) => x.includes('corp-police'))).toHaveLength(1);
    await s.initiative();
    await s.view();
    s.answers.push(ok(await request(app).get(`/api/game/combat-status/${s.id}`)).body);
    s.answers.push(ok(await post('/api/game/encounter', { campaign_id: s.id })).body);
    expect(JSON.stringify(s.answers)).not.toMatch(/police/i);
    expect(s.stored()).toEqual({ round: 3 }); // the second request began nothing
  });
  it.each(['Executive', 'Moderate', 'Combat', 'Outskirts', '', null])('does not start with the rating %j', async (rating) => {
    const s = await scene({ rating });
    expect([s.stored(), streams.filter((x) => x.includes('corp-police'))]).toEqual([null, []]);
  });
  it('goes by where the fight broke out, not by where they are later', async () => {
    const s = await scene({ rating: 'Combat' });
    ok(await post('/api/game/place', { campaign_id: s.id, name: '[EXAMPLE] Tower', threat_rating: 'Corporate', here: true }));
    expect(s.stored()).toBeNull();
    const t = await scene();
    ok(await post('/api/game/place', { campaign_id: t.id, name: '[EXAMPLE] Alley', threat_rating: 'Combat', here: true }));
    expect(t.stored()).toEqual({ round: 3 });
  });
  it('starts with a street encounter that becomes a fight, too', async () => {
    const s = await scene({ fight: false });
    catalog({ ...guards(), from: 1, to: 100, name: 'Daytime 1-100: [EXAMPLE] Kite', title: '[EXAMPLE] Kite' });
    const { encounter } = ok(await post(`/api/encounters/roll/${s.id}`)).body;
    ok(await post(`/api/encounters/fight/${s.id}`, { id: encounter.id }));
    expect(s.stored()).toEqual({ round: 3 });
  });
  it('starts with a hazard that begins a fight, too', async () => {
    const s = await scene({ fight: false });
    ok(await post('/api/game/hazard', { campaign_id: s.id, name: '[EXAMPLE] V', hazard: 'fire', level: 'mild' }));
    expect(s.stored()).toEqual({ round: 3 });
  });
  it('ends with the fight', async () => {
    const s = await scene();
    ok(await post(`${s.url}/end`));
    expect(s.stored()).toBeNull();
    ok(await post('/api/game/place', { campaign_id: s.id, name: '[EXAMPLE] Alley', threat_rating: 'Combat', here: true }));
    await s.start(); await s.add('Thug', 3); await s.initiative();
    expect(cops(await s.round(5))).toEqual([]);
  });
});

describe('the arrival', () => {
  it('is at the beginning of the Round after so many, not before and not twice, with Initiative', async () => {
    const s = await scene();
    await s.initiative();
    expect(cops(await s.round(2))).toEqual([]);
    const v = await s.round(3);
    expect(cops(v).map((c) => [c.name, c.initiative !== null])).toEqual([['Corporate Guards', true], ['Corporate Guards 2', true]]);
    expect(v.corp_police).toEqual({ since: 3, left: [] });
    expect(encounterService.npcGroups(s.id)[0].name).toBe('Corporate Guards');
    expect(cops(await s.round(5))).toHaveLength(2);
  });
  it('is by the table of the hour', async () => {
    catalog(guards(), guards({ name: 'Evening 20-30: Corporate Guards', table: 'evening', groups: [{ block: 'Rust Captain', size: { count: 1 } }] }));
    const s = await scene();
    db.getDatabase().prepare('UPDATE campaigns SET game_time = ? WHERE id = ?').run('2045-01-02T19', s.id);
    await s.initiative();
    expect(cops(await s.round(3))).toHaveLength(1);
  });
  it.each<[string, EncounterRow[], string]>([
    ['without the entry', [], NOBODY_READY], ['with an entry that has nobody', [guards({ groups: undefined })], NOBODY_READY],
    ['with somebody the catalog does not have', [guards({ groups: [{ block: 'Nobody Known', size: { count: 2 } }] })], 'Nobody Known (not in the catalog): 2'],
    ['with more people than there is ever room for', [guards({ groups: [{ block: 'Dock Rowdys', size: { count: 30 } }] })], 'Corporate Guards (Dock Rowdy): 30'],
  ])('%s says whom to add, invents nobody and stops no Turn', async (_what, rows, line) => {
    catalog(...rows);
    const s = await scene();
    await s.initiative();
    const v = await s.round(3);
    expect([cops(v), v.corp_police]).toEqual([[], { since: 3, left: [line] }]);
    expect((await s.next()).round).toBe(3);
  });
  it('names them when building them is refused for another reason', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const add = vi.spyOn(combatService, 'addGroups').mockImplementation(() => { throw new ConflictError('[EXAMPLE] no'); });
    const s = await scene();
    await s.initiative();
    const v = await s.round(3);
    expect([cops(v), v.corp_police!.left]).toEqual([[], ['Corporate Guards (Dock Rowdy): 2']]);
    await s.round(4);
    expect([add.mock.calls.length, warn.mock.calls.filter(([m]) => String(m).includes('police')).length]).toEqual([1, 1]);
  });
  it('a real fault is not swallowed', async () => {
    const s = await scene();
    await s.initiative();
    await s.round(2);
    await s.next();
    vi.spyOn(combatService, 'addGroups').mockImplementation(() => { throw new Error('[EXAMPLE] disk'); });
    const v = await s.view();
    expect((await post(`${s.url}/next-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version })).status).toBe(500);
    expect([(await s.view()).round, s.stored()]).toEqual([2, { round: 3 }]);
  });
  it('waits for room in a full tracker', async () => {
    steady = false;
    const s = await scene();
    const last: string[] = [];
    for (let i = 0; i < 28; i++) last.push(await s.add(`Extra ${i}`, 1));
    await s.initiative();
    for (const id of last.slice(2)) ok(await request(app).patch(`${s.url}/combatants/${id}`).send({ defeated: true }));
    expect((await s.round(3)).corp_police).toBeUndefined();
    ok(await request(app).delete(`${s.url}/combatants/${last[27]}`), 204); // room for one, not for two
    expect((await s.view()).corp_police).toBeUndefined();
    ok(await request(app).delete(`${s.url}/combatants/${last[26]}`), 204);
    const w = await s.view();
    expect(cops(w)).toHaveLength(2);
    // An undo of this Turn brings back who made way, and the police wait again
    ok(await post(`${s.url}/undo`, { expected_active_id: w.active_combatant_id, expected_version: w.turn_version }));
    expect([cops(await s.view()), s.stored()]).toEqual([[], { round: 3 }]);
    // Nobody left to have a Turn: the first of them gets it
    for (const c of (await s.view()).combatants) if (!c.defeated) ok(await request(app).patch(`${s.url}/combatants/${c.id}`).send({ defeated: true }));
    expect((await s.view()).active_combatant_id).toBeNull();
    for (const id of last.slice(26)) ok(await request(app).delete(`${s.url}/combatants/${id}`), 204);
    const now = await s.view();
    expect(cops(now).map((c) => c.id)).toContain(now.active_combatant_id);
  }, 30_000);
});

describe('whose Turn it is then', () => {
  const out = (s: Awaited<ReturnType<typeof scene>>, id: string) => post(`${s.url}/combatants/${id}/condition`, { unconscious: true });
  it('is a guard’s in the same Round, when only somebody Unconscious is before them', async () => {
    const s = await scene();
    await s.initiative(); // V 13, the Thug 8
    fast = 6; // REF 4 to 6 of the block: between the two
    await s.round(2);
    let v = await s.view();
    const you = v.combatants.find((c) => c.kind === 'player')!.id;
    ok(await out(s, you));
    while ((v = await s.view()).round! < 3) await s.next();
    const guard = cops(v)[0];
    expect(guard.initiative!).toBeGreaterThan(8);
    expect(guard.initiative!).toBeLessThan(13);
    expect([v.round, cops(v).map((c) => c.id)]).toEqual([3, expect.arrayContaining([v.active_combatant_id])]);
  });
  it('they are there when a Round begins with somebody passed over', async () => {
    police = 1;
    const s = await scene();
    await s.initiative();
    const thug = (await s.view()).combatants.find((c) => c.kind === 'npc')!.id;
    ok(await out(s, thug));
    const v = await s.next();
    expect([v.round, cops(v).length]).toEqual([2, 2]);
  });
  it('is a guard’s when everybody else is Unconscious', async () => {
    police = 1;
    const s = await scene();
    await s.initiative();
    const v = await s.view();
    const [you, thug] = [v.combatants.find((c) => c.kind === 'player')!.id, v.combatants.find((c) => c.kind === 'npc')!.id];
    for (const id of [you, thug]) ok(await out(s, id));
    for (let i = 0; i < 3 && (await s.view()).round! < 2; i++) await s.next();
    const now = await s.view();
    expect(cops(now).map((c) => c.id)).toContain(now.active_combatant_id);
  });
});

describe('in a run', () => {
  it('they come to the fight, and the run goes on', async () => {
    const s = await scene({ fight: false });
    s.sheet({ role: 'Netrunner', role_ability: { name: 'Interface', rank: 4 }, role_ability_rank: 4 });
    db.getDatabase().prepare('DELETE FROM characters WHERE campaign_id = ?').run(s.id); // a campaign without a character row: the kit is not checked
    await s.start(); await s.add('Thug', 3); await s.initiative();
    await freshDive(netrunningService, getDataDir(), s.id);
    const v = await s.round(3);
    expect([cops(v).length, v.corp_police, s.world().netrun_state?.active]).toEqual([2, { since: 3, left: [] }, true]);
  });
});

describe('undo and snapshots', () => {
  it('an undo of the Turn they came with keeps them', async () => {
    const s = await scene();
    await s.initiative();
    const v = await s.round(3);
    ok(await post(`${s.url}/combatants/${v.active_combatant_id}/moved`, { distance: 3 }));
    const w = await s.view();
    const back = ok(await post(`${s.url}/undo`, { expected_active_id: w.active_combatant_id, expected_version: w.turn_version })).body.encounter as EncounterView;
    expect(cops(back).map((c) => [c.id, c.initiative])).toEqual(cops(v).map((c) => [c.id, c.initiative]));
    expect(back.corp_police).toEqual({ since: 3, left: [] });
  });
  it('a snapshot from before brings the timer back with the same number', async () => {
    const s = await scene();
    await s.initiative();
    const saved = ok(await post('/api/sessions/snapshots', { campaign_id: s.id, name: '[EXAMPLE]' }), 201);
    expect(JSON.stringify(saved.body)).not.toMatch(/police/i);
    expect(cops(await s.round(3))).toHaveLength(2);
    ok(await post(`/api/sessions/snapshots/${s.id}/${saved.body.id}/restore`));
    expect([s.stored(), cops(await s.view())]).toEqual([{ round: 3 }, []]);
    expect(cops(await s.round(3))).toHaveLength(2);
  });
});

describe('what the models are told', () => {
  it('the GM: on their way, never when; then that they are here', async () => {
    const s = await scene();
    const session = ok(await post('/api/sessions/start', { campaign_id: s.id }), 201).body.id as string;
    const prompts: string[] = [];
    vi.spyOn(llmClient, 'completeStream').mockImplementation((sys, _user, onChunk) => {
      prompts.push(sys);
      return { promise: Promise.resolve().then(() => { onChunk('[EXAMPLE] answer'); return { inputTokens: 1, outputTokens: 1 }; }), abort: vi.fn() };
    });
    vi.spyOn(llmClient, 'complete').mockResolvedValue({ text: '[EXAMPLE] title' } as never);
    vi.spyOn(ragSearch, 'getGMContext').mockResolvedValue('');
    const told = async () => { ok(await post(`/api/chat/${s.id}/message`, { session_id: session, content: 'I look around.' })); return /"corporate_police":("[^"]*"|\{.*?\})/.exec(prompts.at(-1)!)?.[1]; };
    await s.initiative();
    const before = await told();
    expect(before).toContain('on their way');
    expect(before).not.toMatch(/\d/);
    await s.round(3);
    expect(JSON.parse((await told())!)).toEqual({ here_since_round: 3, they_want: expect.stringContaining('weapon') as unknown });
    const t = await scene({ rating: 'Combat' });
    ok(await post(`/api/chat/${t.id}/message`, { session_id: ok(await post('/api/sessions/start', { campaign_id: t.id }), 201).body.id, content: 'I look around.' }));
    expect(prompts.at(-1)).not.toContain('corporate_police');
  });
  it('the model that plays a guard: what they are here for; nobody else’s', async () => {
    const asked: string[] = [];
    vi.spyOn((enemyTurnService as unknown as { llm: { complete: (a: string, b: string) => Promise<{ text: string }> } }).llm, 'complete').mockImplementation(async (_system, user) => { asked.push(user); return { text: 'no' }; });
    const s = await scene();
    await s.initiative();
    const ask = async () => { const v = await s.view(); await post(`${s.url}/enemy-turn`, { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }); };
    await s.next();
    await ask();
    expect(asked.at(-1)).not.toContain('Corporate police');
    await s.round(3);
    for (let v = await s.view(); !cops(v).some((c) => c.id === v.active_combatant_id);) v = await s.next();
    await ask();
    expect(asked).toHaveLength(2);
    expect(asked.at(-1)).toContain('Corporate police');
  });
});
