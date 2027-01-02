// #635: whole groups come into the running fight, through the real app and SQLite. Every name and number here is invented.
import path from 'path';
import request from 'supertest';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { app, campaignManager, chatService, combatService, db, encounterService, gameDataService, llmClient, netrunningService } from '../../server.js';
import { getDataDir } from '../../utils/dataDir.js';
import { ENCOUNTER_ERRORS } from '../../../shared/combat/combatants.js';
import type { GroupSpec } from '../../../shared/combat/encounterGroup.js';
import { STAT_BLOCK_ERRORS } from '../../../shared/combat/statBlocks.js';
import { writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { EncounterView } from '../../../shared/types/combat.js';

beforeAll(() => { writeSyntheticCore(path.join(getDataDir(), 'expansions')); gameDataService.reloadGameData(); });
afterEach(() => { vi.restoreAllMocks(); });
const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: any }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const V = (name: string, stats: object = {}) => ({
  name, role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 8, MOVE: 5, BODY: 6, EMP: 5, ...stats },
  hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, death_save: 6, critical_injuries: [], skills: [],
}) as never;

async function scene(fight = true) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Groups', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, V('[EXAMPLE] V'));
  if (fight) ok(await post('/api/game/encounter', { campaign_id: id }), 201);
  const view = async () => ok(await request(app).get(`/api/game/encounter/${id}`)).body.encounter as EncounterView;
  const add = (...specs: GroupSpec[]) => netrunningService.withTurn(id, () => combatService.addGroups(id, specs));
  const npcs = async () => (await view()).combatants.filter((c) => c.kind === 'npc').map((c) => c.name);
  return { id, view, add, npcs };
}
const ROWDIES: GroupSpec = { block: 'Dock Rowdy', name: 'Pier Gang', changes: [{ kind: 'replace', item: 'Practice Baton', with: 'Practice Cleaver' }, { kind: 'note', text: 'feel no pain' }], size: { per_player: 1, plus: 2 } };

describe('groups for the running fight', () => {
  it('are rows like any other, with the numbers of the changed block, and the fight remembers them', async () => {
    const s = await scene();
    const { groups } = await s.add(ROWDIES, { block: 'Rust Captain', size: { per_player: 0.5 } });
    expect(groups.map((g) => [g.name, g.block, g.changes, g.left_to_gm, g.combatants.map((c) => c.name)])).toEqual([
      ['Pier Gang', 'Dock Rowdy', ['Replace Practice Baton with Practice Cleaver'], ['feel no pain'], ['Pier Gang', 'Pier Gang 2', 'Pier Gang 3']],
      ['Rust Captain', 'Rust Captain', [], [], ['Rust Captain']],
    ]);
    const rows = (await s.view()).combatants.filter((c) => c.kind === 'npc');
    expect(rows).toHaveLength(4);
    for (const c of rows.slice(0, 3)) expect(c).toMatchObject({ hp: { current: 26, max: 26 }, armor: { body: { current: 7, max: 7 } }, weapons: { ranged: { quality: 'poor' }, melee: { name: 'Practice Cleaver' } } });
    expect(encounterService.npcGroups(s.id).map((g) => g.members)).toEqual([rows.slice(0, 3).map((c) => c.id), [rows[3].id]]);
    expect(JSON.stringify(await s.view())).not.toContain('feel no pain'); // the players' view does not have it
  });

  it('go on with the numbers of those who are there', async () => {
    const s = await scene();
    await s.add({ block: 'Dock Rowdy', size: { count: 2 } });
    await s.add({ block: 'Dock Rowdy', size: { count: 1 } });
    expect(await s.npcs()).toEqual(['Dock Rowdy', 'Dock Rowdy 2', 'Dock Rowdy 3']);
    expect(encounterService.npcGroups(s.id)).toHaveLength(2);
  });

  it('roll Initiative when it is rolled', async () => {
    const s = await scene();
    ok(await post(`/api/game/encounter/${s.id}/initiative`));
    await s.add(ROWDIES);
    const view = await s.view();
    expect(view.combatants.every((c) => c.initiative !== null)).toBe(true);
    expect(view.order).toHaveLength(4);
  });

  it('come all or not at all', async () => {
    const s = await scene();
    const no = async (specs: GroupSpec[], text: string) => { await expect(s.add(...specs)).rejects.toThrow(text); expect(await s.npcs()).toEqual([]); expect(encounterService.npcGroups(s.id)).toEqual([]); };
    await no([ROWDIES, { block: 'Nobody', size: { count: 1 } }], STAT_BLOCK_ERRORS.UNKNOWN);
    await no([{ ...ROWDIES, size: { count: 30 } }], ENCOUNTER_ERRORS.ENCOUNTER_FULL); // the player's row counts
    await no([{ ...ROWDIES, size: { count: 15 } }, { ...ROWDIES, size: { count: 15 } }], ENCOUNTER_ERRORS.ENCOUNTER_FULL);
    for (const n of [NaN, 1e9, 1.5, Infinity, 0, -5, 0.5, -Infinity]) await no([{ ...ROWDIES, size: { count: n } }], STAT_BLOCK_ERRORS.INVALID);
    for (const plus of [NaN, 1.5]) await no([{ ...ROWDIES, size: { per_player: 1, plus } }], STAT_BLOCK_ERRORS.INVALID);
    await no(Array(31).fill({ block: 'Dock Rowdy', size: { count: 1 } }), STAT_BLOCK_ERRORS.INVALID);
    await no([], STAT_BLOCK_ERRORS.INVALID);
    await no([{ ...ROWDIES, changes: Array(21).fill({ kind: 'note', text: 'x' }) }], STAT_BLOCK_ERRORS.INVALID);
    ok(await post(`/api/game/encounter/${s.id}/initiative`));
    const real = encounterService.addNpc.bind(encounterService);
    let calls = 0;
    vi.spyOn(encounterService, 'addNpc').mockImplementation((...a) => { if (++calls === 3) throw new Error('disk'); return real(...a); });
    await no([ROWDIES], 'disk');
    const quiet = await scene(false);
    await expect(quiet.add(ROWDIES)).rejects.toThrow('Encounter not found');
  });

  it('fill the tracker to the last place, the defeated included', async () => {
    const s = await scene();
    const { groups } = await s.add({ block: 'Dock Rowdy', size: { count: 29 } });
    ok(await request(app).patch(`/api/game/encounter/${s.id}/combatants/${groups[0].combatants[0].id}`).send({ defeated: true }));
    expect((await s.view()).combatants).toHaveLength(30);
    await expect(s.add({ block: 'Dock Rowdy', size: { count: 1 } })).rejects.toThrow(ENCOUNTER_ERRORS.ENCOUNTER_FULL);
  });

  it('a group is forgotten with its last row, and a column that cannot be read is none', async () => {
    const s = await scene();
    const { groups } = await s.add({ block: 'Dock Rowdy', size: { count: 1 } });
    ok(await request(app).delete(`/api/game/encounter/${s.id}/combatants/${groups[0].combatants[0].id}`), 204);
    await s.add({ block: 'Wire Ghost', size: { count: 1 } });
    expect(encounterService.npcGroups(s.id).map((g) => g.block)).toEqual(['Wire Ghost']);
    db.getDatabase().prepare("UPDATE encounters SET npc_groups = '{oops' WHERE campaign_id = ?").run(s.id);
    expect(encounterService.npcGroups(s.id)).toEqual([]);
    await s.add({ block: 'Wire Ghost', size: { count: 1 } });
    expect(encounterService.npcGroups(s.id)).toHaveLength(1);
  });

  it('stay with another character, come back with a snapshot and go with an undone Turn', async () => {
    const s = await scene();
    ok(await post('/api/sessions/start', { campaign_id: s.id }), 201);
    await s.add(ROWDIES);
    const kept = encounterService.npcGroups(s.id);
    const file = ok(await post('/api/sessions/snapshots', { campaign_id: s.id, name: '[EXAMPLE] Pier' }), 201).body.id as string;
    await campaignManager.assignCharacter(s.id, V('[EXAMPLE] W'));
    expect(encounterService.npcGroups(s.id)).toEqual(kept);
    await s.add({ block: 'Wire Ghost', size: { count: 1 } });
    ok(await post(`/api/sessions/snapshots/${s.id}/${file}/restore`));
    expect(encounterService.npcGroups(s.id)).toEqual(kept);
    ok(await post(`/api/game/encounter/${s.id}/initiative`));
    await s.add({ block: 'Wire Ghost', size: { count: 1 } });
    expect(encounterService.npcGroups(s.id)).toHaveLength(2);
    const now = await s.view();
    ok(await post(`/api/game/encounter/${s.id}/undo`, { expected_active_id: now.active_combatant_id, expected_version: now.turn_version }));
    expect(encounterService.npcGroups(s.id)).toEqual(kept);
    expect(await s.npcs()).toHaveLength(3);
  });
});

describe('the GM', () => {
  it('reads who came, how many are there and what is different about them', async () => {
    const s = await scene();
    const session_id = ok(await post('/api/sessions/start', { campaign_id: s.id }), 201).body.id as string;
    vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
    vi.spyOn(llmClient, 'completeStream').mockImplementation((_s, _u, onChunk) => ({ promise: Promise.resolve().then(() => { onChunk('ok'); return { inputTokens: 1, outputTokens: 1 }; }), abort: vi.fn() }));
    const built = vi.spyOn(chatService, 'buildSystemPrompt');
    const combat = async () => { await post(`/api/chat/${s.id}/message`, { session_id, content: 'I look around' }); return (JSON.parse(built.mock.lastCall![3] as string) as { combat: Record<string, unknown> }).combat; };
    expect(await combat()).not.toHaveProperty('groups');
    const { groups } = await s.add(ROWDIES);
    ok(await request(app).delete(`/api/game/encounter/${s.id}/combatants/${groups[0].combatants[1].id}`), 204);
    expect(await combat()).toMatchObject({ time: 'Combat Time', groups: [{ name: 'Pier Gang', stat_block: 'Dock Rowdy', count: 2, members: ['Pier Gang', 'Pier Gang 3'], changes: ['Replace Practice Baton with Practice Cleaver'], left_to_gm: ['feel no pain'] }] });
  });
});
