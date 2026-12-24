// Issue #252 Phase 4 (T1-2: architectureFollowUp takes the action's own outcome).
import { describe, it, expect } from 'vitest';
import { ApiError } from '@/lib/api';
import { BLACK_ICE_DATA_MISSING_ERROR, NET_TABLES_MISSING_ERROR } from '@shared/data/iceStats';
import { missingDataText, architectureFollowUp } from './netrunErrors';

describe('missingDataText', () => {
  it('new ApiError(409, BLACK_ICE_DATA_MISSING_ERROR)', () => {
    expect(missingDataText(new ApiError(409, BLACK_ICE_DATA_MISSING_ERROR))).toBe(BLACK_ICE_DATA_MISSING_ERROR);
  });
  it('#575: new ApiError(409, NET_TABLES_MISSING_ERROR)', () => {
    expect(missingDataText(new ApiError(409, NET_TABLES_MISSING_ERROR))).toBe(NET_TABLES_MISSING_ERROR);
  });
  it("new ApiError(409, 'other conflict')", () => {
    expect(missingDataText(new ApiError(409, 'other conflict'))).toBeNull();
  });
  it('new ApiError(400, BLACK_ICE_DATA_MISSING_ERROR)', () => {
    expect(missingDataText(new ApiError(400, BLACK_ICE_DATA_MISSING_ERROR))).toBeNull();
  });
  it('new Error(BLACK_ICE_DATA_MISSING_ERROR); undefined; a string', () => {
    expect(missingDataText(new Error(BLACK_ICE_DATA_MISSING_ERROR))).toBeNull();
    expect(missingDataText(undefined)).toBeNull();
    expect(missingDataText(BLACK_ICE_DATA_MISSING_ERROR)).toBeNull();
  });
});

describe('architectureFollowUp', () => {
  it('{ok:true}', () => {
    expect(architectureFollowUp({ ok: true })).toBe('select');
  });
  it('{ok:false, dataMissing:true}', () => {
    expect(architectureFollowUp({ ok: false, dataMissing: true })).toBe('data_notice');
  });
  it('{ok:false, dataMissing:false}', () => {
    expect(architectureFollowUp({ ok: false, dataMissing: false })).toBe('none');
  });
});
