// #567: hours pass by the player's word, never in a run or a fight; installs go through the inventory routes.
// Invented [EXAMPLE] data only.
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import fs from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';
import { app, campaignManager, db, gameDataService, inventoryService, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { DECK_ERRORS } from '../../shared/netrunning/deck.js';
import { SYN_PROGRAM_CYBERDECK, SYN_PROGRAM_DEFENDER, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { installKit } from '../services/netrunning/__fixtures__/dive.js';

beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'));
  gameDataService.reloadGameData();
});

const SHEET = {
  name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4,
  stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
  hp: { current: 20, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
  skills: [], death_save: 6, critical_injuries: [],
};
/** A campaign whose Netrunner owns a deck and one program, and the call that installs it. */
async function scene() {
  const id = (await request(app).post('/api/campaigns').send({ name: '[EXAMPLE] Hours', tone: 'gritty' })).body.id as string;
  await campaignManager.assignCharacter(id, SHEET as never);
  const character = (db.getDatabase().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(id) as { id: string }).id;
  inventoryService.adjustBalance(character, 5000, 'test funds');
  installKit(db, character);
  const buy = (name: string) => inventoryService.checkout(character, [{ itemKey: `programs:${name}`, quantity: 1 }], 'street').items[0].id;
  const deck = buy(SYN_PROGRAM_CYBERDECK.name);
  const wall = buy(SYN_PROGRAM_DEFENDER.name);
  const call = (what: 'install' | 'uninstall', body: object = {}, who = character, item = wall) => request(app).post(`/api/inventory/${who}/programs/${item}/${what}`).send(body);
  return { id, character, deck, wall, call };
}
const pass = (campaign_id: string, hours: unknown) => request(app).post('/api/game/pass-time').send({ campaign_id, hours });
/** The one refusal of an hour, a rest and a pushed rest. */
const refusal = async (id: string) => {
  const all = [await pass(id, 1), ...await Promise.all([true, false].map((pushed) => request(app).post('/api/game/rest').send({ campaign_id: id, pushed })))];
  expect(new Set(all.map((r) => r.body.error)).size).toBe(1);
  return [all[0].status, all[0].body.error];
};
const job = (items: { id: string; item_data: string }[], id: string) => (JSON.parse(items.find((i) => i.id === id)!.item_data) as { deck_job?: { kind: string } }).deck_job?.kind;

describe('installing and passing hours', () => {
  it('install answers with the inventory; an hour finishes it; uninstall is another hour', async () => {
    const s = await scene();
    const res = await s.call('install', { deckId: s.deck });
    expect(res.status).toBe(200);
    expect(job(res.body.items, s.wall)).toBe('install');
    expect((await pass(s.id, 1)).body).toMatchObject({ hours: 1, deck_jobs: [{ name: SYN_PROGRAM_DEFENDER.name, kind: 'install' }], repairs: [], reverted: [] });
    expect(job((await s.call('uninstall')).body.items, s.wall)).toBe('uninstall');
    expect((await pass(s.id, 24)).body.deck_jobs).toEqual([{ name: SYN_PROGRAM_DEFENDER.name, kind: 'uninstall' }]);
  });

  it.each([0, 8761, 1.5, -1, '1', null, undefined])('hours %j is refused', async (hours) => {
    const s = await scene();
    expect((await pass(s.id, hours)).status).toBe(400);
  });

  it('neither an hour nor a day passes in a run or a fight', async () => {
    const s = await scene();
    await s.call('install', { deckId: s.deck });
    await request(app).post('/api/game/encounter').send({ campaign_id: s.id });
    expect(await refusal(s.id)).toEqual([409, DECK_ERRORS.TIME_IN_COMBAT]);
    expect(job(inventoryService.getInventory(s.character), s.wall)).toBe('install');
    await request(app).post(`/api/game/encounter/${s.id}/end`).send({});
    await netrunningService.saveArchitecture(s.id, 'net', [{ level: '0', floor_type: 'empty', ice: [] }]);
    expect((await request(app).post(`/api/netrunning/jack-in/${s.id}`).send({ architectureId: 'net', deck: s.deck })).body.netrun_state).toMatchObject({ deck: s.deck, programs: [] });
    expect(await refusal(s.id)).toEqual([409, DECK_ERRORS.TIME_IN_RUN]);
  });

  it('what a run uses is not for sale until Jack Out', async () => {
    const s = await scene();
    await s.call('install', { deckId: s.deck });
    await pass(s.id, 1);
    const spare = inventoryService.checkout(s.character, [{ itemKey: `programs:${SYN_PROGRAM_DEFENDER.name}`, quantity: 1 }], 'street').items[0].id;
    await netrunningService.saveArchitecture(s.id, 'net', [{ level: '0', floor_type: 'empty', ice: [] }]);
    await netrunningService.jackIn(s.id, 'net');
    const sell = (inventoryId: string) => request(app).post(`/api/inventory/${s.character}/sell`).send({ route: 'discard', inventoryId });
    for (const id of [s.deck, s.wall]) {
      const res = await sell(id);
      expect([res.status, res.body.error]).toEqual([409, DECK_ERRORS.SALE_IN_RUN]);
    }
    expect((await sell(spare)).status).toBe(200);
    await netrunningService.jackOutUnsafe(s.id);
    expect((await sell(s.wall)).status).toBe(200);
  });

  it('no surgery on cyberware while jacked in: it could take the deck out of the arm', async () => {
    const s = await scene();
    const link = inventoryService.getInventory(s.character).find((r) => r.item_category === 'cyberware' && r.equipped === 1)!.id;
    const work = (what: string) => request(app).post(`/api/inventory/${s.character}/cyberware/${link}/${what}`).send({});
    await netrunningService.saveArchitecture(s.id, 'net', [{ level: '0', floor_type: 'empty', ice: [] }]);
    await netrunningService.jackIn(s.id, 'net', s.deck);
    for (const what of ['uninstall', 'medical-grade', 'install']) {
      const res = await work(what);
      expect([res.status, res.body.error]).toEqual([409, DECK_ERRORS.SURGERY_IN_RUN]);
    }
    await netrunningService.jackOutUnsafe(s.id);
    expect((await work('uninstall')).status).toBe(200);
  });

  it('another character starts without the Meat Action and the countered Defenses of the last one', async () => {
    const s = await scene();
    const file = path.join(getDataDir(), 'campaigns', s.id, 'world-state.json');
    const world = async () => JSON.parse(await fs.readFile(file, 'utf8'));
    const defense = { architecture: 'net', id: 'def-1-0', level: '1', name: '[EXAMPLE] Turret', kind: 'emplaced', off: true };
    const leave = async () => fs.writeFile(file, JSON.stringify({ ...await world(), meat_turn_key: 'x:1', defenses: [{ ...defense, countered: true }] }));
    await leave();
    await campaignManager.unassignCharacter(s.id);
    expect(await world()).toMatchObject({ character: null, defenses: [defense] });
    expect(JSON.stringify(await world())).not.toMatch(/countered|meat_turn_key/);
    await leave();
    await campaignManager.assignCharacter(s.id, SHEET as never);
    expect((await world()).defenses).toEqual([defense]);
    expect(await world()).not.toHaveProperty('meat_turn_key');
  });

  it('a character that plays in a campaign cannot be deleted from the library', async () => {
    const s = await scene();
    expect((await request(app).delete(`/api/characters/${s.character}`)).status).toBe(404);
    expect(inventoryService.getInventory(s.character).length).toBeGreaterThan(0);
  });

  it('a rest is 24 hours of work: one open piece is done', async () => {
    const s = await scene();
    await s.call('install', { deckId: s.deck });
    const res = await request(app).post('/api/game/rest').send({ campaign_id: s.id, pushed: true });
    expect(res.status).toBe(200);
    expect(job(inventoryService.getInventory(s.character), s.wall)).toBeUndefined();
  });

  it('refuses bad ids, extra fields and foreign rows', async () => {
    const s = await scene();
    const other = await scene();
    for (const body of [{}, { deckId: 7 }, { deckId: s.deck, free: true }, { deckId: 'x'.repeat(61) }]) expect((await s.call('install', body)).status).toBe(400);
    expect((await s.call('install', { deckId: s.deck }, 'nope')).status).toBe(400);
    expect((await s.call('install', { deckId: s.deck }, s.character, 'nope')).status).toBe(400);
    expect((await s.call('install', { deckId: other.deck })).status).toBe(404);
    expect((await s.call('install', { deckId: s.deck }, s.character, other.wall)).status).toBe(404);
    expect((await s.call('uninstall')).body.error).toBe(DECK_ERRORS.NOT_INSTALLED);
    expect((await pass(randomUUID(), 1)).status).toBe(404);
  });

  it('the old loadout routes are gone', async () => {
    const s = await scene();
    expect((await request(app).get(`/api/netrunning/loadout/${s.id}`)).status).toBe(404);
    expect((await request(app).put(`/api/netrunning/loadout/${s.id}`).send({ deck: 'a', programs: [] })).status).toBe(404);
  });
});

it('#570: hours do not finish an install when the world state cannot be saved; the sheet carries the lowered STATs until then', async () => {
  const s = await scene();
  await s.call('install', { deckId: s.deck });
  const file = path.join(getDataDir(), 'campaigns', s.id, 'world-state.json');
  const world = JSON.parse(await fs.readFile(file, 'utf8'));
  world.character.timed_penalties = [{ stat: 'REF', value: 3, source: 'net/ice-0-0', label: '[EXAMPLE] ICE' }];
  await fs.writeFile(file, JSON.stringify({ ...world, corpo_heat: 'broken' }));
  expect((await pass(s.id, 1)).status).toBe(400);
  expect((await request(app).post('/api/game/rest').send({ campaign_id: s.id, pushed: false })).status).toBe(400);
  expect(job(inventoryService.getInventory(s.character), s.wall)).toBe('install');
  await fs.writeFile(file, JSON.stringify(world));
  const sheet = async () => JSON.stringify((await request(app).get(`/api/game/character/${s.id}`)).body);
  expect(await sheet()).toContain('timed_penalties');
  expect((await pass(s.id, 1)).status).toBe(200);
  expect(await sheet()).not.toContain('timed_penalties');
});
