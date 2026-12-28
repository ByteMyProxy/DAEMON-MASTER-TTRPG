export type TriggerType = 'reactive' | 'time_based';

export interface TriggerCondition {
  field: string;
  operator: 'gt' | 'lt' | 'eq' | 'gte' | 'lte' | 'changed';
  value: number | string;
}

export interface TimeTrigger {
  type: 'sessions_delay' | 'in_game_time';
  delay_sessions?: number;
  /** `in_game_time` (#618): the in-game day, `YYYY-MM-DD`. */
  trigger_time?: string;
}

export type ConsequenceStatus = 'pending' | 'triggered' | 'resolved' | 'expired';

export interface Consequence {
  id: string;
  name: string;
  description: string;
  trigger_type: TriggerType;
  reactive_conditions?: TriggerCondition[];
  time_trigger?: TimeTrigger;
  effects: string[];
  status: ConsequenceStatus;
  created_at: string;
  triggered_at?: string;
  resolved_at?: string;
}

export interface ConsequenceState {
  active: Consequence[];
  triggered_history: Consequence[];
}
