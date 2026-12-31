import path from 'path';
import Ajv from 'ajv';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { updateJson, readJson } from '../../utils/json.js';
import { ValidationError, NotFoundError } from '../../../shared/errors.js';
import { WorldStateSchema } from '../../../shared/schemas/world-state.js';
import type { WorldState } from '../../../shared/types/session.js';
import { REPUTATION_EVENTS_MAX, REPUTATION_REASON_MAX } from '../../../shared/types/reputation.js';
import { capCodePoints, stripInvisible } from '../../../shared/utils/displayText.js';
import type { ReputationEvent, ReputationModifyResult, HeatModifyResult, HeatConsequenceTier, ReputationStatus } from '../../../shared/types/reputation.js';
import { applyAward, readReputation, setReputation, type AwardResult, type ReputationAward } from '../../../shared/rules/reputation.js';
import { safeNumber } from '../../../shared/utils/math.js';
import { comeDue } from '../../../shared/rules/consequences.js';
import { getDataDir } from '../../utils/dataDir.js';

const ajv = new Ajv({ removeAdditional: true });
const validateWorldState = ajv.compile(WorldStateSchema);

const FACTION_NAME_REGEX = /^[a-zA-Z0-9 \-']+$/;
const PROTOTYPE_POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_STRING_LENGTH = 500;
const MAX_FACTION_LENGTH = 100;
export const MAX_SOURCES = 100;

const DEFAULT_WORLD_STATE: WorldState = {
  character: null,
  npcs: [],
  locations: [],
  facts: [],
  reputation: { base: 0, faction_modifiers: {} },
  corpo_heat: { level: 0, decay: 0.1, sources: [] }
};

export class ReputationService {
  private db: DatabaseService;
  private campaignManager: CampaignManager;
  private dataDir: string;

  constructor(db: DatabaseService, campaignManager: CampaignManager, dataDir: string = getDataDir()) {
    this.db = db;
    this.campaignManager = campaignManager;
    this.dataDir = dataDir;
  }

  private getWorldStatePath(campaignId: string): string {
    // nosemgrep: path-join-resolve-traversal — campaignId validated as UUID by validateCampaign
    return path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json');
  }

  private async validateCampaign(campaignId: string): Promise<void> {
    // Defence-in-depth: re-validate UUID format before any filesystem operation,
    // even though API routes validate at the boundary via isValidUUID().
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(campaignId)) {
      throw new ValidationError('Invalid campaign ID format');
    }
    const campaign = await this.campaignManager.get(campaignId);
    if (!campaign) throw new NotFoundError('Campaign');
  }

  private validateString(value: string, fieldName: string, maxLength: number = MAX_STRING_LENGTH): void {
    if (typeof value !== 'string' || value.length > maxLength) {
      throw new ValidationError(`${fieldName} must be a string of at most ${maxLength} characters`);
    }
  }

  private validateFactionName(faction: string): void {
    if (typeof faction !== 'string' || faction.length === 0 || faction.length > MAX_FACTION_LENGTH) {
      throw new ValidationError('Faction name must be 1-100 characters');
    }
    if (PROTOTYPE_POLLUTION_KEYS.has(faction)) {
      throw new ValidationError('Invalid faction name');
    }
    if (!FACTION_NAME_REGEX.test(faction)) {
      throw new ValidationError('Faction name contains invalid characters');
    }
  }

  private validateAndWrite(state: WorldState): WorldState {
    // validateWorldState mutates `state` in-place to remove unknown properties at all levels
    // (Ajv removeAdditional:'all'). This silently migrates world-state files written by older
    // builds (e.g. cyberdeck_loadout, visited_floors) on the next successful write.
    if (!validateWorldState(state)) {
      // Ajv detail stays in the server log; the client gets fixed text
      console.error('[reputation] world state invalid', ajv.errorsText(validateWorldState.errors));
      throw new ValidationError('Invalid world state');
    }
    return state;
  }

  /** Adds one event to the character's record (#487), keeping the newest. Inside the caller's updater. */
  private recordEvent(state: WorldState, reason: string, what: Omit<ReputationEvent, 'at' | 'reason'>): void {
    const text = capCodePoints(stripInvisible(reason.replace(/[\t\r\n]/g, ' ')).trim(), REPUTATION_REASON_MAX);
    const events = Array.isArray(state.reputation.events) ? state.reputation.events : [];
    events.push({ at: new Date().toISOString(), reason: text, ...what });
    state.reputation.events = events.slice(-REPUTATION_EVENTS_MAX);
  }

  /** #625: an award (`readAward`). Each one is written down, also when it changes nothing. */
  async award(campaignId: string, award: ReputationAward): Promise<AwardResult> {
    await this.validateCampaign(campaignId);
    let result: AwardResult | undefined;
    await updateJson<WorldState>(this.getWorldStatePath(campaignId), (state) => {
      result = applyAward(readReputation(state.reputation), award);
      setReputation(state.reputation, result.current);
      this.recordEvent(state, award.deed, {
        level: award.level, ...(award.negative && award.level > 0 ? { negative: true } : {}), replaced: result.replaced, ...(award.correction ? { correction: true } : {}),
      });
      return this.validateAndWrite(state);
    }, DEFAULT_WORLD_STATE, this.dataDir);
    return result!;
  }

  async modifyFactionRep(campaignId: string, faction: string, amount: number, reason: string): Promise<ReputationModifyResult> {
    await this.validateCampaign(campaignId);
    this.validateFactionName(faction);
    this.validateString(reason, 'reason');

    let result: ReputationModifyResult | undefined;
    const wsPath = this.getWorldStatePath(campaignId);

    await updateJson<WorldState>(wsPath, (state) => {
      if (!state.reputation.faction_modifiers) {
        state.reputation.faction_modifiers = {};
      }
      const previous = state.reputation.faction_modifiers[faction] ?? 0;
      state.reputation.faction_modifiers[faction] = safeNumber(previous + amount);
      if (Number.isFinite(amount) && amount !== 0) this.recordEvent(state, reason, { amount, faction });
      result = {
        previous_base: previous,
        new_base: state.reputation.faction_modifiers[faction],
        reason
      };
      return this.validateAndWrite(state);
    }, DEFAULT_WORLD_STATE, this.dataDir);

    return result!;
  }

  async getReputation(campaignId: string): Promise<ReputationStatus> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);
    const state = await readJson<WorldState>(wsPath, DEFAULT_WORLD_STATE, this.dataDir);

    return {
      ...readReputation(state.reputation),
      faction_modifiers: state.reputation.faction_modifiers ?? {},
      events: state.reputation.events ?? [],
      corpo_heat: {
        level: state.corpo_heat.level,
        decay: state.corpo_heat.decay,
        sources: state.corpo_heat.sources ?? [],
        consequence_tier: this.getHeatConsequences(state.corpo_heat.level)
      }
    };
  }

  async addCorpoHeat(campaignId: string, amount: number, source: string): Promise<HeatModifyResult> {
    await this.validateCampaign(campaignId);
    this.validateString(source, 'source');

    let result: HeatModifyResult | undefined;
    const wsPath = this.getWorldStatePath(campaignId);

    await updateJson<WorldState>(wsPath, (state) => {
      const previousLevel = state.corpo_heat.level;
      state.corpo_heat.level = safeNumber(previousLevel + amount);
      comeDue(state); // #849

      if (!state.corpo_heat.sources) {
        state.corpo_heat.sources = [];
      }
      state.corpo_heat.sources.push(source);
      while (state.corpo_heat.sources.length > MAX_SOURCES) {
        state.corpo_heat.sources.shift();
      }

      result = {
        previous_level: previousLevel,
        new_level: state.corpo_heat.level,
        source,
        consequence_tier: this.getHeatConsequences(state.corpo_heat.level)
      };
      return this.validateAndWrite(state);
    }, DEFAULT_WORLD_STATE, this.dataDir);

    return result!;
  }

  async applyHeatDecay(campaignId: string): Promise<HeatModifyResult> {
    await this.validateCampaign(campaignId);

    let result: HeatModifyResult | undefined;
    const wsPath = this.getWorldStatePath(campaignId);

    await updateJson<WorldState>(wsPath, (state) => {
      const previousLevel = state.corpo_heat.level;
      const decayRate = state.corpo_heat.decay;
      state.corpo_heat.level = safeNumber(previousLevel * (1 - decayRate));

      result = {
        previous_level: previousLevel,
        new_level: state.corpo_heat.level,
        source: 'decay',
        consequence_tier: this.getHeatConsequences(state.corpo_heat.level)
      };
      return this.validateAndWrite(state);
    }, DEFAULT_WORLD_STATE, this.dataDir);

    return result!;
  }

  async getHeatLevel(campaignId: string): Promise<{ level: number; consequence_tier: HeatConsequenceTier }> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);
    const state = await readJson<WorldState>(wsPath, DEFAULT_WORLD_STATE, this.dataDir);

    return {
      level: state.corpo_heat.level,
      consequence_tier: this.getHeatConsequences(state.corpo_heat.level)
    };
  }

  getHeatConsequences(level: number): HeatConsequenceTier {
    if (level >= 9) return 'kill_squad';
    if (level >= 6) return 'active_pursuit';
    if (level >= 3) return 'surveillance';
    return 'none';
  }
}
