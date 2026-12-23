/**
 * Cultural Origin and the native language (#489, Core Rulebook PDF p.45-46): the player rolls or chooses a region and
 * takes one of its languages, or any other, as a free Language skill. Pure; no region or language is listed here.
 */
import { normSkillName, parseSpecialised } from '../rules/improvement.js';

export interface CulturalOrigin {
  /** The region as the catalog prints it; absent when none was picked. */
  region?: string;
  /** The native language. The wizard keeps '' while it is not chosen; never saved like that. */
  language: string;
}

export const ORIGIN_TABLE = 'cultural_origins';
/** Limits of the stored texts; the language's is the specialisation cap of `parseSpecialised`. */
export const ORIGIN_TEXT_MAX = 100;

/** The free skill of a character without a chosen native language (older characters, a build in progress). */
export const NATIVE_LANGUAGE_PLACEHOLDER = 'Language (Based on Cultural Origin)';

const NOT_NATIVE: ReadonlySet<string> = new Set([NATIVE_LANGUAGE_PLACEHOLDER, 'Language (Streetslang)'].map(normSkillName));

/** `Language (<name>)`; null for an unusable name and for Streetslang, which everyone speaks beside the native language. */
export function nativeLanguageSkill(language: unknown): string | null {
  if (typeof language !== 'string') return null;
  const parsed = parseSpecialised(`Language (${language.trim()})`);
  if (!parsed) return null;
  const name = `${parsed.base} (${parsed.spec})`;
  return NOT_NATIVE.has(normSkillName(name)) ? null : name;
}

/** The name of the character's free Language skill. Input is untrusted. */
export function freeLanguageName(character: { cultural_origin?: unknown }): string {
  const origin = character.cultural_origin;
  const language = origin !== null && typeof origin === 'object' ? (origin as Partial<CulturalOrigin>).language : undefined;
  return nativeLanguageSkill(language) ?? NATIVE_LANGUAGE_PLACEHOLDER;
}

/** The languages a region row lists, in its order; unusable and repeated names are left out. */
export function regionLanguages(row: { detail?: string } | undefined): string[] {
  const seen = new Map<string, string>();
  for (const part of (row?.detail ?? '').split(/[,;]/)) {
    const language = part.trim();
    if (nativeLanguageSkill(language) && !seen.has(normSkillName(language))) seen.set(normSkillName(language), language);
  }
  return [...seen.values()];
}

/** `Region, native language: Name` for display; '' without an origin. */
export function originText(origin: CulturalOrigin | undefined): string {
  return [origin?.region, origin?.language && `native language: ${origin.language}`].filter(Boolean).join(', ');
}
