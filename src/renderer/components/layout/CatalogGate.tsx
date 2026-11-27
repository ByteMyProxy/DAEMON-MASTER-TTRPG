import { useEffect, useState, type ReactNode } from 'react';
import { useCatalogStore } from '@/state/catalogStore';
import { useSourcebookStore } from '@/state/sourcebookStore';
import { useOnboardingStore } from '@/state/onboardingStore';
import { CatalogStatusBanner } from './CatalogStatusBanner';

const VERSION_CHECK_DEBOUNCE_MS = 500;

/**
 * Hydrates the shared game-data catalog from the server before rendering the app.
 * Blocks only until the FIRST load settles (success, error or 15s timeout) so useMemo-cached
 * catalog reads never see the empty snapshot; after that, children always render.
 */
export function CatalogGate({ children }: { children: ReactNode }) {
  const [firstLoadSettled, setFirstLoadSettled] = useState(false);
  const snapshotVersion = useCatalogStore(s => s.snapshotVersion);

  useEffect(() => {
    let mounted = true;
    // load() joins an in-flight request, so the StrictMode double mount issues one GET.
    void useCatalogStore.getState().load().finally(() => {
      if (mounted) setFirstLoadSettled(true);
    });
    // Cleanup must NOT abort the shared request.
    return () => { mounted = false; };
  }, []);

  // #254: once the app renders, pick up imports already running on the server so completion refreshes the catalog.
  useEffect(() => {
    if (firstLoadSettled) void useSourcebookStore.getState().resumeActiveImports();
  }, [firstLoadSettled]);

  // #254: the core-rulebook signal changes only on a catalog reload, which changes snapshotVersion.
  useEffect(() => {
    if (firstLoadSettled) void useOnboardingStore.getState().fetchSignal();
  }, [firstLoadSettled, snapshotVersion]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onTrigger = () => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (document.visibilityState === 'visible') {
          void useCatalogStore.getState().checkVersion();
          void useSourcebookStore.getState().resumeActiveImports();
          useSourcebookStore.getState().pollSoon();
        }
      }, VERSION_CHECK_DEBOUNCE_MS);
    };
    window.addEventListener('focus', onTrigger);
    document.addEventListener('visibilitychange', onTrigger);
    return () => {
      window.removeEventListener('focus', onTrigger);
      document.removeEventListener('visibilitychange', onTrigger);
      if (timer !== null) clearTimeout(timer);
    };
  }, []);

  if (!firstLoadSettled) {
    return (
      <div className="flex h-screen items-center justify-center bg-void" role="status" aria-live="polite">
        <span className="font-mono text-xs uppercase tracking-widest text-neon-cyan animate-pulse">
          Loading game catalog...
        </span>
      </div>
    );
  }

  return (
    <>
      {children}
      <CatalogStatusBanner />
    </>
  );
}
