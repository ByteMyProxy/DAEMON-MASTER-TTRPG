// #577: an Architecture the GM writes out: branches, several Black ICE, own DVs, Demons that wait (Core PDF p.211-212, p.433-434).
// Every name and layout here is invented [EXAMPLE] data; none is the book's sample.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { NetrunningService } from './NetrunningService.js';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import type { LLMClient } from '../llm/LLMClient.js';
import { readJson, writeJsonAtomic } from '../../utils/json.js';
import { NETRUN_ERRORS, floorLinks, foesInReach, iceQueue } from '../../../shared/netrunning/rules.js';
import { lowestFloors } from '../../../shared/netrunning/abilities.js';
import { SYNTHETIC_CORE, writeSyntheticCore } from '../../../shared/data/__fixtures__/syntheticCatalog.js';
import { parseAllGenerateArchitectureFences } from '../../../renderer/lib/mechanicsDispatcher.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { WorldState } from '../../../shared/types/session.js';

const GREMLIN = { name: '[EXAMPLE] Gremlin', type: 'demon', cost: 1000, availability: 'very_expensive', demon_stats: { rez: 12, interface: 5, net_actions: 2, combat_number: 11 } };

let dir: string;
let db: DatabaseService;
let service: NetrunningService;
let id: string;
const wsPath = () => path.join(dir, 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- test fixture ids
const run = async () => (await readJson<WorldState>(wsPath(), {} as WorldState, dir)).netrun_state!;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'net-gm-'));
  db = new DatabaseService(path.join(dir, 'test.sqlite'));
  const campaigns = new CampaignManager(db, dir);
  writeSyntheticCore(path.join(dir, 'expansions'), { programs: [...SYNTHETIC_CORE.programs, GREMLIN] as never });
  const gds = new GameDataService(undefined, { expansionsDir: path.join(dir, 'expansions') });
  gds.init();
  service = new NetrunningService(db, campaigns, { complete: vi.fn(), parseJSON: JSON.parse, getProvider: () => 'cli' } as unknown as LLMClient, gds, dir);
  id = (await campaigns.create({ name: '[EXAMPLE] Office', tone: 'gritty' })).id;
  await writeJsonAtomic(wsPath(), {
    character: {
      name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4,
      stats: { INT: 8, REF: 7, DEX: 6, TECH: 5, COOL: 7, WILL: 8, LUCK: 5, MOVE: 6, BODY: 5, EMP: 6 },
      hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, death_save: 5, critical_injuries: [],
    },
    npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} }, corpo_heat: { level: 0, decay: 0.1, sources: [] },
  }, dir);
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function seq(...values: number[]): RngFn {
  let i = 0;
  return () => {
    if (i >= values.length) throw new Error(`rng exhausted after ${values.length} rolls`);
    return values[i++];
  };
}
const add = (floors: unknown[], difficulty?: 'basic') => service.importArchitecture(id, 'gm', floors, undefined, difficulty);
const stored = async () => (await service.loadArchitecture(id, 'gm'))!;
const line = (...levels: unknown[]) => levels.map((level) => ({ type: 'empty', level }));

/** Two floors, then a short branch and the long one. A Demon on the long branch waits for the runner to enter it. */
const OFFICE = [
  { level: 1, type: 'password', dv: 9 },
  { level: '2', type: 'ice', names: ['Asp', ' raven '] },
  { level: '3a', type: 'file', name: '[EXAMPLE] Roster', value: 'street' },
  { level: '3B', type: 'control_node', name: '[EXAMPLE] Office locks' },
  { level: '4b', type: 'control_node', name: '[EXAMPLE] Turret', dv: 12, demon: '[EXAMPLE] Gremlin', demon_waits_for: '3b' },
];

describe('what the GM can write', () => {
  it('a branched Architecture with two Black ICE on a floor, own DVs and a Demon beside a Control Node', async () => {
    await add(OFFICE);
    const floors = await stored();
    expect(floors.map((f) => [f.level, f.floor_type, f.dv])).toEqual([
      ['1', 'password', 9], ['2', 'black_ice', undefined], ['3a', 'file', undefined], ['3b', 'control_node', undefined], ['4b', 'control_node', 12],
    ]);
    expect(floors[1].ice.map((i) => [i.type, i.status, i.rez.current > 0])).toEqual([['asp', 'active', true], ['raven', 'active', true]]);
    expect(new Set(floors[1].ice.map((i) => i.id)).size).toBe(2);
    expect(floors[4]).toMatchObject({ controls: ['[EXAMPLE] Turret'], demon: { name: GREMLIN.name, waits_for: '3b' } });
    expect(floorLinks(floors)).toEqual([[], [0], [1], [1], [3]]);
    expect(lowestFloors(floors)).toEqual([4]);
  });

  it('twice the same Black ICE; null is a field left out', async () => {
    await add([{ type: 'ice', level: null, name: null, names: ['wisp', 'wisp'], dv: null, demon: null, demon_waits_for: null }]);
    expect((await stored())[0].ice.map((i) => i.type)).toEqual(['wisp', 'wisp']);
  });

  it('without levels the floors are one line, and a Demon can wait for one of its numbers', async () => {
    await add([{ type: 'empty' }, { type: 'empty' }, { type: 'demon', name: GREMLIN.name, demon_waits_for: 2 }]);
    expect((await stored()).map((f) => f.level)).toEqual(['1', '2', '3']);
    expect((await stored())[2].demon!.waits_for).toBe('2');
  });

  it('two branches below the main line, as deep as the GM likes', async () => {
    await add(line('1', '2', '3', '4a', '4b', '5b', '6b'));
    expect(floorLinks(await stored())).toEqual([[], [0], [1], [2], [2], [4], [5]]);
  });

  it("the example in the GM's prompt is one the system takes", async () => {
    const prompt = fs.readFileSync(path.join(process.cwd(), '.claude/agents/netrunning-narrator.md'), 'utf8');
    const [fence] = parseAllGenerateArchitectureFences(prompt).filter((f) => f.floors);
    await add(fence.floors!);
    expect((await stored()).map((f) => f.level)).toEqual(['1', '2', '3a', '3b', '4b']);
  });
});

describe('what is refused, before anything is written', () => {
  it.each<[string, unknown[]]>([
    ['a floor that is no object', [null]],
    ['a level on some floors only', [{ type: 'empty', level: '1' }, { type: 'empty' }]],
    ['a level that is not a floor number', line('1', 'cellar')],
    ['a level twice', line('1', '2', '2')],
    ['a first floor that is not level 1', line('2', '3')],
    ['a second entry', line('1', '1a')],
    ['a branch before the third floor', line('1', '2a')],
    ['a gap', line('1', '2', '4')],
    ['a floor below the other branch', line('1', '2', '3a', '4b')],
    ['branches that meet again', line('1', '2', '3a', '3b', '4')],
    ['a main line that goes on from a branch', line('1', '2', '3a', '4')],
    ['a DV on Black ICE', [{ type: 'ice', name: 'asp', dv: 8 }]],
    ['a DV out of range', [{ type: 'password', dv: 31 }]],
    ['a DV that is a text', [{ type: 'password', dv: '8' }]],
    ['name and names', [{ type: 'ice', name: 'asp', names: ['raven'] }]],
    ['no Black ICE at all', [{ type: 'ice', names: [] }]],
    ['eleven Black ICE', [{ type: 'ice', names: Array(11).fill('asp') }]],
    ['one unknown Black ICE among known ones', [{ type: 'ice', names: ['asp', '[EXAMPLE] Hound'] }]],
    ['names on another floor', [{ type: 'file', name: 'x', names: ['asp'] }]],
    ['two Demons on one floor', [{ type: 'demon', name: GREMLIN.name, demon: GREMLIN.name }]],
    ['an unknown Demon beside a node', [{ type: 'control_node', demon: '[EXAMPLE] Nobody' }]],
    ['waiting without a Demon', [{ type: 'empty', demon_waits_for: '1' }]],
    ['waiting for a level that is not there', [{ type: 'demon', name: GREMLIN.name, demon_waits_for: '9' }]],
    ['a type from the prototype', [{ type: 'constructor' }]],
    ['a type that is no text', [{ type: { toString: 1 } }]],
    ['a File without a name', [{ type: 'file' }]],
  ])('%s', async (_what, floors) => {
    await expect(add(floors)).rejects.toMatchObject({ statusCode: 400 });
    expect(await service.loadArchitecture(id, 'gm')).toBeNull();
  });
});

describe('in a run', () => {
  /** On floor 2 of the office, past both Black ICE; the Password is known. */
  async function inside(): Promise<void> {
    await add(OFFICE);
    await service.passwordKnown(id, '1', 'gm');
    await service.jackIn(id, 'gm', undefined, seq());
    await service.navigateToFloor(id, 1, seq(9, 1, 9, 1));
  }

  it('both Black ICE of a floor are met, and both attack at the top of the Round', async () => {
    await inside();
    expect(iceQueue((await run()).floors, 10).map((r) => r.initiative)).toEqual([12, 11]);
    await service.endTurn(id, seq(9, 1, 9, 1));
    expect((await run()).encounter_log.filter((l) => l.startsWith('ICE ATTACK')).length).toBe(2);
  });

  it("a floor's own DV beats the rating", async () => {
    await add([{ type: 'password', dv: 13 }, { type: 'empty' }], 'basic');
    await service.jackIn(id, 'gm', undefined, seq());
    await service.useAbility(id, 'backdoor', seq(9)); // Interface 4 + 9 = 13: a tie holds
    expect((await run()).floors[0].opened).toBeUndefined();
  });

  it('a waiting Demon: no Turn, no target, not in the queue; it wakes on top of the queue when the runner enters the branch', async () => {
    await inside();
    let now = await run();
    expect(now.encounter_log.join()).not.toContain('DEMON');
    expect(foesInReach(now.floors, now.current_floor).map((f) => f.name)).not.toContain(GREMLIN.name);
    await expect(service.attackICE(id, 'zap', 'demon-4', seq())).rejects.toMatchObject({ statusCode: 409 });
    await service.navigateToFloor(id, 2, seq()); // the other branch
    expect((await run()).floors[4].demon).toMatchObject({ waits_for: '3b' });
    await service.navigateToFloor(id, 1, seq());
    await service.navigateToFloor(id, 3, seq());
    now = await run();
    expect(now.floors[4].demon).toMatchObject({ met: 3 });
    expect(now.floors[4].demon!.waits_for).toBeUndefined();
    expect(iceQueue(now.floors, null)[0].name).toBe(GREMLIN.name);
    await service.navigateToFloor(id, 4, seq());
    expect((await run()).encounter_log.filter((l) => l.startsWith('DEMON:')).length).toBe(1);
  });

  it('it waits again after a Jack Out, and its own floor wakes it too', async () => {
    await add([{ type: 'empty' }, { type: 'demon', name: GREMLIN.name, demon_waits_for: '3' }, { type: 'empty' }]);
    for (const _time of [1, 2]) {
      await service.jackIn(id, 'gm', undefined, seq());
      expect((await run()).floors[1].demon!.waits_for).toBe('3');
      await service.navigateToFloor(id, 1, seq());
      expect((await run()).floors[1].demon).toMatchObject({ met: 1 });
      await service.jackOutUnsafe(id, seq());
    }
  });

  it('a Slide into the branch wakes it like any other move', async () => {
    await inside();
    await service.slidePastICE(id, { floor: 3 }, seq(9, 1));
    expect((await run()).floors[4].demon).toMatchObject({ met: 3 });
  });

  it('one that is Derezzed, as a Virus on its floor leaves it, never wakes', async () => {
    await add([{ type: 'empty' }, { type: 'demon', name: GREMLIN.name, demon_waits_for: '3' }, { type: 'empty' }]);
    const floors = await stored();
    await service.saveArchitecture(id, 'gm', floors.map((f) => (f.demon ? { ...f, demon: { ...f.demon, status: 'derezzed' as const } } : f)));
    await service.jackIn(id, 'gm', undefined, seq());
    await service.navigateToFloor(id, 1, seq());
    await service.navigateToFloor(id, 2, seq());
    expect((await run()).encounter_log.join()).not.toContain('DEMON');
    await expect(service.slidePastICE(id, {}, seq())).rejects.toMatchObject({ message: NETRUN_ERRORS.NO_ICE });
  });
});
