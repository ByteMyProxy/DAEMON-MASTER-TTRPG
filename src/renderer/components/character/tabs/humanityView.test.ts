// Issue #292 Phase 4: Cyberware tab Humanity panel, roll-then-choose lines and therapy availability.
// Expected values are hand-computed from the rules (Core p.212 EMP = tens digit, p.920 max -2/-4 per piece,
// p.937 EMP tiers), not from the implementation.
import { SYN_MEDICAL } from '@shared/data/__fixtures__/syntheticCatalog';
import { therapyRow } from '@shared/rules/therapy';
import { describe, it, expect } from 'vitest';
import { makeHumanityLossLookup } from '@shared/rules/humanity';
import { characterTrackers } from '@/lib/trackers';
import {
  humanityPanelModel,
  pieceHlLabel,
  hlRollView,
  therapyAvailability,
  therapyOfferLine,
  installResultLine,
  therapyResultLine,
} from './humanityView';

const CATALOG = [
  { name: 'Neural Link', type: 'neuralware', humanity_loss: '7 (2d6)' },
  { name: 'Cybereye', type: 'cyberoptics', humanity_loss: '7 (2d6)' },
  { name: 'Grafted Muscle and Bone Lace', type: 'borgware', humanity_loss: '14 (4d6)' },
  { name: 'Biomonitor', type: 'internal', humanity_loss: '0 (N/A)' },
  { name: 'Hidden Holster', type: 'external', humanity_loss: '2d6' },
];
const lookup = makeHumanityLossLookup(CATALOG);

const rec = (choice: string, total: number, dice: number[], expr = '7 (2d6)') =>
  JSON.stringify({ hl_install: { expr, choice, dice, rolled: dice.length ? dice.reduce((a, b) => a + b, 0) : null, total, at: '2026-11-08T00:00:00.000Z' } });

describe('humanityPanelModel', () => {
  it('EMP 4, four installed pieces (roll 9, preset 7, borgware average 14, 0-HL) at Humanity 10', () => {
    const m = humanityPanelModel({
      humanity: 10,
      baseEmp: 4,
      installedRows: [
        { item_name: 'Neural Link', item_data: rec('roll', 9, [4, 5]) },
        { item_name: 'Cybereye', item_data: JSON.stringify({ name: 'Cybereye', type: 'cyberoptics', humanity_cost: 7, active: true }) },
        { item_name: 'Grafted Muscle and Bone Lace', item_data: rec('average', 14, [], '14 (4d6)') },
        { item_name: 'Biomonitor', item_data: rec('fixed', 0, [], '0 (N/A)') },
      ],
      lookup,
    });
    // max = 40 - 2 (Neural Link) - 2 (Cybereye) - 4 (borgware) = 32; Biomonitor HL 0 is exempt
    expect(m.max).toBe(32);
    expect(m.current).toBe(10);
    expect(m.chromeHl).toBe(30); // 9 + 7 + 14 + 0
    expect(m.lost).toBe(30); // 40 - 10
    expect(m.therapyCap).toBe(22); // 32 - 10
    expect(m.effectiveEmp).toBe(1);
    expect(m.tier).toBe('borderline_cyberpsychosis');
    expect(m.barPct).toBeCloseTo(10 / 32);
    expect(m.aboveMax).toBe(false);
  });

  it('no Humanity stored and no chrome: current = EMP x 10 = max, nothing to restore', () => {
    const m = humanityPanelModel({ humanity: undefined, baseEmp: 5, installedRows: [], lookup });
    expect(m).toMatchObject({ current: 50, max: 50, chromeHl: 0, lost: 0, therapyCap: 0, effectiveEmp: 5, tier: 'none', aboveMax: false, barPct: 1 });
  });

  it('an invalid stored Humanity (out of range) falls back to EMP x 10, like the server', () => {
    expect(humanityPanelModel({ humanity: 500, baseEmp: 3, installedRows: [], lookup }).current).toBe(30);
  });

  it('pre-#292 install (no record) above the derived maximum: bar full, note flag, no therapy', () => {
    const m = humanityPanelModel({
      humanity: 40,
      baseEmp: 4,
      installedRows: [{ item_name: 'Hidden Holster', item_data: JSON.stringify({ name: 'Hidden Holster' }) }],
      lookup,
    });
    expect(m.max).toBe(38); // 40 - 2
    expect(m.aboveMax).toBe(true);
    expect(m.barPct).toBe(1);
    expect(m.therapyCap).toBe(0);
    expect(m.chromeHl).toBe(7); // 2d6 average
  });

  it('effective EMP shown is capped at the base EMP (Humanity 55 with EMP 4 shows 4, lost 0)', () => {
    const m = humanityPanelModel({ humanity: 55, baseEmp: 4, installedRows: [], lookup });
    expect(m.effectiveEmp).toBe(4);
    expect(m.lost).toBe(0);
    expect(m.aboveMax).toBe(true);
  });

  it('negative Humanity: extreme tier, empty bar', () => {
    const m = humanityPanelModel({ humanity: -3, baseEmp: 4, installedRows: [], lookup });
    expect(m.tier).toBe('extreme');
    expect(m.effectiveEmp).toBe(0);
    expect(m.barPct).toBe(0);
  });
});

describe('pieceHlLabel', () => {
  it('recorded roll shows the dice', () => {
    expect(pieceHlLabel(rec('roll', 7, [3, 4]), '7 (2d6)')).toEqual({ hl: 7, note: 'roll 3+4' });
  });
  it('recorded divided roll shows the divisor', () => {
    expect(pieceHlLabel(rec('roll', 3, [5], '1d6/2 Round up'), '1d6/2 Round up')).toEqual({ hl: 3, note: 'roll 5/2' });
  });
  it('recorded average', () => {
    expect(pieceHlLabel(rec('average', 7, [1, 1]), '7 (2d6)')).toEqual({ hl: 7, note: 'average' });
  });
  it('recorded fixed HL has no note', () => {
    expect(pieceHlLabel(rec('fixed', 0, [], '0 (N/A)'), '0 (N/A)')).toEqual({ hl: 0, note: null });
  });
  it('seeded humanity_cost without a record is the preset', () => {
    expect(pieceHlLabel(JSON.stringify({ humanity_cost: 2 }), '1d6/2 Round up')).toEqual({ hl: 2, note: 'preset' });
  });
  it('no record and no cost: the catalog average, labelled preset', () => {
    expect(pieceHlLabel(JSON.stringify({}), '4d6')).toEqual({ hl: 14, note: 'preset' });
  });
});

describe('hlRollView', () => {
  const roll = (expr: string, dice: number[], total: number) =>
    ({ needs_choice: true as const, expr, average: 7, dice, total, expires_at: 'x' });

  it('2d6 roll 3+4 at Humanity 40: 40 -> 33, EMP 4 -> 3, and no average is offered (#546)', () => {
    expect(hlRollView(roll('2d6', [3, 4], 7), 40, 8))
      .toEqual({ rollText: 'Humanity Loss 2d6: 3 + 4 = 7', empBefore: 4, amount: 7, after: 33, empAfter: 3 });
  });

  it('divided roll text shows the rounding', () => {
    expect(hlRollView(roll('1d6/2 Round up', [5], 3), 30, 8))
      .toMatchObject({ rollText: 'Humanity Loss 1d6/2 Round up: 5 / 2 rounded up = 3', amount: 3, after: 27, empAfter: 2 });
  });

  it('#471: EMP never above the base (base 4 at Humanity 80)', () => {
    expect(hlRollView(roll('2d6', [3, 4], 7), 80, 4)).toMatchObject({ empBefore: 4, after: 73, empAfter: 4 });
  });

  it('Humanity floor is -100', () => {
    expect(hlRollView(roll('4d6', [6, 6, 6, 6], 24), -95, 8).after).toBe(-100);
  });
});

describe('therapy offers (#556)', () => {
  const [ADDICTION, STANDARD] = (['addiction', 'standard'] as const).map((k) => therapyRow(SYN_MEDICAL, k)!);
  const at = (balance: number | null, current = 25, max = 32) => ({ balance, current, max });

  it('the price of the clinic, or the materials of a Medtech, from the catalog row', () => {
    expect(therapyAvailability(STANDARD, 'clinic', at(420))).toBeNull();
    expect(therapyAvailability(STANDARD, 'clinic', at(419))).toBe('Insufficient funds');
    expect(therapyAvailability(STANDARD, 'medtech', at(90))).toBeNull();
    expect(therapyOfferLine(STANDARD, 'clinic')).toBe('Standard Humanity Loss: 420eb, gives back 3d6 Humanity');
    expect(therapyOfferLine(ADDICTION, 'medtech')).toBe('Addiction: materials 410eb, TECH + Medical Tech over DV11, ends one addiction');
  });
  it('at the maximum only an addiction can be treated, and only one that is noted', () => {
    expect(therapyAvailability(STANDARD, 'clinic', at(5000, 32))).toBe('Humanity is already at its maximum');
    expect(therapyAvailability(ADDICTION, 'clinic', { ...at(5000, 32), addiction: 'Glitter' })).toBeNull();
    expect(therapyAvailability(ADDICTION, 'clinic', at(5000))).toBe('No addiction noted on the Status tab');
  });
  it('balance not loaded', () => { expect(therapyAvailability(STANDARD, 'clinic', at(null))).toBe('Balance not loaded'); });
});

describe('result lines', () => {
  it('install result: amount, choice, Humanity, EMP and tier', () => {
    expect(installResultLine({
      choice: 'roll', expr: '2d6', dice: [3, 4], rolled: 7, total: 7,
      humanity_before: 40, humanity_after: 33, emp_before: 4, emp_after: 3,
      max_before: 40, max_after: 38, tier_after: 'none',
    })).toBe('Humanity Loss 7 (roll). Humanity 40 -> 33, EMP 4 -> 3, maximum 38. Stable.');
  });
  it('fixed install result has no choice label', () => {
    expect(installResultLine({
      choice: 'fixed', expr: '0 (N/A)', dice: [], rolled: null, total: 0,
      humanity_before: 40, humanity_after: 40, emp_before: 4, emp_after: 4,
      max_before: 40, max_after: 40, tier_after: 'none',
    })).toBe('Humanity Loss 0. Humanity 40 -> 40, EMP 4 -> 4, maximum 40. Stable.');
  });
  it('therapy results: the Medtech\'s roll, what came back, a failure and an addiction', () => {
    const base = { kind: 'standard', by: 'medtech', price: 90, balance: 1910, hours: 168 } as const;
    const check = { total: 17, dv: 12 } as never;
    expect(therapyResultLine({ ...base, check, success: true, humanity: { dice: [6, 6, 1], rolled: 13, restored: 7, before: 25, after: 32, max: 32 } }))
      .toBe('Standard Humanity Loss (90eb): the Medtech rolled 17 against DV12. rolled 6 + 6 + 1 = 13, restored 7. Humanity 25 -> 32 (maximum 32). A week passed. Balance 1,910eb.');
    expect(therapyResultLine({ ...base, check, success: false })).toContain('It failed: the materials and the week are lost.');
    expect(therapyResultLine({ kind: 'addiction', by: 'clinic', price: 910, balance: 0, hours: 0, check: null, success: true, addiction: 'Glitter' }))
      .toBe('Addiction (910eb): free of Glitter. For a year every roll against its Secondary Effect fails. Balance 0eb.');
  });
});

describe('Overview trackers (#488)', () => {
  it('show the numbers of the Cyberware tab panel: current, maximum and the lowered EMP', () => {
    const rows = [
      { item_name: 'Neural Link', item_category: 'cyberware', item_data: null, equipped: 1 },
      { item_name: 'Grafted Muscle and Bone Lace', item_category: 'cyberware', item_data: null, equipped: 1 },
      { item_name: 'Cybereye', item_category: 'cyberware', item_data: null, equipped: 0 },
    ];
    const t = characterTrackers({ stats: { EMP: 5, LUCK: 6 }, humanity: 27 }, rows, lookup);
    expect(t.humanity).toEqual({ current: 27, max: 44 }); // 50 - 2 - 4
    expect(t.emp).toEqual({ current: 2, max: 5 });
    const panel = humanityPanelModel({ humanity: 27, baseEmp: 5, installedRows: rows.filter((r) => r.equipped === 1), lookup });
    expect([panel.current, panel.max, panel.effectiveEmp]).toEqual([27, 44, 2]);
  });
});
