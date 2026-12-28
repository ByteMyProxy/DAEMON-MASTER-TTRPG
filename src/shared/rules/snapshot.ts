/** #812: what a snapshot refuses, as the player reads it. */
export const SNAPSHOT_ERRORS = {
  GM_WRITING: 'The GM is still writing. Wait for the answer, then try again.',
  BUSY: 'Something in this campaign is still being written. Try again in a moment.',
  INVALID: 'The campaign holds data that a snapshot could not bring back, so none was saved',
  TOO_LARGE: 'This campaign is too large for a snapshot',
  OTHER_CHARACTER: 'Snapshot character does not belong to this campaign',
} as const;

/** Version 7 (#812) holds the whole campaign; an older one leaves alone what it does not know. */
export const WHOLE_CAMPAIGN_VERSION = 7;
