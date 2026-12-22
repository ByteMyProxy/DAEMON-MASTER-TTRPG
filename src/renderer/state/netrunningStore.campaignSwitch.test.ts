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
import { useNetrunningStore } from './netrunningStore';
import type { Campaign } from '@shared/types/campaign';
import type { NetrunState } from '@shared/types/netrun';

const LEFT = '11111111-1111-4111-8111-111111111111';
const NOW = '99999999-9999-4999-8999-999999999999';
const api = apiClient as unknown as Record<'get' | 'post' | 'put' | 'patch' | 'delete', ReturnType<typeof vi.fn>>;
const activate = (id: string) => useCampaignStore.setState({ activeCampaign: { id } as Campaign });
const store = () => useNetrunningStore.getState();

const before = {
  state: { active: true, brain_damage: 1, floors: [] } as unknown as NetrunState,
  architectureList: [{ name: '[EXAMPLE] Shown' }] as never,
  loadout: [{ deck: '[EXAMPLE] Deck', programs: ['Shown'] }],
  generatedFloors: null, error: null, iceDataMissing: false, loading: false,
};
const dive = { active: true, brain_damage: 9, floors: [] };
const answer = {
  state: dive, netrun_state: dive, floors: [], architectures: [{ name: '[EXAMPLE] Late' }], loadout: [],
  result: { success: true, log: 'x', iceRoll: 1, playerTotal: 2 },
};

const actions: [string, () => Promise<unknown>][] = [
  ['fetchState', () => store().fetchState(LEFT)],
  ['fetchArchitectures', () => store().fetchArchitectures(LEFT)],
  ['deleteArchitecture', () => store().deleteArchitecture(LEFT, '[EXAMPLE] Shown')],
  ['jackIn', () => store().jackIn(LEFT, 'arch', 4)],
  ['endTurn', () => store().endTurn(LEFT)],
  ['jackOut', () => store().jackOut(LEFT, false)],
];
const outcomes: [string, () => Promise<unknown>][] = [
  ['generateArchitecture', () => store().generateArchitecture(LEFT, { name: 'arch' } as never)],
  ['importArchitecture', () => store().importArchitecture(LEFT, 'arch', [])],
];

let fetchStatus: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  fetchStatus = vi.fn().mockResolvedValue(undefined);
  useCombatStore.setState({ fetchStatus });
  useNetrunningStore.setState(before);
  activate(LEFT);
});
afterEach(() => { useCampaignStore.setState({ activeCampaign: null }); vi.restoreAllMocks(); });

const answers = [
  ['a late answer', async () => { activate(NOW); return answer; }],
  ['a late failure', async () => { activate(NOW); throw new Error('boom'); }],
] as const;

describe.each(answers)('%s for a campaign the player has left', (_kind, reply) => {
  beforeEach(() => { for (const m of Object.values(api)) m.mockImplementation(reply); });

  it.each(actions)('%s changes nothing', async (_name, act) => {
    await act();
    expect(store()).toMatchObject(before);
    expect(fetchStatus).not.toHaveBeenCalled();
  });

  it.each(outcomes)('%s changes nothing and reports nothing to show', async (_name, act) => {
    expect(await act()).toEqual({ ok: false, iceDataMissing: false });
    expect(store()).toMatchObject(before);
  });
});

describe('deck loadout: bound to the open sheet, not to the active campaign', () => {
  const entry = (program: string) => [{ deck: '[EXAMPLE] Deck', programs: [program] }];

  it('shows and saves the loadout of a sheet whose campaign is not active', async () => {
    activate(NOW);
    api.get.mockResolvedValue({ loadout: entry('Stored') });
    await store().fetchLoadout(LEFT);
    expect(store().loadout).toEqual(entry('Stored'));

    api.put.mockResolvedValue({ loadout: entry('Saved') });
    await store().updateLoadout(LEFT, '[EXAMPLE] Deck', ['Saved']);
    expect(store().loadout).toEqual(entry('Saved'));
  });

  it('clears the previous sheet at once and drops its late answers', async () => {
    api.get.mockResolvedValue({ loadout: entry('First') });
    await store().fetchLoadout(LEFT);

    let answerLeft: (v: unknown) => void = () => undefined;
    let failLeft: (e: Error) => void = () => undefined;
    api.get.mockReturnValueOnce(new Promise((resolve) => { answerLeft = resolve; }));
    api.put.mockReturnValueOnce(new Promise((_resolve, reject) => { failLeft = reject; }));
    const late = [store().fetchLoadout(LEFT), store().updateLoadout(LEFT, '[EXAMPLE] Deck', [])];

    api.get.mockResolvedValue({ loadout: entry('Second') });
    const opened = store().fetchLoadout(NOW);
    expect(store().loadout).toEqual([]);
    await opened;
    answerLeft({ loadout: entry('Late') });
    failLeft(new Error('boom'));
    await Promise.all(late);
    expect(store()).toMatchObject({ loadout: entry('Second'), error: null });
  });
});
