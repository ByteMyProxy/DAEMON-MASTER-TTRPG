// #505: how a Solo splits the points of Combat Awareness. Invented [EXAMPLE] costs.
import { describe, expect, it } from 'vitest';
import { AWARENESS_ERRORS, awarenessCosts, awarenessForGM, awarenessTerm, awarenessView, copyAwareness, isPerception, isStored, readSplit } from './combatAwareness.js';
import { ROLE_RANK_ERRORS } from './roleRanks.js';
import { SYN_ROLE_ABILITIES } from '../data/__fixtures__/syntheticCatalog.js';

const ROWS = SYN_ROLE_ABILITIES;
const COSTS = awarenessCosts(ROWS)!; // deflection 5 (2), fumble 3 (1), precision 2 (4), the others 1
const gains = (n: number) => Array.from({ length: n }, () => ({}));
const solo = (rank: number, split?: unknown) => ({ role: 'Solo', role_ability_rank: rank, combat_awareness: split });

it('all six costs or none (#252)', () => {
  expect(awarenessCosts(ROWS.filter((r) => r.kind !== 'awareness' || r.ability !== 'fumble'))).toBeNull();
  const twice = ROWS.filter((r) => r.kind === 'awareness' && r.ability === 'fumble');
  expect(awarenessCosts([...ROWS, ...twice])).toBeNull();
  expect(awarenessCosts([])).toBeNull();
});

describe('a requested split', () => {
  it('fits the rank; points may be left', () => {
    expect(readSplit({ precision: 2, detection: 1, fumble: 0 }, COSTS, 5)).toEqual({ precision: 2, detection: 1 });
    expect(readSplit({}, COSTS, 4)).toEqual({});
  });
  it.each<[string, unknown, string]>([
    ['too many points', { precision: 2, detection: 2 }, AWARENESS_ERRORS.TOO_MANY], ['above the highest step', { fumble: 2 }, AWARENESS_ERRORS.MAXIMUM],
    ['a negative step', { initiative: -1 }, AWARENESS_ERRORS.INVALID], ['half a step', { initiative: 0.5 }, AWARENESS_ERRORS.INVALID], ['text', { initiative: '1' }, AWARENESS_ERRORS.INVALID],
    ['eleven steps', { initiative: 11 }, AWARENESS_ERRORS.INVALID], ['another ability', { luck: 1 }, AWARENESS_ERRORS.INVALID], ['a prototype key', JSON.parse('{"__proto__":{"initiative":1}}'), AWARENESS_ERRORS.INVALID],
    ['a list', [1], AWARENESS_ERRORS.INVALID], ['nothing', null, AWARENESS_ERRORS.INVALID],
  ])('refuses %s', (_what, raw, error) => { expect(readSplit(raw, COSTS, 5)).toBe(error); });
});

describe('as it counts now', () => {
  it('goes by the rank as a Solo, also of an older Role', () => {
    expect(awarenessView(solo(5, { precision: 2 }), ROWS)).toEqual({ rank: 5, split: { precision: 2 }, spent: 4 });
    expect(awarenessView({ role: 'Media', role_ability_rank: 1, role_ranks: [{ role: 'Solo', gains: gains(4) }, { role: 'Media', gains: gains(1) }], combat_awareness: { detection: 4 } }, ROWS))
      .toEqual({ rank: 4, split: { detection: 4 }, spent: 4 });
    expect(awarenessView({ role: 'Media', role_ability_rank: 9, combat_awareness: { detection: 4 } }, ROWS)).toBeNull();
    expect(awarenessView(null, ROWS)).toBeNull();
  });
  it('is nothing, with the reason, without a rank, without the book, and when it does not fit', () => {
    expect(awarenessView({ role: 'Solo', combat_awareness: { detection: 1 } }, ROWS)).toEqual({ rank: 0, split: {}, spent: 0, problem: ROLE_RANK_ERRORS.NOT_SET });
    expect(awarenessView(solo(5, { detection: 1 }), [])).toMatchObject({ split: {}, problem: AWARENESS_ERRORS.NO_TABLE });
    for (const bad of [{ detection: 6 }, { fumble: 2 }, { luck: 1 }, 'x', [1], { detection: -1 }]) {
      expect(awarenessView(solo(5, bad), ROWS), JSON.stringify(bad)).toEqual({ rank: 5, split: {}, spent: 0, problem: AWARENESS_ERRORS.OUTDATED });
    }
  });
  it('gives a term for what it is for only', () => {
    const view = awarenessView(solo(7, { precision: 2, initiative: 3 }), ROWS);
    expect(awarenessTerm(view, ROWS, 'precision')).toEqual({ source: 'role', label: 'Sharp Beak', value: 2 });
    expect(awarenessTerm(view, ROWS, 'initiative')?.value).toBe(3);
    expect(awarenessTerm(view, ROWS, 'detection')).toBeUndefined();
    expect(awarenessTerm(null, ROWS, 'precision')).toBeUndefined();
    expect(['Perception', ' perception ', 'Human Perception', undefined].map(isPerception)).toEqual([true, true, false, false]);
  });
});

it('the same split is the same in any order, and a damaged one is like no other', () => {
  expect(isStored(solo(5, { detection: 1, precision: 1, fumble: 0 }), { precision: 1, detection: 1 })).toBe(true);
  expect(isStored(solo(5), {})).toBe(true);
  expect(isStored(solo(5, { luck: 1 }), {})).toBe(false);
});

it('goes onto a copy cleaned, and a damaged one takes the old one away', () => {
  const to: { combat_awareness?: unknown } = { combat_awareness: { detection: 1 } };
  copyAwareness(solo(5, { precision: 1, fumble: 0 }), to);
  expect(to).toEqual({ combat_awareness: { precision: 1 } });
  copyAwareness(solo(5, { initiative: -1 }), to);
  expect(to).toEqual({});
});

it('the GM reads what it does, and who applies it', () => {
  expect(awarenessForGM(solo(8, { precision: 1, deflection: 1 }), ROWS)).toMatchObject({
    points: 8, points_spent: 7, applied_by_the_app: ['Sharp Beak: +1 to attacks'], for_you_to_apply: ['Hard Shell: the first damage of each Round is 1 less'],
  });
  expect(awarenessForGM({ role: 'Media', role_ability_rank: 4 }, ROWS)).toBeUndefined();
  expect(awarenessForGM(solo(5), [])).toBeUndefined();
});
