// #468 Phase 5 (plan .omc/02_plans/resolved/issue-468.md): ModifierPicker form helpers. Invented [EXAMPLE] rows only.
import { describe, it, expect } from 'vitest';
import { buildRequestTerms, previewTerms, situationalOptions, MANUAL_DEFAULT_LABEL } from './modifierForm';

const ROWS = [
  { name: '[EXAMPLE] Fog', value: -2 },
  { name: '[EXAMPLE] Rain', value: -1 },
  { name: '[example] fog', value: -4 },
];

describe('modifier form helpers (#468)', () => {
  it('builds the request list from selected catalog conditions and one manual term', () => {
    expect(buildRequestTerms(['[EXAMPLE] Fog'], { label: '', value: '' })).toEqual({
      ok: true, terms: [{ source: 'situational', name: '[EXAMPLE] Fog' }],
    });
    expect(buildRequestTerms(['[EXAMPLE] Fog'], { label: ' [EXAMPLE] Cover ', value: '-3' })).toEqual({
      ok: true,
      terms: [{ source: 'situational', name: '[EXAMPLE] Fog' }, { source: 'manual', label: '[EXAMPLE] Cover', value: -3 }],
    });
    expect(buildRequestTerms([], { label: '', value: '+2' })).toEqual({
      ok: true, terms: [{ source: 'manual', label: MANUAL_DEFAULT_LABEL, value: 2 }],
    });
  });

  it('a bad manual value, a label without a value or too many terms is the fixed error text', () => {
    expect(buildRequestTerms([], { label: '[EXAMPLE] Cover', value: 'abc' })).toEqual({ ok: false, error: 'Invalid modifiers' });
    expect(buildRequestTerms([], { label: '[EXAMPLE] Cover', value: '' })).toEqual({ ok: false, error: 'Invalid modifiers' });
    expect(buildRequestTerms([], { label: '[EXAMPLE] Cover', value: '11' })).toEqual({ ok: false, error: 'Invalid modifiers' });
    expect(buildRequestTerms([], { label: '[EXAMPLE] Cover', value: '2.5' })).toEqual({ ok: false, error: 'Invalid modifiers' });
    const many = Array.from({ length: 13 }, (_, i) => `[EXAMPLE] C${i}`);
    expect(buildRequestTerms(many, { label: '', value: '' })).toEqual({ ok: false, error: 'Invalid modifiers' });
  });

  it('previewTerms resolves catalog values; an unknown name is the fixed error text', () => {
    expect(previewTerms([{ source: 'situational', name: '[example] rain' }, { source: 'manual', label: 'm', value: 1 }], ROWS)).toEqual({
      ok: true,
      terms: [{ source: 'situational', label: '[EXAMPLE] Rain', value: -1 }, { source: 'manual', label: 'm', value: 1 }],
    });
    expect(previewTerms([{ source: 'situational', name: '[EXAMPLE] Snow' }], ROWS)).toEqual({ ok: false, error: 'Unknown situational modifier' });
  });

  it('an empty situational category yields no picker rows (CatalogNotice shown)', () => {
    expect(situationalOptions([])).toEqual([]);
    expect(situationalOptions(ROWS)).toEqual([
      { name: '[EXAMPLE] Fog', label: '[EXAMPLE] Fog', value: -2 },
      { name: '[EXAMPLE] Rain', label: '[EXAMPLE] Rain', value: -1 },
    ]);
  });
});
