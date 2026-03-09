// ICE Classification (Cyberpunk Red):
// Anti-Personnel ICE: targets Netrunner's brain/stats (Liche, Hellhound, Killer, Dragon, Kraken, Giant, Sabertooth)
// Anti-Program ICE: targets cyberdeck programs (Raven, Wisp, Scorpion, Asp, Skunk)
export type ICEType =
  | 'raven' | 'wisp' | 'scorpion' | 'asp' | 'hellhound' | 'skunk' | 'liche' | 'kraken' | 'giant'
  | 'sabertooth' | 'killer' | 'dragon';

export type ICEStatus = 'active' | 'derezzed' | 'destroyed';

export type ProgramType = 'booster' | 'defender' | 'attacker' | 'anti_program' | 'anti_personnel' | 'hardware';

export type FloorType = 'password' | 'file' | 'control_node' | 'black_ice' | 'demon' | 'empty';

export interface NetFloor {
  level: string;              // alphanumeric: '1', '3a', '3b'
  floor_type: FloorType;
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
  rez: { current: number; max: number };  // renamed from hp
  effects?: string[];
}

export interface ActiveProgram {
  name: string;
  type: ProgramType;
  active: boolean;
  rez_cost?: number;          // kept for backwards compat
  rez?: { current: number; max: number } | null;  // Boosters/Defenders track REZ; null for Attackers
  slots?: number;             // 1 for programs, 2 for Black ICE, varies for hardware
  status?: 'ready' | 'rezzed' | 'derezzed' | 'destroyed';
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
  // New fields (added in issue #150)
  brain_damage: number;
  pursuing_ice: string[];
  scouted_floors: string[];
  net_actions_per_turn: number;
  turn_number: number;
}
