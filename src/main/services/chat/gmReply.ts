/**
 * SQL over `messages`: the GM's answers in the chat, without the enemy Turns the app has it tell (#787). Those carry no fence, so they are never
 * the newest message a Humanity Loss or a Harvest is read from, nor the last time the GM spoke. `enemy_turn` is the first key of their metadata.
 */
export const GM_REPLY_SQL = `COALESCE(substr(metadata_json, 1, 18), '') <> '{"enemy_turn":true'`;
