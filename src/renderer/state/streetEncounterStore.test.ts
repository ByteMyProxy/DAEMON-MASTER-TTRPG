// #638: the street encounter of the active campaign in the window. Invented [EXAMPLE] data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { ApiError, apiClient } from '@/lib/api';
import { timePassed } from '@/lib/campaignCharacter';
import { applyGmEncounter } from '@/lib/gmEncounter';
import { readAgain } from '@/lib/readAgain';
import { ENCOUNTER_ERRORS } from '@shared/combat/combatants';
import { ENCOUNTER_ROLL_ERRORS } from '@shared/combat/encounterRoll';
import type { Campaign } from '@shared/types/campaign';
import { useCampaignStore } from './campaignStore';
import { useChatStore } from './chatStore';
import { useCombatStore } from './combatStore';
import { useInventoryStore } from './inventoryStore';
import { useRestoreRevisionStore } from './restoreRevisionStore';
import { useSessionStore } from './sessionStore';
import { useStreetEncounterStore } from './streetEncounterStore';

const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
const store = () => useStreetEncounterStore.getState();
const at = (id: string) => ({ encounter: { id }, now: 'daytime', people: null });
const NONE = { encounter: null, now: 'daytime', people: null };
const held = <T>() => { let give!: (value: T) => void; const promise = new Promise<T>((a) => { give = a; }); return { promise, give }; };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const to = (id: string | null) => useCampaignStore.setState({ activeCampaign: id === null ? null : { id } as Campaign });
const ID = '0a1b2c3d';

let views: Record<string, unknown>;
let fight: unknown;
let owner: string;
beforeEach(async () => {
  to(null);
  useCombatStore.setState({ encounter: null, status: null, statusFor: null });
  useChatStore.setState({ messages: [] });
  [fight, owner] = [null, 'v'];
  views = { a: at(ID), b: NONE };
  api.get.mockReset().mockImplementation(async (url: string) => {
    if (url.startsWith('/api/game/encounter/')) return { encounter: fight };
    if (url.includes('combat-status')) return { inventory_character_id: owner };
    if (url.startsWith('/api/game/character/')) return { character: { name: 'V' }, source_character_id: 'v', campaign_character_id: 'v' };
    if (!url.startsWith('/api/encounters/')) return {};
    const answer = views[url.split('/').at(-1)!];
    if (answer instanceof Error) throw answer;
    return answer;
  });
  api.post.mockReset().mockResolvedValue(at(ID));
  to('a');
  await settle();
});

describe('reading', () => {
  it('shows the active campaign only', async () => {
    expect(store().view).toEqual(at(ID));
    views.b = new Error('down');
    to('b');
    expect(store()).toMatchObject({ campaignId: 'b', view: null });
    await settle();
    expect(store()).toMatchObject({ view: null, unread: true });
  });
  it('a late answer never takes the place of a newer one', async () => {
    const slow = held<unknown>();
    api.get.mockImplementationOnce(() => slow.promise);
    const first = store().load('a');
    views.a = NONE;
    await store().load('a');
    slow.give(at(ID));
    await first;
    expect(store().view).toEqual(NONE);
  });
  it.each<[string, () => Promise<unknown>]>([
    ['hours that passed', () => timePassed('a')], ['an undo or a restored snapshot', () => readAgain('a', undefined).catch(() => undefined)],
    ['the end of the fight', async () => { fight = { id: 'f', campaign_id: 'a', combatants: [] }; await useCombatStore.getState().fetchEncounter('a'); fight = null; views.a = NONE; await useCombatStore.getState().fetchEncounter('a'); }],
    ['another character', async () => { views.a = at(ID); await useCombatStore.getState().fetchStatus('a'); owner = 'w'; views.a = NONE; await useCombatStore.getState().fetchStatus('a'); }],
  ])('reads again after %s', async (_what, happen) => {
    views.a = NONE;
    await happen();
    await settle();
    expect(store().view).toEqual(NONE);
  });
});

describe('acting', () => {
  const line = { id: 'm1', campaign_id: 'a', session_id: 's', role: 'assistant', content: 'x', metadata: { encounter: true }, created_at: 'now' };
  it('rolls for the campaign and puts the line into the open session', async () => {
    useSessionStore.setState({ currentSession: { id: 's', campaign_id: 'a' } as never, browsingSession: null });
    api.post.mockResolvedValue({ ...at(ID), message: line });
    expect(await store().act({ act: 'roll', time: 'evening', whole_table: true }, 's')).toBe(true);
    expect(api.post).toHaveBeenCalledWith('/api/encounters/roll/a', { time: 'evening', whole_table: true, session_id: 's' });
    expect(useChatStore.getState().messages.map((m) => m.id)).toEqual(['m1']);
    await store().act({ act: 'roll' });
    expect(api.post).toHaveBeenLastCalledWith('/api/encounters/roll/a', {});
  });
  it('a fight is read into the board', async () => {
    fight = { id: 'f', campaign_id: 'a', combatants: [] };
    expect(await store().act({ act: 'fight', id: ID })).toBe(true);
    expect(api.post).toHaveBeenCalledWith('/api/encounters/fight/a', { id: ID });
    expect(useCombatStore.getState().encounter?.id).toBe('f');
  });
  it.each([['paid', true], ['refused', false]])('a bounty of the GM that was %s has the character and their money read again (#639)', async (_what, paid) => {
    if (!paid) api.post.mockRejectedValue(new ApiError(409, ENCOUNTER_ROLL_ERRORS.BOUNTY_PAID));
    const act = { act: 'bounty', id: ID, eb: 300 } as const;
    const { outcome, answer } = await applyGmEncounter('a', 's', act, (path, body) => apiClient.post(path, body));
    expect(api.post).toHaveBeenCalledWith('/api/encounters/bounty/a', { id: ID, eb: 300 });
    expect(outcome).toEqual(paid ? { kind: 'applied', text: 'Bounty paid: 300 eb' } : { kind: 'refused', text: ENCOUNTER_ROLL_ERRORS.BOUNTY_PAID });
    useInventoryStore.setState({ characterId: 'v' });
    api.get.mockClear();
    await store().follow('a', 'bounty', answer);
    expect(api.get.mock.calls.flat()).toEqual(expect.arrayContaining(['/api/encounters/a', '/api/game/character/a']));
    expect(api.get.mock.calls.flat().filter((u) => String(u).startsWith('/api/inventory/v'))).not.toEqual([]);
    useInventoryStore.setState({ characterId: null });
  });
  it('says why nothing was rolled', async () => {
    api.post.mockResolvedValue({ ...NONE, text: ENCOUNTER_ROLL_ERRORS.NOTHING_HERE });
    expect(await store().act({ act: 'roll' })).toBe(false);
    expect(store()).toMatchObject({ busy: false, note: ENCOUNTER_ROLL_ERRORS.NOTHING_HERE });
  });
  it.each([
    [new ApiError(409, ENCOUNTER_ROLL_ERRORS.GONE), ENCOUNTER_ROLL_ERRORS.GONE], [new ApiError(409, ENCOUNTER_ERRORS.ENCOUNTER_FULL), ENCOUNTER_ERRORS.ENCOUNTER_FULL], [new ApiError(500, 'stack'), ENCOUNTER_ROLL_ERRORS.FAILED],
    [new Error('net'), 'It is not certain that this worked'],
  ])('a refusal is said, and the encounter read again: %s', async (err, text) => {
    api.post.mockRejectedValue(err);
    views.a = NONE;
    expect(await store().act({ act: 'over', id: ID })).toBe(false);
    expect(store()).toMatchObject({ busy: false, note: text, view: NONE });
  });
  it('one at a time; what comes back after a switch changes nothing', async () => {
    const slow = held<unknown>();
    api.post.mockImplementationOnce(() => slow.promise);
    const first = store().act({ act: 'roll' });
    expect([store().busy, await store().act({ act: 'over', id: ID })]).toEqual([true, false]);
    to('b');
    slow.give({ ...at(ID), message: line });
    expect(await first).toBe(false);
    expect(store()).toMatchObject({ campaignId: 'b', view: NONE, busy: false, note: null });
    expect(useChatStore.getState().messages).toEqual([]);
  });
  it('a snapshot restored meanwhile leaves no line and no failure', async () => {
    useSessionStore.setState({ currentSession: { id: 's', campaign_id: 'a' } as never, browsingSession: null });
    api.post.mockImplementationOnce(async () => { useRestoreRevisionStore.getState().bump(); return { ...at(ID), message: line, text: 'x' }; });
    await store().act({ act: 'roll' }, 's');
    expect([useChatStore.getState().messages, store().note]).toEqual([[], null]);
  });
});
