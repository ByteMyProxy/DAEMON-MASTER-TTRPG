import { useState } from 'react';
import { X } from 'lucide-react';
import { useOnboardingStore } from '@/state/onboardingStore';
import { useSourcebookStore } from '@/state/sourcebookStore';
import { useCatalogStore } from '@/state/catalogStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import {
  applyDismissal, computeOnboarding, onboardingText, readDismissed, writeDismissed, type OnboardingState,
} from './onboardingState';

/** #254: the pre-dismissal onboarding state from the shared stores. */
export function useOnboardingState(): OnboardingState {
  const signal = useOnboardingStore(s => s.signal);
  const sourcebooks = useSourcebookStore(s => s.sourcebooks);
  const pollingIds = useSourcebookStore(s => s.pollingIds);
  const catalogStatus = useCatalogStore(s => s.status);
  return computeOnboarding({ signal, sourcebooks, pollingIds, catalogStatus });
}

/** First-run guidance (#254). Fixed text only; never renders server or catalog strings. */
export function OnboardingPanel({ state }: { state: OnboardingState }) {
  const [dismissed, setDismissed] = useState<string | null>(() => readDismissed());
  const openWindow = useWindowManagerStore(s => s.openWindow);
  // A7: the open Sourcebooks window already shows everything the panel would say.
  const sourcebooksOpen = useWindowManagerStore(s => s.windows.some(w => w.componentKey === 'sourcebooks' && !w.minimized));

  const visible = applyDismissal(state, dismissed);
  const text = onboardingText(visible);
  if (!text || sourcebooksOpen) return null;

  const kind = visible.kind;
  return (
    <div
      role="status"
      className="flex items-start gap-3 border border-l-2 border-neon-cyan/40 border-l-neon-cyan bg-surface-raised p-3 font-mono text-xs text-neon-cyan shadow-lg"
    >
      <div className="flex-1 space-y-1">
        <p className="font-bold tracking-wider">{text.title}</p>
        {text.step && <p className="text-text-primary">{text.step}</p>}
        <p className="text-text-primary">{text.body}</p>
        <button
          type="button"
          onClick={() => openWindow('sourcebooks')}
          className="mt-1 border border-neon-cyan/50 px-3 py-1 text-neon-cyan transition-colors hover:bg-neon-cyan/10"
        >
          Open Sourcebooks
        </button>
      </div>
      {kind !== 'importing_core' && (
        <button
          type="button"
          aria-label="Dismiss onboarding notice"
          onClick={() => { writeDismissed(kind); setDismissed(kind); }}
          className="p-0.5 text-text-muted transition-colors hover:text-neon-cyan"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
