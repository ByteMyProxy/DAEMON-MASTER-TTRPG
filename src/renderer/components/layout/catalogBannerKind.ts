import type { CatalogStatus } from '@/state/catalogStore';
import type { OnboardingKind } from '@/components/onboarding/onboardingState';

export type BannerKind = 'error' | 'empty' | 'skipped';

/**
 * #254: which catalog notice to show. `onboardingKind` is the pre-dismissal kind: while it is not 'hidden' the
 * onboarding panel owns the empty-catalog message, so 'empty' stays silent even when the panel is dismissed or hidden.
 */
export function catalogBannerKind(status: CatalogStatus, isEmpty: boolean, skipped: number, onboardingKind: OnboardingKind): BannerKind | null {
  if (status === 'error') return 'error';
  if (status !== 'ready') return null;
  if (isEmpty && onboardingKind === 'hidden') return 'empty';
  if (skipped > 0) return 'skipped';
  return null;
}
