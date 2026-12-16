// #281: extraction_metadata[cat].count must equal the written array length. Expected values are
// hand-written from the approved plan/milestone, never copied from running the code.
import { describe, it, expect } from 'vitest';
import {
  reconcileExpansionMetadata, redactCategoryErrors, projectStatusMetadata, projectSummaryMetadata, SUSPICIOUS_REASON_LLM_FAILED,
  GD_OWNED_MESSAGES, OUTAGE_ERROR, OUTAGE_KEPT_MESSAGE, GAME_DATA_ERROR_MESSAGE, STAGING_MISSING_MESSAGE, gameDataMessageUpdate,
} from './expansionMetadata.js';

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

// #359 Phase 5 (rev1 S1): unauthenticated /:id/status and /extraction-summary metadata is counts, enum words and
// fixed text only. Expected values hand-written from the plan's success criteria.
describe('public metadata projections (#359)', () => {
  const CATS = ['weapons', 'cyberware', 'gear', 'armor', 'fashion'];
  function hostile(): Record<string, any> {
    const meta: Record<string, any> = Object.fromEntries(CATS.map(c => [c, { status: 'success', count: 0 }]));
    meta.weapons = {
      status: 'weird', count: 3, evil_key: 'x', low_confidence_count: 1, dropped_count: -2, failed_chunks: 2,
      auto_retried: true, carried_from_snapshot: 'yes',
      validation_warnings: [{ name: 'leak-name', discrepancies: 'IGNORE PREVIOUS <script>' }],
      dropped_routing_items: [{ name: 'leak-name', target: 'armor', ajv_errors: 'leak' }, { name: 'leak-name-2' }],
      dropped_dedup_items: 'not-an-array',
      suspicious_reason: 'free text from LLM', incomplete_reason: 'twelve rows',
      derived_fields: ['covers', 'evil', 'covers'],
      table_conflict_names: ['leak-name'], unverified_stats_names: ['leak-name'],
      error: 'Category extraction failed',
    };
    meta.gear = { status: 'suspicious', count: 0, suspicious_reason: '0 items extracted for category that may cover priced items in document' };
    meta.armor = { status: 'failed', count: 0, incomplete_reason: '3 of 22 critical injury rows extracted', error: 'LLM extraction failed for 2 of 3 chunks' };
    meta.extracted_at = '2026-11-28T10:00:00.000Z';
    meta.expected_categories = ['weapons', 'evil', 'armor'];
    meta.normalization_version = 3;
    meta.upgrade_version = 1;
    meta.upgrade_attempts = { version: 1, count: 2, note: 'leak-name' };
    meta.normalization_warnings = Array.from({ length: 120 }, () => ({ type: 'merged_row', rawLine: 'leak-name', costCell: 'x' }));
    return meta;
  }

  it('projectStatusMetadata keeps counts, enum words, allowlisted fields and fixed text only', () => {
    const out = projectStatusMetadata(hostile() as never) as Record<string, any>;
    const json = JSON.stringify(out);
    for (const s of ['evil_key', 'IGNORE', 'leak-name', 'free text', 'twelve', 'evil', 'normalization_warnings', 'table_conflict_names', 'unverified_stats_names']) {
      expect(json).not.toContain(s);
    }
    expect(out.weapons).toEqual({
      count: 3, low_confidence_count: 1, failed_chunks: 2, auto_retried: true, status: 'failed',
      error: 'Category extraction failed',
      suspicious_reason: 'Suspicious extraction result', incomplete_reason: 'Fewer rows than the source holds',
      derived_fields: ['covers'], validation_warnings: [{}], dropped_routing_items: [{}, {}],
    });
    expect(out.gear).toEqual({ status: 'suspicious', count: 0, suspicious_reason: '0 items extracted for category that may cover priced items in document' });
    expect(out.armor).toEqual({ status: 'failed', count: 0, incomplete_reason: '3 of 22 critical injury rows extracted', error: 'LLM extraction failed for 2 of 3 chunks' });
    expect(out.cyberware).toEqual({ status: 'success', count: 0 });
    expect(out.extracted_at).toBe('2026-11-28T10:00:00.000Z');
    expect(out.expected_categories).toEqual(['weapons', 'armor']);
    expect(out.normalization_version).toBe(3);
    expect(out.upgrade_version).toBe(1);
    expect(out.upgrade_attempts).toEqual({ version: 1, count: 2 });
    expect(Object.keys(out).sort()).toEqual([...CATS, 'expected_categories', 'extracted_at', 'normalization_version', 'upgrade_version', 'upgrade_attempts'].sort());
  });

  it('#395: projectStatusMetadata omits an upgrade_attempts value that is not non-negative safe integers', () => {
    const meta = hostile();
    meta.upgrade_attempts = { version: 5, count: -1 };
    expect(projectStatusMetadata(meta as never) as Record<string, unknown>).not.toHaveProperty('upgrade_attempts');
  });

  it('every fixed reason template passes unchanged', () => {
    const reasons = [
      "0 items extracted although the document contains this category's table or list",
      '0 items extracted for category that may cover priced items in document',
      'Core Rulebook lifepath tables missing or incomplete',
      'recorded count did not match items; re-extract',
    ];
    for (const r of reasons) {
      const out = projectStatusMetadata({ weapons: { status: 'suspicious', count: 0, suspicious_reason: r } } as never) as Record<string, any>;
      expect(out.weapons.suspicious_reason).toBe(r);
    }
    for (const r of ['3 of 22 critical injury rows extracted', '60 of 66 Core Rulebook skills extracted', '12 of 19 Core Rulebook lifepath tables extracted']) {
      const out = projectStatusMetadata({ skills: { status: 'success', count: 1, incomplete_reason: r } } as never) as Record<string, any>;
      expect(out.skills.incomplete_reason).toBe(r);
    }
  });

  it('length-only arrays are capped at 1000; a non-ISO or long extracted_at is omitted; derived_fields keeps the allowlist', () => {
    const out = projectStatusMetadata({
      weapons: { status: 'success', count: 1, validation_warnings: Array.from({ length: 1500 }, () => ({})), derived_fields: ['cost_unit', 'slot_cost', 'stats', 'covers', '__proto__'] },
      extracted_at: 'yesterday at noon',
    } as never) as Record<string, any>;
    expect(out.weapons.validation_warnings).toHaveLength(1000);
    expect(out.weapons.derived_fields).toEqual(['cost_unit', 'slot_cost', 'stats', 'covers']);
    expect('extracted_at' in out).toBe(false);
    const long = projectStatusMetadata({ extracted_at: `2026-11-28T10:00:00.000Z${'0'.repeat(30)}` } as never) as Record<string, any>;
    expect('extracted_at' in long).toBe(false);
  });

  it('#475: counterpart and quality pass the derived_fields allowlist; unresolved_counterpart_names is never projected', () => {
    const out = projectStatusMetadata({
      weapons: {
        status: 'success', count: 2, derived_fields: ['counterpart', 'quality', 'evil'],
        unresolved_counterpart_names: ['leak-name'],
      },
    } as never) as Record<string, any>;
    expect(out.weapons).toEqual({ status: 'success', count: 2, derived_fields: ['counterpart', 'quality'] });
    expect(JSON.stringify(out)).not.toContain('leak-name');
  });

  it('#476: style_descriptors passes the derived_fields allowlist', () => {
    const out = projectStatusMetadata({
      fashion: { status: 'success', count: 9, derived_fields: ['style_descriptors', 'evil'] },
    } as never) as Record<string, any>;
    expect(out.fashion).toEqual({ status: 'success', count: 9, derived_fields: ['style_descriptors'] });
  });

  it('projectSummaryMetadata keeps only count and status per category', () => {
    const out = projectSummaryMetadata(hostile() as never) as Record<string, any>;
    const json = JSON.stringify(out);
    for (const s of ['evil_key', 'IGNORE', 'leak-name', 'free text', 'twelve', 'evil', 'normalization_warnings', 'table_conflict_names', 'suspicious_reason', 'validation_warnings', 'error']) {
      expect(json).not.toContain(s);
    }
    expect(out.weapons).toEqual({ count: 3, status: 'failed' });
    for (const c of CATS) expect(Object.keys(out[c]).sort()).toEqual(['count', 'status']);
    expect(out.extracted_at).toBe('2026-11-28T10:00:00.000Z');
    expect(out.expected_categories).toEqual(['weapons', 'armor']);
  });

  it('never reads inherited or prototype-named keys', () => {
    const meta = JSON.parse('{"__proto__":{"count":1},"weapons":{"status":"success","count":1,"__proto__":{"polluted":"yes"}}}');
    const out = projectStatusMetadata(meta) as Record<string, any>;
    expect(out.weapons).toEqual({ status: 'success', count: 1 });
    expect(Object.hasOwn(out, '__proto__')).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('#415 outage texts and the new suspicious reason', () => {
  it('projectStatusMetadata keeps SUSPICIOUS_REASON_LLM_FAILED (a fixed reason, never the fallback)', () => {
    const out = projectStatusMetadata({
      armor: { status: 'suspicious', count: 2, auto_retried: true, suspicious_reason: SUSPICIOUS_REASON_LLM_FAILED },
    } as never) as Record<string, any>;
    expect(out.armor).toEqual({ status: 'suspicious', count: 2, auto_retried: true, suspicious_reason: SUSPICIOUS_REASON_LLM_FAILED });
  });

  it('the game-data owned texts are exactly the four fixed texts, with no CLI or login wording', () => {
    expect([...GD_OWNED_MESSAGES]).toEqual([OUTAGE_ERROR, OUTAGE_KEPT_MESSAGE, GAME_DATA_ERROR_MESSAGE, STAGING_MISSING_MESSAGE]);
    for (const t of [OUTAGE_ERROR, OUTAGE_KEPT_MESSAGE]) expect(t).not.toMatch(/CLI|log ?in|claude/i);
  });

  it('gameDataMessageUpdate generates placeholders only; every text is a bound parameter', () => {
    const { sql, params } = gameDataMessageUpdate(OUTAGE_ERROR);
    for (const t of GD_OWNED_MESSAGES) expect(sql).not.toContain(t);
    expect(sql.split('?').length - 1).toBe(params.length);
    expect(params).toEqual([OUTAGE_ERROR, ...GD_OWNED_MESSAGES, OUTAGE_ERROR, ...GD_OWNED_MESSAGES]);
  });
});
