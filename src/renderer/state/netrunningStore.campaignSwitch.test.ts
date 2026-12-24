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
import { dispatchNetrunAction, useNetrunningStore } from './netrunningStore';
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
  generatedFloors: null, error: null, iceDataMissing: false, loading: false, lastRoll: null, lastScan: null, scanError: null,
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
    expect(useDiceStore.getState().pendingRoll).toBeNull();
  });

  it.each(outcomes)('%s changes nothing and reports nothing to show', async (_name, act) => {
    expect(await act()).toEqual({ ok: false, iceDataMissing: false });
    expect(store()).toMatchObject(before);
  });
});
