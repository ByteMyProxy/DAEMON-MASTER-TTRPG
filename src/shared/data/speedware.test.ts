// #548: what a Speedware's text says and how long it is on (Core PDF p.113, p.360). Invented [EXAMPLE] texts and numbers.
import { describe, it, expect } from 'vitest';
import {
  readSpeedware, readSpeedwareState, settledSpeedware, speedwareAfterHours, speedwareTerm, speedwareView, switchedOn, type Speedware,
} from './speedware';

const ON_TEXT = 'Neuralware Option. Always-on Speedware. [EXAMPLE] adds +4 to any Initiative Roll.';
const switched = (lasts: string, cooldown: string) =>
  `Speedware. [EXAMPLE] When activated, adds +7 to Initiative Rolls ${lasts}. It has ${cooldown}.`;

describe('readSpeedware', () => {
  it.each([
    ['always on', ON_TEXT, { kind: 'always_on', bonus: 4 }],
    ['minutes and a hyphened cooldown', switched('for two minutes', 'a three-hour cooldown'), { kind: 'activated', bonus: 7, rounds: 40, cooldown_hours: 3 }],
    ['Rounds and "cooldown of"', switched('for 5 Rounds', 'a cooldown of 2 hours'), { kind: 'activated', bonus: 7, rounds: 5, cooldown_hours: 2 }],
    ['one minute without a number', switched('for the next minute', 'to rest and cannot be used again for an hour'), { kind: 'activated', bonus: 7, rounds: 20, cooldown_hours: 1 }],
    ['line breaks', ON_TEXT.replace(/ /g, '\n'), { kind: 'always_on', bonus: 4 }],
  ])('reads %s', (_, text, wanted) => expect(readSpeedware('[EXAMPLE] Wire', text)).toEqual(wanted));

  it.each([
    ['no duration', switched('soon', 'a three-hour cooldown')],
    ['no cooldown', switched('for one minute', 'no limit')],
    ['no bonus', 'Speedware. [EXAMPLE] Makes you quick.'],
    ['a bonus out of range', 'Speedware. Adds +11 to Initiative.'],
    ['a duration out of range', switched('for 11 minutes', 'a three-hour cooldown')],
    ['a cooldown out of range', switched('for one minute', 'a 169 hour cooldown')],
  ])('gives no bonus for %s', (_, text) => expect(readSpeedware('[EXAMPLE] Wire', text)).toEqual({ kind: 'unreadable' }));

  it.each([
    ['only mentions it', '[EXAMPLE] Works with any Speedware. Adds +2 to Initiative.'],
    ['carries the sentence of the next table row', 'Neuralware Option. [EXAMPLE] Plugs for a deck. Speedware. Adds +2 to Initiative.'],
    ['has no text', undefined],
  ])('a row that %s is no Speedware', (_, text) => expect(readSpeedware('[EXAMPLE] Plug', text)).toBeNull());

  it('knows the two of the Core Rulebook by name when the import lost their sentence', () => {
    expect(readSpeedware('Kerenzikov', '[EXAMPLE] Adds +4 to Initiative.')).toEqual({ kind: 'always_on', bonus: 4 });
    expect(readSpeedware(' sandevistan ', undefined)).toEqual({ kind: 'unreadable' });
  });

  it('stays quick on a hostile text', () => {
    const start = performance.now();
    for (const part of ['+1 to ', 'for ', 'a a a ', 'cool ', '1 hour ']) readSpeedware('x', `Speedware. activated ${part.repeat(100_000)}`);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe('how long it is on', () => {
  const boost: Extract<Speedware, { kind: 'activated' }> = { kind: 'activated', bonus: 7, rounds: 3, cooldown_hours: 2 };
  const piece = { id: 'row', name: '[EXAMPLE] Wire', speedware: boost };
  const view = (stored: unknown, fight: Parameters<typeof speedwareView>[2], p = piece) => speedwareView(p, stored, fight);

  it('in a fight it counts from the Round it was switched on in', () => {
    const state = switchedOn('row', boost, { id: 'e', round: 4 });
    expect(view(state, { id: 'e', round: 6 })).toEqual({ name: piece.name, kind: 'activated', bonus: 7, active: true, last_round: 6, cooldown_hours: 2 });
    expect(view(state, { id: 'e', round: 7 })).toMatchObject({ active: false, cooldown_hours: 2 });
    expect(view(state, { id: 'other', round: 4 }).active).toBe(false);
    expect(view(state, null).active).toBe(false);
  });

  it('switched on before Initiative, its time starts with Round 1; the end of the fight ends it', () => {
    const state = switchedOn('row', boost, null);
    expect(view(state, { id: 'e', round: null }).active).toBe(true);
    expect(settledSpeedware(state, { id: 'e', round: null })).toBe(state);
    const dated = settledSpeedware(state, { id: 'e', round: 1 });
    expect(dated.until).toEqual({ encounter: 'e', round: 4 });
    expect(settledSpeedware(dated, null)).toEqual({ item_id: 'row', cooldown_hours: 2 });
  });

  it('cools down by whole hours, and another piece put in meanwhile is off but waits for it too', () => {
    const state = switchedOn('row', boost, null);
    const after = speedwareAfterHours(state, 1);
    expect(after).toEqual({ item_id: 'row', cooldown_hours: 1 });
    expect(speedwareAfterHours(after, 1)).toBeUndefined();
    expect(view(state, null, { ...piece, id: 'new' })).toMatchObject({ active: false, cooldown_hours: 2 });
  });

  it('gives a term only while it is on', () => {
    expect(speedwareTerm(view(undefined, null))).toBeUndefined();
    expect(speedwareTerm(null)).toBeUndefined();
    expect(speedwareTerm(view(switchedOn('row', boost, null), null))).toEqual({ source: 'cyberware', label: piece.name, value: 7 });
    expect(speedwareTerm(speedwareView({ ...piece, speedware: { kind: 'unreadable' } }, undefined, null))).toBeUndefined();
    expect(speedwareTerm(speedwareView({ ...piece, speedware: { kind: 'always_on', bonus: 4 } }, undefined, null))?.value).toBe(4);
  });

  it.each([null, 'x', [], {}, { item_id: 1, cooldown_hours: 1 }, { item_id: 'a', cooldown_hours: 0 }, { item_id: 'a', cooldown_hours: 1.5 }])('reads %j as nothing stored', (raw) => {
    expect(readSpeedwareState(raw)).toBeNull();
  });
  it('drops the parts of a stored state it cannot use', () => {
    expect(readSpeedwareState({ item_id: 'a', cooldown_hours: 1, rounds: 999, until: { encounter: 'e' }, more: 1 })).toEqual({ item_id: 'a', cooldown_hours: 1 });
  });
});
