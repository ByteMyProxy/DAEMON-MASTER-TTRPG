// #489 (Core PDF p.45-46): the native language names the free skill. Invented languages only.
import { describe, it, expect } from 'vitest';
import { freeLanguageName, nativeLanguageSkill, NATIVE_LANGUAGE_PLACEHOLDER, originText, regionLanguages } from './culturalOrigin';

describe('cultural origin (#489)', () => {
  it('names the skill after the language', () => {
    expect(nativeLanguageSkill(' Examplese ')).toBe('Language (Examplese)');
    expect(nativeLanguageSkill("Old-Ex'ish Two")).toBe("Language (Old-Ex'ish Two)");
  });

  it.each([undefined, null, 7, {}, '', '   ', 'A/B', 'A (B)', 'A) (B', '<b>', 'x'.repeat(101), 'Streetslang', ' STREETSLANG ', 'Based on Cultural Origin'])(
    'refuses %s as a native language', (language) => {
      expect(nativeLanguageSkill(language)).toBeNull();
      expect(freeLanguageName({ cultural_origin: { language } })).toBe(NATIVE_LANGUAGE_PLACEHOLDER);
    });

  it.each([undefined, null, 'x', 3, [], {}])('an odd origin %s gives the unnamed skill', (cultural_origin) => {
    expect(freeLanguageName({ cultural_origin })).toBe(NATIVE_LANGUAGE_PLACEHOLDER);
  });

  it('reads the languages of a region in order, without repeats or unusable names', () => {
    expect(regionLanguages({ detail: 'Examplese, Otherish;  examplese, A/B, Streetslang, , Thirdish' })).toEqual(['Examplese', 'Otherish', 'Thirdish']);
    expect(regionLanguages({})).toEqual([]);
    expect(regionLanguages(undefined)).toEqual([]);
  });

  it('prints what is known', () => {
    expect(originText({ region: 'R', language: 'L' })).toBe('R, native language: L');
    expect(originText({ language: 'L' })).toBe('native language: L');
    expect(originText({ region: 'R', language: '' })).toBe('R');
    expect(originText(undefined)).toBe('');
  });
});
