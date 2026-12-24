// @vitest-environment jsdom
// #576: a Demon in the netrunning window: a target like Black ICE, but nobody slides away from it (Core PDF p.213). Invented [EXAMPLE] data; network calls are stubs.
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
import type { Campaign } from '@shared/types/campaign';
import type { DemonNode, ICENode, NetrunState } from '@shared/types/netrun';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const ice = (name: string, over: Partial<ICENode> = {}): ICENode =>
  ({ id: name, name, type: 'wisp', status: 'active', per: 2, spd: 2, atk: 2, def: 2, rez: { current: 9, max: 9 }, ...over });
const DEMON: DemonNode = { id: 'demon-1', name: '[EXAMPLE] Gremlin', status: 'active', rez: { current: 8, max: 12 }, interface: 5, net_actions: 2, combat_number: 11, met: 1 };
const dive = (over: Partial<NetrunState> = {}) => ({
  active: true, brain_damage: 0, current_floor: 0, floor_count: 1, terminal_floor_levels: ['0'], encounter_log: [], interface_rank: 4, interface_skill: 0,
  net_actions_remaining: 3, net_actions_per_turn: 3, status_effects: [], pursuing_ice: [], scouted_floors: [], visited_floors: [0],
  floors: [{ level: '0', floor_type: 'black_ice', ice: [ice('ice-0-0', { name: 'Near' })] }, { level: '1', floor_type: 'demon', ice: [], demon: DEMON }],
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

const posted = () => api.post.mock.calls.map(([url, body]) => [String(url).split('/').at(-2), body]);

it('own Black ICE is sent at the picked target (#578)', async () => {
  await show(dive({ programs: [{ id: 'p1', name: '[EXAMPLE] Hound', type: 'black_ice', active: false, status: 'ready', rez: { current: 9, max: 9 } }] }));
  api.post.mockResolvedValue({ netrun_state: dive() });
  await act(async () => { button(/Gremlin/).click(); });
  await act(async () => { button(/^SEND$/).click(); });
  expect(posted()).toEqual([['rezz-program', { programId: 'p1', iceId: 'demon-1' }]]);
});

describe('a Demon in the window', () => {
  it('Black ICE is the first target; picking the Demon aims Zap at it, here and in the ability list', async () => {
    await show(dive());
    expect(button(/^Near 9\/9$/).getAttribute('aria-pressed')).toBe('true');
    api.post.mockRejectedValue(new Error('stub'));
    await act(async () => { button(/^\[EXAMPLE\] Gremlin 8\/12$/).click(); });
    expect(document.body.textContent).toContain('Combat Number11');
    expect(document.body.textContent).not.toMatch(/pursuing/i);
    await act(async () => { button(/^Zap1d6/).click(); });
    await act(async () => { button(/^ZapDeal/).click(); });
    expect(posted()).toEqual([['ice-action', { iceId: 'demon-1', action: 'zap' }], ['ice-action', { iceId: 'demon-1', action: 'zap' }]]);
  });

  it('no Slide away from it, with the reason; alone it needs no picker', async () => {
    await show(dive({ floors: [{ level: '0', floor_type: 'demon', ice: [], demon: DEMON }] }));
    expect(button(/^Slide/)).toMatchObject({ disabled: true, title: NETRUN_ERRORS.DEMON_SLIDE });
    expect(document.querySelector('[aria-label="Target"]')).toBeNull();
    expect(document.body.textContent).toContain('[EXAMPLE] Gremlin[ACTIVE]');
  });

  it('once the picked one is Derezzed the next target is taken', async () => {
    await show(dive());
    await act(async () => { button(/Gremlin 8/).click(); });
    await show(dive({ floors: [dive().floors[0], { level: '1', floor_type: 'demon', ice: [], demon: { ...DEMON, status: 'derezzed' } }] }));
    expect(document.querySelector('[aria-label="Target"]')).toBeNull();
    expect(button(/^Slide/).title).not.toBe(NETRUN_ERRORS.DEMON_SLIDE);
  });

  it('its Zaps are combat lines: a hit is red, a miss green', async () => {
    const lines = ['DEMON ZAP: G 14 vs You 5 — HIT: 4 brain damage', 'DEMON ZAP: G 6 vs You 13 — MISS'];
    await show(dive({ encounter_log: lines }));
    const colour = (text: string) => [...document.querySelectorAll<HTMLElement>('[style*="color"]')].find((e) => e.textContent === text)?.style.color;
    expect(lines.map(colour)).toEqual(['rgb(255, 32, 64)', 'rgb(0, 255, 148)']);
    expect(button(/^COMBAT/).textContent).toContain('2');
  });
});
