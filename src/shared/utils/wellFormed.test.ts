import { expect, it } from 'vitest';
import { wellFormed } from './wellFormed.js';

it('replaces half a character and leaves whole ones alone (#460)', () => {
  expect(wellFormed('a\ud83d')).toBe('a\uFFFD');
  expect(wellFormed('\ude00b')).toBe('\uFFFDb');
  expect(wellFormed('\ude00\ud83d')).toBe('\uFFFD\uFFFD');
  expect(wellFormed('\ud83d\ud83d\ude00')).toBe('\uFFFD\u{1F600}');
  expect(wellFormed('plain é 漢 \u{1F600}')).toBe('plain é 漢 \u{1F600}');
});
