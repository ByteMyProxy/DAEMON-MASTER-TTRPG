import { randomUUID } from 'crypto';
import type { DatabaseService } from '../database/sqlite.js';
import { withoutMarkdownFence, type LLMClient } from '../llm/LLMClient.js';
import { tableRules } from '../campaign/tableRules.js';
import type { GameDataService } from '../GameDataService.js';
import { ConflictError, ValidationError, NotFoundError, ServiceUnavailableError } from '../../../shared/errors.js';
import { validateNpcCreate, validateNpcUpdate, validateNpcRelation, validateNpcRelationUpdate, formatNpcValidationErrors } from './npc-schema.js';
import { CYBERPUNK_ROLES } from '../../../shared/types/character.js';
import { blockCatalog } from '../blockCatalog.js';
import { STAT_BLOCK_ERRORS, npcTemplates, readNpcBlock, templateNamed, type NpcBlock } from '../../../shared/combat/statBlocks.js';
import { NPC_ROLE_ERRORS, npcRoleForGM, readNpcRole, type NpcRole } from '../../../shared/data/npcRole.js';

export interface NpcRow extends NpcRole {
  id: string;
  campaign_id: string;
  name: string;
  relationship: 'friendly' | 'neutral' | 'hostile' | 'allied' | 'enemy';
  attitude_score: number;
  organization: string | null;
  position: string | null;
  first_met: string;
  last_interaction: string | null;
  backstory: string | null;
  personality_traits: string[];
  plot_hooks: string[];
  favors_owed: number;
  notes: string | null;
  stats: Record<string, number> | null;
  skills: Record<string, number> | null;
  created_by: 'ai' | 'player' | 'manual';
  ai_generated_at: string | null;
  tags: string[];
  pinned: boolean;
  /** #634: what is kept of the stat block they were made from. */
  stat_block: NpcBlock | null;
  /** #504: a fan of the campaign's character. */
  fan: boolean;
  created_at: string;
}

export interface NpcRelationRow {
  id: string;
  campaign_id: string;
  source_npc_id: string;
  target_npc_id: string | null;
  target_label: string | null;
  relation_type: string;
  attitude_score: number;
  description: string | null;
  visibility: 'public' | 'private';
  pinned: boolean;
  created_at: string;
}

export interface NpcInteractionRow {
  id: string;
  npc_id: string;
  campaign_id: string;
  session_id: string | null;
  summary: string;
  created_at: string;
}

export interface NpcGMSummary {
  name: string;
  /** The job in words (`position`). */
  role: string | null;
  role_ability?: ReturnType<typeof npcRoleForGM>;
  relationship: string;
  organization: string | null;
  notes: string | null;
  favors_owed: number;
  pending_pipeline_count: number;
  /** #504: only of a fan of the character. */
  fan?: true;
}

function parseJsonField<T>(raw: string | null, fallback: T): T {
  if (raw == null) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

function rowToNpc(row: Record<string, unknown>): NpcRow {
  return {
    ...row,
    personality_traits: parseJsonField(row.personality_traits as string | null, []),
    plot_hooks: parseJsonField(row.plot_hooks as string | null, []),
    tags: parseJsonField(row.tags as string | null, []),
    stats: parseJsonField(row.stats as string | null, null),
    skills: parseJsonField(row.skills as string | null, null),
    pinned: (row.pinned as number) === 1,
    fan: row.fan === 1,
    stat_block: readNpcBlock(row.stat_block),
  } as unknown as NpcRow;
}

function rowToRelation(row: Record<string, unknown>): NpcRelationRow {
  return { ...row, pinned: (row.pinned as number) === 1 } as NpcRelationRow;
}

export class NpcService {
  constructor(
    private db: DatabaseService,
    private llmClient?: LLMClient,
    private gameDataService?: GameDataService,
  ) {}

  list(campaignId: string, opts?: {
    search?: string;
    relationship?: string;
    pinned?: boolean;
    org?: string;
  }): NpcRow[] {
    const db = this.db.getDatabase();
    const { search, relationship, pinned, org } = opts ?? {};

    if (search) {
      // FTS5 MATCH literal: wrap in double-quotes, escape embedded quotes to prevent FTS5 injection
      const sanitized = '"' + search.replace(/"/g, '""') + '"*';
      const rows = db.prepare(`
        SELECT npcs.* FROM npcs
        JOIN npcs_fts ON npcs.rowid = npcs_fts.rowid
        WHERE npcs.campaign_id = ? AND npcs_fts MATCH ?
        ORDER BY npcs.last_interaction DESC NULLS LAST
      `).all(campaignId, sanitized) as Record<string, unknown>[];
      return rows.map(rowToNpc);
    }

    const conditions: string[] = ['campaign_id = ?'];
    const params: unknown[] = [campaignId];

    if (relationship) { conditions.push('relationship = ?'); params.push(relationship); }
    if (pinned !== undefined) { conditions.push('pinned = ?'); params.push(pinned ? 1 : 0); }
    if (org) { conditions.push('organization = ?'); params.push(org); }

    const rows = db.prepare(
      `SELECT * FROM npcs WHERE ${conditions.join(' AND ')} ORDER BY last_interaction DESC NULLS LAST, created_at DESC`
    ).all(...params) as Record<string, unknown>[];
    return rows.map(rowToNpc);
  }

  get(campaignId: string, npcId: string): NpcRow {
    const row = this.db.getDatabase()
      .prepare('SELECT * FROM npcs WHERE id = ? AND campaign_id = ?')
      .get(npcId, campaignId) as Record<string, unknown> | undefined;
    if (!row) throw new NotFoundError('NPC not found');
    return rowToNpc(row);
  }

  private static stripHtml(value: string): string {
    return value.replace(/<[^>]*>/g, '');
  }

  private static stripHtmlArray(values: string[]): string[] {
    return values.map((v) => NpcService.stripHtml(v));
  }

  create(campaignId: string, data: Record<string, unknown>): NpcRow {
    if (!validateNpcCreate(data)) {
      throw new ValidationError(formatNpcValidationErrors(validateNpcCreate.errors));
    }
    const block = data.from_block === undefined ? null : this.fromBlock(data);
    if (data.role_ability_rank != null && data.role == null) throw new ValidationError(NPC_ROLE_ERRORS.NO_ROLE);
    const own = block ? { stats: block.row.stats, skills: block.row.skills, role: block.role, role_ability_rank: block.role_ability_rank } : data;
    const id = randomUUID();
    const now = new Date().toISOString();
    // Strip HTML from all user-supplied text fields before persisting (defense against stored XSS)
    if (typeof data['name'] === 'string') data['name'] = NpcService.stripHtml(data['name']);
    if (typeof data['notes'] === 'string') data['notes'] = NpcService.stripHtml(data['notes']);
    if (typeof data['backstory'] === 'string') data['backstory'] = NpcService.stripHtml(data['backstory']);
    if (typeof data['position'] === 'string') data['position'] = NpcService.stripHtml(data['position']);
    if (typeof data['organization'] === 'string') data['organization'] = NpcService.stripHtml(data['organization']);
    if (Array.isArray(data['personality_traits'])) {
      data['personality_traits'] = NpcService.stripHtmlArray(data['personality_traits'] as string[]);
    }
    const db = this.db.getDatabase();
    db.prepare(`
      INSERT INTO npcs (
        id, campaign_id, name, relationship, attitude_score, organization, position,
        first_met, last_interaction, backstory, personality_traits, plot_hooks,
        favors_owed, notes, stats, skills, created_by, ai_generated_at, tags, pinned, role, role_ability_rank, stat_block, fan, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, campaignId,
      data.name,
      data.relationship ?? 'neutral',
      data.attitude_score ?? 0,
      data.organization ?? null,
      data.position ?? null,
      data.first_met,
      data.last_interaction ?? null,
      data.backstory ?? null,
      JSON.stringify(data.personality_traits ?? []),
      JSON.stringify(data.plot_hooks ?? []),
      data.favors_owed ?? 0,
      data.notes ?? null,
      JSON.stringify(own.stats ?? {}),
      JSON.stringify(own.skills ?? {}),
      data.created_by ?? 'manual',
      data.created_by === 'ai' ? now : null,
      JSON.stringify(data.tags ?? []),
      data.pinned ? 1 : 0,
      own.role ?? null,
      own.role_ability_rank ?? null,
      block && JSON.stringify(block.keep),
      data.fan === true ? 1 : 0,
      now,
      now,
    );
    return this.get(campaignId, id);
  }

  /** #634: the stat block a new NPC is made from; its numbers are the only ones. */
  private fromBlock(data: Record<string, unknown>) {
    if ([data.stats, data.skills, data.role, data.role_ability_rank].some((v) => v != null)) throw new ValidationError(STAT_BLOCK_ERRORS.TYPED);
    const block = this.gameDataService && templateNamed(npcTemplates(blockCatalog(this.gameDataService)), data.from_block as string);
    if (!block) throw new ConflictError(STAT_BLOCK_ERRORS.UNKNOWN);
    return block;
  }

  update(campaignId: string, npcId: string, data: Record<string, unknown>): NpcRow {
    const stored = this.get(campaignId, npcId); // throws NotFoundError if not found
    if (!validateNpcUpdate(data)) {
      throw new ValidationError(formatNpcValidationErrors(validateNpcUpdate.errors));
    }
    // #615: a rank belongs to its Role: another Role (or none) starts without one unless the same request brings it
    const role = data.role === undefined ? stored.role : data.role;
    if (role === null && data.role_ability_rank != null) throw new ValidationError(NPC_ROLE_ERRORS.NO_ROLE);
    if (role !== stored.role && data.role_ability_rank === undefined) data = { ...data, role_ability_rank: null };
    const sets: string[] = [];
    const params: unknown[] = [];
    // S1: allowlist defense-in-depth — Ajv schema is the primary guard, this prevents
    // column injection if schema drift ever introduces an unexpected key name
    const ALLOWED_NPC_COLUMNS = new Set([
      'name', 'relationship', 'attitude_score', 'organization', 'position',
      'first_met', 'last_interaction', 'backstory', 'personality_traits',
      'plot_hooks', 'favors_owed', 'notes', 'stats', 'skills', 'tags', 'pinned',
      'role', 'role_ability_rank', 'fan',
    ]);
    const jsonFields = new Set(['personality_traits', 'plot_hooks', 'tags', 'stats', 'skills']);
    for (const [key, val] of Object.entries(data)) {
      if (!ALLOWED_NPC_COLUMNS.has(key)) continue;
      if (key === 'pinned' || key === 'fan') {
        sets.push(`${key} = ?`); params.push(val ? 1 : 0);
      } else if (jsonFields.has(key)) {
        sets.push(`${key} = ?`); params.push(JSON.stringify(val));
      } else {
        sets.push(`${key} = ?`); params.push(val);
      }
    }
    if (sets.length === 0) return this.get(campaignId, npcId);
    sets.push('updated_at = ?');
    params.push(new Date().toISOString(), npcId, campaignId);
    this.db.getDatabase().prepare(
      `UPDATE npcs SET ${sets.join(', ')} WHERE id = ? AND campaign_id = ?`
    ).run(...params);
    return this.get(campaignId, npcId);
  }

  delete(campaignId: string, npcId: string): void {
    this.get(campaignId, npcId); // throws NotFoundError if not found
    this.db.getDatabase()
      .prepare('DELETE FROM npcs WHERE id = ? AND campaign_id = ?')
      .run(npcId, campaignId);
  }

  listRelations(campaignId: string, npcId: string): NpcRelationRow[] {
    this.get(campaignId, npcId);
    // Return both outgoing (source = this NPC) and incoming (target = this NPC) relations.
    // Incoming rows are reflected: source/target are swapped and target_label is set to the
    // originating NPC's name so the frontend can render them without any special handling.
    const rows = this.db.getDatabase().prepare(`
      SELECT id, campaign_id, source_npc_id, target_npc_id, target_label,
             relation_type, attitude_score, description, visibility, pinned, created_at
      FROM npc_relations
      WHERE source_npc_id = ? AND campaign_id = ?

      UNION ALL

      SELECT r.id, r.campaign_id,
             r.target_npc_id, r.source_npc_id, n.name,
             r.relation_type, r.attitude_score, r.description, r.visibility, r.pinned, r.created_at
      FROM npc_relations r
      JOIN npcs n ON n.id = r.source_npc_id AND n.campaign_id = r.campaign_id
      WHERE r.target_npc_id = ? AND r.campaign_id = ?

      ORDER BY pinned DESC, created_at DESC
    `).all(npcId, campaignId, npcId, campaignId) as Record<string, unknown>[];
    return rows.map(rowToRelation);
  }

  addRelation(campaignId: string, npcId: string, data: Record<string, unknown>): NpcRelationRow {
    this.get(campaignId, npcId);
    if (!validateNpcRelation(data)) {
      throw new ValidationError(formatNpcValidationErrors(validateNpcRelation.errors));
    }
    // Cross-campaign validation: verify target_npc_id belongs to same campaign
    if (data.target_npc_id) {
      const target = this.db.getDatabase()
        .prepare('SELECT id FROM npcs WHERE id = ? AND campaign_id = ?')
        .get(data.target_npc_id as string, campaignId);
      if (!target) throw new NotFoundError('Target NPC not found in this campaign');
    }
    const id = randomUUID();
    this.db.getDatabase().prepare(`
      INSERT INTO npc_relations (
        id, campaign_id, source_npc_id, target_npc_id, target_label,
        relation_type, attitude_score, description, visibility, pinned, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    `).run(
      id, campaignId, npcId,
      data.target_npc_id ?? null,
      data.target_label ?? null,
      data.relation_type,
      data.attitude_score ?? 0,
      data.description ?? null,
      data.visibility ?? 'public',
      data.pinned ? 1 : 0,
    );
    const row = this.db.getDatabase()
      .prepare('SELECT * FROM npc_relations WHERE id = ?')
      .get(id) as Record<string, unknown>;
    return rowToRelation(row);
  }

  updateRelation(campaignId: string, npcId: string, rid: string, data: Record<string, unknown>): NpcRelationRow {
    const existing = this.db.getDatabase()
      .prepare('SELECT * FROM npc_relations WHERE id = ? AND (source_npc_id = ? OR target_npc_id = ?) AND campaign_id = ?')
      .get(rid, npcId, npcId, campaignId);
    if (!existing) throw new NotFoundError('Relation not found');
    if (!validateNpcRelationUpdate(data)) {
      throw new ValidationError(formatNpcValidationErrors(validateNpcRelationUpdate.errors));
    }
    const sets: string[] = [];
    const params: unknown[] = [];
    // S1: allowlist defense-in-depth for relation columns
    const ALLOWED_RELATION_COLUMNS = new Set([
      'target_npc_id', 'target_label', 'relation_type', 'attitude_score',
      'description', 'visibility', 'pinned',
    ]);
    for (const [key, val] of Object.entries(data)) {
      if (!ALLOWED_RELATION_COLUMNS.has(key)) continue;
      if (key === 'pinned') { sets.push('pinned = ?'); params.push(val ? 1 : 0); }
      else { sets.push(`${key} = ?`); params.push(val); }
    }
    if (sets.length > 0) {
      params.push(rid, npcId, npcId, campaignId);
      this.db.getDatabase().prepare(
        `UPDATE npc_relations SET ${sets.join(', ')} WHERE id = ? AND (source_npc_id = ? OR target_npc_id = ?) AND campaign_id = ?`
      ).run(...params);
    }
    const row = this.db.getDatabase()
      .prepare('SELECT * FROM npc_relations WHERE id = ?')
      .get(rid) as Record<string, unknown>;
    return rowToRelation(row);
  }

  deleteRelation(campaignId: string, npcId: string, rid: string): void {
    const existing = this.db.getDatabase()
      .prepare('SELECT id FROM npc_relations WHERE id = ? AND (source_npc_id = ? OR target_npc_id = ?) AND campaign_id = ?')
      .get(rid, npcId, npcId, campaignId);
    if (!existing) throw new NotFoundError('Relation not found');
    this.db.getDatabase()
      .prepare('DELETE FROM npc_relations WHERE id = ?')
      .run(rid);
  }

  addInteraction(campaignId: string, npcId: string, data: { summary: string; sessionId?: string }): NpcInteractionRow {
    this.get(campaignId, npcId);
    if (!data.summary || data.summary.length > 1000) {
      throw new ValidationError('summary is required and must be <= 1000 characters');
    }
    const id = randomUUID();
    const db = this.db.getDatabase();
    db.prepare(`
      INSERT INTO npc_interactions (id, npc_id, campaign_id, session_id, summary, created_at)
      VALUES (?, ?, ?, ?, ?, datetime('now'))
    `).run(id, npcId, campaignId, data.sessionId ?? null, data.summary);
    // Update last_interaction timestamp
    db.prepare('UPDATE npcs SET last_interaction = datetime(\'now\') WHERE id = ? AND campaign_id = ?')
      .run(npcId, campaignId);
    return db.prepare('SELECT * FROM npc_interactions WHERE id = ?').get(id) as NpcInteractionRow;
  }

  listInteractions(campaignId: string, npcId: string): NpcInteractionRow[] {
    this.get(campaignId, npcId);
    const rows = this.db.getDatabase()
      .prepare('SELECT * FROM npc_interactions WHERE npc_id = ? AND campaign_id = ? ORDER BY created_at DESC')
      .all(npcId, campaignId) as NpcInteractionRow[];
    return rows;
  }

  updateInteraction(campaignId: string, npcId: string, interactionId: string, summary: string): NpcInteractionRow {
    this.get(campaignId, npcId);
    if (!summary || summary.trim().length === 0 || summary.length > 1000) {
      throw new ValidationError('summary is required and must be <= 1000 characters');
    }
    const db = this.db.getDatabase();
    const result = db
      .prepare('UPDATE npc_interactions SET summary = ? WHERE id = ? AND npc_id = ? AND campaign_id = ?')
      .run(summary.trim(), interactionId, npcId, campaignId);
    if (result.changes === 0) throw new NotFoundError('Interaction not found');
    return db.prepare('SELECT * FROM npc_interactions WHERE id = ?').get(interactionId) as NpcInteractionRow;
  }

  deleteInteraction(campaignId: string, npcId: string, interactionId: string): void {
    this.get(campaignId, npcId);
    const result = this.db.getDatabase()
      .prepare('DELETE FROM npc_interactions WHERE id = ? AND npc_id = ? AND campaign_id = ?')
      .run(interactionId, npcId, campaignId);
    if (result.changes === 0) throw new NotFoundError('Interaction not found');
  }

  getNpcNames(campaignId: string): Array<{ id: string; name: string }> {
    return this.db.getDatabase()
      .prepare('SELECT id, name FROM npcs WHERE campaign_id = ? ORDER BY name')
      .all(campaignId) as Array<{ id: string; name: string }>;
  }

  listForGMContext(campaignId: string): NpcGMSummary[] {
    const rows = this.db.getDatabase().prepare(`
      SELECT
        n.name,
        n.position AS job,
        n.role,
        n.role_ability_rank,
        n.relationship,
        n.organization,
        SUBSTR(n.notes, 1, 200) AS notes,
        n.favors_owed,
        n.fan,
        COUNT(CASE WHEN ci.resolved_at IS NULL AND ci.attributed_npc_id = n.id THEN 1 END) AS pending_pipeline_count
      FROM npcs n
      LEFT JOIN campaign_intel ci ON ci.attributed_npc_id = n.id AND ci.campaign_id = n.campaign_id
      WHERE n.campaign_id = ?
      GROUP BY n.id
      ORDER BY n.pinned DESC, n.last_interaction DESC NULLS LAST
      LIMIT 25
    `).all(campaignId) as Array<Omit<NpcGMSummary, 'role' | 'role_ability' | 'fan'> & NpcRole & { job: string | null; fan: number }>;
    return rows.map(({ job, role, role_ability_rank, fan, ...row }) => {
      const ability = npcRoleForGM({ role, role_ability_rank });
      return { ...row, role: job, ...(ability ? { role_ability: ability } : {}), ...(fan === 1 ? { fan: true as const } : {}) };
    });
  }

  async aiCreate(campaignId: string, prompt: string): Promise<NpcRow> {
    return this.create(campaignId, await this.aiPreview(campaignId, prompt));
  }

  async aiPreview(campaignId: string, prompt: string): Promise<Record<string, unknown>> {
    if (!this.llmClient) {
      throw new ServiceUnavailableError('LLM client not available');
    }
    const systemPrompt = [
      'You are a Cyberpunk Red GM generating an NPC.',
      'Return ONLY valid JSON with these fields:',
      '{ name, relationship, organization, position, backstory, personality_traits[], notes, stats?, role?, role_ability_rank? }',
      `position is their job in words. role only when they have one of the ten Roles: ${CYBERPUNK_ROLES.join(', ')}; role_ability_rank is then their rank, 1 to 10. Leave both out for everybody else.`,
      'relationship must be one of: friendly, neutral, hostile, allied, enemy.',
      'personality_traits: max 3 items, each under 50 characters (short phrases only).',
      'No prose. No markdown. No code fences.',
      tableRules(this.db, campaignId), // #643
    ].join(' ');
    let raw: string;
    try {
      const response = await this.llmClient.complete(systemPrompt, prompt);
      raw = response.text;
    } catch {
      throw new ValidationError('LLM request failed'); // fixed: the error can hold what the CLI printed
    }
    let parsed: unknown;
    try {
      const cleaned = withoutMarkdownFence(raw.trim());
      try {
        parsed = JSON.parse(cleaned);
      } catch {
        const start = cleaned.indexOf('{');
        const end = cleaned.lastIndexOf('}');
        if (start !== -1 && end > start) {
          parsed = JSON.parse(cleaned.slice(start, end + 1));
        } else {
          throw new Error('no JSON object found');
        }
      }
    } catch {
      throw new ValidationError('AI returned invalid JSON');
    }
    const answer = parsed as Record<string, unknown> | null;
    const dataWithDefaults = {
      first_met: new Date().toISOString().split('T')[0],
      relationship: 'neutral',
      ...answer,
      ...readNpcRole(answer?.['role'], answer?.['role_ability_rank']),
      fan: false, // #504: nobody new has been won
      created_by: 'ai',
    } as Record<string, unknown>;

    // LLMs routinely write longer trait strings than the schema takes, nest skills in stats, or use other values than numbers.
    if (Array.isArray(dataWithDefaults['personality_traits'])) {
      dataWithDefaults['personality_traits'] = (dataWithDefaults['personality_traits'] as unknown[])
        .filter((t) => typeof t === 'string')
        .map((t) => (t as string).slice(0, 50))
        .slice(0, 10);
    }
    if (Array.isArray(dataWithDefaults['plot_hooks'])) {
      dataWithDefaults['plot_hooks'] = (dataWithDefaults['plot_hooks'] as unknown[])
        .filter((t) => typeof t === 'string')
        .map((t) => (t as string).slice(0, 200))
        .slice(0, 20);
    }
    if (Array.isArray(dataWithDefaults['tags'])) {
      dataWithDefaults['tags'] = (dataWithDefaults['tags'] as unknown[])
        .filter((t) => typeof t === 'string')
        .map((t) => (t as string).slice(0, 50))
        .slice(0, 20);
    }
    for (const field of ['stats', 'skills'] as const) {
      const obj = dataWithDefaults[field];
      if (obj !== null && typeof obj === 'object' && !Array.isArray(obj)) {
        const filtered: Record<string, number> = {};
        for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
          if (typeof v === 'number' && Number.isFinite(v)) filtered[k] = v;
        }
        dataWithDefaults[field] = Object.keys(filtered).length > 0 ? filtered : null;
      } else if (obj !== undefined && obj !== null) {
        dataWithDefaults[field] = null;
      }
    }
    if (!validateNpcCreate(dataWithDefaults)) {
      throw new ValidationError('AI response failed validation: ' + formatNpcValidationErrors(validateNpcCreate.errors));
    }
    const TEXT_FIELDS = ['name', 'backstory', 'notes', 'organization', 'position'] as const;
    const sanitizeTarget = dataWithDefaults as unknown as Record<string, unknown>;
    for (const field of TEXT_FIELDS) {
      if (typeof sanitizeTarget[field] === 'string') {
        sanitizeTarget[field] = (sanitizeTarget[field] as string).replace(/<[^>]*>/g, '');
      }
    }
    return dataWithDefaults;
  }
}
