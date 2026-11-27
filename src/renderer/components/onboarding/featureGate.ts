// #353: hard gate for catalog features until the Core Rulebook is imported (owner decision on #254, 2026-11-08).
// Gated: character creation, combat, netrunning, market, inventory and sheets. Open: Sourcebooks, settings, dice,
// campaign/session management and GM chat (with a fixed reminder). The UI gate is not an authorization boundary:
// the server's #252 refusals stay. Pure; all text is fixed.
import type { OnboardingSignal } from '@/state/onboardingStore';
import type { OnboardingKind, OnboardingState } from './onboardingState';

/** Whole windows gated at the window frame. The Dossier (`character`) is gated inside the page (sheets, wizard). */
export const GATED_WINDOW_KEYS = ['combat', 'netrunning', 'architectureGenerator', 'netrunningWindow'] as const;

export type CoreGateState = 'open' | 'gated' | 'checking';

export const GATE_TITLE = 'Core Rulebook required';
// Covers both not_imported and no_items (imported but no usable game data), so it never claims "not imported".
export const CHAT_REMINDER = 'Core Rulebook game data is not available yet: the GM may answer without sourced rules. Import or re-extract your Core Rulebook PDF in Sourcebooks.';

export function isGatedWindow(key: string): boolean {
  return (GATED_WINDOW_KEYS as readonly string[]).includes(key);
}

/** Code-supplied feature label for a gated window key. */
export function gatedWindowLabel(key: string): string {
  switch (key) {
    case 'combat':
      return 'Combat';
    case 'netrunning':
    case 'architectureGenerator':
    case 'netrunningWindow':
      return 'Netrunning';
    default:
      return 'This feature';
  }
}

/**
 * loaded -> open; not_imported/no_items -> gated. An unknown signal shows 'checking' until the first fetch settles,
 * then fails open, so a failed /onboarding fetch never locks the player out.
 */
export function coreGateState(signal: OnboardingSignal | null, settled: boolean): CoreGateState {
  if (signal === null) return settled ? 'open' : 'checking';
  return signal.core_rulebook === 'loaded' ? 'open' : 'gated';
}

/** The GM chat reminder shows only when the core is known not to be usable. */
export function chatReminderVisible(signal: OnboardingSignal | null): boolean {
  return signal !== null && signal.core_rulebook !== 'loaded';
}

/** A gate only renders while gated, so 'hidden' (core loaded per rows, or catalog error) still needs text. */
export function gateKind(state: OnboardingState): OnboardingKind {
  return state.kind === 'hidden' ? 'needs_core' : state.kind;
}
