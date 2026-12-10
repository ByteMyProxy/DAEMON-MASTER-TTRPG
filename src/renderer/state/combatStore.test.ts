import { beforeEach, describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
  };
});

import { ApiError, apiClient } from '@/lib/api';
import { useCombatStore, orderedCombatantIds, PLAYER_ID, npcCombatantsFromView } from './combatStore';
import type { CombatantView, EncounterView } from '@shared/types/combat';
import type { RngFn } from '@shared/dice/index';

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const ENCOUNTER = '22222222-2222-4222-8222-222222222222';
const PLAYER_ROW = '33333333-3333-4333-8333-333333333333';

const api = apiClient as unknown as {
  get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>;
  patch: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn>;
};

function row(id: string, name: string, extra: Partial<CombatantView> = {}): CombatantView {
  return {
    id, kind: 'npc', name, npc_id: null, sort: 1,
    hp: { current: 20, max: 20 },
    armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } },
    stats: {}, skills: {}, critical_injuries: [], death_save_penalty: 0, defeated: false, can_dodge: false,
    ...extra,
  };
}

function viewOf(npcs: CombatantView[]): EncounterView {
  return {
    id: ENCOUNTER, campaign_id: CAMPAIGN,
    combatants: [row(PLAYER_ROW, 'V', { kind: 'player', sort: 0 }), ...npcs],
  };
}

/** rng returning the given values in order; throws when exhausted so unexpected rolls fail loudly. */
function seq(...values: number[]) {
  const queue = [...values];
  return vi.fn((min: number, max: number) => {
    if (queue.length === 0) throw new Error(`unexpected rng(${min}, ${max}) call`);
    return queue.shift()!;
  });
}

/** Adds an NPC row (id = name) with a typed initiative the way the store does after a server add. */
function addRow(name: string, initiative: number, rng: RngFn) {
  const s = useCombatStore.getState();
  const rows = (s.encounter?.combatants ?? []).filter((c) => c.kind === 'npc');
  useCombatStore.setState({ npcInitiative: new Map(s.npcInitiative).set(name, initiative) });
  useCombatStore.getState().applyEncounter(viewOf([...rows, row(name, name)]), rng);
}

function reset() {
  useCombatStore.setState({
    encounter: null, npcInitiative: new Map(), combatants: [], playerInitiative: null, initiativeOrder: [],
    tieBreaks: new Map(), round: 1, activeTurnIndex: 0, combatLog: [], error: null,
  });
  vi.clearAllMocks();
}

describe('combatStore initiative over the server encounter', () => {
  beforeEach(reset);

  it('before any roll the player is last and no tie-break rng is drawn for it', () => {
    const rng = seq();
    addRow('Goon', 10, rng);
    const s = useCombatStore.getState();
    expect(s.playerInitiative).toBeNull();
    expect(s.initiativeOrder).toEqual(['Goon']);
    expect(orderedCombatantIds(s)).toEqual(['Goon', PLAYER_ID]);
    expect(rng).not.toHaveBeenCalled();
  });

  it('rollPlayerInitiative(6, rng => 7) => 13 and recomputes the order', () => {
    addRow('Slow', 10, seq());
    const total = useCombatStore.getState().rollPlayerInitiative(6, () => 7);
    const s = useCombatStore.getState();
    expect(total).toBe(13);
    expect(s.initiativeOrder).toEqual([PLAYER_ID, 'Slow']);
    expect(orderedCombatantIds(s)).toEqual([PLAYER_ID, 'Slow']);
  });

  it('applyEncounter forwards the rng to the tie-break rolls', () => {
    addRow('A', 15, seq());
    const rng = seq(3, 7);
    addRow('B', 15, rng);
    expect(rng).toHaveBeenCalledTimes(2);
    expect(rng).toHaveBeenCalledWith(1, 10);
    expect(useCombatStore.getState().initiativeOrder).toEqual(['B', 'A']);
  });

  it('an NPC tied with the player breaks the tie with the injected rng (either way)', () => {
    useCombatStore.getState().rollPlayerInitiative(6, () => 7); // 13
    addRow('Rival', 13, seq(9, 2));
    expect(useCombatStore.getState().initiativeOrder).toEqual(['Rival', PLAYER_ID]);
    reset();
    useCombatStore.getState().rollPlayerInitiative(6, () => 7);
    addRow('Rival', 13, seq(2, 9));
    expect(useCombatStore.getState().initiativeOrder).toEqual([PLAYER_ID, 'Rival']);
  });

  it('re-applying the same view keeps a settled tie and draws no rng', () => {
    addRow('A', 15, seq());
    addRow('B', 15, seq(3, 7));
    const rng = seq();
    useCombatStore.getState().applyEncounter(useCombatStore.getState().encounter, rng);
    expect(rng).not.toHaveBeenCalled();
    expect(useCombatStore.getState().initiativeOrder).toEqual(['B', 'A']);
  });

  it('adding an unrelated NPC keeps the settled tie order; a new member re-rolls the whole group', () => {
    addRow('A', 15, seq());
    addRow('B', 15, seq(3, 7));
    addRow('C', 10, seq());
    expect(useCombatStore.getState().initiativeOrder).toEqual(['B', 'A', 'C']);
    addRow('D', 15, seq(9, 1, 5)); // group order A, B, D: A 9, B 1, D 5
    expect(useCombatStore.getState().initiativeOrder).toEqual(['A', 'D', 'B', 'C']);
  });

  it('an NPC row without a typed initiative is listed after the ordered ones', () => {
    addRow('A', 12, seq());
    useCombatStore.getState().applyEncounter(viewOf([row('A', 'A'), row('Fresh', 'Fresh')]));
    const s = useCombatStore.getState();
    expect(s.combatants.find((c) => c.id === 'Fresh')?.initiative).toBeNull();
    expect(s.initiativeOrder).toEqual(['A']);
    expect(orderedCombatantIds(s)).toEqual(['A', 'Fresh', PLAYER_ID]);
  });

  it('a vanished row drops its initiative and tie-breaks', () => {
    addRow('A', 15, seq());
    addRow('B', 15, seq(3, 7));
    useCombatStore.getState().applyEncounter(viewOf([row('B', 'B')]));
    const s = useCombatStore.getState();
    expect(s.initiativeOrder).toEqual(['B']);
    expect(s.npcInitiative.has('A')).toBe(false);
    expect(s.tieBreaks.has('A')).toBe(false);
    expect(s.combatants.map((c) => c.id)).toEqual(['B']);
  });
});

describe('npcCombatantsFromView', () => {
  it('maps NPC rows only, armor current SP and HP onto the tracker shape', () => {
    const view = viewOf([row('N', 'Goon', {
      hp: { current: 7, max: 30 }, defeated: true,
      armor: { head: { current: 4, max: 7 }, body: { current: 11, max: 11 } },
    }), row('X', 'No HP', { hp: null })]);
    expect(npcCombatantsFromView(view, new Map([['N', 14]]))).toEqual([
      { id: 'N', name: 'Goon', hp: { current: 7, max: 30 }, armor: { head_sp: 4, body_sp: 11 }, initiative: 14, isPlayer: false, defeated: true },
      { id: 'X', name: 'No HP', hp: { current: 0, max: 0 }, armor: { head_sp: 0, body_sp: 0 }, initiative: null, isPlayer: false, defeated: false },
    ]);
    expect(npcCombatantsFromView(null, new Map())).toEqual([]);
  });
});

describe('combatStore server calls', () => {
  beforeEach(reset);

  it('addNpc starts an encounter when none, posts the row and keys the initiative by the server id', async () => {
    const added = row('44444444-4444-4444-8444-444444444444', 'Goon');
    api.post.mockImplementation(async (path: string) => {
      if (path === '/api/game/encounter') return { encounter: viewOf([]) };
      return { combatant: added };
    });
    api.get.mockResolvedValue({ encounter: viewOf([added]) });
    const ok = await useCombatStore.getState().addNpc(CAMPAIGN, { name: 'Goon', hp_max: 20 }, 12);
    expect(ok).toBe(true);
    expect(api.post).toHaveBeenNthCalledWith(1, '/api/game/encounter', { campaign_id: CAMPAIGN });
    expect(api.post).toHaveBeenNthCalledWith(2, `/api/game/encounter/${CAMPAIGN}/combatants`, { name: 'Goon', hp_max: 20 });
    const s = useCombatStore.getState();
    expect(s.npcInitiative.get(added.id)).toBe(12);
    expect(s.combatants.map((c) => [c.id, c.initiative])).toEqual([[added.id, 12]]);
  });

  it('damageNpc sends PATCH {hp_current: 0} and the row stays not defeated', async () => {
    useCombatStore.getState().applyEncounter(viewOf([row('N', 'Goon', { hp: { current: 1, max: 20 } })]));
    api.patch.mockResolvedValue({ combatant: row('N', 'Goon', { hp: { current: 0, max: 20 } }) });
    api.get.mockResolvedValue({ encounter: viewOf([row('N', 'Goon', { hp: { current: 0, max: 20 } })]) });
    await useCombatStore.getState().damageNpc(CAMPAIGN, 'N', 5);
    expect(api.patch).toHaveBeenCalledWith(`/api/game/encounter/${CAMPAIGN}/combatants/N`, { hp_current: 0 });
    const npc = useCombatStore.getState().combatants[0];
    expect(npc.hp.current).toBe(0);
    expect(npc.defeated).toBe(false);
  });

  it('healNpc clamps the PATCH to max HP', async () => {
    useCombatStore.getState().applyEncounter(viewOf([row('N', 'Goon', { hp: { current: 19, max: 20 } })]));
    api.patch.mockResolvedValue({});
    api.get.mockResolvedValue({ encounter: viewOf([row('N', 'Goon')]) });
    await useCombatStore.getState().healNpc(CAMPAIGN, 'N', 5);
    expect(api.patch).toHaveBeenCalledWith(`/api/game/encounter/${CAMPAIGN}/combatants/N`, { hp_current: 20 });
  });

  it('removeNpc sends DELETE and re-reads the encounter', async () => {
    addRow('A', 15, seq());
    api.delete.mockResolvedValue(undefined);
    api.get.mockResolvedValue({ encounter: viewOf([]) });
    await useCombatStore.getState().removeNpc(CAMPAIGN, 'A');
    expect(api.delete).toHaveBeenCalledWith(`/api/game/encounter/${CAMPAIGN}/combatants/A`);
    expect(useCombatStore.getState().combatants).toEqual([]);
    expect(useCombatStore.getState().npcInitiative.size).toBe(0);
  });

  it('a failed PATCH sets the error text', async () => {
    useCombatStore.getState().applyEncounter(viewOf([row('N', 'Goon')]));
    api.patch.mockRejectedValue(new ApiError(409, 'Combatant is defeated'));
    api.get.mockResolvedValue({ encounter: viewOf([row('N', 'Goon')]) });
    await useCombatStore.getState().patchCombatant(CAMPAIGN, 'N', { defeated: true });
    expect(useCombatStore.getState().error).toBe('Combatant is defeated');
  });

  it('startCombat ends the active encounter, starts a new one and clears the initiative', async () => {
    useCombatStore.getState().rollPlayerInitiative(6, () => 7);
    addRow('A', 15, seq());
    api.post.mockImplementation(async (path: string) =>
      (path === '/api/game/encounter' ? { encounter: { ...viewOf([]), id: '55555555-5555-4555-8555-555555555555' } } : { encounter: null }));
    await useCombatStore.getState().startCombat(CAMPAIGN);
    expect(api.post).toHaveBeenNthCalledWith(1, `/api/game/encounter/${CAMPAIGN}/end`);
    expect(api.post).toHaveBeenNthCalledWith(2, '/api/game/encounter', { campaign_id: CAMPAIGN });
    const s = useCombatStore.getState();
    expect(s.encounter?.id).toBe('55555555-5555-4555-8555-555555555555');
    expect(s.playerInitiative).toBeNull();
    expect(s.initiativeOrder).toEqual([]);
    expect(s.npcInitiative.size).toBe(0);
  });

  it('endCombat treats a 404 (no active encounter) as ended and clears the tracker', async () => {
    useCombatStore.getState().rollPlayerInitiative(6, () => 7);
    addRow('Rival', 13, seq(9, 2));
    api.post.mockRejectedValue(new ApiError(404, 'Encounter not found'));
    await useCombatStore.getState().endCombat(CAMPAIGN);
    const s = useCombatStore.getState();
    expect(s.error).toBeNull();
    expect(s.encounter).toBeNull();
    expect(s.playerInitiative).toBeNull();
    expect(s.initiativeOrder).toEqual([]);
    expect(s.tieBreaks.size).toBe(0);
    expect(s.combatants).toEqual([]);
  });

  it('endCombat keeps the encounter when the end fails for another reason', async () => {
    addRow('A', 15, seq());
    api.post.mockRejectedValue(new ApiError(500, 'Internal server error'));
    await useCombatStore.getState().endCombat(CAMPAIGN);
    const s = useCombatStore.getState();
    expect(s.error).toBe('Internal server error');
    expect(s.combatants.map((c) => c.id)).toEqual(['A']);
  });
});
