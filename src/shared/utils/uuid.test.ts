// #438 item 2 (plan .omc/02_plans/resolved/issue-438.md Phase 1): the one copy of each id rule. Expected values from the plan.
import { describe, it, expect } from 'vitest';
import { isValidUUID, isUuidShaped, isHex64, HEX64_RE } from './uuid.js';
import { SHA256_RE } from '../../main/services/recovery/types.js';

const V4 = '0a1b2c3d-4e5f-4a6b-8c7d-0123456789ab';
const V1 = '0a1b2c3d-4e5f-1a6b-8c7d-0123456789ab';
const V7 = '0a1b2c3d-4e5f-7a6b-8c7d-0123456789ab';
const BAD_VARIANT = '0a1b2c3d-4e5f-4a6b-cc7d-0123456789ab';

describe('isValidUUID (strict v4)', () => {
  it('accepts a v4 id, upper case too', () => {
    expect(isValidUUID(V4)).toBe(true);
    expect(isValidUUID(V4.toUpperCase())).toBe(true);
  });

  it('refuses v1, v7, a wrong variant, empty, dots, non-strings and 37 chars', () => {
    for (const v of [V1, V7, BAD_VARIANT, '', '..', `${V4}0`, null, undefined, 42, {}, [V4]]) {
      expect(isValidUUID(v)).toBe(false);
    }
  });
});

describe('isUuidShaped (any version, drop sides only)', () => {
  it('accepts v1, v4 and v7 shapes and refuses the rest', () => {
    expect(isUuidShaped(V1)).toBe(true);
    expect(isUuidShaped(V4)).toBe(true);
    expect(isUuidShaped(V7)).toBe(true);
    for (const v of ['', '..', `${V4}0`, 7, undefined]) expect(isUuidShaped(v)).toBe(false);
  });
});

describe('isHex64', () => {
  it('accepts 64 lower-case hex chars only', () => {
    expect(isHex64('a'.repeat(64))).toBe(true);
    expect(isHex64('A'.repeat(64))).toBe(false);
    expect(isHex64('a'.repeat(63))).toBe(false);
    expect(isHex64('a'.repeat(65))).toBe(false);
    expect(isHex64('..')).toBe(false);
    expect(isHex64(undefined)).toBe(false);
  });

  it('SHA256_RE is the same regex as HEX64_RE (one 64-hex rule)', () => {
    expect(SHA256_RE).toBe(HEX64_RE);
  });
});
