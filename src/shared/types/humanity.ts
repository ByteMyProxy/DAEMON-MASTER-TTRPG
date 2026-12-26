import type { SculptBy } from '../rules/bodysculpt.js';
import type { TherapyBy } from '../rules/therapy.js';
import type { SkillRollResponse } from './combat.js';
import type { SculptType, TherapyKind } from './gamedata.js';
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

/** What an event (#557) or a surgery took: `dice` as rolled, `after` never below the minimum. */
export interface HumanityLoss {
  dice: number[];
  rolled: number;
  before: number;
  after: number;
  /** The GM plays the character from now on. */
  gm_controlled: boolean;
}

/** `POST /api/game/humanity-loss` answer (#557). */
export interface TraumaResult extends HumanityLoss {
  character_id: string;
  event: string;
}

/** `POST .../bodysculpt` answer (#557). */
export interface SculptResult {
  type: SculptType;
  by: SculptBy;
  /** What was paid: the service, or the Medtech's materials. */
  price: number;
  balance: number;
  /** The Medtech's roll; null for a bought surgery, which works. */
  check: (SkillRollResponse & { dv: number }) | null;
  success: boolean;
  /** Hours that passed in the campaign; 0 without one. */
  hours: number;
  change: string;
  /** What an Exotic one that is not therapeutic took. */
  humanity?: HumanityLoss;
}

/** `POST .../humanity/therapy` answer (#292, #556). */
export interface TherapyResult {
  kind: TherapyKind;
  by: TherapyBy;
  /** What was paid: the clinic's price, or the Medtech's materials. */
  price: number;
  balance: number;
  /** The Medtech's roll; null at a clinic, whose service works. */
  check: (SkillRollResponse & { dv: number }) | null;
  success: boolean;
  /** Hours that passed in the campaign; 0 without one. */
  hours: number;
  /** What a successful Humanity therapy gave back. */
  humanity?: { dice: number[]; rolled: number; restored: number; before: number; after: number; max: number };
  /** The addiction a successful therapy ended. */
  addiction?: string;
}
