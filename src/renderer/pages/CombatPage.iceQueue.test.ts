// @vitest-environment jsdom
// #562: Black ICE the runner has met is on top of the tracker (Core PDF p.206). Invented [EXAMPLE] data only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { InitiativeTracker } from './CombatPage';
import { useCombatStore } from '@/state/combatStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import type { EncounterView } from '@shared/types/combat';
import type { NetrunState } from '@shared/types/netrun';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const npc = {
  id: 'n', kind: 'npc', name: '[EXAMPLE] Ganger', npc_id: null, sort: 1, hp: { current: 20, max: 20 },
  armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } }, stats: { REF: 6 }, skills: {}, critical_injuries: [],
  death_save_penalty: 0, armor_penalty: 0, timed_penalties: [], weapons: { ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false } },
  defeated: false, can_dodge: false, initiative: 12, initiative_roll: null,
};
const encounter = { id: 'e', campaign_id: 'c', round: 1, active_combatant_id: 'n', turn_version: 1, order: ['n'], combatants: [npc] } as unknown as EncounterView;
const dive = (active: boolean) => ({
  active, programs: [], floors: [{ ice: [{ id: 'i1', name: '[EXAMPLE] Hound', status: 'active', met: 1 }, { id: 'i2', name: '[EXAMPLE] Unseen', status: 'active' }] }],
}) as unknown as NetrunState;

function Harness() {
  const s = useCombatStore();
  return createElement(InitiativeTracker, {
    campaignId: 'c', character: null, encounter, rollInitiative: s.rollInitiative, addNpc: s.addNpc,
    removeNpc: s.removeNpc, damageNpc: s.damageNpc, healNpc: s.healNpc, patchCombatant: s.patchCombatant,
    addLogEntry: s.addLogEntry, nextTurn: s.nextTurn, startCombat: s.startCombat, endCombat: s.endCombat,
  });
}

describe('Black ICE in the tracker', () => {
  let container: HTMLElement;
  let root: Root;
  const rows = () => [...container.querySelectorAll('[data-testid="ice-row"]')].map((r) => r.textContent);
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
    useNetrunningStore.setState({ state: null });
  });

  it('shows met ICE only, above the highest Initiative, and nothing after the run', () => {
    act(() => { useNetrunningStore.setState({ state: dive(true) }); root.render(createElement(Harness)); });
    expect(rows()).toEqual(['13[EXAMPLE] HoundBlack ICE']);
    act(() => { useNetrunningStore.setState({ state: dive(false) }); });
    expect(rows()).toEqual([]);
  });

  it('marks the player\'s own Black ICE while it hunts (#578)', () => {
    const own = { id: 'p1', name: '[EXAMPLE] Mine', type: 'black_ice', status: 'rezzed', sent: { target: 'i1', met: 2 } };
    act(() => { useNetrunningStore.setState({ state: { ...dive(true), programs: [own] } as unknown as NetrunState }); root.render(createElement(Harness)); });
    expect(rows()).toEqual(['14[EXAMPLE] MineYour Black ICE', '13[EXAMPLE] HoundBlack ICE']);
  });

  it('calls a Demon a Demon (#576)', () => {
    const state = { active: true, programs: [], floors: [{ ice: [], demon: { id: 'demon-0', name: '[EXAMPLE] Gremlin', status: 'active', met: 1 } }] } as unknown as NetrunState;
    act(() => { useNetrunningStore.setState({ state }); root.render(createElement(Harness)); });
    expect(rows()).toEqual(['13[EXAMPLE] GremlinDemon']);
  });
});
