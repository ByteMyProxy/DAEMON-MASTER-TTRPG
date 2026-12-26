// @vitest-environment jsdom
// #568: Black ICE never blocks a safe Jack Out (Core PDF p.199); the emergency exit names what will hit, and the ended
// run's log stays readable. Invented [EXAMPLE] data; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { NetrunningWindow } from './NetrunningWindow';
import { useCampaignStore } from '@/state/campaignStore';
import { useCombatStore } from '@/state/combatStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { NETRUN_ERRORS } from '@shared/netrunning/rules';
import { CONTROL_ERRORS } from '@shared/rules/cyberpsychosis';
import type { Campaign } from '@shared/types/campaign';
import type { ICENode, NetrunState } from '@shared/types/netrun';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const ice = (name: string, over: Partial<ICENode> = {}): ICENode =>
  ({ id: name, name, type: 'wisp', status: 'active', per: 2, spd: 2, atk: 2, def: 2, rez: { current: 9, max: 9 }, ...over });
const dive = (over: Partial<NetrunState> = {}) => ({
  active: true, brain_damage: 0, current_floor: 0, floor_count: 1, terminal_floor_levels: ['0'], encounter_log: [], interface_rank: 4, interface_skill: 0,
  net_actions_remaining: 3, net_actions_per_turn: 3, status_effects: [], pursuing_ice: [], scouted_floors: [], visited_floors: [0],
  floors: [{ level: '0', floor_type: 'black_ice', ice: [ice('Near', { met: 1 }), ice('Chaser', { met: 2, pursuing: true }), ice('Slid', { met: 3, status: 'bypassed' }), ice('Unmet'), ice('Gone', { met: 4, status: 'derezzed' })] }],
  programs: [], turn_number: 1, current_dive_log: [], current_loot_log: [], ...over,
}) as unknown as NetrunState;

let container: HTMLElement;
let root: Root;
const button = (text: RegExp) => [...document.querySelectorAll('button')].find((b) => text.test(b.textContent!.trim()))!;
const show = async (state: NetrunState) => {
  api.get.mockResolvedValue({ state });
  useNetrunningStore.setState({ state });
  await act(async () => { root.render(createElement(NetrunningWindow)); });
};

beforeEach(() => {
  vi.clearAllMocks();
  useCampaignStore.setState({ activeCampaign: { id: A } as Campaign });
  useCombatStore.setState({ encounter: null, status: null });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  useNetrunningStore.setState({ state: null });
});

describe('the Jack Out dialog', () => {
  it('Safe Disconnect works with Black ICE near and in pursuit; the dialog names what an emergency exit costs', async () => {
    await show(dive());
    act(() => button(/^jack out$/i).click());
    expect(button(/safe disconnect/i).disabled).toBe(false);
    expect(document.body.textContent).toContain('hits you on the way out: Slid, Chaser, Near.');
  });

  it('without NET Actions it is blocked, with the reason', async () => {
    await show(dive({ net_actions_remaining: 0, turn_action: 'net' }));
    act(() => button(/^jack out$/i).click());
    expect(button(/safe disconnect/i)).toMatchObject({ disabled: true, title: NETRUN_ERRORS.NO_NET_ACTIONS });
  });
});

it('#557: while the GM plays the character nothing is done in the NET, but the way out and the end of the Turn stay', async () => {
  const { fetchStatus } = useCombatStore.getState();
  useCombatStore.setState({ statusFor: A, status: { gm_controlled: true } as never, fetchStatus: async () => {} });
  await show(dive());
  expect(document.body.textContent).toContain(CONTROL_ERRORS.GM);
  expect([button(/^meat action$/i), button(/^zap/i)].map((b) => b.disabled)).toEqual([true, true]);
  expect(button(/^end turn$/i).disabled).toBe(false);
  act(() => button(/^jack out$/i).click());
  expect(button(/safe disconnect/i).disabled).toBe(false);
  useCombatStore.setState({ fetchStatus });
});

describe('Kraken and fire (#569)', () => {
  it('a Kraken blocks the safe exit with the reason, the unsafe one stays', async () => {
    await show(dive({ status_effects: [{ type: 'movement_locked', value: 1, expires_turn: 3, source: 'k' }], turn_number: 2 }));
    act(() => button(/^jack out$/i).click());
    expect(button(/safe disconnect/i)).toMatchObject({ disabled: true, title: NETRUN_ERRORS.LOCKED_IN });
  });

  it('after the run the fire notice puts it out, shows a refusal, and goes away', async () => {
    let on_fire = true;
    const ended = dive({ active: false });
    useNetrunningStore.setState({ state: ended });
    api.get.mockImplementation(async (url: string) => (url.includes('combat-status') ? { hp: { current: 9, max: 9 }, on_fire } : { state: ended }));
    await act(async () => { root.render(createElement(NetrunningWindow)); });
    api.post.mockRejectedValueOnce(new Error(NETRUN_ERRORS.NOT_YOUR_TURN));
    await act(async () => { button(/put out the fire/i).click(); });
    expect(container.textContent).toContain(NETRUN_ERRORS.NOT_YOUR_TURN);
    on_fire = false;
    api.post.mockResolvedValueOnce({ state: ended });
    await act(async () => { button(/put out the fire/i).click(); });
    expect(api.post).toHaveBeenLastCalledWith(`/api/netrunning/extinguish-fire/${A}`, {});
    expect(container.textContent).not.toContain('on fire');
  });
});

it('after the run its last log lines stay on screen', async () => {
  await show(dive({ active: false, encounter_log: ['UNSAFE JACK OUT: Wisp EFFECT: 3 brain damage'] }));
  expect(container.textContent).toContain('Not In A Dive');
  expect(container.textContent).toContain('UNSAFE JACK OUT: Wisp EFFECT: 3 brain damage');
});
