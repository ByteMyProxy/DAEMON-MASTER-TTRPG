// #347: pursuing ICE binds to the node actually in play (active, by identity), not the first same-name node.
// Expected values are hand-written from the plan.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Ajv from 'ajv';
import { NetrunningService, ICE_NODE_ID_MISSING_ERROR } from './NetrunningService.js';
import { ConflictError } from '../../../shared/errors.js';
import { freshDive } from './__fixtures__/dive.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { LLMClient } from '../llm/LLMClient.js';
import { writeJsonAtomic } from '../../utils/json.js';
import fs from 'fs';
import path from 'path';
import type { WorldState } from '../../../shared/types/session.js';
import { WorldStateSchema } from '../../../shared/schemas/world-state.js';
import type { ICENode, NetFloor } from '../../../shared/types/netrun.js';
import { SYN_ICE, synIceNodeStats, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';

// #255: a fresh dir under this file's DATA_DIR per test, seeded with the synthetic Core catalog.
let TEST_DIR: string;

let db: DatabaseService;
let campaignManager: CampaignManager;
let service: NetrunningService;

const mockLLMClient = {
  complete: vi.fn(),
  parseJSON: (text: string) => JSON.parse(text),
  getProvider: () => 'cli' as const,
} as unknown as LLMClient;

async function createCampaign() {
  const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
  const wsPath = path.join(TEST_DIR, 'campaigns', campaign.id, 'world-state.json');
  const state: WorldState = {
    character: {
      name: 'V', role: 'Netrunner', role_ability_rank: 4,
      stats: { INT: 8, REF: 7, DEX: 6, COOL: 7, WILL: 8, LUCK: 5, MOVE: 6, BODY: 5, EMP: 6 },
      hp: { current: 35, max: 35 }, armor: { head: 7, body: 11 }, death_save: 0, critical_injuries: [],
    },
    npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} },
    corpo_heat: { level: 0, decay: 0.1, sources: [] },
  };
  await writeJsonAtomic(wsPath, state, TEST_DIR);
  return { campaign, wsPath };
}

function ice(name: string, type: ICENode['type'], status: ICENode['status']): ICENode {
  // The synthetic catalog stats for the type, so a dive's catalog normalisation keeps them.
  return { name, type, status, ...synIceNodeStats(type) };
}

/** Floor 0 (player) has no ICE; the given floors follow. Dives, then sets the pursuit list. */
async function startDive(extraFloors: ICENode[][], pursuing: string[]) {
  const { campaign, wsPath } = await createCampaign();
  const floors: NetFloor[] = [
    { level: '0', floor_type: 'black_ice', ice: [] },
    ...extraFloors.map((nodes, i) => ({ level: String(i + 1), floor_type: 'black_ice' as const, ice: nodes })),
  ];
  await service.saveArchitecture(campaign.id, 'test', floors);
  await freshDive(service, TEST_DIR, campaign.id, 'test');
  const read = () => JSON.parse(fs.readFileSync(wsPath, 'utf8'));
  const ws = read();
  ws.netrun_state.pursuing_ice = pursuing;
  fs.writeFileSync(wsPath, JSON.stringify(ws));
  return { campaign, read };
}

beforeEach(() => {
  TEST_DIR = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'netrunning-pursuit-'));
  db = new DatabaseService(path.join(TEST_DIR, 'test.sqlite'));
  campaignManager = new CampaignManager(db, TEST_DIR);
  writeSyntheticCore(path.join(TEST_DIR, 'expansions'));
  const gameDataService = new GameDataService(undefined, { expansionsDir: path.join(TEST_DIR, 'expansions') });
  gameDataService.init();
  service = new NetrunningService(db, campaignManager, mockLLMClient, gameDataService, TEST_DIR);
});

afterEach(() => {
  db.close();
  fs.rmSync(TEST_DIR, { recursive: true, force: true });
});

describe('ICE pursuit binding (#347)', () => {
  it('fallback encounter binds the active pursuing node, not a derezzed same-name node found first', async () => {
    const { campaign, read } = await startDive([[ice('Skunk', 'skunk', 'derezzed'), ice('Skunk', 'skunk', 'active')]], ['Skunk']);
    await service.resolveICEEncounter(campaign.id, 'damage', undefined, 3);
    const nodes = read().netrun_state.floors[1].ice;
    const rez = SYN_ICE.skunk.stats.rez;
    expect(nodes[0].rez.current).toBe(rez);
    expect(nodes[0].status).toBe('derezzed');
    expect(nodes[1].rez.current).toBe(rez - 3);
  });

  it('slide success relocates only the bound pursuer; a same-name node on another floor is untouched', async () => {
    const { campaign, read } = await startDive([[ice('Skunk', 'skunk', 'active')], [ice('Skunk', 'skunk', 'active')]], ['Skunk']);
    const res = await service.resolveICEEncounter(campaign.id, 'slide', undefined, 50, () => 1);
    expect(res.success).toBe(true);
    const floors = read().netrun_state.floors;
    expect(floors[0].ice.map((n: ICENode) => n.status)).toEqual(['bypassed']);
    expect(floors[1].ice).toEqual([]);
    expect(floors[2].ice.map((n: ICENode) => n.status)).toEqual(['active']);
  });

  it('end turn: a derezzed Skunk first in floor order does not silence an active pursuing Skunk', async () => {
    const { campaign } = await startDive([[ice('Skunk', 'skunk', 'derezzed'), ice('Skunk', 'skunk', 'active')]], ['Skunk']);
    const state = await service.endTurn(campaign.id);
    expect(state.encounter_log.some((l) => l.startsWith('PURSUIT ATTACK — Skunk'))).toBe(true);
  });

  it('end turn: a derezzed Giant first does not mask an active pursuing Giant (forced jack-out)', async () => {
    const { campaign } = await startDive([[ice('Giant', 'giant', 'derezzed'), ice('Giant', 'giant', 'active')]], ['Giant']);
    const state = await service.endTurn(campaign.id);
    expect(state.active).toBe(false);
  });
});

// #369: every ICE node has a stable id and a per-node `pursuing` flag; status-effect sources are node ids.
// Expected values are hand-written from the milestone (.omc/03_milestones/2026-11-29_issue-369-ralplan-review.md).
describe('ICE identity and pursuit (#369)', () => {
  type Ws = { netrun_state: { floors: Array<{ ice: Array<Record<string, unknown>> } & Record<string, unknown>> } & Record<string, unknown> } & Record<string, unknown>;
  type Netrun = { floors: NetFloor[] };

  const skunk = () => ice('Skunk', 'skunk', 'active');
  const nodesOf = (n: Netrun) => n.floors.flatMap((f) => f.ice);
  const pursuingIds = (n: Netrun) => nodesOf(n).filter((i) => i.pursuing === true).map((i) => i.id);

  /** Saves exactly the given floors (floor 0 first) as the architecture and starts a dive on floor 0. */
  async function startLayout(floors: ICENode[][]) {
    const { campaign, wsPath } = await createCampaign();
    await service.saveArchitecture(
      campaign.id,
      'test',
      floors.map((nodes, i) => ({ level: String(i), floor_type: 'black_ice' as const, ice: nodes })),
    );
    await freshDive(service, TEST_DIR, campaign.id, 'test');
    const read = (): Ws => JSON.parse(fs.readFileSync(wsPath, 'utf8'));
    const write = (ws: Ws) => fs.writeFileSync(wsPath, JSON.stringify(ws));
    return { id: campaign.id, read, write };
  }

  /** A genuine pre-#369 run state: stored nodes carry no id/pursuing, pursuit is the name list. */
  async function startLegacyDive(floors: ICENode[][], pursuing: unknown) {
    const ctx = await startLayout(floors);
    const ws = ctx.read();
    for (const f of ws.netrun_state.floors) {
      for (const n of f.ice) { delete n.id; delete n.pursuing; }
    }
    ws.netrun_state.pursuing_ice = pursuing;
    ctx.write(ws);
    return ctx;
  }

  /** Layout A: floor 0 holds two active Skunks, floor 1 is empty; the player moves up (production code flags them). */
  async function layoutA(extraEmptyFloors = 0) {
    const ctx = await startLayout([[skunk(), skunk()], [], ...Array.from({ length: extraEmptyFloors }, () => [])]);
    await service.moveFloor(ctx.id, 'up');
    return ctx;
  }

  function seedEffects(ctx: { read: () => Ws; write: (ws: Ws) => void }, effects: unknown[]) {
    const ws = ctx.read();
    ws.netrun_state.status_effects = effects;
    ctx.write(ws);
  }

  describe('pursuit', () => {
    it('P1: two same-name pursuers both attack at end turn, each with its own effect source', async () => {
      const ctx = await layoutA();
      const state = await service.endTurn(ctx.id);
      expect(state.encounter_log.filter((l) => l.startsWith('PURSUIT ATTACK — Skunk'))).toHaveLength(2);
      const slides = (ctx.read().netrun_state.status_effects as Array<{ type: string; source: string }>)
        .filter((e) => e.type === 'slide_penalty');
      expect(slides.map((e) => e.source)).toEqual(['ice-0-0', 'ice-0-1']);
    });

    it('P2: derezzing one pursuer leaves the other pursuing and safe jack-out blocked', async () => {
      const ctx = await layoutA();
      await service.resolveICEEncounter(ctx.id, 'damage', undefined, 50);
      const netrun = ctx.read().netrun_state as unknown as Netrun & { pursuing_ice: string[] };
      expect(netrun.floors[0].ice[0].status).toBe('derezzed');
      expect(netrun.floors[0].ice[1].pursuing).toBe(true);
      expect(netrun.pursuing_ice).toEqual(['Skunk']);
      await expect(service.jackOutSafe(ctx.id)).rejects.toThrow('Cannot safely jack out with pursuing ICE');
    });

    it('P3: moving away flags every active node left behind (one name per node)', async () => {
      const ctx = await layoutA();
      const netrun = ctx.read().netrun_state as unknown as Netrun & { pursuing_ice: string[]; encounter_log: string[] };
      expect(netrun.floors[0].ice.map((n) => n.pursuing)).toEqual([true, true]);
      expect(netrun.pursuing_ice).toEqual(['Skunk', 'Skunk']);
      expect(netrun.encounter_log[netrun.encounter_log.length - 1]).toBe('PURSUIT: Skunk, Skunk follows you to floor 1');
    });

    it('P3: navigateToFloor flags the same way', async () => {
      const ctx = await startLayout([[skunk(), skunk()], []]);
      const state = await service.navigateToFloor(ctx.id, 1);
      expect(pursuingIds(state)).toEqual(['ice-0-0', 'ice-0-1']);
      expect(state.pursuing_ice).toEqual(['Skunk', 'Skunk']);
      expect(state.encounter_log[state.encounter_log.length - 1]).toBe('PURSUIT: Skunk, Skunk follows you to floor 1');
      const stored = ctx.read().netrun_state as unknown as Netrun & { pursuing_ice: string[] };
      expect(pursuingIds(stored)).toEqual(['ice-0-0', 'ice-0-1']);
      expect(stored.pursuing_ice).toEqual(['Skunk', 'Skunk']);
    });

    it('P4: a successful slide relocates only the bound pursuer and ends only its pursuit', async () => {
      const ctx = await layoutA();
      const res = await service.resolveICEEncounter(ctx.id, 'slide', undefined, 50, () => 1);
      expect(res.success).toBe(true);
      const netrun = ctx.read().netrun_state as unknown as Netrun & { pursuing_ice: string[] };
      expect(netrun.floors[1].ice.map((n) => n.id)).toEqual(['ice-0-0']);
      expect(netrun.floors[1].ice[0].status).toBe('bypassed');
      expect(netrun.floors[1].ice[0].pursuing).not.toBe(true);
      expect(pursuingIds(netrun)).toEqual(['ice-0-1']);
      expect(netrun.pursuing_ice).toEqual(['Skunk']);
    });

    it('P5: with two pursuing Giants, derezzing one still lets the other force the jack-out', async () => {
      const ctx = await startLayout([[ice('Giant', 'giant', 'active'), ice('Giant', 'giant', 'active')], []]);
      await service.moveFloor(ctx.id, 'up');
      await service.resolveICEEncounter(ctx.id, 'damage', undefined, 50);
      const state = await service.endTurn(ctx.id);
      expect(state.active).toBe(false);
    });

    it('P6: two pursuing Hellhounds leave exactly one cyberdeck fire (no stacking, RAW)', async () => {
      const ctx = await startLayout([[ice('Hellhound', 'hellhound', 'active'), ice('Hellhound', 'hellhound', 'active')], []]);
      await service.moveFloor(ctx.id, 'up');
      const first = await service.endTurn(ctx.id);
      expect(first.turn_number).toBe(2);
      expect(first.encounter_log.filter((l) => l.startsWith('PURSUIT ATTACK — Hellhound'))).toHaveLength(2);
      expect(first.status_effects.filter((e) => e.type === 'cyberdeck_fire')).toHaveLength(1);
      const second = await service.endTurn(ctx.id);
      expect(second.turn_number).toBe(3);
      expect(second.status_effects.filter((e) => e.type === 'cyberdeck_fire')).toHaveLength(1);
    });
  });

  describe('status effects', () => {
    it('E1: derez clears only that node\'s effects and keeps its cyberdeck fire', async () => {
      const ctx = await layoutA();
      seedEffects(ctx, [
        { type: 'slide_penalty', value: 2, source: 'ice-0-0' },
        { type: 'slide_penalty', value: 2, source: 'ice-0-1' },
        { type: 'cyberdeck_fire', value: 2, source: 'ice-0-0' },
      ]);
      await service.resolveICEEncounter(ctx.id, 'damage', undefined, 50);
      expect(ctx.read().netrun_state.status_effects).toEqual([
        { type: 'slide_penalty', value: 2, source: 'ice-0-1' },
        { type: 'cyberdeck_fire', value: 2, source: 'ice-0-0' },
      ]);
    });

    it('E2: legacy name sources are matched exactly, not by prefix', async () => {
      const ctx = await startLegacyDive([[], [skunk()], [ice('Skunk-07', 'skunk', 'active')]], []);
      seedEffects(ctx, [
        { type: 'slide_penalty', value: 2, source: 'Skunk' },
        { type: 'slide_penalty', value: 2, source: 'Skunk-07' },
      ]);
      await service.moveFloor(ctx.id, 'up');
      await service.resolveICEEncounter(ctx.id, 'damage', undefined, 50);
      expect(ctx.read().netrun_state.status_effects).toEqual([
        { type: 'slide_penalty', value: 2, source: 'Skunk-07' },
      ]);
    });

    it('E3: legacy `Liche:STAT` sources are cleared by derezzing the Liche; another node\'s id source is kept', async () => {
      const ctx = await startLayout([[ice('Liche', 'liche', 'active')]]);
      seedEffects(ctx, [
        { type: 'stat_penalty', value: 3, source: 'Liche:INT' },
        { type: 'stat_penalty', value: 2, source: 'Liche:REF' },
        { type: 'stat_penalty', value: 4, source: 'ice-0-1:INT' },
      ]);
      await service.resolveICEEncounter(ctx.id, 'damage', undefined, 50);
      expect(ctx.read().netrun_state.status_effects).toEqual([
        { type: 'stat_penalty', value: 4, source: 'ice-0-1:INT' },
      ]);
    });

    it('E4: a pursuing Liche writes id-keyed stat penalties; an Interface Check has no STAT, so INT never lowers it (Core PDF p.199)', async () => {
      const ctx = await startLayout([[ice('Liche', 'liche', 'active')], []]);
      await service.moveFloor(ctx.id, 'up');
      await service.endTurn(ctx.id);
      const effects = ctx.read().netrun_state.status_effects as Array<{ type: string; value: number; source: string }>;
      expect(effects.map((e) => e.source).sort()).toEqual(['ice-0-0:DEX', 'ice-0-0:INT', 'ice-0-0:REF']);
      const v = effects.find((e) => e.source === 'ice-0-0:INT')!.value;
      expect(v).toBeGreaterThanOrEqual(1);
      expect(v).toBeLessThanOrEqual(6);
      // d10 of 5 for the player: the total is exactly 5 + the Interface rank.
      const rank = ctx.read().netrun_state.interface_rank as number;
      const res = await service.resolveICEEncounter(ctx.id, 'slide', undefined, undefined, () => 5);
      expect(res.playerTotal).toBe(5 + rank);
      expect(res.log).not.toContain('INT');
    });

    it('E5: no effect written by pursuit attacks is keyed by a bare ICE name', async () => {
      const a = await layoutA();
      await service.endTurn(a.id);
      const b = await startLayout([[ice('Liche', 'liche', 'active')], []]);
      await service.moveFloor(b.id, 'up');
      await service.endTurn(b.id);
      const sources = [a, b].flatMap((ctx) =>
        (ctx.read().netrun_state.status_effects as Array<{ source: string }>).map((e) => e.source));
      expect(sources.length).toBeGreaterThan(0);
      for (const s of sources) {
        expect(['Skunk', 'Liche']).not.toContain(s);
        expect(s.startsWith('Skunk:') || s.startsWith('Liche:')).toBe(false);
      }
    });
  });

  describe('legacy state and identity', () => {
    it('L1: a legacy name list flags the first active same-name node only', async () => {
      const ctx = await startLegacyDive([[], [skunk()], [skunk()]], ['Skunk']);
      const status = (await service.getNetrunStatus(ctx.id))!;
      expect(status.floors[1].ice[0].id).toBe('ice-1-0');
      expect(status.floors[2].ice[0].id).toBe('ice-2-0');
      expect(pursuingIds(status)).toEqual(['ice-1-0']);
      expect(status.pursuing_ice).toEqual(['Skunk']);
      const after = await service.endTurn(ctx.id);
      expect(after.encounter_log.filter((l) => l.startsWith('PURSUIT ATTACK'))).toHaveLength(1);
    });

    it('L2: ids shown by a read-only status equal the ids the first write persists', async () => {
      const ctx = await startLegacyDive([[], [skunk()], [skunk()]], ['Skunk']);
      const first = (await service.getNetrunStatus(ctx.id))!;
      const ids = nodesOf(first).map((n) => n.id);
      expect(ids).toEqual(['ice-1-0', 'ice-2-0']);
      expect(nodesOf(ctx.read().netrun_state as unknown as Netrun).map((n) => n.id)).toEqual([undefined, undefined]);
      await service.endTurn(ctx.id);
      expect(nodesOf(ctx.read().netrun_state as unknown as Netrun).map((n) => n.id)).toEqual(ids);
      const second = (await service.getNetrunStatus(ctx.id))!;
      expect(nodesOf(second).map((n) => n.id)).toEqual(ids);
    });

    it('L3: a stored id that collides with another node\'s positional id gets a suffix', async () => {
      const ctx = await startLegacyDive([[skunk(), skunk()]], []);
      const ws = ctx.read();
      ws.netrun_state.floors[0].ice[0].id = 'ice-0-1';
      ctx.write(ws);
      const status = (await service.getNetrunStatus(ctx.id))!;
      expect(status.floors[0].ice.map((n) => n.id)).toEqual(['ice-0-1', 'ice-0-1-2']);
    });

    it('L4: a legacy pursuer name with no active node is dropped and safe jack-out works', async () => {
      const ctx = await startLegacyDive([[], [skunk()]], ['Ghost']);
      const status = (await service.getNetrunStatus(ctx.id))!;
      expect(status.pursuing_ice).toEqual([]);
      const ended = await service.jackOutSafe(ctx.id);
      expect(ended.active).toBe(false);
    });

    it('L5: a `pursuing` flag stored in an architecture file never reaches a new dive', async () => {
      const { campaign } = await createCampaign();
      const flagged = { ...skunk(), pursuing: true } as ICENode;
      await service.saveArchitecture(campaign.id, 'test', [
        { level: '0', floor_type: 'black_ice', ice: [] },
        { level: '1', floor_type: 'black_ice', ice: [flagged] },
      ]);
      const state = await freshDive(service, TEST_DIR, campaign.id, 'test');
      expect(nodesOf(state).some((n) => n.pursuing === true)).toBe(false);
      expect(state.pursuing_ice).toEqual([]);
    });

    it('L6: a duplicated stored id is kept only by its first owner', async () => {
      const ctx = await startLegacyDive([[skunk()], [skunk()]], []);
      const ws = ctx.read();
      ws.netrun_state.floors[0].ice[0].id = 'ice-0-0';
      ws.netrun_state.floors[1].ice[0].id = 'ice-0-0';
      ctx.write(ws);
      const status = (await service.getNetrunStatus(ctx.id))!;
      expect(nodesOf(status).map((n) => n.id)).toEqual(['ice-0-0', 'ice-1-0']);
    });

    it('L6: a dangerous floor keeps its index, so later floors keep their ids', async () => {
      const ctx = await startLegacyDive([[skunk()], [skunk()], [skunk()]], []);
      const ws = ctx.read();
      (ws.netrun_state.floors[0] as Record<string, unknown>).constructor = 1;
      ws.netrun_state.floors[2].ice[0].id = 'ice-2-0';
      ctx.write(ws);
      const status = (await service.getNetrunStatus(ctx.id))!;
      expect(status.floors[0].ice).toEqual([]);
      expect(status.floors[1].ice.map((n) => n.id)).toEqual(['ice-1-0']);
      expect(status.floors[2].ice.map((n) => n.id)).toEqual(['ice-2-0']);
    });

    it('L6: generate mode ignores an id in the LLM output', async () => {
      const { campaign } = await createCampaign();
      vi.mocked(mockLLMClient.complete).mockResolvedValueOnce({
        text: JSON.stringify([{
          level: '0', floor_type: 'black_ice', description: 'Gate',
          ice: [{ type: 'skunk', name: 'Skunk', status: 'active', id: 'ice-9-9', per: 1, spd: 1, atk: 1, def: 1, rez: { current: 5, max: 5 } }],
        }]),
      } as Awaited<ReturnType<LLMClient['complete']>>);
      const floors = await service.generateArchitecture(campaign.id, 1);
      expect(floors[0].description).toBe('Gate'); // the LLM output was used, not the template fallback
      expect(floors[0].ice.map((n) => n.id)).toEqual(['ice-0-0']);
    });

    it('L7: once pursuit ends the stored list is empty, so a reload does not re-flag a same-name node', async () => {
      const ctx = await layoutA(1);
      await service.resolveICEEncounter(ctx.id, 'damage', undefined, 50);
      await service.resolveICEEncounter(ctx.id, 'slide', undefined, 50, () => 1);
      expect(ctx.read().netrun_state.pursuing_ice).toEqual([]);
      const ws = ctx.read();
      ws.netrun_state.floors[2].ice.push(skunk() as unknown as Record<string, unknown>);
      ctx.write(ws);
      const status = (await service.getNetrunStatus(ctx.id))!;
      expect(pursuingIds(status)).toEqual([]);
      expect(status.pursuing_ice).toEqual([]);
    });

    it('L7: a non-array stored list loads as no pursuit', async () => {
      const ctx = await startLegacyDive([[], [skunk()], [skunk()]], 'Skunk');
      const status = (await service.getNetrunStatus(ctx.id))!;
      expect(pursuingIds(status)).toEqual([]);
      expect(status.pursuing_ice).toEqual([]);
    });

    it('L7: non-string entries are ignored and repeated names flag one node', async () => {
      const ctx = await startLegacyDive([[], [skunk()], [skunk()]], ['Skunk', 3, 'Skunk']);
      const status = (await service.getNetrunStatus(ctx.id))!;
      expect(pursuingIds(status)).toEqual(['ice-1-0']);
      expect(status.pursuing_ice).toEqual(['Skunk']);
    });
  });

  describe('GM pursuit targeting', () => {
    it('G1: name-only true flags the first active node with that name', async () => {
      const ctx = await startLayout([[], [skunk()]]);
      const state = await service.updatePursuit(ctx.id, 'Skunk', true);
      expect(pursuingIds(state)).toEqual(['ice-1-0']);
      expect(state.pursuing_ice).toEqual(['Skunk']);
      expect(ctx.read().netrun_state.pursuing_ice).toEqual(['Skunk']);
    });

    it('G1b: name-only true prefers the current floor, then visited floors, before any floor', async () => {
      const ctx = await startLayout([[skunk()], [skunk()], [skunk()]]);
      const ws = ctx.read();
      ws.netrun_state.current_floor = 2;
      ws.netrun_state.visited_floors = [0, 1, 2];
      ctx.write(ws);
      expect(pursuingIds(await service.updatePursuit(ctx.id, 'Skunk', true))).toEqual(['ice-2-0']);

      const ctx2 = await startLayout([[skunk()], [skunk()], []]);
      const ws2 = ctx2.read();
      ws2.netrun_state.current_floor = 2;
      ws2.netrun_state.visited_floors = [1, 2];
      ctx2.write(ws2);
      expect(pursuingIds(await service.updatePursuit(ctx2.id, 'Skunk', true))).toEqual(['ice-1-0']);
    });

    it('G2: name-only true is a no-op while that name already pursues (an unmet same-name node is not recruited)', async () => {
      const ctx = await layoutA();
      const ws = ctx.read();
      ws.netrun_state.floors[1].ice = [skunk() as unknown as Record<string, unknown>];
      ctx.write(ws);
      const before = (await service.getNetrunStatus(ctx.id))!;
      expect(before.floors[1].ice[0].id).toBe('ice-1-0');
      const state = await service.updatePursuit(ctx.id, 'Skunk', true);
      const after = (await service.getNetrunStatus(ctx.id))!;
      for (const s of [state, after]) {
        expect(pursuingIds(s)).toEqual(['ice-0-0', 'ice-0-1']);
        expect(s.floors[1].ice[0].pursuing).not.toBe(true);
        expect(s.encounter_log).toEqual(before.encounter_log);
        expect(s.pursuing_ice).toEqual(['Skunk', 'Skunk']);
      }
    });

    it('G3: name-only false is a no-op when two same-name nodes pursue', async () => {
      const ctx = await layoutA();
      const before = (await service.getNetrunStatus(ctx.id))!;
      const state = await service.updatePursuit(ctx.id, 'Skunk', false);
      expect(pursuingIds(state)).toEqual(['ice-0-0', 'ice-0-1']);
      expect(state.encounter_log).toEqual(before.encounter_log);
      expect(state.pursuing_ice).toEqual(['Skunk', 'Skunk']);
      expect(ctx.read().netrun_state.pursuing_ice).toEqual(['Skunk', 'Skunk']);
    });

    it('G4/G5: an ice_id clears one node; then name-only false clears the single remaining one', async () => {
      const ctx = await layoutA();
      const g4 = await service.updatePursuit(ctx.id, 'Skunk', false, 'ice-0-1');
      expect(pursuingIds(g4)).toEqual(['ice-0-0']);
      expect(g4.pursuing_ice).toEqual(['Skunk']);
      expect(g4.encounter_log[g4.encounter_log.length - 1]).toBe('GM: Skunk broke off pursuit');
      expect(ctx.read().netrun_state.pursuing_ice).toEqual(['Skunk']);
      const g5 = await service.updatePursuit(ctx.id, 'Skunk', false);
      expect(pursuingIds(g5)).toEqual([]);
      expect(g5.pursuing_ice).toEqual([]);
      expect(ctx.read().netrun_state.pursuing_ice).toEqual([]);
    });

    it('G6: an ice_id naming another ICE, a derezzed node or an unknown id is a no-op', async () => {
      const cases: Array<[ICENode[][], string]> = [
        [[[], [ice('Skunk-07', 'skunk', 'active')]], 'ice-1-0'],
        [[[], [ice('Skunk', 'skunk', 'derezzed')]], 'ice-1-0'],
        [[[], [skunk()]], 'ice-5-5'],
      ];
      for (const [floors, iceId] of cases) {
        const ctx = await startLayout(floors);
        const before = (await service.getNetrunStatus(ctx.id))!;
        const state = await service.updatePursuit(ctx.id, 'Skunk', true, iceId);
        expect(pursuingIds(state)).toEqual([]);
        expect(state.pursuing_ice).toEqual([]);
        expect(state.encounter_log).toEqual(before.encounter_log);
      }
    });

    it('G7: names match case-sensitively', async () => {
      const ctx = await startLayout([[], [skunk()]]);
      const state = await service.updatePursuit(ctx.id, 'skunk', true);
      expect(pursuingIds(state)).toEqual([]);
      expect(state.pursuing_ice).toEqual([]);
    });

    it('G8: an unknown name leaves the state unchanged', async () => {
      const ctx = await startLayout([[], [skunk()]]);
      const before = (await service.getNetrunStatus(ctx.id))!;
      const state = await service.updatePursuit(ctx.id, 'Nope', true);
      expect(state.pursuing_ice).toEqual([]);
      expect(state.encounter_log).toEqual(before.encounter_log);
      expect(pursuingIds(state)).toEqual([]);
    });

    it('G9: an ice_id flags that node even while another same-name node pursues', async () => {
      const ctx = await startLayout([[], [skunk()], [skunk()]]);
      await service.updatePursuit(ctx.id, 'Skunk', true);
      const state = await service.updatePursuit(ctx.id, 'Skunk', true, 'ice-2-0');
      expect(pursuingIds(state)).toEqual(['ice-1-0', 'ice-2-0']);
      expect(state.pursuing_ice).toEqual(['Skunk', 'Skunk']);
    });
  });

  describe('world-state schema', () => {
    const validate = new Ajv().compile(WorldStateSchema);

    it('S1: accepts an ICE node with a valid id and pursuing true', async () => {
      const ctx = await startLayout([[skunk()]]);
      const ws = ctx.read();
      Object.assign(ws.netrun_state.floors[0].ice[0], { id: 'ice-0-0', pursuing: true });
      expect(validate(ws)).toBe(true);
    });

    it('S2: rejects a malformed id or a non-boolean pursuing', async () => {
      const ctx = await startLayout([[skunk()]]);
      for (const bad of [{ id: 'Skunk' }, { id: 'ice-0-0; x' }, { id: 'ice-0-0', pursuing: 'yes' }]) {
        const ws = ctx.read();
        Object.assign(ws.netrun_state.floors[0].ice[0], bad);
        expect(validate(ws)).toBe(false);
      }
    });
  });

  // #387 (plan .omc/02_plans/resolved/issue-387.md): one status effect per (type, source), so same-source repeats no
  // longer grow the list past the schema's 20-entry cap; a capped dive can always be left.
  describe('hit-effect merge (#387)', () => {
    type Effect = { type: string; value: number; source: string; expires_turn?: number };
    const effectsOf = (ctx: { read: () => Ws }) => ctx.read().netrun_state.status_effects as unknown as Effect[];
    const seed20 = () => Array.from({ length: 20 }, (_, i) => ({ type: 'slide_penalty', value: 2, source: `seed-${i}` }));

    it('M1: one Liche, 12 failed defends: every call succeeds; 3 entries (INT/REF/DEX) at the max rolled (5)', async () => {
      const ctx = await startLayout([[ice('Liche', 'liche', 'active')]]);
      const rolls = [3, 2, 2, 2, 2, 2, 2, 5, 1, 1, 1, 1];
      for (const r of rolls) {
        const res = await service.resolveICEEncounter(ctx.id, 'defend', undefined, 0, () => r);
        expect(res.success).toBe(false);
      }
      const stats = effectsOf(ctx).filter((e) => e.type === 'stat_penalty');
      expect(stats.map((e) => e.source).sort()).toEqual(['ice-0-0:DEX', 'ice-0-0:INT', 'ice-0-0:REF']);
      expect(stats.map((e) => e.value)).toEqual([5, 5, 5]);
    });

    it('M2: two pursuing Liches over 5 end turns: 6 entries (2 sources x 3 stats), values 1..6, turn 6', async () => {
      const ctx = await startLayout([[ice('Liche', 'liche', 'active'), ice('Liche', 'liche', 'active')], []]);
      await service.moveFloor(ctx.id, 'up');
      for (let i = 0; i < 5; i++) await service.endTurn(ctx.id);
      const stats = effectsOf(ctx).filter((e) => e.type === 'stat_penalty');
      expect(stats.map((e) => e.source).sort()).toEqual([
        'ice-0-0:DEX', 'ice-0-0:INT', 'ice-0-0:REF', 'ice-0-1:DEX', 'ice-0-1:INT', 'ice-0-1:REF',
      ]);
      for (const e of stats) { expect(e.value).toBeGreaterThanOrEqual(1); expect(e.value).toBeLessThanOrEqual(6); }
      expect(ctx.read().netrun_state.turn_number).toBe(6);
    });

    it('#395 (guard): 25 pursuing nodes all attack at end of turn (RAW); pursuing_ice holds the first 20', async () => {
      const asps = (n: number) => Array.from({ length: n }, () => ice('Asp', 'asp', 'active'));
      const ctx = await startLayout([asps(9), asps(9), asps(7), []]);
      const ws = ctx.read();
      for (const f of ws.netrun_state.floors) for (const n of f.ice) n.pursuing = true;
      ctx.write(ws);
      const state = await service.endTurn(ctx.id);
      expect(state.encounter_log.filter((l) => l.startsWith('PURSUIT ATTACK — Asp'))).toHaveLength(25);
      expect(state.pursuing_ice).toEqual(Array.from({ length: 20 }, () => 'Asp'));
      expect(pursuingIds(state)).toHaveLength(25);
    });

    it('#395: a node without an id is a 409 (bad stored state), never a plain Error', () => {
      const call = () => (service as unknown as { nodeId(n: unknown): string }).nodeId({ name: 'X' });
      let caught: unknown;
      try { call(); } catch (e) { caught = e; }
      expect(caught).toBeInstanceOf(ConflictError);
      expect((caught as ConflictError).statusCode).toBe(409);
      expect((caught as ConflictError).message).toBe(ICE_NODE_ID_MISSING_ERROR);
    });

    /** A dive with 20 distinct seeded effects and (optionally) a pursuing Skunk whose hit would add a 21st key. */
    async function cappedDive(pursuer: boolean) {
      const ctx = await startLayout(pursuer ? [[ice('Skunk', 'skunk', 'active')], []] : [[], []]);
      if (pursuer) await service.moveFloor(ctx.id, 'up');
      seedEffects(ctx, seed20());
      return ctx;
    }

    it('M3: at the cap with a pursuer, endTurn is rejected and the stored state is unchanged', async () => {
      const ctx = await cappedDive(true);
      const before = JSON.stringify(ctx.read().netrun_state);
      await expect(service.endTurn(ctx.id)).rejects.toThrow();
      expect(JSON.stringify(ctx.read().netrun_state)).toBe(before);
      expect(effectsOf(ctx)).toHaveLength(20);
    });

    it('M4: a capped dive can always be left: unsafe jack-out and end dive succeed; safe jack-out keeps the pursuit rule', async () => {
      const unsafe = await cappedDive(true);
      expect((await service.jackOutUnsafe(unsafe.id)).active).toBe(false);
      const ended = await cappedDive(true);
      expect((await service.endDive(ended.id)).active).toBe(false);
      const safeBlocked = await cappedDive(true);
      await expect(service.jackOutSafe(safeBlocked.id)).rejects.toThrow('Cannot safely jack out with pursuing ICE');
      const safe = await cappedDive(false);
      expect((await service.jackOutSafe(safe.id)).active).toBe(false);
    });
  });
});
