/** #789: what the player took back with its Turn did not happen: only the chat window still shows it. */
export const KEPT_SQL = `COALESCE(substr(metadata_json, 1, 14), '') <> '{"undone":true'`;

/**
 * SQL over `messages`: the GM's answers in the chat, without the enemy Turns the app has it tell (#787). Those carry no fence, so they are never
 * the newest message a Humanity Loss or a Harvest is read from, nor the last time the GM spoke. `enemy_turn` is the first key of their metadata.
 * Nor is a message of a Turn that was taken back, or the notice that says so (#789).
 */
export const GM_REPLY_SQL = `(COALESCE(substr(metadata_json, 1, 18), '') <> '{"enemy_turn":true' AND ${KEPT_SQL} AND COALESCE(substr(metadata_json, 1, 12), '') <> '{"undo":true')`;
