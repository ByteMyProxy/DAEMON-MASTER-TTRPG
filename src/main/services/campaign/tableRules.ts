import type { DatabaseService } from '../database/sqlite.js';
import type { CampaignTone } from '../../../shared/types/campaign.js';
import { NotFoundError } from '../../../shared/errors.js';
import { storedEntries, tableRulesText } from '../../../shared/rules/tableRules.js';

/**
 * #643: the tone, lines and veils of a campaign for a prompt that writes story text. Read again for every call, so a change counts from
 * the next one on. A read that fails, finds no campaign or a damaged list is an error and never a prompt without the limits: call it outside a try that goes on without them.
 */
export function tableRules(db: DatabaseService, campaignId: string): string {
  const row = db.getDatabase().prepare('SELECT tone, lines, veils FROM campaigns WHERE id = ?').get(campaignId) as { tone: CampaignTone; lines: string; veils: string } | undefined;
  if (!row) throw new NotFoundError('Campaign');
  const [lines, veils] = [storedEntries(row.lines), storedEntries(row.veils)];
  if (!lines || !veils) throw new Error('Stored lines or veils cannot be read');
  return tableRulesText({ tone: row.tone, lines, veils });
}
