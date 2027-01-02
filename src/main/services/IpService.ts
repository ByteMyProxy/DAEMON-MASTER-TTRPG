import path from 'path';
import { randomUUID } from 'crypto';
import type { DatabaseService } from './database/sqlite.js';
import type { CyberpunkCharacter, CyberpunkRole, CharacterSkill } from '../../shared/types/character.js';
import type { WorldState } from '../../shared/types/session.js';
import { ConflictError, ValidationError, NotFoundError } from '../../shared/errors.js';
import { IP_AWARD_ERRORS, isIpPlaystyle, isIpStep, type IpAward, type IpPlaystyle } from '../../shared/rules/ipAward.js';
import type { EconomyRow } from '../../shared/types/gamedata.js';
import { copyRoleRanks, newRoleProblem, readRoleRanks, ROLE_RANK_ERRORS, storeRoleRanks, withRank } from '../../shared/rules/roleRanks.js';
import { followRank, readLiving } from '../../shared/rules/living.js';
import { updateJson } from '../utils/json.js';
import { getDataDir } from '../utils/dataDir.js';
import {
  MAX_IMPROVEMENT_LEVEL, SKILL_PRICE_UNKNOWN, normSkillName, buildSpecialisedName, parseSpecialised, isSpecialisationBase, skillIpCost, roleIpCost,
} from '../../shared/rules/improvement.js';
import type { CatalogSkillEntry } from '../../shared/rules/improvement.js';

const WS_DEFAULT: WorldState = {
  character: null,
  npcs: [],
  locations: [],
  facts: [],
  reputation: { base: 0, faction_modifiers: {} },
  corpo_heat: { level: 0, decay: 0.1, sources: [] },
};

export interface IpMomentRow {
  id: string;
  campaign_id: string;
  session_id: string;
  playstyle: IpPlaystyle;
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

export interface IpSpendInput {
  cost: number;
  skill_name?: string;
  skill_stat?: string;
  skill_level_from?: number;
  skill_level_to?: number;
  role_ability_rank_to?: number;
  /** #503: which Role is raised; absent: the current one. */
  role?: CyberpunkRole;
  /** #503: buys Rank 1 of this Role, the current one from then on. */
  new_role?: CyberpunkRole;
  notes?: string;
}

const MAX_SKILLS = 100;

/** Fixed texts for skills learned per specialty (#496). */
export const SPECIALTY_ERRORS = {
  CHOOSE: 'Choose a specialisation',
  NAME_FIRST: 'Name this skill first: it is learned per specialty',
  NOT_FOUND: 'No such skill without a specialty',
  INVALID: 'Choose a valid specialty that the character does not have yet',
} as const;

/** Stored skill levels / role ranks that can still be raised by one. */
function isStoredLevel(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < MAX_IMPROVEMENT_LEVEL;
}

/** Stored skill whose name matches by `normSkillName`; null entries and non-string names skipped. */
function findSkill(skills: unknown[], name: string): { name: string; level?: unknown; stat?: unknown } | undefined {
  const key = normSkillName(name);
  return skills.find((s): s is { name: string } =>
    !!s && typeof s === 'object' && typeof (s as { name?: unknown }).name === 'string'
    && normSkillName((s as { name: string }).name) === key) as { name: string; level?: unknown; stat?: unknown } | undefined;
}

export interface IpServiceOptions {
  dataDir?: string;
  /** Catalog lookup (exact name or `Base (Specialisation)`); required so costs never fall back silently. */
  resolveSkill: (name: string) => CatalogSkillEntry | undefined;
  /** #617: a higher Teamwork rank improves the corporate home; none = it stays. */
  economy?: () => readonly EconomyRow[];
}

export class IpService {
  private dataDir: string;
  private resolveSkill: (name: string) => CatalogSkillEntry | undefined;
  private economy: () => readonly EconomyRow[];

  constructor(private db: DatabaseService, opts: IpServiceOptions) {
    if (!opts || typeof opts.resolveSkill !== 'function') {
      throw new TypeError('IpService requires a resolveSkill function');
    }
    this.dataDir = opts.dataDir ?? getDataDir();
    this.resolveSkill = opts.resolveSkill;
    this.economy = opts.economy ?? (() => []);
  }

  private getWorldStatePath(campaignId: string): string {
    return path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: path-join-resolve-traversal -- campaignId is UUID-validated at route layer
  }

  insertMoment(campaignId: string, input: IpMomentInput): IpMomentRow {
    if (!isIpPlaystyle(input.playstyle)) {
      throw new ValidationError('playstyle must be one of: warrior, socializer, explorer, roleplayer');
    }
    if (!isIpStep(input.tier)) {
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

  /** One award per session of this campaign (#628). */
  async recordAward(campaignId: string, sessionId: string, award: IpAward, notes?: string): Promise<void> {
    let newBalance = 0;
    this.db.getDatabase().transaction(() => {
      const own = this.db.getDatabase().prepare('SELECT 1 FROM sessions WHERE id = ? AND campaign_id = ?').get(sessionId, campaignId);
      if (!own) throw new NotFoundError('Session');
      const row = this.db.getDatabase()
        .prepare('SELECT data FROM characters WHERE campaign_id = ?')
        .get(campaignId) as { data: string } | undefined;
      if (!row) throw new NotFoundError('Campaign character');

      const paid = this.db.getDatabase()
        .prepare("SELECT 1 FROM ip_history WHERE campaign_id = ? AND session_id = ? AND type = 'earn'").get(campaignId, sessionId);
      if (paid) throw new ConflictError(IP_AWARD_ERRORS.AWARDED);

      const charData = JSON.parse(row.data) as CyberpunkCharacter;
      const currentIp = charData.ip ?? 0;
      newBalance = currentIp + award.total;

      this.db.getDatabase().prepare(`
        INSERT INTO ip_history (id, campaign_id, session_id, type, warrior_ip, socializer_ip, explorer_ip, roleplayer_ip, group_ip, total_ip, notes, created_at)
        VALUES (?, ?, ?, 'earn', ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        randomUUID(), campaignId, sessionId,
        award.columns.warrior_ip ?? null, award.columns.socializer_ip ?? null,
        award.columns.explorer_ip ?? null, award.columns.roleplayer_ip ?? null,
        award.columns.group_ip ?? null, award.total,
        notes ?? null, new Date().toISOString()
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
    const isSkillSpend = data.skill_name !== undefined;
    const isRoleSpend = data.role_ability_rank_to !== undefined;
    if ([isSkillSpend, isRoleSpend, data.new_role !== undefined].filter(Boolean).length !== 1) {
      throw new ValidationError('Specify exactly one of skill_name, role_ability_rank_to or new_role');
    }

    let newBalance = 0;
    // Skill outcome shared with the world-state mirror (canonical stored name, new level, stat for a push).
    let skillUpdate: { name: string; level: number; stat: string } | null = null;
    let raised = false;

    this.db.getDatabase().transaction(() => {
      const row = this.db.getDatabase()
        .prepare('SELECT data FROM characters WHERE campaign_id = ?')
        .get(campaignId) as { data: string } | undefined;
      if (!row) throw new NotFoundError('Campaign character');

      const charData = JSON.parse(row.data) as CyberpunkCharacter;
      const currentIp = charData.ip ?? 0;
      let expected: number;
      let levelFrom: number | null = null;
      let levelTo: number | null = null;

      if (isSkillSpend) {
        const skills: unknown[] = Array.isArray(charData.skills) ? charData.skills : [];
        const trimmed = String(data.skill_name).trim();
        const parsed = parseSpecialised(trimmed);
        const cat = this.resolveSkill(trimmed);
        const canonicalNew = parsed ? `${parsed.base} (${parsed.spec})` : cat?.name ?? trimmed;
        const existing = findSkill(skills, canonicalNew);
        if (existing && isSpecialisationBase(existing.name)) throw new ValidationError(SPECIALTY_ERRORS.NAME_FIRST);
        if (!existing) {
          if (!cat) throw new ValidationError('Unknown skill');
          if (isSpecialisationBase(canonicalNew)) throw new ValidationError(SPECIALTY_ERRORS.CHOOSE);
          if (skills.length >= MAX_SKILLS) throw new ValidationError('Too many skills');
        }
        const canonical = existing?.name ?? canonicalNew;
        const from = existing ? existing.level ?? 0 : 0;
        if (from === MAX_IMPROVEMENT_LEVEL) throw new ValidationError('Skill is at maximum level');
        if (!isStoredLevel(from)) throw new ValidationError('Stored level is invalid');
        if (data.skill_level_from !== from || data.skill_level_to !== from + 1) {
          throw new ValidationError('Skill level must rise from the stored level to the next level');
        }
        const priced = this.resolveSkill(canonical);
        if (!priced) throw new ConflictError(SKILL_PRICE_UNKNOWN);
        expected = skillIpCost(from + 1, priced.mult);
        levelFrom = from;
        levelTo = from + 1;
        skillUpdate = {
          name: canonical,
          level: from + 1,
          stat: existing ? (typeof existing.stat === 'string' ? existing.stat : '') : cat!.stat,
        };
        if (existing) {
          existing.level = from + 1;
        } else {
          skills.push({ name: canonical, level: from + 1, stat: cat!.stat });
        }
        charData.skills = skills as CharacterSkill[];
      } else {
        const ranks = readRoleRanks(charData);
        const current = ranks.at(-1);
        if (!current) throw new ConflictError(ROLE_RANK_ERRORS.NOT_SET); // #501: never counted from 0
        let [role, rank] = [data.new_role, 0];
        if (role !== undefined) {
          const problem = newRoleProblem(ranks, role); // #503: the newest Role first
          if (problem !== null) throw new ValidationError(problem);
        } else {
          const own = data.role === undefined ? current : ranks.find((r) => r.role === data.role);
          if (!own) throw new ValidationError(ROLE_RANK_ERRORS.NOT_OWNED);
          [role, rank] = [own.role, own.gains.length];
          if (rank === MAX_IMPROVEMENT_LEVEL) throw new ValidationError('Role Ability is at maximum rank');
          if (data.role_ability_rank_to !== rank + 1) {
            throw new ValidationError('Role Ability rank must rise from the stored rank to the next rank');
          }
        }
        expected = roleIpCost(rank + 1);
        raised = true;
        storeRoleRanks(charData, withRank(ranks, role, rank + 1));
        const living = followRank(readLiving(charData.living), charData, this.economy());
        if (living) charData.living = living;
      }

      if (data.cost !== expected) throw new ValidationError('cost does not match the rule cost');
      if (currentIp < expected) throw new ValidationError('Insufficient IP balance');

      this.db.getDatabase().prepare(`
        INSERT INTO ip_history (id, campaign_id, session_id, type, total_ip, skill_name, skill_level_from, skill_level_to, notes, created_at)
        VALUES (?, ?, NULL, 'spend', ?, ?, ?, ?, ?, ?)
      `).run(
        randomUUID(), campaignId,
        -expected,
        skillUpdate?.name ?? null, levelFrom, levelTo,
        data.notes ?? null,
        new Date().toISOString()
      );

      newBalance = currentIp - expected;
      charData.ip = newBalance;

      this.db.getDatabase()
        .prepare('UPDATE characters SET data = json(?), role = COALESCE(?, role) WHERE campaign_id = ?')
        .run(JSON.stringify(charData), data.new_role ?? null, campaignId);
    })();

    await updateJson<WorldState>(this.getWorldStatePath(campaignId), (state) => {
      if (!state.character) return state;
      state.character.ip = newBalance;
      if (skillUpdate) {
        const skills: unknown[] = Array.isArray(state.character.skills) ? state.character.skills : [];
        const existing = findSkill(skills, skillUpdate.name);
        if (existing) {
          existing.level = skillUpdate.level;
        } else {
          skills.push({ name: skillUpdate.name, level: skillUpdate.level, stat: skillUpdate.stat });
        }
        state.character.skills = skills as CharacterSkill[];
      }
      if (raised) {
        // As it is now: a month may have been settled while this write waited for the file
        const row = this.db.getDatabase().prepare('SELECT data FROM characters WHERE campaign_id = ?').get(campaignId) as { data: string } | undefined;
        const now = row ? JSON.parse(row.data) as { living?: unknown } : undefined;
        if (now) copyRoleRanks(now, state.character);
        const living = now && readLiving(now.living);
        if (living) state.character.living = living;
      }
      return state;
    }, WS_DEFAULT, this.dataDir);
  }

  /** #496: gives a stored bare skill (`Science`) its specialty. Free; level and STAT stay as they are. */
  async nameSkill(campaignId: string, skillName: string, specialisation: string): Promise<void> {
    if (!isSpecialisationBase(skillName)) throw new ValidationError(SPECIALTY_ERRORS.NOT_FOUND);
    let name = '';
    const conn = this.db.getDatabase();
    conn.transaction(() => {
      const row = conn.prepare('SELECT data FROM characters WHERE campaign_id = ?').get(campaignId) as { data: string } | undefined;
      if (!row) throw new NotFoundError('Campaign character');
      const charData = JSON.parse(row.data) as CyberpunkCharacter;
      const skills: unknown[] = Array.isArray(charData.skills) ? charData.skills : [];
      const stored = findSkill(skills, skillName);
      if (!stored) throw new ValidationError(SPECIALTY_ERRORS.NOT_FOUND);
      const built = buildSpecialisedName(skillName.trim(), specialisation, skills);
      if (!built) throw new ValidationError(SPECIALTY_ERRORS.INVALID);
      name = stored.name = built;
      conn.prepare('UPDATE characters SET data = json(?) WHERE campaign_id = ?').run(JSON.stringify(charData), campaignId);
    })();

    await updateJson<WorldState>(this.getWorldStatePath(campaignId), (state) => {
      const skills: unknown[] = Array.isArray(state.character?.skills) ? state.character.skills : [];
      const stored = findSkill(skills, skillName);
      if (stored && !findSkill(skills, name)) stored.name = name;
      return state;
    }, WS_DEFAULT, this.dataDir);
  }

  getHistory(campaignId: string, limit = 50, offset = 0): IpHistoryRow[] {
    return this.db.getDatabase()
      .prepare('SELECT * FROM ip_history WHERE campaign_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?')
      .all(campaignId, limit, offset) as IpHistoryRow[];
  }

  /** The sessions that have their award (#628). */
  getAwardedSessions(campaignId: string): string[] {
    const rows = this.db.getDatabase()
      .prepare("SELECT DISTINCT session_id FROM ip_history WHERE campaign_id = ? AND type = 'earn' AND session_id IS NOT NULL")
      .all(campaignId) as { session_id: string }[];
    return rows.map((r) => r.session_id);
  }

  getLifetimeEarned(campaignId: string): number {
    const result = this.db.getDatabase()
      .prepare("SELECT COALESCE(SUM(total_ip), 0) AS total FROM ip_history WHERE campaign_id = ? AND type = 'earn'")
      .get(campaignId) as { total: number };
    return result.total;
  }
}
