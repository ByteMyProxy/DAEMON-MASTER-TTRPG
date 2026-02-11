export interface FumbleResult {
  description: string;
  effect: string;
}

export const FUMBLE_TABLE: Record<string, FumbleResult> = {
  '1': { description: 'Weapon jam/trip', effect: 'Lose next action clearing weapon or recovering' },
  '2': { description: 'Drop weapon', effect: 'Weapon lands at feet, must pick up' },
  '3': { description: 'Hit ally', effect: 'If ally in range, roll damage against them' },
  '4': { description: 'Strain', effect: '-1 to next attack roll' },
  '5': { description: 'Wild shot/swing', effect: 'Attack hits random nearby target or object' },
  '6': { description: 'Slip', effect: 'Fall prone, -2 to next action' }
};

export const CRITICAL_SUCCESS_BONUS = 1;
