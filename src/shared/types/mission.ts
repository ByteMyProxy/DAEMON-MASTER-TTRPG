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
}

export interface MissionState {
  active_missions: Mission[];
  available_gigs: Mission[];
  completed: Mission[];
}
