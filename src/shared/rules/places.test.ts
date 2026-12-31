// #636: places and their Threat Rating (Core PDF p.297-298). Invented [EXAMPLE] places.
import { describe, it, expect } from 'vitest';
import {
  PLACE_ERRORS as E, PLACE_LIMITS, THREAT_RATINGS, applyPlaceChange, currentPlace, placesView, readPlaceChange, removePlace, threatRatingQuery, type PlaceChange,
} from './places.js';
import type { WorldStateLocation } from '../types/session.js';

const world = (locations: unknown[] = [], current_location?: unknown) =>
  ({ locations: locations as WorldStateLocation[], ...(current_location === undefined ? {} : { current_location: current_location as string }) });
const to = (name: string, more: Partial<PlaceChange> = {}): PlaceChange => ({ name, here: true, ...more });

describe('readPlaceChange', () => {
  it('takes a name, a rating in any case and where the character is', () => {
    expect(readPlaceChange({ name: ' [EXAMPLE]\tDock  Nine\u200b ', threat_rating: 'combat', here: true })).toEqual({ name: '[EXAMPLE] Dock Nine', threat_rating: 'Combat', here: true });
    expect(readPlaceChange({ name: 'x' })).toEqual({ name: 'x', here: false });
    expect(readPlaceChange({ name: 'x', threat_rating: null })).toEqual({ name: 'x', threat_rating: null, here: false });
    for (const r of THREAT_RATINGS) expect(readPlaceChange({ name: 'x', threat_rating: r.toUpperCase() })).toMatchObject({ threat_rating: r });
  });
  it.each([
    [null, E.INVALID], ['x', E.INVALID], [[], E.INVALID], [{ name: 'x', dangerLevel: 'y' }, E.INVALID], [{ name: 'x', here: 1 }, E.INVALID],
    [{}, E.NAME], [{ name: 3 }, E.NAME], [{ name: ' \u200b ' }, E.NAME], [{ name: '®' }, E.NAME],
    [{ name: 'x', threat_rating: 'Hot' }, E.RATING], [{ name: 'x', threat_rating: '' }, E.RATING], [{ name: 'x', threat_rating: 3 }, E.RATING], [{ name: 'x', threat_rating: ['Combat'] }, E.RATING],
    [JSON.parse('{"name":"x","__proto__":{"here":true}}'), E.INVALID],
  ])('refuses %j', (raw, text) => { expect(readPlaceChange(raw)).toBe(text); });
});

describe('a change', () => {
  it('adds a place, and another spelling is the same place', () => {
    const s = world();
    expect(applyPlaceChange(s, to('[EXAMPLE] Dock Nine', { threat_rating: 'Combat' }))).toBeNull();
    expect(applyPlaceChange(s, to('[example]  DOCK nine', { threat_rating: 'Moderate', here: false }))).toBeNull();
    expect(s).toEqual({ locations: [{ name: '[EXAMPLE] Dock Nine', threat_rating: 'Moderate' }], current_location: '[EXAMPLE] Dock Nine' });
  });
  it('without a rating keeps the one there is, null takes it away', () => {
    const s = world([{ name: 'A', threat_rating: 'Combat', dangerLevel: 'bad', notes: 'n' }]);
    applyPlaceChange(s, to('A'));
    expect(s.locations).toEqual([{ name: 'A', threat_rating: 'Combat', dangerLevel: 'bad', notes: 'n' }]);
    applyPlaceChange(s, to('A', { threat_rating: null }));
    expect(s.locations).toEqual([{ name: 'A', dangerLevel: 'bad', notes: 'n' }]);
  });
  it('a rating alone moves nobody', () => {
    const s = world([{ name: 'A' }, { name: 'B' }], 'A');
    applyPlaceChange(s, to('B', { threat_rating: 'Corporate', here: false }));
    expect(currentPlace(s)).toEqual({ name: 'A' });
  });
  it('refuses the place over the limit and one with a long name, not a change to a stored one', () => {
    const full = world(Array.from({ length: PLACE_LIMITS.places }, (_, i) => ({ name: `P${i}` })));
    expect(applyPlaceChange(full, to('one more'))).toBe(E.FULL);
    expect(applyPlaceChange(full, to('p7', { threat_rating: 'Combat' }))).toBeNull();
    expect([full.locations.length, currentPlace(full)]).toEqual([PLACE_LIMITS.places, { name: 'P7', threat_rating: 'Combat' }]);
    const s = world();
    expect([applyPlaceChange(s, to('x'.repeat(101))), s]).toEqual([E.NAME, world()]);
  });
  it('a place is removed; the current one leaves the character nowhere', () => {
    const s = world([{ name: 'A' }, { name: 'B' }], 'A');
    expect([removePlace(s, 'b'), currentPlace(s)]).toEqual([null, { name: 'A' }]);
    expect([removePlace(s, 'A'), s]).toEqual([null, { locations: [] }]);
    expect([removePlace(s, 'A'), removePlace(s, 7)]).toEqual([E.UNKNOWN, E.UNKNOWN]);
  });
});

describe('what is stored is not trusted', () => {
  it('shows only what can be shown', () => {
    const s = world([null, 3, {}, { name: 5 }, { name: ' ' }, { name: 'A\u202e', threat_rating: 'Hot', dangerLevel: { a: 1 } }, { name: 'a', threat_rating: 'Combat' },
      { name: 'B', threat_rating: 'combat', dangerLevel: ` very\n${'x'.repeat(200)}` }], 'gone');
    expect(placesView(s)).toEqual({ current: null, places: [{ name: 'A' }, { name: 'B', threat_rating: 'Combat', danger: `very ${'x'.repeat(95)}` }] });
    expect(currentPlace(s)).toBeNull();
    expect(currentPlace(world([{ name: 'A' }], { x: 1 }))).toBeNull();
  });
  it('a long older name can be chosen, rated and removed by the name on screen', () => {
    const s = world([{ name: 'y'.repeat(300) }]);
    const shown = placesView(s).places[0].name;
    expect(shown).toHaveLength(100);
    expect(applyPlaceChange(s, to(shown, { threat_rating: 'Outskirts' }))).toBeNull();
    expect([s.current_location, currentPlace(s)]).toEqual([shown, { name: shown, threat_rating: 'Outskirts' }]);
    expect([removePlace(s, shown), s]).toEqual([null, { locations: [] }]);
  });
  it('shows the newest and always the current place of an endless list', () => {
    const s = world(Array.from({ length: 500 }, (_, i) => ({ name: `P${i}` })), 'P3');
    const { current, places } = placesView(s);
    expect([current, places.length, places[0].name, places[1].name, places.at(-1)!.name]).toEqual(['P3', PLACE_LIMITS.places, 'P3', 'P301', 'P499']);
  });
});

it('the search for a rating is made of the constant only', () => {
  expect(THREAT_RATINGS.map(threatRatingQuery).every((q, i) => q.includes(THREAT_RATINGS[i]) && q.length < 120)).toBe(true);
});
