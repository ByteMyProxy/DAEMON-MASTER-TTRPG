import path from 'path';
import Ajv from 'ajv';
import { v4 as uuidv4 } from 'uuid';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { updateJson, readJson } from '../../utils/json.js';
import { ValidationError, NotFoundError } from '../../../shared/errors.js';
import { WorldStateSchema } from '../../../shared/schemas/world-state.js';
import type { WorldState } from '../../../shared/types/session.js';
import type {
  Consequence,
  TriggerCondition,
  ConsequenceStatus,
  ConsequenceState,
} from '../../../shared/types/consequence.js';
import { capCodePoints, stripInvisible } from '../../../shared/utils/displayText.js';
import { dateOf, isGameDate } from '../../../shared/rules/calendar.js';
import { getDataDir } from '../../utils/dataDir.js';

/** #618: whether the in-game day of a consequence has come. */
export function dayHasCome(c: Consequence, date: string): boolean {
  const t = c.trigger_type === 'time_based' ? c.time_trigger : undefined;
  return t?.type === 'in_game_time' && isGameDate(t.trigger_time) && t.trigger_time <= date;
}

/** The schema's limit: the oldest make room, so that a full history never stops time. */
const HISTORY_MAX = 500;

/** #618: moves every consequence whose in-game day has come to the triggered ones; `state` is mutated. */
export function triggerByDate(state: WorldState, date: string): void {
  const all = state.consequence_state;
  const due = all?.active.filter((c) => dayHasCome(c, date)) ?? [];
  if (!all || due.length === 0) return;
  const at = new Date().toISOString();
  all.active = all.active.filter((c) => !due.includes(c));
  all.triggered_history = [...all.triggered_history, ...due.map((c) => ({ ...c, status: 'triggered' as const, triggered_at: at }))].slice(-HISTORY_MAX);
}

const ajv = new Ajv();
const validateWorldState = ajv.compile(WorldStateSchema);

const DEFAULT_WORLD_STATE: WorldState = {
  character: null,
  npcs: [],
  locations: [],
  facts: [],
  reputation: { base: 0, faction_modifiers: {} },
  corpo_heat: { level: 0, decay: 0.1, sources: [] },
};

// SEC-6: Allowed fields for trigger conditions (prevents prototype pollution and unauthorized access)
const ALLOWED_TRIGGER_FIELDS = new Set([
  'reputation.base',
  'corpo_heat.level',
  'corpo_heat.decay',
  'netrun_state.active',
  'netrun_state.current_floor',
  'character.hp.current',
  'character.humanity',
  'mission_state.completed',
  'mission_state.active_missions',
  'mission_state.available_gigs',
]);

const PROTOTYPE_POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export class ConsequenceService {
  private db: DatabaseService;
  private campaignManager: CampaignManager;
  private dataDir: string;

  constructor(
    db: DatabaseService,
    campaignManager: CampaignManager,
    dataDir: string = getDataDir(),
  ) {
    this.db = db;
    this.campaignManager = campaignManager;
    this.dataDir = dataDir;
  }

  private getWorldStatePath(campaignId: string): string {
    // SEC: Validate UUID format before using in path to prevent path traversal
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(campaignId)) {
      throw new ValidationError('Invalid campaign ID format');
    }
    // nosemgrep: path-join-resolve-traversal — campaignId validated as UUID by regex above; throws ValidationError on non-UUID input before reaching this line
    return path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json');
  }

  private async validateCampaign(campaignId: string): Promise<void> {
    const campaign = await this.campaignManager.get(campaignId);
    if (!campaign) throw new NotFoundError('Campaign');
  }

  private validateAndWrite(state: WorldState): WorldState {
    if (!validateWorldState(state)) {
      // Ajv detail stays in the server log; the client gets fixed text
      console.error('[consequences] world state invalid', ajv.errorsText(validateWorldState.errors));
      throw new ValidationError('Invalid world state');
    }
    return state;
  }

  // SEC-6: Validate trigger field against allowlist and check for prototype pollution
  private validateTriggerField(field: string): void {
    // Check for prototype pollution keys in the field path
    const segments = field.split('.');
    for (const segment of segments) {
      if (PROTOTYPE_POLLUTION_KEYS.has(segment)) {
        throw new ValidationError(`Invalid field: prototype pollution detected`);
      }
    }

    // Check against allowlist
    if (!ALLOWED_TRIGGER_FIELDS.has(field)) {
      throw new ValidationError(`Field '${field}' is not allowed in trigger conditions`);
    }
  }

  // Safe property access utility for evaluating trigger conditions
  private safeGetValue(obj: Record<string, unknown>, fieldPath: string): unknown {
    const segments = fieldPath.split('.');
    let current: unknown = obj;
    for (const segment of segments) {
      if (PROTOTYPE_POLLUTION_KEYS.has(segment)) return undefined;
      if (current === null || current === undefined || typeof current !== 'object') {
        return undefined;
      }
      // SEC: Use hasOwnProperty to avoid prototype pollution via bracket access
      current = Object.prototype.hasOwnProperty.call(current, segment)
        ? (current as Record<string, unknown>)[segment]
        : undefined;
    }
    return current;
  }

  // Evaluate a single trigger condition against the world state.
  // changedField/newValue are provided by evaluateReactiveTriggers so that
  // numeric comparisons use the incoming value rather than the (not-yet-updated) state.
  private evaluateCondition(
    condition: TriggerCondition,
    state: WorldState,
    changedField?: string,
    oldValue?: unknown,
    newValue?: unknown,
  ): boolean {
    const stateValue = this.safeGetValue(state as unknown as Record<string, unknown>, condition.field);
    const effectiveValue =
      changedField && condition.field === changedField && newValue !== undefined
        ? newValue
        : stateValue;

    switch (condition.operator) {
      case 'gt':
        return typeof effectiveValue === 'number' && effectiveValue > (condition.value as number);
      case 'lt':
        return typeof effectiveValue === 'number' && effectiveValue < (condition.value as number);
      case 'eq':
        return effectiveValue === condition.value;
      case 'gte':
        return typeof effectiveValue === 'number' && effectiveValue >= (condition.value as number);
      case 'lte':
        return typeof effectiveValue === 'number' && effectiveValue <= (condition.value as number);
      case 'changed':
        return oldValue !== newValue;
      default:
        return false;
    }
  }

  async scheduleConsequence(
    campaignId: string,
    consequence: Omit<Consequence, 'id' | 'status' | 'created_at'>,
  ): Promise<Consequence> {
    await this.validateCampaign(campaignId);

    // SEC-6: Validate all reactive condition fields
    if (consequence.reactive_conditions) {
      for (const condition of consequence.reactive_conditions) {
        this.validateTriggerField(condition.field);
      }
    }

    const when = consequence.time_trigger;
    if (when?.type === 'in_game_time' && !isGameDate(when.trigger_time)) throw new ValidationError('trigger_time must be an in-game day (YYYY-MM-DD)'); // #618

    const wsPath = this.getWorldStatePath(campaignId);

    let scheduled: Consequence | undefined;

    await updateJson<WorldState>(
      wsPath,
      (state) => {
        const newConsequence: Consequence = {
          ...consequence,
          id: uuidv4(),
          status: 'pending',
          created_at: new Date().toISOString(),
        };

        if (!state.consequence_state) {
          state.consequence_state = { active: [], triggered_history: [] };
        }

        state.consequence_state.active.push(newConsequence);
        scheduled = newConsequence;

        return this.validateAndWrite(state);
      },
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );

    return scheduled!;
  }

  async evaluateReactiveTriggers(
    campaignId: string,
    changedField: string,
    oldValue: unknown,
    newValue: unknown,
  ): Promise<Consequence[]> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);
    const state = await readJson<WorldState>(wsPath, DEFAULT_WORLD_STATE, this.dataDir);

    if (!state.consequence_state) return [];

    const fired: Consequence[] = [];

    for (const consequence of state.consequence_state.active) {
      if (consequence.trigger_type !== 'reactive' || !consequence.reactive_conditions) {
        continue;
      }

      // Check if any condition matches the changed field
      const matchingConditions = consequence.reactive_conditions.filter(
        (cond) => cond.field === changedField,
      );

      if (matchingConditions.length === 0) continue;

      // Evaluate all conditions (must all pass for the consequence to fire)
      const allConditionsMet = consequence.reactive_conditions.every((cond) =>
        this.evaluateCondition(cond, state, changedField, oldValue, newValue),
      );

      if (allConditionsMet) {
        fired.push(consequence);
      }
    }

    return fired;
  }

  async evaluateTimeTriggers(
    campaignId: string,
    currentSession: number,
  ): Promise<Consequence[]> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);
    const state = await readJson<WorldState>(wsPath, DEFAULT_WORLD_STATE, this.dataDir);

    if (!state.consequence_state) return [];

    const fired: Consequence[] = [];

    for (const consequence of state.consequence_state.active) {
      if (consequence.trigger_type !== 'time_based' || !consequence.time_trigger) {
        continue;
      }

      const { type, delay_sessions } = consequence.time_trigger;

      if (type === 'sessions_delay' && delay_sessions !== undefined) {
        // Calculate session when consequence was created (assume session 0 at creation)
        const creationDate = new Date(consequence.created_at);
        const now = new Date();
        const daysSinceCreation = Math.floor((now.getTime() - creationDate.getTime()) / (1000 * 60 * 60 * 24));

        // Simple heuristic: if enough sessions have passed based on creation time
        // In real implementation, you'd track session numbers in world state
        if (currentSession >= delay_sessions) {
          fired.push(consequence);
        }
      }
    }

    return fired;
  }

  async fireConsequence(
    campaignId: string,
    consequenceId: string,
  ): Promise<Consequence> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);

    let firedConsequence: Consequence | undefined;

    await updateJson<WorldState>(
      wsPath,
      (state) => {
        if (!state.consequence_state) {
          throw new NotFoundError('Consequence state');
        }

        const index = state.consequence_state.active.findIndex((c) => c.id === consequenceId);
        if (index === -1) throw new NotFoundError('Consequence');

        const consequence = state.consequence_state.active[index];
        consequence.status = 'triggered';
        consequence.triggered_at = new Date().toISOString();

        // Move from active to triggered_history
        state.consequence_state.active.splice(index, 1);
        state.consequence_state.triggered_history.push(consequence);

        firedConsequence = consequence;

        return this.validateAndWrite(state);
      },
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );

    return firedConsequence!;
  }

  /** #618: what came due by date since the GM last spoke (undefined: nothing), the newest 10. */
  async triggeredForGM(campaignId: string, since: string | undefined): Promise<{ name: string; description: string; effects: string[] }[] | undefined> {
    const state = await readJson<WorldState>(this.getWorldStatePath(campaignId), DEFAULT_WORLD_STATE, this.dataDir);
    const text = (s: string, max: number): string => capCodePoints(stripInvisible(s), max);
    const now = (state.consequence_state?.triggered_history ?? []).filter((c) => c.status === 'triggered' && c.time_trigger?.type === 'in_game_time'
      && c.triggered_at !== undefined && (since === undefined || Date.parse(c.triggered_at) > Date.parse(since)));
    return now.length > 0 ? now.slice(-10).map((c) => ({ name: text(c.name, 200), description: text(c.description, 1000), effects: c.effects.slice(0, 10).map((e) => text(String(e), 200)) })) : undefined;
  }

  async getActiveConsequences(campaignId: string): Promise<Consequence[]> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);
    const state = await readJson<WorldState>(wsPath, DEFAULT_WORLD_STATE, this.dataDir);

    return state.consequence_state?.active ?? [];
  }

  async resolveConsequence(
    campaignId: string,
    consequenceId: string,
  ): Promise<Consequence> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);

    let resolved: Consequence | undefined;

    await updateJson<WorldState>(
      wsPath,
      (state) => {
        if (!state.consequence_state) {
          throw new NotFoundError('Consequence state');
        }

        const consequence = state.consequence_state.triggered_history.find(
          (c) => c.id === consequenceId,
        );

        if (!consequence) throw new NotFoundError('Consequence');

        consequence.status = 'resolved';
        consequence.resolved_at = new Date().toISOString();

        resolved = consequence;

        return this.validateAndWrite(state);
      },
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );

    return resolved!;
  }

  async checkAllTriggers(
    campaignId: string,
    currentSession?: number,
  ): Promise<Consequence[]> {
    await this.validateCampaign(campaignId);

    const fired: Consequence[] = [];

    fired.push(...(await this.getActiveConsequences(campaignId)).filter((c) => dayHasCome(c, dateOf(this.campaignManager.gameTime(campaignId))))); // #618

    // Evaluate time-based triggers if session provided
    if (currentSession !== undefined) {
      const timeFired = await this.evaluateTimeTriggers(campaignId, currentSession);
      fired.push(...timeFired);
    }

    return fired;
  }
}
