import { describe, it, expect } from 'vitest';
import {
  addRecovery, CLEAN_HOURS, copyRecovery, readRecovery, recoveringFrom, recoveryAfterHours, recoveryView, RECOVERY_LIMITS, THERAPY_ERRORS, therapyForGM, therapyOrderProblem, therapyRow,
} from './therapy.js';
import { SYN_MEDICAL } from '../data/__fixtures__/syntheticCatalog.js';

describe('therapy order (#556, Core PDF p.150, p.230)', () => {
  it('nobody treats themselves, and a Medtech needs the Skill', () => {
    expect(therapyOrderProblem({ kind: 'standard', by: 'clinic' })).toBeNull();
    expect(therapyOrderProblem({ kind: 'standard', by: 'self', tech: 8, skill_level: 6 })).toBe(THERAPY_ERRORS.SELF);
    expect(therapyOrderProblem({ kind: 'standard', by: 'medtech', tech: 8, skill_level: 6 })).toBeNull();
    for (const bad of [{}, { tech: 8 }, { tech: 8, skill_level: 0 }, { tech: 0, skill_level: 6 }, { tech: 21, skill_level: 6 }, { tech: 8, skill_level: 11 }]) {
      expect(therapyOrderProblem({ kind: 'standard', by: 'medtech', ...bad })).toBe(THERAPY_ERRORS.MEDTECH);
    }
    expect(therapyOrderProblem({ kind: 'addiction', by: 'clinic' })).toBe(THERAPY_ERRORS.ADDICTION);
  });
  it('finds a row by its kind, not the bodysculpting of the same name', () => {
    expect(therapyRow(SYN_MEDICAL, 'standard')).toMatchObject({ kind: 'therapy', dv: 12 });
    expect(therapyRow([], 'standard')).toBeUndefined();
  });
});

describe('a year clean (#556)', () => {
  it('counts down by the hour and ends', () => {
    const list = addRecovery([{ name: 'Smash', hours_left: 170 }], 'Glitter');
    expect(list).toEqual([{ name: 'Glitter', hours_left: CLEAN_HOURS }, { name: 'Smash', hours_left: 170 }]);
    expect(recoveryAfterHours(list, 168)).toEqual([{ name: 'Glitter', hours_left: CLEAN_HOURS - 168 }, { name: 'Smash', hours_left: 2 }]);
    expect(recoveryAfterHours([{ name: 'Smash', hours_left: 24 }], 24)).toEqual([]);
    expect(recoveryView(list)).toEqual([{ name: 'Glitter', days_left: 365 }, { name: 'Smash', days_left: 8 }]);
    expect(recoveryView([])).toBeUndefined();
  });
  it('the same drug starts over; a full list drops what is nearly over', () => {
    expect(addRecovery([{ name: 'glitter ', hours_left: 5 }], 'Glitter')).toEqual([{ name: 'Glitter', hours_left: CLEAN_HOURS }]);
    const full = Array.from({ length: RECOVERY_LIMITS.entries }, (_, i) => ({ name: `drug ${i}`, hours_left: i + 1 }));
    const next = addRecovery(full, 'Glitter');
    expect(next).toHaveLength(RECOVERY_LIMITS.entries);
    expect(next.some((r) => r.name === 'drug 0')).toBe(false);
    expect([recoveringFrom(next, 'GLITTER'), recoveringFrom(next, 'drug 0')]).toEqual([true, false]);
  });
  it('a malformed list is read as what is usable', () => {
    expect(readRecovery('x')).toEqual([]);
    expect(readRecovery([null, { name: 'A' }, { name: '', hours_left: 5 }, { name: 'B', hours_left: 0 }, { name: 'C', hours_left: CLEAN_HOURS + 1 }, { name: 'D\u200b', hours_left: 5, extra: 1 }, { name: 'd', hours_left: 9 }]))
      .toEqual([{ name: 'D', hours_left: 5 }]);
  });
  it('copyRecovery: an older snapshot without the list leaves the stored one, an exact copy clears it', () => {
    const stored = () => ({ addiction_recovery: [{ name: 'A', hours_left: 5 }] });
    const a = stored(); copyRecovery({}, a, false); expect(a).toEqual(stored());
    const b = stored(); copyRecovery({}, b, true); expect(b).toEqual({});
    const c = stored(); copyRecovery({ addiction_recovery: 'x' }, c, false); expect(c).toEqual({});
  });
});

describe('what the GM hears (#556)', () => {
  const done = { kind: 'standard', by: 'medtech', success: false, at: '2026-12-26T10:00:00.000Z' };
  it('once: only when it was after their last message', () => {
    expect(therapyForGM(done, '2026-12-26T09:00:00.000Z')).toEqual({ therapy: 'Standard Humanity Loss', by: 'another Medtech', success: false, days: 7 });
    expect(therapyForGM(done, '2026-12-26T10:00:01.000Z')).toBeUndefined();
    expect(therapyForGM(done, undefined)).toBeDefined();
    for (const bad of [undefined, { ...done, kind: 'x' }, { ...done, at: 'soon' }, { ...done, success: 1 }]) expect(therapyForGM(bad, '2026-12-26T09:00:00.000Z')).toBeUndefined();
  });
});
