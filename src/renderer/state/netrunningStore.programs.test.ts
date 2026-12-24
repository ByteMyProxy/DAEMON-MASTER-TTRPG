// #563: the program_update fence and the loadout buttons reach the Activate / Deactivate routes. Invented [EXAMPLE] data.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { apiClient } from '@/lib/api';
import { dispatchNetrunAction, useNetrunningStore } from './netrunningStore';
import { useCampaignStore } from './campaignStore';
import type { Campaign } from '@shared/types/campaign';
import type { NetrunState } from '@shared/types/netrun';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const dive = { active: true, brain_damage: 0, floors: [], programs: [], encounter_log: [] } as unknown as NetrunState;

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue({ state: dive });
  api.post.mockResolvedValue({ netrun_state: dive });
  useCampaignStore.setState({ activeCampaign: { id: A } as Campaign });
  useNetrunningStore.setState({ state: dive });
});

describe('program_update', () => {
  it.each([
    [{ program_name: '[EXAMPLE] Wall', status: 'rezzed' }, 'rezz', { programName: '[EXAMPLE] Wall' }],
    [{ program_name: '[EXAMPLE] Wall', program_id: 'p2', status: 'deactivated' }, 'deactivate', { programId: 'p2', programName: '[EXAMPLE] Wall' }],
    [{ program_name: '[EXAMPLE] Hound', status: 'rezzed', ice_id: 'ice-0-1' }, 'rezz', { programName: '[EXAMPLE] Hound', iceId: 'ice-0-1' }],
    [{ program_name: '[EXAMPLE] Hound', status: 'deactivated', ice_id: 'ice-0-1' }, 'deactivate', { programName: '[EXAMPLE] Hound' }],
  ])('%j', async (payload, route, body) => {
    await dispatchNetrunAction(A, { action: 'program_update', payload });
    expect(api.post.mock.calls).toEqual([[`/api/netrunning/${route}-program/${A}`, body]]);
  });

  it('any other status changes nothing', async () => {
    await dispatchNetrunAction(A, { action: 'program_update', payload: { program_name: '[EXAMPLE] Wall', status: 'destroyed' } });
    expect(api.post).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: 'rezzed', ice_id: null }, 'rezz'], [{ status: 'deactivated', ice_id: '' }, 'deactivate'],
  ])('an ice_id left empty is none: %j (#586)', async (over, route) => {
    await dispatchNetrunAction(A, { action: 'program_update', payload: { program_name: '[EXAMPLE] Wall', ...over } });
    expect(api.post.mock.calls).toEqual([[`/api/netrunning/${route}-program/${A}`, { programName: '[EXAMPLE] Wall' }]]);
  });

  it('an ice_id that is no id posts nothing: the program must not go after another one (#586)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await dispatchNetrunAction(A, { action: 'program_update', payload: { program_name: '[EXAMPLE] Hound', status: 'rezzed', ice_id: 'the big one' } });
    expect(api.post).not.toHaveBeenCalled();
  });
});

it('a rolled Architecture is sent with its place and owner (#586)', async () => {
  api.post.mockResolvedValue({ floors: [] });
  api.get.mockResolvedValue({ architectures: [] });
  await useNetrunningStore.getState().generateArchitecture(A, 'n', 'basic', undefined, undefined, { location: '[EXAMPLE] Bar' });
  expect(api.post.mock.calls).toEqual([[`/api/netrunning/generate/${A}`, { name: 'n', difficulty: 'basic', arch_meta: { location: '[EXAMPLE] Bar' } }]]);
});
