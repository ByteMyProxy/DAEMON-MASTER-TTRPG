import { describe, it, expect } from 'vitest';
import {
  KNOWN_FIELD_NAMES, NUMERIC_FIELDS, applyFieldEdit, coerceFieldInput, correctionKey, costToAvailability,
  displayItemKey, dropItemKey, dropLogCount, fieldOptions, hasDropLogEntries, hasRoutingTarget, isCatalogCategory, recoveryRows,
} from './auditHelpers';

describe('hasRoutingTarget (#665)', () => {
  it('a services row has no destination, so the page offers no fix for it', () => {
    expect(hasRoutingTarget({ target: 'none' })).toBe(false);
    expect(hasRoutingTarget({ target: 'armor' })).toBe(true);
  });
});

describe('isCatalogCategory', () => {
  it('accepts all 11 catalog categories', () => {
    for (const c of ['weapons', 'armor', 'cyberware', 'gear', 'fashion', 'programs', 'vehicles',
      'skills', 'critical-injuries', 'ammunition', 'weapon-attachments']) {
      expect(isCatalogCategory(c)).toBe(true);
    }
  });

  it('rejects other strings', () => {
    expect(isCatalogCategory('critical_injuries')).toBe(false);
    expect(isCatalogCategory('__proto__')).toBe(false);
  });
});

describe('correction keys', () => {
  it('correctionKey joins category and item key', () => {
    expect(correctionKey('weapons', 'Medium Pistol')).toBe('weapons:Medium Pistol');
    expect(correctionKey('critical-injuries', 'body:Foreign Object')).toBe('critical-injuries:body:Foreign Object');
  });

  it('dropItemKey keeps the name for non-injury categories', () => {
    expect(dropItemKey('gear', { name: 'Agent', original_item: { name: 'Other' } })).toBe('gear:Agent');
  });

  it('dropItemKey keys injuries by location from original_item', () => {
    const body = dropItemKey('critical-injuries', { name: 'Foreign Object', original_item: { name: 'Foreign Object', location: 'body' } });
    const head = dropItemKey('critical-injuries', { name: 'Foreign Object', original_item: { name: 'Foreign Object', location: 'head' } });
    expect(body).toBe('critical-injuries:body:Foreign Object');
    expect(head).toBe('critical-injuries:head:Foreign Object');
    expect(body).not.toBe(head);
  });

  it('dropItemKey keeps an already location-qualified injury name', () => {
    expect(dropItemKey('critical-injuries', { name: 'head:Foreign Object' })).toBe('critical-injuries:head:Foreign Object');
  });

  it('dropItemKey falls back to the name when original_item has no usable key', () => {
    expect(dropItemKey('critical-injuries', { name: 'Foreign Object' })).toBe('critical-injuries:Foreign Object');
    expect(dropItemKey('critical-injuries', { name: 'Foreign Object', original_item: { name: 'Foreign Object', location: { toString: 1 } } }))
      .toBe('critical-injuries:Foreign Object');
  });

  it('a stored body:Foreign Object correction matches only the body drop item', () => {
    const handled = new Set([correctionKey('critical-injuries', 'body:Foreign Object')]);
    expect(handled.has(dropItemKey('critical-injuries', { name: 'Foreign Object', original_item: { name: 'Foreign Object', location: 'body' } }))).toBe(true);
    expect(handled.has(dropItemKey('critical-injuries', { name: 'Foreign Object', original_item: { name: 'Foreign Object', location: 'head' } }))).toBe(false);
  });

  it('displayItemKey shows the injury location after the name', () => {
    expect(displayItemKey('critical-injuries', 'head:Foreign Object')).toBe('Foreign Object (head)');
    expect(displayItemKey('critical-injuries', 'Foreign Object')).toBe('Foreign Object');
    expect(displayItemKey('weapons', 'body:Thing')).toBe('body:Thing');
  });
});

describe('applyFieldEdit', () => {
  it('re-derives availability from cost when the item has availability', () => {
    const next = applyFieldEdit({ name: 'Medium Pistol', cost: 100, availability: 'premium' }, 'cost', 50);
    expect(next).toEqual({ name: 'Medium Pistol', cost: 50, availability: 'costly' });
  });

  it('does not add availability to an item without one', () => {
    const next = applyFieldEdit({ name: 'Scope', cost: 100, slot_cost: 1 }, 'cost', 500);
    expect(next).toEqual({ name: 'Scope', cost: 500, slot_cost: 1 });
    expect(Object.hasOwn(next, 'availability')).toBe(false);
  });

  it('leaves availability alone for non-numeric cost or other fields', () => {
    expect(applyFieldEdit({ cost: 10, availability: 'cheap' }, 'cost', 'abc')).toEqual({ cost: 'abc', availability: 'cheap' });
    expect(applyFieldEdit({ cost: 10, availability: 'cheap' }, 'cost', Number.NaN).availability).toBe('cheap');
    expect(applyFieldEdit({ cost: 10, availability: 'cheap' }, 'name', 'X')).toEqual({ cost: 10, availability: 'cheap', name: 'X' });
  });

  it('does not mutate the input', () => {
    const item = { cost: 10, availability: 'cheap' };
    applyFieldEdit(item, 'cost', 2000);
    expect(item).toEqual({ cost: 10, availability: 'cheap' });
  });

  it('stores a __proto__ key as an own field without touching the prototype', () => {
    const next = applyFieldEdit({ name: 'X' }, '__proto__', 'y');
    expect(Object.getPrototypeOf(next)).toBe(Object.prototype);
    expect(Object.hasOwn(next, '__proto__')).toBe(true);
  });

  it('costToAvailability tiers', () => {
    expect([10, 20, 50, 100, 500, 1000, 5000, 5001].map(costToAvailability)).toEqual([
      'cheap', 'everyday', 'costly', 'premium', 'expensive', 'very_expensive', 'luxury', 'super_luxury',
    ]);
  });
});

describe('numeric and known fields', () => {
  it('treats roll and death_save_penalty as numeric', () => {
    expect(NUMERIC_FIELDS.has('roll')).toBe(true);
    expect(NUMERIC_FIELDS.has('death_save_penalty')).toBe(true);
    expect(NUMERIC_FIELDS.has('slot_cost')).toBe(true);
    expect(coerceFieldInput('roll', '7', '')).toBe(7);
    expect(coerceFieldInput('death_save_penalty', '1', 0)).toBe(1);
  });

  it('#476 R-A9: the vehicle table numbers are numeric and suggested', () => {
    for (const f of ['sdp', 'combat_move', 'narrative_mph', 'narrative_kph']) {
      expect(NUMERIC_FIELDS.has(f)).toBe(true);
      expect(KNOWN_FIELD_NAMES).toContain(f);
    }
    expect(coerceFieldInput('sdp', '40', undefined)).toBe(40);
    expect(coerceFieldInput('narrative_kph', '129', undefined)).toBe(129);
  });

  it('keeps text fields as strings', () => {
    expect(coerceFieldInput('quick_fix', '13', 'Paramedic DV13')).toBe('13');
    expect(coerceFieldInput('roll', '', 7)).toBe('');
    expect(coerceFieldInput('roll', 'x', 7)).toBe('x');
  });

  it('coerces a field that already holds a number', () => {
    expect(coerceFieldInput('custom', '3', 2)).toBe(3);
  });

  it('suggests the new field names', () => {
    for (const f of ['stat', 'quick_fix', 'treatment', 'roll', 'death_save_penalty', 'location', 'cost_unit']) {
      expect(KNOWN_FIELD_NAMES).toContain(f);
    }
  });
});

describe('fieldOptions', () => {
  it('category suggestions include all 11 catalog categories and skill categories', () => {
    const opts = fieldOptions('category');
    for (const c of ['weapons', 'skills', 'critical-injuries', 'ammunition', 'weapon-attachments', 'awareness', 'ranged_weapon']) {
      expect(opts).toContain(c);
    }
  });

  it('offers body/head for location and the 10 stats for stat', () => {
    expect(fieldOptions('location')).toEqual(['body', 'head']);
    expect(fieldOptions('stat')).toEqual(['INT', 'REF', 'DEX', 'TECH', 'COOL', 'WILL', 'LUCK', 'MOVE', 'BODY', 'EMP']);
    expect(fieldOptions('cost_unit')).toEqual(['per_10_units', 'per_unit']);
  });

  it('returns undefined for prototype-named and unknown keys', () => {
    expect(fieldOptions('constructor')).toBeUndefined();
    expect(fieldOptions('__proto__')).toBeUndefined();
    expect(fieldOptions('toString')).toBeUndefined();
    expect(fieldOptions('effect')).toBeUndefined();
  });
});

describe('drop log counts', () => {
  it('counts routing, dedup, truncated and incomplete', () => {
    expect(dropLogCount({
      dropped_routing_items: [{}, {}], dropped_dedup_items: [{}], truncated_count: 3, incomplete_reason: 'short',
    })).toBe(7);
  });

  it('does not count derived fields or validation drops', () => {
    expect(dropLogCount({ derived_fields: ['cost_unit'], dropped_count: 4 })).toBe(0);
  });

  it('is 0 for missing metadata and ignores malformed values', () => {
    expect(dropLogCount(undefined)).toBe(0);
    expect(dropLogCount({ truncated_count: Number.NaN, dropped_routing_items: 'x' as unknown as unknown[] })).toBe(0);
  });

  it('hasDropLogEntries shows a category with only notes', () => {
    expect(hasDropLogEntries({ derived_fields: ['cost_unit'] })).toBe(true);
    expect(hasDropLogEntries({ dropped_count: 2 })).toBe(true);
    expect(hasDropLogEntries({ incomplete_reason: '9 of 22 critical injury rows extracted' })).toBe(true);
    expect(hasDropLogEntries({})).toBe(false);
    expect(hasDropLogEntries(undefined)).toBe(false);
  });
});

describe('recoveryRows (#273 P6 Recovery tab)', () => {
  const full = {
    id: 'x', recovery: 'partial', recovery_version: 1, current: true, compose: 'ok', partial_reasons: ['queue_timeout', 'pages'],
    counts: { table_high: 3 }, hidden_counts: { covered: 2, tiny: 0 }, regions: { table_high: 3, lines_low: 1 },
    page_box_mismatch_pages: 1, suppressed_content_words: 0, last_upload: 'rejected_selftest',
    self_test: { result: 'degraded', reason: 'page_box_mismatch', attempt: 2 },
  };

  it('a legacy book shows the status only: recovery not run', () => {
    expect(recoveryRows({ id: 'x', recovery: 'not_run', regions: {}, self_test: null })).toEqual([{ label: 'Recovery', value: 'not run' }]);
    expect(recoveryRows(null)).toEqual([{ label: 'Recovery', value: 'not run' }]);
  });

  it('emits fixed labels, allowlisted words and counts for a recovered book', () => {
    expect(recoveryRows(full)).toEqual([
      { label: 'Recovery', value: 'partial' },
      { label: 'Recovery version', value: '1' },
      { label: 'Up to date', value: 'yes' },
      { label: 'Compose', value: 'ok' },
      { label: 'Partial reasons', value: 'queue timeout, pages' },
      { label: 'Self-test', value: 'degraded (page box mismatch), attempt 2' },
      { label: 'Last upload', value: 'rejected selftest' },
      { label: 'Page box mismatch pages', value: '1' },
      { label: 'Suppressed content words', value: '0' },
      { label: 'Regions: lines low', value: '1' },
      { label: 'Regions: table high', value: '3' },
      { label: 'Hidden lines: covered', value: '2' },
      { label: 'Hidden lines: tiny', value: '0' },
    ]);
  });

  it('#332: shows the LLM-assisted count and the queue word (budget and cli_unavailable pass, markup becomes unknown)', () => {
    const rows = recoveryRows({ ...full, llm_assisted: 1, llm_queue: 'idle' });
    expect(rows).toContainEqual({ label: 'LLM-assisted regions', value: '1' });
    expect(rows).toContainEqual({ label: 'LLM queue', value: 'idle' });
    expect(recoveryRows({ ...full, llm_queue: 'budget' })).toContainEqual({ label: 'LLM queue', value: 'budget' });
    expect(recoveryRows({ ...full, llm_queue: 'cli_unavailable' })).toContainEqual({ label: 'LLM queue', value: 'cli unavailable' });
    expect(recoveryRows({ ...full, llm_queue: '<b>' })).toContainEqual({ label: 'LLM queue', value: 'unknown' });
    expect(recoveryRows({ ...full, llm_assisted: -1 }).find((r) => r.label === 'LLM-assisted regions')).toBeUndefined();
  });

  it('#335: shows one OCR row with fixed phrases and counts only; a missing or invalid count drops the row', () => {
    const ocr = { art: 4, map_like: 2, candidate: 7, recovered: 3, rejected: 1, failed: 0, capped: 0, waiting: 2 };
    expect(recoveryRows({ ...full, ocr })).toContainEqual({ label: 'OCR', value: 'recovered 3, skipped art 4, map-like 2, rejected 1, waiting for re-index 2' });
    expect(recoveryRows({ ...full, ocr: { ...ocr, waiting: -1 } }).find((r) => r.label === 'OCR')).toBeUndefined();
    expect(recoveryRows({ ...full, ocr: { ...ocr, art: '<b>' as unknown as number } }).find((r) => r.label === 'OCR')).toBeUndefined();
    expect(recoveryRows({ ...full, ocr: null }).find((r) => r.label === 'OCR')).toBeUndefined();
    expect(recoveryRows({ ...full }).find((r) => r.label === 'OCR')).toBeUndefined();
  });

  it('never renders a non-word string or a negative or non-integer count', () => {
    const rows = recoveryRows({
      ...full, recovery: '<script>', compose: 'Exception: ENOENT /app/data', partial_reasons: ['ok', 'a b'],
      regions: { 'bad key': 5, table_high: -1, stat_block: 1.5, lines_low: 2 }, hidden_counts: {},
      self_test: { result: 'passed', reason: null, attempt: 1 }, last_upload: null, page_box_mismatch_pages: -3,
    });
    const text = JSON.stringify(rows);
    for (const bad of ['<script>', 'ENOENT', 'a b', 'bad key', '-1', '1.5', '-3']) expect(text).not.toContain(bad);
    expect(rows).toContainEqual({ label: 'Recovery', value: 'unknown' });
    expect(rows).toContainEqual({ label: 'Partial reasons', value: 'ok, unknown' });
    expect(rows).toContainEqual({ label: 'Self-test', value: 'passed, attempt 1' });
    expect(rows).toContainEqual({ label: 'Regions: lines low', value: '2' });
    expect(rows.find((r) => r.label === 'Last upload')).toBeUndefined();
  });

  it('shows self-test not run when no check is recorded', () => {
    expect(recoveryRows({ ...full, self_test: null })).toContainEqual({ label: 'Self-test', value: 'not run' });
  });
  it('#333: a book with no kept PDF shows "Source PDF: not kept" right after the Recovery row and no Conversion row', () => {
    expect(recoveryRows({ id: 'x', recovery: 'not_run', regions: {}, self_test: null, source_pdf_kept: false })).toEqual([
      { label: 'Recovery', value: 'not run' },
      { label: 'Source PDF', value: 'not kept (no re-conversion needed from you)' },
    ]);
    const rows = recoveryRows({ ...full, source_pdf_kept: false, conversion_current: false, conversion_runs_here: true });
    expect(rows.slice(0, 2)).toEqual([
      { label: 'Recovery', value: 'partial' },
      { label: 'Source PDF', value: 'not kept (no re-conversion needed from you)' },
    ]);
    expect(rows.find((r) => r.label === 'Conversion')).toBeUndefined();
  });

  it('#333: a kept PDF shows "kept" and, when the conversion is stale, one fixed Conversion phrase', () => {
    const kept = { ...full, source_pdf_kept: true };
    expect(recoveryRows({ ...kept, conversion_current: true, conversion_runs_here: true }).filter((r) => r.label === 'Source PDF' || r.label === 'Conversion'))
      .toEqual([{ label: 'Source PDF', value: 'kept' }]);
    expect(recoveryRows({ ...kept, conversion_current: false, conversion_retry_stopped: false, conversion_runs_here: true }))
      .toContainEqual({ label: 'Conversion', value: 'update pending (next restart)' });
    expect(recoveryRows({ ...kept, conversion_current: false, conversion_retry_stopped: true, conversion_runs_here: false }))
      .toContainEqual({ label: 'Conversion', value: 'not updated (stopped after 3 attempts)' });
    expect(recoveryRows({ ...kept, conversion_current: false, conversion_retry_stopped: false, conversion_runs_here: false }))
      .toContainEqual({ label: 'Conversion', value: 'not updated (needs the Docling converter)' });
  });

  it('#333: no Source PDF or Conversion row when the fields are absent or not booleans', () => {
    const labels = (r: Parameters<typeof recoveryRows>[0]) => recoveryRows(r).map((x) => x.label);
    expect(labels(full)).not.toContain('Source PDF');
    const bogus = { ...full, source_pdf_kept: 'yes', conversion_current: 'no' } as unknown as Parameters<typeof recoveryRows>[0];
    expect(labels(bogus)).not.toContain('Source PDF');
    expect(labels(bogus)).not.toContain('Conversion');
    expect(labels({ ...full, source_pdf_kept: true, conversion_current: 'false' } as unknown as Parameters<typeof recoveryRows>[0])).not.toContain('Conversion');
  });
});
