// #347: pursuing ICE binds to the node actually in play (active, by identity), not the first same-name node.
// Expected values are hand-written from the plan.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NetrunningService } from './NetrunningService.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { LLMClient } from '../llm/LLMClient.js';
import { writeJsonAtomic } from '../../utils/json.js';
import fs from 'fs';
import path from 'path';
import type { WorldState } from '../../../shared/types/session.js';
import type { ICENode, NetFloor } from '../../../shared/types/netrun.js';

const TEST_DIR = './test-data-netrunning-pursuit';
const TEST_DB = path.join(TEST_DIR, 'test.sqlite');

let db: DatabaseService;
let campaignManager: CampaignManager;
let service: NetrunningService;

const mockLLMClient = { complete: vi.fn(), getProvider: () => 'cli' as const } as unknown as LLMClient;

async function createCampaign() {
  const campaign = await campaignManager.create({ name: 'Test', tone: 'gritty' });
  const wsPath = path.join(TEST_DIR, 'campaigns', campaign.id, 'world-state.json');
  const state: WorldState = {
    character: {
      name: 'V', role: 'Netrunner',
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
  return { name, type, status, per: 4, spd: 4, atk: 6, def: 5, rez: { current: 10, max: 10 } };
}

/** Floor 0 (player) has no ICE; the given floors follow. Dives, then sets the pursuit list. */
async function startDive(extraFloors: ICENode[][], pursuing: string[]) {
  const { campaign, wsPath } = await createCampaign();
  const floors: NetFloor[] = [
    { level: '0', floor_type: 'black_ice', ice: [] },
    ...extraFloors.map((nodes, i) => ({ level: String(i + 1), floor_type: 'black_ice' as const, ice: nodes })),
  ];
  await service.saveArchitecture(campaign.id, 'test', floors);
  await service.initiateDive(campaign.id, 'test');
  const read = () => JSON.parse(fs.readFileSync(wsPath, 'utf8'));
  const ws = read();
  ws.netrun_state.pursuing_ice = pursuing;
  fs.writeFileSync(wsPath, JSON.stringify(ws));
  return { campaign, read };
}

beforeEach(() => {
  if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true, force: true });
  fs.mkdirSync(TEST_DIR, { recursive: true });
  db = new DatabaseService(TEST_DB);
  campaignManager = new CampaignManager(db, TEST_DIR);
  const gameDataService = new GameDataService(undefined, { expansionsDir: path.join(TEST_DIR, 'expansions') });
  gameDataService.init();
  service = new NetrunningService(db, campaignManager, mockLLMClient, gameDataService, TEST_DIR);
});

afterEach(() => {
  db.close();
  if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true, force: true });
});

describe('ICE pursuit binding (#347)', () => {
  it('fallback encounter binds the active pursuing node, not a derezzed same-name node found first', async () => {
    const { campaign, read } = await startDive([[ice('Skunk', 'skunk', 'derezzed'), ice('Skunk', 'skunk', 'active')]], ['Skunk']);
    await service.resolveICEEncounter(campaign.id, 'damage', undefined, 3);
    const nodes = read().netrun_state.floors[1].ice;
    expect(nodes[0].rez.current).toBe(10);
    expect(nodes[0].status).toBe('derezzed');
    expect(nodes[1].rez.current).toBe(7);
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
