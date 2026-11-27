import { useState } from 'react';
import { X } from 'lucide-react';
import { useCatalog } from '@/state/catalogStore';
import { OnboardingPanel, useOnboardingState } from '@/components/onboarding/OnboardingPanel';
import type { OnboardingKind } from '@/components/onboarding/onboardingState';
import { catalogBannerKind, type BannerKind } from './catalogBannerKind';

const KIND_STYLES: Record<BannerKind, string> = {
  error: 'border-danger/60 border-l-danger text-danger',
  empty: 'border-warning/50 border-l-warning text-warning',
  skipped: 'border-neon-cyan/40 border-l-neon-cyan text-neon-cyan',
};

const KIND_LABELS: Record<BannerKind, string> = {
  error: 'CATALOG OFFLINE',
  empty: 'CATALOG EMPTY',
  skipped: 'CATALOG',
};

/**
 * Onboarding panel (#254) stacked above the catalog status notice. Fixed-text messages only: never renders raw
 * error details or catalog item text.
 */
export function CatalogStatusBanner() {
  const onboarding = useOnboardingState();
  return (
    <div className="fixed top-12 right-4 z-[250] flex max-w-sm flex-col gap-2">
      <OnboardingPanel state={onboarding} />
      <CatalogNoticeBanner onboardingKind={onboarding.kind} />
    </div>
  );
}

function CatalogNoticeBanner({ onboardingKind }: { onboardingKind: OnboardingKind }) {
  const { status, isEmpty, dropped, load } = useCatalog();
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  const skipped = Object.values(dropped).reduce<number>((sum, n) => sum + (n ?? 0), 0);
  const kind = catalogBannerKind(status, isEmpty, skipped, onboardingKind);
  if (kind === null) return null;

  // A dismissed notice reappears if the condition changes (e.g. a different skipped count).
  const key = kind === 'skipped' ? `skipped:${skipped}` : kind;
  if (dismissedKey === key) return null;

  const message =
    kind === 'error' ? 'Failed to load the game catalog. Catalog lists may be empty until it loads.'
    : kind === 'empty' ? 'The game catalog is empty. Import a sourcebook to populate weapons, armor, gear and cyberware.'
    : `${skipped} catalog item${skipped === 1 ? ' was' : 's were'} skipped because ${skipped === 1 ? 'it' : 'they'} failed validation.`;

  return (
    <div
      role={kind === 'error' ? 'alert' : 'status'}
      className={`flex items-start gap-3 border border-l-2 bg-surface-raised p-3 font-mono text-xs shadow-lg ${KIND_STYLES[kind]}`}
    >
      <div className="flex-1 space-y-1">
        <p className="font-bold tracking-wider">{KIND_LABELS[kind]}</p>
        <p className="text-text-primary">{message}</p>
        {kind === 'error' && (
          <button
            type="button"
            onClick={() => { void load(); }}
            className="mt-1 border border-neon-cyan/50 px-3 py-1 text-neon-cyan transition-colors hover:bg-neon-cyan/10"
          >
            Retry
          </button>
        )}
      </div>
      <button
        type="button"
        aria-label="Dismiss catalog notice"
        onClick={() => setDismissedKey(key)}
        className="p-0.5 text-text-muted transition-colors hover:text-neon-cyan"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
