// #573: the GM names a Difficulty Rating by its word; the numbers 1-10 of older messages still map to one.
import { describe, it, expect } from 'vitest';
import { parseAllGenerateArchitectureFences, ratingFrom } from './mechanicsDispatcher';

describe('ratingFrom', () => {
  it.each([
    ['basic', 'basic'], [' Standard ', 'standard'], ['ADVANCED', 'advanced'],
    [1, 'basic'], [3, 'basic'], [4, 'standard'], [5, 'standard'], [6, 'uncommon'], [7, 'uncommon'], [8, 'advanced'], [10, 'advanced'],
    ['hard', undefined], ['__proto__', undefined], ['5', undefined], [0, undefined], [11, undefined], [4.5, undefined], [NaN, undefined], [null, undefined], [['basic'], undefined],
  ])('%j is %s', (value, expected) => {
    expect(ratingFrom(value)).toBe(expected);
  });
});

describe('GENERATE_ARCHITECTURE', () => {
  const fence = (body: object) => `<!--GENERATE_ARCHITECTURE\n${JSON.stringify(body)}\nGENERATE_ARCHITECTURE-->`;

  it('carries the rating word; a fence without a usable one is dropped', () => {
    const parsed = parseAllGenerateArchitectureFences(fence({ name: '[EXAMPLE] Tower', difficulty: 'uncommon' }) + '\n' + fence({ name: 'b', difficulty: 'hard' }));
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ difficulty: 'uncommon' });
    expect(parsed[0]).not.toHaveProperty('floor_count'); // the server rolls 3d6
  });

  it('at most three Architectures come out of one message', () => {
    const message = [1, 2, 3, 4, 5].map((n) => fence({ name: `net-${n}`, difficulty: 'basic' })).join('\n');
    expect(parseAllGenerateArchitectureFences(message).map((f) => f.name)).toEqual(['net-1', 'net-2', 'net-3']);
  });

  it('a layout that cannot be used is dropped with its fence, never rolled instead (#577)', () => {
    const floors = (value: unknown) => parseAllGenerateArchitectureFences(fence({ name: 'Tower', difficulty: 'basic', floors: value }));
    expect(floors([{ type: 'empty' }])[0].floors).toHaveLength(1);
    for (const none of [null, []]) expect(floors(none)[0]).not.toHaveProperty('floors');
    for (const bad of ['two', {}, Array(21).fill({ type: 'empty' })]) expect(floors(bad)).toEqual([]);
  });
});
