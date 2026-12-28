import type { DangerTier } from './gamedata.js';

export type MissionType = 'datasteal' | 'extraction' | 'sabotage';

export type MissionStatus = 'available' | 'active' | 'completed' | 'failed';

export interface MissionObjective {
  id: string;
  description: string;
  status: 'pending' | 'completed' | 'failed';
  revealed: boolean;
}

export interface MissionNPC {
  name: string;
  role: string;
  known_info: string[];
  hidden_info: string[];
}

export interface MissionComplication {
  description: string;
  probability: number;
  triggered: boolean;
}

export interface MissionReward {
  type: string;
  amount: number;
  description: string;
}

export interface Mission {
  id: string;
  name: string;
  type: MissionType;
  status: MissionStatus;
  fixer: string;
  objectives: MissionObjective[];
  npcs: MissionNPC[];
  complications: MissionComplication[];
  rewards: MissionReward[];
  revealed_info: string[];
  created_at: string;
  beat_chart_generated?: boolean;
  /** #622: how dangerous the job is and what it pays per person, from the catalog when it was generated; absent on older missions. */
  danger?: DangerTier;
  pay?: number;
  /** What the character got when it ended. */
  paid?: number;
}

/** How many finished missions are kept, the newest ones (invented). */
export const COMPLETED_MISSIONS_MAX = 200;

export interface MissionState {
  active_missions: Mission[];
  available_gigs: Mission[];
  completed: Mission[];
}
