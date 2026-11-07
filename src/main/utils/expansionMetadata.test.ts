// #281: extraction_metadata[cat].count must equal the written array length. Expected values are
// hand-written from the approved plan/milestone, never copied from running the code.
import { describe, it, expect } from 'vitest';
import { reconcileExpansionMetadata, redactCategoryErrors } from './expansionMetadata.js';

const WEAPON = { name: 'Pistol' };
const REASON = 'recorded count did not match items; re-extract';

function file(meta: Record<string, unknown>, arrays: Record<string, unknown> = {}): Record<string, unknown> {
  return { sourcebook: 'x', version: '1.0', extraction_metadata: meta, ...arrays };
}
const metaOf = (f: Record<string, unknown>) => f.extraction_metadata as Record<string, any>;

describe('reconcileExpansionMetadata', () => {
  it('leaves a consistent file untouched and reports no corrections', () => {
    const weapons = { status: 'success', count: 2 };
    const f = file({ weapons, extracted_at: 't' }, { weapons: [WEAPON, WEAPON] });
    const out = reconcileExpansionMetadata(f);
    expect(out).toEqual([]);
    expect(metaOf(f).weapons).toBe(weapons); // same object: nothing was copied
    expect(metaOf(f).weapons).toEqual({ status: 'success', count: 2 });
  });

  it('count 16 with an empty array: count 0, count_corrected_from 16, status suspicious', () => {
    const f = file({ weapons: { status: 'success', count: 16 } }, { weapons: [] });
    const out = reconcileExpansionMetadata(f);
    expect(out).toEqual([{ category: 'weapons', recorded: 16, actual: 0 }]);
    expect(metaOf(f).weapons).toEqual({
      status: 'suspicious', count: 0, count_corrected_from: 16, suspicious_reason: REASON,
    });
  });

  it('count 16 with the array key missing is treated as length 0 (the #281 file shape)', () => {
    const f = file({ weapons: { status: 'success', count: 16 } });
    reconcileExpansionMetadata(f);
    expect(metaOf(f).weapons).toEqual({
      status: 'suspicious', count: 0, count_corrected_from: 16, suspicious_reason: REASON,
    });
  });

  it('a failed or suspicious status is never changed by the downgrade rule', () => {
    const f = file({
      cyberware: { status: 'failed', count: 4, error: 'boom' },
      fashion: { status: 'suspicious', count: 90, suspicious_reason: 'orig' },
    }, { cyberware: [], fashion: [] });
    reconcileExpansionMetadata(f);
    expect(metaOf(f).cyberware).toEqual({ status: 'failed', count: 0, count_corrected_from: 4, error: 'boom' });
    expect(metaOf(f).fashion).toEqual({ status: 'suspicious', count: 0, count_corrected_from: 90, suspicious_reason: 'orig' });
  });

  it('count 5 with 3 items: count 3, count_corrected_from 5, status unchanged (partial loss is not downgraded)', () => {
    const f = file({ weapons: { status: 'success', count: 5 } }, { weapons: [WEAPON, WEAPON, WEAPON] });
    const out = reconcileExpansionMetadata(f);
    expect(out).toEqual([{ category: 'weapons', recorded: 5, actual: 3 }]);
    expect(metaOf(f).weapons).toEqual({ status: 'success', count: 3, count_corrected_from: 5 });
  });

  it('count 0 with 2 items: count 2, count_corrected_from 0', () => {
    const f = file({ gear: { status: 'success', count: 0 } }, { gear: [WEAPON, WEAPON] });
    reconcileExpansionMetadata(f);
    expect(metaOf(f).gear).toEqual({ status: 'success', count: 2, count_corrected_from: 0 });
  });

  it('a missing, string or NaN count is set to the length without count_corrected_from; missing status stays missing', () => {
    const f = file({
      weapons: { status: 'success' },
      gear: { status: 'success', count: '3' },
      armor: { count: Number.NaN },
    }, { weapons: [WEAPON], gear: [WEAPON, WEAPON, WEAPON], armor: [] });
    const out = reconcileExpansionMetadata(f);
    expect(out).toEqual([]); // nothing numeric to report
    expect(metaOf(f).weapons).toEqual({ status: 'success', count: 1 });
    expect(metaOf(f).gear).toEqual({ status: 'success', count: 3 });
    expect(metaOf(f).armor).toEqual({ count: 0 });
    expect('status' in metaOf(f).armor).toBe(false);
  });

  it('sets carried_from_snapshot only for categories in the carried set, regardless of count validity', () => {
    const f = file({
      weapons: { status: 'success', count: 1 },
      cyberware: { status: 'success', count: 1 },
      gear: { status: 'success' },
    }, { weapons: [WEAPON], cyberware: [WEAPON], gear: [WEAPON] });
    reconcileExpansionMetadata(f, { carried: new Set(['weapons', 'gear']) });
    expect(metaOf(f).weapons).toEqual({ status: 'success', count: 1, carried_from_snapshot: true });
    expect(metaOf(f).cyberware).toEqual({ status: 'success', count: 1 });
    expect(metaOf(f).gear).toEqual({ status: 'success', count: 1, carried_from_snapshot: true });
  });

  it('never mutates frozen input entries or the frozen container and keeps untouched entries by identity', () => {
    const untouched = Object.freeze({ status: 'success', count: 1 });
    const stale = Object.freeze({ status: 'success', count: 9 });
    const container = Object.freeze({ weapons: untouched, cyberware: stale, extracted_at: 't' });
    const f = file(container as unknown as Record<string, unknown>, { weapons: [WEAPON], cyberware: [] });

    expect(() => reconcileExpansionMetadata(f)).not.toThrow();

    expect(untouched).toEqual({ status: 'success', count: 1 });
    expect(stale).toEqual({ status: 'success', count: 9 }); // original not mutated
    expect(metaOf(f).weapons).toBe(untouched);
    expect(metaOf(f).cyberware).toEqual({
      status: 'suspicious', count: 0, count_corrected_from: 9, suspicious_reason: REASON,
    });
    expect(metaOf(f).extracted_at).toBe('t');
  });

  it('skips a missing metadata entry, a non-array category and a file without extraction_metadata', () => {
    const noEntry = file({ extracted_at: 't' }, { weapons: [WEAPON] });
    reconcileExpansionMetadata(noEntry);
    expect(metaOf(noEntry)).toEqual({ extracted_at: 't' }); // no entry created

    const nonArray = file({ weapons: { status: 'success', count: 4 } }, { weapons: 'oops' });
    reconcileExpansionMetadata(nonArray, { carried: new Set(['weapons']) });
    expect(metaOf(nonArray).weapons).toEqual({ status: 'success', count: 4 }); // untouched, not flagged

    const bare: Record<string, unknown> = { sourcebook: 'x', weapons: [WEAPON] };
    expect(reconcileExpansionMetadata(bare)).toEqual([]);
    expect('extraction_metadata' in bare).toBe(false); // never added
  });

  it('ignores prototype-named keys and inherited properties and causes no pollution', () => {
    const meta = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"count":3},"weapons":{"status":"success","count":1}}',
    );
    const f: Record<string, unknown> = { extraction_metadata: meta, weapons: [WEAPON] };
    reconcileExpansionMetadata(f);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).count).toBeUndefined();
    expect(metaOf(f).weapons).toEqual({ status: 'success', count: 1 });

    // an inherited entry is not a category entry
    const inherited = Object.create({ weapons: { status: 'success', count: 7 } });
    const g: Record<string, unknown> = { extraction_metadata: inherited, weapons: [] };
    expect(reconcileExpansionMetadata(g)).toEqual([]);
    expect(Object.keys(g.extraction_metadata as object)).toEqual([]);
  });
});

// #285 (security): metadata is served unauthenticated; files written before the fixed-text change may still hold the
// raw exception message (LLM/CLI text) in `error`. Expected values are hand-written.
describe('redactCategoryErrors', () => {
  it('replaces free-form error text with the fixed text, keeping every other field', () => {
    const meta = {
      weapons: { status: 'failed', count: 0, error: 'CLI process exited with code 1: /home/user/.claude token=abc' },
      gear: { status: 'success', count: 2 },
      extracted_at: 't',
    };
    const out = redactCategoryErrors(meta);
    expect(out).toEqual({
      weapons: { status: 'failed', count: 0, error: 'Category extraction failed' },
      gear: { status: 'success', count: 2 },
      extracted_at: 't',
    });
    expect(JSON.stringify(out)).not.toContain('/home/user');
  });

  it('keeps the two fixed texts the extractor writes', () => {
    const meta = {
      weapons: { status: 'failed', count: 0, error: 'Category extraction failed' },
      gear: { status: 'failed', count: 0, error: 'LLM extraction failed for 2 of 3 chunks', failed_chunks: 2 },
    };
    expect(redactCategoryErrors(meta)).toEqual(meta);
  });

  it('does not mutate the input and returns the same object when nothing changes', () => {
    const dirty = Object.freeze({ weapons: Object.freeze({ status: 'failed', count: 0, error: 'raw' }) });
    expect(() => redactCategoryErrors(dirty)).not.toThrow();
    expect(dirty.weapons.error).toBe('raw');
    const clean = { weapons: { status: 'success', count: 0 } };
    expect(redactCategoryErrors(clean)).toBe(clean);
  });

  it('ignores non-object values and own-property tricks', () => {
    expect(redactCategoryErrors(null)).toBeNull();
    expect(redactCategoryErrors('x' as never)).toBe('x');
    const inherited = Object.create({ weapons: { error: 'raw' } });
    expect(redactCategoryErrors(inherited)).toBe(inherited);
  });
});
