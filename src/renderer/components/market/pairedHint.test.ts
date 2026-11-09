import { pairedHint } from './pairedHint';

describe('pairedHint', () => {
  it('names the body part from the parent cyberware', () => {
    expect(pairedHint('Cybereye')).toBe('paired: one per eye');
    expect(pairedHint('Cyberleg')).toBe('paired: one per leg');
    expect(pairedHint('Cyberarm')).toBe('paired: one per arm');
  });

  it('ignores case', () => {
    expect(pairedHint('cybereye')).toBe('paired: one per eye');
    expect(pairedHint('CYBERARM')).toBe('paired: one per arm');
  });

  it('falls back to one per side for any other or unknown parent', () => {
    expect(pairedHint('Cyberaudio Suite')).toBe('paired: one per side');
    expect(pairedHint(undefined)).toBe('paired: one per side');
    expect(pairedHint(null)).toBe('paired: one per side');
    expect(pairedHint('')).toBe('paired: one per side');
    expect(pairedHint('constructor')).toBe('paired: one per side');
  });
});
