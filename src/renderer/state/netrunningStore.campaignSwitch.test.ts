// Epic #675 final review: an answer or failure for a campaign the player has left changes nothing on screen.
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
  };
});

import { apiClient } from '@/lib/api';
import { useCampaignStore } from './campaignStore';
import { useCombatStore } from './combatStore';
import { useDiceStore } from './diceStore';
import { useGMContextStore } from './gmContextStore';
import { dispatchNetrunAction, useNetrunningStore } from './netrunningStore';
import type { Campaign } from '@shared/types/campaign';
import type { NetrunState } from '@shared/types/netrun';

const LEFT = '11111111-1111-4111-8111-111111111111';
const NOW = '99999999-9999-4999-8999-999999999999';
const api = apiClient as unknown as Record<'get' | 'post' | 'put' | 'patch' | 'delete', ReturnType<typeof vi.fn>>;
const activate = (id: string) => useCampaignStore.setState({ activeCampaign: { id } as Campaign });
const store = () => useNetrunningStore.getState();

/** What the store shows of a campaign without a run. */
const EMPTY = {
  state: null, architectureList: [], generatedFloors: null, error: null, dataMissing: null, loading: false, lastRoll: null,
  lastScan: null, scanError: null, defenses: [], pendingArchitectureName: null,
};
const before = {
  state: { active: true, brain_damage: 1, floors: [] } as unknown as NetrunState,
  architectureList: [{ name: '[EXAMPLE] Shown' }] as never,
  generatedFloors: null, error: null, dataMissing: null, loading: false, lastRoll: null, lastScan: null, scanError: null,
};
const dive = { active: true, brain_damage: 9, floors: [] };
const roll = { d10Roll: 5, total: 9, critical: false, fumble: false, modifier: 0, applied_modifiers: [] };
const answer = {
  state: dive, netrun_state: dive, floors: [], architectures: [{ name: '[EXAMPLE] Late' }],
  result: { success: true, log: 'x', iceRoll: 1, playerTotal: 2, roll }, roll, rank: 4,
};

const actions: [string, () => Promise<unknown>][] = [
  ['fetchState', () => store().fetchState(LEFT)],
  ['fetchArchitectures', () => store().fetchArchitectures(LEFT)],
  ['deleteArchitecture', () => store().deleteArchitecture(LEFT, '[EXAMPLE] Shown')],
  ['jackIn', () => store().jackIn(LEFT, 'arch')],
  ['endTurn', () => store().endTurn(LEFT)],
  ['jackOut', () => store().jackOut(LEFT, false)],
  ['slideIce', () => store().slideIce(LEFT, { id: 'ice-0-0', name: '[EXAMPLE] Hound' } as never, 1)],
  ['scan', () => store().scan(LEFT)],
  ['backdoor', () => store().tryAbility(LEFT, 'backdoor')],
  ['operateNode', () => store().operateNode(LEFT, '1')],
  ['workOnVirus', () => store().workOnVirus(LEFT)],
  ['dropVirus', () => store().dropVirus(LEFT)],
  ['resolveCheck', () => store().resolveCheck(LEFT, 9, 5)],
  ['password_known', () => dispatchNetrunAction(LEFT, { action: 'password_known', payload: { level: '1' } })],
];
const outcomes: [string, () => Promise<unknown>][] = [
  ['generateArchitecture', () => store().generateArchitecture(LEFT, 'arch', 'standard')],
  ['importArchitecture', () => store().importArchitecture(LEFT, 'arch', [])],
];

let fetchStatus: ReturnType<typeof vi.fn>;
beforeEach(async () => {
  api.get.mockResolvedValue({ state: null });
  activate(LEFT);
  await vi.waitFor(() => expect(store().loading).toBe(false));
  vi.resetAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  fetchStatus = vi.fn().mockResolvedValue(undefined);
  useCombatStore.setState({ fetchStatus });
  useNetrunningStore.setState(before);
});
afterEach(() => { useCampaignStore.setState({ activeCampaign: null }); vi.restoreAllMocks(); });

const answers = [
  ['a late answer', async () => { activate(NOW); return answer; }],
  ['a late failure', async () => { activate(NOW); throw new Error('boom'); }],
] as const;

describe.each(answers)('%s for a campaign the player has left', (_kind, reply) => {
  beforeEach(() => {
    for (const m of Object.values(api)) m.mockImplementation(reply);
    api.get.mockImplementation((url: string) => (url.includes(NOW) ? Promise.resolve({ state: null }) : reply()));
  });

  it.each(actions)('%s changes nothing', async (_name, act) => {
    await act();
    expect(store()).toMatchObject(EMPTY);
    expect(fetchStatus).not.toHaveBeenCalled();
    expect(useDiceStore.getState().pendingRoll).toBeNull();
  });

  it.each(outcomes)('%s changes nothing and reports nothing to show', async (_name, act) => {
    expect(await act()).toEqual({ ok: false, dataMissing: false });
    expect(store()).toMatchObject(EMPTY);
  });
});

describe('another campaign is opened (epic #586 final review)', () => {
  const theirs = { active: true, floors: [{ level: '0', ice: [] }, { level: '1', ice: [] }], current_floor: 0, netrunners: [{ id: 'runner-1', name: '[EXAMPLE] Vex', status: 'active' }] };
  const posted = () => [...api.post.mock.calls, ...api.delete.mock.calls].map(([url]) => url as string);

  it('its own run is read at once, and nothing of the last campaign stays', async () => {
    const own = { active: true, floors: [], brain_damage: 3 };
    api.get.mockResolvedValue({ state: own });
    useNetrunningStore.setState({ ...before, lastRoll: { total: 1 } as never, generatedFloors: [], error: 'x', dataMissing: 'x', pendingArchitectureName: 'net' });
    activate(NOW);
    expect(store()).toMatchObject({ ...EMPTY, loading: true });
    await vi.waitFor(() => expect(store().state).toEqual(own));
    expect(api.get.mock.calls.map(([url]) => url).filter((url) => String(url).startsWith('/api/netrunning/'))).toEqual([`/api/netrunning/status/${NOW}`]);
  });

  it('a GM fence of the new campaign never uses the run of the last one', async () => {
    api.get.mockResolvedValue({ state: null });
    useNetrunningStore.setState({ state: theirs as never });
    activate(NOW);
    await dispatchNetrunAction(NOW, { action: 'netrunner_leaves', payload: { name: '[EXAMPLE] Vex' } });
    await dispatchNetrunAction(NOW, { action: 'move_floor', payload: { level: '1' } });
    expect(posted()).toEqual([]);
  });

  it('the GM keeps the netrunning rules while the campaign has Architectures, whichever answer comes last', async () => {
    const known = () => useGMContextStore.getState().contexts;
    let status = (_: unknown) => {};
    api.get.mockImplementation((url: string) => (url.includes('status') ? new Promise((r) => { status = r; }) : Promise.resolve({ architectures: [{ name: 'net' }] })));
    activate(NOW);
    await store().fetchArchitectures(NOW);
    status({ state: null });
    await vi.waitFor(() => expect(store().loading).toBe(false));
    expect(known()).toMatchObject({ netrunning: { active: false } });
    useNetrunningStore.setState({ state: { active: true, floors: [] } as never });
    await store().fetchArchitectures(NOW);
    expect(known()).toMatchObject({ netrunning: { active: true } });
    useCampaignStore.setState({ activeCampaign: null });
    expect(known()).not.toHaveProperty('netrunning');
  });

  it('a campaign closed while its run was being read leaves nothing behind', async () => {
    let answerIt = (_: unknown) => {};
    api.get.mockImplementation(() => new Promise((r) => { answerIt = r; }));
    activate(NOW);
    useCampaignStore.setState({ activeCampaign: null });
    answerIt({ state: theirs });
    await new Promise((r) => setTimeout(r));
    expect(store()).toMatchObject(EMPTY);
  });

  it('no campaign open: the store is empty and asks nothing', () => {
    useCampaignStore.setState({ activeCampaign: null });
    expect(store()).toMatchObject(EMPTY);
    expect(api.get).not.toHaveBeenCalled();
  });

  it.each(['password_known', 'virus_removed'])('%s with an Architecture that is no name asks nothing', async (action) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await dispatchNetrunAction(LEFT, { action, payload: { level: '1', id: 'virus-1', architecture: { name: 'x' } } } as never);
    expect(posted()).toEqual([]);
    api.post.mockResolvedValue({});
    api.get.mockResolvedValue({ state: null, architectures: [] });
    await dispatchNetrunAction(LEFT, { action, payload: { level: '1', id: 'virus-1', architecture: null } } as never);
    expect(posted()).toHaveLength(1);
  });
});
