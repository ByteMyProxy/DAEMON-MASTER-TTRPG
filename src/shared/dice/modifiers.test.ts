// #468 Phase 1: shared RollModifier model and validators. [EXAMPLE] data only.
import {
  cleanModifierLabel,
  combineTerms,
  formatModifiers,
  MODIFIER_ERRORS,
  ModifierError,
  resolveSituational,
  ROLL_MODIFIER_SOURCES,
  sanitizeGmModifiers,
  sumModifiers,
  validateRequestModifiers,
} from './modifiers.js';
import type { RollModifier } from './modifiers.js';
import { AIMED_SHOT_MODIFIER } from '../combat/rules.js';

const manual = (value: unknown, label: unknown = '[EXAMPLE] Cover') => ({ source: 'manual', label, value });

function throwsInvalid(input: unknown, opts?: { allowGm?: boolean }): void {
  let caught: unknown;
  try {
    validateRequestModifiers(input, opts);
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(ModifierError);
  expect((caught as ModifierError).code).toBe('INVALID');
  expect((caught as Error).message).toBe(MODIFIER_ERRORS.INVALID);
}

describe('roll modifiers (#468)', () => {
  it('strict validator accepts bounded manual and situational terms and refuses the rest with fixed text', () => {
    const terms = validateRequestModifiers([
      { source: 'manual', label: '[EXAMPLE] Cover', value: -2 },
      { source: 'situational', name: '[EXAMPLE] Dim light' },
    ]);
    expect(terms).toEqual([
      { source: 'manual', label: '[EXAMPLE] Cover', value: -2 },
      { source: 'situational', name: '[EXAMPLE] Dim light' },
    ]);
    expect(validateRequestModifiers(undefined)).toEqual([]);

    throwsInvalid([manual(11)]);
    throwsInvalid([manual(-2.5)]);
    throwsInvalid([manual('2')]);
    throwsInvalid([manual(NaN)]);
    throwsInvalid(Array.from({ length: 13 }, () => manual(0)));
    throwsInvalid([manual(-10), manual(-10), manual(-1)]);
    throwsInvalid([{ source: 'aimed', label: 'Aimed Shot', value: -8 }]);
    throwsInvalid([{ source: 'gm', label: 'x', value: -1 }]);
    // #470: server-derived sources are never accepted from a request
    throwsInvalid([{ source: 'wound' }]);
    throwsInvalid([{ source: 'wound', label: 'Seriously Wounded', value: -2 }]);
    throwsInvalid([{ source: 'quality', label: 'Excellent Quality', value: 1 }]);
    throwsInvalid([manual(-1, '​‍﻿')]);
    throwsInvalid([JSON.parse('{"source":"manual","label":"x","value":-1,"__proto__":{"polluted":1}}')]);
    throwsInvalid([{ source: 'manual', label: 'x', value: -1, extra: 1 }]);
    throwsInvalid({ source: 'manual', label: 'x', value: -1 });
    throwsInvalid('x');
    throwsInvalid([{ source: 'situational', name: '[EXAMPLE] Fog' }, { source: 'situational', name: '[example] FOG' }]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    // the error message never contains the input
    try {
      validateRequestModifiers([manual(99, 'SECRET-LABEL')]);
    } catch (err) {
      expect((err as Error).message).not.toContain('SECRET');
      expect((err as Error).message).not.toContain('99');
    }
  });

  it('allowGm (#471, /roll only) accepts a gm term under the manual rules; the default still refuses it', () => {
    const gm = (value: unknown, label: unknown = '[EXAMPLE] Smoke') => ({ source: 'gm', label, value });
    expect(validateRequestModifiers([gm(-2)], { allowGm: true })).toEqual([{ source: 'gm', label: '[EXAMPLE] Smoke', value: -2 }]);
    expect(validateRequestModifiers([gm(-2), manual(1)], { allowGm: true }))
      .toEqual([{ source: 'gm', label: '[EXAMPLE] Smoke', value: -2 }, { source: 'manual', label: '[EXAMPLE] Cover', value: 1 }]);
    throwsInvalid([gm(-2)]);
    throwsInvalid([gm(-2)], { allowGm: false });
    throwsInvalid([gm(11)], { allowGm: true });
    throwsInvalid([gm(-1, '   ')], { allowGm: true });
    throwsInvalid([{ source: 'gm', label: 'x', value: -1, stack_group: 'g' }], { allowGm: true });
    throwsInvalid([gm(-10), gm(-10), manual(-1)], { allowGm: true });
    throwsInvalid([{ source: 'aimed', label: 'Aimed Shot', value: -8 }], { allowGm: true });
    throwsInvalid([{ source: 'wound', label: 'Seriously Wounded', value: -2 }], { allowGm: true });
    // resolveSituational passes gm terms through unchanged
    expect(resolveSituational([{ source: 'gm', label: '[EXAMPLE] Smoke', value: -2 }], []))
      .toEqual([{ source: 'gm', label: '[EXAMPLE] Smoke', value: -2 }]);
  });

  it('lenient validator (GM output) drops bad terms and drops all terms when the sum is out of bounds', () => {
    expect(sanitizeGmModifiers([{ label: 'ok', value: -2 }, { label: 'x', value: 99 }, 'junk']))
      .toEqual([{ source: 'gm', label: 'ok', value: -2 }]);
    expect(sanitizeGmModifiers([{ label: 'a', value: -10 }, { label: 'b', value: -11 }]))
      .toEqual([{ source: 'gm', label: 'a', value: -10 }]);
    expect(sanitizeGmModifiers([{ label: 'a', value: -10 }, { label: 'b', value: -10 }, { label: 'c', value: -10 }])).toEqual([]);
    expect(sanitizeGmModifiers('x')).toEqual([]);
    // rebuilt from exactly {source, label, value}: no spread of the input
    const [t] = sanitizeGmModifiers([{ label: 'ok', value: 1, source: 'aimed', stack_group: 'g', extra: true }]);
    expect(t).toEqual({ source: 'gm', label: 'ok', value: 1 });
    expect(Object.keys(t)).toEqual(['source', 'label', 'value']);
  });

  it('situational terms take the catalog value, never the client value', () => {
    const rows = [{ name: '[EXAMPLE] Dim Light', value: -2 }];
    const terms = validateRequestModifiers([{ source: 'situational', name: '[example] dim light', value: 9, label: 'x' }]);
    expect(resolveSituational(terms, rows)).toEqual([{ source: 'situational', label: '[EXAMPLE] Dim Light', value: -2 }]);

    expect(() => resolveSituational([{ source: 'situational', name: '[EXAMPLE] Unknown' }], rows))
      .toThrow(MODIFIER_ERRORS.UNKNOWN_SITUATIONAL);
    try {
      resolveSituational([{ source: 'situational', name: '[EXAMPLE] Unknown' }], rows);
    } catch (err) {
      expect(err).toBeInstanceOf(ModifierError);
      expect((err as ModifierError).code).toBe('UNKNOWN_SITUATIONAL');
    }
    expect(() => resolveSituational(
      [{ source: 'situational', name: '[EXAMPLE] Dim Light' }, { source: 'situational', name: '[EXAMPLE] dim light' }], rows,
    )).toThrow(ModifierError);

    // S3: a long catalog name resolves to a 60-code-point label and does not throw
    const longName = 'X'.repeat(150);
    const [r] = resolveSituational([{ source: 'situational', name: longName }], [{ name: longName, value: -1 }]);
    expect(Array.from(r.label)).toHaveLength(60);
    expect(r.value).toBe(-1);

    // manual terms pass through in order
    expect(resolveSituational(
      [{ source: 'manual', label: '[EXAMPLE] Cover', value: -1 }, { source: 'situational', name: '[EXAMPLE] Dim Light' }], rows,
    )).toEqual([
      { source: 'manual', label: '[EXAMPLE] Cover', value: -1 },
      { source: 'situational', label: '[EXAMPLE] Dim Light', value: -2 },
    ]);
  });

  it('labels are cleaned with stripInvisible and capped; prototype keys are refused', () => {
    expect(cleanModifierLabel('  A​B  ')).toBe('AB');
    expect(Array.from(cleanModifierLabel('é'.repeat(100))!)).toHaveLength(60);
    expect(cleanModifierLabel('​')).toBeNull();
    expect(cleanModifierLabel(5)).toBeNull();
    expect(validateRequestModifiers([manual(-1, '  A​B  ')])).toEqual([{ source: 'manual', label: 'AB', value: -1 }]);
    throwsInvalid([JSON.parse('{"source":"situational","name":"x","constructor":1}')]);
  });

  it('combineTerms keeps the lowest value per stack_group; no groups -> unchanged', () => {
    const terms: RollModifier[] = [
      { source: 'manual', label: 'a', value: -2, stack_group: 'g' },
      { source: 'manual', label: 'b', value: -4, stack_group: 'g' },
      { source: 'manual', label: 'c', value: -1 },
    ];
    expect(combineTerms(terms)).toEqual([terms[1], terms[2]]);
    const plain: RollModifier[] = [{ source: 'manual', label: 'a', value: -2 }, { source: 'gm', label: 'b', value: 3 }];
    expect(combineTerms(plain)).toEqual(plain);
  });

  it('sum, format, sources and the Aimed Shot constant', () => {
    const terms: RollModifier[] = [
      { source: 'aimed', label: 'Aimed Shot', value: AIMED_SHOT_MODIFIER },
      { source: 'situational', label: '[EXAMPLE] Dim light', value: -2 },
      { source: 'manual', label: '[EXAMPLE] Help', value: 1 },
    ];
    expect(AIMED_SHOT_MODIFIER).toBe(-8);
    expect(sumModifiers(terms)).toBe(-9);
    expect(sumModifiers([])).toBe(0);
    expect(formatModifiers(terms)).toBe('Aimed Shot -8, [EXAMPLE] Dim light -2, [EXAMPLE] Help +1');
    expect([...ROLL_MODIFIER_SOURCES]).toEqual(['situational', 'manual', 'gm', 'aimed', 'program', 'wound', 'quality', 'luck', 'cyberware', 'gear', 'grapple', 'fear', 'injury', 'drug', 'role']);
  });
});
