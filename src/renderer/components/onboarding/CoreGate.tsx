import { useEffect, useRef, type ReactNode } from 'react';
import { useOnboardingStore } from '@/state/onboardingStore';
import { useSourcebookStore } from '@/state/sourcebookStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { useOnboardingState } from './OnboardingPanel';
import { onboardingText } from './onboardingState';
import { GATE_TITLE, coreGateState, gateKind } from './featureGate';

interface CoreGateProps {
  /** Code-supplied feature label; never server or catalog text. */
  feature: string;
  children: ReactNode;
  onBack?: () => void;
}

/** #353: hides a catalog feature until the Core Rulebook is imported. Fixed text only; unlocks by itself on refetch. */
export function CoreGate({ feature, children, onBack }: CoreGateProps) {
  // Zustand v5: one scalar selector per value, never a selector returning a new object.
  const signal = useOnboardingStore(s => s.signal);
  const settled = useOnboardingStore(s => s.settled);
  const sourcebookCount = useSourcebookStore(s => s.sourcebooks.length);
  // resumeActiveImports: single-flight, respects the polling backoff, and never clears the sourcebook error banner.
  const resumeActiveImports = useSourcebookStore(s => s.resumeActiveImports);
  const openWindow = useWindowManagerStore(s => s.openWindow);
  const state = useOnboardingState();
  const gate = coreGateState(signal, settled);

  // The gate text depends on the sourcebook rows (importing, disabled, error): load them once if none are known.
  const fetchedRef = useRef(false);
  useEffect(() => {
    if (gate === 'gated' && sourcebookCount === 0 && !fetchedRef.current) {
      fetchedRef.current = true;
      void resumeActiveImports();
    }
  }, [gate, sourcebookCount, resumeActiveImports]);

  if (gate === 'open') return <>{children}</>;
  if (gate === 'checking') {
    return <div role="status" className="p-4 font-mono text-xs text-text-muted">Checking sourcebooks…</div>;
  }

  const text = onboardingText({ ...state, kind: gateKind(state) });
  return (
    <div className="h-full overflow-y-auto p-4">
      <div
        role="status"
        className="space-y-2 border border-l-2 border-neon-cyan/40 border-l-neon-cyan bg-surface-raised p-4 font-mono text-xs text-neon-cyan"
      >
        <p className="text-sm font-bold tracking-wider">{GATE_TITLE}</p>
        <p className="text-text-primary">{feature} needs the Core Rulebook.</p>
        {text && (
          <>
            <p className="font-bold tracking-wider">{text.title}</p>
            {text.step && <p className="text-text-primary">{text.step}</p>}
            <p className="text-text-primary">{text.body}</p>
          </>
        )}
        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            onClick={() => openWindow('sourcebooks')}
            className="border border-neon-cyan/50 px-3 py-1 text-neon-cyan transition-colors hover:bg-neon-cyan/10"
          >
            Open Sourcebooks
          </button>
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="border border-border px-3 py-1 text-text-muted transition-colors hover:text-neon-cyan"
            >
              Back to Dossier
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
