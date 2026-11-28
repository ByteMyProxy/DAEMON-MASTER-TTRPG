/**
 * Upper bound of a character's money (schema maximum); the inventory seed caps a refunded balance at it too.
 * Dependency-free so the renderer can import it without Ajv (character-library.ts compiles Ajv at load, which the
 * production CSP blocks in the browser: no 'unsafe-eval').
 */
export const MAX_CHARACTER_MONEY = 100000000;
