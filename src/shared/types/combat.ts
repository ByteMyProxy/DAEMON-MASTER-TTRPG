import type { ActiveCriticalInjury } from './character.js';

export interface AttackResolution {
  hit: boolean;
  rollResult: number;   // final total (backwards-compat)
  dv: number;
  critical: boolean;
  fumble?: boolean;
  d10Roll?: number;
  stat?: number;
  skill?: number;
  modifier?: number;
  explodingD10?: number;
  penaltyD10?: number;
  weapon_jammed?: boolean;
}

export interface DamageBreakdown {
  raw_damage: number;
  armor_sp: number;
  sp_after_ablation: number;
  penetrating_damage: number;
  location: 'head' | 'body';
}

export interface CombatResult {
  attack: AttackResolution;
  damage?: DamageBreakdown;
  hp_before: number;
  hp_after: number;
  critical_injury?: ActiveCriticalInjury;
  death_save_required: boolean;
  weapon_jammed?: boolean;
}

export interface DeathSaveResult {
  roll: number;
  target: number;
  survived: boolean;
}

export interface HealResult {
  hp_before: number;
  hp_after: number;
  amount_healed: number;
}

export interface RepairResult {
  location: 'head' | 'body';
  sp_before: number;
  sp_after: number;
}

export interface CombatStatus {
  hp: { current: number; max: number };
  armor: {
    head_sp: { current: number; max: number };
    body_sp: { current: number; max: number };
  };
  critical_injuries: ActiveCriticalInjury[];
  death_save_penalty: number;
}
