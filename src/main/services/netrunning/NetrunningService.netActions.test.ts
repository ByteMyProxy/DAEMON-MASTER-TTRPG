// #561: Interface rank from the sheet, the jack-in kit, and the NET Action budget (Core PDF p.33, p.148, p.197-199).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { NetrunningService } from './NetrunningService.js';
import { seesItComing, installKit } from './__fixtures__/dive.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import type { LLMClient } from '../llm/LLMClient.js';
import { writeJsonAtomic, readJson } from '../../utils/json.js';
import { NETRUN_ERRORS, netActionsForRank } from '../../../shared/netrunning/rules.js';
import { SYN_PROGRAM_ATTACKER_SIMPLE, SYN_PROGRAM_CYBERDECK, synIceNodeStats, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { WorldState } from '../../../shared/types/session.js';

let dir: string;
let db: DatabaseService;
let campaigns: CampaignManager;
let service: NetrunningService;
const llm = { complete: vi.fn(), parseJSON: JSON.parse, getProvider: () => 'cli' as const } as unknown as LLMClient;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'net-actions-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  campaigns = new CampaignManager(db, dir);
  writeSyntheticCore(path.join(dir, 'expansions'));
  const gds = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
  gds.init();
  service = new NetrunningService(db, campaigns, llm, gds, dir);
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const wsPath = (id: string) => path.join(dir, 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
const run = async (id: string) => (await readJson<WorldState>(wsPath(id), {} as WorldState, dir)).netrun_state;

/** A campaign with a character row (sheet, kit, deck) and one architecture with a wisp on floor 0. */
async function campaign(sheet: Record<string, unknown> = {}, opts: { without?: string[]; deck?: boolean } = {}) {
  const c = await campaigns.create({ name: '[EXAMPLE] Run', tone: 'gritty' });
  const charId = randomUUID();
  const now = new Date().toISOString();
  const data = { name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4, ...sheet };
  db.getDatabase().prepare('INSERT INTO characters (id, name, role, data, campaign_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(charId, data.name, data.role, JSON.stringify(data), c.id, now, now);
  installKit(db, charId, opts.without);
  if (opts.deck !== false) {
    db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, ?, ?, 'programs', '{}', 1, NULL, ?, 1, NULL)`).run(randomUUID(), charId, `programs:${SYN_PROGRAM_CYBERDECK.name}`, SYN_PROGRAM_CYBERDECK.name, now);
  }
  await service.saveArchitecture(c.id, 'net', [
    { level: '0', floor_type: 'black_ice', ice: [{ name: 'Wisp', type: 'wisp', status: 'active', ...synIceNodeStats('wisp') }] },
    { level: '1', floor_type: 'empty', ice: [] },
  ]);
  return { id: c.id, charId };
}
const setRemaining = async (id: string, n: number) => {
  const ws = await readJson<WorldState>(wsPath(id), {} as WorldState, dir);
  ws.netrun_state!.net_actions_remaining = n;
  await writeJsonAtomic(wsPath(id), ws, dir);
};
const refused = (p: Promise<unknown>, message: string) => expect(p).rejects.toMatchObject({ statusCode: 409, message });

describe('NET Actions per Turn', () => {
  it('follows the rank bands', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(netActionsForRank)).toEqual([2, 2, 2, 3, 3, 3, 4, 4, 4, 5]);
  });

  it.each([[3, 2], [4, 3], [10, 5]])('jack-in at rank %i: %i per Turn, one spent on Jack In', async (rank, perTurn) => {
    const { id } = await campaign({ role_ability_rank: rank });
    expect(await service.jackIn(id, 'net')).toMatchObject({ interface_rank: rank, net_actions_per_turn: perTurn, net_actions_remaining: perTurn - 1 });
  });
});

describe('who can jack in', () => {
  it.each([
    ['another Role', { role: 'Solo' }, {}, NETRUN_ERRORS.NOT_NETRUNNER],
    ['no rank', { role_ability_rank: undefined }, {}, NETRUN_ERRORS.RANK_MISSING],
    ['a rank out of range', { role_ability_rank: 11 }, {}, NETRUN_ERRORS.RANK_MISSING],
    ['no Neural Link', {}, { without: ['Neural Link'] }, NETRUN_ERRORS.NO_NEURAL_LINK],
    ['no Interface Plugs', {}, { without: ['Interface Plugs'] }, NETRUN_ERRORS.NO_PLUGS],
    ['no cyberdeck', {}, { deck: false }, NETRUN_ERRORS.NO_DECK],
  ])('%s is refused and nothing is written', async (_name, sheet, opts, message) => {
    const { id } = await campaign(sheet, opts);
    await refused(service.jackIn(id, 'net'), message);
    expect(await run(id)).toBeUndefined();
  });

  it('an uninstalled Neural Link does not count', async () => {
    const { id, charId } = await campaign();
    db.getDatabase().prepare("UPDATE character_inventory SET equipped = 0 WHERE character_id = ? AND item_name = 'Neural Link'").run(charId);
    await refused(service.jackIn(id, 'net'), NETRUN_ERRORS.NO_NEURAL_LINK);
  });

  it('the Cyberarm deck option alone is no deck: the book has the user bring the cyberdeck (Core PDF p.364)', async () => {
    const { id, charId } = await campaign({}, { deck: false });
    db.getDatabase().prepare(`INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, 'cyberware:Cyberdeck', 'Cyberdeck', 'cyberware', '{}', 1, NULL, '2026-01-01', 1, 'left')`).run(randomUUID(), charId);
    await refused(service.jackIn(id, 'net'), NETRUN_ERRORS.NO_DECK);
  });

  it('a campaign without a character row: Role and rank still count, the kit cannot be checked', async () => {
    const { id, charId } = await campaign();
    db.getDatabase().prepare('DELETE FROM characters WHERE id = ?').run(charId);
    const sheet = async (character: Record<string, unknown>) => {
      const ws = await readJson<WorldState>(wsPath(id), {} as WorldState, dir);
      await writeJsonAtomic(wsPath(id), { ...ws, character }, dir);
    };
    await sheet({ name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 7 });
    await refused(service.jackIn(id, 'net'), NETRUN_ERRORS.NOT_NETRUNNER);
    await sheet({ name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 7 });
    expect(await service.jackIn(id, 'net')).toMatchObject({ interface_rank: 7, net_actions_per_turn: 4 });
  });

  it('without goggles the run is flagged: blind in Meatspace', async () => {
    const seeing = await campaign();
    expect((await service.jackIn(seeing.id, 'net')).blind_in_meatspace).toBeUndefined();
    const blind = await campaign({}, { without: ['Virtuality Goggles'] });
    expect((await service.jackIn(blind.id, 'net')).blind_in_meatspace).toBe(true);
    expect((await service.getNetrunStatus(blind.id))?.blind_in_meatspace).toBe(true);
  });

  it('a second jack-in during a run is refused, so it never refills the budget', async () => {
    const { id } = await campaign();
    await service.jackIn(id, 'net');
    await setRemaining(id, 0);
    await refused(service.jackIn(id, 'net'), NETRUN_ERRORS.ALREADY_IN);
    expect((await run(id))?.net_actions_remaining).toBe(0);
  });
});

describe('every NET Action spends one and is refused at zero', () => {
  const booster = { name: '[EXAMPLE] Boost', type: 'booster' as const, active: false, status: 'ready' as const };
  const attacker = { name: SYN_PROGRAM_ATTACKER_SIMPLE.name, type: 'attacker' as const, active: false, status: 'ready' as const };
  const actions: [string, (id: string) => Promise<unknown>][] = [
    ['attack with a program', (id) => service.attackICE(id, { name: attacker.name })],
    ['Zap', (id) => service.attackICE(id, 'zap')],
    ['slide', (id) => service.slidePastICE(id, {}, seesItComing())],
    ...['interface_check', 'backdoor', 'eye-dee', 'virus', 'pathfinder', 'cloak', 'control']
      .map((a): [string, (id: string) => Promise<unknown>] => [a, (id) => service.resolveInterfaceAbility(id, a, 12, 10)]),
    ['activate a program', (id) => service.rezzProgram(id, { name: booster.name })],
    ['safe Jack Out', (id) => service.jackOutSafe(id)],
  ];
  const ready = async (remaining: number) => {
    const { id } = await campaign();
    await service.jackIn(id, 'net');
    const ws = await readJson<WorldState>(wsPath(id), {} as WorldState, dir);
    ws.netrun_state!.programs = [booster, attacker];
    ws.netrun_state!.net_actions_remaining = remaining;
    await writeJsonAtomic(wsPath(id), ws, dir);
    return id;
  };

  it.each(actions)('%s', async (_name, act) => {
    const one = await ready(1);
    await act(one);
    expect((await run(one))?.net_actions_remaining).toBe(0);

    const none = await ready(0);
    const before = await run(none);
    await refused(act(none), NETRUN_ERRORS.NO_NET_ACTIONS);
    expect(await run(none)).toEqual(before);
  });

  it('an unsafe Jack Out is free', async () => {
    const id = await ready(0);
    expect((await service.jackOutUnsafe(id)).active).toBe(false);
  });
});
