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
/** Cash of a Streetrat or Edgerunner on top of the role's kit (Core Rulebook PDF p.99): spend it or keep it. */
export const GUIDED_CASH = 500;
/** What a patron adds, for cyberware only (Core Rulebook PDF p.119): lost when unspent. */
export const PATRON_CYBERWARE_BUDGET = 1500;

/** #473: fixed texts of the creation seed (renderer-safe; ValidationError passes the server's class whitelist). */
export const CREATION_ERRORS = {
  BUDGET: 'Creation budget exceeded',
  TOO_MANY_ITEMS: 'Too many creation items',
  /** #480: STATs, skills or the starting Role Ability rank outside the creation limits (`creationProblems`). */
  RULES: 'Character breaks the creation rules',
  /** #483: the mandatory install of a patron (`patronInstallMissing`). */
  PATRON: 'A patron requires an installed Neural Link',
  /** #486: a guided character without its role's whole kit, or a pick-one entry without exactly one valid choice. */
  KIT: "Choose every item of the role's starting kit",
  /** #607: a weapon in a quality the catalog has no price for. */
  QUALITY: 'A selected weapon is not sold in this quality. Remove it and choose again',
} as const;

/** Most inventory rows one character creation may seed (#474 review: attachments expand to one row per unit). */
export const CREATION_MAX_ROWS = 200;
