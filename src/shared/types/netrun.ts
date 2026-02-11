export type ICEType = 'password' | 'file_lock' | 'skunk' | 'wisp' | 'killer' | 'hellhound' | 'scorpion' | 'dragon' | 'giant' | 'kraken';
export type ICEStatus = 'active' | 'broken' | 'derezzed';
export type ProgramType = 'booster' | 'defender' | 'attacker' | 'anti_ice' | 'anti_personnel';

export interface NetFloor {
  level: number;
  description?: string;
  ice: ICENode[];
  files?: string[];
  controls?: string[];
}

export interface ICENode {
  name: string;
  type: ICEType;
  status: ICEStatus;
  per: number;  // Perception
  spd: number;  // Speed
  atk: number;  // Attack
  def: number;  // Defense
  hp: { current: number; max: number };
  effects?: string[];
}

export interface ActiveProgram {
  name: string;
  type: ProgramType;
  active: boolean;
  rez_cost?: number;
}

export interface NetrunState {
  active: boolean;
  architecture_name?: string;
  current_floor: number;
  max_floor: number;
  floors: NetFloor[];
  programs: ActiveProgram[];
  interface_skill: number;
  net_actions_remaining: number;
  encounter_log: string[];
}
