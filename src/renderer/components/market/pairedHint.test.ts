import { pairedHint } from './pairedHint';
import { hostsOf, makeCyberwareLookup } from '@shared/data/cyberwareInstall';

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

describe('pairedHint over derived hosts (#477, R-A2)', () => {
  const lookup = makeCyberwareLookup([
    { name: 'Cyberarm', foundational: true, slots_provided: 4 },
    { name: 'Cyberleg', foundational: true, slots_provided: 3 },
    { name: '[EXAMPLE] Twin Plating', type: 'cyberlimbs', paired: true, requires: 'Cyberarm or Cyberleg', limb_type: 'covering' },
  ]);

  it('names the first derived host, not the raw "A or B" text', () => {
    expect(hostsOf(lookup, '[EXAMPLE] Twin Plating')).toEqual(['Cyberarm', 'Cyberleg']);
    expect(pairedHint(hostsOf(lookup, '[EXAMPLE] Twin Plating')[0])).toBe('paired: one per arm');
    expect(pairedHint(lookup('[EXAMPLE] Twin Plating')?.requires)).toBe('paired: one per side');
  });

  it('an unknown item has no host', () => {
    expect(pairedHint(hostsOf(lookup, '[EXAMPLE] Nothing')[0])).toBe('paired: one per side');
  });
});
