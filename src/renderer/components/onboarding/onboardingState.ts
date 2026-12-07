import { isImportActive } from '@shared/types/rag';
import { CATALOG_CATEGORIES, CORE_SLUG } from '@shared/types/gamedata';
import type { OnboardingSignal } from '@/state/onboardingStore';
import type { UploadedSourcebook } from '@/state/sourcebookStore';
import type { CatalogStatus } from '@/state/catalogStore';

export type OnboardingKind = 'hidden' | 'needs_core' | 'importing_core' | 'core_disabled' | 'core_error' | 'core_no_items';
export type ImportStep = 'queued' | 'extracting' | 'staged' | 'converting' | 'indexing';

export interface OnboardingState {
  kind: OnboardingKind;
  step?: ImportStep;
  /** Extraction counts, only when both are integers in 0..MAX_CATEGORIES (the catalog category count) and done <= total. */
  done?: number;
  total?: number;
}

export interface OnboardingInput {
  signal: OnboardingSignal | null;
  sourcebooks: UploadedSourcebook[];
  pollingIds: ReadonlySet<string>;
  catalogStatus: CatalogStatus;
}

export const MAX_CATEGORIES = CATALOG_CATEGORIES.length;
const DISMISS_KEY = 'dm-onboarding-dismissed';

const isCount = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= MAX_CATEGORIES;

function stepOf(row: UploadedSourcebook): OnboardingState {
  if (row.stage === 'queued') return { kind: 'importing_core', step: 'queued' };
  if (row.game_data_status === 'extracting') {
    const done = row.extraction_categories_done;
    const total = row.extraction_categories_total;
    return isCount(done) && isCount(total) && done <= total
      ? { kind: 'importing_core', step: 'extracting', done, total }
      : { kind: 'importing_core', step: 'extracting' };
  }
  if (row.game_data_status === 'staged') return { kind: 'importing_core', step: 'staged' };
  if (row.status === 'uploaded') return { kind: 'importing_core', step: 'converting' };
  return { kind: 'importing_core', step: 'indexing' };
}

/** #254: what the first-run panel should say, before dismissal. Pure. */
export function computeOnboarding({ signal, sourcebooks, pollingIds, catalogStatus }: OnboardingInput): OnboardingState {
  if (catalogStatus === 'error' || signal === null) return { kind: 'hidden' };
  if (signal.core_rulebook === 'loaded') return { kind: 'hidden' };
  const core = sourcebooks.filter(s => s.source_name === CORE_SLUG);
  const importing = core.find(s => isImportActive(s) || pollingIds.has(s.id));
  if (importing) return stepOf(importing);
  if (core.some(s => s.enabled === false && s.status === 'ready')) return { kind: 'core_disabled' };
  // #415: extraction_failed (e.g. the extractor was unavailable) is an error too, ahead of no_items.
  if (core.some(s => s.status === 'ready' && (s.game_data_status === 'error' || s.game_data_status === 'extraction_failed'))) {
    return { kind: 'core_error' };
  }
  if (signal.core_rulebook === 'no_items') return { kind: 'core_no_items' };
  return { kind: 'needs_core' };
}

const STEP_TEXT: Record<ImportStep, string> = {
  queued: 'Waiting for an import slot',
  extracting: 'Extracting the catalog',
  staged: 'Waiting for catalog extraction',
  converting: 'Converting the PDF',
  indexing: 'Indexing the text for the GM',
};

export interface OnboardingText {
  title: string;
  body: string;
  step: string | null;
}

/** Fixed texts only; the extraction counts are the only numbers and are range-checked in computeOnboarding. */
export function onboardingText(state: OnboardingState): OnboardingText | null {
  switch (state.kind) {
    case 'hidden':
      return null;
    case 'needs_core':
      return {
        title: 'Import your Core Rulebook',
        body: 'Chat with the GM, roll dice and manage campaigns, NPCs, missions and sessions now. Character creation, character sheets, the market, inventory, combat and netrunning unlock when you import your own legally obtained Cyberpunk Red Core Rulebook PDF. If the server sets ADMIN_TOKEN, the app must be built with the same VITE_ADMIN_TOKEN, or the import is refused. A full import can take an hour or more; you can keep playing while it runs.',
        step: null,
      };
    case 'importing_core': {
      const base = state.step ? STEP_TEXT[state.step] : null;
      const step = base && state.step === 'extracting' && state.done !== undefined && state.total !== undefined
        ? `${base}: ${state.done} of ${state.total} categories`
        : base;
      return { title: 'Core Rulebook importing', body: 'Catalog features unlock by themselves when it finishes.', step };
    }
    case 'core_disabled':
      return {
        title: 'Core Rulebook disabled',
        body: 'The Core Rulebook is imported but disabled. Open Sourcebooks and select Enable on the Core Rulebook to unlock the catalog.',
        step: null,
      };
    case 'core_error':
      return {
        title: 'Core Rulebook extraction error',
        body: 'The Core Rulebook catalog extraction stopped with an error. Open Sourcebooks and use Re-extract on the Core Rulebook. If that fails, import the PDF again. If the server\'s Claude CLI is not logged in, log it in; extraction is retried at the next server start.',
        step: null,
      };
    case 'core_no_items':
      return {
        title: 'Core Rulebook has no catalog items',
        body: 'The Core Rulebook import finished, but no catalog items were extracted. Open Sourcebooks and use Re-extract on the Core Rulebook.',
        step: null,
      };
  }
}

/** The dismissed kind (one fixed word), or null. Never throws. */
export function readDismissed(): string | null {
  try {
    return localStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
}

/** Remembers a dismissal for one kind. Never throws. */
export function writeDismissed(kind: OnboardingKind): void {
  try {
    localStorage.setItem(DISMISS_KEY, kind);
  } catch { /* ignore: private browsing or blocked storage */ }
}

/** Applies a dismissal: only the dismissed kind is hidden, and importing_core is never dismissible. */
export function applyDismissal(state: OnboardingState, dismissed: string | null): OnboardingState {
  if (state.kind === 'hidden' || state.kind === 'importing_core') return state;
  return dismissed === state.kind ? { kind: 'hidden' } : state;
}
