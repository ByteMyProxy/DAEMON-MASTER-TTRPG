import { describe, it, expect } from 'vitest';
import {
  parseTreatmentOptions,
  woundState,
  stabilizationDv,
  injuryEffectActive,
  brawlingDamageDice,
  martialArtsDamageDice,
  hasCyberarm,
  hasEnhancedAntibodies,
  settleInitiativeTies,
  compareQueue,
  queueOrder,
  nextInQueue,
  initiativeRef,
} from './rules.js';
import type { QueueEntry } from './rules.js';
import { SYNTHETIC_CORE } from '../data/__fixtures__/syntheticCatalog.js';

// ── 2b-14 Brawling / Martial Arts damage (Core Rulebook BODY tables) ──────────
describe('brawlingDamageDice', () => {
  it.each([
    [4, '1d6'], [5, '2d6'], [6, '2d6'], [7, '3d6'], [10, '3d6'], [11, '4d6'],
  ])('BODY %i => %s', (body, dice) => {
    expect(brawlingDamageDice(body, false)).toBe(dice);
  });
  it('BODY 4 with a Cyberarm => 2d6', () => expect(brawlingDamageDice(4, true)).toBe('2d6'));
  it('BODY 2 with a Cyberarm => 2d6', () => expect(brawlingDamageDice(2, true)).toBe('2d6'));
  it('BODY 7 with a Cyberarm => 3d6', () => expect(brawlingDamageDice(7, true)).toBe('3d6'));
  it('non-finite BODY => 1d6', () => expect(brawlingDamageDice(NaN, false)).toBe('1d6'));
});

describe('martialArtsDamageDice', () => {
  it.each([
    [4, '1d6'], [5, '2d6'], [6, '2d6'], [7, '3d6'], [10, '3d6'], [11, '4d6'],
  ])('BODY %i => %s', (body, dice) => {
    expect(martialArtsDamageDice(body)).toBe(dice);
  });
  it('has no Cyberarm rule (BODY 4 stays 1d6)', () => {
    // The Martial Arts table has no Cyberarm column; the function takes no Cyberarm argument.
    expect(martialArtsDamageDice(4)).toBe('1d6');
  });
  it('non-finite BODY => 1d6', () => expect(martialArtsDamageDice(NaN)).toBe('1d6'));
});

describe('hasCyberarm', () => {
  it('true for the string "Cyberarm"', () => expect(hasCyberarm({ cyberware: ['Cyberarm'] })).toBe(true));
  it('true for { name: " cyberarm ", active: true }', () => {
    expect(hasCyberarm({ cyberware: [{ name: ' cyberarm ', active: true }] })).toBe(true);
  });
  it('false for active: false', () => {
    expect(hasCyberarm({ cyberware: [{ name: 'Cyberarm', active: false }] })).toBe(false);
  });
  it('false for "Cyberarm Option"', () => expect(hasCyberarm({ cyberware: ['Cyberarm Option'] })).toBe(false));
  it('false for non-array cyberware', () => {
    expect(hasCyberarm({ cyberware: 'Cyberarm' })).toBe(false);
    expect(hasCyberarm(null)).toBe(false);
  });
});

describe('hasEnhancedAntibodies', () => {
  it('true for an active entry, false for active: false', () => {
    expect(hasEnhancedAntibodies({ cyberware: ['Enhanced Antibodies'] })).toBe(true);
    expect(hasEnhancedAntibodies({ cyberware: [{ name: 'Enhanced Antibodies', active: false }] })).toBe(false);
  });
});

// ── #469 Initiative queue (owner ruling F-S06-001) ───────────────────────────
/** A stub reroll returning invented totals in sequence; records which ids were re-rolled. */
function rerolls(values: number[]): { reroll: (id: string) => number; ids: string[] } {
  const ids: string[] = [];
  let i = 0;
  return { reroll: (id) => { ids.push(id); return values[Math.min(i++, values.length - 1)]; }, ids };
}

const entry = (id: string, initiative: number, tie_breaks: number[] = [], sort = 0): QueueEntry =>
  ({ id, initiative, tie_breaks, sort });

function settleOrder(entries: QueueEntry[], reroll: (id: string) => number): { seqs: Map<string, number[]>; order: string[] } {
  const seqs = settleInitiativeTies(entries, reroll);
  const order = queueOrder(entries.map((e) => ({ ...e, tie_breaks: seqs.get(e.id) as number[] })));
  return { seqs, order };
}

describe('settleInitiativeTies / queueOrder', () => {
  it('distinct values => descending; reroll never called', () => {
    const { reroll, ids } = rerolls([5]);
    const { order } = settleOrder([entry('a', 10), entry('b', 15), entry('c', 12)], reroll);
    expect(order).toEqual(['b', 'c', 'a']);
    expect(ids).toHaveLength(0);
  });

  it('three-way tie re-rolls full Initiative until it breaks', () => {
    const { reroll, ids } = rerolls([14, 14, 17, 9, 11]);
    const { seqs, order } = settleOrder([entry('d', 20), entry('a', 12), entry('b', 12), entry('c', 12)], reroll);
    expect(seqs.get('a')).toEqual([14, 9]);
    expect(seqs.get('b')).toEqual([14, 11]);
    expect(seqs.get('c')).toEqual([17]);
    expect(seqs.get('d')).toEqual([]);
    expect(order).toEqual(['d', 'c', 'b', 'a']);
    expect(ids).toEqual(['a', 'b', 'c', 'a', 'b']);
  }, 5000);

  it('50 rounds of equal rolls, then a break (two and three tied)', () => {
    const two = rerolls([...Array(100).fill(15), 16, 15]);
    const r2 = settleOrder([entry('a', 9), entry('b', 9)], two.reroll);
    expect(two.ids).toHaveLength(102);
    expect(r2.seqs.get('a')).toHaveLength(51);
    expect(r2.seqs.get('a')?.at(-1)).toBe(16);
    expect(r2.order).toEqual(['a', 'b']);

    const three = rerolls([...Array(150).fill(15), 14, 16, 15]);
    const r3 = settleOrder([entry('a', 9), entry('b', 9), entry('c', 9)], three.reroll);
    expect(three.ids).toHaveLength(153);
    expect(r3.order).toEqual(['b', 'c', 'a']);
  }, 5000);

  it('1000 equal rolls, then two different, settles (the pure function has no cap)', () => {
    const { reroll, ids } = rerolls([...Array(2000).fill(12), 3, 8]);
    const { seqs, order } = settleOrder([entry('x', 7), entry('y', 7)], reroll);
    expect(ids).toHaveLength(2002);
    expect(seqs.get('x')).toHaveLength(1001);
    expect(order).toEqual(['y', 'x']);
  }, 5000);

  it('a newcomer reuses stored tie-breaks and never reorders settled rows', () => {
    const { reroll, ids } = rerolls([3, 6, 2]);
    const { seqs, order } = settleOrder([entry('a', 15, [3]), entry('b', 15, [7]), entry('c', 15)], reroll);
    expect(seqs.get('a')).toEqual([3, 6]);
    expect(seqs.get('c')).toEqual([3, 2]);
    expect(seqs.get('b')).toEqual([7]);
    expect(order).toEqual(['b', 'a', 'c']);
    expect(ids).toEqual(['c', 'a', 'c']);
  }, 5000);

  it('settled groups re-read with no reroll call', () => {
    const { reroll, ids } = rerolls([1]);
    const { order } = settleOrder([entry('a', 15, [3]), entry('b', 15, [7]), entry('c', 4)], reroll);
    expect(order).toEqual(['b', 'a', 'c']);
    expect(ids).toHaveLength(0);
  }, 5000);
});

describe('compareQueue', () => {
  it('equal over the common length (a prefix) falls back to sort, id', () => {
    expect(queueOrder([entry('b', 15, [5, 2], 1), entry('a', 15, [5], 2)])).toEqual(['b', 'a']);
    expect(queueOrder([entry('b', 15, [5, 2], 2), entry('a', 15, [5], 1)])).toEqual(['a', 'b']);
  });
  it('initiative first, then tie-breaks higher first', () => {
    expect(compareQueue(entry('a', 16), entry('b', 15, [20]))).toBeLessThan(0);
    expect(compareQueue(entry('a', 15, [4, 9]), entry('b', 15, [4, 2]))).toBeLessThan(0);
    expect(compareQueue(entry('a', 15, [4, 1]), entry('b', 15, [4, 2]))).toBeGreaterThan(0);
  });
  it('both empty falls back to sort, then id', () => {
    expect(queueOrder([entry('z', 15, [], 3), entry('y', 15, [], 1)])).toEqual(['y', 'z']);
    expect(queueOrder([entry('z', 15, [], 1), entry('y', 15, [], 1)])).toEqual(['y', 'z']);
  });
});

describe('nextInQueue', () => {
  const order = ['x', 'y', 'z'];
  it('skips ineligible ids and wraps', () => {
    expect(nextInQueue(order, new Set(['x', 'z']), 'x')).toEqual({ id: 'z', wrapped: false });
    expect(nextInQueue(order, new Set(['x', 'z']), 'z')).toEqual({ id: 'x', wrapped: true });
  });
  it('empty eligible => null', () => {
    expect(nextInQueue(order, new Set(), 'x')).toEqual({ id: null, wrapped: false });
    expect(nextInQueue(order, new Set(), null)).toEqual({ id: null, wrapped: false });
  });
  it('unknown or null active => first eligible, no wrap', () => {
    expect(nextInQueue(order, new Set(['y', 'z']), 'q')).toEqual({ id: 'y', wrapped: false });
    expect(nextInQueue(order, new Set(['y', 'z']), null)).toEqual({ id: 'y', wrapped: false });
  });
  it('a single eligible active row wraps to itself', () => {
    expect(nextInQueue(order, new Set(['y']), 'y')).toEqual({ id: 'y', wrapped: true });
  });
});

describe('initiativeRef', () => {
  it('own integer REF 1-20 only', () => {
    expect(initiativeRef({ REF: 7 })).toBe(7);
    expect(initiativeRef({ REF: 1 })).toBe(1);
    expect(initiativeRef({ REF: 20 })).toBe(20);
    for (const bad of [{ REF: 0 }, { REF: 21 }, { REF: '7' }, { REF: 7.5 }, Object.create({ REF: 7 }), null, undefined, [7], {}]) {
      expect(initiativeRef(bad)).toBeNull();
    }
  });
});

// ── Quick Fix / Treatment text ────────────────────────────────────────────────
describe('parseTreatmentOptions', () => {
  it('N/A => "N/A"', () => expect(parseTreatmentOptions('N/A')).toBe('N/A'));
  it('Surgery DV17', () => expect(parseTreatmentOptions('Surgery DV17')).toEqual([{ skill: 'Surgery', dv: 17 }]));
  it('Paramedic DV15', () => expect(parseTreatmentOptions('Paramedic DV15')).toEqual([{ skill: 'Paramedic', dv: 15 }]));
  it('First Aid or Paramedic DV13 => both 13', () => {
    expect(parseTreatmentOptions('First Aid or Paramedic DV13'))
      .toEqual([{ skill: 'First Aid', dv: 13 }, { skill: 'Paramedic', dv: 13 }]);
  });
  it('Paramedic DV15 or Surgery DV13', () => {
    expect(parseTreatmentOptions('Paramedic DV15 or Surgery DV13'))
      .toEqual([{ skill: 'Paramedic', dv: 15 }, { skill: 'Surgery', dv: 13 }]);
  });
  it('Paramedic or Surgery DV13 => both 13', () => {
    expect(parseTreatmentOptions('Paramedic or Surgery DV13'))
      .toEqual([{ skill: 'Paramedic', dv: 13 }, { skill: 'Surgery', dv: 13 }]);
  });
  it('Paramedic or Surgery DV15 => both 15', () => {
    expect(parseTreatmentOptions('Paramedic or Surgery DV15'))
      .toEqual([{ skill: 'Paramedic', dv: 15 }, { skill: 'Surgery', dv: 15 }]);
  });
  it('Quick Fix removes Injury Effect permanently => "permanent"', () => {
    expect(parseTreatmentOptions('Quick Fix removes Injury Effect permanently')).toBe('permanent');
  });

  it('every quick_fix/treatment cell of the synthetic critical-injuries rows parses non-null', () => {
    const rows = SYNTHETIC_CORE['critical-injuries'] as { quick_fix: string; treatment: string }[];
    expect(rows.length).toBe(22);
    for (const row of rows) {
      expect(parseTreatmentOptions(row.quick_fix), row.quick_fix).not.toBeNull();
      expect(parseTreatmentOptions(row.treatment), row.treatment).not.toBeNull();
    }
  });

  it.each([
    ['Cybertech DV13'], ['Paramedic'], ['DV13'], ['x'.repeat(501)],
  ])('%s => null', (text) => {
    expect(parseTreatmentOptions(text)).toBeNull();
  });

  it('non-string => null', () => {
    expect(parseTreatmentOptions(13)).toBeNull();
    expect(parseTreatmentOptions(undefined)).toBeNull();
  });

  it('DV outside 6-30 => null', () => {
    expect(parseTreatmentOptions('Surgery DV5')).toBeNull();
    expect(parseTreatmentOptions('Surgery DV31')).toBeNull();
  });

  it('1 MB of "or " parses in < 100 ms', () => {
    const big = 'or '.repeat(350_000);
    const t = performance.now();
    expect(parseTreatmentOptions(big)).toBeNull();
    expect(performance.now() - t).toBeLessThan(100);
  });
});

// ── Wound states (Lightly < full, Seriously < 1/2 rounded up, Mortally < 1) ──
describe('woundState / stabilizationDv', () => {
  it.each([
    [40, 'full'], [39, 'light'], [20, 'light'], [19, 'serious'], [1, 'serious'], [0, 'mortal'],
  ])('max 40, hp %i => %s', (hp, state) => {
    expect(woundState(hp, 40)).toBe(state);
  });
  it('max 35: 18 light, 17 serious', () => {
    expect(woundState(18, 35)).toBe('light');
    expect(woundState(17, 35)).toBe('serious');
  });
  it('stabilization DVs 10 / 13 / 15', () => {
    expect(stabilizationDv).toEqual({ light: 10, serious: 13, mortal: 15 });
  });
});

describe('injuryEffectActive', () => {
  it('false for treated and quick_fixed, true otherwise', () => {
    expect(injuryEffectActive({ treated: true })).toBe(false);
    expect(injuryEffectActive({ treated: false, quick_fixed: true })).toBe(false);
    expect(injuryEffectActive({ treated: false })).toBe(true);
  });
});
