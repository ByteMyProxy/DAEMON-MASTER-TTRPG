/**
 * #255 (S2, F6, I-2): the one invisible-character strip for user-supplied names shown in the UI (sourcebook filenames).
 * Removes controls, format characters (bidi overrides, zero-width, tags), line/paragraph separators, private-use,
 * unassigned code points, every default-ignorable code point (U+034F, variation selectors, Hangul fillers) and the
 * Hangul fillers explicitly. U+180E is already Cf. No other copy of this pattern may exist (Phase 6 grep).
 */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\u115F\u1160\u3164\uFFA0]/gu;

/** Max code points of a sourcebook filename leaving the server (`projectFilename`). */
export const FILENAME_MAX_CODE_POINTS = 120;

/** NFKC, then every invisible character removed. */
export function stripInvisible(s: string): string {
  return s.normalize('NFKC').replace(INVISIBLE, '');
}

/** The first `n` code points of `s` (never splits a surrogate pair). */
export function capCodePoints(s: string, n: number): string {
  return Array.from(s).slice(0, n).join('');
}

/**
 * A1: the pure filename projection shared by the server (`projectFilename`) and the renderer's stem comparison:
 * strip, trim, cap at 120 code points, trim again. Idempotent, so a server-projected name projects to itself.
 */
export function projectFilenameText(s: string): string {
  return capCodePoints(stripInvisible(s).trim(), FILENAME_MAX_CODE_POINTS).trim();
}
