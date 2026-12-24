import { describe, it, expect } from 'vitest';
import { addTimedPenalties, lowerStat, MAX_TIMED_PENALTIES, readTimedPenalties, timedPenaltiesForGM, timedPenaltyLines, type TimedPenalty } from './timedPenalties.js';
import { effectiveStat } from './derivedStats.js';

const p = (stat: TimedPenalty['stat'], value: number, source = 'net/ice-0-0', label = '[EXAMPLE] Liche'): TimedPenalty => ({ stat, value, source, label });

describe('STATs lowered for an hour (#570, Core PDF p.208)', () => {
  it('reads only well-formed entries', () => {
    expect(readTimedPenalties([
      p('REF', 3), p('REF', 7), p('REF', 0), p('REF', 1.5), { ...p('REF', 2), stat: 'BODY' }, { ...p('REF', 2), source: 5 },
      { ...p('REF', 2), source: 'x'.repeat(301) }, null, 'x', { ...p('MOVE', 1), label: '\u200b' }, { ...p('INT', 1), extra: 1 },
    ])).toEqual([p('REF', 3), p('MOVE', 1, undefined, 'Black ICE'), p('INT', 1)]);
    for (const bad of [undefined, null, {}, 'x', 5]) expect(readTimedPenalties(bad)).toEqual([]);
    expect(readTimedPenalties(Array.from({ length: 60 }, () => p('REF', 1)))).toHaveLength(MAX_TIMED_PENALTIES);
  });

  it('the same Black ICE keeps the higher value; another one adds up', () => {
    const once = addTimedPenalties(undefined, [p('REF', 3), p('DEX', 2)]);
    expect(addTimedPenalties(once, [p('REF', 2), p('DEX', 5)])).toEqual([p('REF', 3), p('DEX', 5)]);
    expect(lowerStat('REF', 8, addTimedPenalties(once, [p('REF', 2, 'net/ice-1-0')]))).toBe(3);
  });

  it('a full list keeps the highest values', () => {
    const full = Array.from({ length: MAX_TIMED_PENALTIES }, (_, i) => p('REF', 1, `net/ice-${i}`));
    const next = addTimedPenalties(full, [p('INT', 6)]);
    expect(next).toHaveLength(MAX_TIMED_PENALTIES);
    expect(next[0]).toEqual(p('INT', 6));
  });

  it('never below 1, and only that STAT; the armor penalty and the wound come after', () => {
    expect([lowerStat('REF', 4, [p('REF', 6)]), lowerStat('REF', 1, [p('REF', 1)]), lowerStat('REF', 8, [p('DEX', 6)])]).toEqual([1, 1, 8]);
    const ctx = { armorPenalty: -2, timed: [p('REF', 3), p('INT', 6), p('MOVE', 4)] };
    expect([effectiveStat('REF', 8, ctx), effectiveStat('INT', 5, ctx), effectiveStat('DEX', 6, ctx), effectiveStat('COOL', 6, ctx)]).toEqual([3, 1, 4, 6]);
    expect([effectiveStat('MOVE', 7, ctx), effectiveStat('MOVE', 7, { ...ctx, wound: 'mortal' })]).toEqual([1, 1]);
    expect(effectiveStat('REF', 3, { armorPenalty: -4, timed: [p('REF', 6)] })).toBe(0);
  });

  it('names what is lowered, for the player and the GM', () => {
    expect(timedPenaltyLines([p('MOVE', 2, 'a', 'S'), p('INT', 4, 'b', 'L')])).toEqual(['INT -4 (L)', 'MOVE -2 (S)']);
    expect(timedPenaltiesForGM([p('INT', 4)])).toEqual([{ stat: 'INT', value: 4, label: '[EXAMPLE] Liche' }]);
    expect(timedPenaltiesForGM([{ stat: 'INT', value: 99 }])).toBeUndefined();
  });
});
