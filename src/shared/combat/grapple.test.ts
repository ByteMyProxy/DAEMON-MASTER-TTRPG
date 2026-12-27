// #526: the pure rules of a Grapple and the readers of what is stored (Core Rulebook PDF p.177-178, p.184-185).
import { describe, expect, it } from 'vitest';
import { GRAPPLE_ERRORS, chokeSpares, grappleOf, heldBody, isOut, nextChoke, readConditions, readGrapples, shieldProblem } from './grapple.js';
import type { ShieldView } from '../types/combat.js';

describe('stored Grapples', () => {
  it('keeps what fits and drops the rest, one Grapple per combatant', () => {
    expect(readGrapples(JSON.stringify([
      { attacker: 'a', defender: 'b', chokes: { count: 2, round: 4 }, human_shield: 6, extra: 1 }, { attacker: 'c', defender: 'a' }, { attacker: 'd', defender: 'd' },
      { attacker: 'e', defender: 'f', chokes: { count: 9, round: 4 }, human_shield: 0 }, null, 'x', { attacker: 1, defender: 'g' },
    ]))).toEqual([{ attacker: 'a', defender: 'b', chokes: { count: 2, round: 4 }, human_shield: 6 }, { attacker: 'e', defender: 'f' }]);
    for (const bad of [null, undefined, '', '{', '{}', 5, '"x"']) expect(readGrapples(bad)).toEqual([]);
  });

  it('names the side and the other one', () => {
    const list = readGrapples(JSON.stringify([{ attacker: 'a', defender: 'b' }]));
    expect([grappleOf(list, 'a')?.role, grappleOf(list, 'b')?.other, grappleOf(list, 'c')]).toEqual(['attacker', 'a', null]);
  });

  it('conditions: only what is known, in bounds', () => {
    expect(readConditions(JSON.stringify({ prone: true, unconscious: 21, corpse: { of: 'b', current: 3, max: 6 }, other: 1 }))).toEqual({ prone: true, unconscious: 21, corpse: { of: 'b', current: 3, max: 6 } });
    expect(readConditions(JSON.stringify({ prone: 'yes', unconscious: -1, corpse: { of: 'b', current: 9, max: 6 } }))).toEqual({});
    expect(readConditions(null)).toEqual({});
  });
});

it('a stored fire is a number of HP within its cap (#773)', () => {
  expect(readConditions('{"burning":4,"prone":true}')).toEqual({ burning: 4, prone: true });
  for (const burning of [0, 21, 1.5, '4', null]) expect(readConditions(JSON.stringify({ burning }))).toEqual({});
});

describe('rules', () => {
  it('Unconscious through its last Round, or as long as nobody counts', () => {
    expect([isOut({}, 3), isOut({ unconscious: 5 }, 5), isOut({ unconscious: 5 }, 6), isOut({ unconscious: 0 }, 6), isOut({ unconscious: 5 }, null)]).toEqual([false, true, false, true, true]);
  });

  it('counts Chokes of Rounds in a row, once per Round, up to three', () => {
    expect(nextChoke(undefined, 4)).toEqual({ count: 1, round: 4 });
    expect(nextChoke({ count: 1, round: 4 }, 4)).toEqual({ count: 1, round: 4 });
    expect(nextChoke({ count: 1, round: 4 }, 5)).toEqual({ count: 2, round: 5 });
    expect(nextChoke({ count: 2, round: 4 }, 6)).toEqual({ count: 1, round: 6 });
    expect(nextChoke({ count: 3, round: 4 }, 5)).toEqual({ count: 3, round: 5 });
  });

  it('a Choke spares only who had more than 1 HP and would go below 0', () => {
    expect([chokeSpares(5, 6), chokeSpares(6, 6), chokeSpares(1, 6), chokeSpares(20, 6)]).toEqual([true, false, false, false]);
  });

  it('a person stops shots at the body, a body and a shield everything', () => {
    const person: ShieldView = { name: 'x', current: 0, max: 0, in_hand: true, kind: 'human', of: 'p' };
    const at = (kind: 'ranged' | 'thrown' | 'melee' | 'brawling', more = {}) => shieldProblem(person, { kind, attackerId: 'q', ...more });
    expect([at('ranged'), at('thrown'), at('melee'), at('brawling'), at('ranged', { head: true }), at('ranged', { attackerId: 'p' })])
      .toEqual([null, null, GRAPPLE_ERRORS.MELEE, GRAPPLE_ERRORS.MELEE, GRAPPLE_ERRORS.HEAD, GRAPPLE_ERRORS.OWN_SHOT]);
    for (const kind of [undefined, 'corpse'] as const) expect(shieldProblem({ ...person, kind }, { kind: 'melee', head: true, attackerId: 'p' })).toBeNull();
    expect(heldBody([{ attacker: 'a', defender: 'b', human_shield: 5 }], {}, 'a')).toMatchObject({ kind: 'human', of: 'b' });
    expect(heldBody([], { corpse: { of: 'b', current: 2, max: 5 } }, 'a')).toMatchObject({ kind: 'corpse', current: 2, max: 5 });
    expect(heldBody([{ attacker: 'a', defender: 'b' }], {}, 'a')).toBeNull();
  });
});
