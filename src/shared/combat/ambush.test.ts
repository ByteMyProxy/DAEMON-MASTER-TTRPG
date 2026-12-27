// #528: the rules of an ambush, without a server. Invented data.
import { describe, expect, it } from 'vitest';
import { isSilent, notices, readAmbush, unseenOf, without, withoutHeld } from './ambush.js';

const A = { ambushers: ['a', 'b'], victims: ['v'], alarm: false, held: ['a', 'b'], killed: [] };

describe('ambush', () => {
  it('a victim notices whoever they match, one is enough', () => {
    expect(notices(12, [12, 20])).toBe(true);
    expect(notices(12, [13, 20])).toBe(false);
  });

  it('reads what is stored and nothing else', () => {
    expect(readAmbush(JSON.stringify(A))).toEqual(A);
    expect(readAmbush(JSON.stringify({ ...A, alarm: true }))).toMatchObject({ held: [] });
    expect(readAmbush(JSON.stringify({ alarm: false, ambushers: ['a', 'a', 5, ''], held: ['a', 'x'], victims: { 0: 'v' } }))).toEqual({ ambushers: ['a'], victims: [], alarm: false, held: ['a'], killed: [] });
    for (const bad of [null, undefined, '', '{', '[]', '{}', '{"alarm":"no"}']) expect(readAmbush(bad)).toBeNull();
  });

  it('nobody senses an attack until Initiative, unless the alarm is raised', () => {
    expect(unseenOf(A, null)).toEqual(['v']);
    expect(unseenOf(A, 1)).toEqual([]);
    expect(unseenOf({ ...A, alarm: true }, null)).toEqual([]);
    expect(unseenOf(null, null)).toEqual([]);
  });

  it('takes one attack, or somebody, out of it', () => {
    expect(withoutHeld(A, 'a')).toEqual({ ...A, held: ['b'] });
    expect(without({ ...A, killed: ['v'] }, 'v')).toEqual({ ...A, victims: [] });
  });

  it('knows the silent weapons', () => {
    for (const kind of ['melee', 'brawling', 'martial_arts', 'thrown'] as const) expect(isSilent(kind, undefined, [])).toBe(true);
    expect(isSilent('ranged', 'Archery', [])).toBe(true);
    expect(isSilent('ranged', 'Handgun', ['Medium Pistol', 'Dartgun'])).toBe(true);
    expect(isSilent('ranged', 'Handgun', ['Dart-Gun Holster'])).toBe(false);
    expect(isSilent('ranged', 'Handgun', ['Pistol'])).toBe(false);
  });
});
