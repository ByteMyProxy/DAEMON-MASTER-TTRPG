// @vitest-environment jsdom
// #562: the dive bar shows whose Turn it is and that a Turn is a Meat Action or NET Actions (Core PDF p.198), and the
// dive is read again when the tracker moves the Turn. Invented [EXAMPLE] data; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { DiveStatusBar } from './DiveStatusBar';
import { useCombatStore } from '@/state/combatStore';
import { useCampaignStore } from '@/state/campaignStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { NETRUN_ERRORS } from '@shared/netrunning/rules';
import type { Campaign } from '@shared/types/campaign';
import type { EncounterView } from '@shared/types/combat';
import type { NetrunState } from '@shared/types/netrun';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const dive = (over: Partial<NetrunState> = {}) => ({
  active: true, brain_damage: 0, current_floor: 0, encounter_log: [], interface_rank: 4, net_actions_remaining: 3, net_actions_per_turn: 3,
  status_effects: [], pursuing_ice: [], visited_floors: [0], floors: [{ level: '0', ice: [] }], programs: [], turn_number: 1, ...over,
}) as unknown as NetrunState;
const encounter = (active: 'player' | 'npc', version = 1) => ({
  id: 'e', campaign_id: A, round: 1, active_combatant_id: active, turn_version: version, order: ['player', 'npc'],
  combatants: [{ id: 'player', kind: 'player' }, { id: 'npc', kind: 'npc' }],
}) as unknown as EncounterView;

let container: HTMLElement;
let root: Root;
const meat = vi.fn();
const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent!.trim() === text)!;
const show = (state: NetrunState, turn: EncounterView | null = null) => act(() => {
  useCombatStore.setState({ encounter: turn });
  root.render(createElement(DiveStatusBar, { state, campaignId: A, onJackOut: vi.fn(), onEndTurn: vi.fn(), onMeatAction: meat }));
});

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue({ state: null });
  useCampaignStore.setState({ activeCampaign: { id: A } as Campaign });
  useNetrunningStore.setState({ state: null });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  useCombatStore.setState({ encounter: null });
});

describe('one Turn, one kind of Action', () => {
  it('a fresh Turn offers the Meat Action', () => {
    show(dive());
    button('Meat Action').click();
    expect(meat).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  it.each([
    ['NET Actions used', { turn_action: 'net' as const }, NETRUN_ERRORS.NET_TAKEN],
    ['no goggles', { blind_in_meatspace: true }, NETRUN_ERRORS.BLIND_MEAT],
  ])('%s: disabled, with the reason', (_name, over, title) => {
    show(dive(over));
    expect(button('Meat Action')).toMatchObject({ disabled: true, title });
    expect(button('End Turn').disabled).toBe(false);
  });

  it('a Meat Action taken is shown', () => {
    show(dive({ turn_action: 'meat', net_actions_remaining: 0 }));
    expect(container.querySelector('[role="status"]')!.textContent).toBe('Meat Action taken');
    expect(button('Meat Action').disabled).toBe(true);
  });

  it('somebody else\'s Turn: waiting, no End Turn', () => {
    show(dive(), encounter('npc'));
    expect(container.querySelector('[role="status"]')!.textContent).toBe('Waiting for your Turn');
    expect(button('End Turn')).toMatchObject({ disabled: true, title: NETRUN_ERRORS.NOT_YOUR_TURN });
    show(dive(), encounter('player'));
    expect(button('End Turn').disabled).toBe(false);
  });
});

describe('the tracker and the dive stay together', () => {
  const statusReads = () => api.get.mock.calls.filter(([url]) => url === `/api/netrunning/status/${A}`).length;

  it('a moved Turn re-reads the running dive once; the same Turn or no dive does not', async () => {
    useCombatStore.setState({ encounter: encounter('player') });
    expect(statusReads()).toBe(0);
    useNetrunningStore.setState({ state: dive() });
    api.get.mockResolvedValue({ state: dive({ turn_number: 2 }) });
    await act(async () => { useCombatStore.setState({ encounter: encounter('npc', 2) }); });
    expect(statusReads()).toBe(1);
    expect(useNetrunningStore.getState().state?.turn_number).toBe(2);
    await act(async () => { useCombatStore.setState({ encounter: encounter('npc', 2) }); });
    expect(statusReads()).toBe(1);
  });

  it('takeMeatAction posts and shows the answer', async () => {
    useNetrunningStore.setState({ state: dive() });
    api.post.mockResolvedValue({ state: dive({ turn_action: 'meat' }) });
    await useNetrunningStore.getState().takeMeatAction(A);
    expect(api.post).toHaveBeenCalledWith(`/api/netrunning/meat-action/${A}`, {});
    expect(useNetrunningStore.getState().state?.turn_action).toBe('meat');
  });
});
