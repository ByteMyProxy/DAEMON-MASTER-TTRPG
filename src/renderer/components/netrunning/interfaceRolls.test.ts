// @vitest-environment jsdom
// #652: Interface Checks roll on the server (wound term), from both netrunning panels and the automatic Defend chip.
// Network calls are stubs; names and numbers are invented [EXAMPLE] data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { InterfaceAbilitiesPanel } from './InterfaceAbilitiesPanel';
import { ICEEncounterPanel } from './ICEEncounterPanel';
import { useInterfaceRollStore } from '@/state/interfaceRollStore';
import { dispatchNetrunAction, useNetrunningStore } from '@/state/netrunningStore';
import { useCampaignStore } from '@/state/campaignStore';
import { useDiceStore } from '@/state/diceStore';
import type { Campaign } from '@shared/types/campaign';
import type { ICENode, NetrunState } from '@shared/types/netrun';
import type { PlayerRollBlock } from '@shared/types/chat';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const ICE = { name: '[EXAMPLE] Hound', type: 'hellhound', status: 'active', per: 4, spd: 6, atk: 6, def: 2, rez: { current: 20, max: 20 } } as unknown as ICENode;
const WOUND = { source: 'wound', label: 'Seriously Wounded', value: -2 };
const ANSWER = { d10Roll: 5, total: 9, critical: false, fumble: false, stat: 0, skill: 6, modifier: -2, applied_modifiers: [WOUND] };
const OTHER_ROLL = { label: '[EXAMPLE] Other', total: 3 } as unknown as PlayerRollBlock;

const dive = (over: Partial<NetrunState> = {}) => ({
  active: true, brain_damage: 0, current_floor: 0, encounter_log: [], interface_rank: 6, net_actions_remaining: 3, status_effects: [],
  floors: [{ level: '1', ice: [ICE] }], programs: [], ...over,
}) as unknown as NetrunState;
const pending = () => useDiceStore.getState().pendingRoll;
const rollBodies = () => api.post.mock.calls.filter(([url]) => url === '/api/game/roll').map(([, body]) => body);

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

let container: HTMLElement;
let root: Root;
const buttons = (text: string) => [...container.querySelectorAll('button')].filter((b) => b.textContent!.includes(text));
const click = (text: string) => act(async () => { buttons(text)[0].click(); });

beforeEach(() => {
  api.get.mockReset();
  api.post.mockReset();
  useCampaignStore.setState({ activeCampaign: { id: A } as Campaign });
  useDiceStore.setState({ pendingRoll: null });
  useNetrunningStore.setState({ state: dive() });
  useInterfaceRollStore.setState({ busy: false, error: null, errorFor: null });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(createElement('div', null,
      createElement(InterfaceAbilitiesPanel, { interfaceRank: 6 }),
      createElement(ICEEncounterPanel, { ice: ICE, interfaceRank: 6, lastRoll: null })));
  });
});
afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  vi.restoreAllMocks();
});

describe('netrunning panels (#652)', () => {
  it('#561: without NET Actions left only Defend and the encounter roll stay usable', () => {
    act(() => useNetrunningStore.setState({ state: dive({ net_actions_remaining: 0 }) }));
    for (const b of ['Attack', 'Slide', 'Backdoor', 'Virus', 'Zap']) expect(buttons(b)[0].disabled).toBe(true);
    for (const b of ['Defend', 'Initiative']) expect(buttons(b)[0].disabled).toBe(false);
  });

  it('an ability posts a role roll and the chip is the server block with its wound term', async () => {
    api.post.mockResolvedValue(ANSWER);
    await click('Backdoor');
    expect(api.post).toHaveBeenCalledWith('/api/game/roll', { role_ability: true, skill: 6, campaign_id: A }, expect.any(AbortSignal));
    expect(pending()).toMatchObject({ label: 'Backdoor — Interface', total: 9, stat: 0, skill: 6, modifiers: [WOUND] });
  });

  it('an attack sends the program bonus as program terms of at most 10', async () => {
    act(() => useNetrunningStore.setState({
      state: dive({ programs: [{ name: '[EXAMPLE] Sword', type: 'attacker', status: 'rezzed', rez_cost: 12 }] as never }),
    }));
    api.post.mockResolvedValue(ANSWER);
    await click('Attack');
    expect(rollBodies()[0].modifiers).toEqual([
      { source: 'program', label: '[EXAMPLE] Sword', value: 10 },
      { source: 'program', label: '[EXAMPLE] Sword', value: 2 },
    ]);
  });

  it.each(['Initiative', 'Defend', 'Slide'])('%s posts a role roll', async (name) => {
    api.post.mockResolvedValue(ANSWER);
    await click(name);
    expect(rollBodies()).toEqual([{ role_ability: true, skill: 6, campaign_id: A }]);
  });

  it('a refusal shows once, in the panel that asked, and the next roll clears it', async () => {
    api.post.mockRejectedValueOnce(new ApiError(400, '[EXAMPLE] refused'));
    await click('Defend');
    expect([...container.querySelectorAll('[role="alert"]')].map((e) => e.textContent)).toEqual(['[EXAMPLE] refused']);
    expect(pending()).toBeNull();
    api.post.mockRejectedValueOnce(new Error('socket detail'));
    await click('Defend');
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('Roll failed');
    api.post.mockResolvedValueOnce(ANSWER);
    await click('Backdoor');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('a refusal does not follow the player to another campaign', async () => {
    api.post.mockRejectedValueOnce(new ApiError(400, '[EXAMPLE] refused'));
    await click('Defend');
    act(() => useCampaignStore.setState({ activeCampaign: { id: B } as Campaign }));
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('one request at a time across both panels', async () => {
    const answer = deferred<typeof ANSWER>();
    api.post.mockReturnValue(answer.promise);
    act(() => { buttons('Backdoor')[0].click(); buttons('Defend')[0].click(); });
    expect(rollBodies()).toHaveLength(1);
    expect(buttons('Slide')[0].disabled).toBe(true);
    await act(async () => { answer.resolve(ANSWER); });
    expect(buttons('Slide')[0].disabled).toBe(false);
  });

  it('an answer after a campaign switch is dropped; one after closing the window is kept', async () => {
    const first = deferred<typeof ANSWER>();
    api.post.mockReturnValueOnce(first.promise);
    act(() => { buttons('Backdoor')[0].click(); });
    act(() => useCampaignStore.setState({ activeCampaign: { id: B } as Campaign }));
    await act(async () => { first.resolve(ANSWER); });
    expect(pending()).toBeNull();
    expect(useInterfaceRollStore.getState().busy).toBe(false);

    const second = deferred<typeof ANSWER>();
    api.post.mockReturnValueOnce(second.promise);
    act(() => { buttons('Backdoor')[0].click(); });
    act(() => { root.render(null); });
    await act(async () => { second.resolve(ANSWER); });
    expect(pending()?.total).toBe(9);
  });
});

describe('GM netrun fences (#652)', () => {
  const iceFirst = () => dive({ encounter_log: ['INITIATIVE: Player 5 vs ICE — ICE ACTS FIRST'] as never });
  const initiative = () => dispatchNetrunAction(A, { action: 'ice_initiative', payload: { player_roll: 5 } });
  /** Netrunning posts answer {}; the roll route answers through `roll`. */
  const answerRoll = (roll: () => Promise<unknown>) =>
    api.post.mockImplementation((url: string) => (url === '/api/game/roll' ? roll() : Promise.resolve({ result: {} })));

  it('ICE acts first: the Defend chip is a server roll, even while a panel roll is in flight', async () => {
    useInterfaceRollStore.setState({ busy: true });
    api.get.mockResolvedValue({ state: iceFirst() });
    answerRoll(async () => ANSWER);
    await initiative();
    expect(rollBodies()).toEqual([{ role_ability: true, skill: 6, campaign_id: A }]);
    expect(pending()).toMatchObject({ label: 'Defend vs [EXAMPLE] Hound', total: 9 });
    expect(useInterfaceRollStore.getState().busy).toBe(true);
  });

  it.each([
    ['a newer pending roll', () => useDiceStore.setState({ pendingRoll: OTHER_ROLL }), OTHER_ROLL],
    ['another campaign', () => useCampaignStore.setState({ activeCampaign: { id: B } as Campaign }), null],
    ['an ended dive', () => useNetrunningStore.setState({ state: dive({ active: false }) }), null],
    ['a derezzed ICE', () => useNetrunningStore.setState({ state: dive({ floors: [{ level: '1', ice: [{ ...ICE, status: 'derezzed' }] }] as never }) }), null],
  ])('the Defend chip yields to %s', async (_name, change, expected) => {
    api.get.mockResolvedValue({ state: iceFirst() });
    answerRoll(async () => { change(); return ANSWER; });
    await initiative();
    expect(pending()).toEqual(expected);
  });

  it('a refused Zap injects no damage chip, even when the last log line is an older successful Zap', async () => {
    const zapped = dive({ encounter_log: ['ZAP: SUCCESS'] as never });
    const zap = () => dispatchNetrunAction(A, { action: 'interface_ability', payload: { ability: 'zap', player_roll: 61, target_roll: 5 } });
    useNetrunningStore.setState({ state: zapped });
    api.get.mockResolvedValue({ state: zapped });
    api.post.mockRejectedValueOnce(new ApiError(400, 'refused'));
    await zap();
    expect(pending()).toBeNull();
    api.post.mockResolvedValueOnce({ success: true, log: '' });
    await zap();
    expect(pending()?.label).toBe('Zap Damage — 1d6 REZ');
  });

  it.each([
    ['ice_combat', { action: 'attack', player_roll: 9 }, 'ATTACK: Player 9 — SUCCESS — HIT — Roll 3d6 damage'],
    ['interface_ability', { ability: 'zap', player_roll: 9, target_roll: 5 }, 'ZAP: SUCCESS'],
    ['end_turn', {}, ''],
  ])('%s: an answer after a campaign switch leaves the other campaign its dive and injects no chip', async (action, payload, line) => {
    const late = dive({ encounter_log: [line] as never, interface_rank: 2 });
    const other = dive({ interface_rank: 9 });
    const switched = () => {
      if (useCampaignStore.getState().activeCampaign?.id === B) return;
      useCampaignStore.setState({ activeCampaign: { id: B } as Campaign });
      useNetrunningStore.setState({ state: other });
    };
    api.get.mockImplementation(async () => { switched(); return { state: late }; });
    api.post.mockImplementation(async () => { if (action === 'end_turn') switched(); return { netrun_state: late }; });
    await dispatchNetrunAction(A, { action, payload });
    expect(useNetrunningStore.getState()).toMatchObject({ state: other, loading: false });
    expect(pending()).toBeNull();
  });

  it('a failed Defend roll leaves no chip and one fixed log line', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    api.get.mockResolvedValue({ state: iceFirst() });
    answerRoll(async () => { throw new Error('socket detail'); });
    await initiative();
    expect(pending()).toBeNull();
    expect(warn.mock.calls).toEqual([['[netrunning] automatic Defend roll failed']]);
  });

  it.each([
    ['ice_initiative', { player_roll: 99 }, iceFirst()],
    ['ice_combat', { action: 'attack', player_roll: 99 }, dive({ encounter_log: ['ATTACK: Player 9 — SUCCESS — HIT — Roll 3d6 damage'] as never })],
  ])('a refused %s post re-reads the dive, injects no chip and does not reject', async (action, payload, state) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    api.get.mockResolvedValue({ state });
    api.post.mockRejectedValue(new ApiError(400, 'refused'));
    await dispatchNetrunAction(A, { action, payload });
    expect(api.get).toHaveBeenCalledWith(`/api/netrunning/status/${A}`);
    expect(pending()).toBeNull();
    expect(warn.mock.calls).toEqual([[`[netrunning] ${action} refused`]]);
  });
});
