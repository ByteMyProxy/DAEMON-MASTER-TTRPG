import type Database from 'better-sqlite3';

/** #789: what the player took back with its Turn did not happen: only the chat window still shows it. */
export const KEPT_SQL = `COALESCE(substr(metadata_json, 1, 14), '') <> '{"undone":true'`;

/** #638: a roll on an encounter table that the app wrote into the chat. No word of the GM's, and its text is the book's: a model reads the result in the world state. */
const ENCOUNTER_SQL = `COALESCE(substr(metadata_json, 1, 17), '') <> '{"encounter":true'`;

/** What a prompt may take from the chat as said and done. */
export const TOLD_SQL = `(${KEPT_SQL} AND ${ENCOUNTER_SQL})`;

/**
 * SQL over `messages`: the GM's answers in the chat, without the enemy Turns the app has it tell (#787). Those carry no fence, so they are never
 * the newest message a Humanity Loss or a Harvest is read from, nor the last time the GM spoke. `enemy_turn` is the first key of their metadata.
 * Nor is a message of a Turn that was taken back, or the notice that says so (#789), or a rolled encounter (#638).
 */
export const GM_REPLY_SQL = `(COALESCE(substr(metadata_json, 1, 18), '') <> '{"enemy_turn":true' AND ${TOLD_SQL} AND COALESCE(substr(metadata_json, 1, 12), '') <> '{"undo":true')`;

/** The GM's newest answer in the campaign, in any session: what the player can still act on. */
export const newestGmMessage = (db: Database.Database, campaignId: string): { id: string; content: string; created_at: string } | undefined =>
  db.prepare(`SELECT id, content, created_at FROM messages WHERE campaign_id = ? AND role = 'assistant' AND ${GM_REPLY_SQL}
    ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(campaignId) as { id: string; content: string; created_at: string } | undefined;
