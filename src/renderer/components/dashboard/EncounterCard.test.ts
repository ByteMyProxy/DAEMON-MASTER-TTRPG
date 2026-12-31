// @vitest-environment jsdom
// #638: the street encounter in the Session Hub. Invented [EXAMPLE] data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { useCampaignStore } from '@/state/campaignStore';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { useSessionStore } from '@/state/sessionStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { ENCOUNTER_ROLL_ERRORS, type StreetEncounterView } from '@shared/combat/encounterRoll';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYNTHETIC_CORE } from '@shared/data/__fixtures__/syntheticCatalog';
import type { Campaign } from '@shared/types/campaign';
import { EncounterCard } from './EncounterCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
const NONE: StreetEncounterView = { encounter: null, now: 'evening', people: null };
const MET: StreetEncounterView = {
  now: 'evening', people: { app_can_place: ['Kite Sellers (Dock Rowdy): the Players'], yours: ['Whoever: roll again'] },
  encounter: {
    id: '0a1b2c3d', at: 'now', table: 'evening', rolls: [{ tens: 8, ones: 8, total: 88, skipped: true }, { tens: 0, ones: 7, total: 7 }], from: 1, to: 9, title: '[EXAMPLE] <b>Pier</b>', text: '[EXAMPLE] A pier.',
    second: [{ d10: 8, from: 5, text: 'a porter shouts.' }], row_key: '00000000',
  },
};

let host: HTMLElement;
let root: Root;
let view: StreetEncounterView;
let rating: string | undefined;
async function open() {
  await act(async () => { useCampaignStore.setState({ activeCampaign: { id: 'a' } as Campaign }); });
  await act(async () => { root.render(createElement(EncounterCard)); });
}
beforeEach(async () => {
  await act(async () => { useCampaignStore.setState({ activeCampaign: null }); useCombatStore.setState({ encounter: null }); });
  [view, rating] = [NONE, undefined];
  api.get.mockReset().mockImplementation(async (url: string) => {
    if (url.startsWith('/api/encounters/')) return view;
    if (url.startsWith('/api/game/encounter/')) return { encounter: null };
    if (url.startsWith('/api/game/places/')) return { current: 'Dock', places: [{ name: 'Dock', ...(rating ? { threat_rating: rating } : {}) }] };
    return {};
  });
  api.post.mockReset().mockResolvedValue(NONE);
  setCatalogSnapshot(SYNTHETIC_CORE as never);
  useCatalogStore.setState({ status: 'ready', snapshotVersion: 'v1' } as never);
  useSessionStore.setState({ currentSession: { id: 's', campaign_id: 'a' } as never });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text);
const click = (text: string) => act(async () => { button(text)!.click(); });

describe('the card', () => {
  it('rolls on the table of now, or on another one, into the open session', async () => {
    await open();
    const table = host.querySelector<HTMLSelectElement>('[aria-label="Encounter table"]')!;
    expect(table.options[0].textContent).toBe('Now: Evening');
    await click('Roll encounter');
    expect(api.post).toHaveBeenLastCalledWith('/api/encounters/roll/a', { session_id: 's' });
    await act(async () => { table.value = 'midnight'; table.dispatchEvent(new Event('change', { bubbles: true })); });
    await click('Roll encounter');
    expect(api.post).toHaveBeenLastCalledWith('/api/encounters/roll/a', { time: 'midnight', session_id: 's' });
  });
  it.each([['Corporate', '1-50'], ['Combat', '50-100'], ['Moderate', null]])('offers the whole table where an area has a part of it: %s', async (r, part) => {
    rating = r;
    await open();
    const box = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (part === null) { expect(box).toBeNull(); return; }
    expect(box!.parentElement!.textContent).toContain(part);
    await act(async () => { box!.click(); });
    await click('Roll encounter');
    expect(api.post).toHaveBeenLastCalledWith('/api/encounters/roll/a', { whole_table: true, session_id: 's' });
  });
  it('cannot roll in the Executive Zone or in a fight, and says why', async () => {
    rating = 'Executive';
    await open();
    expect([button('Roll encounter')!.disabled, host.textContent!.includes(ENCOUNTER_ROLL_ERRORS.NOTHING_HERE)]).toEqual([true, true]);
  });
  it('waits for the end of a fight', async () => {
    await open();
    await act(async () => { useCombatStore.setState({ encounter: { id: 'f', campaign_id: 'a', combatants: [] } as never }); });
    expect([button('Roll encounter')!.disabled, host.textContent!.includes(ENCOUNTER_ROLL_ERRORS.IN_FIGHT)]).toEqual([true, true]);
  });
  it('shows every die, the outcome as text, and who has to be added by hand', async () => {
    view = MET;
    await open();
    for (const part of ['88 (not in this area, rolled again), 07', '[EXAMPLE] <b>Pier</b>', '1d10: 8, a porter shouts.', 'Kite Sellers (Dock Rowdy): the Players', 'Whoever: roll again']) expect(host.textContent).toContain(part);
    expect(host.querySelector('b')).toBeNull();
  });
  it('starts the fight and opens the Combat window; it does not when that is refused', async () => {
    view = MET;
    await open();
    const show = vi.spyOn(useWindowManagerStore.getState(), 'openWindow');
    useWindowManagerStore.setState({ openWindow: show as never });
    api.post.mockRejectedValueOnce(new ApiError(409, ENCOUNTER_ROLL_ERRORS.GONE));
    await click('Start the fight');
    expect([show.mock.calls.length, host.querySelector('[role="alert"]')!.textContent]).toEqual([0, ENCOUNTER_ROLL_ERRORS.GONE]);
    await click('Start the fight');
    expect(api.post).toHaveBeenLastCalledWith('/api/encounters/fight/a', { id: '0a1b2c3d' });
    expect(show).toHaveBeenCalledWith('combat');
  });
  it('ends it, and offers no fight twice, nor one with nobody the app can place', async () => {
    view = { ...MET, people: { app_can_place: [], yours: ['Whoever: roll again'] } };
    await open();
    expect(button('Start the fight')).toBeUndefined();
    await click('It is over');
    expect(api.post).toHaveBeenLastCalledWith('/api/encounters/over/a', { id: '0a1b2c3d' });
  });
  it('says that its people are on the board', async () => {
    view = { ...MET, encounter: { ...MET.encounter!, on_board: true } };
    await open();
    expect([button('Start the fight'), button('It is over')]).toEqual([undefined, undefined]);
    expect(host.textContent).toContain('on the board');
  });
  it('shows who the story-subject is, as text (#639)', async () => {
    view = { ...MET, encounter: { ...MET.encounter!, subject: { rolls: [{ tens: 4, ones: 5, total: 45, skipped: true, again: true }, { tens: 9, ones: 5, total: 95 }], from: 91, to: 100, title: '[EXAMPLE] <i>Smugglers</i>', text: 'x', second: [{ d10: 6, from: 5, text: 'they attack.' }], row_key: '00000000' } } };
    await open();
    for (const part of ['Story-subject, 1d100: 45 (they have a story-subject too, rolled again), 95', '1d10: 6, they attack.', 'Smugglers']) expect(host.textContent).toContain(part);
    expect(host.querySelector('i')).toBeNull();
  });
  it.each<[string, StreetEncounterView['bounty'], string]>([
    ['open', { at_most: 1430 }, 'There is a bounty. The GM pays your share when you have earned it, at most 1,430 eb.'], ['paid', { paid: 300 }, 'Bounty paid: 300 eb.'], ['unknown', { unknown: true }, ENCOUNTER_ROLL_ERRORS.NO_PAY],
  ])('says of a bounty that it is %s, and has no button for it (#639)', async (_what, bounty, text) => {
    view = { ...MET, bounty, encounter: { ...MET.encounter!, on_board: true, fight_over: true } };
    await open();
    expect(host.textContent).toContain(text);
    expect(host.textContent).not.toContain('on the board');
    expect([...host.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Roll encounter', 'It is over']);
  });
  it.each<[string, Partial<NonNullable<StreetEncounterView['encounter']>>, StreetEncounterView['bounty'], string | null]>([
    ['after its fight', { on_board: true, fight_over: true }, { at_most: 5 }, 'A new roll or 24 hours at once end this encounter, and its bounty with it.'], ['before a fight', {}, { at_most: 5 }, 'A new roll or an hour ends this encounter, and its bounty with it.'],
    ['in the fight', { on_board: true }, { at_most: 5 }, null], ['once it is paid', { on_board: true, fight_over: true }, { paid: 5 }, null],
  ])('says when an open bounty is lost: %s (#639)', async (_when, more, bounty, text) => {
    view = { ...MET, bounty, encounter: { ...MET.encounter!, ...more } };
    await open();
    if (text === null) expect(host.textContent).not.toContain('A new roll'); else expect(host.textContent).toContain(text);
  });
  it('does not say that one with a bounty ends with its fight (#639)', async () => {
    view = { ...MET, bounty: { at_most: 5 }, encounter: { ...MET.encounter!, on_board: true } };
    await open();
    expect(host.textContent).toContain('on the board');
    expect(host.textContent).not.toContain('ends with the fight');
  });
  it('without tables it asks for the book', async () => {
    setCatalogSnapshot({ ...SYNTHETIC_CORE, encounters: [] } as never);
    useCatalogStore.setState({ status: 'ready', snapshotVersion: 'v2' } as never);
    await open();
    expect(button('Roll encounter')).toBeUndefined();
    expect(host.textContent).toContain('street encounters');
  });
});
