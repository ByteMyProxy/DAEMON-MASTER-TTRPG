// #501: the record of rank gains (Core PDF p.143-144, FAQ p.2). Invented choices.
import { describe, expect, it } from 'vitest';
import {
  copyRoleRanks, currentRank, editedRanks, hasRole, needsStartRank, newRoleProblem, rankIn, readRoleRanks, ROLE_RANK_ERRORS, storeRoleRanks, withRank,
} from './roleRanks.js';
import { SYN_ECONOMY } from '../data/__fixtures__/syntheticCatalog.js';
import { motoRank } from '../data/vehicleUpgrades.js';
import { interfaceRank } from '../netrunning/rules.js';
import { hustleFor } from './jobs.js';
import { corporateHomes } from './living.js';
import { marketAccess } from './market.js';
import { surgeonProblem, SURGERY_ERRORS } from './surgery.js';
import type { CyberpunkRole } from '../types/character.js';

const blank = (n: number) => Array.from({ length: n }, () => ({}));
const picked = { role: 'Tech', role_ranks: [{ role: 'Tech', gains: [{ picks: ['a', 'b'] }, {}, { picks: ['c'] }, {}, {}] }] };

describe('readRoleRanks', () => {
  it('takes a bare rank as that many single gains', () => {
    expect(readRoleRanks({ role: 'Solo', role_ability_rank: 4 })).toEqual([{ role: 'Solo', gains: blank(4) }]);
  });
  it.each([
    [{}], [null], [{ role: 'Solo' }], [{ role: 'Solo', role_ability_rank: 0 }], [{ role: 'Solo', role_ability_rank: 11 }],
    [{ role: 'Solo', role_ability_rank: 4.5 }], [{ role: '__proto__', role_ability_rank: 4 }], [{ role: 'constructor', role_ability_rank: 4 }],
  ])('has no rank for %j', (record) => {
    expect(readRoleRanks(record)).toEqual([]);
    expect(currentRank(record)).toBeNull();
  });
  it('the list decides over a rank that says something else, but only when it ends with the own Role', () => {
    expect(currentRank({ ...picked, role_ability_rank: 9 })).toBe(5);
    expect(readRoleRanks({ ...picked, role: 'Solo', role_ability_rank: 6 })).toEqual([{ role: 'Solo', gains: blank(6) }]);
  });
  it('drops what is no Role, a Role that repeats and a list of no or too many gains, and cleans the choices', () => {
    const raw = [
      null, 'x', { role: 'Wizard', gains: [{}] }, { role: 'Fixer', gains: [] }, { role: 'Nomad', gains: blank(11) },
      { role: 'Media', gains: [{ picks: ['\u202e  one ', 7, '', 'p'.repeat(400), 'four', 'five'] }, 'junk', { picks: 'no' }] },
      { role: 'Media', gains: blank(2) }, { role: 'Solo', gains: blank(3) },
    ];
    expect(readRoleRanks({ role: 'Solo', role_ranks: raw })).toEqual([
      { role: 'Media', gains: [{ picks: ['one', 'p'.repeat(256)] }, {}, {}] }, { role: 'Solo', gains: blank(3) },
    ]);
  });
});

it('storing writes the record with the rank that follows from it, and clears both', () => {
  const to: Record<string, unknown> = { role_ability_rank: 9, name: 'kept' };
  copyRoleRanks(picked, to);
  expect(to).toMatchObject({ name: 'kept', role_ability_rank: 5, role_ranks: picked.role_ranks });
  copyRoleRanks({ role: 'Solo' }, to);
  expect(to).toEqual({ name: 'kept', role: 'Solo' }); // a Role without a rank takes the place of the one that stood there
  storeRoleRanks(to, [{ role: 'Solo', gains: blank(4) }, { role: 'Fixer', gains: blank(1) }]);
  expect(to).toMatchObject({ role: 'Fixer', role_ability_rank: 1 });
});

describe('several Roles (#503, PDF p.144)', () => {
  const two = (older: CyberpunkRole, rank: number, newest: CyberpunkRole = 'Media') => ({ role: newest, role_ability_rank: 1, role_ranks: [{ role: older, gains: blank(rank) }, { role: newest, gains: blank(1) }] });

  it('every one counts with its own rank; an NPC has the bare one', () => {
    const v = two('Nomad', 5);
    expect([rankIn(v, 'Nomad'), rankIn(v, 'Media'), rankIn(v, 'Solo')]).toEqual([5, 1, null]);
    expect([hasRole(v, 'Nomad'), hasRole(v, 'Media'), hasRole(v, 'Solo')]).toEqual([true, true, false]);
    expect([hasRole({ role: 'Fixer', role_ability_rank: null }, 'Fixer'), rankIn({ role: 'Fixer', role_ability_rank: null }, 'Fixer'), rankIn({ role: 'Fixer', role_ability_rank: 7 }, 'Fixer')]).toEqual([true, null, 7]);
    for (const nobody of [null, undefined, {}]) expect([hasRole(nobody, 'Solo'), rankIn(nobody, 'Solo')]).toEqual([false, null]);
  });
  it('a list that does not end with the own Role gives nobody another one', () => {
    const odd = { role: 'Solo', role_ability_rank: 4, role_ranks: [{ role: 'Medtech', gains: blank(9) }] };
    expect([hasRole(odd, 'Medtech'), rankIn(odd, 'Medtech'), rankIn(odd, 'Solo')]).toEqual([false, null, 4]);
  });
  it('a new one needs the newest at 4, whatever the older ones have', () => {
    const at = (...ranks: number[]) => ranks.map((n, i) => ({ role: (['Solo', 'Nomad', 'Tech'] as const)[i], gains: blank(n) }));
    expect([at(), at(3), at(4), at(10, 3), at(4, 4), at(4, 4, 4)].map((r) => newRoleProblem(r, 'Media')))
      .toEqual([ROLE_RANK_ERRORS.NOT_SET, ROLE_RANK_ERRORS.NEXT_ROLE, null, ROLE_RANK_ERRORS.NEXT_ROLE, null, null]);
    expect(newRoleProblem(at(4, 4), 'Solo')).toBe(ROLE_RANK_ERRORS.HAS_ROLE);
    expect([at(), at(3), at(4), at(4, 1)].map(needsStartRank)).toEqual([true, true, false, false]);
  });
  it('a sheet save keeps them, lets the newest have any rank, and swaps none', () => {
    const v = two('Solo', 4, 'Tech');
    expect(editedRanks(v, 'Tech', undefined)).toEqual(v.role_ranks);
    expect(editedRanks(v, 'Tech', 3)).toEqual([v.role_ranks[0], { role: 'Tech', gains: blank(3) }]);
    expect(editedRanks(v, 'Tech', 0)).toBe(ROLE_RANK_ERRORS.LOW);
    for (const role of ['Solo', 'Nomad'] as const) expect(editedRanks(v, role, 5)).toBe(ROLE_RANK_ERRORS.SEVERAL);
  });
  it('an older Role keeps what it can do', () => {
    expect(interfaceRank(two('Netrunner', 6))).toEqual({ rank: 6 });
    expect(motoRank(two('Nomad', 7))).toBe(7);
    expect(surgeonProblem({ method: 'self', skill_level: 8 }, two('Medtech', 4))).toBeNull();
    expect(surgeonProblem({ method: 'self', skill_level: 9 }, two('Medtech', 4))).toBe(SURGERY_ERRORS.LEVEL);
    expect(marketAccess(two('Fixer', 9), SYN_ECONOMY).limit).toBe('super_luxury');
    expect(corporateHomes(undefined, two('Exec', 6), SYN_ECONOMY)).toHaveLength(2);
    expect(hustleFor(two('Solo', 9, 'Media'), [])).toBe(hustleFor({ role: 'Media', role_ability_rank: 1 }, []));
  });
});

it('a higher rank adds blank gains, a lower one drops the newest', () => {
  const ranks = readRoleRanks(picked);
  expect(withRank(ranks, 'Tech', 6)[0].gains).toEqual([...picked.role_ranks[0].gains, {}]);
  expect(withRank(ranks, 'Tech', 2)[0].gains).toEqual([{ picks: ['a', 'b'] }, {}]);
  expect(withRank(ranks, 'Solo', 1)).toEqual([...ranks, { role: 'Solo', gains: [{}] }]);
});

describe('editedRanks', () => {
  const rank = (stored: object, role: CyberpunkRole, sent: unknown) => {
    const r = editedRanks(stored, role, sent);
    return typeof r === 'string' ? r : r.map((x) => [x.role, x.gains.length]);
  };
  it.each([
    ['the same rank, a low one of an older save too', { role: 'Solo', role_ability_rank: 2 }, 'Solo', 2, [['Solo', 2]]],
    ['nothing sent', { role: 'Solo', role_ability_rank: 7 }, 'Solo', undefined, [['Solo', 7]]],
    ['nothing stored, nothing sent', { role: 'Solo' }, 'Solo', undefined, []],
    ['a first rank', { role: 'Solo' }, 'Solo', 5, [['Solo', 5]]],
    ['below the start', { role: 'Solo', role_ability_rank: 7 }, 'Solo', 3, ROLE_RANK_ERRORS.LOW],
    ['a first rank below the start', { role: 'Solo' }, 'Solo', 1, ROLE_RANK_ERRORS.LOW],
    ['another Role', { role: 'Solo', role_ability_rank: 7 }, 'Tech', 5, [['Tech', 5]]],
    ['another Role with a low rank', { role: 'Solo', role_ability_rank: 2 }, 'Tech', 2, ROLE_RANK_ERRORS.LOW],
    ['another Role, nothing sent', { role: 'Solo', role_ability_rank: 2 }, 'Tech', undefined, [['Tech', 4]]],
    ['another Role, nothing stored or sent', { role: 'Solo' }, 'Tech', undefined, []],
  ] as const)('%s', (_name, stored, role, sent, want) => {
    expect(rank(stored, role, sent)).toEqual(want);
  });
  it('keeps the choices of the same Role and none of them for another', () => {
    expect(editedRanks(picked, 'Tech', 4)).toEqual([{ role: 'Tech', gains: picked.role_ranks[0].gains.slice(0, 4) }]);
    expect(editedRanks(picked, 'Solo', 5)).toEqual([{ role: 'Solo', gains: blank(5) }]);
  });
});
