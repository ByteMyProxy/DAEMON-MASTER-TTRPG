// #634: a stock opponent as an NPC of the campaign and as a combatant, through the real app and SQLite. Invented data only.
import path from 'path';
import request from 'supertest';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { app, campaignManager, chatService, db, encounterService, gameDataService, llmClient } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { NPC_ROLE_ERRORS } from '../../shared/data/npcRole.js';
import { heldItems } from '../../renderer/pages/combatHelpers.js';
import { blockCatalog } from '../services/blockCatalog.js';
import { AIM_ERRORS } from '../../shared/combat/aimedShot.js';
import { STAT_BLOCK_ERRORS, npcTemplates } from '../../shared/combat/statBlocks.js';
import { SYN_STAT_BLOCKS, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import type { CombatantView, EncounterView } from '../../shared/types/combat.js';

beforeAll(() => { writeSyntheticCore(path.join(getDataDir(), 'expansions')); gameDataService.reloadGameData(); });
const [ROWDY, CAPTAIN, GHOST] = SYN_STAT_BLOCKS;
const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: any }>(res: T, status = 200): T => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res; };
const no = async (res: PromiseLike<{ status: number; body: { error?: string } }>, text: string, status = 409) => { const r = await res; expect([r.status, r.body.error]).toEqual([status, text]); };

async function scene(fight = true) {
  const id = ok(await post('/api/campaigns', { name: '[EXAMPLE] Stock', tone: 'gritty' }), 201).body.id as string;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 8, MOVE: 5, BODY: 6, EMP: 5 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, death_save: 6, critical_injuries: [], skills: [],
  } as never);
  if (fight) ok(await post('/api/game/encounter', { campaign_id: id }), 201);
  const at = `/api/game/encounter/${id}`;
  const npc = (body: object) => post(`/api/campaigns/${id}/npcs`, { name: 'Old Bo', relationship: 'hostile', first_met: 'here', ...body });
  const add = (body: object) => post(`${at}/combatants/from-block`, body);
  const view = async () => ok(await request(app).get(at)).body.encounter as EncounterView;
  return { id, at, npc, add, view };
}

describe('an NPC from a stat block', () => {
  it('has the block’s numbers, its Role where one is printed, and keeps the rest', async () => {
    const s = await scene(false);
    const made = ok(await s.npc({ from_block: 'Wire Ghost', stats: null, skills: null, role: null }), 201).body;
    expect(made).toMatchObject({
      name: 'Old Bo', role: 'Netrunner', role_ability_rank: 5, stats: GHOST.stats, skills: { 'Signal Reading': 6, 'Tide Tables': 2 },
      stat_block: { block: 'Wire Ghost', tier: 'lieutenant', hp: GHOST.hp, armor: GHOST.armor, weapons: GHOST.weapons, programs: GHOST.programs, gear: GHOST.gear },
    });
    expect(ok(await s.npc({ from_block: 'dock rowdy' }), 201).body).toMatchObject({ role: null, role_ability_rank: null });
    expect(ok(await s.npc({}), 201).body.stat_block).toBeNull();
    const list = ok(await request(app).get(`/api/campaigns/${s.id}/npcs`)).body;
    expect((Array.isArray(list) ? list : list.npcs).filter((n: { stat_block: unknown }) => n.stat_block)).toHaveLength(2);
  });

  it('takes no typed numbers next to a block, no unknown block, and a block only when it is made', async () => {
    const s = await scene(false);
    for (const typed of [{ stats: { REF: 9 } }, { skills: {} }, { role: 'Solo' }, { role: 'Solo', role_ability_rank: 4 }, { role_ability_rank: 4 }]) await no(s.npc({ from_block: 'Dock Rowdy', ...typed }), STAT_BLOCK_ERRORS.TYPED, 400);
    await no(s.npc({ from_block: 'Nobody' }), STAT_BLOCK_ERRORS.UNKNOWN);
    await no(s.npc({ from_block: '__proto__' }), STAT_BLOCK_ERRORS.UNKNOWN);
    expect((await s.npc({ from_block: 7 })).status).toBe(400);
    expect((await s.npc({ stat_block: { hp: 999 } })).status).toBe(400);
    const plain = ok(await s.npc({}), 201).body.id as string;
    for (const body of [{ from_block: 'Dock Rowdy' }, { stat_block: {} }]) expect((await request(app).patch(`/api/campaigns/${s.id}/npcs/${plain}`).send(body)).status).toBe(400);
    expect(db.getDatabase().prepare('SELECT COUNT(*) FROM npcs WHERE campaign_id = ?').pluck().get(s.id)).toBe(1);
    expect(NPC_ROLE_ERRORS.NO_ROLE).not.toBe(STAT_BLOCK_ERRORS.TYPED);
  });
});

describe('a combatant from a stat block', () => {
  const sp = (n: number) => ({ current: n, max: n });
  it('stands on the board with everything the block says, and the next one of a kind gets a number', async () => {
    const s = await scene();
    const { combatant, unread } = ok(await s.add({ block: 'Rust Captain' }), 201).body as { combatant: CombatantView; unread: string[] };
    expect(combatant).toMatchObject({
      name: 'Rust Captain', stats: CAPTAIN.stats, skills: { 'Zero-G Grappling': 5, 'Tide Tables (Your Home)': 5 }, hp: sp(41), armor: { head: sp(12), body: sp(11) }, armor_penalty: -2,
      shield: { current: 12, max: 12, in_hand: true }, weapons: { ranged: { quality: 'standard', name: 'Training Sidearm' }, melee: { quality: 'standard', name: 'Practice Cleaver' } },
    });
    expect(unread).toEqual([]);
    expect(ok(await s.add({ block: 'Dock Rowdy' }), 201).body.combatant.weapons.ranged).toMatchObject({ quality: 'poor', name: 'Training Sidearm' });
    expect(ok(await s.add({ block: 'Dock Rowdy' }), 201).body.combatant.name).toBe('Dock Rowdy 2');
    expect(ok(await s.add({ block: 'Dock Rowdy', name: 'Boss Bo' }), 201).body.combatant.name).toBe('Boss Bo');
    expect(ok(await s.add({ block: 'Wire Ghost' }), 201).body.combatant.weapons.melee).toMatchObject({ none: true });
    expect(ok(await s.add({ block: 'Tall Order' }), 201).body.unread).toEqual(['EMP 0', 'Tide Tables 3', 'Claw Arm']);
  });

  it('a melee weapon somebody is given ends “none”, a standard one too; another edit does not', async () => {
    const s = await scene();
    const id = ok(await s.add({ block: 'Wire Ghost' }), 201).body.combatant.id as string;
    const patch = async (body: object) => ok(await request(app).patch(`${s.at}/combatants/${id}`).send(body)).body.combatant.weapons.melee;
    expect(await patch({ hp_current: 3 })).toHaveProperty('none', true);
    expect(await patch({ weapon_quality: { ranged: 'poor' } })).toHaveProperty('none', true);
    expect(await patch({ weapon_quality: { melee: 'standard' } })).toEqual({ quality: 'standard', jammed: false });
  });

  it('so does the name of one they are seen with; a weapon nobody has is neither shot out of a hand nor taken', async () => {
    const s = await scene();
    const ghost = ok(await s.add({ block: 'Wire Ghost' }), 201).body.combatant as CombatantView;
    const you = (await s.view()).combatants.find((c) => c.kind === 'player')!.id;
    await no(post('/api/game/attack', { campaign_id: s.id, encounter_id: (await s.view()).id, attacker_id: you, target_id: ghost.id, attack_kind: 'melee', in_reach: true, weapon_damage: '2d6', location: 'held_item', held_item: 'melee' }), AIM_ERRORS.NOT_HELD);
    expect(heldItems(ghost, null).map((i) => i.value)).toEqual(['ranged']);
    const grab = await post('/api/game/grab', { campaign_id: s.id, attacker_id: you, target_id: ghost.id, in_reach: true, goal: 'take', item: 'melee' });
    expect(grab.status).toBe(409);
    encounterService.rememberWeapon(s.id, ghost.id, 'melee', 'Practice Baton');
    expect((await s.view()).combatants.find((c) => c.id === ghost.id)!.weapons!.melee).toEqual({ quality: 'standard', jammed: false, name: 'Practice Baton' });
  });

  it('Trauma Team can come in too', async () => {
    const s = await scene();
    const member = npcTemplates(blockCatalog(gameDataService)).at(-1)!;
    expect(ok(await s.add({ block: member.name }), 201).body.combatant).toMatchObject({ name: member.name, hp: sp(member.keep.hp), stats: member.row.stats, armor: { body: sp(member.keep.armor.body) } });
    expect(SYN_STAT_BLOCKS.map((b) => b.name)).not.toContain(member.name);
  });

  it('an NPC of the campaign comes in as they are now, once', async () => {
    const s = await scene();
    const bo = ok(await s.npc({ from_block: 'Dock Rowdy' }), 201).body.id as string;
    ok(await request(app).patch(`/api/campaigns/${s.id}/npcs/${bo}`).send({ stats: { ...ROWDY.stats, REF: 9 } }));
    const { combatant } = ok(await s.add({ npc_id: bo }), 201).body as { combatant: CombatantView };
    expect(combatant).toMatchObject({ name: 'Old Bo', npc_id: bo, stats: { REF: 9 }, hp: sp(26), weapons: { ranged: { quality: 'poor', name: 'Training Sidearm' } } });
    await no(s.add({ npc_id: bo }), STAT_BLOCK_ERRORS.IN_FIGHT);
    ok(await request(app).patch(`${s.at}/combatants/${combatant.id}`).send({ defeated: true }));
    ok(await s.add({ npc_id: bo }), 201);
  });

  it('refuses before anything is written', async () => {
    const s = await scene();
    const other = await scene();
    const plain = ok(await s.npc({}), 201).body.id as string;
    const foreign = ok(await other.npc({ from_block: 'Dock Rowdy' }), 201).body.id as string;
    await no(s.add({ block: 'Nobody' }), STAT_BLOCK_ERRORS.UNKNOWN);
    await no(s.add({ npc_id: plain }), STAT_BLOCK_ERRORS.NO_BLOCK);
    for (const bad of [{}, { block: 'Dock Rowdy', npc_id: plain }, { block: 'Dock Rowdy', hp_max: 200 }, { npc_id: 'nope' }]) expect((await s.add(bad)).status, JSON.stringify(bad)).toBe(400);
    expect((await s.add({ npc_id: foreign })).status).toBe(404);
    expect((await s.view()).combatants.filter((c) => c.kind === 'npc')).toEqual([]);
    const quiet = await scene(false);
    expect((await quiet.add({ block: 'Dock Rowdy' })).status).toBe(404);
  });

  it('once Initiative is rolled the new one rolls too', async () => {
    const s = await scene();
    ok(await s.add({ block: 'Dock Rowdy' }), 201);
    ok(await post(`${s.at}/initiative`));
    expect(ok(await s.add({ block: 'Rust Captain' }), 201).body.combatant.initiative).not.toBeNull();
  });
});

describe('the GM', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  it('reads a block only when the message is about one', async () => {
    const s = await scene(false);
    const session_id = ok(await post('/api/sessions/start', { campaign_id: s.id }), 201).body.id as string;
    vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
    vi.spyOn(llmClient, 'completeStream').mockImplementation((_s, _u, onChunk) => ({ promise: Promise.resolve().then(() => { onChunk('ok'); return { inputTokens: 1, outputTokens: 1 }; }), abort: vi.fn() }));
    const built = vi.spyOn(chatService, 'buildSystemPrompt');
    const world = async (content: string) => { await post(`/api/chat/${s.id}/message`, { session_id, content }); return JSON.parse(built.mock.lastCall![3] as string) as { stat_blocks?: { blocks?: { name: string }[]; names?: object; note: string } }; };
    expect((await world('I look around')).stat_blocks).toBeUndefined();
    expect((await world('A Dock Rowdy comes in')).stat_blocks!.blocks!.map((b) => b.name)).toEqual(['Dock Rowdy']);
    expect((await world('Which mooks are there?')).stat_blocks!.names).toHaveProperty('mook');
  });
});
