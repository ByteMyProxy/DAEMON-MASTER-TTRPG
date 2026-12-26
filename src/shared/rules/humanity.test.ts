// Issue #292 (plan: .omc/02_plans/issue-292.md, Phase 1).
// Expected values are computed by hand from the Core rules (issue-292-rules.md) and the owner clarification
// (preset = average). Tests use literal inputs and an injected rng, never the catalog JSON.
import { describe, it, expect, vi } from 'vitest';
import {
  parseHumanityLoss, humanityLossAverage, rollHumanityLoss, readHlInstall, pieceHl, maxHumanity,
  installedHlPieces, makeHumanityLossLookup, effectiveEmp, cyberpsychosisTier, THERAPY, therapyResult,
  canonicalCyberwareName, sameHlDice, loweredEmp,
} from './humanity.js';
import { effectiveStat } from '../combat/derivedStats.js';
import { validateCharacterData } from '../schemas/character-library.js';

/** rng returning the given values in order (throws when exhausted). */
function seqRng(values: number[]) {
  let i = 0;
  return vi.fn((_min: number, _max: number) => {
    if (i >= values.length) throw new Error('rng exhausted');
    return values[i++];
  });
}

describe('parseHumanityLoss / humanityLossAverage (#292)', () => {
  // '2d6' -> average floor(2*7/2) = 7, dice {2,6,1}; '1d6' -> 3; '4d6' -> 14
  it('bare whole dice: 2d6 -> 7, 1d6 -> 3, 4d6 -> 14', () => {
    expect(parseHumanityLoss('2d6')).toEqual({ expr: '2d6', average: 7, dice: { count: 2, sides: 6, divisor: 1 } });
    expect(humanityLossAverage('1d6')).toBe(3);
    expect(humanityLossAverage('4d6')).toBe(14);
  });
  // '1d6/2' -> ceil(3.5/2) = ceil(1.75) = 2; '1d6/2 Round up' and '1D6/2 round UP' -> 2, dice {1,6,2}
  it('divided dice with and without "Round up" (case-insensitive) -> average 2', () => {
    for (const s of ['1d6/2', '1d6/2 Round up', '1D6/2 round UP']) {
      const p = parseHumanityLoss(s);
      expect(p?.average).toBe(2);
      expect(p?.dice).toEqual({ count: 1, sides: 6, divisor: 2 });
    }
  });
  // leading number is the average: '3 (1d6)' 3, '7 (2d6)' 7, '14 (4d6)' 14, '2 (1d6/2 Round up)' 2; dice kept
  it('"N (dice)" formats use the leading number as the average and keep the dice', () => {
    expect(parseHumanityLoss('3 (1d6)')).toEqual({ expr: '3 (1d6)', average: 3, dice: { count: 1, sides: 6, divisor: 1 } });
    expect(parseHumanityLoss('7 (2d6)')).toEqual({ expr: '7 (2d6)', average: 7, dice: { count: 2, sides: 6, divisor: 1 } });
    expect(parseHumanityLoss('14 (4d6)')).toEqual({ expr: '14 (4d6)', average: 14, dice: { count: 4, sides: 6, divisor: 1 } });
    expect(parseHumanityLoss('2 (1d6/2 Round up)')).toEqual({ expr: '2 (1d6/2 Round up)', average: 2, dice: { count: 1, sides: 6, divisor: 2 } });
  });
  // S5: a leading number outside the dice range [ceil(count/K), ceil(count*sides/K)] is ignored and the dice-derived
  // average is used: '0 (4d6)' -> 14 (range 4-24), '30 (2d6)' -> 7 (range 2-12), '0 (1d6/2)' -> 2 (range 1-3); dice kept
  it('an impossible leading average falls back to the dice average', () => {
    expect(parseHumanityLoss('0 (4d6)')).toEqual({ expr: '0 (4d6)', average: 14, dice: { count: 4, sides: 6, divisor: 1 } });
    expect(parseHumanityLoss('30 (2d6)')).toEqual({ expr: '30 (2d6)', average: 7, dice: { count: 2, sides: 6, divisor: 1 } });
    expect(parseHumanityLoss('0 (1d6/2)')).toEqual({ expr: '0 (1d6/2)', average: 2, dice: { count: 1, sides: 6, divisor: 2 } });
  });
  // '0' -> {average 0, dice null}; '0 (N/A)' -> {0, null}; '5' -> {5, null}
  it('zero, N/A and plain numbers have no dice', () => {
    expect(parseHumanityLoss('0')).toEqual({ expr: '0', average: 0, dice: null });
    expect(parseHumanityLoss('0 (N/A)')).toEqual({ expr: '0 (N/A)', average: 0, dice: null });
    expect(parseHumanityLoss('5')).toEqual({ expr: '5', average: 5, dice: null });
  });
  // An empty or whitespace-only expression says nothing about the HL: unknown (null), not a free 0-HL install.
  it('empty and whitespace-only expressions are unknown (null)', () => {
    for (const s of ['', '  ', '\t\n']) {
      expect(parseHumanityLoss(s)).toBeNull();
      expect(humanityLossAverage(s)).toBeNull();
    }
  });
  // null for: 42, null, {}, ['2d6'], '11d6' (count > 10), '1d100' (sides > 20), '1d6/5', '101', 'abc',
  // '2d6; DROP', a 51-char string, '__proto__', 'constructor'
  it('garbage, non-strings and out-of-range dice return null', () => {
    const bad: unknown[] = [42, null, {}, ['2d6'], '11d6', '1d100', '1d6/5', '101', 'abc', '2d6; DROP',
      '1'.repeat(51), '__proto__', 'constructor'];
    for (const b of bad) {
      expect(parseHumanityLoss(b)).toBeNull();
      expect(humanityLossAverage(b)).toBeNull();
    }
  });
  // a 50 000-char string of '1' followed by 'x' returns null in well under 50 ms (anchored regex, length cap first)
  it('long adversarial input is rejected by the length cap without regex backtracking', () => {
    const s = '1'.repeat(50_000) + 'x';
    const t0 = performance.now();
    expect(parseHumanityLoss(s)).toBeNull();
    expect(performance.now() - t0).toBeLessThan(50);
  });
});

// Security hardening: stored totals/averages are CHECKed to 0-100 (V34, readHlInstall), so dice that can exceed 100 are
// rejected by the parser (unknown HL -> fixed 400) instead of surfacing as a raw SqliteError later.
// Hand-computed: 10d20 max total 200 -> null; 10d10 max total 100 -> accepted, average floor(10 * 11 / 2) = 55;
// 10d20/2 max ceil(200/2) = 100 -> accepted.
describe('parseHumanityLoss rejects dice whose maximum exceeds 100 (#292 hardening)', () => {
  it('10d20 is rejected, 10d10 and 10d20/2 are accepted', () => {
    expect(parseHumanityLoss('10d20')).toBeNull();
    expect(parseHumanityLoss('5 (10d20)')).toBeNull();
    expect(parseHumanityLoss('10d10')?.average).toBe(55);
    expect(parseHumanityLoss('10d20/2')?.dice).toEqual({ count: 10, sides: 20, divisor: 2 });
  });
});

describe('rollHumanityLoss (#292)', () => {
  // rng returns 3 then 4 for 2d6 -> dice [3,4], total 7; rng called with (1, 6) twice
  it('2d6 with rng [3,4] -> dice [3,4], total 7', () => {
    const rng = seqRng([3, 4]);
    expect(rollHumanityLoss({ count: 2, sides: 6, divisor: 1 }, rng)).toEqual({ dice: [3, 4], total: 7 });
    expect(rng).toHaveBeenCalledTimes(2);
    expect(rng).toHaveBeenNthCalledWith(1, 1, 6);
    expect(rng).toHaveBeenNthCalledWith(2, 1, 6);
  });
  // 1d6/2 rounds up: rng [1] -> ceil(1/2) = 1; rng [5] -> ceil(5/2) = 3; rng [6] -> 3
  it('divided dice round up: 1d6/2 rng [1] -> 1, [5] -> 3, [6] -> 3', () => {
    const d = { count: 1, sides: 6, divisor: 2 } as const;
    expect(rollHumanityLoss(d, seqRng([1]))).toEqual({ dice: [1], total: 1 });
    expect(rollHumanityLoss(d, seqRng([5]))).toEqual({ dice: [5], total: 3 });
    expect(rollHumanityLoss(d, seqRng([6]))).toEqual({ dice: [6], total: 3 });
  });
  // 4d6 rng [6,6,6,6] -> 24
  it('4d6 rng [6,6,6,6] -> 24', () => {
    expect(rollHumanityLoss({ count: 4, sides: 6, divisor: 1 }, seqRng([6, 6, 6, 6]))).toEqual({ dice: [6, 6, 6, 6], total: 24 });
  });
});

describe('readHlInstall (#292)', () => {
  const good = { expr: '7 (2d6)', choice: 'roll', dice: [3, 4], rolled: 7, total: 7, at: '2026-11-08T10:00:00.000Z' };
  // valid: { expr: '7 (2d6)', choice: 'roll', dice: [3,4], rolled: 7, total: 7, at: '...' } -> same object
  it('accepts a well-formed record', () => {
    expect(readHlInstall({ hl_install: good })).toEqual(good);
    expect(readHlInstall(JSON.stringify({ name: 'x', hl_install: good }))).toEqual(good);
  });
  // invalid -> null: total -1, 101, 7.5, '7'; choice 'cheat' or 'medical_grade' (deferred to #293); dice with 11 entries
  // or a 0 or 21; expr of 51 chars; record only on the prototype (Object.create({hl_install: ...})); '__proto__' key
  it('rejects out-of-range, wrong-typed and inherited records', () => {
    const bad: Record<string, unknown>[] = [
      { total: -1 }, { total: 101 }, { total: 7.5 }, { total: '7' },
      { choice: 'cheat' }, { choice: 'medical_grade' },
      { dice: Array(11).fill(1) }, { dice: [0, 4] }, { dice: [21] },
      { expr: 'x'.repeat(51) },
    ];
    for (const patch of bad) expect(readHlInstall({ hl_install: { ...good, ...patch } })).toBeNull();
    expect(readHlInstall(Object.create({ hl_install: good }))).toBeNull();
    expect(readHlInstall(JSON.parse(`{"__proto__": {"hl_install": ${JSON.stringify(good)}}}`))).toBeNull();
    expect(readHlInstall(JSON.stringify({ __proto__: { hl_install: good } }))).toBeNull();
  });
});

describe('maxHumanity / pieceHl / installedHlPieces (#292, Core p.920)', () => {
  // base EMP 4, two installed 7-HL pieces and one borgware (14) -> 40 - 2 - 2 - 4 = 32
  it('EMP 4 with two 7-HL pieces and one borgware -> 32', () => {
    expect(maxHumanity(4, [{ hl: 7, borgware: false }, { hl: 7, borgware: false }, { hl: 14, borgware: true }])).toBe(32);
  });
  // base EMP 5 with a 0-HL piece ('0 (N/A)', e.g. Biomonitor) -> 50
  it('0-HL pieces do not lower the maximum', () => {
    expect(maxHumanity(5, [{ hl: 0, borgware: false }])).toBe(50);
  });
  // pieceHl (display): hl_install.total 9 wins over humanity_cost 7 and catalog '7 (2d6)'; no record + humanity_cost 7 -> 7;
  // no record, no humanity_cost, catalog '1d6/2 Round up' -> 2
  it('pieceHl precedence: hl_install.total, then humanity_cost, then catalog average', () => {
    const rec = { expr: '7 (2d6)', choice: 'roll', dice: [4, 5], rolled: 9, total: 9, at: 'x' };
    expect(pieceHl({ hl_install: rec, humanity_cost: 7 }, '7 (2d6)')).toBe(9);
    expect(pieceHl({ humanity_cost: 7 }, '7 (2d6)')).toBe(7);
    expect(pieceHl({}, '1d6/2 Round up')).toBe(2);
  });
  // S3 catalog wins
  it('installedHlPieces classifies from the catalog when the name resolves, row fields otherwise', () => {
    const lookup = makeHumanityLossLookup([
      { name: 'Grafted Muscle', humanity_loss: '14 (4d6)', type: 'borgware' },
      { name: 'Cybereye', humanity_loss: '7 (2d6)', type: 'cyberoptics' },
    ]);
    const pieces = installedHlPieces([
      { item_name: 'Grafted Muscle', item_data: { humanity_cost: 0, type: 'cyberoptics' } },
      { item_name: 'cybereye', item_data: JSON.stringify({ humanity_cost: 0, type: 'borgware' }) },
      { item_name: 'Homebrew Arm', item_data: { humanity_cost: 2, type: 'borgware' } },
      { item_name: 'Homebrew Eye', item_data: {} },
    ], lookup);
    expect(pieces).toEqual([
      { hl: 14, borgware: true }, { hl: 7, borgware: false }, { hl: 2, borgware: true }, { hl: 0, borgware: false },
    ]);
    expect(maxHumanity(4, pieces)).toBe(30);
  });
  // Install falls back to the row's own HL when the catalog expression does not parse (resolveHumanityLoss), so the
  // maximum must use the same amount. Hand-computed: EMP 4 -> 40; one piece with HL 7 -> 40 - 2 = 38.
  it('a catalog hit whose HL does not parse falls back to the row HL (same as install)', () => {
    const lookup = makeHumanityLossLookup([{ name: 'Odd Implant', humanity_loss: 'N/A', type: 'internal' }]);
    const pieces = installedHlPieces([{ item_name: 'Odd Implant', item_data: { humanity_cost: 7 } }], lookup);
    expect(pieces).toEqual([{ hl: 7, borgware: false }]);
    expect(maxHumanity(4, pieces)).toBe(38);
    // a catalog hit with a parseable HL still ignores the client-written row value (S3)
    const lookup2 = makeHumanityLossLookup([{ name: 'Odd Implant', humanity_loss: '2d6', type: 'internal' }]);
    expect(installedHlPieces([{ item_name: 'Odd Implant', item_data: { humanity_cost: 0 } }], lookup2))
      .toEqual([{ hl: 7, borgware: false }]);
  });
  // An extracted catalog entry with humanity_loss '' is unknown, so the row's own HL counts. Hand-computed:
  // row humanity_loss '2d6' -> average floor(2*7/2) = 7; EMP 4 -> 40 - 2 = 38. Whitespace-only: same, row cost 3 -> 38.
  it('a catalog hit with an empty HL falls back to the row HL', () => {
    const lookup = makeHumanityLossLookup([
      { name: 'Blank Implant', humanity_loss: '', type: 'internal' },
      { name: 'Space Implant', humanity_loss: '   ', type: 'internal' },
    ]);
    const pieces = installedHlPieces([
      { item_name: 'Blank Implant', item_data: { humanity_loss: '2d6' } },
      { item_name: 'Space Implant', item_data: { humanity_cost: 3 } },
    ], lookup);
    expect(pieces).toEqual([{ hl: 7, borgware: false }, { hl: 3, borgware: false }]);
    expect(maxHumanity(4, pieces.slice(0, 1))).toBe(38);
  });
});

describe('effectiveEmp / cyberpsychosisTier (#292, Core p.212, p.937)', () => {
  // effectiveEmp: 44 -> 4, 39 -> 3, 50 -> 5, 46 -> 4, 9 -> 0, -5 -> 0
  it('EMP is the tens digit, never below 0', () => {
    expect([44, 39, 50, 46, 9, -5].map(effectiveEmp)).toEqual([4, 3, 5, 4, 0, 0]);
  });
  // 30 none; 29 and 20 borderline_dissociative; 15 borderline_cyberpsychosis; 9 and 0 cyberpsychosis; -1 extreme
  it('tiers follow EMP 2/1/0 and negative Humanity', () => {
    expect(cyberpsychosisTier(30)).toBe('none');
    expect(cyberpsychosisTier(29)).toBe('borderline_dissociative');
    expect(cyberpsychosisTier(20)).toBe('borderline_dissociative');
    expect(cyberpsychosisTier(15)).toBe('borderline_cyberpsychosis');
    expect(cyberpsychosisTier(9)).toBe('cyberpsychosis');
    expect(cyberpsychosisTier(0)).toBe('cyberpsychosis');
    expect(cyberpsychosisTier(-1)).toBe('extreme');
  });
});

describe('loweredEmp (#471, Core PDF p.81, p.118)', () => {
  // min(base, floor(h / 10)) for a valid Humanity; base otherwise
  it('Humanity lowers EMP but never raises it above the base', () => {
    expect(loweredEmp(8, 44)).toBe(4);
    expect(loweredEmp(4, 80)).toBe(4);
    expect(loweredEmp(8, -5)).toBe(0);
  });
  it('an absent or invalid Humanity keeps the base', () => {
    expect(loweredEmp(8, undefined)).toBe(8);
    expect(loweredEmp(8, null)).toBe(8);
    expect(loweredEmp(8, Number.NaN)).toBe(8);
    expect(loweredEmp(8, 101)).toBe(8);
    expect(loweredEmp(8, '44')).toBe(8);
  });
  it('effectiveStat EMP uses the same rule', () => {
    expect(effectiveStat('EMP', 4, { armorPenalty: 0, humanity: 80 })).toBe(4);
    expect(effectiveStat('EMP', 8, { armorPenalty: 0, humanity: 44 })).toBe(4);
  });
});

describe('therapy (#292, Core p.920)', () => {
  // THERAPY.standard = { cost 500, 2d6 }, THERAPY.extreme = { cost 1000, 4d6 }
  it('therapy table: standard 500eb 2d6, extreme 1000eb 4d6', () => {
    expect(THERAPY.standard).toEqual({ cost: 500, dice: { count: 2, sides: 6, divisor: 1 } });
    expect(THERAPY.extreme).toEqual({ cost: 1000, dice: { count: 4, sides: 6, divisor: 1 } });
  });
  // current 25, max 32, rolled 12 (rng [6,6]) -> after 32, restored 7; current 25, max 40, rolled 5 -> 30, restored 5
  it('therapyResult caps at the maximum', () => {
    expect(therapyResult(25, 32, 12)).toEqual({ after: 32, restored: 7 });
    expect(therapyResult(25, 40, 5)).toEqual({ after: 30, restored: 5 });
  });
});

describe('makeHumanityLossLookup (#292)', () => {
  it('case-insensitive, first wins, junk skipped, prototype names undefined', () => {
    const lookup = makeHumanityLossLookup([
      { name: 'Cybereye', humanity_loss: '7 (2d6)', type: 'cyberoptics' }, { name: 'CYBEREYE', humanity_loss: '1d6' },
      null, 5, { name: 7 }, { name: 'Grafted Muscle', humanity_loss: '14 (4d6)', type: 'borgware' },
    ]);
    expect(lookup('cybereye')).toEqual({ humanity_loss: '7 (2d6)', borgware: false });
    expect(lookup('grafted muscle')?.borgware).toBe(true);
    expect(lookup('constructor')).toBeUndefined();
    expect(lookup('__proto__')).toBeUndefined();
  });
  it('lookup and installedHlPieces canonicalise names (NFKC, trim, lowercase)', () => {
    const lookup = makeHumanityLossLookup([
      { name: 'Cybereye', humanity_loss: '7 (2d6)', type: 'cyberoptics' },
      { name: ' Grafted Muscle ', humanity_loss: '14 (4d6)', type: 'borgware' },
    ]);
    const eye = { humanity_loss: '7 (2d6)', borgware: false };
    expect(lookup('Cybereye ')).toEqual(eye);
    expect(lookup('  CYBEREYE')).toEqual(eye);
    expect(lookup('Ｃｙｂｅｒｅｙｅ')).toEqual(eye);
    expect(lookup('grafted muscle')).toEqual({ humanity_loss: '14 (4d6)', borgware: true });
    expect(lookup('   ')).toBeUndefined();
    expect(installedHlPieces([{ item_name: 'Cybereye ', item_data: { humanity_cost: 0 } }], lookup))
      .toEqual([{ hl: 7, borgware: false }]);
  });
  it('duplicate names merge: first HL expression, borgware if any copy is borgware', () => {
    const internal = { name: 'Sensor Array', type: 'internal', humanity_loss: '14 (4d6)' };
    const borg = { name: 'Sensor Array', type: 'borgware', humanity_loss: '4d6' };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const a = makeHumanityLossLookup([internal, borg]);
      expect(a('sensor array')).toEqual({ humanity_loss: '14 (4d6)', borgware: true });
      const pieces = installedHlPieces([{ item_name: 'Sensor Array', item_data: {} }], a);
      expect(pieces).toEqual([{ hl: 14, borgware: true }]);
      expect(maxHumanity(4, pieces)).toBe(36);
      const b = makeHumanityLossLookup([borg, internal]);
      expect(b('sensor array')).toEqual({ humanity_loss: '4d6', borgware: true });
      const piecesB = installedHlPieces([{ item_name: 'Sensor Array', item_data: {} }], b);
      expect(maxHumanity(4, piecesB)).toBe(36);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('canonicalCyberwareName / sameHlDice (#292, A5, A6)', () => {
  it('canonicalCyberwareName = NFKC, trim, lowercase', () => {
    expect(canonicalCyberwareName('Cybereye ')).toBe('cybereye');
    expect(canonicalCyberwareName('Ｃｙｂｅｒｅｙｅ')).toBe('cybereye');
    expect(canonicalCyberwareName('  Neural LINK\t')).toBe('neural link');
    expect(canonicalCyberwareName('   ')).toBe('');
    // #549: a new import can print the sign with or without the space; owned items are found by this name
    expect(canonicalCyberwareName('[EXAMPLE] Shell ® Coat')).toBe(canonicalCyberwareName('[EXAMPLE] Shell® Coat'));
  });
  it('sameHlDice compares the dice signature, not the expression string', () => {
    const d = (s: string) => parseHumanityLoss(s)?.dice ?? null;
    expect(sameHlDice(d('2d6'), d('7 (2d6)'))).toBe(true);
    expect(sameHlDice(d('1d6/2'), d('2 (1d6/2 Round up)'))).toBe(true);
    expect(sameHlDice(d('2d6'), d('1d6'))).toBe(false);
    expect(sameHlDice(d('1d6'), d('1d6/2'))).toBe(false);
    expect(sameHlDice(null, null)).toBe(false);
  });
});

describe('character-library schema humanity bound (#292, Phase 1 edit at character-library.ts:151)', () => {
  // validateCharacterData accepts humanity -100 and -1; rejects -101 and 101
  it('humanity accepts [-100, 100]', () => {
    const base = { name: 'V', role: 'Solo' };
    expect(validateCharacterData({ ...base, humanity: -100 })).toBe(true);
    expect(validateCharacterData({ ...base, humanity: -1 })).toBe(true);
    expect(validateCharacterData({ ...base, humanity: -101 })).toBe(false);
    expect(validateCharacterData({ ...base, humanity: 101 })).toBe(false);
  });
});
