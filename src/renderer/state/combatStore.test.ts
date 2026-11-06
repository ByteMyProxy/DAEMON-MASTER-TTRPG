import { beforeEach, describe, it, expect, vi } from 'vitest';
import { useCombatStore, orderedCombatantIds, PLAYER_ID } from './combatStore';
import type { NpcCombatant } from './combatStore';

type NewNpc = Omit<NpcCombatant, 'id'>;

function npc(name: string, initiative: number): NewNpc {
  return {
    name,
    hp: { current: 20, max: 20 },
    armor: { head_sp: 0, body_sp: 0 },
    initiative,
    isPlayer: false,
    defeated: false,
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

function idOf(name: string): string {
  const found = useCombatStore.getState().combatants.find((c) => c.name === name);
  if (!found) throw new Error(`no NPC ${name}`);
  return found.id;
}

describe('combatStore initiative', () => {
  beforeEach(() => {
    useCombatStore.getState().endCombat();
  });

  it('before any roll the player is last and no tie-break rng is drawn for it', () => {
    const rng = seq();
    useCombatStore.getState().addNpc(npc('Goon', 10), rng);
    const s = useCombatStore.getState();
    expect(s.playerInitiative).toBeNull();
    expect(s.initiativeOrder).toEqual([idOf('Goon')]);
    expect(orderedCombatantIds(s)).toEqual([idOf('Goon'), PLAYER_ID]);
    expect(rng).not.toHaveBeenCalled();
  });

  it('rollPlayerInitiative(6, rng => 7) => 13 and recomputes the order', () => {
    useCombatStore.getState().addNpc(npc('Slow', 10), seq());
    const total = useCombatStore.getState().rollPlayerInitiative(6, () => 7);
    const s = useCombatStore.getState();
    expect(total).toBe(13);
    expect(s.playerInitiative).toBe(13);
    expect(s.initiativeOrder).toEqual([PLAYER_ID, idOf('Slow')]);
    expect(orderedCombatantIds(s)).toEqual([PLAYER_ID, idOf('Slow')]);
  });

  it('addNpc forwards the rng to the tie-break rolls', () => {
    useCombatStore.getState().addNpc(npc('A', 15), seq());
    const rng = seq(3, 7);
    useCombatStore.getState().addNpc(npc('B', 15), rng);
    expect(rng).toHaveBeenCalledTimes(2);
    expect(rng).toHaveBeenCalledWith(1, 10);
    // A rolled 3, B rolled 7: the higher re-roll goes first
    expect(useCombatStore.getState().initiativeOrder).toEqual([idOf('B'), idOf('A')]);
  });

  it('addNpc with an initiative equal to the player breaks the tie with the injected rng', () => {
    useCombatStore.getState().rollPlayerInitiative(6, () => 7); // 13
    // NPCs are listed before the player, so the NPC rolls first (9), the player second (2)
    useCombatStore.getState().addNpc(npc('Rival', 13), seq(9, 2));
    expect(useCombatStore.getState().initiativeOrder).toEqual([idOf('Rival'), PLAYER_ID]);
  });

  it('the player wins the tie when its re-roll is higher', () => {
    useCombatStore.getState().rollPlayerInitiative(6, () => 7); // 13
    useCombatStore.getState().addNpc(npc('Rival', 13), seq(2, 9));
    expect(useCombatStore.getState().initiativeOrder).toEqual([PLAYER_ID, idOf('Rival')]);
  });

  it('reading twice keeps the order and a startCombat recompute draws no rng', () => {
    useCombatStore.getState().addNpc(npc('A', 15), seq());
    useCombatStore.getState().addNpc(npc('B', 15), seq(3, 7));
    const first = useCombatStore.getState().initiativeOrder;
    expect(useCombatStore.getState().initiativeOrder).toEqual(first);
    useCombatStore.getState().startCombat();
    expect(useCombatStore.getState().initiativeOrder).toEqual([idOf('B'), idOf('A')]);
  });

  it('adding an unrelated NPC keeps the settled tie order (no rng call for that group)', () => {
    useCombatStore.getState().addNpc(npc('A', 15), seq());
    useCombatStore.getState().addNpc(npc('B', 15), seq(3, 7));
    const rng = seq();
    useCombatStore.getState().addNpc(npc('C', 10), rng);
    expect(rng).not.toHaveBeenCalled();
    expect(useCombatStore.getState().initiativeOrder).toEqual([idOf('B'), idOf('A'), idOf('C')]);
  });

  it('a new member joining a settled tie re-rolls the whole group', () => {
    useCombatStore.getState().addNpc(npc('A', 15), seq());
    useCombatStore.getState().addNpc(npc('B', 15), seq(3, 7));
    // group order is A, B, C: A 9, B 1, C 5
    useCombatStore.getState().addNpc(npc('C', 15), seq(9, 1, 5));
    expect(useCombatStore.getState().initiativeOrder).toEqual([idOf('A'), idOf('C'), idOf('B')]);
  });

  it('re-rolling the player drops its old tie-break', () => {
    useCombatStore.getState().rollPlayerInitiative(6, () => 7); // 13
    useCombatStore.getState().addNpc(npc('Rival', 13), seq(9, 2)); // Rival first
    // Player rolls 7 again (13) and the tie with Rival is re-rolled: Rival 1, player 8
    useCombatStore.getState().rollPlayerInitiative(6, seq(7, 1, 8));
    expect(useCombatStore.getState().initiativeOrder).toEqual([PLAYER_ID, idOf('Rival')]);
  });

  it('removeNpc drops the id from the order and the tie-breaks', () => {
    useCombatStore.getState().addNpc(npc('A', 15), seq());
    useCombatStore.getState().addNpc(npc('B', 15), seq(3, 7));
    const a = idOf('A');
    const b = idOf('B');
    useCombatStore.getState().removeNpc(a);
    const s = useCombatStore.getState();
    expect(s.initiativeOrder).toEqual([b]);
    expect(s.tieBreaks.has(a)).toBe(false);
    expect(s.combatants.map((c) => c.id)).toEqual([b]);
  });

  it('endCombat clears playerInitiative, initiativeOrder and tieBreaks', () => {
    useCombatStore.getState().rollPlayerInitiative(6, () => 7);
    useCombatStore.getState().addNpc(npc('Rival', 13), seq(9, 2));
    useCombatStore.getState().endCombat();
    const s = useCombatStore.getState();
    expect(s.playerInitiative).toBeNull();
    expect(s.initiativeOrder).toEqual([]);
    expect(s.tieBreaks.size).toBe(0);
    expect(s.combatants).toEqual([]);
  });
});
