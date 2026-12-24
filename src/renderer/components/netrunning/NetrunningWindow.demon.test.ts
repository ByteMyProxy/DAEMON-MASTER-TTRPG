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
import { useCatalogStore } from '@/state/catalogStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { DemonNode, EnemyRunner, ICENode, NetrunState } from '@shared/types/netrun';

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
  await act(async () => { root.render(createElement(TooltipProvider, null, createElement(NetrunningWindow))); });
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

describe('an enemy Netrunner in the window (#579)', () => {
  const VEX: EnemyRunner = { id: 'runner-1', name: '[EXAMPLE] Vex', interface: 5, hp: { current: 22, max: 30 }, status: 'active', met: 2,
    programs: [{ id: 'p1', name: '[EXAMPLE] Mirror', type: 'defender', active: false, status: 'rezzed', rez: { current: 3, max: 7 } }] as EnemyRunner['programs'] };
  const alone = (over: Partial<NetrunState> = {}) => dive({ floors: [{ level: '0', floor_type: 'empty', ice: [] }], netrunners: [VEX], ...over } as Partial<NetrunState>);

  it('shows HP, rank, NET Actions and what they run; Zap goes at them, no Slide', async () => {
    await show(alone());
    const text = document.body.textContent!;
    for (const part of ['[EXAMPLE] VexNetrunner', 'HP22 / 30', 'NET Actions3', '[EXAMPLE] Mirror 3/7']) expect(text).toContain(part);
    expect(button(/^Slide/)).toMatchObject({ disabled: true, title: NETRUN_ERRORS.RUNNER_SLIDE });
    api.post.mockRejectedValue(new Error('stub'));
    await act(async () => { button(/^Zap1d6/).click(); });
    expect(posted()).toEqual([['ice-action', { iceId: 'runner-1', action: 'zap' }]]);
  });

  const row = (name: string, cls: string, effect: string) => ({ name, type: 'black_ice', class: `${cls} Black ICE`, effect, stats: { per: 1, spd: 1, atk: 1, def: 1, rez: 9 }, cost: 100, availability: 'premium', slot_cost: 2 });
  const withRows = () => {
    setCatalogSnapshot({ programs: [row('[EXAMPLE] Hound', 'Anti-Program', 'Does 2d6 REZ to a Program.'), row('[EXAMPLE] Biter', 'Anti-Personnel', 'Bites.')] } as never);
    useCatalogStore.setState({ snapshotVersion: 'test' });
  };
  const copy = (id: string, name: string) => ({ id, name, type: 'black_ice', active: false, status: 'ready', rez: { current: 9, max: 9 } });

  it('is picked by HP, and own Black ICE is sent at them; a hunter of Netrunners finds them by itself (#580)', async () => {
    withRows();
    const programs = [copy('p1', '[EXAMPLE] Hound'), copy('p2', '[EXAMPLE] Biter')] as never;
    await show(dive({ netrunners: [VEX], programs }));
    api.post.mockResolvedValue({ netrun_state: dive({ netrunners: [VEX], programs }) });
    const sends = () => [...document.querySelectorAll('button')].filter((b) => /^SEND$/.test(b.textContent!.trim()));
    await act(async () => { sends()[1].click(); });
    await act(async () => { button(/^\[EXAMPLE\] Vex 22\/30$/).click(); });
    await act(async () => { sends()[0].click(); });
    expect(posted()).toEqual([['rezz-program', { programId: 'p2', iceId: 'runner-1' }], ['rezz-program', { programId: 'p1', iceId: 'runner-1' }]]);
  });

  it('shows what holds and hurts them, and their hardware (#580)', async () => {
    await show(alone({ turn_number: 2, netrunners: [{ ...VEX, hardware: ['[EXAMPLE] Attic'], status_effects: [
      { type: 'cyberdeck_fire', value: 2, source: 'p1' }, { type: 'movement_locked', value: 1, expires_turn: 4, source: 'p2' }, { type: 'net_actions_penalty', value: 1, source: 'p3' },
    ], timed_penalties: [{ stat: 'REF', value: 3, source: 'x', label: '[EXAMPLE] Wither' }] }] }));
    for (const part of ['[EXAMPLE] Attic', 'Cyberdeck on fire: 2 HP', 'Held: no safe Jack Out', 'REF -3 ([EXAMPLE] Wither)']) expect(document.body.textContent).toContain(part);
  });

  it('alone they are a fight: own Black ICE is sent at them; with no Netrunner about, a hunter of Netrunners has no prey', async () => {
    withRows();
    await show(alone({ programs: [copy('p1', '[EXAMPLE] Biter')] as never }));
    expect(button(/^SEND$/).disabled).toBe(false);
    await show(dive({ programs: [copy('p1', '[EXAMPLE] Biter')] as never }));
    expect(button(/^SEND$/)).toMatchObject({ disabled: true, title: NETRUN_ERRORS.ICE_PERSONNEL });
  });

  it('one who is out is no target', async () => {
    await show(alone({ netrunners: [{ ...VEX, status: 'out' }] }));
    expect(document.body.textContent).not.toContain('[EXAMPLE] Vex');
  });

  it('their attacks are combat lines: a hit is red, a miss green', async () => {
    const lines = ['NETRUNNER ATTACK: V 14 (B) vs You 5 — HIT: 4 brain damage', 'NETRUNNER ZAP: V 6 vs You 13 — MISS'];
    await show(alone({ encounter_log: lines }));
    const colour = (text: string) => [...document.querySelectorAll<HTMLElement>('[style*="color"]')].find((e) => e.textContent === text)?.style.color;
    expect(lines.map(colour)).toEqual(['rgb(255, 32, 64)', 'rgb(0, 255, 148)']);
  });
});

it('after a Meat Action no NET button works, and each says why (#586)', async () => {
  await show(dive({ turn_action: 'meat' }));
  const off = [/^Attack/, /^Zap1d6/, /^Slide/, /^Pathfinder/, /^Eye-Dee/].map((text) => button(text));
  expect(off.map((b) => b.disabled)).toEqual(Array(5).fill(true));
  expect(off.map((b) => b.title)).toEqual(Array(5).fill(NETRUN_ERRORS.MEAT_TAKEN));
});
