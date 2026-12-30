// #534 test helper: an [EXAMPLE] NPC of the campaign who treats or stabilizes the character. Without `stats` and `skills` the numbers come
// from the request, as for an NPC nobody entered them for.
import { randomUUID } from 'crypto';
import type { DatabaseService } from '../../database/sqlite.js';

interface HelperNpc { name?: string; role?: string | null; rank?: number | null; stats?: object; skills?: object }

export function helperNpc(db: DatabaseService, campaignId: string, { name = '[EXAMPLE] Doc', role = 'Medtech', rank = null, stats, skills }: HelperNpc = {}): string {
  const id = randomUUID();
  db.getDatabase().prepare(`INSERT INTO npcs (id, campaign_id, name, role, role_ability_rank, stats, skills, relationship, first_met, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'friendly', 'here', 'now', 'now')`)
    .run(id, campaignId, name, role, rank, JSON.stringify(stats ?? {}), JSON.stringify(skills ?? {}));
  return id;
}

/** `opts` of `treatInjury` or `stabilize`, by a helper when a TECH is said, by the character otherwise. */
export const helped = <T extends { actorTech?: number }>(db: DatabaseService, campaignId: string, opts: T): T & { treaterId?: string } =>
  (opts.actorTech === undefined ? opts : { ...opts, treaterId: helperNpc(db, campaignId) });
