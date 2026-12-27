/** #789: undoing the last Turn: fixed texts, and what the chat says about it. */
export const UNDO_ERRORS = {
  NONE: 'There is no Turn to undo',
  NOTHING: 'Nothing has happened in this Turn yet',
  BUSY: 'Something in this Turn is still being written. Try again in a moment.',
  GM_WRITING: 'The GM is still writing. Wait for the answer, then undo the Turn.',
} as const;

/** The notice in the chat. The player and the GM read the same words. `name` is cleaned. */
export const undoNotice = (name: string): string =>
  `The Turn of ${name} was taken back. Nothing that happened in it counts; the fight stands where that Turn began.`;
