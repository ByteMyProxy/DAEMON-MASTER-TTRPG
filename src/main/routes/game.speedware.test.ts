// #548: Speedware and Initiative through the real app and SQLite (Core PDF p.113, p.360). Invented [EXAMPLE] rows and numbers.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, campaignManager, chatService, db, gameDataService, inventoryService, llmClient, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { isValidUUID } from '../../shared/utils/uuid.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import { SPEEDWARE_ERRORS, SPEEDWARE_LIMIT_TEXT } from '../../shared/data/speedware.js';
import { SYN_PROGRAM_CYBERDECK, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { installKit } from '../services/netrunning/__fixtures__/dive.js';
import type { WorldState } from '../../shared/types/session.js';
import type { EncounterView } from '../../shared/types/combat.js';

const cw = (name: string, description: string, more: object = {}) =>
  ({ name, type: 'neuralware', humanity_loss: '0', cost: 10, install: 'clinic', description, requires: 'Neural Link', slot_cost: 1, ...more });
const NERVE = '[EXAMPLE] Quick Nerve';
const COIL = '[EXAMPLE] Snap Coil';
const VAGUE = '[EXAMPLE] Vague Coil';

beforeAll(() => {
  const dir = path.join(getDataDir(), 'expansions');
  writeSyntheticCore(dir);
  // A supplement next to the synthetic Core
  fs.writeFileSync(path.join(dir, 'example-speed.json'), JSON.stringify({ cyberware: [
    cw(NERVE, 'Always-on Speedware. [EXAMPLE] Adds +4 to any Initiative Roll.'),
    cw(COIL, 'Speedware. [EXAMPLE] When activated, adds +7 to Initiative Rolls for 2 Rounds, with a three hour cooldown.'),
    cw(VAGUE, 'Speedware. [EXAMPLE] When activated, adds +7 to Initiative Rolls for a while.'),
  ] }));
  gameDataService.reloadGameData();
});

const file = (id: string) => {
  if (!isValidUUID(id)) throw new Error('campaign id must be a UUID');
  return path.join(getDataDir(), 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- id checked by isValidUUID above
};
const world = (id: string) => JSON.parse(fs.readFileSync(file(id), 'utf8')) as WorldState;

/** A campaign whose character has a Neural Link and these pieces installed. */
async function scene(...names: string[]) {
  const id = (await request(app).post('/api/campaigns').send({ name: '[EXAMPLE] Speed', tone: 'gritty' })).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [], death_save: 6, critical_injuries: [],
  } as never);
  const character = (db.getDatabase().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(id) as { id: string }).id;
  inventoryService.adjustBalance(character, 5000, 'test funds');
  installKit(db, character); // a Neural Link and Interface Plugs
  const buy = (name: string) => inventoryService.checkout(character, [{ itemKey: `cyberware:${name.toLowerCase()}`, quantity: 1 }], 'street').items[0].id;
  const install = (item: string) => request(app).post(`/api/inventory/${character}/cyberware/${item}/install`).send({});
  const items: string[] = [];
  for (const name of names) {
    const item = buy(name);
    const res = await install(item);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    items.push(item);
  }
  return { id, character, items, buy, install };
}
const activate = (id: string) => request(app).post('/api/game/speedware').send({ campaign_id: id });
const status = async (id: string) => (await request(app).get(`/api/game/combat-status/${id}`)).body;
const startFight = async (id: string) => {
  await request(app).post('/api/game/encounter').send({ campaign_id: id });
  await request(app).post(`/api/game/encounter/${id}/combatants`).send({ name: '[EXAMPLE] Ganger', stats: { REF: 6, DEX: 6 }, hp_max: 30 });
};
const rollInitiative = async (id: string) => {
  const res = await request(app).post(`/api/game/encounter/${id}/initiative`).send({});
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.encounter as EncounterView;
};
const termsOf = (e: EncounterView, kind: 'player' | 'npc') => e.combatants.find((c) => c.kind === kind)!.initiative_roll!.applied_modifiers;
const next = async (id: string) => {
  const e = (await request(app).get(`/api/game/encounter/${id}`)).body.encounter as EncounterView;
  const res = await request(app).post(`/api/game/encounter/${id}/next-turn`).send({ expected_active_id: e.active_combatant_id, expected_version: e.turn_version });
  expect(res.status).toBe(200);
  return res.body.encounter as EncounterView;
};
const refused = async (id: string, error: string) => {
  const before = world(id);
  const res = await activate(id);
  expect([res.status, res.body]).toEqual([409, { error }]);
  expect(world(id)).toEqual(before);
};

describe('always-on Speedware', () => {
  it('adds a named term to the player\'s Initiative only', async () => {
    const s = await scene(NERVE);
    expect((await status(s.id)).speedware).toEqual({ name: NERVE, kind: 'always_on', bonus: 4, active: true, cooldown_hours: 0 });
    await refused(s.id, SPEEDWARE_ERRORS.ALWAYS_ON);
    await startFight(s.id);
    const e = await rollInitiative(s.id);
    expect(termsOf(e, 'player')).toEqual([{ source: 'cyberware', label: NERVE, value: 4 }]);
    expect(termsOf(e, 'npc')).toEqual([]);
    const { initiative, initiative_roll: r } = e.combatants.find((c) => c.kind === 'player')!;
    expect(initiative).toBe(8 + 4 + r!.d10 + (r!.exploding_d10 ?? 0) - (r!.penalty_d10 ?? 0));
  });

  it('gives nothing destroyed, uninstalled or without a character', async () => {
    const s = await scene(NERVE);
    expect((await request(app).post(`/api/inventory/${s.character}/cyberware/${s.items[0]}/destroy`).send({})).status).toBe(200);
    expect((await status(s.id)).speedware).toBeNull();
    const t = await scene(NERVE);
    expect((await request(app).post(`/api/inventory/${t.character}/cyberware/${t.items[0]}/uninstall`).send({})).status).toBe(200);
    expect((await status(t.id)).speedware).toBeNull();
    await refused(t.id, SPEEDWARE_ERRORS.NONE);
    await startFight(t.id);
    expect(termsOf(await rollInitiative(t.id), 'player')).toEqual([]);
  });

  it('a second piece of any kind is refused, and can go in once the first is out', async () => {
    const s = await scene(NERVE);
    const coil = s.buy(COIL);
    const res = await s.install(coil);
    expect([res.status, res.body.error]).toEqual([400, SPEEDWARE_LIMIT_TEXT]);
    await request(app).post(`/api/inventory/${s.character}/cyberware/${s.items[0]}/uninstall`).send({});
    expect((await s.install(coil)).status).toBe(200);
  });
});

describe('activated Speedware', () => {
  it('counts only for Initiative rolled while it is on, then cools down by the hours that pass', async () => {
    const s = await scene(COIL);
    await startFight(s.id);
    expect(termsOf(await rollInitiative(s.id), 'player')).toEqual([]);
    await request(app).post(`/api/game/encounter/${s.id}/end`).send({});

    const res = await activate(s.id);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ speedware: { name: COIL, kind: 'activated', bonus: 7, active: true, cooldown_hours: 3 }, netrun_state: null });
    await refused(s.id, SPEEDWARE_ERRORS.ACTIVE);

    await startFight(s.id);
    expect(termsOf(await rollInitiative(s.id), 'player')).toEqual([{ source: 'cyberware', label: COIL, value: 7 }]);
    expect((await status(s.id)).speedware).toMatchObject({ active: true, last_round: 2 });
    let e = await next(s.id);
    while (e.round! < 3) e = await next(s.id);
    expect((await status(s.id)).speedware).toEqual({ name: COIL, kind: 'activated', bonus: 7, active: false, cooldown_hours: 3 });
    expect(world(s.id).speedware).toEqual({ item_id: s.items[0], cooldown_hours: 3 });
    await request(app).post(`/api/game/encounter/${s.id}/end`).send({});
    await refused(s.id, SPEEDWARE_ERRORS.COOLDOWN);

    const pass = (hours: number) => request(app).post('/api/game/pass-time').send({ campaign_id: s.id, hours });
    await pass(2);
    await refused(s.id, SPEEDWARE_ERRORS.COOLDOWN);
    await pass(1);
    expect(world(s.id)).not.toHaveProperty('speedware');
    expect((await activate(s.id)).status).toBe(200);
  });

  it('is off when the fight ends', async () => {
    const s = await scene(COIL);
    await activate(s.id);
    await startFight(s.id);
    await rollInitiative(s.id);
    await request(app).post(`/api/game/encounter/${s.id}/end`).send({});
    expect((await status(s.id)).speedware).toMatchObject({ active: false, cooldown_hours: 3 });
  });

  it('a text that does not say how long gives nothing and is never guessed', async () => {
    const s = await scene(VAGUE);
    expect((await status(s.id)).speedware).toEqual({ name: VAGUE, kind: 'unreadable', active: false, cooldown_hours: 0 });
    await refused(s.id, SPEEDWARE_ERRORS.UNREADABLE);
  });

  it('takes the Meat Action of a jacked-in runner; after a NET Action it is refused', async () => {
    const s = await scene(COIL);
    inventoryService.checkout(s.character, [{ itemKey: `programs:${SYN_PROGRAM_CYBERDECK.name}`, quantity: 1 }], 'street');
    await netrunningService.saveArchitecture(s.id, 'net', [{ level: '0', floor_type: 'empty', ice: [] }]);
    const jacked = await request(app).post(`/api/netrunning/jack-in/${s.id}`).send({ architectureId: 'net' });
    expect(jacked.status, JSON.stringify(jacked.body)).toBe(200);
    await refused(s.id, NETRUN_ERRORS.NET_TAKEN);
    await request(app).post(`/api/netrunning/turn/end/${s.id}`).send({});
    const res = await activate(s.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.netrun_state).toMatchObject({ turn_action: 'meat', net_actions_remaining: 0 });
    await expect(netrunningService.useAbility(s.id, 'cloak')).rejects.toThrow(NETRUN_ERRORS.MEAT_TAKEN);
  });

  it('its cooldown goes with the character', async () => {
    const s = await scene(COIL);
    await activate(s.id);
    await campaignManager.assignCharacter(s.id, { name: '[EXAMPLE] W', role: 'Solo', ...legalBuild(), cyberware: [], gear: [], weapons: [] } as never);
    expect(world(s.id)).not.toHaveProperty('speedware');
  });
});

describe('requests', () => {
  it('a client cannot send the term itself, and a bad campaign is refused', async () => {
    const s = await scene();
    await startFight(s.id);
    const res = await request(app).post(`/api/game/encounter/${s.id}/initiative`).send({ modifiers: [{ source: 'cyberware', label: 'x', value: 4 }] });
    expect(res.status).toBe(400);
    expect((await request(app).post('/api/game/speedware').send({ campaign_id: '../x' })).status).toBe(400);
  });

  it('the GM reads what it does now', async () => {
    const s = await scene(NERVE);
    const session = (await request(app).post('/api/sessions/start').send({ campaign_id: s.id })).body.id as string;
    vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
    vi.spyOn(llmClient, 'completeStream').mockImplementation((_s, _u, onChunk) => ({
      promise: new Promise((resolve) => { setImmediate(() => { onChunk('ok'); resolve({ inputTokens: 1, outputTokens: 1 }); }); }), abort: vi.fn(),
    }));
    const prompt = vi.spyOn(chatService, 'buildSystemPrompt');
    await request(app).post(`/api/chat/${s.id}/message`).send({ session_id: session, content: 'I look around.' });
    expect(JSON.parse(prompt.mock.calls[0][3] as string)).toMatchObject({ character: { speedware: { name: NERVE, bonus: 4, active: true } } });
  });
});
