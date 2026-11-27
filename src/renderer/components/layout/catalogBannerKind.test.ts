// #254 Phase 3. catalogBannerKind(status, isEmpty, skipped, onboardingKind): 'empty' is suppressed while onboardingKind !== 'hidden'
// (onboardingKind is the pre-dismissal kind, so a dismissed or window-hidden panel still suppresses it).
import { describe, it, expect } from 'vitest';
import { catalogBannerKind } from './catalogBannerKind';

describe('catalogBannerKind (#254)', () => {
  it('ready, empty, 0 skipped, onboarding needs_core -> null', () => {
    expect(catalogBannerKind('ready', true, 0, 'needs_core')).toBeNull();
  });
  it('ready, empty, 0 skipped, onboarding hidden -> empty', () => {
    expect(catalogBannerKind('ready', true, 0, 'hidden')).toBe('empty');
  });
  it('error with onboarding needs_core -> error', () => {
    expect(catalogBannerKind('error', false, 0, 'needs_core')).toBe('error');
  });
  it('ready, not empty, 2 skipped, onboarding needs_core -> skipped', () => {
    expect(catalogBannerKind('ready', false, 2, 'needs_core')).toBe('skipped');
  });
});
