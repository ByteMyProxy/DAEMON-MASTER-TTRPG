import { create } from 'zustand';
import { apiClient } from '@/lib/api';
import type { CoreRulebookStatus } from '@shared/types/rag';

/** `GET /api/sourcebooks/onboarding` (#254): one fixed word about the core rulebook catalog. */
export interface OnboardingSignal {
  core_rulebook: CoreRulebookStatus;
}

interface OnboardingState {
  /** Last valid signal; null before the first answer, after a failure or for a malformed body. */
  signal: OnboardingSignal | null;
  /** #353: true once the first fetch attempt settled (success, failure or malformed body). */
  settled: boolean;
  /** Single-flight fetch with a 15 s abort; a call during a fetch schedules one trailing fetch. Never rejects. */
  fetchSignal: () => Promise<void>;
}

const REQUEST_TIMEOUT_MS = 15_000;
const CORE_WORDS: readonly string[] = ['loaded', 'no_items', 'not_imported'];

let inFlight: Promise<void> | null = null;
// #353: a call that arrives during a fetch must see a fresh answer (the in-flight one may predate the import end),
// so it schedules one trailing fetch; later calls join it (catalogStore.refresh pattern).
let trailing: Promise<void> | null = null;

function parseSignal(body: unknown): OnboardingSignal | null {
  if (typeof body !== 'object' || body === null) return null;
  const word = (body as { core_rulebook?: unknown }).core_rulebook;
  return typeof word === 'string' && CORE_WORDS.includes(word) ? { core_rulebook: word as CoreRulebookStatus } : null;
}

export const useOnboardingStore = create<OnboardingState>((set) => {
  function startFetch(): Promise<void> {
    const p: Promise<void> = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const body = await apiClient.get<unknown>('/api/sourcebooks/onboarding', controller.signal);
        set({ signal: parseSignal(body) });
      } catch (err) {
        // Security: error name only, never response bodies.
        console.warn('[onboardingStore] signal fetch failed:', err instanceof Error ? err.name : 'unknown');
        set({ signal: null });
      } finally {
        clearTimeout(timer);
        set({ settled: true });
      }
    })().finally(() => {
      if (inFlight === p) inFlight = null;
    });
    inFlight = p;
    return p;
  }

  return {
    signal: null,
    settled: false,
    fetchSignal: () => {
      const current = inFlight;
      if (!current) return startFetch();
      if (!trailing) {
        const runTrailing = (): Promise<void> => {
          trailing = null;
          return inFlight ?? startFetch();
        };
        trailing = current.then(runTrailing, runTrailing);
      }
      return trailing;
    },
  };
});
