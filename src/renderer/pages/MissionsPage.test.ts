// @vitest-environment jsdom
// #24: the Mission Board window. Network calls are stubs. Invented [EXAMPLE] data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { WindowContext } from '@/components/layout/WindowFrame';
import { ApiError, apiClient } from '@/lib/api';
import { useCampaignStore } from '@/state/campaignStore';
import { useGMContextStore } from '@/state/gmContextStore';
import { useSessionStore } from '@/state/sessionStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import type { MissionBoard, MissionView } from '@shared/rules/missions';
import type { Campaign } from '@shared/types/campaign';
import type { Session } from '@shared/types/session';
import { MissionsPage } from './MissionsPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;

const view = (patch: Partial<MissionView>): MissionView => ({
  id: 'm1', name: '[EXAMPLE] Crates', type: 'sabotage', status: 'active', fixer: '<Tam>', danger: 'dangerous', pay: 1430, created_at: '2045-01-01T00:00:00.000Z',
  objectives: [{ n: 1, text: 'Get in', status: 'pending' }, { n: 3, text: 'Get out', status: 'failed' }], objectives_unknown: 2,
  people: [{ name: 'Ada', role: 'Guard', known: ['Works <b>nights</b>'], unknown: 1 }], complications: ['The alarm'], rewards: ['A key card'], ...patch,
});
const GIG = view({ id: 'g1', name: '[EXAMPLE] Gig', status: 'available', people: [], complications: [] });

let host: HTMLElement; let root: Root; let board: MissionBoard | Error; let windowId: string;
const frame = (props: object = {}) => act(async () => {
  const { pushHistory, navigateHistory } = useWindowManagerStore.getState();
  root.render(createElement(WindowContext.Provider, { value: { windowId, pushHistory: (r: string) => pushHistory(windowId, r), navigateHistory: (d: -1 | 1) => navigateHistory(windowId, d) } as never }, createElement(MissionsPage, props)));
});
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === name || b.textContent!.trim() === name || b.querySelector('span')?.textContent === name);
const click = (name: string) => act(async () => { button(name)!.click(); });
const type = (field: HTMLInputElement | HTMLTextAreaElement, text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, text);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});
const said = (role: string) => host.querySelector(`[role=${role}]`)?.textContent;
const reading = () => useGMContextStore.getState().contexts.missions;
const go = (delta: -1 | 1) => act(async () => { useWindowManagerStore.getState().navigateHistory(windowId, delta); });

beforeEach(async () => {
  vi.resetAllMocks();
  board = { open: [GIG], under_way: [view({})], ended: [view({ id: 'e1', name: '[EXAMPLE] Old', status: 'failed', paid: 200, people: [], complications: [] })] };
  api.get.mockImplementation(async (url: string) => {
    if (!url.startsWith('/api/missions/board/')) return url.includes('beat-chart') ? null : { character: null };
    if (board instanceof Error) throw board;
    return board;
  });
  useSessionStore.setState({ currentSession: null });
  useWindowManagerStore.setState({ windows: [] });
  useWindowManagerStore.getState().openWindow('missions');
  windowId = useWindowManagerStore.getState().windows[0].id;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { useCampaignStore.setState({ activeCampaign: { id: 'k1' } as Campaign }); });
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); useCampaignStore.setState({ activeCampaign: null }); });

describe('the list', () => {
  it('has the jobs, the gigs and the finished ones with what they pay', async () => {
    await frame();
    expect(host.textContent).toContain('Sabotage · Dangerous job · pays 1,430 eb per person · from <Tam>');
    expect(host.textContent).toContain('Failed or partly done · 200 eb paid');
    expect(button('[EXAMPLE] Gig')!.textContent).toContain('Get in');
    expect(reading()).toBeUndefined();
  });

  it('an empty board says so and offers the form; the idea goes along', async () => {
    board = { open: [], under_way: [], ended: [] };
    await frame();
    expect(host.textContent).toContain('No gigs on the board.');
    await type(host.querySelector('textarea')!, 'trains');
    api.post.mockResolvedValue({ name: '[EXAMPLE] Rails' });
    await click('Ask for a gig');
    expect(api.post).toHaveBeenCalledWith('/api/missions/generate/k1', { type: 'datasteal', danger: 'typical', context: 'trains' });
    expect([said('status'), host.querySelector('textarea')!.value]).toEqual(['New on the board: [EXAMPLE] Rails', '']);
  });

  it('a gig that could not be written keeps the idea', async () => {
    await frame();
    await type(host.querySelector('textarea')!, 'trains');
    api.post.mockRejectedValue(new ApiError(503, 'No gig'));
    await click('Ask for a gig');
    expect([said('alert'), host.querySelector('textarea')!.value]).toEqual(['No gig', 'trains']);
  });

  it('a board that cannot be read offers another try', async () => {
    board = new Error('down');
    await act(async () => { useCampaignStore.setState({ activeCampaign: { id: 'k2' } as Campaign }); });
    await frame();
    expect(said('alert')).toBe('The Mission Board could not be read.');
    board = { open: [GIG], under_way: [], ended: [] };
    await click('Try again');
    expect([said('alert'), !!button('[EXAMPLE] Gig')]).toEqual([undefined, true]);
  });
});

describe('a gig and a job', () => {
  it('taking a gig keeps it open as a job; the GM is told its id and nothing else', async () => {
    await frame();
    await click('[EXAMPLE] Gig');
    expect(reading()).toEqual({ reading: 'g1' });
    expect(host.textContent).not.toContain('How did it end?');
    api.post.mockImplementation(async () => { board = { open: [], under_way: [{ ...GIG, status: 'active' }], ended: [] }; return {}; });
    await click('Take the job');
    expect(api.post).toHaveBeenCalledWith('/api/missions/accept/k1/g1');
    expect(host.textContent).toContain('How did it end?');
    await click('Back to the board');
    expect(reading()).toBeUndefined();
  });

  it('turning a gig down asks once more and goes back to the list', async () => {
    await frame();
    await click('[EXAMPLE] Gig');
    await click('Turn it down');
    expect(api.post).not.toHaveBeenCalled();
    api.post.mockImplementation(async () => { board = { open: [], under_way: [], ended: [] }; return {}; });
    await click('Turn it down');
    expect(api.post).toHaveBeenCalledWith('/api/missions/decline/k1/g1');
    expect([said('status'), host.textContent!.includes('No gigs on the board.'), reading()]).toEqual(['The gig is off the board.', true, undefined]);
    expect(useWindowManagerStore.getState().windows[0].historyIndex).toBe(0);
  });

  it('shows what is known, as text, and only counts the rest; objectives are ticked', async () => {
    await frame();
    await click('[EXAMPLE] Crates');
    for (const text of ['2 more you do not know yet', '1 more you do not know yet', 'Works <b>nights</b>', 'The alarm', 'A key card']) expect(host.textContent).toContain(text);
    api.post.mockResolvedValue({});
    await act(async () => { host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click(); });
    expect(api.post).toHaveBeenLastCalledWith('/api/missions/progress/k1/m1', { objective: 1, status: 'completed' });
    await click('Open again: Get out');
    expect(api.post).toHaveBeenLastCalledWith('/api/missions/progress/k1/m1', { objective: 3, status: 'pending' });
    await click('Mark as failed: Get in');
    expect(api.post).toHaveBeenLastCalledWith('/api/missions/progress/k1/m1', { objective: 1, status: 'failed' });
  });

  it('with a running session it says where the Beat Chart is', async () => {
    useSessionStore.setState({ currentSession: { id: 's1', campaign_id: 'k1', ended_at: null } as Session });
    await frame();
    await click('[EXAMPLE] Crates');
    expect(host.textContent).toContain('This session has no Beat Chart.');
    await click('Session Planner');
    expect(useWindowManagerStore.getState().windows.map((w) => w.componentKey)).toContain('sessionPlanner');
  });

  it('back and forward move between list and detail; a link opens its job, again too, and an unknown one the list', async () => {
    await frame();
    await click('[EXAMPLE] Crates');
    await go(-1);
    expect(button('Back to the board')).toBeUndefined();
    await go(1);
    expect(button('Back to the board')).toBeDefined();
    await go(-1);
    await frame({ missionId: 'g1', opened: '1' });
    expect(host.querySelector('h3')!.textContent).toBe('[EXAMPLE] Gig');
    await click('Back to the board');
    await frame({ missionId: 'g1', opened: '1' });
    expect(button('Back to the board')).toBeUndefined();
    await frame({ missionId: 'g1', opened: '2' });
    expect(button('Back to the board')).toBeDefined();
    await click('Back to the board');
    const before = useWindowManagerStore.getState().windows[0].history.length;
    await frame({ missionId: 'gone', opened: '3' });
    expect([button('Back to the board'), useWindowManagerStore.getState().windows[0].history.length]).toEqual([undefined, before]);
  });

  it('a link that opens the window waits for the board, in the development mode of React too', async () => {
    const real = board;
    let give!: () => void;
    api.get.mockImplementation((url: string) => (url.startsWith('/api/missions/board/') ? new Promise((done) => { give = () => done(real); }) : Promise.resolve(null)));
    await act(async () => { useCampaignStore.setState({ activeCampaign: { id: 'k3' } as Campaign }); });
    const element = () => { const { pushHistory, navigateHistory } = useWindowManagerStore.getState(); return createElement(StrictMode, null, createElement(WindowContext.Provider, { value: { windowId, pushHistory: (r: string) => pushHistory(windowId, r), navigateHistory: (d: -1 | 1) => navigateHistory(windowId, d) } as never }, createElement(MissionsPage, { missionId: 'g1', opened: '1' }))); };
    await act(async () => { root.render(element()); });
    expect(host.textContent).toContain('Loading...');
    await act(async () => { give(); });
    expect(useWindowManagerStore.getState().windows[0].history).toEqual(['list', 'mission:g1']);
    // With the board there from the start
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    useWindowManagerStore.setState((s) => ({ windows: s.windows.map((w) => ({ ...w, history: [], historyIndex: -1 })) }));
    await act(async () => { root.render(element()); });
    expect(useWindowManagerStore.getState().windows[0].history).toEqual(['list', 'mission:g1']);
  });

  it('a restored window keeps its place', async () => {
    useWindowManagerStore.setState((s) => ({ windows: s.windows.map((w) => ({ ...w, history: ['list', 'mission:m1'], historyIndex: 1 })) }));
    await frame();
    expect([host.querySelector('h3')!.textContent, useWindowManagerStore.getState().windows[0].history.length]).toEqual(['[EXAMPLE] Crates', 2]);
  });

  it('closing the window or switching the campaign clears what the GM is told', async () => {
    await frame({ missionId: 'm1', opened: '1' });
    expect(reading()).toEqual({ reading: 'm1' });
    board = { open: [], under_way: [], ended: [] };
    await act(async () => { useCampaignStore.setState({ activeCampaign: { id: 'k2' } as Campaign }); });
    expect(reading()).toBeUndefined();
  });
});

describe('how it ended (#622)', () => {
  const open = async (patch: Partial<MissionView> = {}) => { board = { open: [], under_way: [view(patch)], ended: [] }; await frame({ missionId: 'm1', opened: '1' }); };
  const pay = () => host.querySelector<HTMLInputElement>('input[inputmode=numeric]')!;

  it('a finished job pays without asking for an amount, and the result stays on screen', async () => {
    await open();
    api.post.mockImplementation(async () => { board = { open: [], under_way: [], ended: [view({ status: 'completed', paid: 1430 })] }; return { mission: view({}), paid: 1430 }; });
    await click('Done, 1,430 eb');
    expect(api.post).toHaveBeenCalledWith('/api/missions/complete/k1/m1', { outcome: 'success' });
    expect([said('status'), host.textContent!.includes('Done · 1,430 eb paid'), reading()]).toEqual(['[EXAMPLE] Crates: 1,430 eb paid.', true, undefined]);
  });

  it('half a job sends what the GM gives, whole amounts only, and a refusal is shown', async () => {
    await open();
    await type(pay(), '7.5');
    expect(button('Partly done')!.disabled).toBe(true);
    await type(pay(), '700');
    api.post.mockRejectedValue(new ApiError(409, 'Refused'));
    await click('Partly done');
    expect(api.post).toHaveBeenCalledWith('/api/missions/complete/k1/m1', { outcome: 'partial', pay: 700 });
    expect(said('alert')).toBe('Refused');
  });

  it('an older job without a danger needs an amount', async () => {
    await open({ danger: undefined, pay: undefined });
    expect(button('Done, with the pay entered')!.disabled).toBe(true);
    await type(pay(), '250');
    api.post.mockResolvedValue({ mission: view({}), paid: 250 });
    await click('Done, with the pay entered');
    expect(api.post).toHaveBeenCalledWith('/api/missions/complete/k1/m1', { outcome: 'success', pay: 250 });
  });

  it('a failed job says that the heat rose', async () => {
    await open();
    api.post.mockResolvedValue({ mission: view({}), paid: 0, heat: { from: 2, to: 3 } });
    await act(async () => { [...host.querySelectorAll<HTMLButtonElement>('section[aria-label="How did it end?"] button')].find((b) => b.textContent === 'Failed')!.click(); });
    expect(api.post).toHaveBeenCalledWith('/api/missions/complete/k1/m1', { outcome: 'failure', pay: 0 });
    expect(said('status')).toContain('Corpo heat rose from 2 to 3.');
  });
});
