// #397 (plan .omc/02_plans/resolved/issue-397.md Phase 1): the guard's text folding, shared by the guard and the gap
// segments (a segment that folds to '' could never be matched, A1). Moved from guard.ts unchanged. Pure.

const ZERO_WIDTH_RE = /[\u200B-\u200D\u2060\uFEFF]/g;
const PRIVATE_USE_RE = /\p{Co}/gu;

/** Both sides: NFKC, private-use and zero-width characters removed, U+FF20 -> `@`. */
export function foldText(text: string): string {
  return text.normalize('NFKC').replace(PRIVATE_USE_RE, '').replace(ZERO_WIDTH_RE, '').replace(/\uFF20/g, '@');
}

/** `foldText`, whitespace runs collapsed to one space, trimmed. */
export function foldNorm(text: string): string {
  return foldText(text).replace(/\s+/g, ' ').trim();
}
