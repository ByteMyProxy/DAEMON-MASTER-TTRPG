/**
 * Upper bound of a character's money (schema maximum); the inventory seed caps a refunded balance at it too.
 * Dependency-free so the renderer can import it without Ajv (character-library.ts compiles Ajv at load, which the
 * production CSP blocks in the browser: no 'unsafe-eval').
 */
export const MAX_CHARACTER_MONEY = 100000000;

/** Starting equipment budget (Core Rulebook PDF p.105): what is not spent is kept as cash. */
export const EQUIPMENT_BUDGET = 2550;
/** Separate fashion/fashionware budget (Core Rulebook PDF p.106): spendable only on those, lost when unspent. */
export const FASHION_BUDGET = 800;

/** #473: fixed texts of the creation seed (renderer-safe; ValidationError passes the server's class whitelist). */
export const CREATION_ERRORS = {
  BUDGET: 'Creation budget exceeded',
  TOO_MANY_ITEMS: 'Too many creation items',
  /** #480: STATs, skills or the starting Role Ability rank outside the creation limits (`creationProblems`). */
  RULES: 'Character breaks the creation rules',
} as const;

/** Most inventory rows one character creation may seed (#474 review: attachments expand to one row per unit). */
export const CREATION_MAX_ROWS = 200;
