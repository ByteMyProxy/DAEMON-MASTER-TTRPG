// #631 (Core PDF p.396-408): the rules of a Beat Chart. Expected values come from the book; the texts are invented [EXAMPLE] data.
import { describe, it, expect } from 'vitest';
import { BEAT_CHART_ERRORS, BEAT_LIMITS, CLIMAX_KINDS, MAX_BEATS, RESOLUTION_KINDS, beatsFor, isSessionLength, validateBeatChart } from './beatChart.js';

type Raw = Record<string, unknown>;
const beat = (type: string, extra: Raw = {}): Raw => ({ type, subtype: '[EXAMPLE]', summary: '[EXAMPLE] Something happens.', completed: false, ...extra });
const H = () => beat('hook');
const D = () => beat('development');
const C = () => beat('cliffhanger');
const X = (kind: unknown = 'Final Battle') => beat('climax', { kind });
const R = (kind: unknown = 'Happy Ending') => beat('resolution', { kind });
const errorOf = (beats: unknown, options?: { stored?: true }) => {
  const result = validateBeatChart(beats, options);
  return 'error' in result ? result.error : null;
};

describe('how many beats a session has', () => {
  it.each([[1.5, 3], [2, 4], [2.5, 5], [4, 8], [6, 12], [12, 24]])('%s hours are %s beats', (hours, beats) => {
    expect(isSessionLength(hours)).toBe(true);
    expect(beatsFor(hours)).toBe(beats);
  });
  it.each([1, 0, -4, 1.25, 12.5, '4', NaN, Infinity, null, undefined])('%s is no session length', (hours) => {
    expect(isSessionLength(hours)).toBe(false);
  });
  it('the longest session fits', () => expect(MAX_BEATS).toBe(24));
});

describe('the kinds of the book', () => {
  it('three Climaxes and nine Resolutions, each accepted', () => {
    expect(CLIMAX_KINDS).toHaveLength(3);
    expect(RESOLUTION_KINDS).toHaveLength(9);
    for (const kind of CLIMAX_KINDS) expect(errorOf([H(), X(kind), R()])).toBeNull();
    for (const kind of RESOLUTION_KINDS) expect(errorOf([H(), X(), R(kind)])).toBeNull();
  });
});

describe('a chart that keeps the rules', () => {
  it.each([
    ['no middle beat', [H(), X(), R()]],
    ['a first Development', [H(), D(), C(), D(), X(), R()]],
    ['a first Cliffhanger', [H(), C(), D(), C(), X(), R()]],
    ['one middle beat', [H(), C(), X(), R()]],
  ])('%s', (_name, beats) => expect(errorOf(beats)).toBeNull());

  it('comes back clean: unknown keys and a kind where there is none are dropped', () => {
    const result = validateBeatChart([{ ...H(), extra: 1, kind: 'x' }, X(), R()]);
    expect(result).toEqual({ beats: [H(), X(), R()] });
  });
});

describe('a chart that breaks one', () => {
  const E = BEAT_CHART_ERRORS;
  it.each<[string, unknown, string]>([
    ['no list', { length: 3 }, E.COUNT],
    ['nothing at all', undefined, E.COUNT],
    ['two beats', [H(), R()], E.COUNT],
    ['25 beats', [H(), ...Array.from({ length: 22 }, (_, i) => (i % 2 ? C() : D())), X(), R()], E.COUNT],
    ['a beat that is no object', [H(), null, X(), R()], E.BEAT],
    ['an unknown type', [H(), beat('finale'), X(), R()], E.TYPE],
    ['a type with the name of an inherited property', [H(), beat('constructor'), X(), R()], E.TYPE],
    ['no label', [H(), beat('development', { subtype: '' }), X(), R()], E.SUBTYPE],
    ['a label that is too long', [H(), beat('development', { subtype: 'x'.repeat(BEAT_LIMITS.subtype + 1) }), X(), R()], E.SUBTYPE],
    ['a label of blanks', [H(), beat('development', { subtype: '   ' }), X(), R()], E.SUBTYPE],
    ['no summary', [H(), beat('development', { summary: 7 }), X(), R()], E.SUMMARY],
    ['a summary that is too long', [H(), beat('development', { summary: 'x'.repeat(BEAT_LIMITS.summary + 1) }), X(), R()], E.SUMMARY],
    ['no completed', [H(), beat('development', { completed: 'no' }), X(), R()], E.COMPLETED],
    ['no leading Hook', [D(), C(), X(), R()], E.HOOK_FIRST],
    ['a second Hook', [H(), D(), H(), X(), R()], E.ONE_HOOK],
    ['no Climax', [H(), D(), C(), R()], E.ONE_CLIMAX],
    ['a second Climax', [H(), X(), D(), X(), R()], E.ONE_CLIMAX],
    ['no Resolution', [H(), D(), C(), X()], E.ONE_RESOLUTION],
    ['a second Resolution', [H(), X(), R(), R()], E.ONE_RESOLUTION],
    ['a beat between Climax and Resolution', [H(), X(), D(), R()], E.ENDING],
    ['a beat after the Resolution', [H(), X(), R(), D()], E.ENDING],
    ['the Resolution ahead of the Climax', [H(), D(), R(), X()], E.ENDING],
    ['two Developments in a row', [H(), D(), D(), X(), R()], E.ALTERNATE],
    ['two Cliffhangers in a row', [H(), D(), C(), C(), X(), R()], E.ALTERNATE],
    ['a Climax without a kind', [H(), X(undefined), R()].map((b, i) => (i === 1 ? beat('climax') : b)), E.CLIMAX_KIND],
    ['a Climax of another kind', [H(), X('toString'), R()], E.CLIMAX_KIND],
    ['a Climax with the kind of a Resolution', [H(), X('Happy Ending'), R()], E.CLIMAX_KIND],
    ['a Resolution without a kind', [H(), X(), beat('resolution')], E.RESOLUTION_KIND],
    ['a Resolution of another kind', [H(), X(), R(['Happy Ending'])], E.RESOLUTION_KIND],
  ])('%s', (_name, beats, error) => expect(errorOf(beats)).toBe(error));

  it('an inherited key is no key', () => {
    expect(errorOf([Object.create(H()), X(), R()])).toBe(E.TYPE);
  });
});

describe('a chart that is already stored', () => {
  const stored = { stored: true } as const;
  it('may lack the kinds and have texts of any length', () => {
    const beats = [beat('hook', { summary: 'x'.repeat(BEAT_LIMITS.summary + 1) }), beat('climax', { subtype: '' }), beat('resolution')];
    expect(errorOf(beats, stored)).toBeNull();
    expect(errorOf(beats)).not.toBeNull();
  });
  it('has to keep the order, and no unknown kind', () => {
    expect(errorOf([H(), D(), D(), X(), R()], stored)).toBe(BEAT_CHART_ERRORS.ALTERNATE);
    expect(errorOf([H(), X('[EXAMPLE]'), R()], stored)).toBe(BEAT_CHART_ERRORS.CLIMAX_KIND);
  });
});
