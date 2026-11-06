import { describe, it, expect } from 'vitest';
import fs from 'fs';
import { fileURLToPath } from 'url';
import {
  parseTreatmentOptions,
  woundState,
  stabilizationDv,
  injuryEffectActive,
  brawlingDamageDice,
  martialArtsDamageDice,
  hasCyberarm,
  hasEnhancedAntibodies,
  orderInitiative,
} from './rules.js';
import type { RngFn } from '../dice/index.js';

function seq(values: number[]): { rng: RngFn; calls: () => number } {
  let i = 0;
  return { rng: () => values[i++ % values.length], calls: () => i };
}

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

// ── 2b-16 Initiative ties ─────────────────────────────────────────────────────
describe('orderInitiative', () => {
  it('distinct values => descending, no rng call', () => {
    const { rng, calls } = seq([5]);
    expect(orderInitiative([{ id: 'a', initiative: 10 }, { id: 'b', initiative: 15 }, { id: 'c', initiative: 12 }], rng))
      .toEqual(['b', 'c', 'a']);
    expect(calls()).toBe(0);
  });

  it('two tied at 15 with rng 3 then 7 => the 7 first', () => {
    const { rng } = seq([3, 7]);
    expect(orderInitiative([{ id: 'a', initiative: 15 }, { id: 'b', initiative: 15 }], rng)).toEqual(['b', 'a']);
  });

  it('three-way tie needing a second round', () => {
    // Round 1: a 5, b 5, c 9 => c first; round 2 between a and b: a 2, b 8 => b, a.
    const { rng } = seq([5, 5, 9, 2, 8]);
    expect(orderInitiative(
      [{ id: 'a', initiative: 12 }, { id: 'b', initiative: 12 }, { id: 'c', initiative: 12 }, { id: 'd', initiative: 20 }],
      rng,
    )).toEqual(['d', 'c', 'b', 'a']);
  });

  it('rng always equal => terminates after 20 rounds in id order', () => {
    const { rng, calls } = seq([4]);
    expect(orderInitiative([{ id: 'z', initiative: 9 }, { id: 'm', initiative: 9 }], rng)).toEqual(['m', 'z']);
    expect(calls()).toBe(40);
  });

  it('reuses settled tie-breaks when every member of the tied group has one', () => {
    const tieBreaks = new Map<string, number[]>();
    const first = seq([3, 7]);
    expect(orderInitiative([{ id: 'a', initiative: 15 }, { id: 'b', initiative: 15 }], first.rng, tieBreaks)).toEqual(['b', 'a']);
    const second = seq([9, 1]);
    expect(orderInitiative(
      [{ id: 'a', initiative: 15 }, { id: 'b', initiative: 15 }, { id: 'c', initiative: 4 }],
      second.rng, tieBreaks,
    )).toEqual(['b', 'a', 'c']);
    expect(second.calls()).toBe(0);
  });

  it('re-rolls the whole group when a new member joins the tie', () => {
    const tieBreaks = new Map<string, number[]>([['a', [3]], ['b', [7]]]);
    const { rng, calls } = seq([9, 1, 5]);
    expect(orderInitiative(
      [{ id: 'a', initiative: 15 }, { id: 'b', initiative: 15 }, { id: 'c', initiative: 15 }],
      rng, tieBreaks,
    )).toEqual(['a', 'c', 'b']);
    expect(calls()).toBe(3);
    expect(tieBreaks.get('c')).toEqual([5]);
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

  it('every quick_fix/treatment cell of the base critical-injuries.json parses non-null', () => {
    const file = fileURLToPath(new URL('../data/cyberpunk-red/critical-injuries.json', import.meta.url));
    const rows = JSON.parse(fs.readFileSync(file, 'utf8')) as { quick_fix: string; treatment: string }[];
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
