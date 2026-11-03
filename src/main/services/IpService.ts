import path from 'path';
import { randomUUID } from 'crypto';
import type { DatabaseService } from './database/sqlite.js';
import type { CyberpunkCharacter, CharacterSkill } from '../../shared/types/character.js';
import type { WorldState } from '../../shared/types/session.js';
import { ValidationError, NotFoundError } from '../../shared/errors.js';
import { updateJson } from '../utils/json.js';
import { getDataDir } from '../utils/dataDir.js';

const WS_DEFAULT: WorldState = {
  character: null,
  npcs: [],
  locations: [],
  facts: [],
  reputation: { base: 0, faction_modifiers: {} },
  corpo_heat: { level: 0, decay: 0.1, sources: [] },
};

const VALID_PLAYSTYLES = new Set(['warrior', 'socializer', 'explorer', 'roleplayer']);
const VALID_TIERS = new Set([10, 20, 30, 40, 50, 60, 70, 80]);

export interface IpMomentRow {
  id: string;
  campaign_id: string;
  session_id: string;
  playstyle: 'warrior' | 'socializer' | 'explorer' | 'roleplayer';
  tier: number;
  note: string;
  created_at: string;
}

export interface IpHistoryRow {
  id: string;
  campaign_id: string;
  session_id: string | null;
  type: 'earn' | 'spend';
  warrior_ip: number | null;
  socializer_ip: number | null;
  explorer_ip: number | null;
  roleplayer_ip: number | null;
  group_ip: number | null;
  total_ip: number;
  skill_name: string | null;
  skill_level_from: number | null;
  skill_level_to: number | null;
  notes: string | null;
  created_at: string;
}

export interface IpMomentInput {
  session_id: string;
  playstyle: string;
  tier: number;
  note: string;
}

export interface IpAwardInput {
  warrior_ip?: number;
  socializer_ip?: number;
  explorer_ip?: number;
  roleplayer_ip?: number;
  group_ip?: number;
  total_ip: number;
  notes?: string;
}

export interface IpSpendInput {
  cost: number;
  skill_name?: string;
  skill_stat?: string;
  skill_level_from?: number;
  skill_level_to?: number;
  role_ability_rank_to?: number;
  notes?: string;
}

export class IpService {
  constructor(private db: DatabaseService, private dataDir: string = getDataDir()) {}

  private getWorldStatePath(campaignId: string): string {
    return path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: path-join-resolve-traversal -- campaignId is UUID-validated at route layer
  }

  insertMoment(campaignId: string, input: IpMomentInput): IpMomentRow {
    if (!VALID_PLAYSTYLES.has(input.playstyle)) {
      throw new ValidationError('playstyle must be one of: warrior, socializer, explorer, roleplayer');
    }
    if (!VALID_TIERS.has(input.tier)) {
      throw new ValidationError('tier must be one of: 10, 20, 30, 40, 50, 60, 70, 80');
    }
    if (typeof input.note !== 'string' || input.note.length === 0 || input.note.length > 500) {
      throw new ValidationError('note must be a non-empty string of at most 500 characters');
    }

    const id = randomUUID();
    const now = new Date().toISOString();
    this.db.getDatabase().prepare(`
      INSERT INTO ip_session_moments (id, campaign_id, session_id, playstyle, tier, note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, campaignId, input.session_id, input.playstyle, input.tier, input.note, now);

    return this.db.getDatabase()
      .prepare('SELECT * FROM ip_session_moments WHERE id = ?')
      .get(id) as IpMomentRow;
  }

  getMoments(campaignId: string, sessionId: string): IpMomentRow[] {
    return this.db.getDatabase()
      .prepare('SELECT * FROM ip_session_moments WHERE campaign_id = ? AND session_id = ? ORDER BY created_at ASC')
      .all(campaignId, sessionId) as IpMomentRow[];
  }

  async recordAward(campaignId: string, sessionId: string, award: IpAwardInput): Promise<void> {
    let newBalance = 0;
    this.db.getDatabase().transaction(() => {
      const row = this.db.getDatabase()
        .prepare('SELECT data FROM characters WHERE campaign_id = ?')
        .get(campaignId) as { data: string } | undefined;
      if (!row) throw new NotFoundError('No character for campaign');

      const charData = JSON.parse(row.data) as CyberpunkCharacter;
      const currentIp = charData.ip ?? 0;
      newBalance = currentIp + award.total_ip;

      this.db.getDatabase().prepare(`
        INSERT INTO ip_history (id, campaign_id, session_id, type, warrior_ip, socializer_ip, explorer_ip, roleplayer_ip, group_ip, total_ip, notes, created_at)
        VALUES (?, ?, ?, 'earn', ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        randomUUID(), campaignId, sessionId,
        award.warrior_ip ?? null, award.socializer_ip ?? null,
        award.explorer_ip ?? null, award.roleplayer_ip ?? null,
        award.group_ip ?? null, award.total_ip,
        award.notes ?? null, new Date().toISOString()
      );

      charData.ip = newBalance;
      this.db.getDatabase()
        .prepare('UPDATE characters SET data = json(?) WHERE campaign_id = ?')
        .run(JSON.stringify(charData), campaignId);
    })();

    await updateJson<WorldState>(this.getWorldStatePath(campaignId), (state) => {
      if (state.character) state.character.ip = newBalance;
      return state;
    }, WS_DEFAULT, this.dataDir);
  }

  async recordSpend(campaignId: string, data: IpSpendInput): Promise<void> {
    let newBalance = 0;
    this.db.getDatabase().transaction(() => {
      const row = this.db.getDatabase()
        .prepare('SELECT data FROM characters WHERE campaign_id = ?')
        .get(campaignId) as { data: string } | undefined;
      if (!row) throw new NotFoundError('No character for campaign');

      const charData = JSON.parse(row.data) as CyberpunkCharacter;
      const currentIp = charData.ip ?? 0;

      if (currentIp < data.cost) throw new ValidationError('Insufficient IP balance');

      if (data.skill_level_to != null && data.skill_level_to > 10) {
        throw new ValidationError('Skill level cannot exceed 10');
      }

      if (data.role_ability_rank_to != null && data.role_ability_rank_to > 10) {
        throw new ValidationError('Role ability rank cannot exceed 10');
      }

      this.db.getDatabase().prepare(`
        INSERT INTO ip_history (id, campaign_id, session_id, type, total_ip, skill_name, skill_level_from, skill_level_to, notes, created_at)
        VALUES (?, ?, NULL, 'spend', ?, ?, ?, ?, ?, ?)
      `).run(
        randomUUID(), campaignId,
        -data.cost,
        data.skill_name ?? null, data.skill_level_from ?? null,
        data.skill_level_to ?? null, data.notes ?? null,
        new Date().toISOString()
      );

      newBalance = currentIp - data.cost;
      charData.ip = newBalance;

      if (data.skill_name && data.skill_level_to != null) {
        const skills = charData.skills ?? [];
        const existing = skills.find((s: CharacterSkill) => s.name === data.skill_name);
        if (existing) {
          existing.level = data.skill_level_to;
        } else {
          skills.push({ name: data.skill_name, level: data.skill_level_to, stat: data.skill_stat ?? '' });
          charData.skills = skills;
        }
      }

      if (data.role_ability_rank_to != null) {
        charData.role_ability_rank = data.role_ability_rank_to;
      }

      this.db.getDatabase()
        .prepare('UPDATE characters SET data = json(?) WHERE campaign_id = ?')
        .run(JSON.stringify(charData), campaignId);
    })();

    await updateJson<WorldState>(this.getWorldStatePath(campaignId), (state) => {
      if (!state.character) return state;
      state.character.ip = newBalance;
      if (data.skill_name && data.skill_level_to != null) {
        const skills = state.character.skills ?? [];
        const existing = skills.find((s: CharacterSkill) => s.name === data.skill_name);
        if (existing) {
          existing.level = data.skill_level_to;
        } else {
          skills.push({ name: data.skill_name, level: data.skill_level_to, stat: data.skill_stat ?? '' });
          state.character.skills = skills;
        }
      }
      if (data.role_ability_rank_to != null) {
        state.character.role_ability_rank = data.role_ability_rank_to;
      }
      return state;
    }, WS_DEFAULT, this.dataDir);
  }

  getHistory(campaignId: string, limit = 50, offset = 0): IpHistoryRow[] {
    return this.db.getDatabase()
      .prepare('SELECT * FROM ip_history WHERE campaign_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?')
      .all(campaignId, limit, offset) as IpHistoryRow[];
  }

  getLifetimeEarned(campaignId: string): number {
    const result = this.db.getDatabase()
      .prepare("SELECT COALESCE(SUM(total_ip), 0) AS total FROM ip_history WHERE campaign_id = ? AND type = 'earn'")
      .get(campaignId) as { total: number };
    return result.total;
  }
}
