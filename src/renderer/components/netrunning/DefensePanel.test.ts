// @vitest-environment jsdom
// #581: the Defenses of a NET Architecture on screen: the panel, the Control Nodes and the GM's fence. Invented [EXAMPLE] data only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import type { DefenseView, NetrunState } from '@shared/types/netrun';
import type { Campaign } from '@shared/types/campaign';
import { useCampaignStore } from '@/state/campaignStore';
import { useCombatStore } from '@/state/combatStore';
import { dispatchNetrunAction, useNetrunningStore } from '@/state/netrunningStore';
import { ControlledNodes } from './ControlledNodes';
import { DefensePanel } from './DefensePanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { get, post } = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const view = (over: Partial<DefenseView> = {}): DefenseView => ({ architecture: 'lab', id: 'def-1-0', level: '2', name: '[EXAMPLE] Turret', kind: 'emplaced', triggered: true, controller: 'nobody', can_counter: true, ...over });

let host: HTMLElement;
let root: Root;
let answer: DefenseView[];
const render = (el: ReactElement) => act(async () => { root.render(el); });
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const press = (label: string) => act(async () => { button(label)!.click(); });

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  useCampaignStore.setState({ activeCampaign: { id: A } as Campaign });
  useCombatStore.setState({ encounter: null });
  useNetrunningStore.setState({ state: null, defenses: [], loading: false });
  answer = [view()];
  get.mockImplementation(async (url: string) => (url.includes('/defenses/') ? { defenses: answer } : { state: null, encounter: null, architectures: [] }));
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => { root.unmount(); });
  host.remove();
  vi.restoreAllMocks();
});

describe('DefensePanel', () => {
  it('shows who runs it; a Counter shows its roll, then the Agent has its buttons', async () => {
    await render(createElement(DefensePanel, { campaignId: A }));
    expect(host.textContent).toContain('[EXAMPLE] Turretnobody controls it, triggered');
    const countered = view({ countered: true, triggered: undefined, controller: 'agent', can_counter: false });
    answer = [countered];
    post.mockResolvedValue({ state: null, defenses: [countered], countered: true, roll: { d10Roll: 9, total: 18, critical: false, fumble: false, success: true, stat: 5, skill: 4, modifier: 0, applied_modifiers: [] } });
    await press('Counter [EXAMPLE] Turret');
    expect(post.mock.calls).toEqual([[`/api/netrunning/defense-action/${A}`, { architecture: 'lab', defense: 'def-1-0', action: 'counter' }]]);
    expect(host.textContent).toContain('yours by Agent, on');
    expect(host.textContent).toContain('COUNTERED');
    expect(button('Turn on [EXAMPLE] Turret')).toBeNull();
    expect(button('Counter [EXAMPLE] Turret')).toBeNull();
    post.mockRejectedValue(new Error('No Action left'));
    await press('Turn off [EXAMPLE] Turret');
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('No Action left');
  });

  it('cannot be countered in a fight or a run, and shows nothing without Defenses', async () => {
    await render(createElement(DefensePanel, { campaignId: A }));
    expect(button('Counter [EXAMPLE] Turret')!.disabled).toBe(false);
    await act(async () => { useCombatStore.setState({ encounter: { id: 'e', combatants: [] } as never }); });
    expect(button('Counter [EXAMPLE] Turret')!.title).toBe('Not during a fight');
    answer = [];
    await act(async () => { useCombatStore.setState({ encounter: null }); });
    expect(host.textContent).toBe('');
  });

  it('another campaign has its own', async () => {
    await render(createElement(DefensePanel, { campaignId: A }));
    await act(async () => { useCampaignStore.setState({ activeCampaign: { id: 'b' } as Campaign }); });
    expect(useNetrunningStore.getState().defenses).toEqual([]);
  });
});

it('a held Control Node offers each Defense the orders it can take', async () => {
  const defenses = [{ id: 'def-1-0', name: '[EXAMPLE] Turret', kind: 'emplaced' as const }, { id: 'def-1-1', name: '[EXAMPLE] Trap', kind: 'environmental' as const }];
  const run = { active: true, architecture_name: 'lab', floors: [{ level: '2', floor_type: 'control_node', ice: [], control: { by: 'runner', check: 9 }, defenses }] } as unknown as NetrunState;
  useNetrunningStore.setState({ defenses: [view({ off: true })] });
  post.mockResolvedValue({ netrun_state: run });
  await render(createElement(ControlledNodes, { campaignId: A, run, busy: false, blocked: null }));
  expect([...host.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Turn on [EXAMPLE] Turret', 'Turn off [EXAMPLE] Trap']);
  await press('Turn on [EXAMPLE] Turret');
  expect(post.mock.calls).toEqual([[`/api/netrunning/operate-node/${A}`, { level: '2', device: 'def-1-0', order: 'on' }]]);
});

it('the defense_state fence needs no run and posts only what the GM gave', async () => {
  post.mockResolvedValue({});
  await dispatchNetrunAction(A, { action: 'defense_state', payload: { architecture: 'lab', defense: 'def-1-0', triggered: true, off: null, countered: true } });
  await dispatchNetrunAction(A, { action: 'defense_state', payload: { architecture: 'lab', triggered: true } });
  await dispatchNetrunAction('b', { action: 'defense_state', payload: { defense: 'def-1-0' } });
  expect(post.mock.calls).toEqual([[`/api/netrunning/defense/${A}`, { architecture: 'lab', defense: 'def-1-0', triggered: true }]]);
  expect(useNetrunningStore.getState().defenses).toEqual([view()]);
});

describe('a drone (#582)', () => {
  const drone = (over: Partial<DefenseView> = {}) => view({
    name: '[EXAMPLE] Walker', kind: 'active', controller: 'runner', can_counter: false, combatant_id: 'row', weapons: [{ name: '[EXAMPLE] Gun', kind: 'ranged', ammo: 2 }, { name: '[EXAMPLE] Blade', kind: 'melee' }], ...over,
  });

  it('shows what it carries, what it last did and that its attack is due', async () => {
    answer = [drone({ said: '[EXAMPLE] Gun at V: MISS', ready: 'runner' })];
    await render(createElement(DefensePanel, { campaignId: A }));
    expect(host.textContent).toContain('[EXAMPLE] Gun (2 left), [EXAMPLE] Blade');
    expect(host.textContent).toContain('at V: MISS');
    expect(host.textContent).toContain('choose it as the attacker');
  });

  it('the fence says whom it attacks; the fight it starts, the HP and the Defenses are read again', async () => {
    post.mockResolvedValue({});
    await dispatchNetrunAction(A, { action: 'defense_state', payload: { defense: 'def-1-0', triggered: true, target: 'V', dv: 13, weapon: '[EXAMPLE] Gun', dodge: false } });
    expect(post.mock.calls).toEqual([[`/api/netrunning/defense/${A}`, { defense: 'def-1-0', triggered: true, target: 'V', dv: 13, weapon: '[EXAMPLE] Gun', dodge: false }]]);
    const urls = get.mock.calls.map(([u]) => u as string);
    for (const part of ['/defenses/', '/game/encounter/', '/combat-status/']) expect(urls.some((u) => u.includes(part)), part).toBe(true);
  });

  it('a Turn that passes outside a run re-reads the HP while one is triggered', async () => {
    useNetrunningStore.setState({ defenses: [drone()] });
    get.mockClear();
    useCombatStore.setState({ encounter: { id: 'e', combatants: [], turn_version: 4 } as never });
    expect(get.mock.calls.some(([u]) => (u as string).includes('/combat-status/'))).toBe(true);
  });
});

describe('a fixed weapon (#583)', () => {
  it('one that hits everybody in its area is settled through the GM, not the Attack form', async () => {
    answer = [view({ name: '[EXAMPLE] Fog', controller: 'agent', area: true, ready: 'agent' })];
    await render(createElement(DefensePanel, { campaignId: A }));
    expect(host.textContent).toContain('Tell the GM in chat who is in its area.');
    expect(host.textContent).not.toContain('choose it as the attacker');
  });

  it('the fence says who is in the area', async () => {
    post.mockResolvedValue({});
    await dispatchNetrunAction(A, { action: 'defense_state', payload: { defense: 'def-1-0', triggered: true, targets: ['V', 'Guard'] } });
    expect(post.mock.calls).toEqual([[`/api/netrunning/defense/${A}`, { defense: 'def-1-0', triggered: true, targets: ['V', 'Guard'] }]]);
  });
});

describe('a trap (#584)', () => {
  it('shows who still stands on it', async () => {
    answer = [view({ name: '[EXAMPLE] Floor', kind: 'environmental', controller: 'nobody', on: ['V', 'Guard'] })];
    await render(createElement(DefensePanel, { campaignId: A }));
    expect(host.textContent).toContain('Still on it: V, Guard.');
  });

  it('the fence says whom it caught, what they saw and who got off', async () => {
    post.mockResolvedValue({});
    const payload = { defense: 'def-1-0', triggered: true, targets: ['V'], perceived: true, spikes: false, off_it: ['Guard'] };
    await dispatchNetrunAction(A, { action: 'defense_state', payload });
    expect(post.mock.calls).toEqual([[`/api/netrunning/defense/${A}`, payload]]);
  });
});
