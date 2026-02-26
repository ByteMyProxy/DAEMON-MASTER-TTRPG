import { describe, it, expect } from 'vitest';

// parseExtractionTimeout in server.ts is not exported (runs at module load time).
// The validation logic is duplicated inline here and tested as a pure function.
// Any change to the constants or clamping logic in server.ts must be reflected here.
const DEFAULT = 300_000;
const MIN = 10_000;
const MAX = 1_800_000;

function parseExtractionTimeout(raw: string | undefined): number {
  if (raw == null) return DEFAULT;
  const parsed = parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < MIN || parsed > MAX) return DEFAULT;
  return parsed;
}

describe('parseExtractionTimeout', () => {
  it('returns 300000 for non-numeric input (NaN guard)', () => {
    expect(parseExtractionTimeout('abc')).toBe(300_000);
  });

  it('returns 300000 for undefined (env var not set)', () => {
    expect(parseExtractionTimeout(undefined)).toBe(300_000);
  });

  it('returns 300000 for values below the minimum (10000)', () => {
    expect(parseExtractionTimeout('5')).toBe(300_000);
    expect(parseExtractionTimeout('9999')).toBe(300_000);
  });

  it('returns 300000 for values above the maximum (1800000)', () => {
    expect(parseExtractionTimeout('9999999')).toBe(300_000);
    expect(parseExtractionTimeout('1800001')).toBe(300_000);
  });

  it('returns 300000 for the default value when passed explicitly', () => {
    expect(parseExtractionTimeout('300000')).toBe(300_000);
  });

  it('returns the parsed value for a valid in-range input', () => {
    expect(parseExtractionTimeout('60000')).toBe(60_000);
    expect(parseExtractionTimeout('10000')).toBe(10_000);
    expect(parseExtractionTimeout('1800000')).toBe(1_800_000);
  });
});
