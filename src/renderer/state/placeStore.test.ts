// #636: the places of the active campaign and what the player changes about them. Invented [EXAMPLE] data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { ApiError, apiClient } from '@/lib/api';
import { readAgain } from '@/lib/readAgain';
import { PLACE_ERRORS, type PlacesView } from '@shared/rules/places';
import type { Campaign } from '@shared/types/campaign';
import { useCampaignStore } from './campaignStore';
import { useCharacterStore } from './characterStore';
import { usePlaceStore } from './placeStore';
import { useRestoreRevisionStore } from './restoreRevisionStore';

const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
const store = () => usePlaceStore.getState();
const at = (name: string): PlacesView => ({ current: name, places: [{ name, threat_rating: 'Combat' }] });
const held = <T>() => { let give!: (value: T) => void; const promise = new Promise<T>((a) => { give = a; }); return { promise, give }; };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const to = (id: string | null) => useCampaignStore.setState({ activeCampaign: id === null ? null : { id } as Campaign });

let views: Record<string, unknown>;
beforeEach(async () => {
  to(null);
  views = { a: at('Dock'), b: at('Tower') };
  api.get.mockReset().mockImplementation(async (url: string) => {
    if (!url.startsWith('/api/game/places/')) return {};
    const answer = views[url.split('/').at(-1)!];
    if (answer instanceof Error) throw answer;
    return answer;
  });
  api.post.mockReset().mockResolvedValue({});
  to('a');
  await settle();
});

describe('reading', () => {
  it('shows the active campaign only: another one begins empty', async () => {
    expect(store().view).toEqual(at('Dock'));
    views.b = new Error('down');
    to('b');
    expect(store()).toMatchObject({ campaignId: 'b', view: null });
    await settle();
    expect(store()).toMatchObject({ view: null, unread: true });
  });

  it('a late answer never takes the place of a newer one, and a failed read keeps what there is', async () => {
    const slow = held<unknown>();
    api.get.mockImplementationOnce(() => slow.promise);
    const first = store().load('a');
    views.a = at('Market');
    await store().load('a');
    slow.give(at('Dock'));
    await first;
    expect(store().view).toEqual(at('Market'));
    views.a = new Error('down');
    await store().load('a');
    expect(store()).toMatchObject({ view: at('Market'), unread: true });
  });

  it('an undo and a restored snapshot read again', async () => {
    views.a = at('Market');
    await readAgain('a', undefined).catch(() => undefined);
    await settle();
    expect(store().view).toEqual(at('Market'));
  });

  it.each(['assignCharacter', 'unassignCharacter'] as const)('another character starts nowhere: %s reads again', async (act) => {
    const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    views[id] = at('Dock');
    to(id);
    await settle();
    views[id] = { current: null, places: at('Dock').places };
    const { assignCharacter, unassignCharacter } = useCharacterStore.getState();
    await (act === 'assignCharacter' ? assignCharacter(id, id) : unassignCharacter(id)).catch(() => undefined);
    await settle();
    expect(store().view).toEqual(views[id]);
  });
});

describe('changing', () => {
  it('sends the change for the campaign and shows what the server has then', async () => {
    views.a = at('Market');
    expect(await store().change({ name: 'Market', threat_rating: 'Combat', here: true })).toBe(true);
    expect(api.post).toHaveBeenCalledWith('/api/game/place', { campaign_id: 'a', name: 'Market', threat_rating: 'Combat', here: true });
    expect(store()).toMatchObject({ view: at('Market'), saving: false, error: null });
    expect(await store().remove('Market')).toBe(true);
    expect(api.post).toHaveBeenLastCalledWith('/api/game/place/remove', { campaign_id: 'a', name: 'Market' });
  });

  it.each([
    [new ApiError(409, PLACE_ERRORS.FULL), PLACE_ERRORS.FULL], [new ApiError(500, 'stack'), PLACE_ERRORS.FAILED], [new ApiError(400, 'something else'), PLACE_ERRORS.FAILED],
    [new Error('net'), 'It is not certain that this worked'],
  ])('a failure is said: %s', async (err, text) => {
    api.post.mockRejectedValue(err);
    expect(await store().change({ name: 'X', here: true })).toBe(false);
    expect(store()).toMatchObject({ saving: false, error: text });
  });

  it('one at a time; what comes back after a campaign switch changes nothing', async () => {
    const slow = held<object>();
    api.post.mockImplementationOnce(() => slow.promise);
    const first = store().change({ name: 'Market', here: true });
    expect([store().saving, await store().remove('Dock')]).toEqual([true, false]);
    to('b');
    slow.give({});
    expect(await first).toBe(false);
    expect(store()).toMatchObject({ campaignId: 'b', view: at('Tower'), saving: false, error: null });
  });

  it('a failure from before a restored snapshot is not shown', async () => {
    api.post.mockImplementationOnce(async () => { useRestoreRevisionStore.getState().bump(); throw new Error('net'); });
    await store().change({ name: 'Market', here: true });
    expect(store()).toMatchObject({ saving: false, error: null });
  });
});
