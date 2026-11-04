import path from 'path';
import Ajv from 'ajv';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { updateJson, readJson } from '../../utils/json.js';
import { ValidationError, NotFoundError } from '../../../shared/errors.js';
import { WorldStateSchema } from '../../../shared/schemas/world-state.js';
import type { WorldState } from '../../../shared/types/session.js';
import type { ActiveCriticalInjury } from '../../../shared/types/character.js';
import type {
  CombatResult,
  DeathSaveResult,
  HealResult,
  RepairResult,
  CombatStatus,
  DamageBreakdown,
  AttackResolution,
} from '../../../shared/types/combat.js';
import { safeNumber } from '../../../shared/utils/math.js';
import { rollPool, rollDamage, rollD6, rollD10, checkAgainstDV } from '../../../shared/dice/index.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { GameDataService } from '../GameDataService.js';
import { getDataDir } from '../../utils/dataDir.js';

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

export class CombatService {
  private db: DatabaseService;
  private campaignManager: CampaignManager;
  private gameDataService: GameDataService;
  private dataDir: string;

  constructor(
    db: DatabaseService,
    campaignManager: CampaignManager,
    gameDataService: GameDataService,
    dataDir: string = getDataDir(),
  ) {
    this.db = db;
    this.campaignManager = campaignManager;
    this.gameDataService = gameDataService;
    this.dataDir = dataDir;
  }

  private getWorldStatePath(campaignId: string): string {
    return path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: path-join-resolve-traversal -- campaignId is a UUID validated at route layer (isValidUUID middleware); UUIDs cannot contain path traversal sequences
  }

  private async validateCampaign(campaignId: string): Promise<void> {
    const campaign = await this.campaignManager.get(campaignId);
    if (!campaign) throw new NotFoundError('Campaign');
  }

  private validateAndWrite(state: WorldState): WorldState {
    if (!validateWorldState(state)) {
      throw new ValidationError(
        `Invalid world state: ${ajv.errorsText(validateWorldState.errors)}`,
      );
    }
    return state;
  }

  private getCharacterHp(state: WorldState): { current: number; max: number } {
    const hp = state.character?.hp;
    return {
      current: hp?.current ?? 40,
      max: hp?.max ?? 40,
    };
  }

  private getArmorSp(
    state: WorldState,
  ): {
    head: { current: number; max: number };
    body: { current: number; max: number };
  } {
    const armor = state.character?.armor;
    if (armor && 'head_sp' in armor) {
      const structured = armor as {
        head_sp: { current: number; max: number };
        body_sp: { current: number; max: number };
      };
      return { head: structured.head_sp, body: structured.body_sp };
    }
    const flat = armor as { head?: number; body?: number } | undefined;
    const headSp = flat?.head ?? 0;
    const bodySp = flat?.body ?? 0;
    return {
      head: { current: headSp, max: headSp },
      body: { current: bodySp, max: bodySp },
    };
  }

  private getInjuries(state: WorldState): ActiveCriticalInjury[] {
    return state.character?.critical_injuries ?? [];
  }

  private getDeathSavePenalty(state: WorldState): number {
    const injuries = this.getInjuries(state);
    return injuries.reduce((penalty, injury) => {
      if (!injury.treated) {
        return penalty + 1;
      }
      return penalty;
    }, state.character?.death_save ?? 0);
  }

  async resolveAttack(
    campaignId: string,
    attackerStat: number,
    attackerSkill: number,
    weaponDamage: string,
    dv: number,
    location: 'head' | 'body' = 'body',
    rng?: RngFn,
    weaponQuality?: 'poor' | 'standard' | 'excellent',
  ): Promise<CombatResult> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);

    let result: CombatResult | undefined;

    await updateJson<WorldState>(
      wsPath,
      (state) => {
        if (!state.character) throw new ValidationError('No character in campaign');

        const poolResult = rollPool(attackerStat, attackerSkill, 0, rng);
        const hit = checkAgainstDV(poolResult.total, dv);

        const jammed = weaponQuality === 'poor' && poolResult.fumble ? true : undefined;
        const attack: AttackResolution = {
          hit,
          rollResult: poolResult.total,
          dv,
          critical: poolResult.critical,
          fumble: poolResult.fumble,
          d10Roll: poolResult.d10Roll,
          stat: attackerStat,
          skill: attackerSkill,
          modifier: 0,
          explodingD10: poolResult.explodingD10,
          penaltyD10: poolResult.penaltyD10,
          weapon_jammed: jammed,
        };

        const hp = this.getCharacterHp(state);
        const hpBefore = hp.current;

        if (!hit) {
          result = {
            attack,
            hp_before: hpBefore,
            hp_after: hpBefore,
            death_save_required: false,
            weapon_jammed: jammed,
          };
          return this.validateAndWrite(state);
        }

        // Parse weapon damage string (e.g., "3d6")
        const dmgMatch = weaponDamage.match(/^(\d+)d(\d+)$/);
        if (!dmgMatch) throw new ValidationError('Invalid weapon damage format');
        const diceCount = parseInt(dmgMatch[1], 10);
        const diceSides = parseInt(dmgMatch[2], 10);
        if (diceCount < 1 || diceCount > 20 || diceSides < 2 || diceSides > 12) {
          throw new ValidationError('Dice count must be 1-20 and sides must be 2-12');
        }

        const damageRoll = rollDamage(diceCount, diceSides, rng);
        const armorSp = this.getArmorSp(state);
        const locationArmor = location === 'head' ? armorSp.head : armorSp.body;

        const currentSp = locationArmor.current;
        const newSp = safeNumber(Math.max(0, currentSp - 1)); // SP ablation
        const penetrating = safeNumber(Math.max(0, damageRoll.total - currentSp));

        // Update armor SP
        if (!state.character.armor || typeof state.character.armor !== 'object') {
          state.character.armor = {
            head_sp: { current: 0, max: 0 },
            body_sp: { current: 0, max: 0 },
          };
        }
        const structured = state.character.armor as {
          head_sp: { current: number; max: number };
          body_sp: { current: number; max: number };
        };
        if (location === 'head') structured.head_sp.current = newSp;
        else structured.body_sp.current = newSp;

        // Apply HP damage
        const newHp = safeNumber(Math.max(0, hpBefore - penetrating));
        if (!state.character.hp) state.character.hp = { current: 40, max: 40 };
        state.character.hp.current = newHp;

        const damage: DamageBreakdown = {
          raw_damage: damageRoll.total,
          armor_sp: currentSp,
          sp_after_ablation: newSp,
          penetrating_damage: penetrating,
          location,
        };

        // Check for critical injury (HP <= 0 or single hit >= half max HP)
        const maxHp = hp.max;
        let critInjury: ActiveCriticalInjury | undefined;
        if (newHp <= 0 || penetrating >= maxHp / 2) {
          const injuryRoll = rollD6(rng);
          const injury = this.gameDataService.getCriticalInjury(location, injuryRoll);
          if (!injury) {
            // Never throw mid-combat: an empty/partial injury table just skips the injury
            console.warn(`[CombatService] No critical injury in catalog for ${location} roll ${injuryRoll}; skipping injury`);
          } else {
            critInjury = {
              name: injury.name,
              effect: injury.effect,
              body_part: location,
              treated: false,
            };
            if (!state.character.critical_injuries) {
              state.character.critical_injuries = [];
            }
            state.character.critical_injuries.push(critInjury);
          }
        }

        result = {
          attack,
          damage,
          hp_before: hpBefore,
          hp_after: newHp,
          critical_injury: critInjury,
          death_save_required: newHp <= 0,
          weapon_jammed: jammed,
        };

        return this.validateAndWrite(state);
      },
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );

    return result!;
  }

  async applyDamage(
    campaignId: string,
    amount: number,
    location: 'head' | 'body' = 'body',
  ): Promise<CombatResult> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);

    let result: CombatResult | undefined;

    await updateJson<WorldState>(
      wsPath,
      (state) => {
        if (!state.character) throw new ValidationError('No character in campaign');

        const hp = this.getCharacterHp(state);
        const hpBefore = hp.current;
        const safeAmount = safeNumber(amount);
        const newHp = safeNumber(Math.max(0, hpBefore - safeAmount));

        if (!state.character.hp) state.character.hp = { current: 40, max: 40 };
        state.character.hp.current = newHp;

        const damage: DamageBreakdown = {
          raw_damage: safeAmount,
          armor_sp: 0,
          sp_after_ablation: 0,
          penetrating_damage: safeAmount,
          location,
        };

        result = {
          attack: { hit: true, rollResult: 0, dv: 0, critical: false },
          damage,
          hp_before: hpBefore,
          hp_after: newHp,
          death_save_required: newHp <= 0,
        };

        return this.validateAndWrite(state);
      },
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );

    return result!;
  }

  async heal(campaignId: string, amount: number): Promise<HealResult> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);

    let result: HealResult | undefined;

    await updateJson<WorldState>(
      wsPath,
      (state) => {
        if (!state.character) throw new ValidationError('No character in campaign');

        const hp = this.getCharacterHp(state);
        const hpBefore = hp.current;
        const newHp = safeNumber(Math.min(hp.max, hpBefore + amount));

        if (!state.character.hp) state.character.hp = { current: 40, max: 40 };
        state.character.hp.current = newHp;

        result = {
          hp_before: hpBefore,
          hp_after: newHp,
          amount_healed: safeNumber(newHp - hpBefore),
        };

        return this.validateAndWrite(state);
      },
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );

    return result!;
  }

  async treatInjury(
    campaignId: string,
    injuryName: string,
    medtechSkill: number,
    rng?: RngFn,
  ): Promise<{
    success: boolean;
    roll: number;
    dv: number;
    injury: ActiveCriticalInjury;
  }> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);

    let treatResult:
      | {
          success: boolean;
          roll: number;
          dv: number;
          injury: ActiveCriticalInjury;
        }
      | undefined;

    await updateJson<WorldState>(
      wsPath,
      (state) => {
        if (!state.character) throw new ValidationError('No character in campaign');

        const injuries = state.character.critical_injuries ?? [];
        const injury = injuries.find((i) => i.name === injuryName && !i.treated);
        if (!injury) throw new NotFoundError('Untreated injury');

        const treatmentDv = 13;
        const techStat = state.character.stats?.TECH ?? 5;
        const poolResult = rollPool(techStat, medtechSkill, 0, rng);
        const success = checkAgainstDV(poolResult.total, treatmentDv);

        if (success) {
          injury.treated = true;
        }

        treatResult = {
          success,
          roll: poolResult.total,
          dv: treatmentDv,
          injury: { ...injury },
        };

        return this.validateAndWrite(state);
      },
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );

    return treatResult!;
  }

  async repairArmor(
    campaignId: string,
    location: 'head' | 'body',
    amount: number = 1,
  ): Promise<RepairResult> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);

    let result: RepairResult | undefined;

    await updateJson<WorldState>(
      wsPath,
      (state) => {
        if (!state.character) throw new ValidationError('No character in campaign');

        const armorSp = this.getArmorSp(state);
        const locationArmor = location === 'head' ? armorSp.head : armorSp.body;
        const spBefore = locationArmor.current;
        const newSp = safeNumber(Math.min(locationArmor.max, spBefore + amount));

        // Update armor SP
        if (!state.character.armor || typeof state.character.armor !== 'object') {
          state.character.armor = {
            head_sp: { current: 0, max: 0 },
            body_sp: { current: 0, max: 0 },
          };
        }
        const repairStructured = state.character.armor as {
          head_sp: { current: number; max: number };
          body_sp: { current: number; max: number };
        };
        if (location === 'head') repairStructured.head_sp.current = newSp;
        else repairStructured.body_sp.current = newSp;

        result = { location, sp_before: spBefore, sp_after: newSp };
        return this.validateAndWrite(state);
      },
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );

    return result!;
  }

  async deathSave(campaignId: string, rng?: RngFn): Promise<DeathSaveResult> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);

    let result: DeathSaveResult | undefined;

    await updateJson<WorldState>(
      wsPath,
      (state) => {
        if (!state.character) throw new ValidationError('No character in campaign');

        const penalty = this.getDeathSavePenalty(state);
        const target = Math.max(1, penalty);
        const roll = rollD10(rng);
        const survived = roll > target;

        // If failed, increase death save penalty
        if (!survived) {
          if (state.character.death_save === undefined) state.character.death_save = 0;
          state.character.death_save = safeNumber(state.character.death_save + 1);
        }

        result = { roll, target, survived };
        return this.validateAndWrite(state);
      },
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );

    return result!;
  }

  async getCharacterData(campaignId: string): Promise<{
    character: import('../../../shared/types/character.js').CyberpunkCharacter | null;
    reputation: import('../../../shared/types/session.js').ReputationState;
    corpo_heat: import('../../../shared/types/session.js').CorpoHeatState;
    source_character_id: string | null;
    campaign_character_id: string | null;
  }> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);
    const state = await readJson<WorldState>(wsPath, DEFAULT_WORLD_STATE, this.dataDir);
    const campChar = this.db.getDatabase()
      .prepare('SELECT id, source_character_id, data FROM characters WHERE campaign_id = ?')
      .get(campaignId) as { id: string; source_character_id: string | null; data: string | null } | undefined;

    // IpService writes ip/skills/role_ability_rank to characters.data (authoritative for IP-managed fields).
    // Overlay those fields onto the world-state character so stale world-state.json values never win.
    if (state.character && campChar?.data) {
      try {
        const snap = JSON.parse(campChar.data) as import('../../../shared/types/character.js').CyberpunkCharacter;
        if (snap.ip !== undefined) state.character.ip = snap.ip;
        if (snap.skills !== undefined) state.character.skills = snap.skills;
        if (snap.role_ability_rank !== undefined) state.character.role_ability_rank = snap.role_ability_rank;
      } catch { /* non-fatal: malformed snapshot, fall through to world-state values */ }
    }

    return {
      character: state.character,
      reputation: state.reputation,
      corpo_heat: state.corpo_heat,
      source_character_id: campChar?.source_character_id ?? null,
      campaign_character_id: campChar?.id ?? null,
    };
  }

  async getCharacterSummary(campaignId: string): Promise<{
    name: string;
    role: import('../../../shared/types/character.js').CyberpunkRole;
    handle?: string;
  } | null> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);
    const state = await readJson<WorldState>(wsPath, DEFAULT_WORLD_STATE, this.dataDir);
    if (!state.character) return null;
    return {
      name: state.character.name,
      role: state.character.role,
      handle: state.character.handle,
    };
  }

  async getStatus(campaignId: string): Promise<CombatStatus> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);
    const state = await readJson<WorldState>(wsPath, DEFAULT_WORLD_STATE, this.dataDir);

    if (!state.character) throw new ValidationError('No character in campaign');

    const hp = this.getCharacterHp(state);
    const armorSp = this.getArmorSp(state);

    return {
      hp: { current: hp.current, max: hp.max },
      armor: {
        head_sp: armorSp.head,
        body_sp: armorSp.body,
      },
      critical_injuries: this.getInjuries(state),
      death_save_penalty: this.getDeathSavePenalty(state),
    };
  }
}
