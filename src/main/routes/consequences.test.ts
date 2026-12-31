// #849: what the GM plans for later, through the routes. Real app, SQLite and world-state files, a stubbed model, invented [EXAMPLE] texts.
import { readFileSync, writeFileSync } from 'fs';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { app, campaignManager, chatService, db, llmClient, ragSearch } from '../server.js';
import { CONSEQUENCE_ERRORS, CONSEQUENCE_LIMITS } from '../../shared/rules/consequences.js';
import type { WorldState } from '../../shared/types/session.js';
import { getDataDir } from '../utils/dataDir.js';

afterEach(() => { vi.restoreAllMocks(); });

const NAME = 'SECRETNAME';
const TEXT = 'SECRETTEXT comes for them.';
const post = (url: string, body: object) => request(app).post(url).send(body);
const later = (ms: number) => new Promise((done) => { setTimeout(done, ms); });

async function scene() {
  const { id } = await campaignManager.create({ name: '[EXAMPLE] Later', tone: 'gritty' });
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 8, TECH: 5, COOL: 5, WILL: 5, LUCK: 8, MOVE: 5, BODY: 8, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, death_save: 8, critical_injuries: [], skills: [],
  } as never);
  const session = (await post('/api/sessions/start', { campaign_id: id })).body.id as string;
  const file = `${getDataDir()}/campaigns/${id}/world-state.json`;
  const world = (): WorldState => JSON.parse(readFileSync(file, 'utf8')) as WorldState;
  let answer = '[EXAMPLE] Rain.';
  vi.spyOn(llmClient, 'completeStream').mockImplementation((_sys, _user, onChunk) => ({
    promise: Promise.resolve().then(() => { onChunk(answer); return { inputTokens: 1, outputTokens: 1 }; }), abort: vi.fn(),
  }));
  const titles = vi.spyOn(llmClient, 'complete').mockResolvedValue({ text: '[EXAMPLE] title' } as never);
  vi.spyOn(ragSearch, 'getGMContext').mockResolvedValue('');
  const build = vi.spyOn(chatService, 'buildSystemPrompt');
  return {
    id, session, world, titles,
    write: (patch: object) => writeFileSync(file, JSON.stringify({ ...world(), ...patch })),
    plan: (body: unknown) => post(`/api/consequences/${id}`, body as object),
    pass: (hours: number) => post('/api/game/pass-time', { campaign_id: id, hours }),
    heat: (amount: number) => post('/api/game/heat', { campaign_id: id, amount, source: '[EXAMPLE]' }),
    open: () => world().consequence_state?.active.map((c) => c.name) ?? [],
    /** The next message; what the GM reads of the plans. */
    say: async (reply = '[EXAMPLE] Rain.') => {
      answer = reply;
      await later(5); // the clock of "since the last message" counts milliseconds
      build.mockClear();
      const res = await post(`/api/chat/${id}/message`, { session_id: session, content: 'I look around.' });
      expect(res.text).toContain('"type":"done"');
      await later(5);
      const read = JSON.parse(build.mock.calls[0]![3] as string) as Record<string, unknown>;
      return { now: read.consequences_now, planned: read.consequences_planned };
    },
  };
}

describe('a plan', () => {
  it('for a day: the GM reads it as planned, then once as due, then never again', async () => {
    const s = await scene();
    const res = await s.plan({ name: NAME, text: TEXT, in_days: 2 });
    expect([res.status, res.body]).toEqual([200, { ok: true }]);
    expect(await s.say()).toEqual({ now: undefined, planned: [{ name: NAME, when: 'Tue, January 3, 2045', text: TEXT }] });
    await s.pass(24);
    expect((await s.say()).now).toBeUndefined();
    expect((await s.pass(24)).text).not.toContain('SECRET');
    expect(await s.say()).toEqual({ now: [{ name: NAME, text: TEXT }], planned: undefined });
    expect(await s.say()).toEqual({ now: undefined, planned: undefined });
  });

  it('comes due when the date is set by hand past its day', async () => {
    const s = await scene();
    await s.plan({ name: NAME, text: TEXT, in_days: 30 });
    const res = await request(app).put('/api/game/date').send({ campaign_id: s.id, date: '2045-03-01' });
    expect([res.status, res.text.includes('SECRET')]).toEqual([200, false]);
    expect((await s.say()).now).toEqual([{ name: NAME, text: TEXT }]);
  });

  it('for a heat: comes due when the heat gets there, or at once when it is there already', async () => {
    const s = await scene();
    await s.plan({ name: NAME, text: TEXT, heat: 3 });
    await s.heat(2);
    expect(s.open()).toEqual([NAME]);
    expect((await s.heat(1)).text).not.toContain('SECRET');
    expect((await s.say()).now).toEqual([{ name: NAME, text: TEXT }]);
    expect((await s.plan({ name: 'Second', text: TEXT, heat: 3 })).body).toEqual({ ok: true });
    expect([s.open(), (await s.say()).now]).toEqual([[], [{ name: 'Second', text: TEXT }]]);
  });

  it('comes due through the heat of a failed job', async () => {
    const s = await scene();
    const job = { id: crypto.randomUUID(), name: '[EXAMPLE] Crates', type: 'sabotage', status: 'active', fixer: '[EXAMPLE] Tam', objectives: [{ id: 'o', description: 'x', status: 'pending', revealed: true }], npcs: [], complications: [], rewards: [], revealed_info: [], created_at: new Date().toISOString(), danger: 'easy', pay: 10 };
    s.write({ mission_state: { active_missions: [job], available_gigs: [], completed: [] } });
    await s.plan({ name: NAME, text: TEXT, heat: 1 });
    const res = await post(`/api/missions/complete/${s.id}/${job.id}`, { outcome: 'failure' });
    expect([res.status, s.open(), res.text.includes('SECRET')]).toEqual([200, [], false]);
    expect((await s.say()).now).toEqual([{ name: NAME, text: TEXT }]);
  });

  it('is replaced by name and dropped by name', async () => {
    const s = await scene();
    await s.plan({ name: NAME, text: TEXT, in_days: 2 });
    await s.plan({ name: NAME.toLowerCase(), text: 'New.', in_days: 9 });
    expect((await s.say()).planned).toEqual([{ name: NAME.toLowerCase(), when: 'Tue, January 10, 2045', text: 'New.' }]);
    expect((await s.plan({ drop: NAME })).body).toEqual({ ok: true });
    const gone = await s.plan({ drop: NAME });
    expect([gone.status, s.open()]).toEqual([404, []]);
    expect(gone.text).toContain(CONSEQUENCE_ERRORS.UNKNOWN);
  });

  it('is refused with a fixed text: bad input, a full list, no such campaign', async () => {
    const s = await scene();
    for (const body of [{}, [], { name: NAME, text: TEXT }, { name: NAME, text: TEXT, in_days: 2, more: 1 }]) {
      const res = await s.plan(body);
      expect([res.status, res.body.error]).toEqual([400, CONSEQUENCE_ERRORS.PLAN]);
    }
    for (let i = 0; i < CONSEQUENCE_LIMITS.open; i++) await s.plan({ name: `Plan ${i}`, text: TEXT, in_days: 5 });
    const full = await s.plan({ name: NAME, text: TEXT, in_days: 5 });
    expect([full.status, full.body.error, s.open().length]).toEqual([409, CONSEQUENCE_ERRORS.FULL, CONSEQUENCE_LIMITS.open]);
    expect((await post('/api/consequences/nope', { drop: 'a' })).status).toBe(400);
    expect((await post(`/api/consequences/${crypto.randomUUID()}`, { drop: 'a' })).status).toBe(404);
    // All of them on one day: the GM hears of every one
    await s.pass(5 * 24);
    expect((await s.say()).now).toHaveLength(CONSEQUENCE_LIMITS.open);
  });

  it('a full history makes room, and never stops time', async () => {
    const s = await scene();
    await s.plan({ name: NAME, text: TEXT, in_days: 1 });
    const state = s.world().consequence_state!;
    s.write({ consequence_state: { ...state, triggered_history: Array.from({ length: 500 }, (_, i) => ({ ...state.active[0], id: `old-${i}`, status: 'triggered' })) } });
    expect((await s.pass(24)).status).toBe(200);
    expect(s.world().consequence_state!.triggered_history.map((c) => c.id).slice(0, 1)).toEqual(['old-1']);
  });

  it('the old routes are gone', async () => {
    const s = await scene();
    for (const url of ['schedule', 'evaluate']) expect((await post(`/api/consequences/${url}/${s.id}`, {})).status).toBe(404);
    expect((await post(`/api/consequences/resolve/${s.id}/${crypto.randomUUID()}`, {})).status).toBe(404);
    expect((await request(app).get(`/api/consequences/active/${s.id}`)).status).toBe(404);
  });
});

describe('going back', () => {
  it('an undo of the Turn takes back what was planned and what came due in it', async () => {
    const s = await scene();
    await s.plan({ name: 'Old', text: TEXT, heat: 2 });
    const url = `/api/game/encounter/${s.id}`;
    await post('/api/game/encounter', { campaign_id: s.id });
    await post(`${url}/combatants`, { name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 6, BODY: 6 }, hp_max: 30 });
    const at = async () => { const v = (await request(app).get(url)).body.encounter; return { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }; };
    await post(`${url}/initiative`, {});
    await s.plan({ name: NAME, text: TEXT, in_days: 2 });
    await s.heat(2);
    expect(s.open()).toEqual([NAME]);
    const res = await post(`${url}/undo`, { ...(await at()), session_id: s.session });
    expect([res.status, res.text.includes('SECRET'), s.open(), s.world().consequence_state!.triggered_history]).toEqual([200, false, ['Old'], []]);
  });

  it('a snapshot brings back the plans of then', async () => {
    const s = await scene();
    await s.plan({ name: NAME, text: TEXT, in_days: 2 });
    await post('/api/sessions/snapshots', { campaign_id: s.id, name: '[EXAMPLE]' });
    const saved = (await request(app).get(`/api/sessions/snapshots/${s.id}`)).body[0].id as string;
    await s.pass(48);
    await s.plan({ name: 'After', text: TEXT, in_days: 2 });
    expect(s.open()).toEqual(['After']);
    const res = await post(`/api/sessions/snapshots/${s.id}/${saved}/restore`, {});
    expect([res.status, res.text.includes('SECRET'), s.open()]).toEqual([200, false, [NAME]]);
  });
});

describe('the player sees nothing of it', () => {
  it('no route answers with an open plan', async () => {
    const s = await scene();
    await s.plan({ name: NAME, text: TEXT, in_days: 2 });
    await s.plan({ name: `${NAME}2`, text: TEXT, heat: 9 });
    await s.say();
    await post('/api/game/encounter', { campaign_id: s.id });
    await post('/api/sessions/snapshots', { campaign_id: s.id, name: '[EXAMPLE]' });
    const own = db.getDatabase().prepare('SELECT id FROM characters WHERE campaign_id = ?').pluck().get(s.id) as string;
    for (const url of [
      '/api/campaigns', `/api/campaigns/${s.id}`, `/api/game/character/${s.id}`, `/api/game/combat-status/${s.id}`, `/api/game/encounter/${s.id}`, `/api/game/places/${s.id}`, `/api/campaigns/${s.id}/npcs`,
      `/api/sessions/active/${s.id}`, `/api/sessions/${s.id}/history`, `/api/sessions/snapshots/${s.id}`, `/api/inventory/${own}/items`, `/api/missions/board/${s.id}`, `/api/encounters/${s.id}`,
      `/api/game/reputation-status/${s.id}`, `/api/game/night-market/${s.id}`, `/api/chat/${s.id}/messages?session_id=${s.session}`, '/api/world/entities',
    ]) {
      const res = await request(app).get(url);
      expect([url, res.status, /SECRET|consequence_state|consequences_/.test(res.text)]).toEqual([url, 200, false]);
    }
  });

  it.each([['closed', 'CONSEQUENCE-->'], ['never closed', '']])('the title of the session is written without the fence (%s)', async (_what, close) => {
    const s = await scene();
    await s.say(`[EXAMPLE] The debt is noted.\n<!--CONSEQUENCE\n{"name":"${NAME}","text":"${TEXT}","in_days":2}\n${close}`);
    await vi.waitFor(() => expect(s.titles).toHaveBeenCalled());
    const asked = JSON.stringify(s.titles.mock.calls);
    expect(asked).toContain('The debt is noted.');
    expect(asked).not.toContain('SECRET');
  });
});
