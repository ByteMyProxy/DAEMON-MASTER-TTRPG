// #641: the patron's hidden hold (Core Rulebook PDF p.120) is the GM's: no answer to the player has it. Real app, SQLite and world-state files; the only names of the book are the seven of the constant.
import { readFileSync, readdirSync, statSync } from 'fs';
import path from 'path';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { app, characterManager, db, llmClient, ragSearch } from '../server.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { PATRON_HOLDS } from '../../shared/data/patron.js';
import type { CyberpunkCharacter } from '../../shared/types/character.js';
import { UNDO_ERRORS } from '../../shared/combat/undo.js';

const HOLD = 'Remote Detonator'; // the other names are ordinary words
const PATRON = '[EXAMPLE] Orbis';
const sql = () => db.getDatabase();
const holdOf = (id: string) => sql().prepare('SELECT patron_hold FROM characters WHERE id = ?').pluck().get(id) as string | null;
const set = (id: string, hold: string | null) => sql().prepare('UPDATE characters SET patron_hold = ? WHERE id = ?').run(hold, id);
const rowOf = (campaign: string) => sql().prepare('SELECT id FROM characters WHERE campaign_id = ?').pluck().get(campaign) as string;

afterEach(() => { vi.restoreAllMocks(); });

/** Every answer goes through here: the status, and not a trace of the hold. `shows`: it is an answer with the character in it. */
async function ask(method: 'get' | 'post' | 'put' | 'patch', url: string, { body, status = [200, 201], shows = false }: { body?: object; status?: number[]; shows?: boolean } = {}) {
  const res = await request(app)[method](url).send(body);
  expect(status, `${method} ${url}: ${res.text}`).toContain(res.status);
  expect(res.text, url).not.toMatch(/patron_?hold|secret_?hold|Remote Detonator/i);
  expect(res.text, url).not.toMatch(/<!DOCTYPE/i); // the page instead of an answer proves nothing
  if (shows) expect(res.text, url).toContain(PATRON);
  return res;
}
const library = async (patron: boolean, name = '[EXAMPLE] V') => (await characterManager.create(
  { data: { ...legalBuild(), role: 'Solo', cyberware: [], gear: [], weapons: [], name, ...(patron ? { patron: { kind: 'corporation', name: PATRON } } : {}) } as CyberpunkCharacter }, { seedMoney: 'payload' })).id;
const campaign = async () => (await ask('post', '/api/campaigns', { body: { name: '[EXAMPLE] Hold', tone: 'gritty' } })).body.id as string;
const assign = (character: string, to: string) => ask('post', `/api/characters/${character}/assign/${to}`);
const session = async (id: string) => (await ask('post', '/api/sessions/start', { body: { campaign_id: id } })).body.id as string;

/** One message to a mocked GM; what the GM read about the patron. */
async function tell(id: string, inSession?: string): Promise<Record<string, unknown> | undefined> {
  let prompt = '';
  vi.spyOn(llmClient, 'completeStream').mockImplementation((sys, _user, onChunk) => {
    prompt = sys;
    return { promise: Promise.resolve().then(() => { onChunk('[EXAMPLE] answer'); return { inputTokens: 1, outputTokens: 1 }; }), abort: vi.fn() };
  });
  vi.spyOn(llmClient, 'complete').mockResolvedValue({ text: '[EXAMPLE] title' } as never);
  const search = vi.spyOn(ragSearch, 'getGMContext').mockResolvedValue('');
  await ask('post', `/api/chat/${id}/message`, { body: { session_id: inSession ?? await session(id), content: 'I look around.' } });
  for (const [query] of search.mock.calls) for (const hold of PATRON_HOLDS) expect(query).not.toContain(hold);
  const found = /"patron":(\{[^{}]*\})/.exec(prompt)?.[1];
  return found === undefined ? undefined : JSON.parse(found) as Record<string, unknown>;
}

describe('nothing the player reads has it', () => {
  it('and the GM does', async () => {
    const lines: string[] = [];
    for (const kind of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, kind).mockImplementation((...args: unknown[]) => { lines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')); });
    const lib = await library(true);
    set(lib, HOLD);
    const id = await campaign();
    await assign(lib, id);
    const own = rowOf(id);
    await ask('post', `/api/campaigns/${id}/activate`);
    const s = await session(id);
    await ask('post', '/api/game/encounter', { body: { campaign_id: id } });
    expect(await tell(id, s)).toMatchObject({ name: PATRON, secret_hold: HOLD }); // the positive control
    expect([holdOf(lib), holdOf(own)]).toEqual([HOLD, HOLD]);

    await ask('get', '/api/characters', { shows: true });
    await ask('get', `/api/characters/${lib}`, { shows: true });
    await ask('get', `/api/game/character/${id}`, { shows: true });
    await ask('patch', `/api/characters/${own}/sheet`, { body: { housing: '[EXAMPLE] Cube' } });
    for (const url of [
      '/api/campaigns', `/api/campaigns/${id}`, '/api/campaigns/active/current', `/api/game/combat-status/${id}`, `/api/game/encounter/${id}`, `/api/campaigns/${id}/npcs`,
      `/api/sessions/active/${id}`, `/api/sessions/${id}/history`, `/api/inventory/${own}/items`, `/api/missions/board/${id}`,
    ]) await ask('get', url);
    for (const url of [`/api/chat/${id}/messages?session_id=${s}`, `/api/chat/${id}/export-training-data`]) expect((await ask('get', url)).text, url).toContain('[EXAMPLE] answer');
    await ask('post', '/api/sessions/snapshots', { body: { campaign_id: id, name: '[EXAMPLE]' } });
    const saved = (await ask('get', `/api/sessions/snapshots/${id}`)).body[0].id as string;
    await ask('post', `/api/sessions/snapshots/${id}/${saved}/restore`);
    expect(holdOf(rowOf(id))).toBe(HOLD);
    const copy = await ask('post', `/api/campaigns/${id}/export-character`, { status: [201], shows: true });
    await ask('post', `/api/campaigns/${id}/export-character`, { status: [200], shows: true }); // the same copy again, within 60 seconds
    expect(holdOf(copy.body.id as string)).toBe(HOLD);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('\n')).not.toMatch(/patron_hold|secret_hold|Remote Detonator/);
  });
  it('no file but the two that keep whole rows reads one', () => {
    const found: string[] = [];
    const walk = (dir: string): void => { for (const f of readdirSync(dir)) {
      const at = path.join(dir, f);
      if (statSync(at).isDirectory()) walk(at);
      else if (f.endsWith('.ts') && !f.endsWith('.test.ts') && /(SELECT\s+(\w+\.)?\*[^'"`]*\bFROM\s+characters\b|\b(INTO|UPDATE)\s+characters\b[^'"`]*\bRETURNING\b)/i.test(readFileSync(at, 'utf8'))) found.push(f);
    } };
    walk(path.join(process.cwd(), 'src/main'));
    expect(found.sort()).toEqual(['TurnUndoService.ts', 'snapshotParts.ts']);
  });
});

describe('it stays the same', () => {
  it('from an older character in two campaigns and in an export, without moving it in the Library', async () => {
    const lib = await library(true, '[EXAMPLE] Old');
    set(lib, null);
    const before = sql().prepare('SELECT updated_at FROM characters WHERE id = ?').pluck().get(lib);
    const [a, b] = [await campaign(), await campaign()];
    await assign(lib, a);
    await assign(lib, b);
    const hold = holdOf(lib);
    expect(PATRON_HOLDS).toContain(hold);
    expect([holdOf(rowOf(a)), holdOf(rowOf(b))]).toEqual([hold, hold]);
    expect(sql().prepare('SELECT updated_at FROM characters WHERE id = ?').pluck().get(lib)).toBe(before);
    set(rowOf(a), null);
    const copy = (await ask('post', `/api/campaigns/${a}/export-character`)).body.id as string;
    expect(PATRON_HOLDS).toContain(holdOf(copy));
    expect(holdOf(rowOf(a))).toBe(holdOf(copy));
  });
  it('for one older Library character that was in two campaigns before there were holds', async () => {
    const lib = await library(true, '[EXAMPLE] Elder');
    const [a, b] = [await campaign(), await campaign()];
    for (const id of [a, b]) await assign(lib, id);
    for (const id of [lib, rowOf(a), rowOf(b)]) set(id, null);
    const hold = (await tell(a))!.secret_hold;
    expect(PATRON_HOLDS).toContain(hold);
    expect([(await tell(b))!.secret_hold, holdOf(lib)]).toEqual([hold, hold]);
    // With the Library's own already there, it counts
    set(lib, HOLD);
    set(rowOf(a), null);
    expect((await tell(a))!.secret_hold).toBe(HOLD);
    // Without the one in the Library a new one is picked
    sql().prepare('DELETE FROM characters WHERE id = ?').run(lib);
    set(rowOf(b), null);
    expect(PATRON_HOLDS).toContain((await tell(b))!.secret_hold);
  });
  it('for an older character from the first message on; an unknown one is replaced', async () => {
    const id = await campaign();
    await assign(await library(true), id);
    for (const old of [null, '[EXAMPLE] obey']) {
      set(rowOf(id), old);
      const first = (await tell(id))!.secret_hold;
      expect(PATRON_HOLDS).toContain(first);
      expect([(await tell(id))!.secret_hold, holdOf(rowOf(id))]).toEqual([first, first]);
    }
  });
  it('after a snapshot is restored whose character has left', async () => {
    const id = await campaign();
    const lib = await library(true);
    set(lib, HOLD);
    await assign(lib, id);
    await ask('post', '/api/sessions/snapshots', { body: { campaign_id: id, name: '[EXAMPLE]' } });
    const saved = (await ask('get', `/api/sessions/snapshots/${id}`)).body[0].id as string;
    await ask('post', `/api/campaigns/${id}/unassign-character`);
    expect(rowOf(id)).toBeUndefined();
    await ask('post', `/api/sessions/snapshots/${id}/${saved}/restore`);
    expect(holdOf(rowOf(id))).toBe(HOLD);
  });
  it('through an undo of the Turn in which it was picked, which has nothing to take back for it', async () => {
    const id = await campaign();
    await assign(await library(true), id);
    set(rowOf(id), null);
    const url = `/api/game/encounter/${id}`;
    await ask('post', '/api/game/encounter', { body: { campaign_id: id } });
    await ask('post', `${url}/combatants`, { body: { name: '[EXAMPLE] Thug', stats: { REF: 3, BODY: 6 }, hp_max: 30 } });
    await ask('post', `${url}/initiative`);
    const fight = async () => { const v = (await ask('get', url)).body.encounter; return { expected_active_id: v.active_combatant_id, expected_version: v.turn_version }; };
    expect(holdOf(rowOf(id))).toBeNull();
    const hold = (await tell(id))!.secret_hold;
    expect(PATRON_HOLDS).toContain(hold);
    await ask('post', `${url}/combatants/${(await fight()).expected_active_id}/moved`, { body: { distance: 3 } });
    await ask('post', `${url}/undo`, { body: await fight() });
    expect(holdOf(rowOf(id))).toBe(hold);
    expect((await ask('post', `${url}/undo`, { body: await fight(), status: [409] })).body.error).toBe(UNDO_ERRORS.NOTHING);
  });
});

describe('without', () => {
  it('a patron there is none', async () => {
    const lib = await library(false);
    const id = await campaign();
    await assign(lib, id);
    expect(await tell(id)).toBeUndefined();
    expect([holdOf(lib), holdOf(rowOf(id))]).toEqual([null, null]);
  });
  it('a character row the GM gets none, and the message goes through', async () => {
    const id = await campaign();
    await assign(await library(true), id);
    sql().prepare('DELETE FROM characters WHERE campaign_id = ?').run(id);
    const told = await tell(id);
    expect(told).toMatchObject({ name: PATRON });
    expect(told).not.toHaveProperty('secret_hold');
  });
});
