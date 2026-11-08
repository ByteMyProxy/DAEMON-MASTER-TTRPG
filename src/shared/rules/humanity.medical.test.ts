// Issue #293 (plan: .omc/02_plans/issue-293.md, Phase 1). Maximum Humanity (#292: base EMP x 10 - 2 per installed piece
// with HL > 0, borgware 4) treats a medical-grade piece as 0 HL (Core p.893 "do not cause Humanity Loss"; plan Assumption 2).
// Catalog lookup (makeHumanityLossLookup): Cybereye '7 (2d6)', Virtuality '2 (1d6/2 Round up)'. Base EMP 4 -> 40.
import { describe, it, expect } from 'vitest';
import { installedHlPieces, makeHumanityLossLookup, maxHumanity } from './humanity.js';

const lookup = makeHumanityLossLookup([
  { name: 'Cybereye', humanity_loss: '7 (2d6)' },
  { name: 'Virtuality', humanity_loss: '2 (1d6/2 Round up)' },
]);

const max = (rows: { item_name: unknown; item_data: unknown }[]) => maxHumanity(4, installedHlPieces(rows, lookup));

describe('installedHlPieces with medical-grade and destroyed rows (#293)', () => {
  it('a medical-grade Cybereye is a 0-HL piece', () => {
    const rows = [{ item_name: 'Cybereye', item_data: '{"medical_grade":true}' }];
    expect(installedHlPieces(rows, lookup)).toEqual([{ hl: 0, borgware: false }]);
    expect(max(rows)).toBe(40);
  });

  it('replacing one of two eyes with medical-grade raises the maximum by 2', () => {
    expect(max([
      { item_name: 'Cybereye', item_data: null },
      { item_name: 'Cybereye', item_data: null },
      { item_name: 'Virtuality', item_data: null },
    ])).toBe(34);
    expect(max([
      { item_name: 'Cybereye', item_data: '{"medical_grade":true}' },
      { item_name: 'Cybereye', item_data: null },
      { item_name: 'Virtuality', item_data: null },
    ])).toBe(36);
  });

  it('a destroyed installed piece still counts', () => {
    const rows = [{ item_name: 'Cybereye', item_data: '{"destroyed":true}' }];
    expect(installedHlPieces(rows, lookup)[0].hl).toBe(7);
    expect(max(rows)).toBe(38);
  });

  it('medical_grade must be boolean true', () => {
    expect(max([{ item_name: 'Cybereye', item_data: '{"medical_grade":"true"}' }])).toBe(38);
  });

  it('a forged medical_grade on a non-eligible row still counts (isMedicalGradeRow, security S1)', () => {
    const virt = [{ item_name: 'Virtuality', item_data: '{"medical_grade":true}' }];
    expect(installedHlPieces(virt, lookup)[0].hl).toBe(2);
    expect(max(virt)).toBe(38);
    const frame = [{ item_name: 'Linear Frame', item_data: '{"medical_grade":true,"type":"borgware","humanity_loss":"14 (4d6)"}' }];
    expect(installedHlPieces(frame, lookup)).toEqual([{ hl: 14, borgware: true }]);
    expect(max(frame)).toBe(36);
  });
});
