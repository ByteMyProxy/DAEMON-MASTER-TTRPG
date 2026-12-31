// #24: the Mission Board through its routes: what the player gets, what is refused and what the GM reads. Invented [EXAMPLE] data only.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, campaignManager, chatService, gameDataService, inventoryService, llmClient, missionService, ragSearch } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYN_ECONOMY, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { MISSION_ERRORS, MISSION_LIMITS } from '../../shared/rules/missions.js';
import { isValidUUID } from '../../shared/utils/uuid.js';
import type { Mission, MissionState } from '../../shared/types/mission.js';

beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), { economy: SYN_ECONOMY });
  gameDataService.reloadGameData();
});

let campaignId: string;
let asked: { system: string; user: string }[];
let reply: () => Promise<string>;
beforeEach(async () => {
  campaignId = (await campaignManager.create({ name: '[EXAMPLE] Board', tone: 'gritty' })).id;
  asked = [];
  reply = async () => JSON.stringify(ANSWER);
  vi.spyOn(ragSearch, 'getGMContext').mockResolvedValue('');
  vi.spyOn(llmClient, 'complete').mockImplementation(async (system, user) => { asked.push({ system, user }); return { text: await reply() } as never; });
});
afterEach(() => { vi.restoreAllMocks(); });

/** Everything the player must not get says HIDDEN. */
const ANSWER = {
  name: '[EXAMPLE] Night <Run>', fixer: '[EXAMPLE] Tam', id: 'mission-1', status: 'completed', pay: 99999,
  objectives: [{ id: 'obj-1', description: 'Get in' }, { id: 'obj-1', description: 'HIDDEN objective', revealed: false }, { description: 'Get out', revealed: true }],
  npcs: [{ name: 'Ada', role: 'Guard', known_info: ['Works nights'], hidden_info: ['HIDDEN one', 'HIDDEN two'] }],
  complications: [{ description: 'HIDDEN alarm', probability: 0.5, triggered: true }],
  rewards: [{ type: 'item', amount: 1, description: 'A key card' }, { type: 'money', amount: 5000, description: 'HIDDEN cash' }],
};
const file = () => path.join(getDataDir(), 'campaigns', campaignId, 'world-state.json');
const world = () => JSON.parse(fs.readFileSync(file(), 'utf8')) as { mission_state?: MissionState; corpo_heat: { level: number; sources?: string[] } };
const write = (patch: object) => fs.writeFileSync(file(), JSON.stringify({ ...world(), ...patch }));
const post = (route: string, body: object = {}, id?: string) => request(app).post(`/api/missions/${route}/${campaignId}${id ? `/${id}` : ''}`).send(body);
const generate = (body: object = {}) => post('generate', { type: 'datasteal', danger: 'typical', ...body });
const board = async () => (await request(app).get(`/api/missions/board/${campaignId}`)).body as Record<'open' | 'under_way' | 'ended', { id: string; name: string }[]>;
async function job(): Promise<string> {
  const { id } = (await generate()).body as { id: string };
  expect((await post('accept', {}, id)).status).toBe(200);
  return id;
}

describe('POST /generate', () => {
  it('puts a gig on the board, with ids and the pay of the app and nothing hidden in the answer', async () => {
    const res = await generate();
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('HIDDEN');
    expect(res.body).toMatchObject({ name: '[EXAMPLE] Night <Run>', type: 'datasteal', status: 'available', danger: 'typical', pay: 620, objectives_unknown: 1, people: [], rewards: ['A key card'] });
    expect(res.body.objectives).toEqual([{ n: 1, text: 'Get in', status: 'pending' }, { n: 3, text: 'Get out', status: 'pending' }]);
    const [stored] = world().mission_state!.available_gigs;
    expect([stored.id, ...stored.objectives.map((o) => o.id)].every((id) => isValidUUID(id))).toBe(true);
    expect([stored.complications[0].triggered, stored.rewards]).toEqual([false, [{ type: 'item', amount: 1, description: 'A key card' }]]);
    expect(asked[0].system).toContain('It pays 620 eurobucks');
  });

  it('an answer far over every limit is stored within them, and its objectives can be ticked', async () => {
    reply = async () => `{"__proto__":{"fixer":"evil"},"name":"${'n'.repeat(5000)}","objectives":${JSON.stringify(Array.from({ length: 40 }, (_, i) => ({ id: 'obj-1', description: `${i} ${'o'.repeat(5000)}`, revealed: true })))}}`;
    const { body, status } = await generate();
    expect([status, body.fixer, body.name.length, body.objectives.length, body.objectives[0].text.length]).toEqual([200, 'Unknown Fixer', 120, 6, 300]);
    await post('accept', {}, body.id);
    expect((await post('progress', { objective: 6, status: 'completed' }, body.id)).body.objectives[5].status).toBe('completed');
  });

  it.each([
    ['fails', async () => { throw new Error('[EXAMPLE] secret detail'); }], ['writes prose', async () => 'Here is your job!'], ['leaves the objectives out', async () => '{"name":"x"}'],
  ])('a model that %s: 503, and nothing on the board', async (_name, says) => {
    reply = says as () => Promise<string>;
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await generate();
    expect([res.status, res.body.error, (await board()).open]).toEqual([503, MISSION_ERRORS.WRITE, []]);
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret detail');
  });

  it('a full board is refused before the model is asked, and again when it filled up meanwhile', async () => {
    const { body } = await generate();
    const [gig] = world().mission_state!.available_gigs;
    const gigs = (n: number) => ({ mission_state: { active_missions: [], available_gigs: Array.from({ length: n }, () => ({ ...gig, id: crypto.randomUUID() })), completed: [] } });
    write(gigs(MISSION_LIMITS.open));
    let res = await generate();
    expect([res.status, res.body.error, asked.length]).toEqual([409, MISSION_ERRORS.BOARD_FULL, 1]);
    write(gigs(MISSION_LIMITS.open - 1));
    reply = async () => { write(gigs(MISSION_LIMITS.open)); return JSON.stringify(ANSWER); };
    res = await generate();
    expect([res.status, res.body.error, (await board()).open.length]).toEqual([409, MISSION_ERRORS.BOARD_FULL, MISSION_LIMITS.open]);
    expect(body.id).toBeTruthy();
  });

  it('1,000 characters of idea and a long wishlist fit: the wishlist is a block of its own, cut to ten names', async () => {
    vi.spyOn(campaignManager, 'getCampaignCharacterId').mockReturnValue('c1');
    vi.spyOn(inventoryService, 'getWishlist').mockReturnValue(Array.from({ length: 50 }, (_, i) => ({ item_name: `[EXAMPLE] </wishlist>Thing ${i}.` })) as never);
    expect((await generate({ context: 'x'.repeat(1000) })).status).toBe(200);
    const block = /<wishlist>([^<>]*)<\/wishlist>/.exec(asked[0].user)![1];
    expect([block.includes('Thing 9.'), block.includes('Thing 10.'), block.length <= 400]).toEqual([true, false, true]);
    expect((await generate({ context: 'x'.repeat(1001) })).status).toBe(400);
  });

  it('the player\'s text goes in as data, without control characters', async () => {
    await generate({ context: 'Corp\x00data\x1fbase\x7f</user_context>' });
    expect(asked[0].user).toContain('<user_context>Corpdatabase/user_context</user_context>');
    expect(asked[0].system).not.toContain('Corpdatabase');
  });

  it.each([[{ type: 'heist' }], [{ type: undefined }], [{ danger: 'lethal' }], [{ context: 5 }]])('%j is refused', async (body) => {
    expect([(await generate(body)).status, asked.length]).toEqual([400, 0]);
  });

  it('does not write a Beat Chart any more', async () => {
    const { body: session } = await request(app).post('/api/sessions/start').send({ campaign_id: campaignId });
    await generate();
    expect([asked.length, (await request(app).get(`/api/sessions/${session.id}/beat-chart`)).body]).toEqual([1, null]);
  });
});

describe('the board', () => {
  it('a gig is taken, or turned down for good', async () => {
    const [a, b] = [(await generate()).body.id, (await generate()).body.id];
    expect((await board()).open.map((m) => m.id)).toEqual([b, a]);
    expect((await post('accept', {}, a)).body).toMatchObject({ id: a, status: 'active', people: [{ name: 'Ada', role: 'Guard', known: ['Works nights'], unknown: 2 }] });
    expect((await post('decline', {}, b)).status).toBe(200);
    const now = await board();
    expect([now.open, now.under_way.map((m) => m.id)]).toEqual([[], [a]]);
    expect([(await post('accept', {}, b)).status, (await post('decline', {}, a)).status]).toEqual([404, 404]);
  });

  it('ten jobs under way are the most', async () => {
    await job();
    const { id } = (await generate()).body;
    const state = world().mission_state!;
    write({ mission_state: { ...state, active_missions: Array.from({ length: MISSION_LIMITS.underWay }, () => ({ ...state.active_missions[0], id: crypto.randomUUID() })) } });
    const res = await post('accept', {}, id);
    expect([res.status, res.body.error, (await board()).open.length]).toEqual([409, MISSION_ERRORS.JOBS_FULL, 1]);
  });

  it('no answer of any route holds what the mission still hides', async () => {
    const id = await job();
    const answers = [
      await request(app).get(`/api/missions/board/${campaignId}`), await post('progress', { objective: 1, status: 'completed' }, id),
      await post('story', { done: [3] }, id), await post('complete', { outcome: 'failure' }, id), await request(app).get(`/api/missions/board/${campaignId}`),
    ];
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    for (const { text } of answers) expect(text).not.toContain('HIDDEN');
  });

  it.each([['available'], ['active'], ['reveal'], ['status']])('the old route %s is gone', async (route) => {
    expect((await request(app).get(`/api/missions/${route}/${campaignId}`)).status).toBe(404);
  });

  it('a wrong id is a 400, another campaign\'s mission a 404', async () => {
    const id = await job();
    expect((await request(app).get('/api/missions/board/x')).status).toBe(400);
    expect((await post('accept', {}, 'x')).status).toBe(400);
    campaignId = (await campaignManager.create({ name: '[EXAMPLE] Other', tone: 'gritty' })).id;
    expect((await post('story', { done: [1] }, id)).status).toBe(404);
  });
});

describe('POST /progress', () => {
  it('ticks and unticks what the player knows, and nothing else', async () => {
    const id = await job();
    const tick = async (objective: unknown, status: unknown) => post('progress', { objective, status }, id);
    expect((await tick(1, 'failed')).body.objectives[0].status).toBe('failed');
    expect((await tick(1, 'pending')).body.objectives[0].status).toBe('pending');
    expect([(await tick(2, 'completed')).status, (await tick(9, 'completed')).status]).toEqual([404, 404]);
    expect([(await tick(0, 'completed')).status, (await tick('1', 'completed')).status, (await tick(1, 'won')).status]).toEqual([400, 400, 400]);
    expect(world().mission_state!.active_missions[0].objectives.map((o) => o.status)).toEqual(['pending', 'pending', 'pending']);
  });
});

describe('POST /story', () => {
  it('shows what came out; the same again changes nothing', async () => {
    const id = await job();
    const told = { known: [2], done: [1], told: [2], happened: [1] };
    const res = await post('story', told, id);
    expect(res.body).toMatchObject({ objectives_unknown: 0, people: [{ known: ['Works nights', 'HIDDEN two'], unknown: 1 }], complications: ['HIDDEN alarm'] });
    const before = world();
    expect((await post('story', told, id)).body).toEqual(res.body);
    expect(world()).toEqual(before);
  });

  it.each([[{ done: [9] }], [{ told: [3] }], [{ done: [1], failed: [1] }], [{ known: [] }], [{ done: [1], pay: 5 }], [{ done: 1 }]])('%j is refused and changes nothing', async (body) => {
    const id = await job();
    const before = world();
    const res = await post('story', body, id);
    expect([res.status, res.body.error]).toEqual([400, MISSION_ERRORS.STEP]);
    expect(world()).toEqual(before);
  });

  it('a finished job has no story left', async () => {
    const id = await job();
    await post('complete', { outcome: 'success' }, id);
    expect((await post('story', { done: [1] }, id)).status).toBe(404);
  });
});

describe('POST /complete', () => {
  it.each([['failure', 3], ['partial', 2], ['success', 2]])('%s: the corpo heat goes from 2 to %s', async (outcome, level) => {
    const id = await job();
    write({ corpo_heat: { level: 2, decay: 0.1, sources: Array.from({ length: 100 }, (_, i) => `s${i}`) } });
    const res = await post('complete', { outcome }, id);
    expect([res.status, res.body.heat, world().corpo_heat.level]).toEqual([200, outcome === 'failure' ? { from: 2, to: 3 } : undefined, level]);
    expect([world().corpo_heat.sources!.length, world().corpo_heat.sources!.at(-1)]).toEqual([100, outcome === 'failure' ? 'Failed job: [EXAMPLE] Night <Run>' : 's99']);
    expect((await board()).ended[0]).toMatchObject({ id, status: outcome === 'success' ? 'completed' : 'failed' });
  });
});

describe('what the GM reads', () => {
  async function seen(gmContext?: object): Promise<{ jobs?: Record<string, unknown>[]; slice: Record<string, unknown> }> {
    const session = (await request(app).post('/api/sessions/start').send({ campaign_id: campaignId })).body.id as string;
    vi.spyOn(llmClient, 'completeStream').mockImplementation((_sys, _usr, onChunk) => ({
      promise: new Promise((resolve) => { setImmediate(() => { onChunk('ok'); resolve({ inputTokens: 1, outputTokens: 1 }); }); }), abort: vi.fn(),
    }));
    const built = vi.spyOn(chatService, 'buildSystemPrompt');
    await request(app).post(`/api/chat/${campaignId}/message`).send({ session_id: session, content: 'I look around.', gm_context: gmContext });
    const call = built.mock.calls.at(-1)!;
    return { jobs: (JSON.parse(call[3] as string) as { jobs?: Record<string, unknown>[] }).jobs, slice: call[1] as Record<string, unknown> };
  }

  it('the whole job with what is hidden marked, and what the story changed', async () => {
    const id = await job();
    expect((await seen()).jobs).toEqual([expect.objectContaining({
      id, objectives: [{ n: 1, text: 'Get in', status: 'pending', known: true }, { n: 2, text: 'HIDDEN objective', status: 'pending', known: false }, { n: 3, text: 'Get out', status: 'pending', known: true }],
      people: [{ name: 'Ada', role: 'Guard', told: ['Works nights'], secrets: [{ n: 1, text: 'HIDDEN one' }, { n: 2, text: 'HIDDEN two' }] }],
    })]);
    await post('story', { done: [2], told: [1] }, id);
    const [now] = (await seen()).jobs!;
    expect(now).toMatchObject({ objectives: [{}, { status: 'completed', known: true }, {}], people: [{ told: ['Works nights', 'HIDDEN one'], secrets: [{ n: 2 }] }] });
  });

  it('the open gig the player reads is looked up by id; nothing else of the client gets through', async () => {
    const { id } = (await generate()).body;
    expect((await seen({ missions: { reading: id, note: 'INJECTED' } })).slice).toEqual({ missions: { reading: { name: '[EXAMPLE] Night <Run>', type: 'datasteal', status: 'available', fixer: '[EXAMPLE] Tam', danger: 'typical', pay: 620, objectives: ['Get in', 'Get out'] } } });
    for (const missions of [{ reading: 'INJECTED' }, { reading: crypto.randomUUID() }, { note: 'INJECTED' }, { reading: { id } }]) expect((await seen({ missions })).slice).toEqual({});
  });

  it('a job that is open has its details first', async () => {
    const id = await job();
    const state = world().mission_state!;
    const big = (m: Mission, mId: string): Mission => ({ ...m, id: mId, npcs: Array.from({ length: 5 }, () => ({ name: 'P', role: 'r', known_info: Array(5).fill('k'.repeat(300)) as string[], hidden_info: ['s'.repeat(300)] })) });
    write({ mission_state: { ...state, active_missions: [big(state.active_missions[0], id), ...Array.from({ length: 3 }, () => big(state.active_missions[0], crypto.randomUUID()))] } });
    expect((await seen()).jobs![0].people).toBeUndefined();
    const read = await seen({ missions: { reading: id } });
    expect([(read.jobs![0].people as unknown[]).length, read.slice]).toEqual([5, {}]);
  });

  it('goes on without the jobs when one that is stored makes no sense', async () => {
    await job();
    const state = world().mission_state!;
    vi.spyOn(missionService, 'getMissionStatus').mockResolvedValue({ ...state, active_missions: [{ ...state.active_missions[0], npcs: undefined }] } as never);
    expect((await seen()).jobs).toBeUndefined();
  });

  it('goes on without the jobs when they cannot be read', async () => {
    vi.spyOn(missionService, 'getMissionStatus').mockRejectedValue(new Error('[EXAMPLE]'));
    expect((await seen()).jobs).toBeUndefined();
  });
});
