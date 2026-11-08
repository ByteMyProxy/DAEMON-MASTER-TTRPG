// Issue #288 (plan: .omc/02_plans/issue-288.md, Phase 3). `initialFoundationStep` decides whether CatalogBrowser
// applies the "Buy more" foundation hint: once per distinct value, only for a foundational catalog entry, and
// always with the canonical catalog name. CatalogBrowser keeps `lastApplied` in a ref.
import type { CyberwareLookup } from '@shared/data/cyberwareInstall';
import { initialFoundationStep } from './initialFoundation';

const cybereyeLookup: CyberwareLookup = (name) =>
  name.toLowerCase() === 'cybereye' ? { name: 'Cybereye', foundational: true } : undefined;
const refreshedLookup: CyberwareLookup = (name) =>
  name.toLowerCase() === 'cybereye' ? { name: 'Cybereye', foundational: true } : undefined;
const emptyLookup: CyberwareLookup = () => undefined;
const virtualityLookup: CyberwareLookup = (name) =>
  name.toLowerCase() === 'virtuality' ? { name: 'Virtuality', requires: 'Cybereye' } : undefined;

describe('initialFoundationStep (#288)', () => {
  it('applies a foundational initialFoundation once, and a catalog refresh does not re-apply it', () => {
    expect(initialFoundationStep('Cybereye', undefined, cybereyeLookup))
      .toEqual({ apply: true, nextApplied: 'Cybereye', foundation: 'Cybereye' });
    expect(initialFoundationStep('Cybereye', 'Cybereye', refreshedLookup))
      .toEqual({ apply: false, nextApplied: 'Cybereye', foundation: undefined });
  });

  it('waits while the catalog is empty, then applies once the lookup resolves the foundation', () => {
    expect(initialFoundationStep('Cybereye', undefined, emptyLookup))
      .toEqual({ apply: false, nextApplied: undefined, foundation: undefined });
    expect(initialFoundationStep('Cybereye', undefined, cybereyeLookup))
      .toEqual({ apply: true, nextApplied: 'Cybereye', foundation: 'Cybereye' });
  });

  it('ignores unknown or non-foundational names and resets when the foundation is cleared', () => {
    expect(initialFoundationStep('Virtuality', undefined, virtualityLookup))
      .toEqual({ apply: false, nextApplied: undefined, foundation: undefined });
    expect(initialFoundationStep(undefined, 'Cybereye', cybereyeLookup))
      .toEqual({ apply: false, nextApplied: undefined, foundation: undefined });
    expect(initialFoundationStep('Cybereye', undefined, cybereyeLookup))
      .toEqual({ apply: true, nextApplied: 'Cybereye', foundation: 'Cybereye' });
  });

  it('returns the canonical catalog name for a case-differing input', () => {
    const step = initialFoundationStep('cybereye', undefined, cybereyeLookup);
    expect(step).toEqual({ apply: true, nextApplied: 'cybereye', foundation: 'Cybereye' });
    const virtuality = { name: 'Virtuality', requires: 'Cybereye' };
    expect(virtuality.requires === step.foundation).toBe(true);
  });
});
