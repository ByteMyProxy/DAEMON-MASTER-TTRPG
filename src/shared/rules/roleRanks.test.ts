// #501: the record of rank gains (Core PDF p.143-144, FAQ p.2). Invented choices.
import { describe, expect, it } from 'vitest';
import { copyRoleRanks, currentRank, editedRanks, readRoleRanks, ROLE_RANK_ERRORS, storeRoleRanks, withRank } from './roleRanks.js';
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
  expect(to).toEqual({ name: 'kept' });
  storeRoleRanks(to, []);
  expect(to).toEqual({ name: 'kept' });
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
