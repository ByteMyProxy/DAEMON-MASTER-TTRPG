// #579: the GM's fences for an enemy Netrunner, and the tracker and the run keeping each other up to date. Invented [EXAMPLE] data.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { apiClient } from '@/lib/api';
import { dispatchNetrunAction, useNetrunningStore } from './netrunningStore';
import { useCampaignStore } from './campaignStore';
import { useCombatStore } from './combatStore';
import type { Campaign } from '@shared/types/campaign';
import type { EnemyRunner, NetrunState } from '@shared/types/netrun';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const api = apiClient as unknown as Record<'get' | 'post' | 'delete', ReturnType<typeof vi.fn>>;
const VEX: EnemyRunner = { id: 'runner-1', name: '[EXAMPLE] Vex', interface: 4, hp: { current: 30, max: 30 }, programs: [], status: 'active', met: 1, combatant: { encounter: 'e', id: 'c1' } };
const dive = (over: Partial<NetrunState> = {}) => ({ active: true, brain_damage: 0, current_floor: 0, floors: [], programs: [], encounter_log: [], netrunners: [VEX], ...over }) as unknown as NetrunState;
const encounter = (hp: number, over: object = {}) => ({ id: 'e', turn_version: 1, combatants: [{ id: 'c1', hp: { current: hp, max: 30 }, defeated: false, ...over }, { id: 'c2', hp: { current: 9, max: 9 }, defeated: false }] }) as never;
const reads = (part: string) => api.get.mock.calls.filter(([url]) => String(url).includes(part)).length;

beforeEach(() => {
  useCampaignStore.setState({ activeCampaign: { id: A } as Campaign });
  vi.clearAllMocks(); // opening the campaign reads its run once
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  useNetrunningStore.setState({ state: null });
  useCombatStore.setState({ encounter: null });
  useNetrunningStore.setState({ state: dive() });
  api.get.mockResolvedValue({ state: dive() });
  api.post.mockResolvedValue({ netrun_state: dive() });
  api.delete.mockResolvedValue({ netrun_state: dive() });
});
afterEach(() => { vi.restoreAllMocks(); });

describe('fences', () => {
  it('netrunner_enters posts only what the GM gave', async () => {
    await dispatchNetrunAction(A, { action: 'netrunner_enters', payload: { name: 'V', interface: 4, hp: 30, programs: ['P'], hardware: ['H'], combatant_id: 'c1' } });
    await dispatchNetrunAction(A, { action: 'netrunner_enters', payload: { name: 'V', hp: null } });
    await dispatchNetrunAction(A, { action: 'netrunner_enters', payload: { name: 7 } });
    expect(api.post.mock.calls).toEqual([
      [`/api/netrunning/netrunner/${A}`, { name: 'V', interface: 4, hp: 30, programs: ['P'], hardware: ['H'], combatantId: 'c1' }], [`/api/netrunning/netrunner/${A}`, { name: 'V' }],
    ]);
    expect(reads('netrunning/status')).toBe(2);
  });

  it('netrunner_leaves finds them by id or name; an unknown one posts nothing', async () => {
    await dispatchNetrunAction(A, { action: 'netrunner_leaves', payload: { id: 'runner-1' } });
    await dispatchNetrunAction(A, { action: 'netrunner_leaves', payload: { name: ' [example] vex ' } });
    expect(api.delete.mock.calls.map(([url]) => url)).toEqual(Array(2).fill(`/api/netrunning/netrunner/${A}/runner-1`));
    for (const payload of [{ id: 'runner-9' }, { id: '../x' }, { name: 'x' }, {}]) await dispatchNetrunAction(A, { action: 'netrunner_leaves', payload });
    expect(api.delete).toHaveBeenCalledTimes(2);
    useCombatStore.setState({ encounter: encounter(30) });
    await dispatchNetrunAction(A, { action: 'netrunner_leaves', payload: { id: 'runner-1', safe: false } });
    expect(api.delete.mock.calls.at(-1)![0]).toBe(`/api/netrunning/netrunner/${A}/runner-1?safe=false`);
    expect(reads('/api/game/encounter')).toBeGreaterThan(0); // what they took on the way out is on their row
  });
});

describe('the tracker and the run', () => {
  it('a change to their HP or a defeat re-reads the run; another combatant does not', async () => {
    useCombatStore.setState({ encounter: encounter(30) });
    const before = reads('netrunning/status');
    useCombatStore.setState({ encounter: encounter(30) });
    expect(reads('netrunning/status')).toBe(before);
    useCombatStore.setState({ encounter: encounter(20) });
    await vi.waitFor(() => expect(reads('netrunning/status')).toBe(before + 1));
    useCombatStore.setState({ encounter: encounter(20, { defeated: true }) });
    await vi.waitFor(() => expect(reads('netrunning/status')).toBe(before + 2));
  });

  it('an attack re-reads the fight, whoever was hit: a Demon that goes down frees its Defenses (#586)', async () => {
    useCombatStore.setState({ encounter: encounter(30) });
    const roll = { total: 13, d10: 9, applied_modifiers: [], modifier: 0 };
    api.post.mockResolvedValue({ netrun_state: dive(), result: { success: true, iceRoll: 6, playerTotal: 13, roll, log: '' }, success: true, iceRoll: 6, playerTotal: 13, roll, log: '' });
    const before = reads('/encounter/');
    await useNetrunningStore.getState().fightIce(A, 'zap', VEX);
    expect(useNetrunningStore.getState().error).toBeNull();
    expect(reads('/encounter/')).toBe(before + 1);
    expect(JSON.stringify(useNetrunningStore.getState().lastRoll)).toContain('Vex Interface');
    useCombatStore.setState({ encounter: encounter(30) });
    await useNetrunningStore.getState().fightIce(A, 'zap', { id: 'ice-0-0', name: 'Near', rez: { current: 1, max: 1 }, def: 1 } as never);
    expect(reads('/encounter/')).toBe(before + 2);
  });

  it.each([
    ['jackIn', () => useNetrunningStore.getState().jackIn(A, 'arch')],
    ['jackOut', () => useNetrunningStore.getState().jackOut(A, true)],
    ['tryAbility', () => useNetrunningStore.getState().tryAbility(A, 'control')],
    ['workOnVirus', () => useNetrunningStore.getState().workOnVirus(A)],
    ['deleteArchitecture', () => useNetrunningStore.getState().deleteArchitecture(A, 'lab')],
    ['generateArchitecture', () => useNetrunningStore.getState().generateArchitecture(A, 'lab', 'basic')],
    ['importArchitecture', () => useNetrunningStore.getState().importArchitecture(A, 'lab', [])],
    ['virus_removed', () => dispatchNetrunAction(A, { action: 'virus_removed', payload: { id: 'virus-1', architecture: 'lab' } })],
  ] as const)('%s re-reads the fight: a Defense can have a new controller (#586)', async (_name, go) => {
    useCombatStore.setState({ encounter: encounter(30) });
    api.post.mockResolvedValue({ netrun_state: dive(), floors: [] });
    api.get.mockResolvedValue({ state: dive(), architectures: [] });
    const before = reads('/encounter/');
    await go();
    expect(reads('/encounter/')).toBe(before + 1);
  });

  it('the Architecture list is read again when the run ends, not while it goes on (#586)', async () => {
    await useNetrunningStore.getState().endTurn(A);
    expect(reads('architectures-meta')).toBe(0);
    api.post.mockResolvedValue({ netrun_state: dive({ active: false }) });
    await useNetrunningStore.getState().jackOut(A, true);
    expect(reads('architectures-meta')).toBe(1);
  });
});
