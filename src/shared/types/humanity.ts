import type { CyberpsychosisTier, HlChoice } from '../rules/humanity.js';

/** `POST .../cyberware/:inventoryId/hl-roll` answer (#292). `needs_choice` false: a fixed Humanity Loss, or one paid before (0, #546), so nothing is rolled. */
export type HlRollResult =
  | { needs_choice: false; average: number }
  | { needs_choice: true; expr: string; average: number; dice: number[]; total: number; expires_at: string };

/** The `humanity` part of the install answer (#292). */
export interface HlInstallSummary {
  choice: HlChoice;
  expr: string;
  dice: number[];
  rolled: number | null;
  total: number;
  humanity_before: number;
  humanity_after: number;
  emp_before: number;
  emp_after: number;
  max_before: number;
  max_after: number;
  tier_after: CyberpsychosisTier;
}

export type TherapyKind = 'standard' | 'extreme';

/** `POST .../humanity/therapy` answer (#292). */
export interface HumanityTherapyResult {
  kind: TherapyKind;
  cost: number;
  dice: number[];
  rolled: number;
  restored: number;
  humanity_before: number;
  humanity_after: number;
  max: number;
  balance: number;
}
