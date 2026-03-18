import { randomUUID } from 'crypto';
import type { DatabaseService } from '../database/sqlite.js';
import { ValidationError, NotFoundError } from '../../../shared/errors.js';
import { validateIntelCreate, formatIntelValidationErrors } from './intel-schema.js';

export interface IntelRow {
  id: string;
  campaign_id: string;
  source: 'netrun' | 'mission' | 'manual';
  source_ref: string | null;
  description: string;
  estimated_value: string | null;
  loot_type: string | null;
  hot: boolean;
  acquired_at: string;
  attributed_npc_id: string | null;
  attributed_at: string | null;
  resolved_at: string | null;
  created_at: string;
}

type IntelCreatePayload = {
  description: string;
  acquired_at: string;
  source?: string;
  source_ref?: string;
  estimated_value?: string;
  loot_type?: string;
  hot?: boolean;
};

function rowToIntel(row: Record<string, unknown>): IntelRow {
  return {
    ...row,
    hot: (row.hot as number) === 1,
  } as IntelRow;
}

export class IntelService {
  constructor(private db: DatabaseService) {}

  list(campaignId: string, opts?: {
    source?: string;
    attributed?: boolean;
    resolved?: boolean;
  }): IntelRow[] {
    const { source, attributed, resolved } = opts ?? {};
    const conditions: string[] = ['campaign_id = ?'];
    const params: unknown[] = [campaignId];

    if (source) { conditions.push('source = ?'); params.push(source); }
    if (attributed === true) { conditions.push('attributed_npc_id IS NOT NULL'); }
    if (attributed === false) { conditions.push('attributed_npc_id IS NULL'); }
    if (resolved === true) { conditions.push('resolved_at IS NOT NULL'); }
    if (resolved === false) { conditions.push('resolved_at IS NULL'); }

    const rows = this.db.getDatabase()
      .prepare(`SELECT * FROM campaign_intel WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC`)
      .all(...params) as Record<string, unknown>[];
    return rows.map(rowToIntel);
  }

  listUnattributed(campaignId: string): IntelRow[] {
    const rows = this.db.getDatabase()
      .prepare('SELECT * FROM campaign_intel WHERE campaign_id = ? AND attributed_npc_id IS NULL AND resolved_at IS NULL ORDER BY created_at DESC')
      .all(campaignId) as Record<string, unknown>[];
    return rows.map(rowToIntel);
  }

  listForNpc(campaignId: string, npcId: string): IntelRow[] {
    const rows = this.db.getDatabase()
      .prepare('SELECT * FROM campaign_intel WHERE campaign_id = ? AND attributed_npc_id = ? AND resolved_at IS NULL ORDER BY created_at DESC')
      .all(campaignId, npcId) as Record<string, unknown>[];
    return rows.map(rowToIntel);
  }

  create(campaignId: string, data: Record<string, unknown>): IntelRow {
    if (!validateIntelCreate(data)) {
      throw new ValidationError(formatIntelValidationErrors(validateIntelCreate.errors));
    }
    const id = randomUUID();
    this.db.getDatabase().prepare(`
      INSERT INTO campaign_intel (
        id, campaign_id, source, source_ref, description,
        estimated_value, loot_type, hot, acquired_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    `).run(
      id,
      campaignId,
      (data as IntelCreatePayload).source ?? 'manual',
      (data as IntelCreatePayload).source_ref ?? null,
      data.description,
      (data as IntelCreatePayload).estimated_value ?? null,
      (data as IntelCreatePayload).loot_type ?? null,
      (data as IntelCreatePayload).hot ? 1 : 0,
      data.acquired_at,
    );
    const row = this.db.getDatabase()
      .prepare('SELECT * FROM campaign_intel WHERE id = ?')
      .get(id) as Record<string, unknown>;
    return rowToIntel(row);
  }

  attributeToNpc(campaignId: string, intelId: string, npcId: string): IntelRow {
    // Validate intelId belongs to this campaign
    const intel = this.db.getDatabase()
      .prepare('SELECT * FROM campaign_intel WHERE id = ? AND campaign_id = ?')
      .get(intelId, campaignId) as Record<string, unknown> | undefined;
    if (!intel) throw new NotFoundError('Intel item not found');

    // Cross-campaign validation: verify npcId belongs to same campaign
    const npc = this.db.getDatabase()
      .prepare('SELECT id FROM npcs WHERE id = ? AND campaign_id = ?')
      .get(npcId, campaignId);
    if (!npc) throw new NotFoundError('NPC not found in this campaign');

    this.db.getDatabase().prepare(`
      UPDATE campaign_intel
      SET attributed_npc_id = ?, attributed_at = datetime('now')
      WHERE id = ? AND campaign_id = ?
    `).run(npcId, intelId, campaignId);

    const row = this.db.getDatabase()
      .prepare('SELECT * FROM campaign_intel WHERE id = ?')
      .get(intelId) as Record<string, unknown>;
    return rowToIntel(row);
  }

  unattribute(campaignId: string, intelId: string): IntelRow {
    const intel = this.db.getDatabase()
      .prepare('SELECT * FROM campaign_intel WHERE id = ? AND campaign_id = ?')
      .get(intelId, campaignId) as Record<string, unknown> | undefined;
    if (!intel) throw new NotFoundError('Intel item not found');

    this.db.getDatabase().prepare(`
      UPDATE campaign_intel
      SET attributed_npc_id = NULL, attributed_at = NULL
      WHERE id = ? AND campaign_id = ?
    `).run(intelId, campaignId);

    const row = this.db.getDatabase()
      .prepare('SELECT * FROM campaign_intel WHERE id = ?')
      .get(intelId) as Record<string, unknown>;
    return rowToIntel(row);
  }

  delete(campaignId: string, intelId: string): void {
    const intel = this.db.getDatabase()
      .prepare('SELECT id FROM campaign_intel WHERE id = ? AND campaign_id = ?')
      .get(intelId, campaignId);
    if (!intel) throw new NotFoundError('Intel item not found');
    this.db.getDatabase()
      .prepare('DELETE FROM campaign_intel WHERE id = ? AND campaign_id = ?')
      .run(intelId, campaignId);
  }

  resolve(campaignId: string, intelId: string): IntelRow {
    const intel = this.db.getDatabase()
      .prepare('SELECT * FROM campaign_intel WHERE id = ? AND campaign_id = ?')
      .get(intelId, campaignId) as Record<string, unknown> | undefined;
    if (!intel) throw new NotFoundError('Intel item not found');

    this.db.getDatabase().prepare(`
      UPDATE campaign_intel SET resolved_at = datetime('now') WHERE id = ? AND campaign_id = ?
    `).run(intelId, campaignId);

    const row = this.db.getDatabase()
      .prepare('SELECT * FROM campaign_intel WHERE id = ?')
      .get(intelId) as Record<string, unknown>;
    return rowToIntel(row);
  }
}
