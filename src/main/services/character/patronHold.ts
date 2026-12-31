/**
 * #641: what the patron has over the character (Core Rulebook PDF p.120), in `characters.patron_hold`: a column of its own, since every player
 * route returns `data`. Never in an answer, a log line or a rulebook search (what that finds is stored with the message).
 */
import { randomInt } from 'crypto';
import { PATRON_HOLDS, isPatronHold, patronForGM, type PatronHold } from '../../../shared/data/patron.js';
import { parseJsonObject } from '../../../shared/utils/rawObject.js';
import type { DatabaseService } from '../database/sqlite.js';

type Db = ReturnType<DatabaseService['getDatabase']>;

/** The hold of this row, picked and stored when it has none; null without a patron or without the row. A copy takes over the hold of the row it is `from`, a campaign's character that of the one in the Library. */
export function ensurePatronHold(db: Db, characterId: string, from?: string): PatronHold | null {
  const row = db.prepare('SELECT data, patron_hold, source_character_id FROM characters WHERE id = ?').get(characterId) as { data: string; patron_hold: string | null; source_character_id: string | null } | undefined;
  if (!row || !patronForGM(parseJsonObject(row.data)?.patron)) return null;
  if (isPatronHold(row.patron_hold)) return row.patron_hold;
  const source = from ?? row.source_character_id;
  const hold = (source === null ? null : ensurePatronHold(db, source)) ?? PATRON_HOLDS[randomInt(PATRON_HOLDS.length)];
  db.prepare('UPDATE characters SET patron_hold = ? WHERE id = ?').run(hold, characterId);
  return hold;
}
