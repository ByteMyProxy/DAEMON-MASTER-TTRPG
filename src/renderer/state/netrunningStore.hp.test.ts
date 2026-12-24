// #472: the server writes Black ICE brain damage and fire to the saved HP. The store keeps no client HP delta and
// re-reads the combat status after each netrun action that can hurt the player.
import { beforeEach, describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
  };
});

import { apiClient } from '@/lib/api';
import { useNetrunningStore } from './netrunningStore';
import { useCombatStore } from './combatStore';
import type { CombatStatus } from '@shared/types/combat';
import type { NetrunState } from '@shared/types/netrun';

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';

const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };

const status = { hp: { current: 30, max: 40 } } as unknown as CombatStatus;
const dive = (brain_damage: number) => ({ active: true, brain_damage, floors: [] }) as unknown as NetrunState;

let fetchStatus: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  fetchStatus = vi.fn().mockResolvedValue(undefined);
  useCombatStore.setState({ status, fetchStatus });
  useNetrunningStore.setState({ state: dive(0) });
});

describe('netrunningStore HP (#472)', () => {
  it('a rising brain_damage in fetchState leaves the combat status untouched', async () => {
    api.get.mockResolvedValue({ state: dive(7) });
    await useNetrunningStore.getState().fetchState(CAMPAIGN);
    expect(useNetrunningStore.getState().state?.brain_damage).toBe(7);
    expect(useCombatStore.getState().status).toBe(status);
    expect(fetchStatus).not.toHaveBeenCalled();
  });

  it('jackIn re-reads the combat status once', async () => {
    api.post.mockResolvedValue({ netrun_state: dive(0) });
    await useNetrunningStore.getState().jackIn(CAMPAIGN, 'arch');
    expect(fetchStatus).toHaveBeenCalledTimes(1);
    expect(fetchStatus).toHaveBeenCalledWith(CAMPAIGN);
  });

  it('endTurn re-reads the combat status once', async () => {
    api.post.mockResolvedValue({ netrun_state: dive(3) });
    await useNetrunningStore.getState().endTurn(CAMPAIGN);
    expect(fetchStatus).toHaveBeenCalledTimes(1);
    expect(fetchStatus).toHaveBeenCalledWith(CAMPAIGN);
  });

  it('jackOut re-reads the combat status once', async () => {
    api.post.mockResolvedValue({ netrun_state: { ...dive(2), active: false } });
    await useNetrunningStore.getState().jackOut(CAMPAIGN, false);
    expect(fetchStatus).toHaveBeenCalledTimes(1);
    expect(fetchStatus).toHaveBeenCalledWith(CAMPAIGN);
  });

  it('a failed action does not re-read the combat status', async () => {
    api.post.mockRejectedValue(new Error('boom'));
    await useNetrunningStore.getState().endTurn(CAMPAIGN);
    expect(fetchStatus).not.toHaveBeenCalled();
  });

  it('after the run a moved Turn re-reads the status only while the cyberdeck burns (#569)', async () => {
    const { useCampaignStore } = await import('./campaignStore');
    useCampaignStore.setState({ activeCampaign: { id: CAMPAIGN } as never });
    useNetrunningStore.setState({ state: { ...dive(0), active: false } });
    api.get.mockResolvedValue({ state: { ...dive(0), active: false } });
    useCombatStore.setState({ encounter: { turn_version: 1 } as never });
    expect(fetchStatus).not.toHaveBeenCalled();
    useCombatStore.setState({ status: { ...status, on_fire: true } });
    useCombatStore.setState({ encounter: { turn_version: 2 } as never });
    expect(fetchStatus).toHaveBeenCalledTimes(1);
    useCampaignStore.setState({ activeCampaign: null });
  });
});
