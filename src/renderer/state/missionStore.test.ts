// #24: the Mission Board of the active campaign and what the GM's message does to it. Invented [EXAMPLE] data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});
vi.mock('@/lib/campaignCharacter', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/campaignCharacter')>(), characterChanged: vi.fn(async () => undefined), readCampaignCharacter: vi.fn(async () => ({ characterId: null })),
}));

import { ApiError, apiClient } from '@/lib/api';
import { characterChanged } from '@/lib/campaignCharacter';
import { readAgain } from '@/lib/readAgain';
import type { Campaign } from '@shared/types/campaign';
import type { Session } from '@shared/types/session';
import type { MissionBoard } from '@shared/rules/missions';
import { useBeatChartStore } from './beatChartStore';
import { useCampaignStore } from './campaignStore';
import { useMissionStore } from './missionStore';
import { useReputationStore } from './reputationStore';
import { useRestoreRevisionStore } from './restoreRevisionStore';
import { useSessionStore } from './sessionStore';

const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
const store = () => useMissionStore.getState();
const board = (...names: string[]) => ({ open: names.map((name) => ({ id: name, name })), under_way: [], ended: [] }) as unknown as MissionBoard;
const held = <T>() => { let give!: (value: T) => void; const promise = new Promise<T>((a) => { give = a; }); return { promise, give }; };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const step = { known: [], done: [1], failed: [], told: [], happened: [] };
const to = (id: string | null) => useCampaignStore.setState({ activeCampaign: id === null ? null : { id } as Campaign });

let boards: Record<string, unknown>;
beforeEach(async () => {
  to(null);
  vi.clearAllMocks();
  boards = { a: board('one'), b: board('other') };
  api.get.mockReset().mockImplementation(async (url: string) => {
    const answer = boards[url.split('/').at(-1)!];
    if (!url.startsWith('/api/missions/board/')) return {};
    if (answer instanceof Error) throw answer;
    return answer;
  });
  api.post.mockReset().mockResolvedValue({});
  useSessionStore.setState({ currentSession: null });
  to('a');
  await settle();
});

describe('the board', () => {
  it('is the active campaign\'s, and another campaign begins empty', async () => {
    expect(store().board).toEqual(board('one'));
    boards.b = new Error('down');
    to('b');
    expect(store()).toMatchObject({ campaignId: 'b', board: null });
    await settle();
    expect(store()).toMatchObject({ board: null, unread: true, loading: false });
  });

  it('a read that fails keeps the board there is; a late answer never takes the place of a newer one', async () => {
    boards.a = new Error('down');
    await store().load('a');
    expect(store()).toMatchObject({ board: board('one'), unread: true });
    const slow = held<unknown>();
    api.get.mockImplementationOnce(() => slow.promise);
    const first = store().load('a');
    boards.a = board('two');
    await store().load('a');
    slow.give(board('old'));
    await first;
    expect(store()).toMatchObject({ board: board('two'), unread: false });
  });
});

it('an undo and a restored snapshot read the board again', async () => {
  boards.a = board('then');
  await readAgain('a', undefined).catch(() => undefined);
  await settle();
  expect(store().board).toEqual(board('then'));
});

describe('the player', () => {
  it('a gig is written and the board read again', async () => {
    api.post.mockResolvedValue({ name: '[EXAMPLE] Run' });
    boards.a = board('one', 'two');
    expect(await store().generate({ type: 'sabotage', danger: 'easy', idea: ' trains ' })).toBe(true);
    expect(api.post).toHaveBeenCalledWith('/api/missions/generate/a', { type: 'sabotage', danger: 'easy', context: 'trains' });
    expect(store()).toMatchObject({ board: board('one', 'two'), writing: null, note: { text: 'New on the board: [EXAMPLE] Run', failed: false } });
  });

  it.each([
    [new ApiError(409, 'The board is full'), 'The board is full'], [new ApiError(503, 'No gig'), 'No gig'], [new ApiError(500, 'stack'), 'The gig could not be written'], [new Error('net'), 'It is not certain that this worked'],
  ])('a failure is said: %s', async (err, text) => {
    api.post.mockRejectedValue(err);
    expect(await store().generate({ type: 'sabotage', danger: 'easy', idea: '' })).toBe(false);
    expect(store()).toMatchObject({ writing: null, note: { text, failed: true } });
  });

  it('one thing at a time; what comes back after a campaign switch changes nothing', async () => {
    const slow = held<object>();
    api.post.mockImplementationOnce(() => slow.promise);
    const gig = store().generate({ type: 'sabotage', danger: 'easy', idea: '' });
    expect([store().writing, await store().accept('one')]).toEqual(['gig', false]);
    to('b');
    slow.give({ name: 'late' });
    expect(await gig).toBe(false);
    expect(store()).toMatchObject({ campaignId: 'b', board: board('other'), writing: null, note: null });
  });

  it('one from before a switch there and back does not end a later one', async () => {
    const [first, second] = [held<object>(), held<object>()];
    api.post.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    const gig = { type: 'sabotage', danger: 'easy', idea: '' } as const;
    const old = store().generate(gig);
    to('b'); to('a');
    await settle();
    const now = store().generate(gig);
    first.give({ name: 'old' });
    await old;
    expect(store()).toMatchObject({ writing: 'gig', note: null });
    second.give({ name: 'new' });
    expect([await now, store().writing, store().note!.text]).toEqual([true, null, 'New on the board: new']);
  });

  it('a snapshot restored meanwhile: no chart for a job that may be gone', async () => {
    const planFor = vi.spyOn(useBeatChartStore.getState(), 'planFor').mockResolvedValue();
    useSessionStore.setState({ currentSession: { id: 's1', campaign_id: 'a', ended_at: null } as Session });
    api.post.mockImplementationOnce(async () => { useRestoreRevisionStore.getState().bump(); return {}; });
    await store().accept('one');
    expect(planFor).not.toHaveBeenCalled();
    planFor.mockRestore();
  });

  it('a job taken asks for a chart of the running session, about this job', async () => {
    const planFor = vi.spyOn(useBeatChartStore.getState(), 'planFor').mockResolvedValue();
    await store().accept('one');
    useSessionStore.setState({ currentSession: { id: 's9', campaign_id: 'b', ended_at: null } as Session });
    await store().accept('one');
    expect(planFor).not.toHaveBeenCalled();
    useSessionStore.setState({ currentSession: { id: 's1', campaign_id: 'a', ended_at: null } as Session });
    api.post.mockRejectedValueOnce(new ApiError(409, 'full'));
    await store().accept('one');
    expect(planFor).not.toHaveBeenCalled();
    await store().accept('one');
    expect(planFor.mock.calls).toEqual([['s1', 'one']]);
    planFor.mockRestore();
  });

  it('a failed job says what the heat did, and the reputation and the character are read again', async () => {
    const fetch = vi.spyOn(useReputationStore.getState(), 'fetch').mockResolvedValue();
    api.post.mockResolvedValue({ mission: { name: '[EXAMPLE] Run' }, paid: 0, heat: { from: 2, to: 3 } });
    await store().complete('one', 'failure', 0);
    expect(api.post).toHaveBeenCalledWith('/api/missions/complete/a/one', { outcome: 'failure', pay: 0 });
    expect(store().note).toEqual({ text: '[EXAMPLE] Run: nothing paid. Corpo heat rose from 2 to 3.', failed: false });
    expect(fetch).toHaveBeenCalledWith('a');
    api.post.mockResolvedValue({ mission: { name: '[EXAMPLE] Run' }, paid: 1430 });
    await store().complete('one', 'success');
    expect(store().note!.text).toBe('[EXAMPLE] Run: 1,430 eb paid.');
    expect([fetch.mock.calls.length, vi.mocked(characterChanged).mock.calls.length]).toEqual([1, 2]);
    api.post.mockRejectedValue(new Error('net'));
    await store().complete('one', 'success');
    expect(vi.mocked(characterChanged)).toHaveBeenCalledTimes(3); // the server may have paid all the same
    fetch.mockRestore();
  });
});

describe('the GM\'s message', () => {
  const steps = [{ job: 'j1', step }, { job: 'j2', step }];
  it('goes on after a refusal and shows none', async () => {
    api.post.mockRejectedValueOnce(new ApiError(400, 'no'));
    boards.a = board('after');
    await store().tellStory('a', steps);
    expect(api.post.mock.calls.map(([url]) => url as string)).toEqual(['/api/missions/story/a/j1', '/api/missions/story/a/j2']);
    expect(store()).toMatchObject({ board: board('after'), note: null });
  });

  it.each([['another campaign', () => to('b')], ['a restored snapshot', () => useRestoreRevisionStore.getState().bump()]])('stops at %s', async (_name, happens) => {
    api.post.mockImplementationOnce(async () => { happens(); return {}; });
    await store().tellStory('a', steps);
    expect(api.post).toHaveBeenCalledTimes(1);
  });
});
