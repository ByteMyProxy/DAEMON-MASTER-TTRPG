// #520: hands and unarmed dice (Core PDF p.177-179, p.183, p.187, p.346).
import { canHold, handsFree, unarmedDice } from './closeCombat.js';

const arm = (side: string, more: object = {}) => ({ name: 'Cyberarm', installed: true, side, working: true, destroyed: false, shorted: false, ...more }) as never;

describe('handsFree', () => {
  it('two, less a shield; a Cyberarm out of order hangs, one on a mount adds a hand while it works', () => {
    expect([handsFree([], false, []), handsFree([], true, [])]).toEqual([2, 1]);
    expect(handsFree([arm('left')], false, [])).toBe(2);
    expect(handsFree([arm('left', { working: false, shorted: true })], false, [])).toBe(1);
    expect(handsFree([arm('left', { working: false, destroyed: true }), arm('right', { shorted: true, working: false })], true, [])).toBe(0);
    expect(handsFree([arm('left', { destroyed: true }), arm('left', { shorted: true })], false, [])).toBe(1);
    expect(handsFree([arm('left'), arm('left', { working: false, shorted: true, inactiveReason: 'invalid_placement' })], false, [])).toBe(2); // without a valid place: no arm at all
    expect([handsFree([], false, [], ['left']), handsFree([], false, [], ['lower-left'])]).toEqual([1, 2]); // taken off with its Quick Change Mount
    expect(handsFree([arm('lower-left'), arm('lower-right', { working: false })], true, [])).toBe(2);
    expect(handsFree([{ ...(arm('left', { destroyed: true }) as object), installed: false } as never, { ...(arm('left', { destroyed: true }) as object), name: 'Cyberleg' } as never], false, [])).toBe(2);
  });

  it('a lost or broken arm holds nothing until it is fixed; crushed fingers still do', () => {
    expect(handsFree([], false, [{ name: 'Broken Arm' }])).toBe(1);
    expect(handsFree([], false, [{ name: 'broken arm', quick_fixed: true }, { name: 'Dismembered Hand', treated: true }])).toBe(2);
    expect(handsFree([], true, [{ name: 'Dismembered Arm' }, { name: 'Dismembered Hand' }])).toBe(0);
    expect(handsFree([], false, [{ name: 'Crushed Fingers' }, { name: 'Broken Leg' }, {}])).toBe(2);
  });
});

describe('canHold', () => {
  it('a two-handed Melee Weapon needs one hand from BODY 8 on, a ranged one never', () => {
    expect([7, 8].map((b) => canHold({ hands: 2, kind: 'melee' }, 1, b))).toEqual([false, true]);
    expect([canHold({ hands: 2, kind: 'melee' }, 1, null), canHold({ hands: 2, kind: 'ranged' }, 1, 12), canHold({ hands: 2, kind: 'ranged' }, 2, 1)]).toEqual([false, false, true]);
  });
  it('a weapon without a number of hands takes one', () => {
    expect([canHold({ kind: 'melee' }, 1, 3), canHold({ kind: 'melee' }, 0, 12)]).toEqual([true, false]);
  });
});

describe('unarmedDice', () => {
  it('by BODY, with a Cyberarm at least 2d6 for Brawling only', () => {
    expect([4, 6, 7, 11].map((b) => unarmedDice('brawling', b, false))).toEqual(['1d6', '2d6', '3d6', '4d6']);
    expect([unarmedDice('brawling', 3, true), unarmedDice('martial_arts', 3, true)]).toEqual(['2d6', '1d6']);
  });
  it('nothing for a weapon or without a BODY (#252)', () => {
    expect([unarmedDice('melee', 6, false), unarmedDice('brawling', undefined, true), unarmedDice('martial_arts', null, false), unarmedDice('brawling', NaN, true)]).toEqual([null, null, null, null]);
  });
});
