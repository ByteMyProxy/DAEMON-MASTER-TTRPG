// Issue #293 (plan: .omc/02_plans/issue-293.md, Phase 1). Pure helpers in src/shared/data/cyberwareCondition.ts and the
// Price Category mapping in src/shared/data/priceCategory.ts (Core "Buying and Selling", printed p.385). Item Repair: itemRepair.test.ts.
import { describe, it, expect } from 'vitest';
import {
  MEDICAL_GRADE_COST,
  activeInjuryFoundations,
  isMedicalGradeFoundation,
  isMedicalGradeRow,
  readCyberwareCondition,
} from './cyberwareCondition.js';
import { priceCategoryForCost } from './priceCategory.js';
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

describe('priceCategoryForCost (#293, priceCategory.ts)', () => {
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
