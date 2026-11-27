// Issue #252 Phase 4 (T1-2: architectureFollowUp takes the action's own outcome).
import { describe, it, expect } from 'vitest';
import { ApiError } from '@/lib/api';
import { BLACK_ICE_DATA_MISSING_ERROR } from '@shared/data/iceStats';
import { isIceDataMissingError, architectureFollowUp } from './netrunErrors';

describe('isIceDataMissingError', () => {
  it('new ApiError(409, BLACK_ICE_DATA_MISSING_ERROR)', () => {
    expect(isIceDataMissingError(new ApiError(409, BLACK_ICE_DATA_MISSING_ERROR))).toBe(true);
  });
  it("new ApiError(409, 'other conflict')", () => {
    expect(isIceDataMissingError(new ApiError(409, 'other conflict'))).toBe(false);
  });
  it('new ApiError(400, BLACK_ICE_DATA_MISSING_ERROR)', () => {
    expect(isIceDataMissingError(new ApiError(400, BLACK_ICE_DATA_MISSING_ERROR))).toBe(false);
  });
  it('new Error(BLACK_ICE_DATA_MISSING_ERROR); undefined; a string', () => {
    expect(isIceDataMissingError(new Error(BLACK_ICE_DATA_MISSING_ERROR))).toBe(false);
    expect(isIceDataMissingError(undefined)).toBe(false);
    expect(isIceDataMissingError(BLACK_ICE_DATA_MISSING_ERROR)).toBe(false);
  });
});

describe('architectureFollowUp', () => {
  it('{ok:true}', () => {
    expect(architectureFollowUp({ ok: true })).toBe('select');
  });
  it('{ok:false, iceDataMissing:true}', () => {
    expect(architectureFollowUp({ ok: false, iceDataMissing: true })).toBe('ice_notice');
  });
  it('{ok:false, iceDataMissing:false}', () => {
    expect(architectureFollowUp({ ok: false, iceDataMissing: false })).toBe('none');
  });
});
