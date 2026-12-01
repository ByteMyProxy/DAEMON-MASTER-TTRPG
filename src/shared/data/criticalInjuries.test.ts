// #259 Phase 1. Expected values come from the Core Rulebook PDF (2d6 Critical Injury tables, rolls 2-12), not from code.
import { describe, it, expect } from 'vitest';
import { normalizeCriticalInjuries } from './criticalInjuries.js';

// Shape of a body roll 7 row. The effect text is invented; the Quick Fix / Treatment cells keep the formats the
// parser reads (`rules.ts` parseTreatmentOptions), not book text.
const FOREIGN_OBJECT = {
  name: 'Foreign Object',
  location: 'body',
  roll: 7,
  effect: '[EXAMPLE] Moving far on foot re-applies this injury\'s bonus damage.',
  quick_fix: 'First Aid or Paramedic DV13',
  treatment: 'Quick Fix removes Injury Effect permanently',
  death_save_penalty: 0,
};

describe('normalizeCriticalInjuries (PDF 2d6 shape)', () => {
  it('keeps rolls 2 and 12', () => {
    const out = normalizeCriticalInjuries([{ ...FOREIGN_OBJECT, roll: 2 }, { ...FOREIGN_OBJECT, roll: 12 }]);
    expect(out.map(r => r.roll)).toEqual([2, 12]);
  });

  it('drops roll 1, roll 13 and non-integer rolls', () => {
    const out = normalizeCriticalInjuries([
      { ...FOREIGN_OBJECT, roll: 1 },
      { ...FOREIGN_OBJECT, roll: 13 },
      { ...FOREIGN_OBJECT, roll: 7.5 },
      { ...FOREIGN_OBJECT, roll: '7' },
    ]);
    expect(out).toEqual([]);
  });

  it('returns [] for the legacy {body,head} roll-keyed table', () => {
    // Legacy d6 rolls 1-6 have no mapping onto the 2d6 table.
    const legacy = {
      body: { '1': { name: 'Broken Ribs', effect: 'x', death_save_penalty: 0, treatment_dv: 13 } },
      head: { '1': { name: 'Damaged Eye', effect: 'y', death_save_penalty: 0, treatment_dv: 13 } },
    };
    expect(normalizeCriticalInjuries(legacy)).toEqual([]);
  });

  it('copies name, location, roll, effect, quick_fix, treatment, death_save_penalty and source; no treatment_dv', () => {
    const [rec] = normalizeCriticalInjuries([{ ...FOREIGN_OBJECT, source: 'black-chrome', treatment_dv: 13, extra: 'x' }]);
    expect(rec).toEqual({ ...FOREIGN_OBJECT, source: 'black-chrome' });
    expect(rec).not.toHaveProperty('treatment_dv');
    expect(rec).not.toHaveProperty('extra');
  });

  it('keeps the "N/A" quick fix of Dismembered Arm (body roll 2, treatment "Surgery DV17")', () => {
    const [rec] = normalizeCriticalInjuries([{
      name: 'Dismembered Arm', location: 'body', roll: 2, effect: 'e', quick_fix: 'N/A', treatment: 'Surgery DV17', death_save_penalty: 1,
    }]);
    expect(rec.quick_fix).toBe('N/A');
    expect(rec.treatment).toBe('Surgery DV17');
  });
});
