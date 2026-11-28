// #261 T1 #5: unit test of the independent PDF comparison script's parser and comparison (scripts/verify-program-stats.ts).
// Synthetic markdown in the shape of the Docling output: plain tables with repeated-cell Icon rows, and a #273
// recovered block whose Class cell carries "Icon:". Names and numbers are made up.
import { describe, it, expect } from 'vitest';
import { compare, expectedPrograms, parseProgramTables, safe, EXPECTED_COUNTS } from '../../../scripts/verify-program-stats.js';

const ICE_HEADER = '| Name | Class | PER | SPD | ATK | DEF | REZ | Effect | Cost |';
const ICE_SEP = '|------|-------|-----|-----|-----|-----|-----|--------|------|';
const COMBAT_HEADER = '| Name | Class | ATK | DEF | REZ | Effect | Cost |';
const COMBAT_SEP = '|---|---|---|---|---|---|---|';
const icon = (n: number) => Array(n).fill('| Icon : A synthetic icon. ').join('') + '|';

const MD = [
  '# Synthetic Programs', '',
  COMBAT_HEADER, COMBAT_SEP,
  '| Synthetic Eraser | Booster | 0 | 0 | 7 | Effect. | 20eb (Everyday) |', icon(7),
  '| Synthetic Blade | Anti-Program Attacker | 1 | 0 | 0 | Effect. | 50eb (Costly) |', icon(7),
  '| Synthetic Broken | Defender | — | 0 | 7 | Effect. | 50eb (Costly) |',
  '| Synthetic Imp | Demon | 0 | 0 | 7 | Effect. | 1,000eb (V. Expensive) |',
  '', 'Prose line.', '',
  `<!-- dm:block 0123456789abcdef ${'b'.repeat(64)} -->`,
  '[Recovered table, PDF p.9, high confidence]',
  ICE_HEADER, ICE_SEP,
  '| Synthetic Hound | Anti-Personnel Black ICE Icon: A synthetic hound. | 5 | 5 | 9 | 2 | 18 | Effect. | 500eb (Expensive) |',
  '| | Icon: An orphaned icon line. | | | | | | | |',
  '<!-- /dm:block 0123456789abcdef -->',
  '',
  ICE_HEADER, ICE_SEP,
  '| Synthetic Hound | Anti-Personnel Black ICE | 5 | 5 | 5 | 2 | 18 | Effect. | 500eb (Expensive) |', icon(9),
  '| Synthetic Wisp | Anti-Program Black ICE | 4 | 4 | 4 | 2 | 15 | Effect. | 500eb (Expensive) |',
  '',
].join('\n');

describe('verify-program-stats parser', () => {
  it('reads both row forms, skips Icon rows, empty names, unknown classes and unparsable stats', () => {
    const rows = parseProgramTables(MD);
    expect(rows.map(r => r.name)).toEqual(['Synthetic Eraser', 'Synthetic Blade', 'Synthetic Hound', 'Synthetic Hound', 'Synthetic Wisp']);
    expect(rows[0]).toEqual({ name: 'Synthetic Eraser', type: 'booster', stats: { atk: 0, def: 0, rez: 7 }, recovered: false });
    expect(rows[2]).toEqual({ name: 'Synthetic Hound', type: 'black_ice', stats: { per: 5, spd: 5, atk: 9, def: 2, rez: 18 }, recovered: true });
    expect(rows[3].recovered).toBe(false);
  });

  it('keeps the plain copy of a name and reports copies that differ', () => {
    const { programs, pdfConflicts } = expectedPrograms(parseProgramTables(MD));
    expect(programs.map(p => p.name)).toEqual(['Synthetic Eraser', 'Synthetic Blade', 'Synthetic Hound', 'Synthetic Wisp']);
    expect(programs.find(p => p.name === 'Synthetic Hound')!.stats.atk).toBe(5);
    expect(pdfConflicts).toEqual(['Synthetic Hound']);
  });
});

describe('verify-program-stats compare', () => {
  const { programs } = expectedPrograms(parseProgramTables(MD));
  const good = [
    { name: 'Synthetic Eraser', type: 'booster', slot_cost: 1, stats: { atk: 0, def: 0, rez: 7 } },
    { name: 'Synthetic Blade', type: 'attacker', slot_cost: 1, stats: { atk: 1, def: 0, rez: 0 } },
    { name: 'Synthetic Hound', type: 'black_ice', slot_cost: 2, stats: { per: 5, spd: 5, atk: 5, def: 2, rez: 18 } },
    { name: 'Synthetic Wisp', type: 'black_ice', slot_cost: 2, stats: { per: 4, spd: 4, atk: 4, def: 2, rez: 15 } },
  ];

  it('all matching rows: 0 mismatches, nothing missing; counts differ from the Core 27, so countsOk is false', () => {
    const r = compare(programs, good);
    expect(r.mismatches).toBe(0);
    expect(r.missing).toEqual([]);
    expect(r.extra).toEqual([]);
    expect(r.countsOk).toBe(false);
    expect(r.lines).toContain('MISMATCHES 0');
    expect(r.lines).toContain('MISSING none');
  });

  it('a wrong stat, a wrong slot_cost, a duplicate, a missing name and an extra combat row are reported', () => {
    const r = compare(programs, [
      { ...good[0], stats: { atk: 0, def: 0, rez: 6 } },
      { ...good[1], slot_cost: 2 },
      good[2], { ...good[2] },
      { name: 'Synthetic Extra', type: 'attacker', slot_cost: 1, stats: { atk: 1, def: 0, rez: 0 } },
    ]);
    expect(r.mismatches).toBe(3);
    expect(r.missing).toEqual(['Synthetic Wisp']);
    expect(r.extra).toEqual(['Synthetic Extra']);
    expect(r.lines).toContain('MISMATCHES 3');
    expect(r.lines).toContain('MISSING Synthetic Wisp');
    expect(r.lines).toContain('EXTRA Synthetic Extra');
  });

  it('expects 27 Core combat programs (4 booster, 3 defender, 8 attacker, 12 black_ice)', () => {
    expect(EXPECTED_COUNTS).toEqual({ booster: 4, defender: 3, attacker: 8, black_ice: 12 });
  });
});

describe('verify-program-stats output sanitising', () => {
  it('safe() replaces C0/C1 controls and bidi characters', () => {
    expect(safe('a\u0007b\u0085c\u202ed\u2066e\u200bf')).toBe('a_b_c_d_e_f');
  });
  it('a mismatching row with control characters in its fields prints them sanitised', () => {
    const { programs } = expectedPrograms(parseProgramTables(MD));
    const r = compare(programs, [{ name: 'Synthetic Eraser', type: 'booster\u202e\u0085', slot_cost: 1, stats: { atk: 0, def: 0, rez: 7 } }]);
    const line = r.lines.find(l => l.startsWith('MISMATCH Synthetic Eraser'))!;
    expect(line).toContain('type=booster__');
    expect(/[\u0080-\u009f\u202e]/.test(line)).toBe(false);
  });
});
