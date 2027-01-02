import type Database from 'better-sqlite3';
import { ValidationError } from '../../../shared/errors.js';
import type { RollModifier } from '../../../shared/dice/modifiers.js';
import { LUCK_ERRORS, currentLuck, luckTerms, roleLuckRoll } from '../../../shared/rules/luck.js';
import type { LuckRoll } from '../../../shared/rules/luck.js';
import { hasRole } from '../../../shared/rules/roleRanks.js';
import type { CyberpunkRole } from '../../../shared/types/character.js';
import { MAX_CHARACTER_DATA_LENGTH } from '../../../shared/schemas/character-library.js';
import { ownValue, parseJsonObject } from '../../../shared/utils/rawObject.js';

/**
 * Takes Luck out of the pool of the campaign's character (#494, Core PDF p.131) and gives the terms it adds to the roll.
 * Synchronous, inside the caller's SQLite transaction, right before the die: a refusal or an error rolls both back.
 * `reserve`: points that a later roll of the same request may take (#599); too many are refused now, before any die.
 * `ability`: the Role whose ability is rolled (absent: the current one); the character has to have it, and it has to take Luck. 0 points touch nothing.
 */
export function spendLuck(db: Database.Database, campaignId: string, points: number, roll: LuckRoll | { ability: CyberpunkRole | undefined }, reserve = 0): RollModifier[] {
  if (points === 0 && reserve === 0) return [];
  if (!db.inTransaction) throw new Error('spendLuck needs a transaction');
  const row = db.prepare('SELECT id, data FROM characters WHERE campaign_id = ?').get(campaignId) as { id: string; data: string } | undefined;
  const data = parseJsonObject(row?.data);
  const left = data && currentLuck(data);
  if (!row || !data || left === null) throw new ValidationError(LUCK_ERRORS.NO_POOL);
  if (typeof roll === 'object') {
    const { ability } = roll;
    if ((ability && !hasRole(data, ability)) || roleLuckRoll(ability ?? ownValue(data, 'role')) === null) throw new ValidationError(LUCK_ERRORS.ROLL_TYPE);
  }
  if (points + reserve > left) throw new ValidationError(LUCK_ERRORS.TOO_MUCH);
  if (points === 0) return [];
  const json = JSON.stringify({ ...data, current_luck: left - points });
  if (json.length > MAX_CHARACTER_DATA_LENGTH) throw new ValidationError('Character data exceeds size limit');
  db.prepare('UPDATE characters SET data = ? WHERE id = ?').run(json, row.id);
  return luckTerms(points);
}
