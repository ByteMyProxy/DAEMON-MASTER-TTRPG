// Issue #293 (plan: .omc/02_plans/issue-293.md, Phase 1). Pure helpers in src/shared/data/cyberwareCondition.ts and the
// cost mapping added to src/shared/data/shieldRepair.ts. Expected values are hand-computed from the Core Rulebook:
//   Price Categories (Core "Buying and Selling", printed p.385): Cheap 10, Everyday 20, Costly 50, Premium 100,
//   Expensive 500, Very Expensive 1,000, Luxury 5,000, Super Luxury 10,000eb and up.
//   Item Repair (Core PDF p.480): Cheap/Everyday DV9 1 Hour; Costly DV13 6 Hours; Premium DV17 1 Day; Expensive DV21
//   1 Week; Very Expensive DV24 2 Weeks; Luxury DV29 1 Month; Super Luxury DV29 1 Month per 10,000eb of Item Price.
//   Medical-grade: 50eb (Core p.925).
import { describe, it, expect } from 'vitest';
import {
  MEDICAL_GRADE_COST,
  activeInjuryFoundations,
  cyberwareRepairCost,
  isMedicalGradeFoundation,
  isMedicalGradeRow,
  readCyberwareCondition,
} from './cyberwareCondition.js';
import { formatRepairHint, priceCategoryForCost, repairHintForCost } from './shieldRepair.js';
import { canonicalCyberwareName as fromUtils } from '../utils/cyberware.js';
import { canonicalCyberwareName as fromHumanity } from '../rules/humanity.js';

const NONE = { destroyed: false, medicalGrade: false };

describe('readCyberwareCondition (#293)', () => {
  it('reads destroyed: true from a JSON string and from an object', () => {
    expect(readCyberwareCondition('{"destroyed":true}')).toEqual({ destroyed: true, medicalGrade: false });
    expect(readCyberwareCondition({ destroyed: true })).toEqual({ destroyed: true, medicalGrade: false });
  });

  it('reads medical_grade: true', () => {
    expect(readCyberwareCondition('{"medical_grade":true}')).toEqual({ destroyed: false, medicalGrade: true });
  });

  it('is boolean-strict: "true", 1, "yes", {} are not true', () => {
    for (const v of ['true', 1, 'yes', {}]) {
      expect(readCyberwareCondition({ destroyed: v })).toEqual(NONE);
      expect(readCyberwareCondition({ medical_grade: v })).toEqual(NONE);
      expect(readCyberwareCondition(JSON.stringify({ destroyed: v, medical_grade: v }))).toEqual(NONE);
    }
  });

  it('reads own keys only (prototype keys and inherited values are ignored)', () => {
    expect(readCyberwareCondition('{"__proto__":{"destroyed":true}}').destroyed).toBe(false);
    expect(readCyberwareCondition(Object.create({ destroyed: true })).destroyed).toBe(false);
    expect(readCyberwareCondition(Object.create({ medical_grade: true })).medicalGrade).toBe(false);
  });

  it('unparseable, null, array, number item_data -> both false', () => {
    for (const v of ['{bad', null, '[true]', 42, undefined]) {
      expect(readCyberwareCondition(v)).toEqual(NONE);
    }
  });
});

describe('activeInjuryFoundations: injury -> foundation map (#293, keyed by canonical injury name)', () => {
  const foundationOf = (name: unknown): string | undefined => [...activeInjuryFoundations([{ name }]).keys()][0];

  it('maps eye injuries to Cybereye', () => {
    expect(foundationOf('Lost Eye')).toBe('Cybereye');
    expect(foundationOf('Damaged Eye')).toBe('Cybereye');
  });

  it('maps arm and hand injuries to Cyberarm', () => {
    for (const n of ['Dismembered Arm', 'Dismembered Hand', 'Broken Arm', 'Crushed Fingers']) {
      expect(foundationOf(n)).toBe('Cyberarm');
    }
  });

  it('maps leg injuries to Cyberleg', () => {
    expect(foundationOf('Dismembered Leg')).toBe('Cyberleg');
    expect(foundationOf('Broken Leg')).toBe('Cyberleg');
  });

  it('maps ear injuries to Cyberaudio Suite', () => {
    expect(foundationOf('Lost Ear')).toBe('Cyberaudio Suite');
    expect(foundationOf('Damaged Ear')).toBe('Cyberaudio Suite');
  });

  it('canonicalises the injury name (NFKC, trim, case)', () => {
    expect(foundationOf('  lost eye ')).toBe('Cybereye');
    expect(foundationOf('ＬＯＳＴ ＥＹＥ')).toBe('Cybereye');
    expect(foundationOf('BROKEN LEG')).toBe('Cyberleg');
  });

  it('unrelated, prototype-named and non-string names map to nothing', () => {
    for (const n of ['Concussion', 'Collapsed Lung', 'constructor', '__proto__', 'toString', '', 42, null]) {
      expect(foundationOf(n)).toBeUndefined();
    }
  });
});

describe('activeInjuryFoundations (#293)', () => {
  it('groups active (treated !== true) injuries by foundation', () => {
    const m = activeInjuryFoundations([
      { name: 'Lost Eye', treated: false },
      { name: 'Damaged Eye', treated: false, quick_fixed: true },
      { name: 'Broken Leg', treated: true },
      { name: 'Concussion', treated: false },
    ]);
    expect(m.size).toBe(1);
    expect(m.get('Cybereye')).toEqual(['Lost Eye', 'Damaged Eye']);
  });

  it('returns the canonical RAW display name, never the input string, de-duplicated (security S3)', () => {
    expect([...activeInjuryFoundations([{ name: 'ｌｏｓｔ ｅｙｅ ', treated: false }])]).toEqual([['Cybereye', ['Lost Eye']]]);
    expect([...activeInjuryFoundations([{ name: 'Lost Eye' }, { name: 'lost eye' }, { name: ' LOST EYE' }])])
      .toEqual([['Cybereye', ['Lost Eye']]]);
    const many = activeInjuryFoundations(Array.from({ length: 50 }, () => ({ name: 'Broken Arm' })));
    expect([...many]).toEqual([['Cyberarm', ['Broken Arm']]]);
    for (const list of many.values()) expect(list.length).toBeLessThanOrEqual(10);
  });

  it('non-array or junk input -> empty Map', () => {
    for (const v of [undefined, null, 'Lost Eye', [null, 1, { name: 5 }]]) {
      expect(activeInjuryFoundations(v).size).toBe(0);
    }
  });
});

describe('priceCategoryForCost (#293, shieldRepair.ts)', () => {
  it('maps each Market Price to its category', () => {
    const cases: [number, string][] = [
      [10, 'cheap'], [20, 'everyday'], [50, 'costly'], [100, 'premium'], [500, 'expensive'],
      [1000, 'very_expensive'], [5000, 'luxury'], [10000, 'super_luxury'],
    ];
    for (const [cost, cat] of cases) expect(priceCategoryForCost(cost)).toBe(cat);
  });

  it('rounds down between categories and above Super Luxury', () => {
    const cases: [number, string][] = [
      [0, 'cheap'], [5, 'cheap'], [19, 'cheap'], [49, 'everyday'], [99, 'costly'], [750, 'expensive'],
      [1500, 'very_expensive'], [9999, 'luxury'], [25000, 'super_luxury'],
    ];
    for (const [cost, cat] of cases) expect(priceCategoryForCost(cost)).toBe(cat);
  });

  it('rejects invalid costs', () => {
    for (const v of [-1, NaN, Infinity, '100', null, undefined]) expect(priceCategoryForCost(v)).toBeNull();
  });
});

describe('repairHintForCost (#293, Item Repair table Core PDF p.480)', () => {
  it('500eb part = Expensive, DV21, 1 Week', () => {
    expect(repairHintForCost(500)).toEqual({ category: 'expensive', dv: 21, time: '1 Week' });
  });

  it('100eb part = Premium, DV17, 1 Day', () => {
    expect(repairHintForCost(100)).toEqual({ category: 'premium', dv: 17, time: '1 Day' });
  });

  it('other categories', () => {
    expect(repairHintForCost(10)).toEqual({ category: 'cheap', dv: 9, time: '1 Hour' });
    expect(repairHintForCost(20)).toEqual({ category: 'everyday', dv: 9, time: '1 Hour' });
    expect(repairHintForCost(50)).toEqual({ category: 'costly', dv: 13, time: '6 Hours' });
    expect(repairHintForCost(1000)).toEqual({ category: 'very_expensive', dv: 24, time: '2 Weeks' });
    expect(repairHintForCost(5000)).toEqual({ category: 'luxury', dv: 29, time: '1 Month' });
    expect(repairHintForCost(10000)).toEqual({ category: 'super_luxury', dv: 29, time: '1 Month' });
    expect(repairHintForCost(-5)).toBeNull();
  });

  it('Super Luxury months are computed up to 1,000,000eb, then fixed text (security note: clamp)', () => {
    expect(repairHintForCost(25000)).toEqual({ category: 'super_luxury', dv: 29, time: '3 Months' });
    expect(repairHintForCost(1000000)?.time).toBe('100 Months');
    expect(repairHintForCost(1000001)?.time).toBe('1 Month per 10,000eb of Item Price');
    expect(repairHintForCost(Number.MAX_VALUE)?.time).toBe('1 Month per 10,000eb of Item Price');
  });

  it('formatRepairHint names the skill when given', () => {
    const hint = { category: 'expensive', dv: 21, time: '1 Week' };
    expect(formatRepairHint(hint, 'Cybertech')).toBe('Cybertech check DV21, 1 Week (Core Rulebook p.480)');
    expect(formatRepairHint(hint)).toBe('TECH skill check DV21, 1 Week (Core Rulebook p.480)');
  });
});

describe('cyberwareRepairCost (#293)', () => {
  it('medical-grade row (isMedicalGradeRow) -> 50 whatever its cost or purchase_price', () => {
    expect(cyberwareRepairCost({ item_name: 'Cyberarm', item_data: '{"medical_grade":true,"cost":500}', purchase_price: 500 })).toBe(50);
  });

  it('a forged medical_grade flag on a non-eligible row is ignored (security S1)', () => {
    expect(cyberwareRepairCost({ item_name: 'Neural Link', item_data: '{"medical_grade":true}', purchase_price: 500 })).toBe(500);
  });

  it('own item_data cost first, then purchase_price', () => {
    expect(cyberwareRepairCost({ item_name: 'Cyberarm', item_data: '{"cost":500}', purchase_price: 100 })).toBe(500);
    expect(cyberwareRepairCost({ item_name: 'Cyberarm', item_data: '{}', purchase_price: 100 })).toBe(100);
    expect(cyberwareRepairCost({ item_name: 'Cyberarm', item_data: '{"cost":-5}', purchase_price: 100 })).toBe(100);
  });

  it('nothing valid -> null', () => {
    expect(cyberwareRepairCost({ item_name: 'Cyberarm', item_data: '{bad', purchase_price: null })).toBeNull();
    expect(cyberwareRepairCost({ item_name: 'Cyberarm', item_data: '{"cost":"500"}', purchase_price: NaN })).toBeNull();
  });
});

describe('medical-grade constants (#293)', () => {
  it('MEDICAL_GRADE_COST is 50 (Core p.925)', () => {
    expect(MEDICAL_GRADE_COST).toBe(50);
  });

  it('isMedicalGradeFoundation accepts only Cybereye, Cyberarm, Cyberleg (canonical)', () => {
    for (const n of ['Cybereye', 'cyberarm', ' Cyberleg ', 'ＣＹＢＥＲＥＹＥ']) expect(isMedicalGradeFoundation(n)).toBe(true);
    for (const n of ['Cyberaudio Suite', 'Neural Link', 'constructor', 42]) expect(isMedicalGradeFoundation(n)).toBe(false);
  });

  it('isMedicalGradeRow = own-key medical_grade === true AND an eligible foundation name (security S1)', () => {
    expect(isMedicalGradeRow('Cybereye', '{"medical_grade":true}')).toBe(true);
    expect(isMedicalGradeRow('Cyberleg', { medical_grade: true })).toBe(true);
    expect(isMedicalGradeRow('Cybereye', '{"medical_grade":"true"}')).toBe(false);
    expect(isMedicalGradeRow('Cybereye', '{}')).toBe(false);
    for (const n of ['Virtuality', 'MicroOptics', 'Linear Frame', 'Neural Link', 'Cyberaudio Suite']) {
      expect(isMedicalGradeRow(n, '{"medical_grade":true}')).toBe(false);
    }
    expect(isMedicalGradeRow('constructor', '{"medical_grade":true}')).toBe(false);
    expect(isMedicalGradeRow(42, '{"medical_grade":true}')).toBe(false);
  });

  it('canonicalCyberwareName is one function (utils/cyberware.ts, re-exported by rules/humanity.ts)', () => {
    expect(fromUtils).toBe(fromHumanity);
    expect(fromUtils('Ｃｙｂｅｒｅｙｅ ')).toBe('cybereye');
  });
});
