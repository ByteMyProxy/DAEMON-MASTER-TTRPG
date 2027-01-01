// #589: a Special Move asks for the character's own MOVE, as the server does, whatever they drive. Invented [EXAMPLE] data.
import { expect, it } from 'vitest';
import { SYNTHETIC_CORE } from '@shared/data/__fixtures__/syntheticCatalog';
import { VEHICLE_TARGET_ERRORS } from '@shared/combat/vehicleTarget';
import type { CombatantView } from '@shared/types/combat';
import type { SpecialMoveRow } from '@shared/types/gamedata';
import { problemOf } from './specialMoves';

it('the vehicle\'s MOVE is not theirs for a Special Move', () => {
  const row = (SYNTHETIC_CORE['special-moves'] as SpecialMoveRow[]).find((r) => r.requires?.stat === 'MOVE')!;
  const who = (id: string, kind: string) => ({ id, kind, defense_spot: null, turn_log: null, can_move: true, grapple: null, skills: {}, critical_injuries: [] }) as unknown as CombatantView;
  const sheet = (own_move: number | undefined) => ({ character: { skills: [{ name: `Martial Arts (${row.form})`, level: 4, stat: 'DEX' }], stats: {} }, chips: [], status: { effective_stats: { MOVE: 90 }, ...(own_move === undefined ? {} : { own_move }) } }) as never;
  const problem = (own?: number) => problemOf(row.move, row, who('a', 'player'), who('b', 'npc'), sheet(own), true);
  expect(problem(row.requires!.min - 1)).not.toBe(problem(row.requires!.min));
  expect(problem()).toBe(problem(row.requires!.min));
});

it('none works on a vehicle (#590)', () => {
  const row = (SYNTHETIC_CORE['special-moves'] as SpecialMoveRow[])[0];
  const who = (id: string, more: object = {}) => ({ id, kind: 'npc', defense_spot: null, turn_log: null, can_move: true, grapple: null, skills: {}, stats: {}, critical_injuries: [], hp: null, ...more }) as unknown as CombatantView;
  const sheet = { character: null, chips: [], status: null } as never;
  expect(problemOf(row.move, row, who('a', { skills: { [`Martial Arts (${row.form})`]: 4 }, stats: { [row.requires?.stat ?? 'DEX']: 10 } }), who('van', { defense_spot: '', vehicle: {} }), sheet, true)).toBe(VEHICLE_TARGET_ERRORS.MOVES);
});
