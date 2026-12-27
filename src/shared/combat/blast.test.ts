// #524: the stored blast is read field by field; anything misshapen is no blast. Invented data.
import { describe, expect, it } from 'vitest';
import { blastView, coverLeft, readBlast, type WaitingBlast } from './blast.js';

const BLAST: WaitingBlast = {
  id: 'b', attacker_id: 'a', attacker: '[EXAMPLE] V', weapon: '[EXAMPLE] Tube', ammo: '[EXAMPLE] Round', total: -3, dv: 13, attackKind: 'ranged', dice: { count: 6, sides: 6 },
  effect: { ablate: 0, spares: true, noDamage: true, other: true, resist: { dv: 13, skill: 'Grit', dice: { count: 2, sides: 6 } } },
};
const read = (over: object) => readBlast(JSON.stringify({ ...BLAST, ...over }));

describe('readBlast', () => {
  it('gives back what was stored, and nothing else', () => {
    expect(read({})).toEqual(BLAST);
    expect(read({ effect: {}, ammo: undefined, more: 1 })).toEqual({ ...BLAST, effect: {}, ammo: undefined });
    expect(read({ effect: { other: 'yes', more: 1 } })?.effect).toEqual({});
  });

  it('who did not sense it coming is a list of ids, or nobody (#528)', () => {
    expect(read({ unseen: ['v', 7] })).toEqual({ ...BLAST, unseen: ['v'] });
    for (const unseen of [[], 'v', { 0: 'v' }]) expect(read({ unseen })).toEqual(BLAST);
    expect(blastView({ ...BLAST, unseen: ['v'] }).unseen).toEqual(['v']);
  });

  it.each([
    { id: '' }, { attacker_id: 7 }, { attacker: undefined }, { weapon: 'x'.repeat(501) }, { total: 1.5 }, { total: 1001 }, { dv: -1 }, { dv: '13' }, { attackKind: 'melee' },
    { dice: null }, { dice: { count: 21, sides: 6 } }, { dice: { count: 1, sides: 1 } }, { effect: null }, { effect: [] }, { effect: { resist: {} } }, { effect: { resist: { dv: 13, skill: 'Grit', dice: { count: 0, sides: 6 } } } },
  ])('%j is none', (over) => { expect(read(over)).toBeNull(); });

  it.each([null, undefined, '', '{', '[]', '7', '{"__proto__":{"id":"b"}}'])('%j is none', (json) => { expect(readBlast(json)).toBeNull(); });
});

it('blastView names the ammunition only for a rule of its own', () => {
  expect(blastView(BLAST)).toEqual({ id: 'b', attacker_id: 'a', attacker: '[EXAMPLE] V', weapon: '[EXAMPLE] Tube', total: -3, gm_rule: '[EXAMPLE] Round' });
  expect(blastView({ ...BLAST, effect: {} })).not.toHaveProperty('gm_rule');
});

it('coverLeft: cover holds until the damage reaches its HP', () => {
  expect([[20, 19], [20, 20], [20, 30]].map(([hp, damage]) => coverLeft(hp, damage))).toEqual([1, 0, 0]);
});
