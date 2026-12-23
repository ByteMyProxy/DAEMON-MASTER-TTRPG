// #488: LUCK, EMP and Humanity as current / maximum. Invented [EXAMPLE] data; expected values worked out by hand.
import { describe, it, expect } from 'vitest';
import { makeHumanityLossLookup } from '@shared/rules/humanity';
import { characterTrackers, trackerText, type TrackerRow } from './trackers';

const lookup = makeHumanityLossLookup([
  { name: '[EXAMPLE] Eye', type: 'cyberoptics', humanity_loss: '7 (2d6)' },
  { name: '[EXAMPLE] Frame', type: 'borgware', humanity_loss: '14 (4d6)' },
]);
const row = (item_name: string, over: Partial<TrackerRow> = {}): TrackerRow =>
  ({ item_name, item_category: 'cyberware', item_data: null, equipped: 1, ...over });

describe('characterTrackers', () => {
  it('Luck left of the STAT, EMP by the tens digit, Humanity against the maximum the installed pieces leave', () => {
    const t = characterTrackers(
      { stats: { LUCK: 7, EMP: 6 }, current_luck: 3, humanity: 41 },
      [row('[EXAMPLE] Eye'), row('[EXAMPLE] Frame'), row('[EXAMPLE] Eye', { equipped: 0 }), row('[EXAMPLE] Eye', { item_category: 'gear' })],
      lookup,
    );
    expect(t).toEqual({
      luck: { current: 3, max: 7 },
      emp: { current: 4, max: 6 },
      humanity: { current: 41, max: 54 }, // 60 - 2 - 4
    });
  });

  it('nothing stored is a full pool; the Humanity maximum is unknown without rows', () => {
    const t = characterTrackers({ stats: { LUCK: 5, EMP: 5 } }, null, lookup);
    expect(t.luck).toEqual({ current: 5, max: 5 });
    expect(t.humanity).toEqual({ current: 50, max: null });
  });

  it.each([[{}], [{ stats: null }], [{ stats: { LUCK: 'x', EMP: 4.5 } }]])('no usable STAT gives no tracker: %j', (character) => {
    expect(characterTrackers(character, [], lookup)).toEqual({ luck: null, emp: null, humanity: null });
  });
});

it('trackerText', () => {
  expect(trackerText({ current: 0, max: 7 })).toBe('0 / 7');
  expect(trackerText({ current: 40, max: null })).toBe('40 / —');
  expect(trackerText(null)).toBe('—');
});
